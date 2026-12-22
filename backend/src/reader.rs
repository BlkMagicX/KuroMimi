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
    "pdf", "png", "svg", "jpg", "jpeg", "eps", "tif", "tiff", "webp",
];
const TAB: &[&str] = &["csv", "json", "jsonl"];
const REPORT: &[&str] = &[
    "json", "jsonl", "md", "markdown", "pdf", "html", "htm", "txt", "docx", "tex", "rst", "ipynb",
];
pub const TEXT: &[&str] = &[
    "json", "jsonl", "csv", "md", "markdown", "txt", "tex", "rst", "htm", "html",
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
    let mut parts = name.split('/');
    if exp.is_empty() || exp.starts_with('.') || parts.next() != Some(exp) || !name.contains('/') {
        return false;
    }
    if name.split('/').any(|p| {
        p.is_empty()
            || p.starts_with(['.', '~'])
            || p.contains(['\\', ':', '\n', '\r', '\0'])
            || matches!(p.to_ascii_lowercase().as_str(), "raw" | "__pycache__")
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
            "" => FIG.contains(t) || TAB.contains(t) || REPORT.contains(t),
            _ => false,
        }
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
        json!({"supported":cfg!(any(windows,target_os="macos")),"windows":cfg!(windows),"enabled":self.enabled,"excluded":self.excluded})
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
#[derive(PartialEq)]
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
        let packet = c.packet("index", &query, None)?;
        let mut data = local.status();
        let historical = !version.is_empty();
        for k in ["id", "experiments", "versionCount"] {
            data[k] = packet[k].clone()
        }
        data["historical"] = json!(historical);
        data["files"] = json!([]);
        if !packet["experiments"]
            .as_array()
            .is_some_and(|n| n.contains(&a["experiment"]))
            || !historical && local.skips(exp)
        {
            return Ok(data);
        }
        let mut records = HashMap::new();
        let mut seen = HashSet::new();
        let previous = if historical {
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
                if !name.starts_with(&format!("{unit}/")) || !valid_file(name, exp, group) {
                    skipped += 1;
                    continue;
                }
                if !seen.insert(normal(name)) {
                    return Err("文件名冲突。".into());
                }
                let size = meta[0].as_u64().ok_or("Invalid file size")?;
                let mut entry = json!({"path":name,"size":size,"pending":false});
                let mut original = None;
                if !historical {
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
                            entry["diff"] = json!(
                                TEXT.contains(&ext(name).as_str()) && size.max(st.len()) <= 1 << 20
                            )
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
            .iter()
            .find(|e| {
                e.token == token
                    && e.server == a["server"]
                    && e.scope == c.scope
                    && e.experiment == a["experiment"]
                    && e.when.elapsed() < Duration::from_secs(900)
                    && (!e.version.is_empty() || !local.skips(&e.experiment))
            })
            .ok_or("文件列表已过期，请刷新后重试。")?;
        let (meta, original) = listing.records.get(name).ok_or("请选择列表中的成果。")?;
        let size = meta[0].as_u64().ok_or("Invalid size")?;
        if native && a["action"] == "diff" {
            if !listing.version.is_empty() || original.is_some() {
                return Err("请选择待同步的文本文件。".into());
            }
            let patch = diff(h, c, local, name, meta)?;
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
pub fn diff(h: &Host, c: &Client, local: &Local, name: &str, meta: &Value) -> Result<Value> {
    let file = local.base.join(name);
    checked(&h.root, &file)?;
    let size = meta[0].as_u64().ok_or("Invalid file size")?;
    if !TEXT.contains(&ext(name).as_str())
        || size > 1 << 20
        || file.exists() && (!file.is_file() || file.metadata()?.len() > 1 << 20)
    {
        return Err("请选择待同步的文本文件，最大 1 MiB".into());
    }
    let text = c.bytes(
        "file",
        &[
            ("path", name),
            ("mtime", &meta[1].to_string()),
            ("version", "0"),
        ],
        1 << 20,
    )?;
    if text.len() as u64 != size {
        return Err("文件已更新，请刷新。".into());
    }
    std::str::from_utf8(&text)?;
    let mut git = Command::new("git")
        .current_dir(&h.root)
        .args([
            "--no-pager",
            "diff",
            "--no-index",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--",
        ])
        .arg(if file.exists() {
            file
        } else {
            PathBuf::from(if cfg!(windows) { "NUL" } else { "/dev/null" })
        })
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let sent = git.stdin.take().unwrap().write_all(&text);
    let out = git.wait_with_output()?;
    sent?;
    if !matches!(out.status.code(), Some(0 | 1)) {
        return Err("Git 比较失败，请检查本机 Git".into());
    }
    let body = String::from_utf8_lossy(&out.stdout)
        .lines()
        .skip_while(|l| !l.starts_with("@@"))
        .collect::<Vec<_>>()
        .join("\n");
    Ok(
        json!({"limited":body.chars().count()>120000,"patch":body.chars().take(120000).collect::<String>()}),
    )
}
fn uri(path: &Path) -> Result<Value> {
    let uri = url::Url::from_file_path(path).map_err(|_| "Invalid local file")?;
    Ok(json!({"path":path,"uri":uri.as_str()}))
}
pub(crate) fn stage(h: &Host, name: &str, bytes: &[u8]) -> Result<Value> {
    let file = name.rsplit('/').next().ok_or("Invalid preview")?;
    if bytes.len() as u64 > LIMIT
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
                    LIMIT,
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
    fn legacy_html_units() {
        for group in ["", "fig", "tab", "report"] {
            assert!(valid_file("study/fig/stage/page.HTML", "study", group));
            assert!(valid_file("study/tab/page.htm", "study", group));
            assert!(!valid_file("study/fig/raw/hidden.html", "study", group));
            assert!(!valid_file("study/.private/hidden.html", "study", group));
        }
    }
}
