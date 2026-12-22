// Invited, sync-only workspaces have no SSH bridge. Never elevate a granted
// collaboration role to write access on a read-only connection.
use crate::{
    host::*,
    reader::{normal, Local},
    transport::*,
};
use serde_json::{json, Value};
use std::collections::HashSet;
impl Host {
    pub fn shared(&self, op: &str, a: &Value, overview: bool) -> Result<Option<Value>> {
        let server = field(a, "server")?;
        let profiles = optional(&self.root.join("config/servers.json"))?;
        let profile = &profiles[server];
        if profile["transport"] != "shared" {
            return Ok(None);
        }
        let id = field(profile, "id")?;
        let workspace = field(profile, "workspace")?;
        if op == "list_workspaces" {
            return Ok(Some(text_result(json!({"workspaces":{(id):workspace}}))));
        }
        if a["workspace"] != workspace || a.get("id").is_some_and(|key| key != id) {
            return Err("请重新选择已授权的工作区。".into());
        }
        let scope = Scope::load(self, a)?.ok_or("同步未配置。")?;
        if op == "list_environments" {
            return Ok(Some(text_result(json!({"system":"python3"}))));
        }
        let client = self.pool.connect(scope)?;
        if op == "conclusion_read" {
            return Ok(Some(result(conclusion(&client, a)?)));
        }
        let mut info = client.packet("summary", &[], None)?;
        let rows = info["versions"].as_array().ok_or("Invalid versions")?;
        let head = rows.len();
        let frozen: HashSet<_> = rows
            .iter()
            .take(head.saturating_sub(1))
            .flat_map(|v| {
                v["experiments"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(normal)
            })
            .collect();
        if let Some(leaves) = info["leaves"].as_object_mut() {
            for (name, leaf) in leaves {
                if !leaf.is_object() {
                    return Err("实验节点记录异常。".into());
                }
                let labelled = matches!(
                    leaf["verdict"].as_str(),
                    Some("support" | "anomaly" | "refute")
                );
                leaf["included"] = json!(
                    labelled
                        && leaf
                            .get("included")
                            .map_or_else(|| frozen.contains(&normal(name)), |flag| flag == true)
                );
            }
        }
        let extra = json!({"shared":true,"grantedRole":info["role"],"role":"read","isAdmin":false,"devices":[],"members":{},"environment":"system","environments":{"system":"python3"},"system":"KuroMimi","running":[],"mainlineVersion":head,"archived":[],"writable":false});
        info.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        if matches!(op, "workspace_status" | "panel_start") {
            let key = format!("{server}:{workspace}");
            let prefs = optional(&self.root.join("config/environments.json"))?;
            if prefs[&key].is_string() {
                info["environment"] = prefs[&key].clone()
            }
            if profile["distribution"]
                .as_str()
                .is_some_and(|d| !d.is_empty())
            {
                info["system"] = profile["distribution"].clone()
            }
            info["sync"] = Local::load(self, server, &client.scope)?.status();
        }
        if op == "explore_state" || op == "panel_start" && overview {
            let mut state = info.clone();
            let obj = state.as_object_mut().unwrap();
            obj.remove("devices");
            obj.remove("members");
            state["device"] = json!(client.scope.device);
            state["allowed"] = json!(false);
            state["draft"] = Value::Null;
            if overview {
                state["contextLimits"] = crate::context::limits(&state)?;
            }
            if op == "explore_state" {
                return Ok(Some(result(state)));
            }
            info["overview"] = state;
        }
        if matches!(op, "panel_start" | "list_experiments") {
            let local = self.chat_list(a)?;
            info["chats"] = local["structuredContent"]["chats"].clone();
            info["pins"] = local["structuredContent"]["pins"].clone();
        }
        Ok(Some(if op == "panel_start" {
            result(info)
        } else {
            text_result(info)
        }))
    }
}
fn conclusion(client: &Client, a: &Value) -> Result<Value> {
    let name = field(a, "experiment")?;
    let version = a["version"].as_str().unwrap_or("0");
    let mut params = vec![("experiment", name), ("conclusion", "1")];
    if version != "0" {
        params.push(("version", version))
    }
    let data = client.packet("index", &params, None)?;
    let text = if let Some(text) = data["text"].as_str() {
        text.to_owned()
    } else {
        let units = data["units"].as_object().ok_or("Invalid index")?;
        let mut text = String::new();
        for path in [
            format!("{name}/conclusion.md"),
            format!("{name}/report/conclusion.md"),
        ] {
            if let Some(meta) = units.values().find_map(|u| u.get(&path)) {
                let bytes = client.bytes(
                    "file",
                    &[
                        ("path", &path),
                        ("mtime", &meta[1].to_string()),
                        ("version", version),
                    ],
                    24 << 20,
                )?;
                if meta[0].as_u64() != Some(bytes.len() as u64) {
                    return Err("文件已更新，请刷新。".into());
                }
                text = String::from_utf8(bytes)?;
                break;
            }
        }
        text
    };
    if text.len() > 24 << 20 {
        return Err("实验结论超过预览上限。".into());
    }
    Ok(json!({"text":text.strip_prefix('\u{feff}').unwrap_or(&text),"revision":"readonly"}))
}
