// Native host APIs only. No access to private host databases.
use crate::host::*;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};
#[derive(Debug)]
pub(crate) struct ActiveWriter;
impl std::fmt::Display for ActiveWriter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Codex 正在使用此对话，请关闭该对话后再修改。")
    }
}
impl std::error::Error for ActiveWriter {}

#[derive(Debug)]
pub enum BindingIssue {
    Missing,
    Moved,
}
impl std::fmt::Display for BindingIssue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Missing => "对话映射已失效。",
            Self::Moved => "Codex 对话工作目录已变化。",
        })
    }
}
impl std::error::Error for BindingIssue {}

pub struct Codex {
    child: Child,
    rx: mpsc::Receiver<Value>,
    number: u64,
    usage: Option<Value>,
}
impl Drop for Codex {
    fn drop(&mut self) {
        self.child.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Codex {
    pub fn start(h: &Host) -> Result<Self> {
        let saved = h.root.join("private/codex-path.txt");
        let mut cmd = Command::new(if saved.is_file() && !saved.is_symlink() {
            std::fs::read_to_string(saved)?.trim().to_owned()
        } else {
            "codex".into()
        });
        let mut child = cmd
            .args(["app-server", "--listen", "stdio://"])
            .current_dir(&h.root)
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CODEX_TURN_ID")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for row in BufReader::new(stdout)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Ok(v) = serde_json::from_str::<Value>(&row) {
                    if (v.get("id").is_some() || v["method"] == "thread/tokenUsage/updated")
                        && tx.send(v).is_err()
                    {
                        break;
                    }
                }
            }
        });
        let mut api = Self {
            child,
            rx,
            number: 0,
            usage: None,
        };
        api.call("initialize",json!({"clientInfo":{"name":"kuromimi","version":h.catalog["initialize"]["serverInfo"]["version"]},"capabilities":{"experimentalApi":true}}))?;
        writeln!(
            api.child.stdin.as_mut().unwrap(),
            "{}",
            json!({"method":"initialized","params":{}})
        )?;
        Ok(api)
    }
    pub fn capacity(&self, tid: &str) -> crate::context::capacity::Capacity {
        use crate::context::capacity::Capacity;
        self.usage
            .as_ref()
            .filter(|v| v["threadId"] == tid)
            .map(Capacity::read)
            .unwrap_or(Capacity::UNKNOWN)
    }
    pub fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.number += 1;
        writeln!(
            self.child.stdin.as_mut().unwrap(),
            "{}",
            json!({"id":self.number,"method":method,"params":params})
        )?;
        // Retry the wait, not the command. A late reply may acknowledge a committed write.
        let deadline = std::time::Instant::now() + Duration::from_secs(90);
        let msg = loop {
            let value = self
                .rx
                .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))?;
            if value["method"] == "thread/tokenUsage/updated" {
                self.usage = Some(value["params"].clone());
                continue;
            }
            break value;
        };
        if msg["id"] != self.number {
            return Err(format!("Codex 返回了不匹配的响应（{method}）。").into());
        }
        if let Some(error) = msg.get("error") {
            let text = error["message"].as_str().unwrap_or_default();
            let tid = params["threadId"].as_str().unwrap_or_default();
            if error["code"] == -32600 && !tid.is_empty() {
                if method == "thread/read" && text == format!("thread not found: {tid}") {
                    return Err(BindingIssue::Missing.into());
                }
                if text == format!("thread {tid} already has an active writer") {
                    return Err(ActiveWriter.into());
                }
                if method == "thread/unarchive"
                    && text == format!("no archived rollout found for thread id {tid}")
                {
                    // A different client may already have completed the restore.
                    return self.call("thread/read", json!({"threadId":tid,"includeTurns":false}));
                }
            }
            let code = error["code"].as_i64().unwrap_or_default();
            return Err(format!("Codex 拒绝了 {method}（错误码 {code}）。").into());
        }
        msg.get("result")
            .cloned()
            .ok_or_else(|| format!("Codex 未确认操作 {method}。").into())
    }
    // An app-server's notLoaded status is local to that process. Only an explicit
    // writer conflict on the verified ID can route an open back to the desktop.
    pub fn resume(&mut self, tid: &str, root: &Path, mut options: Value) -> Result<bool> {
        options["threadId"] = json!(tid);
        options["excludeTurns"] = json!(true);
        let restricted = options["sandbox"] == "read-only";
        let theory = options["developerInstructions"].is_string();
        let repair = options.get("cwd").is_some();
        let res = match self.call("thread/resume", options) {
            Ok(v) => v,
            Err(e) if !repair && (!restricted || theory) && e.is::<ActiveWriter>() => {
                return Ok(false)
            }
            Err(e) => return Err(e),
        };
        if res["thread"]["id"] != tid
            || Path::new(field(&res["thread"], "cwd")?).canonicalize()? != root.canonicalize()?
        {
            return Err("Codex 恢复的对话与工作区不匹配。".into());
        }
        if restricted {
            self.restrict(tid, &res, theory)?;
        }
        Ok(true)
    }
    pub fn verify(&mut self, tid: &str, root: &Path, project: &str) -> Result<Value> {
        let (thread, moved) = self.check_thread(tid, root, project)?;
        if moved {
            return Err(BindingIssue::Moved.into());
        }
        Ok(thread)
    }

    pub fn check_thread(&mut self, tid: &str, root: &Path, project: &str) -> Result<(Value, bool)> {
        let thread = self.call("thread/read", json!({"threadId":tid,"includeTurns":false}))?
            ["thread"]
            .take();
        if thread["id"] != tid {
            return Err("Codex 对话归属不匹配。".into());
        }
        let expected_cwd = root.canonicalize().map_err(|_| "绑定的工作目录不可用。")?;
        let moved = match Path::new(field(&thread, "cwd")?).canonicalize() {
            Ok(actual) => actual != expected_cwd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => true,
            Err(_) => return Err("Codex 对话工作目录不可用。".into()),
        };
        let actual = thread["projectId"].as_str().unwrap_or_default();
        if !actual.is_empty() && (moved || actual != project) {
            let mut cursor = Value::Null;
            loop {
                let page = self.call("project/list", json!({"cursor":cursor}))?;
                if let Some(hit) = page["data"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|p| p["id"] == actual)
                {
                    if hit["roots"].as_array().is_some_and(|r| r.len() == 1)
                        && Path::new(field(&hit["roots"][0], "path")?)
                            .canonicalize()
                            .ok()
                            .as_ref()
                            == Some(&expected_cwd)
                    {
                        break;
                    }
                    return Err("Codex 项目归属不匹配。".into());
                }
                cursor = page["nextCursor"].clone();
                if !cursor.is_string() {
                    return Err("请核对 Codex 项目。".into());
                }
            }
        }
        Ok((thread, moved))
    }
    pub fn restrict(&mut self, tid: &str, res: &Value, theory: bool) -> Result<()> {
        if res["thread"]["id"] != tid
            || res["sandbox"]["type"] != "readOnly"
            || res["sandbox"]["networkAccess"] == true
            || res["approvalPolicy"] != "never"
        {
            return Err("Codex 未确认只读权限。".into());
        }
        let mut disabled = res["disabledPluginIds"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        disabled.retain(|v| v != "kuromimi@kuromimi-local" && v != "kuromimi");
        if !theory {
            disabled.extend([json!("kuromimi@kuromimi-local"), json!("kuromimi")]);
        }
        self.call("thread/settings/update",json!({"threadId":tid,"environments":[],"disabledPluginIds":disabled,"approvalPolicy":"never","sandboxPolicy":{"type":"readOnly","networkAccess":false}}))?;
        Ok(())
    }
    pub fn inject(&mut self, tid: &str, parts: Vec<Value>) -> Result<()> {
        if !parts.is_empty() {
            self.call("thread/inject_items",json!({"threadId":tid,"items":[{"type":"message","role":"developer","content":parts}]}))?;
        }
        Ok(())
    }
}
pub fn agy(method: &str, body: Value) -> Result<Value> {
    let addr = std::env::var("ANTIGRAVITY_LS_ADDRESS")?;
    let host = addr
        .strip_prefix("localhost:")
        .map(|p| format!("127.0.0.1:{p}"))
        .unwrap_or(addr)
        .parse::<std::net::SocketAddr>()?;
    if !host.ip().is_loopback() {
        return Err("请选择本机 Antigravity 服务。".into());
    }
    let token = std::env::var("ANTIGRAVITY_CSRF_TOKEN")?;
    let send = |seconds| {
        ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(Duration::from_secs(seconds))
            .build()
            .post(&format!(
                "http://{host}/product.v1.ConversationService/{method}"
            ))
            .set("Connect-Protocol-Version", "1")
            .set("x-antigravity-csrf-token", &token)
            .send_json(&body)
    };
    let response = if method == "GetConversation" {
        match send(14) {
            Err(ureq::Error::Transport(_)) | Err(ureq::Error::Status(502..=504, _)) => send(46),
            first => first,
        }
    } else {
        send(60)
    }
    .map_err(|_| format!("Antigravity 未确认操作 {method}。"))?
    .into_string()?;
    let mut result: Value = if response.is_empty() {
        json!({})
    } else {
        serde_json::from_str(&response)?
    };
    Ok(result
        .get_mut("conversation")
        .map(Value::take)
        .unwrap_or(result))
}
pub fn launch(target: &str) -> Result<()> {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(not(windows))]
    let mut cmd = Command::new(if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    });
    if !cmd
        .arg(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?
        .success()
    {
        return Err("无法打开本机应用。".into());
    }
    Ok(())
}
