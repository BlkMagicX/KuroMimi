// Only the local binding is required. Never forward paths or content over SSH.
use crate::{host::*, reader, sync};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

const MAX: usize = 24 << 20;
const INVALID: &str =
    "请指定独立的 Markdown、LaTeX 或文本文件。不能访问托管资源、隐藏文件或系统指令。";

fn expand(input: &str) -> Result<PathBuf> {
    let home = std::env::home_dir().ok_or(INVALID)?;
    Ok(input
        .strip_prefix("~/")
        .map_or_else(|| PathBuf::from(input), |r| home.join(r)))
}

fn directory(host: &Host, path: &Path, create: bool) -> Result<(PathBuf, PathBuf)> {
    let home = std::env::home_dir().ok_or(INVALID)?;
    let mut roots = vec![home.clone()];
    // Additional roots must be configured by the desktop user, never by tool arguments.
    let config = optional(&host.root.join("config/documents.json"))?;
    for p in config["roots"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if Path::new(p).is_absolute() {
            roots.push(PathBuf::from(p));
        }
    }
    let root = roots
        .iter()
        .filter(|r| path.starts_with(r))
        .max_by_key(|r| r.components().count())
        .ok_or(INVALID)?;
    for component in path.strip_prefix(root)?.components() {
        let std::path::Component::Normal(name) = component else {
            return Err(INVALID.into());
        };
        let part = name.to_str().ok_or(INVALID)?;
        if part.starts_with('.')
            || part.chars().any(char::is_control)
            || cfg!(windows) && !reader::windows_part(part)
        {
            return Err(INVALID.into());
        }
    }
    let protected = [host.root.canonicalize()?, host.plugin.canonicalize()?];
    let canonical = root.canonicalize()?;
    let allowed = |dir: &Path| {
        dir.strip_prefix(&canonical)
            .is_ok_and(|rel| rel.iter().all(|p| !p.to_string_lossy().starts_with('.')))
            && !protected.iter().any(|p| dir.starts_with(p))
            && !dir.ancestors().any(|p| p.join(".explore").is_dir())
    };
    let mut dir = canonical.clone();
    for part in path.strip_prefix(root)?.iter() {
        dir.push(part);
        if !dir.try_exists()? && create && !dir.is_symlink() && allowed(&dir) {
            fs::create_dir(&dir)?;
        }
        dir = dir.canonicalize()?;
        if !allowed(&dir) || !dir.is_dir() {
            return Err(INVALID.into());
        }
    }
    if !allowed(&dir) {
        return Err(INVALID.into());
    }
    Ok((canonical, dir))
}

fn document_name(name: &str) -> bool {
    !name.starts_with('.')
        && !name.chars().any(char::is_control)
        && (!cfg!(windows) || reader::windows_part(name))
        && matches!(
            reader::ext(name).as_str(),
            "md" | "markdown" | "tex" | "txt"
        )
        && !matches!(
            name.to_lowercase().as_str(),
            "agents.md" | "agents.override.md" | "gemini.md" | "claude.md" | "skill.md"
        )
}

fn document_path(host: &Host, input: &str, create: bool) -> Result<(PathBuf, PathBuf)> {
    let path = expand(input)?;
    let name = path.file_name().and_then(|v| v.to_str()).ok_or(INVALID)?;
    if !input.ends_with(name) || !document_name(name) {
        return Err(INVALID.into());
    }
    let (root, dir) = directory(host, path.parent().ok_or(INVALID)?, create)?;
    Ok((root, dir.join(name)))
}

fn destination(host: &Host, input: &str, create: bool) -> Result<PathBuf> {
    let (root, file) = document_path(host, input, create)?;
    if file.is_symlink() {
        let real = file.canonicalize()?;
        if !real.is_file() || !real.starts_with(root) {
            return Err(INVALID.into());
        }
        return destination(host, real.to_str().ok_or(INVALID)?, false);
    }
    Ok(file)
}

