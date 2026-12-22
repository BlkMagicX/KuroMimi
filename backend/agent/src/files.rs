use super::*;
use std::ffi::CString;
fn entries(dir: &Path) -> R<Vec<PathBuf>> {
    let mut paths = fs::read_dir(dir)?
        .map(|e| e.map(|v| v.path()))
        .collect::<io::Result<Vec<_>>>()?;
    paths.sort();
    Ok(paths)
}
fn walk(dir: &Path, visit: &mut impl FnMut(&Path) -> R<bool>) -> R<()> {
    for path in entries(dir)? {
        if path.is_symlink() || !visit(&path)? {
            continue;
        }
        if path.is_dir() {
            walk(&path, visit)?;
        }
    }
    Ok(())
}
fn published(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !lower.ends_with(".partial.csv") && !lower.ends_with(".tmp.csv") &&
    lower.rsplit_once('.').is_some_and(|(_,ext)|"pdf png svg jpg jpeg eps tif tiff webp csv tsv json jsonl md markdown html htm txt docx tex rst ipynb".split_whitespace().any(|s|s==ext))
}
impl Workspace {
    fn theory_visible(&self, p: &Path) -> bool {
        if p.is_symlink() {
            return false;
        }
        let mut parts = p.iter().filter_map(|s| s.to_str()).filter(|s| *s != ".");
        let Some(first) = parts.next() else {
            return true;
        };
        if parts
            .clone()
            .any(|s| s.starts_with(['.', '~']) || s.eq_ignore_ascii_case("raw"))
        {
            return false;
        }
        match first {
            "outputs" => {
                p.is_dir()
                    || p.file_name()
                        .and_then(|s| s.to_str())
                        .is_some_and(published)
            }
            "experiments" => matches!(self.role, "full" | "experiment"),
            ".explore" => match parts.nth(1) {
                None | Some("mainline.md" | "baseline.md" | "evolution.md" | "attachments") => true,
                Some("core" | "configs") => self.role == "full",
                _ => false,
            },
            "core" | "configs" | "README.md" | "AGENTS.md" => self.role == "full",
            _ => false,
        }
    }
    fn visible(&self, p: &Path, cap: usize) -> bool {
        let mut parts = p.iter().filter_map(|v| v.to_str()).filter(|s| *s != ".");
        match parts.next() {
            None => true,
            Some(".archive") => false,
            Some(".explore") => parts.next().is_none_or(|s| {
                s.parse::<usize>()
                    .is_ok_and(|n| n > 0 && n <= cap && n.to_string() == s)
            }),
            Some("experiments" | "outputs") => {
                parts.next().is_none_or(|s| self.member(s, cap, true))
            }
            _ => cap == self.head,
        }
    }
    fn member(&self, n: &str, cap: usize, cite: bool) -> bool {
        let j = self.past.get(&fold(n)).copied().unwrap_or(self.head);
        if j > cap || !valid(n) || !safe(format!("experiments/{n}")).is_ok_and(|p| p.is_dir()) {
            return false;
        }
        if j == self.head && !self.active.iter().any(|e| e == n) {
            return false;
        }
        if j < self.head {
            let v = &self.data["versions"][j - 1];
            if list(&v["archived"]).any(|s| s == n) || !list(&v["experiments"]).any(|s| s == n) {
                return false;
            }
        }
        let l = &self.data["leaves"][n];
        if !cite {
            return j == cap;
        }
        l["verdict"] != "pruned"
            && (j == cap
                || l["included"] == true
                    && tree::conclusion(n)
                        .and_then(|p| tree::text(&p))
                        .is_ok_and(|s| !s.trim().is_empty()))
    }
    pub fn files(&self, op: &str, a: &V) -> R<V> {
        let p = Path::new(a["path"].as_str().unwrap_or("."));
        let p = safe(if p.is_absolute() {
            p.strip_prefix(&self.root)?
        } else {
            p
        })?;
        let cap = a["ceiling"].as_u64().map(|n| n as usize);
        let theory = get(a, "boundExperiment").starts_with("@mainline-");
        if theory {
            check(
                cap.is_some_and(|n| n > 0 && a["boundExperiment"] == format!("@mainline-{n}"))
                    && self.theory_visible(&p),
                "请核对主线资料范围。",
            )?;
        }
        if let Some(n) = cap {
            check(
                n <= self.head
                    && (n > 0 || self.head == 0)
                    && a["registration"] == self.id
                    && self.visible(&p, n),
                "文件不在可见证据范围内。",
            )?;
        }
        let visible = |p: &Path| {
            (!theory || self.theory_visible(p)) && cap.is_none_or(|n| self.visible(p, n))
        };
        match op {
            "list_files" => {
                let mut out = vec![];
                for x in entries(&p)?.into_iter().filter(|p| visible(p)).take(1000) {
                    out.push(json!({"name":x.file_name().unwrap().to_str(),"folder":x.is_dir(),"link":x.is_symlink()}))
                }
                Ok(json!({"entries":out}))
            }
            "search_files" => {
                let pattern = CString::new(field(a, "pattern")?)?;
                let mut found = vec![];
                walk(&p, &mut |x| {
                    let n = x.file_name().unwrap().to_str().ok_or("Invalid name")?;
                    if found.len() >= 200 || !visible(x) {
                        return Ok(false);
                    }
                    if x.is_dir() {
                        return Ok(!matches!(
                            n,
                            ".git" | ".venv" | "__pycache__" | "node_modules"
                        ));
                    }
                    let name = CString::new(n)?;
                    // Both arguments own their terminating NUL for the duration of fnmatch.
                    if unsafe { libc::fnmatch(pattern.as_ptr(), name.as_ptr(), 0) } == 0 {
                        found.push(x.strip_prefix(".").unwrap_or(x).to_owned())
                    }
                    Ok(false)
                })?;
                let mut v = json!({"paths":found});
                if found.len() == 200 {
                    v["limited"] = json!(true)
                }
                Ok(v)
            }
            _ => {
                check(p.is_file(), "Expected a regular file")?;
                let stamp = |path: &Path| -> R<_> {
                    let m = path.metadata()?;
                    Ok((
                        m.dev(),
                        m.ino(),
                        m.len(),
                        m.mtime(),
                        m.mtime_nsec(),
                        m.ctime(),
                        m.ctime_nsec(),
                    ))
                };
                let initial = stamp(&p)?;
                let expected = a["expectedRevision"].as_str();
                let mut revision = V::Null;
                if expected.is_some()
                    || (cap.is_some() && p.starts_with("outputs") && initial.2 <= 24 << 20)
                {
                    let digest = tree::knowledge::file_hash(p.to_str().ok_or("无效路径。")?)?;
                    check(
                        expected.is_none_or(|s| s == digest),
                        "证据已变化，请重新核对知识卡。",
                    )?;
                    revision = json!(digest);
                }
                if let Some(pointer) = a["pointer"].as_str() {
                    check(
                        pointer.starts_with('/') && initial.2 <= 24 << 20,
                        "请核对 JSON 路径或文件大小。",
                    )?;
                    let source = fs::read_to_string(&p)?;
                    let record = match p.extension().and_then(|v| v.to_str()) {
                        Some("json") => source.as_str(),
                        Some("jsonl") => source
                            .lines()
                            .nth((a["start"].as_u64().unwrap_or(1) - 1) as usize)
                            .ok_or("记录不存在。")?,
                        _ => return Err("字段定位只支持 JSON 和 JSONL。".into()),
                    };
                    let doc: V = serde_json::from_str(record)?;
                    let value = doc.pointer(pointer).ok_or("字段不存在。")?.to_string();
                    check(
                        value.len() <= 150000 && initial == stamp(&p)?,
                        "请缩小范围并复核文件版本。",
                    )?;
                    return Ok(json!({"revision":revision,"text":value,"pointer":pointer}));
                }
                if theory {
                    let ext = p
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    if matches!(ext.as_str(), "png" | "webp" | "jpg" | "jpeg" | "pdf") {
                        use std::io::Read;
                        let mut bytes = vec![];
                        File::open(&p)?
                            .take((6 << 20) + 1)
                            .read_to_end(&mut bytes)?;
                        check(bytes.len() <= 6 << 20, "文件超过 6 MiB，请使用预览。")?;
                        let mime = match ext.as_str() {
                            "pdf" => "application/pdf".into(),
                            "jpg" => "image/jpeg".into(),
                            _ => format!("image/{ext}"),
                        };
                        check(initial == stamp(&p)?, "文件已变化。")?;
                        return Ok(
                            json!({"mime":mime,"image":STANDARD.encode(bytes),"revision":revision}),
                        );
                    }
                }
                if let Some(offset) = a["offset"].as_u64() {
                    use std::io::{Read, Seek, SeekFrom};
                    let mut f = File::open(&p)?;
                    let m = f.metadata()?;
                    let stamp = json!([
                        m.dev(),
                        m.ino(),
                        m.len(),
                        m.mtime(),
                        m.mtime_nsec(),
                        m.ctime(),
                        m.ctime_nsec()
                    ]);
                    check(
                        offset <= m.len() && (offset == 0 || a["stamp"] == stamp),
                        "文件已变化。",
                    )?;
                    f.seek(SeekFrom::Start(offset))?;
                    let mut bytes = vec![0; (m.len() - offset).min(1 << 20) as usize];
                    f.read_exact(&mut bytes)?;
                    return Ok(
                        json!({"chunk":STANDARD.encode(&bytes),"stamp":stamp,"done":offset+bytes.len() as u64==m.len()}),
                    );
                }
                let start = a["start"].as_u64().unwrap_or(1).saturating_sub(1) as usize;
                let count = a["lines"].as_u64().unwrap_or(200).min(2000) as usize;
                let mut content = String::new();
                let mut reader = io::BufReader::new(File::open(&p)?);
                let mut buf = vec![];
                for index in 0..start.saturating_add(count) {
                    buf.clear();
                    if reader.read_until(b'\n', &mut buf)? == 0 {
                        break;
                    }
                    if index >= start {
                        content.push_str(&String::from_utf8_lossy(&buf));
                    }
                    if content.len() > 600000 {
                        break;
                    }
                }
                check(initial == stamp(&p)?, "文件已变化。")?;
                let mut output = json!({"text":content.chars().take(150000).collect::<String>()});
                if !revision.is_null() {
                    output["revision"] = revision;
                }
                Ok(output)
            }
        }
    }
    pub fn evidence(&self, op: &str, a: &V, k: usize) -> R<V> {
        check(k > 0 && k <= self.head, "未知版本。")?;
        let name = get(a, "path");
        let cite = a["action"] == "cite";
        let mut files = json!({});
        if safe("outputs")?.is_dir() && (op == "explore_files" || name.starts_with("outputs/")) {
            for n in names("outputs")? {
                if !self.member(&n, k, cite) {
                    continue;
                }
                walk(&Path::new("outputs").join(n), &mut |p| {
                    let leaf = p.file_name().unwrap().to_str().ok_or("Invalid filename")?;
                    if leaf.starts_with(['.', '~']) || leaf.eq_ignore_ascii_case("raw") {
                        return Ok(false);
                    }
                    if p.is_dir() {
                        return Ok(true);
                    }
                    if p.is_file() && published(leaf) {
                        files[p.strip_prefix("outputs")?.to_str().ok_or("Invalid path")?] =
                            json!(p.metadata()?.len());
                    }
                    Ok(false)
                })?;
            }
        }
        if op == "explore_files" {
            return Ok(json!({"files":files}));
        }
        let path = if let Some(rel) = name.strip_prefix("outputs/") {
            check(files.get(rel).is_some(), "请选择已发布的实验成果。")?;
            if a["action"] == "bound" {
                let n = rel.split('/').next().unwrap_or_default();
                check(
                    k == self.head
                        && name.to_lowercase().ends_with(".pdf")
                        && self.member(n, k, true)
                        && list(&self.data["leaves"][n]["evidence"]).any(|s| s == name),
                    "请核对已绑定的证据。",
                )?;
            }
            safe(name)?
        } else {
            check(
                matches!(name, "mainline.md" | "baseline.md" | "evolution.md")
                    || name.strip_prefix("attachments/").is_some_and(|s| {
                        valid(s)
                            && list(&self.data["versions"][k - 1]["attachments"]).any(|v| v == s)
                    }),
                "未知文档。",
            )?;
            safe(format!(".explore/{k}/{name}"))?
        };
        check(
            path.is_file() && path.metadata()?.len() <= 24 << 20,
            "预览上限为 24 MiB。",
        )?;
        Ok(json!({"data":STANDARD.encode(fs::read(path)?)}))
    }
}
