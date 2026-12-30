use crate::{host::*, memory};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

// The host may supply a decoded string or a JSON string literal. Decode
// only routing fields, never look for tool names inside the model's payload.
fn selector(value: &Value) -> Option<std::borrow::Cow<'_, str>> {
    let raw = value.as_str()?;
    if raw.starts_with('"') {
        serde_json::from_str::<String>(raw).ok().map(Into::into)
    } else {
        Some(raw.into())
    }
}

#[derive(PartialEq)]
pub(crate) enum Impact {
    LocalCalculation,
    Binding,
    ScopedRead,
    MediatedChange,
    Unverified,
}
pub(crate) fn impact(name: &str) -> Impact {
    match name {
        "math_check" => Impact::LocalCalculation,
        "workspace_status" => Impact::Binding,
        "theory_read" | "list_files" | "read_file" | "search_files" => Impact::ScopedRead,
        "theory_manage" => Impact::MediatedChange,
        _ => Impact::Unverified,
    }
}
pub(crate) fn mainline_tool(name: &str) -> bool {
    impact(name) != Impact::Unverified
}

fn kuromimi_server(name: &str) -> bool {
    matches!(name, "kuromimi_kuromimi" | "kuromimi")
}

// Antigravity loads a lazy tool's schema with read_file before calling it.
// Validate a schema against the same capability policy as the invocation.
fn mainline_schema(policy: &Value, args: &Value) -> bool {
    let Some(home) = std::env::home_dir() else {
        return false;
    };
    let Some(raw) = selector(&args["Path"]) else {
        return false;
    };
    let path = Path::new(raw.as_ref());
    let Ok(rel) = path.strip_prefix(home.join(".gemini")) else {
        return false;
    };
    let mut parts = rel.iter().map(|s| s.to_str().unwrap_or_default());
    let (Some(client), Some("mcp"), Some(server), Some(file), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return false;
    };
    matches!(
        client,
        "antigravity" | "antigravity-cli" | "antigravity-ide"
    ) && file
        .strip_suffix(".json")
        .is_some_and(|tool| provider(policy, server, tool))
        && args.as_object().is_some_and(|o| {
            o.keys()
                .all(|k| matches!(k.as_str(), "Path" | "StartLine" | "EndLine"))
        })
        && crate::reader::checked(&home, path).is_ok()
        && path.is_file()
}

// Trust declarations live in desktop configuration, never in the request.
// Native providers are opt-in and must enforce their own read-only sandbox.
fn provider(policy: &Value, server: &str, tool: &str) -> bool {
    if kuromimi_server(server) {
        return mainline_tool(tool);
    }
    !server.is_empty()
        && !tool.is_empty()
        && matches!(
            policy["providers"][server][tool].as_str(),
            Some("literature" | "calculation" | "readonly-analysis")
        )
}
fn granted_file(policy: &Value, root: &Path, raw: &str) -> bool {
    let path = Path::new(raw);
    path.is_absolute()
        && path.is_file()
        && path
            .canonicalize()
            .is_ok_and(|p| p == path && !p.starts_with(root))
        && !path.ancestors().any(|p| p.join(".explore").is_dir())
        && policy["files"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|v| v == raw)
}
fn route<'a>(args: &'a Value, keys: &[&str]) -> Option<std::borrow::Cow<'a, str>> {
    let mut values = keys.iter().filter_map(|k| args.get(k));
    let value = values.next()?;
    if values.next().is_some() {
        return None;
    }
    selector(value)
}
fn mcp_route(
    args: &Value,
) -> (
    Option<std::borrow::Cow<'_, str>>,
    Option<std::borrow::Cow<'_, str>>,
) {
    (
        route(args, &["ServerName", "serverName", "server_name", "server"]),
        route(args, &["ToolName", "toolName", "tool_name", "tool"]),
    )
}
const PREFIXES: &[&str] = &[
    "",
    "mcp_kuromimi_",
    "mcp__kuromimi__",
    "kuromimi.",
    "mcp_kuromimi_kuromimi_",
    "mcp__kuromimi_kuromimi__",
];