// Validate and digest the complete file while buffering only a UTF-8 page.
// In append mode copy each validated chunk into the atomic replacement.
fn scan(
    host: &Host,
    path: &Path,
    offset: usize,
    mut copy: Option<&mut NamedTempFile>,
) -> Result<(String, String, Option<usize>)> {
    let meta = path.symlink_metadata()?;
    if !meta.is_file() {
        return Err(INVALID.into());
    }
    let mut file = fs::File::open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let opened = file.metadata()?;
        if opened.ino() != meta.ino() || opened.dev() != meta.dev() {
            return Err(INVALID.into());
        }
        if opened.nlink() > 1 {
            // No filesystem-wide crawl. The desktop user must explicitly name
            // every alias. Atomic save replaces only the selected directory entry.
            let config = optional(&host.root.join("config/documents.json"))?;
            let mut links = std::collections::HashSet::new();
            for link in config["hardlinks"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                let Ok(other) = destination(host, link, false) else {
                    continue;
                };
                let Ok(info) = other.symlink_metadata() else {
                    continue;
                };
                if info.is_file() && info.ino() == opened.ino() && info.dev() == opened.dev() {
                    // Count the actual spelling once even on a case-insensitive volume.
                    if other.parent().is_some_and(|dir| {
                        fs::read_dir(dir).is_ok_and(|mut entries| {
                            entries.any(|e| e.is_ok_and(|entry| entry.path() == other))
                        })
                    }) {
                        links.insert(other);
                    }
                }
            }
            if !links.contains(path) || links.len() as u64 != opened.nlink() {
                return Err(INVALID.into());
            }
        }
    }
    let mut buf = [0u8; 65536];
    let mut carry = 0;
    let mut hash = Sha256::new();
    let mut page = String::new();
    let mut n = 0usize;
    let end = offset.saturating_add(150000);
    loop {
        let count = file.read(&mut buf[carry..])?;
        if count == 0 {
            if carry != 0 {
                return Err(INVALID.into());
            }
            break;
        }
        let len = count + carry;
        let valid = match std::str::from_utf8(&buf[..len]) {
            Ok(t) => t,
            Err(e) if e.error_len().is_none() => std::str::from_utf8(&buf[..e.valid_up_to()])?,
            Err(_) => return Err(INVALID.into()),
        };
        if valid.contains('\0') {
            return Err(INVALID.into());
        }
        hash.update(valid.as_bytes());
        if let Some(dst) = copy.as_mut() {
            dst.write_all(valid.as_bytes())?;
        }
        for ch in valid.chars() {
            if (offset..end).contains(&n) {
                page.push(ch);
            }
            n += 1;
        }
        let processed = valid.len();
        carry = len - processed;
        buf.copy_within(processed..len, 0);
    }
    Ok((
        format!("{:x}", hash.finalize()),
        page,
        (n > end).then_some(end),
    ))
}

fn revision(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

// Local organization never follows a file alias or replaces an existing destination.
// Listing only exposes eligible names, not document contents or revisions.
fn list_documents(host: &Host, a: &Value) -> Result<Value> {
    let input = expand(field(a, "path")?)?;
    let (_, dir) = directory(host, &input, false)?;
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    let mut entries = vec![];
    for item in fs::read_dir(&dir)? {
        let item = item?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        let kind = item.file_type()?;
        if kind.is_dir() {
            if directory(host, &input.join(&name), false).is_err() {
                continue;
            }
        } else if !kind.is_file() || !document_name(&name) {
            continue;
        }
        entries.push((name, kind.is_dir()));
    }
    entries.sort_unstable();
    let end = offset.saturating_add(200);
    let next = (end < entries.len()).then_some(end);
    let page: Vec<_> = entries
        .into_iter()
        .skip(offset)
        .take(200)
        .map(|(name, folder)| json!({"name":name,"folder":folder}))
        .collect();
    Ok(text_result(json!({"path":dir,"entries":page,"next":next})))
}

#[cfg(not(windows))]
fn trash(path: &Path) -> Result<()> {
    crate::lifecycle::recycle(path)
}

#[cfg(windows)]
fn trash(path: &Path) -> Result<()> {
    // The mirror helper recycles directories only on Windows. Never interpolate a file name.
    let result = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            r#"$ErrorActionPreference='Stop'
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:KUROMIMI_DOCUMENT,
[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,
[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)"#,
        ])
        .env("KUROMIMI_DOCUMENT", path)
        .output()?;
    if !result.status.success() || path.try_exists()? || path.is_symlink() {
        return Err("无法移至回收站。".into());
    }
    Ok(())
}

