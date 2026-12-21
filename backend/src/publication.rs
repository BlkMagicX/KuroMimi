use crate::{
    host::*,
    remote::{device, sign, wire, Connection},
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
pub struct Ticket {
    issued: Instant,
    scope: Value,
    profile: Value,
    confirm: String,
    payload: Value,
}
fn draft(
    h: &Host,
    scope: &Value,
    p: &Value,
    revision: &Value,
    save: Option<(&str, &str)>,
    discard: Option<&str>,
) -> Result<Value> {
    let path = h.root.join("private/mainline-drafts.sqlite3");
    if path.is_symlink() {
        return Err("请检查本机草稿目录。".into());
    }
    if save.is_none() && !path.try_exists()? {
        return Ok(Value::Null);
    }
    let key = wire(&json!([
        scope["server"],
        scope["workspace"],
        scope["id"],
        p["host"],
        revision
    ]));
    let mut db = rusqlite::Connection::open(path)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS drafts(scope TEXT PRIMARY KEY,ticket TEXT,path TEXT,content TEXT,created REAL)")?;
    let tx = db.transaction()?;
    if let Some(ticket) = discard {
        tx.execute(
            "DELETE FROM drafts WHERE scope=? AND ticket=?",
            params![key, ticket],
        )?;
    }
    if let Some((name, content)) = save {
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs_f64();
        tx.execute("DELETE FROM drafts WHERE created<?", [now - 604800.0])?;
        let ticket = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 18]>());
        if tx.execute(
            "INSERT OR IGNORE INTO drafts VALUES(?,?,?,?,?)",
            params![key, ticket, name, content, now],
        )? == 0
        {
            return Err("已有待确认的草稿，请先在探索页处理。".into());
        }
    }
    let result=tx.query_row("SELECT ticket,path,content FROM drafts WHERE scope=?",[key],|r|Ok(json!({"ticket":r.get::<_,String>(0)?,"path":r.get::<_,String>(1)?,"content":r.get::<_,String>(2)?}))).optional()?;
    tx.commit()?;
    Ok(result.unwrap_or_default())
}
fn decode(v: &Value) -> Result<String> {
    let body = String::from_utf8(STANDARD.decode(v.as_str().ok_or("缺少主线文档。")?)?)?;
    let body = body.strip_prefix('\u{feff}').unwrap_or(&body);
    if body.trim().is_empty() || body.contains('\0') {
        return Err("请提供非空的主线文档。".into());
    }
    Ok(body.into())
}
impl Connection {
    pub fn publication(&mut self, h: &Host, op: &str, a: &Value, p: &Value) -> Result<Value> {
        let server = field(a, "server")?;
        let workspace = field(a, "workspace")?;
        let scope = json!({"server":server,"workspace":workspace,"id":field(a,"id")?});
        let key = h.root.join("private/publication");
        let id = device(&key)?;
        self.tickets
            .retain(|_, t| t.issued.elapsed().as_secs() < 150);
        if op == "explore_discard" {
            draft(
                h,
                &scope,
                p,
                &a["revision"],
                None,
                Some(field(a, "ticket")?),
            )?;
            return Ok(result(json!({"discarded":true})));
        }
        if op == "explore_confirm" {
            let ticket = self
                .tickets
                .remove(field(a, "ticket")?)
                .filter(|t| t.scope == scope && t.profile == *p && t.confirm == a["confirm"])
                .ok_or("确认已过期，请重新操作。")?;
            let payload = ticket.payload;
            if payload["device"] != id {
                return Err("本机设备已变化。".into());
            }
            let mut request = scope.clone();
            request["signature"] = json!(sign(&key, &payload, "kuromimi-explore")?);
            request["payload"] = payload;
            let data = self.rpc(h, server, workspace, p, "explore_apply", &request)?;
            let payload = &request["payload"];
            if payload["action"] == "revise" {
                let rev = &payload["revision"];
                if let Ok(row) = draft(h, &scope, p, rev, None, None) {
                    if row["path"]
                        .as_str()
                        .is_some_and(|path| payload["files"].get(path).is_some())
                    {
                        let _ = draft(h, &scope, p, rev, None, row["ticket"].as_str());
                    }
                }
            }
            return Ok(result(data));
        }
        let state = self.rpc(h, server, workspace, p, "explore_state", &scope)?;
        let full = !id.is_empty()
            && state["devices"]
                .as_array()
                .is_some_and(|v| v.contains(&json!(id)));
        let rev = &state["revision"];
        let head = state["versions"].as_array().ok_or("主线版本异常。")?.len();
        if op == "explore_draft" || op == "mainline_propose" {
            if !full || a["revision"] != *rev {
                return Err("主线或授权已变化，请刷新。".into());
            }
            if op == "explore_draft" {
                return Ok(result(json!({"draft":draft(h,&scope,p,rev,None,None)?})));
            }
            if head == 0 {
                return Err("请先建立主线并授权本机。".into());
            }
            let docs = self.rpc(h, server, workspace, p, "explore_documents", &scope)?;
            let path = field(a, "path")?;
            let content = field(a, "content")?;
            if docs["revision"] != *rev || !docs["documents"][path].is_string() {
                return Err("请选择当前主线的现有文档。".into());
            }
            if content.trim().is_empty()
                || content.contains('\0')
                || content.len() > 24 << 20
                || docs["documents"][path] == content
            {
                return Err("请提供有效且有变化的 Markdown 正文。".into());
            }
            draft(h, &scope, p, rev, Some((path, content)), None)?;
            return Ok(text_result(
                json!({"version":docs["version"],"path":path,"status":"pending_user_review","message":"草稿已保存在本机，请在探索页核对并确认。服务器尚未修改。"}),
            ));
        }
        let action = field(a, "action")?;
        let data: Value = serde_json::from_str(field(a, "content")?)?;
        if !data.is_object()
            || !matches!(
                action,
                "publish" | "baseline" | "approve" | "inherit" | "revise"
            )
        {
            return Err("无效的主线操作。".into());
        }
        if *rev != data["revision"] {
            return Err("版本已变化，请刷新后重试。".into());
        }
        if !(full || action == "inherit" && state["members"][&id]["role"] == "experiment") {
            return Err("当前设备没有此操作的权限。".into());
        }
        let version = data["version"].as_u64().ok_or("无效的版本。")?;
        let mut payload = scope.clone();
        payload["version"] = json!(version);
        payload["device"] = json!(id);
        payload["action"] = json!(action);
        payload["revision"] = rev.clone();
        payload["accessRevision"] = json!(state["accessRevision"].as_str().unwrap_or(""));
        payload["expires"] = json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() + 180);
        for k in ["target", "experiment"] {
            payload[k] = json!(data[k].as_str().unwrap_or(""))
        }
        for k in ["summary", "goal"] {
            if let Some(v) = data.get(k) {
                payload[k] = v.clone()
            }
        }
        payload["files"] = data.get("files").cloned().unwrap_or(json!({}));
        payload["scope"] = data["scope"].clone();
        payload["basis"] = data.get("basis").cloned().unwrap_or(json!([]));
        let files = payload["files"].as_object().ok_or("无效的文件列表。")?;
        match action {
            "approve" => {
                let role = field(&data, "role")?;
                if state["admin"] != id
                    || payload["target"] == id
                    || !matches!(role, "full" | "experiment" | "read" | "revoke")
                {
                    return Err("请选择其他设备及有效权限。".into());
                }
                if payload["accessRevision"] != data["accessRevision"].as_str().unwrap_or("") {
                    return Err("协作权限已变化，请刷新。".into());
                }
                payload["role"] = json!(role);
                payload["label"] = json!(data["label"].as_str().unwrap_or("").trim())
            }
            "revise" => {
                if version != head as u64 || head == 0 || files.len() != 1 {
                    return Err("只能修改当前版本。".into());
                }
                let (path, encoded) = files.iter().next().unwrap();
                let docs = self.rpc(h, server, workspace, p, "explore_documents", &scope)?;
                if docs["revision"] != *rev || !docs["documents"][path].is_string() {
                    return Err("文档已变化，请刷新。".into());
                }
                if docs["documents"][path] == decode(encoded)? {
                    return Err("请检查文档内容是否有变化。".into());
                }
            }
            "publish" | "baseline" => {
                if action == "publish" {
                    for name in payload["basis"].as_array().ok_or("无效的演进依据。")? {
                        let experiment = name.as_str().ok_or("无效的演进依据。")?;
                        if !state["experiments"]
                            .as_array()
                            .is_some_and(|v| v.contains(name))
                            || state["leaves"][experiment]["included"] != true
                            || state["conclusions"][experiment]
                                .as_str()
                                .is_none_or(|t| t.trim().is_empty())
                        {
                            return Err("演进依据需为当前主线中已有结论的有效实验。".into());
                        }
                    }
                }
                let required: &[&str] = if action == "baseline" {
                    &["baseline.md"]
                } else if head == 0 {
                    &["mainline.md"]
                } else {
                    &["mainline.md", "baseline.md", "evolution.md"]
                };
                for name in required {
                    decode(&payload["files"][*name])?;
                }
            }
            _ => (),
        }
        let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 24]>());
        let confirm = format!("{action}-{version}");
        self.tickets.insert(
            token.clone(),
            Ticket {
                issued: Instant::now(),
                scope,
                profile: p.clone(),
                confirm: confirm.clone(),
                payload,
            },
        );
        Ok(result(json!({"ticket":token,"confirm":confirm})))
    }
}
