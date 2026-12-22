use super::*;
use cap_std::{ambient_authority, fs::Dir};
use notify::{EventKind, RecursiveMode::NonRecursive, Watcher};
use std::{collections::BTreeSet as Set, io, sync::mpsc};
pub type Meta = [i64; 4];
#[derive(Default, Clone, PartialEq)]
pub struct Unit {
    pub files: Map<Meta>,
    manual: Map<Meta>,
    pub dirs: Map<u64>,
    pub stages: Map<u64>,
}
#[derive(Default)]
pub struct Index {
    pub units: Map<Unit>,
    formats: Set<String>,
    pub history: Vec<Value>,
    pub revision: String,
    prev: String,
    changed: Set<String>,
    pub broken: bool,
}
pub struct Project {
    pub a: Access,
    pub index: std::sync::RwLock<Index>,
    pub files: tokio::sync::watch::Sender<String>,
    pub activity: tokio::sync::watch::Sender<String>,
    pub activity_lock: Mutex<()>,
}
pub fn safe(k: &str) -> bool {
    !k.is_empty()
        && !k.starts_with(['.', '~'])
        && !k.contains(['/', ':', '\\', '\r', '\n'])
        && !matches!(
            k.to_ascii_lowercase().as_str(),
            "raw" | "__pycache__" | "node_modules" | "venv"
        )
}
pub fn stage(k: &str) -> bool {
    safe(k)
        && !k.starts_with("__")
        && !k.ends_with([' ', '.'])
        && !matches!(k.to_ascii_lowercase().as_str(), "fig" | "tab" | "report")
}
fn allowed(name: &str, group: &str) -> bool {
    let name = name.to_ascii_lowercase();
    if !safe(&name) || name.ends_with(".tmp.csv") || name.ends_with(".partial.csv") {
        return false;
    }
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    let fig = matches!(
        ext,
        "pdf"
            | "png"
            | "svg"
            | "jpg"
            | "jpeg"
            | "eps"
            | "tif"
            | "tiff"
            | "webp"
            | "gif"
            | "mp4"
            | "webm"
    );
    let tab = matches!(ext, "csv" | "tsv" | "xlsx" | "parquet" | "json" | "jsonl");
    let report = matches!(
        ext,
        "json"
            | "jsonl"
            | "md"
            | "markdown"
            | "pdf"
            | "html"
            | "htm"
            | "txt"
            | "docx"
            | "tex"
            | "rst"
            | "ipynb"
            | "py"
            | "rs"
            | "cpp"
            | "js"
            | "ts"
            | "yaml"
            | "yml"
            | "toml"
            | "xml"
            | "log"
    );
    match group {
        "fig" => fig,
        "tab" => tab,
        "report" => report,
        "" => fig || tab || report,
        _ => false,
    }
}
fn meta(m: &fs::Metadata) -> io::Result<Meta> {
    let ts = m
        .modified()?
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?
        .as_nanos() as i64;
    Ok([m.len() as i64, ts, ts, 0])
}
fn created(m: &fs::Metadata) -> u64 {
    m.created()
        .or_else(|_| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |v| v.as_millis() as u64)
}
fn regular(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !m.is_symlink()
}
fn directory(p: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(p) {
        Ok(m) => Ok(regular(&m) && m.is_dir()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}
pub fn open(root: &Path, name: &str) -> Result<fs::File> {
    open_checked(root, name, false)
}
fn component(k: &str) -> bool {
    !k.is_empty()
        && !matches!(k, "." | "..")
        && !k.contains(['/', ':', '\\'])
        && !k.chars().any(char::is_control)
}
fn open_checked(root: &Path, name: &str, published: bool) -> Result<fs::File> {
    let dir = Dir::open_ambient_dir(root, ambient_authority()).map_err(|_| STALE)?;
    let mut p = PathBuf::new();
    for n in name.split('/') {
        if !component(n) || (!published && n != ".explore" && !safe(n)) {
            return Err(MISSING);
        }
        p.push(n);
        if !regular(&fs::symlink_metadata(root.join(&p)).map_err(|_| MISSING)?) {
            return Err(MISSING);
        }
    }
    if !fs::symlink_metadata(root.join(&p)).is_ok_and(|m| m.is_file()) {
        return Err(MISSING);
    }
    let file = dir.open(&p).map_err(|_| MISSING)?.into_std();
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err(MISSING);
    }
    Ok(file)
}
fn history(root: &Path) -> Result<Value> {
    match fs::symlink_metadata(root.join(".explore")) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(json!({"versions":[],"revision":"initial"}))
        }
        Ok(m) if m.is_dir() && regular(&m) => (),
        _ => return Err(STALE),
    }
    let v: Value =
        serde_json::from_reader(open(root, ".explore/index.json")?).map_err(|_| STALE)?;
    if !v["versions"].is_array() {
        return Err(STALE);
    }
    Ok(v)
}
// Only an administrator can opt files into publication. The policy lives
// outside the workspace so experiment output cannot expand its own scope.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default, deny_unknown_fields)]
struct Outputs {
    extensions: Set<String>,
    manual: Set<String>,
}
impl Outputs {
    fn load(a: &Access) -> io::Result<Self> {
        let p = a.dir().join("outputs.json");
        if !p.try_exists()? {
            return Ok(Self::default());
        }
        if !regular(&fs::symlink_metadata(&p)?) {
            return Err(io::Error::other("linked policy"));
        }
        let mut config: Self =
            serde_json::from_reader(fs::File::open(p)?).map_err(io::Error::other)?;
        config.extensions = config
            .extensions
            .into_iter()
            .map(|s| s.trim_start_matches('.').to_ascii_lowercase())
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric()))
            .collect();
        Ok(config)
    }
    fn format(&self, n: &str) -> bool {
        n.rsplit_once('.')
            .is_some_and(|(_, ext)| self.extensions.contains(&ext.to_ascii_lowercase()))
    }
    fn requested(&self, path: &str) -> bool {
        let prefix = format!("{path}/");
        self.manual.contains(path)
            || self
                .manual
                .range(prefix.clone()..)
                .next()
                .is_some_and(|s| s.starts_with(&prefix))
    }
}
// Policy changes are made through the leased desktop panel by the device
// administrator. Compare the previous policy under the same lock as ACL edits.
pub fn policy(a: &Access, key: &str, changes: Option<&[u8]>) -> Result<Value> {
    if a.admin != key {
        return Err(DENIED);
    }
    let revision = |p: &Outputs| digest(&json!(p).to_string());
    struct Guard(PathBuf);
    impl Drop for Guard {
        fn drop(&mut self) {
            let _ = fs::remove_dir(&self.0);
        }
    }
    let _guard = if changes.is_some() {
        let lock = PathBuf::from(format!("access/.{}.lock", a.id));
        fs::create_dir(&lock).map_err(|_| STALE)?;
        let guard = Guard(lock);
        let current = Access::load(&a.id)?;
        if current.access_revision != a.access_revision
            || current.admin != key
            || current.root != a.root
            || current.workspace != a.workspace
        {
            return Err(STALE);
        }
        Some(guard)
    } else {
        None
    };
    let mut config = Outputs::load(a).map_err(|_| BUSY)?;
    if let Some(data) = changes {
        let request: Value = serde_json::from_slice(data).map_err(|_| BAD)?;
        if request["revision"] != revision(&config) {
            return Err(STALE);
        }
        let next: Outputs = serde_json::from_value(request["policy"].clone()).map_err(|_| BAD)?;
        if next.extensions.iter().any(|ext| {
            ext.is_empty()
                || !ext
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        }) {
            return Err(BAD);
        }
        for path in &next.manual {
            if !path.split_once('/').is_some_and(|(exp, _)| safe(exp))
                || !path.split('/').all(component)
            {
                return Err(BAD);
            }
            if !config.manual.contains(path) {
                open_checked(&a.root, &format!("outputs/{path}"), true)?;
            }
        }
        save(&a.dir().join("outputs.json"), &next)?;
        config = next;
    }
    Ok(json!({"id":a.id,"workspace":a.workspace,"revision":revision(&config),"policy":config}))
}
struct Scan {
    config: Outputs,
    watcher: notify::RecommendedWatcher,
    dirs: Set<PathBuf>,
}
impl Scan {
    fn watch(&mut self, path: &Path) -> io::Result<bool> {
        if !directory(path)? {
            return Ok(false);
        }
        if self.dirs.insert(path.into()) {
            self.watcher
                .watch(path, NonRecursive)
                .map_err(io::Error::other)?
        }
        Ok(true)
    }
    fn outputs(&mut self, root: &Path, key: &str, u: &mut Unit) -> io::Result<()> {
        let p = root.join("outputs").join(key);
        if !self.watch(&p)? {
            return Ok(());
        }
        u.dirs
            .insert(key.into(), created(&fs::symlink_metadata(&p)?));
        for e in fs::read_dir(p)? {
            let e = e?;
            let Some(n) = e.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let name = format!("{key}/{n}");
            if !component(&n) {
                continue;
            }
            let ordinary = name.split('/').all(safe);
            if !ordinary && !self.config.requested(&name) {
                continue;
            }
            let m = fs::symlink_metadata(e.path())?;
            if !regular(&m) {
                continue;
            }
            if m.is_dir() {
                self.outputs(root, &name, u)?
            } else if m.is_file() {
                let lower = n.to_ascii_lowercase();
                let temporary = lower.ends_with(".partial.csv") || lower.ends_with(".tmp.csv");
                let explicit = self.config.manual.contains(&name);
                if !ordinary && !explicit {
                    continue;
                }
                if !temporary && !explicit && !allowed(&n, "") && !self.config.format(&n) {
                    continue;
                }
                if temporary || explicit {
                    u.manual.insert(name, meta(&m)?);
                } else {
                    u.files.insert(name, meta(&m)?);
                }
            }
        }
        Ok(())
    }
    fn unit(&mut self, root: &Path, n: &str) -> io::Result<Unit> {
        let mut u = Unit::default();
        let p = root.join("experiments").join(n);
        if !self.watch(&p)? {
            return Err(io::Error::other("missing experiment"));
        }
        u.stages
            .insert(n.into(), created(&fs::symlink_metadata(&p)?));
        for e in fs::read_dir(&p)? {
            let e = e?;
            let name = e.file_name().to_string_lossy().into_owned();
            if stage(&name) && directory(&e.path())? {
                u.stages.insert(
                    format!("{n}/{name}"),
                    created(&fs::symlink_metadata(e.path())?),
                );
            }
        }
        if directory(&root.join("outputs"))? {
            self.outputs(root, n, &mut u)?
        }
        Ok(u)
    }
    fn load(&mut self, a: &Access) -> io::Result<Index> {
        let root = &a.root;
        self.config = Outputs::load(a)?;
        let mut x = Index {
            formats: self.config.extensions.clone(),
            revision: random(),
            ..Default::default()
        };
        self.watch(root)?;
        self.watch(&root.join("outputs"))?;
        self.watch(&root.join(".explore"))?;
        x.history = history(root).map_err(|_| io::Error::other("invalid history"))?["versions"]
            .take()
            .as_array()
            .unwrap()
            .clone();
        let d = root.join("experiments");
        if self.watch(&d)? {
            for e in fs::read_dir(d)? {
                let e = e?;
                let n = e.file_name().to_string_lossy().into_owned();
                if safe(&n) && directory(&e.path())? {
                    x.units.insert(n.clone(), self.unit(root, &n)?);
                }
            }
        }
        Ok(x)
    }
}
impl Project {
    pub fn start(a: Access) -> Result<Arc<Self>> {
        let (tx, rx) = mpsc::channel();
        let mut scan = Scan {
            config: Outputs::default(),
            watcher: notify::recommended_watcher(move |e| {
                let _ = tx.send(e);
            })
            .map_err(|_| BUSY)?,
            dirs: Set::new(),
        };
        let inbox = fs::canonicalize(".")
            .map_err(|_| BUSY)?
            .join(a.dir())
            .join("inbox");
        fs::create_dir_all(&inbox).map_err(|_| BUSY)?;
        scan.watch(&inbox).map_err(|_| BUSY)?;
        let policy = inbox.parent().unwrap().join("outputs.json");
        scan.watch(policy.parent().unwrap()).map_err(|_| BUSY)?;
        let x = scan.load(&a).map_err(|_| BUSY)?;
        let p = Arc::new(Self {
            files: tokio::sync::watch::channel(x.revision.clone()).0,
            activity: tokio::sync::watch::channel(random()).0,
            a,
            index: std::sync::RwLock::new(x),
            activity_lock: Mutex::new(()),
        });
        let weak = Arc::downgrade(&p);
        std::thread::spawn(move || loop {
            let Ok(first) = rx.recv_timeout(Duration::from_secs(30)) else {
                if weak.upgrade().is_none() {
                    break;
                }
                continue;
            };
            let Some(p) = weak.upgrade() else { break };
            std::thread::sleep(Duration::from_millis(140));
            let (mut full, mut receipts, mut dirty, mut edited) = (false, false, Set::new(), false);
            for event in std::iter::once(first).chain(rx.try_iter()) {
                let Ok(ev) = event else {
                    full = true;
                    continue;
                };
                if ev.need_rescan() {
                    full = true
                }
                if matches!(ev.kind, EventKind::Access(_)) {
                    continue;
                }
                for path in ev.paths {
                    if path == policy {
                        full = true;
                        continue;
                    }
                    if path.starts_with(&inbox) {
                        if path.extension().is_some_and(|e| e == "json") && path.exists() {
                            receipts = true
                        }
                        continue;
                    }
                    if !path.is_dir() {
                        scan.dirs.retain(|d| !d.starts_with(&path));
                    }
                    let Ok(rel) = path.strip_prefix(&p.a.root) else {
                        continue;
                    };
                    let parts: Vec<_> = rel.iter().filter_map(|c| c.to_str()).collect();
                    match parts.as_slice() {
                        ["outputs", name, rest @ ..]
                            if safe(name)
                                && (rest.iter().all(|n| safe(n))
                                    || scan.config.requested(&parts[1..].join("/"))) =>
                        {
                            dirty.insert(name.to_string());
                        }
                        ["experiments", name, child] if stage(child) => {
                            dirty.insert(name.to_string());
                        }
                        ["experiments", _] | ["experiments"] | ["outputs"] | [".explore"] | [] => {
                            full = true
                        }
                        [".explore", "index.json"] => edited = true,
                        _ => (),
                    }
                }
            }
            if edited || full || !dirty.is_empty() {
                if p.refresh(&mut scan, full, &dirty, edited).is_err() {
                    std::thread::sleep(Duration::from_millis(250));
                    if p.refresh(&mut scan, true, &dirty, false).is_err() {
                        p.index.write().unwrap().broken = true;
                        p.files.send_replace(random());
                        p.activity.send_replace(random());
                        break;
                    }
                }
            }
            if edited || full || receipts {
                if let Ok(a) = Access::load(&p.a.id) {
                    if a.root == p.a.root && a.workspace == p.a.workspace && a.admin == p.a.admin {
                        let _ = p.activity(&a, &a.admin, "");
                    }
                }
            }
        });
        Ok(p)
    }
    fn refresh(
        &self,
        scan: &mut Scan,
        full: bool,
        dirty: &Set<String>,
        edited: bool,
    ) -> io::Result<()> {
        if full {
            let x = scan.load(&self.a)?;
            *self.index.write().unwrap() = x;
        } else {
            let mut next = Map::new();
            for n in dirty {
                if self.index.read().unwrap().units.contains_key(n) {
                    let u = scan.unit(&self.a.root, n)?;
                    if self.index.read().unwrap().units[n] != u {
                        next.insert(n.clone(), u);
                    }
                }
            }
            // Editing a goal, verdict or mainline does not change the file tree.
            let versions = if edited {
                let h = history(&self.a.root).map_err(|_| io::Error::other("invalid history"))?;
                let rows = h["versions"]
                    .as_array()
                    .ok_or_else(|| io::Error::other("missing versions"))?;
                (rows != &self.index.read().unwrap().history).then(|| rows.clone())
            } else {
                None
            };
            if next.is_empty() && versions.is_none() {
                return Ok(());
            }
            let mut x = self.index.write().unwrap();
            if let Some(rows) = versions {
                x.history = rows;
                x.prev.clear();
            } else {
                x.prev = x.revision.clone();
            }
            x.revision = random();
            x.changed = next.keys().cloned().collect();
            x.units.extend(next);
        }
        self.files
            .send_replace(self.index.read().unwrap().revision.clone());
        self.activity.send_replace(random());
        Ok(())
    }
}
impl Index {
    pub fn matches(&self, name: &str, v: usize) -> bool {
        if !self.units.contains_key(name) {
            return false;
        }
        let has = |row: &Value, key: &str| {
            row[key].as_array().is_some_and(|vals| {
                vals.iter()
                    .filter_map(Value::as_str)
                    .any(|n| n == name || v == 0 && n.to_lowercase() == name.to_lowercase())
            })
        };
        if v > 0 {
            return v < self.history.len()
                && has(&self.history[v - 1], "experiments")
                && !has(&self.history[v - 1], "archived");
        }
        !self
            .history
            .iter()
            .take(self.history.len().saturating_sub(1))
            .any(|row| has(row, "experiments"))
    }
    fn names(&self, v: usize) -> Vec<&String> {
        self.units.keys().filter(|n| self.matches(n, v)).collect()
    }
    pub fn list(&self, a: &Access, q: &Map<String>, v: usize) -> Result<Value> {
        let group = param(q, "module");
        if v > 0 && v >= self.history.len() || !matches!(group, "" | "fig" | "tab" | "report") {
            return Err(STALE);
        }
        let partial =
            !self.prev.is_empty() && !self.changed.is_empty() && self.prev == param(q, "since");
        let names = self.names(v);
        let mut units = Map::new();
        let mut manual = Vec::new();
        for n in &names {
            if param(q, "names") == "1" {
                break;
            }
            if partial && !self.changed.contains(*n)
                || q.get("experiment")
                    .is_some_and(|e| !e.is_empty() && e != *n)
            {
                continue;
            }
            let unit = &self.units[*n];
            if unit.dirs.is_empty() {
                continue;
            }
            let show_manual = param(q, "manual") == "1" && param(q, "experiment") == n.as_str();
            if show_manual {
                manual.extend(unit.manual.keys().cloned());
            }
            let entries: Map<_> = unit
                .files
                .iter()
                .chain(unit.manual.iter().filter(|_| show_manual))
                .filter(|(k, _)| group.is_empty() || allowed(k.rsplit('/').next().unwrap(), group))
                .map(|(k, v)| (k.clone(), v))
                .collect();
            units.insert((*n).clone(), entries);
        }
        let removed: Vec<_> = self
            .changed
            .iter()
            .filter(|k| partial && !units.contains_key(*k))
            .collect();
        Ok(
            json!({"id":a.id,"workspace":a.workspace,"versionCount":self.history.len(),"experiments":names,"units":units,"manual":manual,"extensions":self.formats,"rev":self.revision,"partial":partial,"removed":removed}),
        )
    }
    pub fn file(&self, a: &Access, name: &str, v: usize, mtime: i64) -> Result<(fs::File, Meta)> {
        let exp = name.split('/').next().ok_or(MISSING)?;
        if !self.matches(exp, v) {
            return Err(MISSING);
        }
        let m = *self.units[exp]
            .files
            .get(name)
            .or_else(|| self.units[exp].manual.get(name))
            .ok_or(MISSING)?;
        if m[1] != mtime {
            return Err(STALE);
        }
        let file = open_checked(&a.root, &format!("outputs/{name}"), true)?;
        check(&file, m)?;
        Ok((file, m))
    }
    pub fn summary(&self, a: &Access, key: &str) -> Result<Value> {
        let h = history(&a.root)?;
        let names = self.names(0);
        let rows = h["versions"].as_array().ok_or(STALE)?;
        if rows != &self.history {
            return Err(STALE);
        }
        let mut versions = vec![];
        for row in rows {
            let mut v = json!({"attachments":[],"archived":[],"basis":[]});
            for k in [
                "version",
                "title",
                "summary",
                "basis",
                "date",
                "updated",
                "baseline",
                "experiments",
                "archived",
            ] {
                copy_public_field(&mut v, row, k)?;
            }
            versions.push(v)
        }
        if let Some(v) = versions.last_mut() {
            v["experiments"] = json!(names)
        }
        let mut leaves = Map::new();
        if let Some(entries) = h["leaves"].as_object() {
            for (n, l) in entries {
                let mut leaf = json!({});
                for k in ["summary", "verdict", "included", "hypothesis", "evidence"] {
                    copy_public_field(&mut leaf, l, k)?;
                }
                leaves.insert(n.clone(), leaf);
            }
        }
        Ok(
            json!({"id":a.id,"workspace":a.workspace,"versions":versions,"experiments":names,"revision":h["revision"].as_str().unwrap_or("initial"),"goal":h["goal"].as_str().unwrap_or(""),"leaves":leaves,"role":a.role(key),"accessRevision":a.access_revision,"pending":a.pending(key)}),
        )
    }
}
// A public summary must never forward nested private data from a malformed field.
fn copy_public_field(dst: &mut Value, src: &Value, key: &str) -> Result<()> {
    let value = &src[key];
    if value.is_null() {
        return Ok(());
    }
    let valid = match key {
        "version" => value.is_u64(),
        "baseline" | "included" => value.is_boolean(),
        "basis" | "experiments" | "archived" | "evidence" => value
            .as_array()
            .is_some_and(|a| a.iter().all(Value::is_string)),
        _ => value.is_string(),
    };
    if !valid {
        return Err(STALE);
    }
    dst[key] = value.clone();
    Ok(())
}
pub fn check(f: &fs::File, m: Meta) -> Result<()> {
    if f.metadata().and_then(|s| meta(&s)).map_err(|_| STALE)? != m {
        return Err(STALE);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manual_files_never_enter_automatic_inventory() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        let access: Access =
            serde_json::from_value(json!({"id":"study","workspace":root,"root":root,"admin":"a"}))
                .unwrap();
        fs::create_dir_all(root.join("experiments/demo")).unwrap();
        fs::create_dir_all(root.join("outputs/demo/raw")).unwrap();
        for name in [
            "raw/authorized.csv",
            "raw/private.csv",
            "~trace.json",
            "data.tmp.csv",
            "result.abc",
            "hidden.xyz",
            ".notes.md",
        ] {
            fs::write(root.join("outputs/demo").join(name), b"data").unwrap();
        }
        let mut scan=Scan{
            watcher:notify::recommended_watcher(|_|{}).unwrap(),
            dirs:Set::new(),
            config:serde_json::from_value(json!({"extensions":["abc"],"manual":["demo/raw/authorized.csv","demo/~trace.json"]})).unwrap()
        };
        let mut x = Index::default();
        let unit = scan.unit(root, "demo").unwrap();
        assert_eq!(unit.files.len(), 1);
        assert!(unit.files.contains_key("demo/result.abc"));
        assert_eq!(unit.manual.len(), 3);
        x.units.insert("demo".into(), unit);
        let q = Map::from([("experiment".to_owned(), "demo".to_owned())]);
        assert_eq!(
            x.list(&access, &q, 0).unwrap()["units"]["demo"]
                .as_object()
                .unwrap()
                .len(),
            1
        );
        let mut manual = q;
        manual.insert("manual".into(), "1".into());
        let listing = x.list(&access, &manual, 0).unwrap();
        assert_eq!(listing["manual"].as_array().unwrap().len(), 3);
        let meta = &listing["units"]["demo"]["demo/raw/authorized.csv"];
        assert!(x
            .file(
                &access,
                "demo/raw/authorized.csv",
                0,
                meta[1].as_i64().unwrap()
            )
            .is_ok());
        assert!(x.file(&access, "demo/raw/private.csv", 0, 0).is_err());
    }
    #[test]
    fn frozen_and_current_files_never_mix() {
        let mut x = Index::default();
        x.history = vec![
            json!({"experiments":["past","gone"],"archived":["gone"]}),
            json!({}),
        ];
        for k in ["past", "gone", "live"] {
            x.units.insert(k.into(), Unit::default());
        }
        assert_eq!(x.names(0), vec!["live"]);
        assert_eq!(x.names(1), vec!["past"]);
        assert!(x.names(2).is_empty());
        assert!(!safe("RAW") && !safe(".archive") && !allowed("a.partial.csv", ""));
        assert!(allowed("plot.HTML", "") && allowed("metrics.htm", "report"));
        assert!(allowed("a.csv", "tab") && !allowed("a.csv", "fig"));
    }
}