fn organize(host: &Host, a: &Value, op: &str) -> Result<Value> {
    let (_, path) = document_path(host, field(a, "path")?, false)?;
    let expected = field(a, "expectedRevision")?;
    let verify = |copy: Option<&mut NamedTempFile>| -> Result<()> {
        if scan(host, &path, usize::MAX, copy)?.0 != expected {
            return Err("文稿已更改，请先重新读取。".into());
        }
        Ok(())
    };
    verify(None)?;
    if op == "trash_document" {
        trash(&path)?;
        return Ok(text_result(json!({"trashed":true,"path":path})));
    }
    let target = field(a, "target")?;
    let dest = if op == "rename_document" {
        if target.contains(['/', '\\']) || !document_name(target) {
            return Err("重命名仅接受新文件名，跨目录请使用 move_document。".into());
        }
        path.with_file_name(target)
    } else {
        document_path(host, target, true)?.1
    };
    if dest.try_exists()? || dest.is_symlink() {
        return Err("目标已存在，请使用其他文件名。".into());
    }
    let mut tmp = NamedTempFile::new_in(dest.parent().ok_or(INVALID)?)?;
    verify(Some(&mut tmp))?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(&dest)?;
    if op != "copy_document" {
        // A cross-volume move must leave a recoverable copy after any failure.
        if verify(None).is_err() || fs::remove_file(&path).is_err() {
            return Err("目标副本已保留，原文件已变化或无法移除，请核对两处文稿。".into());
        }
    }
    Ok(text_result(
        json!({"operation":op,"source":path,"path":dest,"revision":expected}),
    ))
}

