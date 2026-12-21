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
struct Plan {
    folders: Vec<PathBuf>,
    changes: Vec<Value>,
    files: Value,
    total: usize,
    skipped: usize,
}
impl Plan {
    fn build(h: &Host, a: &Value, l: &Local, p: &Value) -> Result<Self> {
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
        let mut files = if p["partial"] == true || !exp.is_empty() {
            previous.clone()
        } else {
            json!({})
        };
        if p["partial"] == true {
            let touched: HashSet<_> = units
                .keys()
                .map(String::as_str)
                .chain(
                    p["removed"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str),
                )
                .collect();
            files.as_object_mut().unwrap().retain(|k, _| {
                !touched.contains(k.split('/').next().unwrap_or(""))
                    && !touched
                        .contains(k.split('/').take(2).collect::<Vec<_>>().join("/").as_str())
            });
        }
        let mut seen = HashSet::new();
        let mut folders = vec![];
        let mut changes = vec![];
        let mut skipped = 0;
        for (unit, entries) in units {
            let (experiment, group) = unit.split_once('/').unwrap_or((unit, ""));
            if (!exp.is_empty() && experiment != exp)
                || !windows_part(experiment)
                || !matches!(group, "" | "fig" | "tab" | "report")
                || (!module.is_empty() && !group.is_empty() && group != module)
                || unit.ends_with('/')
            {
                return Err("Unexpected experiment unit".into());
            }
            if l.skips(experiment) {
                continue;
            }
            let folder = l.base.join(unit);
            checked(&h.root, &folder)?;
            folders.push(folder);
            for (name, meta) in entries.as_object().ok_or("Invalid inventory")? {
                if !name.starts_with(&format!("{unit}/"))
                    || !valid_file(
                        name,
                        experiment,
                        if module.is_empty() { group } else { module },
                    )
                {
                    skipped += 1;
                    continue;
                }
                if !seen.insert(normal(name)) {
                    return Err("文件名冲突。".into());
                }
                let size = meta[0].as_u64().ok_or("Invalid file size")?;
                meta[1].as_u64().ok_or("Invalid file time")?;
                let path = l.base.join(name);
                checked(&h.root, &path)?;
                files[name] = meta.clone();
                let before = if path.try_exists()? {
                    let stat = path.metadata()?;
                    if !stat.is_file() {
                        return Err("文件与本地目录冲突。".into());
                    }
                    if matches(meta, &previous[name], &stat) {
                        continue;
                    }
                    Some(stat.len())
                } else {
                    None
                };
                let text = TEXT.contains(&ext(name).as_str())
                    && before.unwrap_or_default().max(size) <= 1 << 20;
                changes.push(json!({"path":name,"before":before,"after":size,"local":before.map(|_|path),"text":text}));
            }
        }
        Ok(Self {
            folders,
            changes,
            files,
            total: seen.len(),
            skipped,
        })
    }
    fn fetch(&self, c: &Client, l: &Local, items: &[&str]) -> Result<()> {
        let mut total = 0u64;
        let mut batch = vec![];
        for &name in items {
            let meta = &self.files[name];
            total = total
                .checked_add(meta[0].as_u64().unwrap())
                .ok_or("Unexpected length")?;
            batch.push(json!({"path":name,"mtime":meta[1],"size":meta[0]}))
        }
        let response = if items.len() == 1 {
            c.request(
                "file",
                &[
                    ("path", items[0]),
                    ("mtime", &self.files[items[0]][1].to_string()),
                ],
                None,
            )?
        } else {
            c.request("batch", &[], Some(&Value::Array(batch)))?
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
            let dest = l.base.join(name);
            let parent = dest.parent().ok_or("Invalid output")?;
            checked(l.base.parent().unwrap(), &dest)?;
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
            checked(l.base.parent().unwrap(), &dest)?;
            f.persist(dest)?;
        }
        Ok(())
    }
    fn apply(&self, h: &Host, c: &Client, l: &Local) -> Result<()> {
        if !l.source.exists() {
            save(&l.source, &l.identity)?
        }
        for path in &self.folders {
            checked(&h.root, path)?;
            fs::create_dir_all(path)?;
        }
        if !self.changes.is_empty() {
            let path = h.root.join("private/transfer.json");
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
                                if let Err(e) = self.fetch(c, l, group) {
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
        if self.files != l.previous()? {
            save(&l.source.with_extension("files.json"), &self.files)?
        }
        Ok(())
    }
}
impl Host {
    pub fn shared_lock(&self) -> Result<File> {
        let shared = if cfg!(windows) {
            lock(&self.root.join("private/sync.lock"))?
        } else {
            File::open(self.root.join("private"))?
        };
        shared.lock()?;
        Ok(shared)
    }
    fn watch(&self, a: &Value, scope: &Scope) -> Result<()> {
        use std::io::BufRead;
        let client = self.pool.connect(scope.clone())?;
        let apply = |since: &str| -> Result<String> {
            let _guard = self.shared_lock()?;
            let current = Scope::load(self, a)?.ok_or("同步未配置。")?;
            if current != client.scope {
                return Err("请重新选择工作区。".into());
            }
            let local = Local::load(self, field(a, "server")?, &client.scope)?;
            let params = [("since", since)];
            let packet =
                client.packet("index", if since.is_empty() { &[] } else { &params }, None)?;
            let revision = field(&packet, "rev")?;
            Plan::build(self, a, &local, &packet)?.apply(self, &client, &local)?;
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
            || !exp.is_empty() && (!windows_part(exp) || exp.starts_with('-'))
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
        let transfer = op == "sync_outputs";
        let _locks = if transfer {
            let active = lock(&self.root.join("cache/active-shared-sync.lock"))?;
            match active.try_lock() {
                Err(fs::TryLockError::WouldBlock) => {
                    let mut msg = fail("已有相同操作正在进行。");
                    msg["structuredContent"] = json!({"busy":true});
                    return Ok(Some(msg));
                }
                Err(e) => return Err(e.into()),
                Ok(()) => (),
            }
            Some((active, self.shared_lock()?))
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
        let plan = Plan::build(self, a, &local, &packet)?;
        let data = match op {
            "review_sync" => {
                let exps = packet["experiments"]
                    .as_array()
                    .ok_or("Missing experiments")?
                    .iter()
                    .filter(|s| s.as_str().is_some_and(|n| !local.skips(n)))
                    .collect::<Vec<_>>();
                json!({"id":c.scope.id,"experiments":exps,"total":plan.total,"changes":plan.changes,"skipped":plan.skipped})
            }
            "review_diff" => {
                let name = field(a, "path")?;
                if !plan
                    .changes
                    .iter()
                    .any(|item| item["path"] == name && item["text"] == true)
                {
                    return Err("请选择待同步的文本文件，最大 1 MiB".into());
                }
                diff(self, &c, &local, name, &plan.files[name])?
            }
            _ => {
                let units = packet["units"].as_object().unwrap().len();
                if units == 0 && !exp.is_empty() {
                    return Err("没有可同步的成果。".into());
                }
                if transfer {
                    plan.apply(self, &c, &local)?
                }
                let output = format!(
                    "{units} units, {} eligible, {} updates, {} excluded. Destination {}\n",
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
        if enable {
            let scope = Scope::load(self, a)?.ok_or("请先连接同步服务。")?;
            self.pool.connect(scope)?.packet("summary", &[], None)?;
        }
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
        schedule(&self.root, &binary, server, workspace, enable)?;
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
#[cfg(not(any(windows, target_os = "macos")))]
fn schedule(_: &Path, _: &Path, _: &str, _: &str, _: bool) -> Result<()> {
    Err("当前系统不支持桌面自动同步。".into())
}