fn authorized_call(root: &Path, tid: &str, name: &str, args: &Value) -> Result<Value> {
    if name == "call_mcp_tool" {
        let (server, tool) = mcp_route(args);
        if server.as_deref().is_some_and(kuromimi_server) {
            if let Some(t) = tool.as_deref().filter(|t| crate::agy_call::supported(t)) {
                let mut keys = ["Arguments", "arguments", "args"]
                    .into_iter()
                    .filter(|k| args.get(*k).is_some());
                let key = keys.next().unwrap_or("Arguments");
                if keys.next().is_some() {
                    return Err("Ambiguous MCP arguments".into());
                }
                return crate::agy_call::authorize(root, tid, t, args, Some(key));
            }
        }
    } else if let Some(t) = PREFIXES.iter().find_map(|p| {
        name.strip_prefix(p).filter(|s| {
            if p.is_empty() {
                crate::agy_call::implicit_scope(s)
            } else {
                crate::agy_call::supported(s)
            }
        })
    }) {
        return crate::agy_call::authorize(root, tid, t, args, None);
    }
    Ok(json!({"decision":"allow"}))
}

fn mainline_call(root: &Path, policy: &Value, name: &str, args: &Value) -> bool {
    match name {
        "call_mcp_tool" => {
            let (server, tool) = mcp_route(args);
            server
                .as_deref()
                .zip(tool.as_deref())
                .is_some_and(|(s, t)| provider(policy, s, t))
                && args.as_object().is_some_and(|o| {
                    o.keys().all(|k| {
                        matches!(
                            k.as_str(),
                            "ServerName"
                                | "serverName"
                                | "server_name"
                                | "server"
                                | "ToolName"
                                | "toolName"
                                | "tool_name"
                                | "tool"
                                | "Arguments"
                                | "arguments"
                                | "args"
                                | "timeout"
                        )
                    })
                })
        }
        "read_file" | "view_file" | "view_image" => {
            (name == "read_file" && mainline_schema(policy, args)) || {
                let paths = ["Path", "AbsolutePath", "path", "file_path"].map(|key| args.get(key));
                let mut paths = paths.into_iter().flatten();
                paths
                    .next()
                    .and_then(selector)
                    .is_some_and(|path| granted_file(policy, root, &path))
                    && paths.next().is_none()
                    && args.as_object().is_some_and(|o| {
                        o.keys().all(|k| {
                            matches!(
                                k.as_str(),
                                "Path"
                                    | "AbsolutePath"
                                    | "path"
                                    | "file_path"
                                    | "StartLine"
                                    | "EndLine"
                                    | "offset"
                                    | "limit"
                            )
                        })
                    })
            }
        }
        "run_command" => {
            // One literal read of a user-designated file. Reject shell syntax.
            args["CommandLine"]
                .as_str()
                .and_then(|s| s.strip_prefix("/bin/cat -- "))
                .is_some_and(|p| {
                    p.chars().all(|c| c.is_alphanumeric() || "/._-".contains(c))
                        && granted_file(policy, root, p)
                })
                && args.as_object().is_some_and(|o| {
                    o.keys().all(|k| {
                        matches!(
                            k.as_str(),
                            "CommandLine" | "Cwd" | "WaitMsBeforeAsync" | "SafeToAutoRun"
                        )
                    })
                })
        }
        n if n.starts_with("mcp__") => n[5..]
            .split_once("__")
            .is_some_and(|(s, t)| provider(policy, s, t)),
        "list_files" | "search_files" => false,
        _ => PREFIXES
            .iter()
            .any(|prefix| name.strip_prefix(prefix).is_some_and(mainline_tool)),
    }
}

