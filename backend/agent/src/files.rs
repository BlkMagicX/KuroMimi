mod pointer;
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
    lower.rsplit_once('.').is_some_and(|(_,ext)|"pdf png svg jpg jpeg eps tif tiff webp csv tsv json jsonl md markdown html htm txt docx tex rst ipynb py rs cpp js ts yaml yml toml xml log xlsx parquet gif mp4 webm".split_whitespace().any(|s|s==ext))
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
        let upstream = if !theory && !get(a,"boundExperiment").is_empty() {
            cap.map(|k|self.upstream_names(a,k)).unwrap_or_default()
        }else{HashSet::new()};
        let from_source = |p:&Path|{
            let mut parts=p.iter().filter_map(|v|v.to_str()).filter(|s|*s!=".");
            matches!(parts.next(),Some("experiments"|"outputs"))
                && parts.next().is_some_and(|e|upstream.contains(e))
                && parts.all(|s|!s.eq_ignore_ascii_case("raw")&&!s.starts_with(['.','~']))
                && !p.is_symlink()
        };
        if let Some(n) = cap {
            check(
                n <= self.head
                    && (n > 0 || self.head == 0)
                    && a["registration"] == self.id
                    && (self.visible(&p, n)||from_source(&p)),
                "文件不在可见证据范围内。",
            )?;
        }
        let visible = |p: &Path| {
            (!theory || self.theory_visible(p)) && cap.is_none_or(|n| self.visible(p, n)||from_source(p))
        };
        let offset = a["offset"].as_u64().unwrap_or_default() as usize;
        match op {
            "list_files" => {
                let mut out = vec![];
                for x in entries(&p)?
                    .into_iter()
                    .filter(|p| visible(p))
                    .skip(offset)
                    .take(1001)
                {
                    out.push(json!({"name":x.file_name().unwrap().to_str(),"folder":x.is_dir(),"link":x.is_symlink()}))
                }
                let more = out.len() > 1000;
                out.truncate(1000);
                Ok(json!({"entries":out,"next":more.then_some(offset+1000)}))
            }
            "search_files" => {
                let pattern = CString::new(field(a, "pattern")?)?;
                let mut found = vec![];
                let mut skip = offset;
                walk(&p, &mut |x| {
                    let n = x.file_name().unwrap().to_str().ok_or("Invalid name")?;
                    if found.len() > 200 || !visible(x) {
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
                        if skip > 0 {
                            skip -= 1;
                            return Ok(false);
                        }
                        found.push(x.strip_prefix(".").unwrap_or(x).to_owned())
                    }
                    Ok(false)
                })?;
                let more = found.len() > 200;
                found.truncate(200);
                let mut v = json!({"paths":found});
                if more {
                    v["next"] = json!(offset + 200);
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
                    || (cap.is_some() && initial.2 <= 24 << 20
                        && (p.starts_with("outputs") || p.starts_with("experiments")))
                {
                    let digest = tree::knowledge::file_hash(p.to_str().ok_or("无效路径。")?)?;
                    check(
                        expected.is_none_or(|s| s == digest),
                        "证据已变化，请重新核对知识卡。",
                    )?;
                    revision = json!(digest);
                }
                if let Some(pointer) = a["pointer"].as_str() {
                    let mut reader = io::BufReader::new(File::open(&p)?);
                    let value = match p.extension().and_then(|v| v.to_str()) {
                        Some("json") => pointer::read(reader, pointer)?,
                        Some("jsonl") => {
                            let index = a["start"].as_u64().unwrap_or(1).saturating_sub(1);
                            for _ in 0..index {
                                check(reader.skip_until(b'\n')? > 0, "记录不存在。")?;
                            }
                            let mut line = String::new();
                            check(reader.read_line(&mut line)? > 0, "记录不存在。")?;
                            pointer::read(line.as_bytes(), pointer)?
                        }
                        _ => return Err("字段定位只支持 JSON 和 JSONL。".into()),
                    }
                    .to_string();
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
                        let limit = if ext == "pdf" { 24 << 20 } else { 6 << 20 };
                        File::open(&p)?.take(limit + 1).read_to_end(&mut bytes)?;
                        check(
                            bytes.len() as u64 <= limit,
                            "文件超过单次传输预算，请使用预览。",
                        )?;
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
                let column = a["column"].as_u64().unwrap_or(0) as usize;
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
                        let line = String::from_utf8_lossy(&buf);
                        if index == start && column != 0 {
                            content.extend(line.chars().skip(column));
                        } else {
                            content.push_str(&line);
                        }
                    }
                    if content.len() > 600000 {
                        break;
                    }
                }
                check(initial == stamp(&p)?, "文件已变化。")?;
                let page = content.chars().take(150000).collect::<String>();
                let mut output = json!({"text":page});
                let more = page.len() < content.len() || !reader.fill_buf()?.is_empty();
                if more && !page.is_empty() {
                    let lines = page.bytes().filter(|c| *c == b'\n').count();
                    let next_column = if lines == 0 {
                        column + page.chars().count()
                    } else {
                        page.rsplit('\n').next().unwrap_or_default().chars().count()
                    };
                    output["next"] = json!({"start":start+1+lines,"column":next_column});
                }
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
                        && self.active.iter().any(|exp| {
                            (exp == n || self.data["leaves"][n]["included"] == true)
                                && list(&self.data["leaves"][exp]["evidence"]).any(|s| s == name)
                        }),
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
        check(path.is_file(), "请选择普通文件。")?;
        if !cite && !name.starts_with("outputs/") && a.get("offset").is_some() {
            return citation_source(&path, a);
        }
        if cite
            && (a.get("offset").is_some()
                || a["textInfo"] == true
                || a["verifyOnly"] == true
                || a.get("excerptStart").is_some())
        {
            return citation_source(&path, a);
        }
        check(path.metadata()?.len() <= 24 << 20, "请通过同步页分段预览。")?;
        Ok(json!({"data":STANDARD.encode(fs::read(path)?)}))
    }
}

