// A listing is a short-lived capability scoped to an edition and a connection.
// The desktop never accepts a caller-supplied absolute file name.
use crate::{host::*, transport::*};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;

const LIMIT: u64 = 24 << 20;
const CHUNK: usize = 384 << 10;
const FIG: &[&str] = &[
    "pdf", "png", "svg", "jpg", "jpeg", "eps", "tif", "tiff", "webp", "gif", "mp4", "webm",
];
const TAB: &[&str] = &["csv", "tsv", "xlsx", "parquet", "json", "jsonl"];
const REPORT: &[&str] = &[
    "py", "rs", "cpp", "js", "ts", "yaml", "yml", "toml", "xml", "log", "json", "jsonl", "md",
    "markdown", "pdf", "html", "htm", "txt", "docx", "tex", "rst", "ipynb",
];
pub const TEXT: &[&str] = &[
    "py", "rs", "cpp", "js", "ts", "yaml", "yml", "toml", "xml", "log", "tsv", "json", "jsonl",
    "csv", "md", "markdown", "txt", "tex", "rst", "htm", "html",
];
pub fn normal(s: &str) -> String {
    s.nfc().case_fold().collect()
}
pub fn ext(s: &str) -> String {
    s.rsplit_once('.')
        .map(|p| p.1.to_ascii_lowercase())
        .unwrap_or_default()
}
pub fn windows_part(p: &str) -> bool {
    let n = p
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !p.is_empty()
        && !p.starts_with('.')
        && !p.ends_with([' ', '.'])
        && !p.contains(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])
        && !p.chars().any(|c| c.is_control())
        && !matches!(
            n.as_str(),
            "NUL" | "CON" | "PRN" | "AUX" | "CONIN$" | "CONOUT$"
        )
        && !n
            .strip_prefix("LPT")
            .or_else(|| n.strip_prefix("COM"))
            .is_some_and(|s| s.chars().count() == 1 && "123456789¹²³".contains(s))
}
pub fn valid_file(name: &str, exp: &str, group: &str) -> bool {
    published_format(name, exp, group, &Value::Null)
}
pub fn published_format(name: &str, exp: &str, group: &str, packet: &Value) -> bool {
    let mut parts = name.split('/');
    if exp.is_empty() || exp.starts_with('.') || parts.next() != Some(exp) || !name.contains('/') {
        return false;
    }
    if name.split('/').any(|p| {
        p.is_empty()
            || p.starts_with(['.', '~'])
            || p.contains(['\\', ':', '\n', '\r', '\0'])
            || matches!(
                p.to_ascii_lowercase().as_str(),
                "raw" | "__pycache__" | "venv" | "node_modules"
            )
            || cfg!(windows) && !windows_part(p)
    }) {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    let ext = ext(&lower);
    let t = &ext.as_str();
    !lower.ends_with(".tmp.csv")
        && !lower.ends_with(".partial.csv")
        && match group {
            // Legacy services may key units by physical directory, including HTML charts.
            "fig" | "tab" if matches!(ext.as_str(), "htm" | "html") => true,
            "fig" => FIG.contains(t),
            "tab" => TAB.contains(t),
            "report" => REPORT.contains(t),
            "" => {
                FIG.contains(t)
                    || TAB.contains(t)
                    || REPORT.contains(t)
                    || (!ext.is_empty()
                        && ext.bytes().all(|b| b.is_ascii_alphanumeric())
                        && packet["extensions"]
                            .as_array()
                            .is_some_and(|a| a.iter().any(|x| x == &ext)))
            }
            _ => false,
        }
}
fn manual_path(name: &str, exp: &str) -> bool {
    name.split_once('/')
        .is_some_and(|(first, _)| first == exp && windows_part(first))
        && name.split('/').all(|p| {
            !p.is_empty()
                && !matches!(p, "." | "..")
                && !p.contains(['\\', ':'])
                && !p.chars().any(char::is_control)
        })
}
pub fn checked(root: &Path, path: &Path) -> Result<()> {
    if !path.starts_with(root) {
        return Err("无效的本地同步目录。".into());
    }
    for parent in path.ancestors().take_while(|&p| p != root) {
        if parent.is_symlink() {
            return Err("同步目录不能使用链接。".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if fs::symlink_metadata(parent).is_ok_and(|m| m.file_attributes() & 0x400 != 0) {
                return Err("同步目录不能使用链接。".into());
            }
        }
    }
    Ok(())
}
pub struct Local {
    pub base: PathBuf,
    pub source: PathBuf,
    pub identity: Value,
    pub excluded: Vec<String>,
    pub enabled: bool,
}
impl Local {
    pub fn load(h: &Host, server: &str, s: &Scope) -> Result<Self> {
        Self::load_id(h, server, &s.id, &s.workspace)
    }
    pub fn load_id(h: &Host, server: &str, id: &str, workspace: &str) -> Result<Self> {
        if !valid_id(server)
            || !valid_id(id)
            || cfg!(windows) && (!windows_part(server) || !windows_part(id))
        {
            return Err("无效的工作区标识。".into());
        }
        let base = h
            .root
            .join("workspaces")
            .join(server)
            .join(id)
            .join("outputs");
        checked(&h.root, &base)?;
        let source = h
            .root
            .join("private")
            .join(format!("sync-{server}-{}.json", id));
        let identity = json!({"server":server,"workspace":workspace});
        if source.is_symlink() || source.try_exists()? && read(&source)? != identity {
            return Err("工作区归属已更改。".into());
        }
        let excl = source.with_extension("excluded.json");
        let excluded = if excl.try_exists()? {
            let v = read(&excl)?;
            if v["scope"] != identity {
                return Err("本地排除列表与工作区不匹配。".into());
            }
            serde_json::from_value(v["names"].clone())?
        } else {
            vec![]
        };
        let enabled = enabled(h, server, workspace);
        Ok(Self {
            base,
            source,
            identity,
            excluded,
            enabled,
        })
    }
    pub fn automatic(&self) -> Result<Vec<String>> {
        let v = optional(&self.source.with_extension("automatic.json"))?;
        if v.get("scope").is_none() {
            return Ok(vec![]);
        }
        if v["scope"] != self.identity {
            return Err("自动同步范围已变化。".into());
        }
        Ok(serde_json::from_value(v["names"].clone())?)
    }
    pub fn skips(&self, exp: &str) -> bool {
        self.excluded.iter().any(|n| normal(n) == normal(exp))
    }
    pub fn previous(&self) -> Result<Value> {
        if self.source.exists() {
            optional(&self.source.with_extension("files.json"))
        } else {
            Ok(json!({}))
        }
    }
    pub fn status(&self) -> Value {
        json!({"supported":cfg!(any(windows,target_os="macos",target_os="linux")),"windows":cfg!(windows),"enabled":self.enabled,"excluded":self.excluded})
    }
}
pub fn matches(meta: &Value, previous: &Value, local: &fs::Metadata) -> bool {
    let Ok(t) = local
        .modified()
        .and_then(|t| t.duration_since(UNIX_EPOCH).map_err(std::io::Error::other))
    else {
        return false;
    };
    meta[0].as_u64() == Some(local.len())
        && meta[1].as_u64().map(|n| n / 1_000_000_000) == Some(t.as_secs())
        && (previous.is_null()
            || previous == meta
            || meta[3] == 0 && previous[0] == meta[0] && previous[1] == meta[1])
}
#[derive(Debug, PartialEq)]
struct Stamp(u64, SystemTime, u64);
fn stamp(m: &fs::Metadata) -> Result<Stamp> {
    #[cfg(unix)]
    let inode = {
        use std::os::unix::fs::MetadataExt;
        m.ino()
    };
    #[cfg(not(unix))]
    let inode = 0;
    Ok(Stamp(m.len(), m.modified()?, inode))
}
struct Listing {
    when: Instant,
    token: String,
    server: String,
    scope: Scope,
    experiment: String,
    version: String,
    records: HashMap<String, (Value, Option<Stamp>)>,
}
#[derive(Default)]
pub struct Reader {
    listings: VecDeque<Listing>,
    buffer: Option<(String, String, Vec<u8>)>,
}
impl Reader {
    fn index(&mut self, h: &Host, a: &Value, c: &Client, local: &Local) -> Result<Value> {
        let version = a["version"].as_str().unwrap_or("");
        if !version.is_empty()
            && (version.starts_with('0') || !version.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err("无效的历史版本。".into());
        }
        let exp = a["experiment"].as_str().unwrap_or("");
        let mut query = if exp.is_empty() {
            vec![("names", "1")]
        } else {
            vec![("experiment", exp)]
        };
        if !version.is_empty() {
            query.push(("version", version))
        }
        let include_manual = a["includeManual"] == true && !exp.is_empty();
        if include_manual {
            query.push(("manual", "1"));
        }
        let packet = c.packet("index", &query, None)?;
        let manual: HashSet<&str> = packet["manual"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let mut data = local.status();
        data["automatic"] = json!(local.automatic().ok());
        let historical = !version.is_empty();
        for k in ["id", "experiments", "versionCount", "canPublish"] {
            data[k] = packet[k].clone()
        }
        data["historical"] = json!(historical);
        data["files"] = json!([]);
        if !packet["experiments"]
            .as_array()
            .is_some_and(|n| n.contains(&a["experiment"]))
        {
            return Ok(data);
        }
        let mut records = HashMap::new();
        let mut counts = HashMap::new();
        for entries in packet["units"]
            .as_object()
            .ok_or("Invalid inventory")?
            .values()
            .filter_map(Value::as_object)
        {
            for name in entries.keys() {
                *counts.entry(normal(name)).or_insert(0usize) += 1;
            }
        }
        let remote_only = historical || local.skips(exp);
        let previous = if remote_only {
            Value::Null
        } else {
            local.previous()?
        };
        let mut skipped = 0;
        for (unit, entries) in packet["units"].as_object().ok_or("Invalid inventory")? {
            let group = if unit == exp {
                ""
            } else {
                unit.strip_prefix(&format!("{exp}/"))
                    .filter(|g| matches!(*g, "fig" | "report" | "tab"))
                    .ok_or("Unexpected experiment unit")?
            };
            for (name, meta) in entries.as_object().ok_or("Invalid files")? {
                let manual_file = manual.contains(name.as_str());
                if !name.starts_with(&format!("{unit}/"))
                    || if manual_file {
                        !include_manual || !manual_path(name, exp)
                    } else {
                        !published_format(name, exp, group, &packet)
                    }
                {
                    skipped += 1;
                    continue;
                }
                let collision = counts[&normal(name)] > 1;
                if collision {
                    skipped += 1;
                }
                let size = meta[0].as_u64().ok_or("Invalid file size")?;
                let mut entry = json!({"path":name,"size":size,"pending":false});
                if a.get("includeManual").is_some() {
                    entry["mtime"] = json!(meta[1].to_string());
                }
                if manual_file {
                    entry["manual"] = json!(true);
                }
                let mut original = None;
                if !remote_only && !manual_file && !collision {
                    let path = local.base.join(name);
                    checked(&h.root, &path)?;
                    entry["local"] = Value::Null;
                    entry["diff"] = json!(false);
                    entry["pending"] = json!(true);
                    if path.is_file() {
                        let st = path.metadata()?;
                        entry["local"] = json!(path);
                        if matches(meta, &previous[name], &st) {
                            entry["pending"] = json!(false);
                            original = Some(stamp(&st)?)
                        } else {
                            entry["diff"] = json!(TEXT.contains(&ext(name).as_str()))
                        }
                    }
                }
                records.insert(name.clone(), (meta.clone(), original));
                data["files"].as_array_mut().unwrap().push(entry);
            }
        }
        let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 18]>());
        self.listings
            .retain(|r| r.when.elapsed() < Duration::from_secs(900));
        if self.listings.len() >= 16 {
            self.listings.pop_front();
        }
        self.listings.push_back(Listing {
            when: Instant::now(),
            token: token.clone(),
            scope: c.scope.clone(),
            server: field(a, "server")?.into(),
            experiment: exp.into(),
            version: version.into(),
            records,
        });
        data["listing"] = json!(token);
        data["skipped"] = json!(skipped);
        Ok(data)
    }
    fn preview(
        &mut self,
        h: &Host,
        a: &Value,
        c: &Client,
        local: &Local,
        native: bool,
    ) -> Result<Value> {
        let token = field(a, "listing")?;
        let name = field(a, "path")?;
        let listing = self
            .listings
            .iter_mut()
            .find(|e| {
                e.token == token
                    && e.server == a["server"]
                    && e.scope == c.scope
                    && e.experiment == a["experiment"]
                    && e.when.elapsed() < Duration::from_secs(900)
            })
            .ok_or("文件列表已过期，请刷新后重试。")?;
        listing.when = Instant::now();
        let (meta, original) = listing.records.get(name).ok_or("请选择列表中的成果。")?;
        let size = meta[0].as_u64().ok_or("Invalid size")?;
        if native && a["action"] == "diff" {
            if local.skips(&listing.experiment) || !listing.version.is_empty() || original.is_some()
            {
                return Err("请选择待同步的文本文件。".into());
            }
            if !valid_file(name, &listing.experiment, "") {
                return Err("请在面板中核对差异。".into());
            }
            let patch = diff(h, c, local, name, meta, &Value::Null)?;
            if patch["limited"] == true || patch["patch"] == "" {
                return Err("请在面板中核对差异。".into());
            }
            return stage(
                h,
                &format!("{name}.diff"),
                field(&patch, "patch")?.as_bytes(),
            );
        }
        let offset = a["start"].as_u64().unwrap_or(0) as usize;
        if size > LIMIT && !native {
            let start = offset as u64;
            if start >= size {
                return Err("预览范围已变化。".into());
            }
            let end = (start + CHUNK as u64).min(size) - 1;
            let version = if listing.version.is_empty() {
                "0"
            } else {
                &listing.version
            };
            let response = c.request_range(
                "file",
                &[
                    ("path", name),
                    ("mtime", &meta[1].to_string()),
                    ("version", version),
                ],
                None,
                Some((start, end)),
            )?;
            let expected = format!("bytes {start}-{end}/{size}");
            if response.header("Content-Range") != Some(expected.as_str()) {
                return Err("文件已变化，请刷新。".into());
            }
            let mut block = Vec::new();
            response
                .into_reader()
                .take(CHUNK as u64 + 1)
                .read_to_end(&mut block)?;
            if block.len() as u64 != end - start + 1 {
                return Err("分段预览中断。".into());
            }
            return Ok(json!({"size":size,"data":STANDARD.encode(block),"done":end+1==size}));
        }
        if offset == 0 {
            let mut data = None;
            if let Some(expected) = original {
                let path = local.base.join(name);
                checked(&h.root, &path)?;
                if let Ok(mut file) = fs::File::open(&path) {
                    if stamp(&file.metadata()?)? == *expected {
                        if native {
                            return uri(&path);
                        }
                        let mut bytes = vec![];
                        (&mut file).take(LIMIT + 1).read_to_end(&mut bytes)?;
                        if stamp(&file.metadata()?)? == *expected {
                            data = Some(bytes)
                        }
                    }
                }
            }
            if size > LIMIT {
                return Err("远程预览上限为 24 MiB。".into());
            }
            let data = match data {
                Some(b) => b,
                None => c.bytes(
                    "file",
                    &[
                        ("path", name),
                        ("mtime", &meta[1].to_string()),
                        (
                            "version",
                            if listing.version.is_empty() {
                                "0"
                            } else {
                                &listing.version
                            },
                        ),
                    ],
                    LIMIT,
                )?,
            };
            if data.len() as u64 != size {
                return Err("文件已变化，请刷新。".into());
            }
            if native {
                return stage(h, name, &data);
            }
            self.buffer = Some((token.into(), name.into(), data));
        }
        let (_, _, bytes) = self
            .buffer
            .as_ref()
            .filter(|(t, n, b)| t == token && n == name && offset <= b.len())
            .ok_or("预览已切换，请重新打开。")?;
        let end = bytes.len().min(offset + CHUNK);
        let block = STANDARD.encode(&bytes[offset..end]);
        if end == bytes.len() {
            self.buffer = None
        }
        Ok(json!({"data":block,"size":size}))
    }
}
fn patch_page(mut input: impl Read, start: u64, revision: &str) -> Result<Value> {
    use std::io::{self, BufRead};
    let mut reader = io::BufReader::new(&mut input);
    // Git emits file names before the first hunk. Keep local paths private.
    loop {
        let mut head = [0u8; 2];
        if let Err(e) = reader.read_exact(&mut head) {
            if e.kind() == io::ErrorKind::UnexpectedEof && start == 0 {
                return Ok(json!({"patch":"","limited":false,"revision":revision}));
            }
            return Err(e.into());
        }
        if head == *b"@@" {
            break;
        }
        reader.skip_until(b'\n')?;
    }
    let mut body = std::io::Cursor::new(b"@@").chain(reader);
    if io::copy(&mut body.by_ref().take(start), &mut io::sink())? != start {
        return Err("差异位置无效。".into());
    }
    const PAGE: usize = 120000;
    let mut bytes = Vec::new();
    body.take(PAGE as u64 + 1).read_to_end(&mut bytes)?;
    let limited = bytes.len() > PAGE;
    bytes.truncate(PAGE);
    if let Err(e) = std::str::from_utf8(&bytes) {
        if e.error_len().is_some() || !limited {
            return Err("差异不是 UTF-8 文本。".into());
        }
        bytes.truncate(e.valid_up_to());
    }
    Ok(
        json!({"patch":std::str::from_utf8(&bytes)?,"limited":limited,"next":start+bytes.len() as u64,"revision":revision}),
    )
}
pub fn diff(
    h: &Host,
    c: &Client,
    local: &Local,
    name: &str,
    meta: &Value,
    a: &Value,
) -> Result<Value> {
    use sha2::{Digest, Sha256};
    let file = local.base.join(name);
    checked(&h.root, &file)?;
    let size = meta[0].as_u64().ok_or("Invalid file size")?;
    if !TEXT.contains(&ext(name).as_str()) || file.exists() && !file.is_file() {
        return Err("请选择待同步的文本文件。".into());
    }
    let stamp_now = || -> Result<_> {
        Ok(if file.try_exists()? {
            Some(stamp(&file.metadata()?)?)
        } else {
            None
        })
    };
    let before = stamp_now()?;
    let revision = format!(
        "{:x}",
        Sha256::digest(format!("{name}\n{meta}\n{before:?}"))
    );
    let start = a["start"].as_u64().unwrap_or_default();
    if start > 0 && a["revision"] != revision {
        return Err("差异已变化，请重新打开。".into());
    }
    let remote = c.request(
        "file",
        &[
            ("path", name),
            ("mtime", &meta[1].to_string()),
            ("version", "0"),
        ],
        None,
    )?;
    let mut source = tempfile::NamedTempFile::new()?;
    if std::io::copy(
        &mut remote.into_reader().take(size.saturating_add(1)),
        &mut source,
    )? != size
    {
        return Err("文件已更新，请刷新。".into());
    }
    let mut git = Command::new("git")
        .current_dir(&h.root)
        .args([
            "--no-pager",
            "diff",
            "--no-index",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--text",
            "--",
        ])
        .arg(if before.is_some() {
            file.clone()
        } else {
            PathBuf::from(if cfg!(windows) { "NUL" } else { "/dev/null" })
        })
        .arg(source.path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let page = patch_page(git.stdout.take().unwrap(), start, &revision);
    let done = page.as_ref().is_ok_and(|v| v["limited"] != true);
    if !done {
        let _ = git.kill();
    }
    let status = git.wait()?;
    if done && !matches!(status.code(), Some(0 | 1)) {
        return Err("Git 比较失败，请检查本机 Git".into());
    }
    if stamp_now()? != before {
        return Err("本地文件已变化，请重新打开。".into());
    }
    page
}
fn uri(path: &Path) -> Result<Value> {
    let uri = url::Url::from_file_path(path).map_err(|_| "Invalid local file")?;
    Ok(json!({"path":path,"uri":uri.as_str()}))
}
pub(crate) fn stage(h: &Host, name: &str, bytes: &[u8]) -> Result<Value> {
    let file = name.rsplit('/').next().ok_or("Invalid preview")?;
    let limit = if file.ends_with(".md") {
        (256 << 20) + 1024
    } else {
        LIMIT
    };
    if bytes.len() as u64 > limit
        || !windows_part(file)
        || !valid_file(&format!("item/{file}"), "item", "") && !file.ends_with(".diff")
    {
        return Err("无效的预览文件。".into());
    }
    let base = h.root.join("cache/previews");
    checked(&h.root, &base)?;
    fs::create_dir_all(&base)?;
    for entry in fs::read_dir(&base)?.flatten() {
        let dir = entry.path();
        if !entry.file_name().to_str().is_some_and(|n| {
            n.starts_with("view-")
                && n.len() == 13
                && n[5..]
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_')
        }) || !entry.file_type()?.is_dir()
        {
            continue;
        }
        if checked(&base, &dir).is_err() {
            continue;
        }
        let expired = |p: &Path| {
            fs::symlink_metadata(p)
                .and_then(|m| m.modified())
                .is_ok_and(|t| t.elapsed().is_ok_and(|age| age.as_secs() >= 86400))
        };
        if expired(&dir) {
            if let Ok(mut entries) = fs::read_dir(&dir) {
                if let (Some(Ok(one)), None) = (entries.next(), entries.next()) {
                    let p = one.path();
                    if one.file_type().is_ok_and(|ty| ty.is_file())
                        && checked(&dir, &p).is_ok()
                        && expired(&p)
                    {
                        #[cfg(windows)]
                        if let Ok(m) = one.metadata() {
                            let mut perm = m.permissions();
                            perm.set_readonly(false);
                            let _ = fs::set_permissions(&p, perm);
                        }
                        if fs::remove_file(p).is_ok() {
                            let _ = fs::remove_dir(&dir);
                        }
                    }
                }
            }
            continue;
        }
        let prev = dir.join(file);
        if prev.is_file()
            && !prev.is_symlink()
            && prev.metadata()?.len() == bytes.len() as u64
            && fs::read(&prev)? == bytes
        {
            return uri(&prev);
        }
    }
    let folder = tempfile::Builder::new()
        .prefix("view-")
        .rand_bytes(8)
        .tempdir_in(&base)?;
    let path = folder.path().join(file);
    let mut f = fs::File::create_new(&path)?;
    f.write_all(bytes)?;
    let mut perms = f.metadata()?.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        perms.set_mode(0o400);
    }
    #[cfg(not(unix))]
    perms.set_readonly(true);
    f.set_permissions(perms)?;
    let _ = folder.keep();
    uri(&path)
}
impl Host {
    pub fn published(&self, name: &str, a: &Value) -> Result<Option<Value>> {
        if name == "native_preview" && a["content"].is_string() {
            let path = field(a, "path")?;
            if !matches!(
                path,
                "mainline.md" | "baseline.md" | "evolution.md" | "conclusion.md" | "comparison.md"
            ) {
                return Err("Invalid preview".into());
            }
            let data = STANDARD.decode(field(a, "content")?)?;
            std::str::from_utf8(&data)?;
            return Ok(Some(result(stage(self, path, &data)?)));
        }
        if name == "native_preview" && !a["listing"].is_string() {
            let path = field(a, "path")?;
            if !matches!(path, "mainline.md" | "baseline.md" | "evolution.md") {
                return Ok(None);
            }
            let version = field(a, "version")?.parse::<u64>()?;
            let Some(scope) = Scope::load(self, a)? else {
                return Ok(None);
            };
            let client = self.pool.connect(scope)?;
            let read_doc = |n: u64| {
                client.bytes(
                    "document",
                    &[("version", &n.to_string()), ("path", path)],
                    128 << 20,
                )
            };
            let output = match a["action"].as_str() {
                None if version > 0 => stage(self, path, &read_doc(version)?)?,
                Some("compare") if path == "mainline.md" && version >= 2 => {
                    let mut docs = Vec::new();
                    for n in [version - 1, version] {
                        let data = read_doc(n)?;
                        let text = std::str::from_utf8(&data)?.trim_start_matches('\u{feff}');
                        docs.push(format!("# 主线 {n}\n\n{text}"))
                    }
                    stage(
                        self,
                        &format!("主线 {} 与 {version}.md", version - 1),
                        docs.join("\n\n---\n\n").as_bytes(),
                    )?
                }
                _ => return Err("请选择有效的预览文件。".into()),
            };
            return Ok(Some(result(output)));
        }
        if name == "native_preview" && a.get("action").is_some_and(|v| v != "diff") {
            return Err("请选择有效的预览文件。".into());
        }
        let Some(scope) = Scope::load(self, a)? else {
            return Ok(None);
        };
        let client = self.pool.connect(scope)?;
        if name == "published_policy" {
            let profiles = optional(&self.root.join("config/servers.json"))?;
            if profiles[field(a, "server")?]["transport"] == "shared" {
                return Err("请在管理设备的开发连接中配置共享范围。".into());
            }
            let body = if a.get("revision").is_some() {
                let extensions = a["extensions"].as_array().ok_or("请核对扩展名。")?;
                let manual = a["manual"].as_array().ok_or("请核对例外文件。")?;
                Some(
                    json!({"revision":a["revision"],"policy":{"extensions":extensions,"manual":manual}}),
                )
            } else {
                None
            };
            return Ok(Some(result(client.packet("policy", &[], body.as_ref())?)));
        }
        let local = Local::load(self, field(a, "server")?, &client.scope)?;
        let mut reader = self.reader.lock().map_err(|_| "预览已中断")?;
        let data = if name == "published_files" {
            reader.index(self, a, &client, &local)?
        } else {
            reader.preview(self, a, &client, &local, name == "native_preview")?
        };
        Ok(Some(result(data)))
    }
}

pub fn enabled(h: &Host, server: &str, workspace: &str) -> bool {
    #[cfg(target_os = "linux")]
    if let Some(home) = crate::sync::linux_unit_dir() {
        return home
            .join("default.target.wants")
            .join(crate::sync::linux_unit(server, workspace))
            .is_file();
    }
    if cfg!(windows) {
        let tag = data_encoding::BASE32_NOPAD.encode(format!("{server}\n{}", workspace).as_bytes());
        h.root
            .join(format!("private/KuroMimi-{tag}.watch"))
            .is_file()
    } else {
        std::env::home_dir().is_some_and(|p| {
            p.join(format!(
                "Library/LaunchAgents/local.kuromimi.outputs.{server}.{}.plist",
                encode(workspace)
            ))
            .is_file()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pages_preserve_multibyte_text() {
        let full = format!("@@{}", "你".repeat(66000));
        let bytes = format!("--- path\n+++ path\n{full}");
        let a = patch_page(bytes.as_bytes(), 0, "v").unwrap();
        assert_eq!(a["limited"], true);
        let b = patch_page(bytes.as_bytes(), a["next"].as_u64().unwrap(), "v").unwrap();
        assert_eq!(
            a["patch"].as_str().unwrap().to_owned() + b["patch"].as_str().unwrap(),
            full
        );
        assert_eq!(b["limited"], false);
    }
    #[test]
    fn exceptions_stay_in_their_scope() {
        let config = json!({"extensions":["abc"]});
        assert!(published_format("study/test.abc", "study", "", &config));
        assert!(!published_format(
            "study/raw/test.abc",
            "study",
            "",
            &config
        ));
        assert!(manual_path("study/.notes/.a.tmp.csv", "study"));
        assert!(!manual_path("study/../file.txt", "study"));
        assert!(!manual_path("other/~a.csv", "study"));
    }
    #[test]
    fn legacy_html_units() {
        for group in ["", "fig", "tab", "report"] {
            assert!(valid_file("study/fig/stage/page.HTML", "study", group));
            assert!(valid_file("study/tab/page.htm", "study", group));
            assert!(!valid_file("study/fig/raw/hidden.html", "study", group));
            assert!(!valid_file("study/.private/hidden.html", "study", group));
        }
    }
}