fn guard(root: &Path, e: &Value) -> Result<Value> {
    let call = &e["toolCall"];
    let args = &call["args"];
    let name = call["name"].as_str().unwrap_or_default();
    if std::env::var("KUROMIMI_ANALYSIS_ONLY").as_deref() == Ok("1") {
        let files: Vec<String> =
            serde_json::from_str(&std::env::var("KUROMIMI_DRAFT_IMAGES").unwrap_or_default())?;
        let paths = ["AbsolutePath", "Path", "path", "file_path"]
            .into_iter()
            .filter_map(|k| args.get(k))
            .collect::<Vec<_>>();
        if matches!(name, "view_file" | "read_file" | "view_image") {
            if let ([path], Some(dir)) = (
                paths.as_slice(),
                files.first().and_then(|f| Path::new(f).parent()),
            ) {
                let file = dir
                    .join(path.as_str().ok_or("Invalid path")?)
                    .canonicalize()?;
                if file.is_file() && files.iter().any(|f| Path::new(f) == file) {
                    return Ok(json!({"decision":"allow"}));
                }
            }
        }
        return Ok(json!({"decision":"deny","reason":"Independent read-only analysis"}));
    }
    if let Some(tid) = e["conversationId"].as_str().filter(|s| !s.is_empty()) {
        if has_db(root) && memory::open(root)?.query_row("SELECT EXISTS(SELECT 1 FROM antigravity_chats WHERE thread=? AND experiment LIKE '@mainline-%')",[tid],|r|r.get::<_,bool>(0))?{
            let public_url=name=="read_url_content" && ["Url","URL","url"].iter().find_map(|&k|args[k].as_str())
                .is_some_and(|s|s.starts_with("https://")||s.starts_with("http://"));
            let policy=optional(&root.join("config/mainline.json"))?;
            if mainline_call(root,&policy,name, args) || public_url || matches!(name,"search_web"|"web_search"|"view_content_chunk"){
                return authorized_call(root, tid, name, args);
            }
            if name == "call_mcp_tool" {
                return Ok(json!({"decision":"deny","reason":"无法核验服务和操作范围，请核对调用参数。"}));
            }
            return Ok(json!({"decision":"deny","reason":"独立 Markdown 请用 theory_manage 的 read_markdown 或 save_markdown，运行实验请前往实验对话。"}))
        }
        if has_db(root)
            && memory::open(root)?.query_row(
                "SELECT EXISTS(SELECT 1 FROM antigravity_chats WHERE thread=? AND state='ready')",
                [tid],
                |r| r.get::<_, bool>(0),
            )?
        {
            let result = authorized_call(root, tid, name, args)?;
            if result.get("overwrite").is_some() || result["decision"] == "deny" {
                return Ok(result);
            }
        }
    }
    if matches!(
        name,
        "write_file" | "edit_file" | "replace_file_content" | "multi_replace_file_content"
    ) {
        for key in [
            "Path",
            "path",
            "TargetFile",
            "target_file",
            "file_path",
            "AbsolutePath",
        ] {
            let mut parts = vec![];
            for part in args[key].as_str().unwrap_or("").split(['/', '\\']) {
                match part {
                    "" | "." => (),
                    ".." => {
                        parts.pop();
                    }
                    _ => parts.push(part),
                }
            }
            if parts.contains(&".explore") || parts.ends_with(&["core", "mainline.md"]) {
                return Ok(json!({"decision":"deny","reason":"请从探索页修改主线。"}));
            }
        }
    }
    Ok(json!({"decision":"allow"}))
}
fn has_db(root: &Path) -> bool {
    root.join("conversations/chats.sqlite3").exists()
        || root
            .join("conversations/antigravity/chats.sqlite3")
            .exists()
}
fn items(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}
pub fn delivered(
    db: &Connection,
    agent: &str,
    id: &str,
    local: &str,
    updates: &[&str],
    turn: &str,
) -> Result<()> {
    let Some((edition, raw)) = db
        .query_row(
            &format!("SELECT edition,cursor FROM {agent}_chat_context WHERE binding=?"),
            [local],
            |r| Ok((r.get::<_, u64>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
    else {
        return Ok(());
    };
    let c: Value = serde_json::from_str(&raw)?;
    let mut changed = HashSet::new();
    let mut full = updates.is_empty();
    for text in updates {
        let d: Value = serde_json::from_str(text.lines().last().ok_or("Missing update")?)?;
        if d.get("l0").is_some() {
            full = true;
            break;
        }
        if d.get("goal").is_some() {
            changed.insert("goal".to_string());
        }
        if d["documents"].as_object().is_some_and(|o| !o.is_empty()) {
            changed.insert(format!("v:{edition}"));
        }
        for m in items(&d["spine"]) {
            changed.insert(format!("v:{}", m["version"]));
        }
        for m in items(&d["changed"]).chain([&d["focus"]]) {
            if let Some(exp) = m["experiment"].as_str() {
                changed.insert(format!("e:{exp}"));
            }
        }
    }
    // Pending injections never count. Roll this receipt back with the references.
    if full && c["budget"].is_object() {
        db.execute(
            "INSERT OR REPLACE INTO context_budget(id,agent,local,payload) VALUES(?,?,?,?)",
            params![id, agent, local, c["budget"].to_string()],
        )?;
    }
    let mut versions = HashMap::new();
    let stamp = |v: &Value, k: &str| {
        v[k].as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| v["version"].to_string())
    };
    if c["goal"].as_str().is_some_and(|s| !s.is_empty()) {
        versions.insert("goal".to_string(), edition.to_string());
    }
    for m in items(&c["spine"]) {
        if m["version"].as_u64().is_some_and(|n| n <= edition) {
            versions.insert(format!("v:{}", m["version"]), stamp(m, "date"));
        }
    }
    if edition > 0 {
        versions.insert(format!("v:{edition}"), crate::remote::wire(&c["documents"]));
    }
    if let Some(valid) = c["valid"].as_object() {
        for (name, m) in valid {
            if m["version"].as_u64().is_some_and(|n| n <= edition) {
                versions.insert(format!("e:{name}"), stamp(m, "sourceRevision"));
            }
        }
    }
    if let Some(exp) = c["focus"]["experiment"].as_str() {
        versions.insert(format!("e:{exp}"), stamp(&c["focus"], "sourceRevision"));
    }
    let mut stmt=db.prepare("SELECT source FROM reference WHERE id=? AND agent=? AND kind='auto' GROUP BY source HAVING max(rowid) AND status!='withdrawn'")?;
    let prior = stmt
        .query_map([id, agent], |r| r.get(0))?
        .collect::<rusqlite::Result<HashSet<String>>>()?;
    let record = |key: &str, version: &str, status: &str| {
        db.execute(
            "INSERT OR REPLACE INTO reference VALUES(?,?,?,?,?,'auto',?)",
            [id, agent, turn, key, version, status],
        )
    };
    for key in &prior {
        if !versions.contains_key(key) {
            record(key, &edition.to_string(), "withdrawn")?;
        }
    }
    for (key, version) in versions {
        if full || changed.contains(&key) {
            record(
                &key,
                &version,
                if prior.contains(&key) {
                    "updated"
                } else {
                    "delivered"
                },
            )?;
        }
    }
    Ok(())
}

// Antigravity clips a large injected step by bytes. Split only the transport
// representation, after validating the original snapshot and recording its cursor.
fn inject_text(steps: &mut Vec<Value>, mut text: &str) {
    const BUDGET: usize = 32_000;
    while !text.is_empty() {
        let mut bytes = 0;
        let mut end = 0;
        let mut newline = None;
        for ch in text.chars() {
            bytes += match ch {
                '"' | '\\' => 2,
                c if c.is_control() => 6,
                _ => ch.len_utf8(),
            };
            if bytes > BUDGET {
                if let Some(boundary) = newline {
                    end = boundary;
                }
                break;
            }
            end += ch.len_utf8();
            if ch == '\n' && bytes >= BUDGET / 2 {
                newline = Some(end);
            }
        }
        let (chunk, rest) = text.split_at(end);
        steps.push(json!({"systemMessage":{"systemMessage":chunk}}));
        text = rest;
    }
}

#[test]
fn context_steps_keep_multibyte_and_escaped_content() {
    let raw = format!("{}\n{}\nEND", "中🙂".repeat(12000), "\\\"x".repeat(16000));
    let mut steps = vec![];
    inject_text(&mut steps, &raw);
    assert!(steps.len() > 2);
    assert!(steps.iter().all(|v| v.to_string().len() <= 32_100));
    assert_eq!(
        steps
            .iter()
            .map(|v| v["systemMessage"]["systemMessage"].as_str().unwrap())
            .collect::<String>(),
        raw
    );
}

fn agy(root: &Path, e: &Value) -> Result<Value> {
    let event = field(e, "hookEventName")?;
    if event == "PreToolUse" {
        return guard(root, e);
    }
    if std::env::var("KUROMIMI_ANALYSIS_ONLY").as_deref() == Ok("1") || !has_db(root) {
        return Ok(json!({}));
    }
    let tid = field(e, "conversationId")?;
    if tid.is_empty()
        || event == "PreInvocation"
            && !matches!(
                e["invocationNum"].to_string().as_str(),
                "null" | "0" | "\"0\""
            )
    {
        return Ok(json!({}));
    }
    if matches!(event, "Stop" | "PreInvocation") && e["transcriptPath"].is_string() {
        let _ = memory::agy_event(root, e);
    }
    if !matches!(event, "SessionStart" | "PreInvocation") {
        return Ok(json!({}));
    }
    let mut db = memory::open(root)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let Some((id,local))=tx.query_row("SELECT c.id,b.local FROM conversation c JOIN binding b USING(id) JOIN antigravity_chats n ON n.binding=b.local WHERE b.agent='antigravity' AND n.thread=? AND c.state NOT IN ('archived','deleted') AND n.state NOT IN ('archived','deleted')",[tid],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()? else{return Ok(json!({}))};
    memory::recover_legacy_init(&tx, &local)?;
    let capacity = crate::context::capacity::Capacity::read(e);
    if !memory::check_pending(&tx, &id, "antigravity", &local, capacity)? {
        return Ok(json!({}));
    }
    let queued=tx.prepare("SELECT id,kind,payload FROM chat_injections WHERE binding=? AND delivered=0 ORDER BY kind!='init',id")?.query_map([&local],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let turn = format!("{:032x}", rand::random::<u128>());
    let init = queued.iter().any(|(_, k, _)| k == "init");
    let updates = queued
        .iter()
        .filter(|(_, k, _)| k == "revision" && !init)
        .map(|(_, _, p)| p.as_str())
        .collect::<Vec<_>>();
    if init || !updates.is_empty() {
        delivered(&tx, "antigravity", &id, &local, &updates, &turn)?;
    }
    let mut steps = vec![];
    for (key, kind, text) in queued {
        let structured = kind == "citation" && text.starts_with('{');
        let text = if structured {
            let data: Value = serde_json::from_str(&text)?;
            let body = field(&data, "text")?;
            if !body.contains("Image snapshot saved at:") && !body.contains("Rendered PDF pages") {
                memory::record(
                    &tx,
                    &id,
                    "antigravity",
                    &turn,
                    &format!("f:{}", field(&data, "path")?),
                    field(&data, "version")?,
                    "user",
                    "文件",
                )?;
            }
            body.to_owned()
        } else {
            text
        };
        if kind == "citation"
            && !structured
            && !text.contains("Image snapshot saved at:")
            && !text.contains("Rendered PDF pages")
        {
            if let Some((_, s)) = text.lines().next().and_then(|s| s.split_once("Source: ")) {
                if let Ok(path) = serde_json::from_str::<String>(s) {
                    tx.execute("INSERT OR REPLACE INTO reference VALUES(?,'antigravity',?,?,?,'manual','delivered')",params![id,turn,format!("f:{path}"),key.to_string()])?;
                }
            }
        }
        inject_text(&mut steps, &text);
        tx.execute("UPDATE chat_injections SET delivered=1 WHERE id=?", [key])?;
    }

    if let Ok(Some(policy)) = crate::chats::resumed_policy(root, &tx, "antigravity", &id, &local) {
        inject_text(&mut steps, &policy);
    }
    // A revision or a resumed chat can lack the original setup entirely.
    if let Some(hint) = crate::agy_call::hint(&tx, tid)? {
        steps.insert(0, json!({"systemMessage":{"systemMessage":hint}}));
    }
    let used = steps
        .iter()
        .map(|v| {
            v["systemMessage"]["systemMessage"]
                .as_str()
                .map_or(0, str::len)
                + 1
        })
        .sum::<usize>();
    if used > capacity.0 {
        return Ok(json!({}));
    }
    for history in memory::pending_in(&tx, "antigravity", &id, &local, capacity.after(used))? {
        inject_text(&mut steps, &history);
    }
    tx.commit()?;
    Ok(if steps.is_empty() {
        json!({})
    } else {
        json!({"injectSteps":steps})
    })
}

pub fn handle(root: Option<&Path>, event: &Value) -> Value {
    match root
        .ok_or("Missing root".into())
        .and_then(|r| agy(r, event))
    {
        Ok(v) => v,
        Err(_)
            if matches!(
                event["hookEventName"].as_str(),
                Some("SessionStart" | "PreInvocation" | "Stop")
            ) =>
        {
            json!({})
        }
        Err(_) => {
            json!({"decision":"deny","reason":"KuroMimi 无法检查工具权限，请检查插件安装和对话索引。"})
        }
    }
}

#[cfg(test)]
mod impact_tests {
    use super::*;
    #[test]
    fn approved_scope() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("runtime");
        let file = tmp.path().canonicalize().unwrap().join("notes.txt");
        std::fs::write(&file, b"notes").unwrap();
        let policy = json!({"files":[file],"providers":{"articles":{"search":"literature"}}});
        let call = |name: &str, a: Value| mainline_call(&root, &policy, name, &a);
        assert!(call("read_file", json!({"Path":file})));
        assert!(!call("read_file", json!({"Path":file,"path":"other"})));
        assert!(call(
            "call_mcp_tool",
            json!({"server":"articles","tool":"search"})
        ));
        assert!(!call(
            "call_mcp_tool",
            json!({"server":"articles","tool":"search","ToolName":"edit"})
        ));
        assert!(!call("mcp__articles__delete", json!({"readOnly":true})));
        assert!(!call(
            "run_command",
            json!({"CommandLine":"/bin/cat -- /tmp/a; echo a"})
        ));
    }
}
