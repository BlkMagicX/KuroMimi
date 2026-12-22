// SSH client for Linux workspaces. A read-only channel is reused
// only while the selected host, workspace, config and remote program agree.
use crate::{host::*, ssh::Session};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

pub(crate) fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}

pub use crate::wire::wire;
pub fn device(key: &Path) -> Result<String> {
    let public = key.with_extension("pub");
    if key.is_symlink() || public.is_symlink() || key.try_exists()? != public.try_exists()? {
        return Err("请检查本机设备身份。".into());
    }
    if !key.is_file() {
        return Ok(String::new());
    }
    Ok(fs::read_to_string(public)?
        .split_whitespace()
        .take(2)
        .collect::<Vec<_>>()
        .join(" "))
}
fn proof(h: &Host, workspace: &str, op: &str, a: &Value) -> Result<Value> {
    let key = h.root.join("private/publication");
    let id = device(&key)?;
    let mut proof = json!({"device":id});
    if id.is_empty()
        || matches!(op, "list_experiments" | "workspace_status" | "panel_start")
            && a["overview"] != true
    {
        return Ok(proof);
    }
    proof["workspace"] = json!(workspace);
    proof["expires"] = json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() + 90);
    let mut payload = proof.clone();
    payload["action"] = json!(op);
    payload["arguments"] = a.clone();
    proof["signature"] = json!(sign(&key, &payload, "kuromimi-workspace")?);
    Ok(proof)
}
pub fn sign(key: &Path, payload: &Value, namespace: &str) -> Result<String> {
    let mut cmd = Command::new("ssh-keygen")
        .args(["-Y", "sign", "-f"])
        .arg(key)
        .args(["-n", namespace])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let sent = cmd
        .stdin
        .take()
        .unwrap()
        .write_all(wire(payload).as_bytes());
    let signed = cmd.wait_with_output()?;
    sent?;
    if !signed.status.success() {
        return Err("设备签名失败。".into());
    }
    Ok(String::from_utf8(signed.stdout)?)
}
#[derive(Default)]
pub struct Connection {
    pub updates: crate::updates::Updates,
    pub plans: std::collections::HashMap<String, crate::layout::Plan>,
    pub chat_tickets: std::collections::HashMap<String, (std::time::Instant, Value)>,
    session: Session,
    selection: Value,
    pub operations: std::collections::HashMap<String, crate::lifecycle::Operation>,
    pub uploads: std::collections::HashMap<String, crate::publication::Upload>,
    pub tickets: std::collections::HashMap<String, crate::publication::Ticket>,
}
impl Connection {
    pub fn rpc(
        &mut self,
        h: &Host,
        server: &str,
        workspace: &str,
        profile: &Value,
        op: &str,
        a: &Value,
    ) -> Result<Value> {
        self.rpc_stream(h, server, workspace, profile, op, a, vec![])
    }
    pub(crate) fn rpc_stream(
        &mut self,
        h: &Host,
        server: &str,
        workspace: &str,
        profile: &Value,
        op: &str,
        a: &Value,
        sources: Vec<fs::File>,
    ) -> Result<Value> {
        let config = h.root.join("private/ssh_config");
        let wsl = profile["transport"] != "linux";
        let alias = if wsl {
            format!("kuromimi-wsl.{server}")
        } else {
            format!("kuromimi-{server}")
        };
        let stamp = |p: &Path| -> Result<u128> {
            Ok(p.metadata()?
                .modified()?
                .duration_since(UNIX_EPOCH)?
                .as_nanos())
        };
        let mut selection = json!([alias, workspace, config, stamp(&config)?, profile]);
        if wsl {
            selection.as_array_mut().unwrap().push(json!(stamp(
                &h.root.join(format!("private/vscode/{server}.conf"))
            )?))
        }
        let single = matches!(
            op,
            "plot_figure"
                | "validate_figure"
                | "create_experiment"
                | "extend_layout"
                | "ensure_layout"
                | "write_file"
                | "start_experiment"
                | "stop_experiment"
                | "resume_experiment"
                | "run_command"
                | "register_workspace"
                | "unregister_workspace"
                | "experiment_prepare"
                | "occam_apply"
                | "experiment_confirm"
                | "explore_apply"
                | "explore_leaf_save"
                | "explore_goal_save"
                | "explore_conclusion_save"
        );
        let auth = if op == "explore_apply" {
            json!({})
        } else {
            proof(h, workspace, op, a)?
        };
        let request = json!([op, a, auth]);
        let mut frame = json!({"sshRead":request});
        if single || selection != self.selection {
            let command = ssh_command(workspace, single);
            let spec = json!({"host":alias,"command":command,"config":config});
            if single {
                let data = Session::once(&spec, &request, sources)
                    .map_err(|_| "未收到服务器确认，请先刷新核对，未自动重试。")?;
                if let Some(error) = data["error"].as_str() {
                    return Err(error.to_string().into());
                }
                return Ok(data);
            }
            frame["scope"] = spec;
            self.selection = selection;
        }
        let data = self.session.read(&frame);
        if let Some(error) = data["error"].as_str() {
            return Err(error.to_string().into());
        }
        Ok(data)
    }
    pub fn read(&mut self, h: &Host, op: &str, a: &Value) -> Result<Option<Value>> {
        let server = field(a, "server")?;
        let workspace = field(a, "workspace")?;
        if !workspace.starts_with('/') {
            return Err("请选择绝对工作区路径。".into());
        }
        let profiles = read(&h.root.join("config/servers.json"))?;
        let p = &profiles[server];
        if !p.is_object() {
            return Err("请重新选择服务器。".into());
        }
        crate::settings::bridge(h, server, p)?;
        if matches!(
            op,
            "explore_prepare"
                | "explore_confirm"
                | "explore_draft"
                | "explore_discard"
                | "mainline_propose"
        ) {
            return self.publication(h, op, a, p).map(Some);
        }
        if matches!(
            op,
            "experiment_prepare" | "experiment_confirm" | "delete_subexperiment"
        ) {
            return self.lifecycle(h, op, a, p).map(Some);
        }
        let action = if matches!(op, "conclusion_read" | "conclusion_save") {
            if op == "conclusion_read" {
                "explore_conclusion_read"
            } else {
                "explore_conclusion_save"
            }
        } else if op == "mainline_read" {
            "explore_documents"
        } else {
            op
        };
        let mut args = match op {
            "workspace_status" => json!({}),
            "plot_figure" | "validate_figure" | "run_command" | "start_experiment"
            | "resume_experiment" => {
                let mut args = a.clone();
                if !args["environment"].is_string() {
                    let prefs = optional(&h.root.join("config/environments.json"))?;
                    args["environment"] = json!(prefs[format!("{server}:{workspace}")]
                        .as_str()
                        .unwrap_or("system"));
                }
                args
            }
            "panel_start" if a["overview"] == true => json!({"overview":true}),
            "panel_start" => json!({}),
            _ => a.clone(),
        };
        let monitor = matches!(
            op,
            "monitor_frame" | "gpu_status" | "dashboard" | "list_sessions" | "terminal_output"
        );
        let _exclusive = if matches!(op, "monitor_frame" | "panel_start") {
            let kind = if op == "panel_start" {
                "panel_start"
            } else if a["component"] == "gpu" {
                "gpu"
            } else {
                "terminal"
            };
            let lock = crate::sync::lock(
                &h.root
                    .join(format!("cache/active-{}-{kind}.lock", h.client)),
            )?;
            match lock.try_lock() {
                Ok(()) => Some(lock),
                Err(fs::TryLockError::WouldBlock) => {
                    let mut msg = fail("已有相同操作正在进行。");
                    msg["structuredContent"] = json!({"busy":true});
                    return Ok(Some(msg));
                }
                Err(e) => return Err(e.into()),
            }
        } else {
            None
        };
        if monitor {
            args.as_object_mut().unwrap().retain(|k, _| {
                matches!(
                    k.as_str(),
                    "session" | "experiment" | "component" | "pane" | "planningEdition"
                ) || k == "id" && a.get("planningEdition").is_some()
            })
        }
        let include_chats = matches!(op, "panel_start" | "list_experiments");
        let mut data = std::thread::scope(|threads| -> Result<Value> {
            let chats = include_chats.then(|| threads.spawn(|| h.chat_list(a)));
            let mut data = self.rpc(h, server, workspace, p, action, &args)?;
            if let Some(chats) = chats {
                let mut local = chats.join().map_err(|_| "无法核对对话。")??;
                if let Some(canonical) = data["workspace"].as_str().filter(|w| *w != workspace) {
                    local = h.chat_list(&json!({"server":server,"workspace":canonical}))?
                }
                data["chats"] = local["structuredContent"]["chats"].clone();
                data["pins"] = local["structuredContent"]["pins"].clone();
            }
            Ok(data)
        })?;
        if op == "explore_state" {
            return Ok(Some(result(h.edition(
                a,
                p,
                data,
                a["action"] == "overview",
            )?)));
        }
        if matches!(op, "workspace_status" | "panel_start") {
            let canonical = field(&data, "workspace")?.to_owned();
            let id = data["id"].as_str().unwrap_or("").to_owned();
            let desc = data
                .as_object_mut()
                .ok_or("Invalid status")?
                .remove("syncService")
                .unwrap_or_default();
            if desc.is_object() && !id.is_empty() {
                h.enroll(server, &canonical, &id, &desc)?;
            }
            if !id.is_empty() {
                data["sync"] = crate::reader::Local::load_id(h, server, &id, workspace)?.status();
            } else {
                data["sync"] = json!({"enabled":crate::reader::enabled(h,server,workspace),"windows":cfg!(windows),"supported":cfg!(any(windows,target_os="macos",target_os="linux")),"excluded":[]})
            }
            let env = optional(&h.root.join("config/environments.json"))?;
            data["environment"] = json!(env[format!("{server}:{canonical}")]
                .as_str()
                .unwrap_or("system"));
            if p["distribution"].as_str().is_some_and(|s| !s.is_empty()) {
                data["system"] = p["distribution"].clone()
            }
            if data["overview"].is_object() {
                let area = json!({"server":server,"workspace":canonical,"id":id});
                let mut info = data["overview"].take();
                info["running"] = data["running"].clone();
                data["overview"] = h.edition(&area, p, info, true)?;
            }
            if op == "panel_start" {
                return Ok(Some(result(data)));
            }
        }

        Ok(Some(
            if op.starts_with("explore_")
                || matches!(
                    op,
                    "monitor_frame" | "archive_list" | "conclusion_read" | "conclusion_save"
                )
            {
                result(data)
            } else {
                text_result(data)
            },
        ))
    }
}

pub static HELPER: &[u8] = include_bytes!(env!("KM_HELPER"));
fn ssh_command(workspace: &str, once: bool) -> String {
    // The bootstrap runs outside the project and transfers the binary on cache misses only.
    format!(
        r#"set -eu
cd -- {workspace}
umask 077
dir="$HOME/.cache/kuromimi"
mkdir -p "$dir"
file="$dir/agent-{tag}"
if [ ! -x "$file" ]; then
    tmp=$(mktemp "$dir/.agent-XXXXXXXX")
    trap 'rm -f "$tmp"' EXIT
    echo install
    head -c {size} > "$tmp"
    test "$(wc -c < "$tmp")" -eq {size}
    chmod 700 "$tmp"
    mv -f "$tmp" "$file"
fi
echo ready
exec "$file" {mode}"#,
        workspace = quote(workspace),
        tag = env!("KM_HELPER_TAG"),
        size = HELPER.len(),
        mode = if once { "--once" } else { "--read" }
    )
}
