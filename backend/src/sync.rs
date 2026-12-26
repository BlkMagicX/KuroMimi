// The download lock covers the index request too. A stale index must never
// recreate a directory removed by a concurrent lifecycle operation.
use crate::{host::*, reader::*, transport::*};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, UNIX_EPOCH},
};
use tempfile::NamedTempFile;

pub fn save(path: &Path, data: &Value) -> Result<()> {
    if path.is_symlink() {
        return Err("同步设置不能使用符号链接".into());
    }
    let file = NamedTempFile::new_in(path.parent().ok_or("Invalid path")?)?;
    serde_json::to_writer(&file, data)?;
    file.persist(path)?;
    Ok(())
}
pub fn lock(path: &Path) -> Result<File> {
    if path.is_symlink() {
        return Err("Linked operation lock".into());
    }
    Ok(fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .read(true)
        .open(path)?)
}
struct Recording(PathBuf);
impl Drop for Recording {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
mod mirror;
struct Plan {
    revision: Option<String>,
    removals: Vec<String>,
    folders: Vec<PathBuf>,
    changes: Vec<Value>,
    files: Value,
    total: usize,
    skipped: usize,
}
impl Plan {
    fn build(h: &Host, a: &Value, l: &Local, p: &Value, selected: &[String]) -> Result<Self> {
        let exp = a["experiment"].as_str().unwrap_or("");
        let module = a["module"].as_str().unwrap_or("");
        if !exp.is_empty() && l.skips(exp) {
            return Err("该实验已关闭本地同步，请先恢复同步。".into());
        }
        let units = p["units"].as_object().ok_or("Missing inventory")?;
        let previous = l.previous()?;
        if !previous.is_object() {
            return Err("Invalid local inventory".into());
        }
        let mirror = p["mirror"] == 1 && module.is_empty();
        let owner = mirror && p["owner"] == true;
        let revision = if mirror {
            Some(field(p, "rev")?.to_owned())
        } else {
            None
        };
        let prior_names: HashSet<_> = previous
            .as_object()
            .unwrap()
            .keys()
            .map(|k| normal(k))
            .collect();
        let mut files = previous.clone();
        let mut removals = vec![];
        let in_scope = |n: &str| {
            !l.skips(n)
                && (exp.is_empty() || exp == n)
                && (selected.is_empty() || selected.iter().any(|s| s == n))
        };
        let mut dirs = std::collections::BTreeSet::new();
        if mirror {
            for d in p["directories"]
                .as_array()
                .ok_or("Missing directory inventory")?
            {
                let name = d.as_str().ok_or("Invalid directory")?;
                let unit = name.split('/').next().unwrap();
                if !units.contains_key(unit) || !mirror::valid(name) {
                    return Err("无效的远端目录。".into());
                }
                if in_scope(unit) {
                    dirs.insert(name);
                }
            }
        }
        // Isolate every spelling of a collision, including the first entry.
        let mut total = 0;
        let mut counts = std::collections::HashMap::new();
        for name in &dirs {
            *counts.entry(normal(name)).or_insert(0usize) += 1;
        }
        for entries in units.values().filter_map(Value::as_object) {
            for name in entries.keys() {
                *counts.entry(normal(name)).or_insert(0usize) += 1;
            }
        }
        let blocked = |path: &str| {
            path.match_indices('/')
                .map(|(i, _)| &path[..i])
                .chain(std::iter::once(path))
                .any(|name| counts.get(&normal(name)).copied().unwrap_or_default() > 1)
        };
        let mut folders = vec![];
        let mut seen = HashSet::new();
        for &name in &dirs {
            let marker = format!("{name}/");
            seen.insert(marker.clone());
            if blocked(name) {
                continue;
            }
            let folder = l.base.join(name);
            checked(&h.root, &folder)?;
            files[marker] = json!("dir");
            folders.push(folder);
        }
        let mut changes = vec![];
        let mut skipped = 0;
        for (unit, entries) in units {
            let (experiment, group) = unit.split_once('/').unwrap_or((unit, ""));
            if (!exp.is_empty() && experiment != exp)
                || if owner {
                    !mirror::valid(experiment)
                } else {
                    !windows_part(experiment)
                }
                || !matches!(group, "" | "fig" | "tab" | "report")
                || (!module.is_empty() && !group.is_empty() && group != module)
                || unit.ends_with('/')
            {
                return Err("Unexpected experiment unit".into());
            }
            if !in_scope(experiment) {
                continue;
            }
            if mirror {
                if !dirs.contains(unit.as_str()) {
                    return Err("同步目录清单不完整。".into());
                }
            } else {
                let folder = l.base.join(unit);
                checked(&h.root, &folder)?;
                folders.push(folder);
            }
            for (name, meta) in entries.as_object().ok_or("Invalid inventory")? {
                seen.insert(name.clone());
                if !name.starts_with(&format!("{unit}/"))
                    || !mirror::valid(name)
                    || !owner
                        && !published_format(
                            name,
                            experiment,
                            if module.is_empty() { group } else { module },
                            p,
                        )
                {
                    skipped += 1;
                    continue;
                }
                if blocked(name) {
                    skipped += 1;
                    continue;
                }
                total += 1;
                let size = meta[0].as_u64().ok_or("Invalid file size")?;
                meta[1].as_u64().ok_or("Invalid file time")?;
                let path = l.base.join(name);
                checked(&h.root, &path)?;
                files[name] = meta.clone();
                let before = if let Some(stat) = mirror::metadata(&path)? {
                    if !stat.is_file() {
                        if !mirror || !stat.is_dir() || previous[format!("{name}/")] != "dir" {
                            return Err("文件与本地目录冲突。".into());
                        }
                        None
                    } else {
                        if matches(meta, &previous[name], &stat)
                            && (!mirror || mirror::same_time(&stat, meta[1].as_u64().unwrap())?)
                            && (!mirror
                                || previous.get(name).is_some()
                                || !prior_names.contains(&normal(name)))
                        {
                            continue;
                        }
                        Some(stat.len())
                    }
                } else {
                    None
                };
                let text = TEXT.contains(&ext(name).as_str());
                changes.push(json!({"path":name,"before":before,"after":size,"local":before.map(|_|path),"text":text}));
            }
        }
        if mirror {
            let removed = p["removed"].as_array().ok_or("Missing removed units")?;
            let partial = p["partial"].as_bool().ok_or("Missing index scope")?;
            // A delta is a complete replacement only for the units it names.
            // Migrate parent directories of pre-mirror tracked files as well.
            let mut known = std::collections::BTreeSet::new();
            for (key, value) in previous.as_object().unwrap() {
                let unit = key.split('/').next().unwrap();
                if !in_scope(unit)
                    || (partial && !units.contains_key(unit) && !removed.iter().any(|v| v == unit))
                {
                    continue;
                }
                let name = key.strip_suffix('/').unwrap_or(key);
                if !mirror::valid(name)
                    || (!owner && !published_format(name, unit, "", p) && !key.ends_with('/'))
                {
                    continue;
                }
                if key.ends_with('/') {
                    if value != "dir" {
                        return Err("本地目录索引异常。".into());
                    }
                } else if !key.contains('/')
                    || value[0].as_u64().is_none()
                    || value[1].as_u64().is_none()
                {
                    return Err("本地文件索引异常。".into());
                }
                known.insert(key.clone());
                for (i, _) in name.match_indices('/') {
                    known.insert(name[..=i].to_string());
                }
            }
            for key in known {
                if !seen.contains(&key) && !blocked(key.trim_end_matches('/')) {
                    removals.push(key);
                }
            }
        }
        Ok(Self {
            revision,
            removals,
            folders,
            changes,
            files,
            total,
            skipped,
        })
    }
    fn fetch(&self, c: &Client, staging: &Path, items: &[&str]) -> Result<()> {
        let mut total = 0u64;
        let mut batch = vec![];
        for &name in items {
            let meta = &self.files[name];
            total = total
                .checked_add(meta[0].as_u64().unwrap())
                .ok_or("Unexpected length")?;
            batch.push(json!({"path":name,"mtime":meta[1],"size":meta[0]}))
        }
        let mode = if self.revision.is_some() { "1" } else { "0" };
        let response = if items.len() == 1 {
            c.request(
                "file",
                &[
                    ("mirror", mode),
                    ("path", items[0]),
                    ("mtime", &self.files[items[0]][1].to_string()),
                ],
                None,
            )?
        } else {
            c.request("batch", &[("mirror", mode)], Some(&Value::Array(batch)))?
        };
        if response
            .header("Content-Length")
            .and_then(|n| n.parse().ok())
            != Some(total)
        {
            return Err("文件长度不符，请刷新。".into());
        }
        let mut stream = response.into_reader();
        for &name in items {
            let dest = staging.join(name);
            let parent = dest.parent().ok_or("Invalid output")?;
            checked(staging, &dest)?;
            fs::create_dir_all(parent)?;
            let mut f = NamedTempFile::new_in(parent)?;
            let size = self.files[name][0].as_u64().unwrap();
            if io::copy(&mut (&mut stream).take(size), &mut f)? != size {
                return Err("文件传输不完整。".into());
            }
            let time = UNIX_EPOCH
                .checked_add(Duration::from_nanos(self.files[name][1].as_u64().unwrap()))
                .ok_or("Invalid time")?;
            f.as_file()
                .set_times(fs::FileTimes::new().set_accessed(time).set_modified(time))?;
            checked(staging, &dest)?;
            f.persist(dest)?;
        }
        Ok(())
    }
    fn apply(&self, h: &Host, c: &Client, l: &Local) -> Result<usize> {
        if !l.source.exists() {
            save(&l.source, &l.identity)?
        }
        let staging = tempfile::Builder::new()
            .prefix("incoming-")
            .tempdir_in(l.source.parent().unwrap())?;
        if !self.changes.is_empty() {
            let path = h.transfer_file(&l.identity, "json")?;
            save(&path, &l.identity)?;
            let _active = Recording(path);
            let mut groups = vec![];
            let mut small = vec![];
            let mut total = 0;
            for item in &self.changes {
                let name = field(item, "path")?;
                let size = item["after"].as_u64().unwrap();
                if size > 256 * 1024 {
                    groups.push(vec![name]);
                    continue;
                }
                if total + size > 2 << 20 || small.len() == 48 {
                    groups.push(std::mem::take(&mut small));
                    total = 0
                }
                small.push(name);
                total += size;
            }
            if !small.is_empty() {
                groups.push(small)
            }
            let cursor = AtomicUsize::new(0);
            std::thread::scope(|scope| -> Result<()> {
                let jobs: Vec<_> = (0..groups.len().min(4))
                    .map(|_| {
                        scope.spawn(|| -> Result<()> {
                            while let Some(group) =
                                groups.get(cursor.fetch_add(1, Ordering::Relaxed))
                            {
                                if let Err(e) = self.fetch(c, staging.path(), group) {
                                    cursor.store(groups.len(), Ordering::Relaxed);
                                    return Err(e);
                                }
                            }
                            Ok(())
                        })
                    })
                    .collect();
                for job in jobs {
                    job.join().map_err(|_| "传输中断")??
                }
                Ok(())
            })?;
        }
        self.commit_mirror(h, c, l, staging.path())
    }
}
// Route each active workspace to one FIFO worker. Bound worker count even
// when many workspaces are active and drop queue metadata after completion.
#[derive(Default)]
pub(crate) struct TransferQueue {
    workers: [usize; 8],
    assigned: std::collections::HashMap<uuid::Uuid, (usize, usize)>,
}
impl TransferQueue {
    pub fn acquire(&mut self, id: uuid::Uuid) -> usize {
        let (worker, count) = self.assigned.entry(id).or_insert_with(|| {
            (
                self.workers
                    .iter()
                    .enumerate()
                    .min_by_key(|(_, count)| *count)
                    .unwrap()
                    .0,
                0,
            )
        });
        *count += 1;
        self.workers[*worker] += 1;
        *worker
    }
    pub fn release(&mut self, id: uuid::Uuid) {
        if let Some((worker, count)) = self.assigned.get_mut(&id) {
            self.workers[*worker] -= 1;
            *count -= 1;
            if *count == 0 {
                self.assigned.remove(&id);
            }
        }
    }
}
pub fn transfer_id(a: &Value) -> Result<uuid::Uuid> {
    Ok(uuid::Uuid::new_v5(
        &uuid::Uuid::NAMESPACE_URL,
        format!("{}:{}", field(a, "server")?, field(a, "workspace")?).as_bytes(),
    ))
}
impl Host {
    pub fn transfer_file(&self, a: &Value, ext: &str) -> Result<PathBuf> {
        let key = transfer_id(a)?.simple();
        Ok(self.root.join(format!("private/transfer-{key}.{ext}")))
    }
    // Multiple workspace transfers may run together. Configuration changes
    // and lifecycle transactions retain exclusive access to the global lock.
    fn transfer_lock(&self, a: &Value) -> Result<(File, File)> {
        let active = lock(&self.transfer_file(a, "lock")?)?;
        active.try_lock()?;
        let global = self.global_lock()?;
        global.lock_shared()?;
        Ok((global, active))
    }
    fn global_lock(&self) -> Result<File> {
        Ok(if cfg!(windows) {
            lock(&self.root.join("private/sync.lock"))?
        } else {
            File::open(self.root.join("private"))?
        })
    }
    pub fn shared_lock(&self) -> Result<File> {
        let shared = self.global_lock()?;
        shared.lock()?;
        Ok(shared)
    }
    fn watch(&self, a: &Value, scope: &Scope) -> Result<()> {
        use std::io::BufRead;
        let client = self.pool.connect(scope.clone())?;
        let apply = |since: &str| -> Result<String> {
            let _guard = self.transfer_lock(a)?;
            let current = Scope::load(self, a)?.ok_or("同步未配置。")?;
            if current != client.scope {
                return Err("请重新选择工作区。".into());
            }
            let local = Local::load(self, field(a, "server")?, &client.scope)?;
            let packet = client.packet("index", &[("mirror", "1"), ("since", since)], None)?;
            let selected = local.automatic()?;
            let revision = field(&packet, "rev")?;
            Plan::build(self, a, &local, &packet, &selected)?.apply(self, &client, &local)?;
            Ok(revision.into())
        };
        let mut rev = apply("")?;
        let stream = client.request("events", &[("channel", "files"), ("since", &rev)], None)?;
        for line in io::BufReader::new(stream.into_reader()).lines() {
            let line = line?;
            if line.strip_prefix("data: ").is_some_and(|v| v.trim() != rev) {
                rev = apply(&rev)?;
            }
        }
        Err("同步事件流中断。".into())
    }
    pub fn sync_cli(&self, mut args: impl Iterator<Item = String>) -> Result<()> {
        let server = args.next().ok_or("Missing server")?;
        let workspace = args.next().ok_or("Missing workspace")?;
        if !valid_id(&server)
            || !server.is_ascii()
            || !workspace.starts_with('/')
            || workspace.contains(['\r', '\n'])
            || workspace.split('/').any(|p| p == "..")
        {
            return Err("请选择服务器和工作区。".into());
        }
        let mut a = json!({"server":server,"workspace":workspace});
        let mut dry = false;
        let mut watch = false;
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--watch" => watch = true,
                "--dry-run" => dry = true,
                "--experiment" | "--module" => {
                    a[&arg[2..]] = json!(args.next().ok_or("Missing sync scope")?)
                }
                _ => return Err("Unknown sync argument".into()),
            }
        }
        let scope = Scope::load(self, &a)?.ok_or("同步未配置。")?;
        if watch {
            if dry || a["experiment"].is_string() || a["module"].is_string() {
                return Err("自动同步适用于整个工作区。".into());
            }
            let key = uuid::Uuid::new_v5(
                &uuid::Uuid::NAMESPACE_URL,
                format!("{server}:{workspace}").as_bytes(),
            )
            .simple();
            let owner = lock(&self.root.join(format!("cache/watch-{key}.lock")))?;
            match owner.try_lock() {
                Ok(()) => (),
                Err(fs::TryLockError::WouldBlock) => return Ok(()),
                Err(e) => return Err(e.into()),
            }
            let mut delay = 1;
            loop {
                let start = std::time::Instant::now();
                if let Err(e) = self.watch(&a, &scope) {
                    eprintln!("同步暂停重试 {e}")
                }
                if start.elapsed().as_secs() > 60 {
                    delay = 1
                }
                std::thread::sleep(Duration::from_secs(delay));
                delay = (delay * 2).min(60);
                if Scope::load(self, &a)?.as_ref() != Some(&scope) {
                    return Err("同步配置已变化。".into());
                }
            }
        }
        let out = self
            .sync(
                if dry {
                    "preview_changes"
                } else {
                    "sync_outputs"
                },
                &a,
            )?
            .ok_or("同步未配置。")?;
        if out["isError"] == true {
            return Err("已有相同操作正在进行。".into());
        }
        print!("{}", field(&out["structuredContent"], "output")?);
        Ok(())
    }
    pub fn sync(&self, op: &str, a: &Value) -> Result<Option<Value>> {
        let Some(scope) = Scope::load(self, a)? else {
            return Ok(None);
        };
        let c = self.pool.connect(scope)?;
        let server = field(a, "server")?;
        let mut exp = a["experiment"].as_str().unwrap_or("");
        let module = a["module"].as_str().unwrap_or("");
        if op == "review_diff" {
            exp = field(a, "path")?
                .split_once('/')
                .ok_or("请选择待同步文件")?
                .0
        }
        if !module.is_empty() && (exp.is_empty() || !matches!(module, "fig" | "report" | "tab"))
            || !exp.is_empty() && !windows_part(exp)
        {
            return Err("请选择有效的实验和范围。".into());
        }
        let mut params = vec![];
        if !exp.is_empty() {
            params.push(("experiment", exp))
        }
        if !module.is_empty() {
            params.push(("module", module))
        }
        if op == "sync_status" {
            params.push(("names", "1"))
        }
        if module.is_empty() && !matches!(op, "sync_status" | "review_diff") {
            params.push(("mirror", "1"));
        }
        let transfer = op == "sync_outputs";
        let _locks = if transfer {
            let active = lock(&self.transfer_file(a, "lock")?)?;
            match active.try_lock() {
                Err(fs::TryLockError::WouldBlock) => {
                    let mut msg = fail("已有相同操作正在进行。");
                    msg["structuredContent"] = json!({"busy":true});
                    return Ok(Some(msg));
                }
                Err(e) => return Err(e.into()),
                Ok(()) => (),
            }
            let global = self.global_lock()?;
            global.lock_shared()?;
            Some((active, global))
        } else {
            None
        };
        let local = Local::load(self, server, &c.scope)?;
        let packet = c.packet("index", &params, None)?;
        if op == "sync_status" {
            let mut out = local.status();
            out["experiments"] = packet["experiments"].clone();
            return Ok(Some(text_result(out)));
        }
        let plan = Plan::build(self, a, &local, &packet, &[])?;
        let data = match op {
            "review_sync" => {
                let exps = packet["experiments"]
                    .as_array()
                    .ok_or("Missing experiments")?
                    .iter()
                    .filter(|s| s.as_str().is_some_and(|n| !local.skips(n)))
                    .collect::<Vec<_>>();
                json!({"id":c.scope.id,"experiments":exps,"total":plan.total,"changes":plan.changes,"removals":plan.confirm(&c)?,"skipped":plan.skipped})
            }
            "review_diff" => {
                let name = field(a, "path")?;
                if !plan
                    .changes
                    .iter()
                    .any(|item| item["path"] == name && item["text"] == true)
                {
                    return Err("请选择待同步的文本文件。".into());
                }
                diff(self, &c, &local, name, &plan.files[name], a)?
            }
            _ => {
                let units = packet["units"].as_object().unwrap().len();
                if units == 0 && !exp.is_empty() && plan.removals.is_empty() {
                    return Err("没有可同步的成果。".into());
                }
                let removed = if transfer {
                    plan.apply(self, &c, &local)?
                } else {
                    plan.confirm(&c)?.len()
                };
                let output = format!(
                    "{units} units, {} eligible, {} updates, {removed} removals, {} excluded. Destination {}\n",
                    plan.total,
                    plan.changes.len(),
                    plan.skipped,
                    local.base.display()
                );
                json!({"output":output,"exit":0,"truncated":false})
            }
        };
        Ok(Some(text_result(data)))
    }
}