pub fn local(host: &Host, a: &Value) -> Result<Value> {
    let guard = sync::lock(&host.root.join("private/local-markdown.lock"))?;
    guard.lock()?;
    match field(a, "operation")? {
        "list_documents" => return list_documents(host, a),
        op @ ("rename_document" | "move_document" | "copy_document" | "trash_document") => {
            return organize(host, a, op)
        }
        "read_markdown" | "save_markdown" => (),
        _ => return Err("未知的本地文稿操作。".into()),
    }
    let path = destination(
        host,
        field(a, "path")?,
        a["operation"] == "save_markdown" && a.get("expectedRevision").is_none(),
    )?;
    if a["operation"] == "read_markdown" {
        let offset = a["offset"].as_u64().unwrap_or_default() as usize;
        let (rev, body, next) = scan(host, &path, offset, None)?;
        if a.get("expectedRevision").is_some_and(|r| *r != rev) {
            return Err("文件已更改，请重新读取。".into());
        }
        return Ok(text_result(
            json!({"path":path,"revision":rev,"content":body,"next":next}),
        ));
    }
    let content = field(a, "content")?;
    if content.contains('\0') || content.len() > MAX {
        return Err("请输入不超过 24 MiB 的UTF-8 文稿。".into());
    }
    let expected = a.get("expectedRevision").and_then(Value::as_str);
    if expected.is_none() && path.try_exists()? {
        return Err(
            "文件已存在。仅在用户要求修改时先用 read_markdown 读取，再传入 expectedRevision。"
                .into(),
        );
    }
    let mut temp = NamedTempFile::new_in(path.parent().ok_or(INVALID)?)?;
    let append = a["append"] == true;
    if append {
        if Some(scan(host, &path, usize::MAX, Some(&mut temp))?.0.as_str()) != expected {
            return Err("追加前请核对当前修订。".into());
        }
    }
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    if let Some(expected) = expected {
        if scan(host, &path, usize::MAX, None)?.0 != expected {
            return Err("文件已更改，请重新读取并合并修改。".into());
        }
        temp.persist(&path)?;
    } else {
        temp.persist_noclobber(&path)?;
    }
    let rev = if append {
        scan(host, &path, usize::MAX, None)?.0
    } else {
        revision(content.as_bytes())
    };
    Ok(text_result(
        json!({"saved":"local_markdown","path":path,"created":expected.is_none(),"revision":rev}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn organize_documents() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let mut h = Host::delivery_check("codex")?;
        h.root = root.join("runtime");
        fs::create_dir_all(h.root.join("config"))?;
        fs::create_dir(h.root.join("private"))?;
        fs::write(
            h.root.join("config/documents.json"),
            json!({"roots":[root]}).to_string(),
        )?;
        fs::create_dir(root.join("managed"))?;
        fs::create_dir(root.join("managed/.explore"))?;
        for name in ["main.md", "draft.tex", "AGENTS.md", ".hidden.md", "skip.py"] {
            fs::write(root.join(name), "正文")?;
        }
        let page = local(&h, &json!({"operation":"list_documents","path":root}))?;
        assert_eq!(
            page["structuredContent"]["entries"],
            json!([
                {"folder":false,"name":"draft.tex"},{"folder":false,"name":"main.md"}
            ])
        );
        let rev = revision("正文".as_bytes());
        let source = root.join("main.md");
        let mut args = json!({"operation":"rename_document","path":source,"expectedRevision":rev});
        for bad in ["draft.tex", "../hidden.md", "AGENTS.md", "forbidden.py"] {
            args["target"] = json!(bad);
            assert!(local(&h, &args).is_err());
        }
        args["target"] = json!("新名.md");
        local(&h, &args)?;
        assert!(!source.exists());
        args["path"] = json!(root.join("新名.md"));
        args["operation"] = json!("copy_document");
        args["target"] = json!(root.join("managed/not-allowed.md"));
        assert!(local(&h, &args).is_err());
        args["target"] = json!(root.join("drafts/copy.md"));
        local(&h, &args)?;
        assert!(local(&h, &args).is_err());
        assert_eq!(fs::read_to_string(root.join("drafts/copy.md"))?, "正文");
        args["operation"] = json!("move_document");
        args["target"] = json!(root.join("other/moved.md"));
        local(&h, &args)?;
        assert!(!root.join("新名.md").exists());
        args["path"] = args["target"].take();
        args["operation"] = json!("trash_document");
        args["expectedRevision"] = json!("stale");
        assert!(local(&h, &args).is_err());
        assert_eq!(fs::read_to_string(root.join("other/moved.md"))?, "正文");
        #[cfg(unix)]
        {
            let alias = root.join("shortcut.md");
            std::os::unix::fs::symlink(root.join("other/moved.md"), &alias)?;
            args["path"] = json!(alias);
            args["expectedRevision"] = json!(rev);
            assert!(local(&h, &args).is_err());
        }
        Ok(())
    }

    #[test]
    fn independent_documents() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let mut h = Host::delivery_check("codex")?;
        h.root = root.join("runtime");
        fs::create_dir_all(h.root.join("config"))?;
        fs::create_dir(h.root.join("private"))?;
        fs::write(
            h.root.join("config/documents.json"),
            json!({"roots":[root]}).to_string(),
        )?;
        let path = root.join("paper/outputs/baseline.md");
        let mut a = json!({"operation":"save_markdown","path":path,"content":""});
        let rev = local(&h, &a)?["structuredContent"]["revision"].clone();
        assert!(local(&h, &a).is_err());
        a["expectedRevision"] = rev;
        a["content"] = json!("$x$");
        local(&h, &a)?;
        assert!(local(&h, &a).is_err());
        assert_eq!(fs::read_to_string(&path)?, "$x$");
        a["expectedRevision"] = json!(revision(b"$x$"));
        a["append"] = json!(true);
        a["content"] = json!("文".repeat(150000));
        local(&h, &a)?;
        let (rev, first, next) = scan(&h, &path, 0, None)?;
        assert_eq!(rev, revision(&fs::read(&path)?));
        assert!(first.starts_with("$x$文"));
        assert_eq!(scan(&h, &path, next.unwrap(), None)?.1, "文文文");
        assert!(local(&h, &a).is_err());
        #[cfg(unix)]
        {
            let alias = root.join("paper/safe.md");
            std::os::unix::fs::symlink(&path, &alias)?;
            assert_eq!(destination(&h, alias.to_str().unwrap(), false)?, path);
            let hard = root.join("paper/shared.txt");
            fs::hard_link(&path, &hard)?;
            assert!(scan(&h, &path, 0, None).is_err());
            fs::write(
                h.root.join("config/documents.json"),
                json!({"roots":[root],"hardlinks":[hard,path]}).to_string(),
            )?;
            assert_eq!(scan(&h, &hard, 0, None)?.0, rev);
        }
        for file in [
            "runtime/output.md",
            "paper/../skip.md",
            "paper/.explore/out.md",
            "paper/AGENTS.md",
        ] {
            assert!(destination(&h, root.join(file).to_str().unwrap(), true).is_err());
        }
        Ok(())
    }
}
