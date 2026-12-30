// Both hosts reach this check after resolving the native chat ID. Never take a
// caller-supplied display name, "role" or selected panel node as authority.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

pub(super) fn experiment_request(a: &Value, bound: &str) -> Result<Value> {
    let op = field(a, "operation")?;
    if !matches!(
        op,
        "list"
            | "create_child"
            | "create_chat"
            | "progress_experiment"
            | "purpose"
            | "conclusion"
            | "summary"
            | "evidence"
            | "suggest_verdict"
            | "request_history"
            | "read_history"
            | "suggest_continuation"
            | "propose_edit"
    ) {
        return Err("此操作需要主线对话或用户在面板确认。".into());
    }
    if a.get("experiment").is_some_and(|v| v != bound) {
        return Err("只能规划当前对话绑定的实验。".into());
    }
    let mut scoped = a.clone();
    scoped["experiment"] = json!(bound);
    Ok(scoped)
}

pub(super) fn queue(store: &rusqlite::Connection, owner: &str, proposal: &Value) -> Result<Value> {
    let ticket = format!("{:032x}", rand::random::<u128>());
    store.execute(
        "INSERT INTO plans(ticket,owner,payload) VALUES(?,?,?)",
        params![ticket, owner, proposal.to_string()],
    )?;
    Ok(text_result(
        json!({"ticket":ticket,"status":"pending_user_review"}),
    ))
}

pub(super) fn attachment(plan: &Value, k: u64, encode: bool) -> Result<Value> {
    let path = field(plan, "path")?;
    let change = field(plan, "change")?;
    let mut files = json!({});
    if matches!(change, "add" | "replace") {
        files[path] = if encode {
            json!(STANDARD.encode(field(plan, "content")?))
        } else {
            json!(true)
        };
    }
    Ok(
        json!({"action":"attachments","version":k,"revision":plan["revision"],"change":change,
        "source":if change=="add"{""}else{path},"target":plan["target"].as_str().unwrap_or(""),"files":files}),
    )
}

impl Connection {
    pub(super) fn suggest_from_history(
        &mut self,
        h: &Host,
        scope: &Value,
        a: &Value,
        k: u64,
    ) -> Result<Value> {
        let state = self.fetch_plan(h, "explore_state", scope)?;
        let versions = state["versions"].as_array().ok_or("缺少主线版本。")?;
        let name = field(a, "experiment")?;
        let target = text(a, "target", 255)?;
        if !matches!(state["role"].as_str(), Some("full" | "experiment"))
            || k == 0
            || k >= versions.len() as u64
            || !contains(&versions[k as usize - 1]["experiments"], name)
            || contains(&versions[k as usize - 1]["archived"], name)
            || target.contains(['/', '\\'])
        {
            return Err("仅可从绑定的历史版本提出该版未归档实验的延续建议。".into());
        }
        // Do not disclose the head, target availability or other edition data
        // to the historical conversation. Only the current panel sees the plan.
        let proposal = json!({"operation":"suggest_continuation","edition":k,"destinationEdition":versions.len(),
            "experiment":name,"target":target,"reason":text(a,"reason",8000)?,"revision":state["revision"]});
        queue(&db(h)?, field(a, "owner")?, &proposal)
    }
    pub(super) fn review_attachment(
        &mut self,
        h: &Host,
        scope: &Value,
        plan: &Value,
        k: u64,
        apply: bool,
    ) -> Result<Value> {
        let server = field(scope, "server")?;
        let workspace = field(scope, "workspace")?;
        let profiles = read(&h.root.join("config/servers.json"))?;
        let mut query = scope.clone();
        query["review"] = attachment(plan, k, false)?;
        let check = self.rpc(
            h,
            server,
            workspace,
            &profiles[server],
            "explore_documents",
            &query,
        )?;
        if check["revision"] != plan["revision"] || !check["guard"].is_object() {
            return Err("请刷新后重新核对附件。".into());
        }
        if !apply {
            return Ok(check["guard"].clone());
        }
        if plan["guard"] != check["guard"] {
            return Err("原附件已变化，请重新提案。".into());
        }
        let mut request = scope.clone();
        request["action"] = json!("attachments");
        let mut content = attachment(plan, k, true)?;
        content["reviewGuard"] = plan["guard"].clone();
        request["content"] = json!(content.to_string());
        let receipt = self.fetch_plan(h, "explore_prepare", &request)?;
        let mut confirm = scope.clone();
        confirm["ticket"] = receipt["ticket"].clone();
        confirm["confirm"] = receipt["confirm"].clone();
        self.fetch_plan(h, "explore_confirm", &confirm)
    }
}