impl Host {
    pub fn schedule(&self, a: &Value, enable: bool) -> Result<Value> {
        let server = field(a, "server")?;
        let workspace = field(a, "workspace")?;
        if !valid_id(server)
            || !workspace.starts_with('/')
            || workspace.contains(['"', '\r', '\n', '\\'])
        {
            return Err("请检查工作区路径。".into());
        }
        let selection = if enable {
            let scope = Scope::load(self, a)?.ok_or("请先连接同步服务。")?;
            let local = Local::load(self, server, &scope)?;
            let names: Vec<String> = if let Some(v) = a.get("experiments") {
                serde_json::from_value(v.clone())?
            } else {
                vec![]
            };
            let packet = self
                .pool
                .connect(scope)?
                .packet("index", &[("names", "1")], None)?;
            let available = packet["experiments"].as_array().ok_or("无效的实验列表。")?;
            if names
                .iter()
                .any(|name| local.skips(name) || !available.iter().any(|v| v == name))
            {
                return Err("选择了不可同步的实验。".into());
            }
            Some((
                local.source.with_extension("automatic.json"),
                json!({"scope":local.identity,"names":names}),
            ))
        } else {
            None
        };
        let _guard = self.shared_lock()?;
        let binary = ["codex", "antigravity"]
            .iter()
            .map(|agent| {
                self.root
                    .join("clients")
                    .join(agent)
                    .join("plugins/kuromimi")
                    .join(if cfg!(windows) {
                        "kuromimi-mcp.exe"
                    } else {
                        "kuromimi-mcp"
                    })
            })
            .find(|p| p.is_file())
            .unwrap_or(std::env::current_exe()?);
        let previous = if let Some((path, config)) = &selection {
            let old = if path.try_exists()? {
                Some(read(path)?)
            } else {
                None
            };
            save(path, config)?;
            old
        } else {
            None
        };
        if let Err(error) = schedule(&self.root, &binary, server, workspace, enable) {
            if let Some((path, _)) = selection {
                if let Some(config) = previous {
                    save(&path, &config)?;
                } else {
                    fs::remove_file(path)?;
                }
            }
            return Err(error);
        }
        Ok(text_result(
            json!({"enabled":enable,"output":if enable{"Automatic sync enabled"}else{"Automatic sync disabled"},"exit":0,"truncated":false}),
        ))
    }
}
#[cfg(target_os = "macos")]
fn schedule(root: &Path, binary: &Path, server: &str, workspace: &str, enable: bool) -> Result<()> {
    use std::process::Command;
    let label = format!("local.kuromimi.outputs.{server}.{}", encode(workspace));
    let folder = std::env::home_dir()
        .ok_or("Missing home")?
        .join("Library/LaunchAgents");
    fs::create_dir_all(&folder)?;
    let path = folder.join(format!("{label}.plist"));
    if path.is_symlink() {
        return Err("Linked schedule".into());
    }
    let uid = String::from_utf8(Command::new("id").arg("-u").output()?.stdout)?;
    let domain = format!("gui/{}", uid.trim());
    let service = format!("{domain}/{label}");
    let previous = if path.exists() {
        let data = Command::new("plutil")
            .args(["-convert", "json", "-o", "-"])
            .arg(&path)
            .output()?;
        let doc: Value = serde_json::from_slice(&data.stdout)?;
        let args = doc["ProgramArguments"]
            .as_array()
            .ok_or("无效的定时任务。")?;
        if doc["Label"] != label
            || !(args.len() == 5
                && args[1] == "--sync"
                && args[2] == server
                && args[3] == workspace
                && args[4] == "--watch"
                || args.len() >= 8
                    && args[3] == "--server"
                    && args[4] == server
                    && args[5] == "--workspace"
                    && args[6] == workspace
                    && args[7] == "sync")
        {
            return Err("同步任务归属不匹配。".into());
        }
        Some(fs::read(&path)?)
    } else {
        None
    };
    let loaded = Command::new("launchctl")
        .args(["print", &service])
        .output()?
        .status
        .success();
    if loaded
        && (previous.is_none()
            || !Command::new("launchctl")
                .args(["bootout", &service])
                .output()?
                .status
                .success())
    {
        return Err("无法停止自动同步。".into());
    }
    if !enable {
        if previous.is_some() {
            fs::remove_file(path)?;
        }
        return Ok(());
    }
    let job = json!({"Label":label,"ProgramArguments":[binary,"--sync",server,workspace,"--watch"],"RunAtLoad":true,"KeepAlive":{"SuccessfulExit":false},"ThrottleInterval":20,"StandardErrorPath":root.join(format!("private/{label}.log"))});
    let file = NamedTempFile::new_in(folder)?;
    serde_json::to_writer(&file, &job)?;
    let bootstrap = || {
        Command::new("launchctl")
            .args(["bootstrap", &domain])
            .arg(&path)
            .output()
            .is_ok_and(|o| o.status.success())
    };
    if !Command::new("plutil")
        .args(["-convert", "xml1", "-o"])
        .arg(&path)
        .arg(file.path())
        .output()?
        .status
        .success()
        || !bootstrap()
    {
        if let Some(bytes) = previous {
            fs::write(&path, bytes)?;
            if loaded {
                bootstrap();
            }
        } else {
            let _ = fs::remove_file(&path);
        }
        return Err("无法启用自动同步。".into());
    }
    Ok(())
}
#[cfg(windows)]
fn schedule(root: &Path, binary: &Path, server: &str, workspace: &str, enable: bool) -> Result<()> {
    let label = format!(
        "KuroMimi-{}",
        data_encoding::BASE32_NOPAD.encode(format!("{server}\n{workspace}").as_bytes())
    );
    let marker = root.join(format!("private/{label}.watch"));
    if marker.is_symlink() || label.len() > 218 {
        return Err("请核对同步配置。".into());
    }
    let task = r#"
$ErrorActionPreference='Stop'
$task=Get-ScheduledTask -TaskName $env:KM_NAME -ErrorAction SilentlyContinue
if($task -and ($task.Description -ne 'KuroMimi output sync' -or $task.Actions.Arguments -ne $env:KM_ARGS)){throw 'Task mismatch'}
if($task){Stop-ScheduledTask -InputObject $task; Unregister-ScheduledTask -InputObject $task -Confirm:$false}
if($env:KM_ENABLE -eq '1'){
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute $env:KM_PROGRAM -Argument $env:KM_ARGS
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $env:KM_NAME -Description 'KuroMimi output sync' -Action $action -Principal $principal -Trigger $trigger -Settings $settings
Start-ScheduledTask -TaskName $env:KM_NAME
}"#;
    let res = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", task])
        .env("KM_NAME", label)
        .env("KM_PROGRAM", binary)
        .env(
            "KM_ARGS",
            format!("--sync {server} \"{workspace}\" --watch"),
        )
        .env("KM_ENABLE", if enable { "1" } else { "0" })
        .output()?;
    if !res.status.success() {
        return Err("无法更改自动同步任务。".into());
    }
    if enable {
        fs::write(marker, "")?
    } else if marker.exists() {
        fs::remove_file(marker)?
    }
    Ok(())
}
#[cfg(target_os = "linux")]
pub(crate) fn linux_unit_dir() -> Option<PathBuf> {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::home_dir().map(|p| p.join(".config")))
        .map(|dir| dir.join("systemd/user"))
}
#[cfg(target_os = "linux")]
fn schedule(root: &Path, binary: &Path, server: &str, workspace: &str, enable: bool) -> Result<()> {
    let dir = linux_unit_dir().ok_or("找不到用户配置目录。")?;
    linux_schedule(&dir, root, binary, server, workspace, enable, |args| {
        let res = std::process::Command::new("systemctl")
            .arg("--user")
            .args(args)
            .output()?;
        if !res.status.success() {
            return Err(format!(
                "用户级 systemd 操作失败 {}",
                String::from_utf8_lossy(&res.stderr)
            )
            .into());
        }
        Ok(())
    })
}
#[cfg(any(target_os = "linux", test))]
fn linux_schedule(
    dir: &Path,
    root: &Path,
    binary: &Path,
    server: &str,
    workspace: &str,
    enable: bool,
    mut run: impl FnMut(&[&str]) -> Result<()>,
) -> Result<()> {
    let name = linux_unit(server, workspace);
    let unit = dir.join(&name);
    if unit.is_symlink() {
        return Err("同步服务路径异常。".into());
    }
    let previous = if unit.try_exists()? {
        Some(fs::read(&unit)?)
    } else {
        None
    };
    let active = dir.join("default.target.wants").join(&name).is_file();
    let replace = |bytes: &[u8]| -> Result<()> {
        let tmp = NamedTempFile::new_in(dir)?;
        fs::write(tmp.path(), bytes)?;
        tmp.persist(&unit)?;
        Ok(())
    };
    if enable {
        let quote = |s: &str| {
            format!(
                "\"{}\"",
                s.replace('\\', "\\\\")
                    .replace('"', "\\\"")
                    .replace('%', "%%")
                    .replace('\n', "\\n")
                    .replace('\r', "\\r")
            )
        };
        fs::create_dir_all(dir)?;
        let binary = binary.to_str().ok_or("无效程序路径。")?;
        let body=format!("[Unit]\nDescription=KuroMimi output sync\n[Service]\nEnvironment={}\nExecStart={} --sync {} {} --watch\nRestart=on-failure\nRestartSec=15\n[Install]\nWantedBy=default.target\n",
            quote(&format!("KUROMIMI_HOME={}",root.display())),quote(&format!(":{binary}")),quote(server),quote(workspace));
        replace(body.as_bytes())?;
        let result = (|| {
            run(&["daemon-reload"])?;
            run(&["enable", &name])?;
            run(&["restart", &name])
        })();
        if let Err(error) = result {
            if !active {
                let _ = run(&["disable", "--now", &name]);
            }
            if let Some(bytes) = previous {
                replace(&bytes)?;
            } else {
                fs::remove_file(&unit)?;
            }
            let _ = run(&["daemon-reload"]);
            if active {
                let _ = run(&["restart", &name]);
            }
            return Err(error);
        }
    } else if previous.is_some() {
        run(&["disable", "--now", &name])?;
        fs::remove_file(unit)?;
        run(&["daemon-reload"])?;
    }
    Ok(())
}
#[cfg(any(target_os = "linux", test))]
pub(crate) fn linux_unit(server: &str, workspace: &str) -> String {
    let id = uuid::Uuid::new_v5(
        &uuid::Uuid::NAMESPACE_URL,
        format!("{server}:{workspace}").as_bytes(),
    );
    format!("kuromimi-{id}.service")
}
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn schedule(_: &Path, _: &Path, _: &str, _: &str, _: bool) -> Result<()> {
    Err("当前系统不支持桌面自动同步。".into())
}

