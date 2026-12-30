use crate::{
    host::*,
    remote::{device, sign, wire, Connection},
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use rusqlite::params;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use std::{
    fs::File,
    io::{Read, Seek, Write},
};

pub(crate) const DOCUMENT_BYTES: usize = 128 << 20;
const ATTACHMENT_BYTES: u64 = 4 << 30;
const CHUNK: usize = 768 << 10;

pub struct Upload {
    touched: Instant,
    scope: Value,
    profile: Value,
    size: u64,
    bytes: u64,
    hash: Sha256,
    file: File,
}

impl Upload {
    fn append(&mut self, offset: u64, data: &str) -> Result<()> {
        if offset != self.bytes || data.is_empty() || data.len() > CHUNK * 4 / 3 {
            return Err("上传位置或分块大小不正确。".into());
        }
        let bytes = STANDARD.decode(data)?;
        if offset + bytes.len() as u64 > self.size {
            return Err("文件长度不匹配。".into());
        }
        self.file.write_all(&bytes)?;
        self.hash.update(&bytes);
        self.bytes += bytes.len() as u64;
        self.touched = Instant::now();
        Ok(())
    }
}

pub struct Ticket {
    // This identifier stays on the desktop. It is never part of the signed remote plan.
    pending_chat: Option<String>,
    sources: Vec<File>,
    issued: Instant,
    scope: Value,
    profile: Value,
    confirm: String,
    payload: Value,
}
pub(crate) fn draft_prefix(scope: &Value, p: &Value) -> String {
    let mut key = wire(&json!([
        scope["server"],
        scope["workspace"],
        scope["id"],
        p["host"]
    ]));
    key.pop();
    key.push_str(", ");
    key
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
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if tx.query_row(
        "SELECT pk FROM pragma_table_info('drafts') WHERE name='scope'",
        [],
        |r| r.get::<_, i64>(0),
    )? == 1
    {
        tx.execute_batch(
            "ALTER TABLE drafts RENAME TO drafts_v1;
        CREATE TABLE drafts(scope TEXT,ticket TEXT PRIMARY KEY,path TEXT,content TEXT,created REAL);
        INSERT INTO drafts SELECT * FROM drafts_v1; DROP TABLE drafts_v1;
        CREATE INDEX drafts_scope ON drafts(scope,created);",
        )?;
    }
    if let Some(ticket) = discard {
        tx.execute(
            "DELETE FROM drafts WHERE substr(scope,1,length(?1))=?1 AND ticket=?2",
            params![draft_prefix(scope, p), ticket],
        )?;
    }
    if let Some((name, content)) = save {
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs_f64();
        let ticket = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 18]>());
        if tx.execute(
            "INSERT OR IGNORE INTO drafts VALUES(?,?,?,?,?)",
            params![key, ticket, name, content, now],
        )? == 0
        {
            return Err("已有待确认的草稿，请先在探索页处理。".into());
        }
    }
    let mut items = vec![];
    if save.is_none() && discard.is_none() {
        let mut stmt=tx.prepare("SELECT ticket,path,content,created,scope=?2 FROM drafts WHERE substr(scope,1,length(?1))=?1 ORDER BY scope=?2 DESC,created,rowid")?;
        for row in stmt.query_map(params![draft_prefix(scope, p), key], |r| {
            Ok(json!({
                "ticket":r.get::<_,String>(0)?,"path":r.get::<_,String>(1)?,
                "content":r.get::<_,String>(2)?,"created":r.get::<_,f64>(3)?,
                "stale":!r.get::<_,bool>(4)?
            }))
        })? {
            items.push(row?);
        }
    }
    tx.commit()?;
    Ok(Value::Array(items))
}
fn decode(v: &Value, streams: &[File]) -> Result<String> {
    let body = if let Some(index) = v["stream"].as_u64() {
        let mut file = streams.get(index as usize).ok_or("缺少上传文件。")?;
        if file.metadata()?.len() > DOCUMENT_BYTES as u64 {
            return Err("主线正文超过 128 MiB。".into());
        }
        let mut body = String::new();
        file.rewind()?;
        file.read_to_string(&mut body)?;
        file.rewind()?;
        body
    } else {
        let value = v.as_str().ok_or("缺少主线文档。")?;
        if value.len() > DOCUMENT_BYTES * 4 / 3 + 4 {
            return Err("主线正文超过 128 MiB。".into());
        }
        String::from_utf8(STANDARD.decode(value)?)?
    };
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
        // Confirmation is single use. The signed command is always issued at
        // confirmation time and revalidated by the agent under its write lock.
        if op == "explore_prepare" && a["action"] == "stage" {
            let draft: Value = serde_json::from_str(field(a, "content")?)?;
            let mut request = scope.clone();
            for key in ["revision", "path", "content"] {
                request[key] = draft[key].clone();
            }
            return self.publication(h, "mainline_propose", &request, p);
        }
        if op == "explore_prepare" && a["action"] == "cancel" {
            let token = field(a, "content")?;
            if self
                .tickets
                .get(token)
                .is_some_and(|t| t.scope == scope && t.profile == *p)
            {
                self.tickets.remove(token);
            }
            return Ok(result(json!({"discarded":true})));
        }
        self.uploads
            .retain(|_, u| u.touched.elapsed().as_secs() < 1800);
        if op == "explore_prepare" && a["action"] == "upload" {
            let part: Value = serde_json::from_str(field(a, "content")?)?;
            let size = part["size"].as_u64().ok_or("缺少文件长度。")?;
            let offset = part["offset"].as_u64().ok_or("缺少上传位置。")?;
            let token = if offset == 0 {
                let files = self.tickets.values().flat_map(|t| t.sources.iter());
                let reserved = files
                    .clone()
                    .map(|file| file.metadata().map_or(ATTACHMENT_BYTES, |m| m.len()))
                    .sum::<u64>();
                if !(1..=ATTACHMENT_BYTES).contains(&size)
                    || self.uploads.len() + files.count() >= 128
                    || self.uploads.values().map(|v| v.size).sum::<u64>() + reserved + size
                        > 8u64 << 30
                {
                    return Err("上传暂存空间不足，请减少本批文件。".into());
                }
                let state = self.rpc(h, server, workspace, p, "workspace_status", &scope)?;
                if state["role"] != "full" || state["id"] != scope["id"] || id.is_empty() {
                    return Err("没有主线上传权限。".into());
                }
                let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 24]>());
                self.uploads.insert(
                    token.clone(),
                    Upload {
                        scope: scope.clone(),
                        profile: p.clone(),
                        size,
                        bytes: 0,
                        touched: Instant::now(),
                        file: tempfile::tempfile()?,
                        hash: Sha256::new(),
                    },
                );
                token
            } else {
                field(&part, "upload")?.to_owned()
            };
            let upload = self
                .uploads
                .get_mut(&token)
                .filter(|u| u.scope == scope && u.profile == *p && u.size == size)
                .ok_or("上传已过期或工作区已切换。")?;
            if let Err(e) = upload.append(offset, field(&part, "data")?) {
                self.uploads.remove(&token);
                return Err(e);
            }
            return Ok(result(json!({"upload":token,"offset":upload.bytes})));
        }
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
            let mut payload = ticket.payload;
            // The agent rechecks the signed registration, role, scope, ACL
            // and revision under its write lock. Refresh only the expiry.
            payload["expires"] =
                json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() + REQUEST_LIFETIME);
            if payload["device"] != id {
                return Err("本机设备已变化。".into());
            }
            let mut request = scope.clone();
            request["signature"] = json!(sign(&key, &payload, "kuromimi-explore")?);
            request["payload"] = payload;
            // Only a pending plan with no native thread or history can move.
            // Hold the conditional update until the server commits the experiment.
            let mut store = ticket
                .pending_chat
                .as_ref()
                .map(|_| crate::memory::open(&h.root))
                .transpose()?;
            let transfer = if let (Some(store), Some(binding)) = (&mut store, &ticket.pending_chat) {
                let tx = store.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let p = &request["payload"];
                let moved = tx.execute(
                    "UPDATE conversation SET experiment=?1
                            WHERE id=?2 AND server=?3 AND workspace=?4 AND registration=?5 AND edition=?6
                            AND experiment=?7 AND state='ready'
                            AND NOT EXISTS(SELECT 1 FROM binding WHERE id=?2)
                            AND NOT EXISTS(SELECT 1 FROM message WHERE id=?2 AND role!='plan')
                            AND NOT EXISTS(SELECT 1 FROM conversation WHERE server=?3 AND workspace=?4
                                AND registration=?5 AND edition=?6 AND experiment=?1 AND state!='deleted')",
                    params![
                        field(p, "target")?,
                        binding,
                        server,
                        workspace,
                        field(a, "id")?,
                        p["version"].as_u64(),
                        field(p, "experiment")?
                    ],
                )?;
                if moved != 1 {
                    return Err("仅可转移该上游实验中未打开的计划对话，请刷新后核对。".into());
                }
                Some(tx)
            } else {
                None
            };
            let mut data = self.rpc_stream(
                h,
                server,
                workspace,
                p,
                "explore_apply",
                &request,
                ticket.sources,
            )?;
            if let Some(tx) = transfer {
                tx.commit()
                    .map_err(|_| "实验已创建，但本机对话转移未完成，请核对原对话。")?;
            }
            let payload = &request["payload"];
            if payload["action"] == "attachments"
                && crate::memory::notify_attachments(&h.root, payload).is_err()
            {
                data["contextWarning"] =
                    json!("附件已保存，本机对话未能自动刷新，请从探索页重新打开主线对话。");
            }
            if payload["action"] == "revise" {
                for ticket in payload["draftTickets"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    let _ = draft(h, &scope, p, &payload["revision"], None, Some(ticket));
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
                let drafts = draft(h, &scope, p, rev, None, None)?;
                return Ok(result(json!({"draft":drafts[0],"drafts":drafts})));
            }
            if head == 0 {
                return Err("请先建立主线并授权本机。".into());
            }
            let path = field(a, "path")?;
            let mut query = scope.clone();
            query["review"] = json!({"action":"revise","files":{(path):true}});
            let docs = self.rpc(h, server, workspace, p, "explore_documents", &query)?;
            let content = field(a, "content")?;
            if docs["revision"] != *rev || !docs["guard"]["documents"][path].is_string() {
                return Err("请选择当前主线的现有文档。".into());
            }
            if content.trim().is_empty()
                || content.contains('\0')
                || content.len() > DOCUMENT_BYTES
                || docs["guard"]["documents"][path] == format!("{:x}", Sha256::digest(content))
            {
                return Err("请提供有效且有变化的 Markdown 正文。".into());
            }
            draft(h, &scope, p, rev, Some((path, content)), None)?;
            return Ok(text_result(
                json!({"version":head,"path":path,"status":"pending_user_review","message":"草稿已保存在本机，请在探索页核对并确认。服务器尚未修改。"}),
            ));
        }
        let action = field(a, "action")?;
        let data: Value = serde_json::from_str(field(a, "content")?)?;
        if !data.is_object()
            || !matches!(
                action,
                "publish" | "baseline" | "approve" | "inherit" | "revise" | "attachments"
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
        payload["expires"] = json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() + REQUEST_LIFETIME);
        for k in ["target", "experiment"] {
            payload[k] = json!(data[k].as_str().unwrap_or(""))
        }
        for k in ["summary", "goal"] {
            if let Some(v) = data.get(k) {
                payload[k] = v.clone()
            }
        }
        if matches!(action, "publish" | "inherit") {
            if let Some(plans) = data.get("continuations") {
                if !plans.is_array() || plans.as_array().unwrap().is_empty() {
                    return Err("请选择要延续的实验。".into());
                }
                payload["continuations"] = plans.clone();
            }
        }
        if action == "inherit" {
            if let Some(paths) = data.get("sources") {
                if !paths.is_array() {
                    return Err("请核对继承文件。".into());
                }
                payload["sources"] = paths.clone();
            }
        }
        payload["files"] = data.get("files").cloned().unwrap_or(json!({}));
        payload["scope"] = data["scope"].clone();
        payload["basis"] = data.get("basis").cloned().unwrap_or(json!([]));
        // Streams are sent in the same sorted map order used by the signed request.
        let mut sources = vec![];
        for (name, data) in payload["files"].as_object_mut().ok_or("无效的文件列表。")? {
            if data.is_string() {
                continue;
            }
            let token = field(data, "upload")?;
            let mut upload = self
                .uploads
                .remove(token)
                .filter(|u| u.scope == scope && u.profile == *p && u.size == u.bytes)
                .ok_or("上传未完成或已过期。")?;
            if matches!(
                name.as_str(),
                "mainline.md" | "baseline.md" | "evolution.md"
            ) && upload.size > DOCUMENT_BYTES as u64
            {
                return Err("主线正文超过 128 MiB。".into());
            }
            upload.file.rewind()?;
            *data = json!({"stream":sources.len(),"size":upload.size,"sha256":format!("{:x}",upload.hash.finalize())});
            sources.push(upload.file);
        }
        if action == "attachments" {
            if head == 0 || version != head as u64 {
                return Err("只能管理当前主线的附件。".into());
            }
            payload["change"] = data["change"].clone();
            payload["source"] = json!(data["source"].as_str().unwrap_or(""));
        }
        if action == "publish" {
            payload["inheritAttachments"] = data
                .get("inheritAttachments")
                .cloned()
                .or_else(|| {
                    state["versions"]
                        .as_array()?
                        .last()?
                        .get("attachments")
                        .cloned()
                })
                .unwrap_or(json!([]));
        }
        if action == "publish" && head > 0 {
            let previous = &state["versions"][head - 1];
            for name in ["mainline.md", "baseline.md", "evolution.md"] {
                let exists = name == "mainline.md"
                    || name == "baseline.md" && previous["baseline"] == true
                    || name == "evolution.md" && (head > 1 || previous["evolution"] == true);
                if exists && payload["files"].get(name).is_none() {
                    payload["files"][name] = json!({"inherit":true});
                }
            }
        }
        if matches!(action, "publish" | "baseline" | "revise" | "attachments")
            || payload.get("continuations").is_some()
        {
            let mut query = scope.clone();
            let mut review = json!({"action":action,"basis":payload["basis"],"files":{}});
            for name in payload["files"].as_object().unwrap().keys() {
                review["files"][name] = json!(true);
            }
            for key in [
                "version",
                "change",
                "source",
                "target",
                "inheritAttachments",
                "continuations",
                "experiment",
            ] {
                if let Some(value) = payload.get(key) {
                    review[key] = value.clone();
                }
            }
            if payload.get("summary").is_some() {
                review["summary"] = json!(true);
            }
            query["review"] = review;
            let checked = self.rpc(h, server, workspace, p, "explore_documents", &query)?;
            if checked["revision"] != *rev || !checked["guard"].is_object() {
                return Err("主线已变化，请刷新。".into());
            }
            if data.get("reviewGuard").is_some_and(|guard| *guard!=checked["guard"]) {
                return Err("附件已变化，请重新提案。".into())
            }
            payload["publicationScope"] = checked["guard"].clone();
        }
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
                if version != head as u64 || head == 0 || files.is_empty() {
                    return Err("只能修改当前版本。".into());
                }

                let expected = &payload["publicationScope"]["documents"];
                let mut tickets = vec![];
                if let Some(selected) = data["draftTickets"].as_array() {
                    let drafts = draft(h, &scope, p, rev, None, None)?;
                    for ticket in selected {
                        let row = drafts
                            .as_array()
                            .and_then(|rows| rows.iter().find(|r| r["ticket"] == *ticket))
                            .ok_or("草稿已变化。")?;
                        let path = field(row, "path")?;
                        if files.get(path).is_some_and(|v| {
                            decode(v, &sources).ok().as_deref() == row["content"].as_str()
                        }) {
                            tickets.push(ticket.clone());
                        }
                    }
                } else {
                    // A legacy client can identify an applied draft by its complete body.
                    let drafts = draft(h, &scope, p, rev, None, None)?;
                    let mut matched = drafts.as_array().into_iter().flatten().filter(|row| {
                        row["stale"] == false
                            && row["path"]
                                .as_str()
                                .and_then(|path| files.get(path))
                                .is_some_and(|v| {
                                    decode(v, &sources).ok().as_deref() == row["content"].as_str()
                                })
                    });
                    if let (Some(row), None) = (matched.next(), matched.next()) {
                        tickets.push(row["ticket"].clone());
                    }
                }
                for (path, encoded) in files {
                    if !expected[path].is_string() {
                        return Err("文档已变化，请刷新。".into());
                    }
                    if expected[path] == format!("{:x}", Sha256::digest(decode(encoded, &sources)?))
                    {
                        return Err("请检查文档内容是否有变化。".into());
                    }
                }
                payload["draftTickets"] = json!(tickets);
            }
            "publish" | "baseline" => {
                if action == "publish" {
                    for name in payload["basis"].as_array().ok_or("无效的演进依据。")? {
                        let experiment = name.as_str().ok_or("无效的演进依据。")?;
                        let current = state["experiments"]
                            .as_array()
                            .is_some_and(|v| v.contains(name));
                        let historical =
                            state["versions"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .any(|row| {
                                    row["version"]
                                        .as_u64()
                                        .is_some_and(|k| k > 0 && k + 1 < version)
                                        && row["experiments"]
                                            .as_array()
                                            .is_some_and(|v| v.contains(name))
                                        && !row["archived"]
                                            .as_array()
                                            .is_some_and(|v| v.contains(name))
                                });
                        if !(current || historical)
                            || state["leaves"][experiment]["included"] != true
                            || state["conclusions"][experiment]
                                .as_str()
                                .is_none_or(|t| t.trim().is_empty())
                        {
                            return Err(
                                "演进依据需为当前或历史主线中已纳入、未归档且有结论的实验。".into(),
                            );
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
                    if payload["files"][*name]["inherit"] != true {
                        decode(&payload["files"][*name], &sources)?;
                    }
                }
            }
            _ => (),
        }
        // Only reached internally from the verified theory_manage operation.
        // It has no document, approval, deletion or private-chat migration capability.
        let plan = &payload["continuations"][0];
        let single = action == "inherit"
            && payload["continuations"]
                .as_array()
                .is_some_and(|v| v.len() == 1)
            && plan["target"] == payload["target"]
            && plan["experiment"] == payload["experiment"]
            && plan["version"] == payload["version"];
        if op == "planned_inherit" {
            if !single
                || !payload["files"]
                    .as_object()
                    .is_some_and(|files| files.is_empty())
                || plan["history"] != false
                || plan.get("promoteEmpty").is_some()
                || data.get("movePending").is_some()
                || !matches!(plan["relation"].as_str(), Some("progress" | "continuation"))
            {
                return Err("仅可创建独立的推进或延续实验。".into());
            }
            let mut request = scope.clone();
            request["planningEdition"] = json!(head);
            request["planningRevision"] = rev.clone();
            request["signature"] = json!(sign(&key, &payload, "kuromimi-explore")?);
            request["payload"] = payload;
            return Ok(result(self.rpc(
                h,
                server,
                workspace,
                p,
                "explore_apply",
                &request,
            )?));
        }
        let pending_chat = if data.get("movePending").is_some() {
            if !single || plan["relation"] != "progress" || version != head as u64 {
                return Err("仅在当前版推进时可转移待执行对话。".into());
            }
            Some(field(&data, "movePending")?.to_owned())
        } else {
            None
        };
        let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 24]>());
        let confirm = format!("{action}-{version}");
        if self.tickets.len() >= 128 {
            if let Some(old) = self
                .tickets
                .iter()
                .min_by_key(|(_, t)| t.issued)
                .map(|(key, _)| key.clone())
            {
                self.tickets.remove(&old);
            }
        }
        self.tickets.insert(
            token.clone(),
            Ticket {
                pending_chat,
                sources,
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


// The helper rejects deadlines more than 180s ahead of its clock. Keep
// a margin for SSH hosts with slightly different clocks. This starts at
// confirmation, independently of the time spent reviewing the change.
const REQUEST_LIFETIME: u64 = 150;