// Re-check access in evidence() on every request. The initial read binds an
// immutable digest; subsequent byte ranges additionally pin inode and timestamps.
fn citation_source(path: &Path, a: &V) -> R<V> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek, SeekFrom};
    let mut file = File::open(path)?;
    let stamp = |m: fs::Metadata| {
        format!(
            "{}:{}:{}:{}:{}:{}:{}",
            m.dev(),
            m.ino(),
            m.len(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec()
        )
    };
    let before = stamp(file.metadata()?);
    let size = file.metadata()?.len();
    let offset = a["offset"].as_u64().unwrap_or_default();
    check(
        offset <= size && (offset == 0 || a["sourceStamp"] == before),
        "引用文件已变化，请重新选择。",
    )?;
    let mut result = json!({"size":size,"sourceStamp":before});
    let text = a["textInfo"] == true || a.get("excerptStart").is_some();
    if offset == 0 {
        let mut hash = Sha256::new();
        if text {
            let start = a["excerptStart"].as_u64().unwrap_or_default();
            let end = a["excerptEnd"]
                .as_u64()
                .unwrap_or(start.saturating_add(120000));
            check(start < end && end - start <= 120000, "无效的文本选区。")?;
            let mut count = 0u64;
            let mut selected = String::new();
            let mut buf = vec![0u8; 65536];
            let mut carry = 0;
            loop {
                let n = file.read(&mut buf[carry..])?;
                if n == 0 {
                    check(carry == 0, "请选择 UTF-8 文本。")?;
                    break;
                }
                hash.update(&buf[carry..carry + n]);
                let total = carry + n;
                let chunk = match std::str::from_utf8(&buf[..total]) {
                    Ok(s) => s,
                    Err(e) if e.error_len().is_none() => {
                        std::str::from_utf8(&buf[..e.valid_up_to()])?
                    }
                    Err(_) => return Err("请选择 UTF-8 文本。".into()),
                };
                check(!chunk.contains('\0'), "请选择文本文件。")?;
                for c in chunk.chars() {
                    if count == 0 && c == '\u{feff}' && n as u64 == file.stream_position()? {
                        continue;
                    }
                    if (start..end).contains(&count) && a["textInfo"] != true {
                        selected.push(c);
                    }
                    count += 1;
                }
                let len = chunk.len();
                buf.copy_within(len..total, 0);
                carry = total - len;
            }
            result["characters"] = json!(count);
            if a["textInfo"] != true {
                result["data"] = json!(STANDARD.encode(selected));
            }
        } else {
            io::copy(&mut file, &mut hash)?;
        }
        let revision = format!("{:x}", hash.finalize());
        check(
            a.get("expectedRevision").is_none_or(|v| v == &revision),
            "引用文件已变化，已停止后续交付。",
        )?;
        result["revision"] = json!(revision);
    }
    if !text && a["verifyOnly"] != true {
        file.seek(SeekFrom::Start(offset))?;
        let mut bytes = Vec::new();
        (&mut file).take(768 << 10).read_to_end(&mut bytes)?;
        result["data"] = json!(STANDARD.encode(bytes));
    }
    check(
        stamp(file.metadata()?) == before && stamp(path.metadata()?) == before,
        "引用文件已变化，请重新选择。",
    )?;
    Ok(result)
}

#[cfg(test)]
mod citation_tests {
    use super::*;
    #[test]
    fn ranges_pin_content_and_preserve_utf8() -> R<()> {
        let mut file = NamedTempFile::new()?;
        let data = format!("{}你好", "x".repeat(65535));
        file.write_all(data.as_bytes())?;
        let info = citation_source(file.path(), &json!({"textInfo":true}))?;
        assert_eq!(info["characters"], 65537);
        let page = citation_source(
            file.path(),
            &json!({"excerptStart":65535,"expectedRevision":info["revision"]}),
        )?;
        assert_eq!(STANDARD.decode(get(&page, "data"))?, "你好".as_bytes());
        file.write_all(b"x")?;
        assert!(citation_source(
            file.path(),
            &json!({"verifyOnly":true,"expectedRevision":info["revision"]})
        )
        .is_err());
        assert!(citation_source(
            file.path(),
            &json!({"offset":1,"sourceStamp":info["sourceStamp"]})
        )
        .is_err());
        Ok(())
    }
}
