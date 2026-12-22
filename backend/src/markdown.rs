// Standalone desktop notes only. The caller has already verified the bound
// mainline, current edition and live role. Never forward local paths or text.
use crate::{host::*, reader, sync};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

const MAX: usize = 2 << 20;
const INVALID: &str = "请指定用户主目录内已有文件夹中的独立 Markdown，例如 ~/Documents/derivation.md。不能访问主线、实验、同步目录、隐藏文件、系统指令或链接。";

fn destination(host: &Host, input: &str) -> Result<PathBuf> {
    let home = std::env::home_dir().ok_or(INVALID)?;
    let path = match input.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None => PathBuf::from(input),
    };
    let relative = path.strip_prefix(&home).map_err(|_| INVALID)?;
    for component in relative.iter() {
        let part = component.to_str().ok_or(INVALID)?;
        if !reader::windows_part(part)
            || matches!(
                part.to_ascii_lowercase().as_str(),
                "kuromimi"
                    | "library"
                    | "appdata"
                    | "core"
                    | "experiments"
                    | "outputs"
                    | "raw"
                    | "skills"
                    | "rules"
            )
        {
            return Err(INVALID.into());
        }
    }
    let name = path.file_name().and_then(|f| f.to_str()).ok_or(INVALID)?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or(INVALID)?
        .to_ascii_lowercase();
    if !input.ends_with(name)
        || !matches!(reader::ext(name).as_str(), "md" | "markdown")
        || matches!(
            stem.as_str(),
            "agents"
                | "agents.override"
                | "gemini"
                | "claude"
                | "skill"
                | "mainline"
                | "baseline"
                | "evolution"
                | "conclusion"
        )
    {
        return Err(INVALID.into());
    }
    reader::checked(&home, &path).map_err(|_| INVALID)?;
    let parent = path.parent().ok_or(INVALID)?;
    let dir = parent.canonicalize().map_err(|_| INVALID)?;
    if !dir.is_dir()
        || !dir.starts_with(home.canonicalize()?)
        || dir.starts_with(host.root.canonicalize()?)
        || dir.starts_with(host.plugin.canonicalize()?)
    {
        return Err(INVALID.into());
    }
    Ok(dir.join(name))
}

fn load(path: &Path) -> Result<Vec<u8>> {
    let meta = path.symlink_metadata()?;
    if !meta.is_file() || meta.len() > MAX as u64 {
        return Err("请选择不超过 2 MiB 的普通 Markdown 文件。".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return Err(INVALID.into());
        }
    }
    let mut data = Vec::new();
    fs::File::open(path)?
        .take(MAX as u64 + 1)
        .read_to_end(&mut data)?;
    if data.len() > MAX || data.contains(&0) || std::str::from_utf8(&data).is_err() {
        return Err("请选择不超过 2 MiB 的 UTF-8 Markdown 文件。".into());
    }
    Ok(data)
}

fn revision(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

pub fn local(host: &Host, a: &Value) -> Result<Value> {
    let guard = sync::lock(&host.root.join("private/local-markdown.lock"))?;
    guard.lock()?;
    let path = destination(host, field(a, "path")?)?;
    if a["operation"] == "read_markdown" {
        let bytes = load(&path)?;
        return Ok(text_result(
            json!({"path":path,"revision":revision(&bytes),"content":std::str::from_utf8(&bytes)?}),
        ));
    }
    let content = field(a, "content")?;
    if content.trim().is_empty() || content.contains('\0') || content.len() > MAX {
        return Err("请输入不超过 2 MiB 的非空 Markdown。".into());
    }
    let expected = a.get("expectedRevision").and_then(Value::as_str);
    if expected.is_none() && path.try_exists()? {
        return Err(
            "文件已存在。仅在用户要求修改时先用 read_markdown 读取，再传入 expectedRevision。"
                .into(),
        );
    }
    let mut temp = NamedTempFile::new_in(path.parent().ok_or(INVALID)?)?;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    if let Some(expected) = expected {
        if revision(&load(&path)?) != expected {
            return Err("文件已更改，请重新读取并合并修改。".into());
        }
        temp.persist(&path)?;
    } else {
        temp.persist_noclobber(&path)?;
    }
    Ok(text_result(
        json!({"saved":"local_markdown","path":path,"created":expected.is_none(),"revision":revision(content.as_bytes())}),
    ))
}