#[cfg(test)]
mod sync_tests {
    use super::*;
    #[test]
    fn transfer_queues_and_file_locks_are_workspace_scoped() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut host = Host::delivery_check("codex")?;
        host.root = root.path().to_owned();
        fs::create_dir(host.root.join("private"))?;
        let a = json!({"server":"test","workspace":"/a"});
        let b = json!({"server":"test","workspace":"/b"});
        let mut queue = TransferQueue::default();
        let first = queue.acquire(transfer_id(&a)?);
        assert_ne!(first, queue.acquire(transfer_id(&b)?));
        assert_eq!(first, queue.acquire(transfer_id(&a)?));
        for item in [&a, &a, &b] {
            queue.release(transfer_id(item)?);
        }
        assert!(queue.assigned.is_empty());
        let guard = host.transfer_lock(&a)?;
        assert!(host.transfer_lock(&a).is_err());
        let other = host.transfer_lock(&b)?;
        assert!(host.global_lock()?.try_lock().is_err());
        drop((guard, other));
        host.global_lock()?.try_lock()?;
        Ok(())
    }
    #[test]
    fn linux_unit_escapes_paths_and_rolls_back_failed_reload() -> Result<()> {
        let root = tempfile::tempdir()?;
        let home = root.path().join("profile %u");
        let binary = home.join("path with spaces/mcp");
        let ws = "/research/$ROOT/one %n";
        let unit = root.path().join(linux_unit("demo", ws));
        let run = |enable, fail| {
            linux_schedule(root.path(), &home, &binary, "demo", ws, enable, |args| {
                if fail && args[0] == "restart" {
                    return Err("fixture failure".into());
                }
                Ok(())
            })
        };
        assert!(run(true, true).is_err());
        assert!(!unit.exists());
        run(true, false)?;
        let body = fs::read_to_string(&unit)?;
        assert!(body.contains("profile %%u/path with spaces/mcp\" --sync \"demo\" \"/research/$ROOT/one %%n\" --watch"));
        assert!(body.contains("ExecStart=\":/"));
        assert!(run(true, true).is_err());
        assert_eq!(body, fs::read_to_string(&unit)?);
        run(false, false)?;
        assert!(!unit.exists());
        Ok(())
    }
}
