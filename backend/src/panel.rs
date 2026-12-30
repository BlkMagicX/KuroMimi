use crate::{host::*, transport::*};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

fn database(path: &Path) -> Result<Connection> {
    if path.is_symlink() {
        return Err("Linked state database".into());
    }
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(2))?;
    Ok(db)
}
impl Host {
    fn lease(&self, op: &str, token: &str, module: &str, shared: bool) -> Result<bool> {
        if token.len() != 32
            || !token
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            || !matches!(module, "Explore" | "Monitor" | "Sync")
        {
            return Err("Invalid panel identifier".into());
        }
        let client = if shared {
            "pending-applications".to_owned()
        } else {
            format!("{}:{token}", self.client)
        };
        let mut db = database(&self.root.join("cache/panels.sqlite3"))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS panels(client TEXT PRIMARY KEY, owner TEXT, seen REAL)",
        )?;
        let tx = db.transaction_with_behavior(if op == "check" {
            TransactionBehavior::Deferred
        } else {
            TransactionBehavior::Immediate
        })?;
        let previous = tx
            .query_row(
                "SELECT owner,seen FROM panels WHERE client=?",
                [&client],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?)),
            )
            .optional()?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs_f64();
        let fresh = previous
            .as_ref()
            .is_some_and(|(_, seen)| (0.0..16.).contains(&(now - seen)));
        let mine = previous.as_ref().is_some_and(|(id, _)| id == token);
        let active = match op {
            "check" => return Ok(fresh && mine),
            "release" => {
                tx.execute(
                    "DELETE FROM panels WHERE client=? AND owner=?",
                    params![client, token],
                )?;
                false
            }
            "renew" if !mine => false,
            "claim" if shared && fresh && !mine => false,
            "claim" | "renew" | "take" => {
                if !shared && op != "renew" {
                    // Each visible window owns its lease. Only the invitation inbox is exclusive.
                    tx.execute("DELETE FROM panels WHERE seen < ?", [now - 120.])?;
                }
                tx.execute(
                    "INSERT OR REPLACE INTO panels VALUES(?,?,?)",
                    params![client, token, now],
                )?;
                true
            }
            _ => return Err("Invalid panel operation".into()),
        };
        tx.commit()?;
        Ok(active)
    }
    fn session(&self, a: &Value, module: &str) -> Result<Value> {
        let token = field(a, "panelSession")?;
        let action = field(a, "action")?;
        if action == "check" {
            return Err("Invalid panel operation".into());
        }
        let active = self.lease(action, token, module, false)?;
        let mut inbox = json!({});
        if action == "release" {
            self.lease(action, token, module, true)?;
        }
        if active {
            let path = self.root.join("private");
            let queue = path.join(if cfg!(windows) {
                format!("join-{}.url", self.client)
            } else {
                "join.url".into()
            });
            if queue.is_symlink() {
                return Err("请检查邀请目录。".into());
            }
            let mut link = if queue.is_file() && queue.metadata()?.len() <= 380 {
                fs::read_to_string(queue)?
            } else {
                String::new()
            };
            let tasks = optional(&path.join("join-pending.json"))?;
            let mut pending: Vec<_> = tasks
                .as_object()
                .ok_or("Invalid inbox")?
                .iter()
                .map(|(id, v)| json!({"id":id,"workspace":v["workspace"],"expires":v["expires"]}))
                .collect();
            if (!link.is_empty() || !pending.is_empty())
                && !self.lease("claim", token, module, true)?
            {
                link.clear();
                pending.clear()
            }
            inbox = json!({"link":link,"pending":pending});
        }
        Ok(result(
            json!({"active":active,"inbox":inbox,"activityChanged":active&&self.pool.heartbeat()}),
        ))
    }
    fn activity(&self, a: &Value) -> Result<Value> {
        let Some(s) = Scope::load(self, a)? else {
            self.pool.subscribe(None);
            return Ok(result(json!({})));
        };
        let client = self.pool.connect(s)?;
        self.pool.subscribe(Some(client.clone()));
        let s = &client.scope;
        let key = [
            json!(s.address),
            json!(s.port),
            json!(s.id),
            json!(s.workspace),
            json!(s.device),
        ]
        .map(|v| v.to_string())
        .join(", ");
        let key = format!("[{key}]");
        let db = database(&self.root.join("cache/participation.sqlite3"))?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS pending(scope TEXT, subject TEXT, PRIMARY KEY(scope,subject))")?;
        if let Some(visit) = a["visit"].as_str() {
            if visit.chars().count() > 80 {
                return Err("Invalid subject".into());
            }
            db.execute(
                "INSERT OR IGNORE INTO pending VALUES(?,?)",
                params![key, visit],
            )?;
        }
        let mut stmt = db.prepare("SELECT subject FROM pending WHERE scope=?")?;
        let pending = stmt
            .query_map([&key], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut latest = None;
        for id in pending {
            match client.packet("activity", &[], Some(&json!({"visit":id}))) {
                Ok(data) => latest = Some(data),
                Err(e) if e.to_string() == "stale subject" => (),
                Err(e) => return Err(e),
            }
            db.execute(
                "DELETE FROM pending WHERE scope=? AND subject=?",
                params![key, id],
            )?;
        }
        Ok(result(match latest {
            Some(v) => v,
            None => client.packet("activity", &[], None)?,
        }))
    }
    pub fn profiles(&self, a: &Value) -> Result<Value> {
        let config = self.root.join("config");
        let mut servers = optional(&config.join("servers.json"))?;
        for profile in servers
            .as_object_mut()
            .ok_or("Invalid profiles")?
            .values_mut()
        {
            profile
                .as_object_mut()
                .ok_or("Invalid profile")?
                .retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "host"
                            | "port"
                            | "user"
                            | "transport"
                            | "linux_user"
                            | "distribution"
                            | "workspace"
                    )
                });
        }
        let mut data = json!({"servers":servers,"saved":optional(&config.join("state.json"))?});
        if a["workspace"].is_string() && a["server"].is_string() {
            data["pinned"] = a.clone()
        } else if a["experiment"].is_string() {
            return Err("Pin the server and workspace for this experiment".into());
        }
        Ok(text_result(data))
    }
    pub fn conversations(&self) -> Result<Connection> {
        let db = crate::memory::open(&self.root)?;
        let prefs = self.root.join("config/preferences.sqlite3");
        if prefs.is_symlink() {
            return Err("Linked preferences".into());
        }
        db.execute(
            "ATTACH DATABASE ? AS shared",
            [prefs.to_str().ok_or("Invalid preferences path")?],
        )?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS panel_pins(server TEXT,workspace TEXT,kind TEXT,target TEXT,UNIQUE(server,workspace,kind,target));
            CREATE TABLE IF NOT EXISTS shared.experiment_pins(server TEXT,workspace TEXT,kind TEXT CHECK(kind='experiment'),target TEXT,UNIQUE(server,workspace,kind,target))")?;
        Ok(db)
    }
    pub(crate) fn pin(&self, a: &Value) -> Result<Value> {
        let mut db = self.conversations()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let server = field(a, "server")?;
        let workspace = field(a, "workspace")?;
        let exp = field(a, "experiment")?;
        let (kind, target, table) = if let Some(id) = a["binding"].as_str() {
            if !tx.query_row("SELECT EXISTS(SELECT 1 FROM conversation WHERE server=? AND workspace=? AND experiment=? AND id=? AND state!='deleted')",params![server,workspace,exp,id],|r|r.get::<_,bool>(0))?{return Err("对话已变化，请刷新。".into())}
            ("chat", id, "panel_pins")
        } else {
            ("experiment", exp, "shared.experiment_pins")
        };
        let sql = match field(a, "action")? {
            "pin" => format!("INSERT OR IGNORE INTO {table} VALUES(?,?,?,?)"),
            "unpin" => format!(
                "DELETE FROM {table} WHERE server=? AND workspace=? AND kind=? AND target=?"
            ),
            _ => return Err("无效的置顶操作。".into()),
        };
        tx.execute(&sql, params![server, workspace, kind, target])?;
        let pins = crate::chats::pins(&tx, server, workspace)?;
        tx.commit()?;
        Ok(result(pins))
    }
    fn transferring(&self, a: &Value) -> Result<bool> {
        if optional(&self.transfer_file(a, "json")?)?
            != json!({"server":a["server"],"workspace":a["workspace"]})
        {
            return Ok(false);
        }
        let file = crate::sync::lock(&self.transfer_file(a, "lock")?)?;
        Ok(matches!(file.try_lock(), Err(fs::TryLockError::WouldBlock)))
    }
    pub fn managed(&self, params: &Value, op: &str, a: &mut Value) -> Result<bool> {
        let (keys, var): (&[&str], _) = if self.agy {
            (
                &[
                    "conversationId",
                    "antigravity/conversationId",
                    "com.google.antigravity/conversationId",
                ],
                "ANTIGRAVITY_CONVERSATION_ID",
            )
        } else {
            (
                &[
                    "codex/threadId",
                    "openai/threadId",
                    "threadId",
                    "thread_id",
                    "codex_thread_id",
                ],
                "CODEX_THREAD_ID",
            )
        };
        let env = std::env::var(var).unwrap_or_default();
        let thread = keys
            .iter()
            .find_map(|k| params["_meta"][*k].as_str())
            .filter(|t| !t.is_empty())
            .unwrap_or(&env);
        if thread.is_empty() {
            return Ok(false);
        }
        let db = crate::memory::open(&self.root)?;
        db.execute_batch(&format!("CREATE TEMP VIEW chats AS SELECT * FROM {0}_chats; CREATE TEMP VIEW chat_context AS SELECT * FROM {0}_chat_context;",self.client))?;
        let candidate = db
            .query_row(
                "SELECT experiment,server,workspace,binding,state FROM chats WHERE thread=?",
                [thread],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                },
            )
            .optional()?;
        let theory = |name: &str| {
            name.strip_prefix("@mainline-").is_some_and(|n| {
                !n.is_empty() && !n.starts_with('0') && n.bytes().all(|b| b.is_ascii_digit())
            })
        };
        if !env.is_empty()
            && thread != env
            && db
                .query_row("SELECT experiment FROM chats WHERE thread=?", [&env], |r| {
                    r.get::<_, String>(0)
                })
                .optional()?
                .is_some_and(|exp| theory(&exp))
        {
            return Err("主线对话请用 theory_manage 规划工作或用 save_markdown 保存独立文稿，执行请前往实验对话。".into());
        }
        let Some((experiment, server, workspace, binding, state)) = candidate else {
            return Ok(false);
        };
        if theory(&experiment) && !crate::hooks::mainline_tool(op) {
            return Err("主线对话请用 theory_manage 规划工作或用 save_markdown 保存独立文稿，执行请前往实验对话。".into());
        }
        if matches!(
            op,
            "panel_only"
                | "mainline_propose"
                | "register_workspace"
                | "unregister_workspace"
                | "add_server"
                | "update_server"
                | "enable_sync"
                | "disable_sync"
                | "select_environment"
        ) {
            return Err("请从 KuroMimi 面板执行此操作。".into());
        }
        if state != "ready" {
            return Err("请先在探索页恢复对话。".into());
        }
        if state == "deleted" || matches!(op, "list_servers" | "get_palette" | "archive_list") {
            return Ok(false);
        }
        let context = db
            .query_row(
                "SELECT edition,registration FROM chat_context WHERE binding=?",
                [&binding],
                |r| Ok((r.get::<_, u64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
            .ok_or("请先从 KuroMimi 重新打开旧对话以核对版本。")?;
        if a["server"] != server
            || a["workspace"] != workspace
            || a.get("id").is_some_and(|x| *x != context.1)
        {
            return Err("对话绑定的工作区不匹配。".into());
        }
        if (theory(&experiment) || op == "theory_read")
            && (state != "ready"
                || experiment != format!("@mainline-{}", context.0)
                || context.0 == 0)
        {
            return Err("请从 KuroMimi 打开已绑定的主线对话。".into());
        }
        if op == "workspace_status" && theory(&experiment) {
            // Do not enumerate experiments from a later edition.
            a["registration"] = json!(context.1);
            a["ceiling"] = json!(context.0);
            return Ok(false);
        }
        if op == "theory_manage" {
            if context.0 == 0 || state != "ready" {
                return Err("请先核对对话所属的主线版本。".into());
            }
            a["owner"]=json!(db.query_row("SELECT c.id FROM conversation c JOIN binding b USING(id) WHERE b.agent=? AND b.local=? AND c.server=? AND c.workspace=? AND c.experiment=? AND c.edition=? AND c.registration=? AND c.state='ready'",rusqlite::params![self.client,binding,server,workspace,experiment,context.0,context.1],|r|r.get::<_,String>(0))?);
        }
        a["ceiling"] = json!(context.0);
        if op != "mainline_read" || !theory(&experiment) {
            a["registration"] = json!(context.1);
            a["boundExperiment"] = json!(experiment)
        }
        Ok(!matches!(
            op,
            "list_files" | "read_file" | "search_files" | "mainline_read" | "theory_read"
        ))
    }
    pub fn native(
        &self,
        msg: &Value,
        remote: &mut crate::remote::Connection,
    ) -> Result<Option<Value>> {
        let p = &msg["params"];
        let name = field(p, "name")?;
        let mut a = p.get("arguments").cloned().unwrap_or_else(|| json!({}));
        validate(self.schema(name)?, &a)?;
        if name == "math_check" {
            return crate::theory::math_check(self, &a).map(Some);
        }
        if name == "theory_manage" {
            self.managed(p, name, &mut a)?;
            field(&a, "owner").map_err(|_| "请从已绑定的主线或实验对话规划实验。")?;
            return remote.plan(self, &a).map(Some);
        }
        if name == "theory_read" {
            self.managed(p, name, &mut a)?;
            return crate::theory::read(self, remote, a);
        }
        let args = a.as_object_mut().ok_or("Invalid arguments")?;
        let selector = args.remove("panelModule").unwrap_or(json!("Explore"));
        let module = selector.as_str().ok_or("Invalid module")?;
        if name == "panel_session" {
            return self.session(&a, module).map(Some);
        }
        if let Some(token) = args.remove("panelSession") {
            if !self.catalog["app"]
                .as_array()
                .is_some_and(|names| names.iter().any(|n| n == name))
                || !self.lease(
                    "check",
                    token.as_str().ok_or("Invalid panel identifier")?,
                    module,
                    false,
                )?
            {
                let mut v = fail("此面板已暂停。");
                v["structuredContent"] = json!({"inactive":true});
                return Ok(Some(v));
            }
        }
        let panel_request = p["arguments"].get("panelSession").is_some();
        let app_only = self.catalog["app"]
            .as_array()
            .is_some_and(|names| names.iter().any(|n| n == name))
            && !self.catalog["cli"]
                .as_array()
                .is_some_and(|names| names.iter().any(|n| n == name));
        if !panel_request && self.managed(p, if app_only { "panel_only" } else { name }, &mut a)? {
            let live = remote
                .read(self, "workspace_status", &a)?
                .ok_or("无法读取工作区。")?;
            let data = &live["structuredContent"];
            if data["id"] != a["registration"]
                || data["mainlineVersion"] != a["ceiling"]
                || !data["experiments"]
                    .as_array()
                    .is_some_and(|v| v.contains(&a["boundExperiment"]))
            {
                return Err("实验已冻结或归属已变化，仅可读取绑定版本的资料。".into());
            }
            if !matches!(
                name,
                "run_command"
                    | "plot_figure"
                    | "validate_figure"
                    | "write_file"
                    | "start_experiment"
                    | "stop_experiment"
                    | "resume_experiment"
                    | "extend_layout"
                    | "ensure_layout"
                    | "create_experiment"
                    | "delete_subexperiment"
            ) {
                for key in ["boundExperiment", "registration", "ceiling"] {
                    a.as_object_mut().unwrap().remove(key);
                }
            }
        }
        if name == "workspace_status"
            && a.get("ceiling").is_some()
            && a.get("boundExperiment").is_none()
        {
            return Ok(Some(text_result(
                json!({"server":a["server"],"workspace":a["workspace"],"id":a["registration"],"edition":a["ceiling"],"scope":"bound_mainline"}),
            )));
        }
        if name == "register_workspace" {
            if a.get("succession").is_some() && !panel_request {
                return Err("管理员授权与接管需在面板中确认。".into());
            }
            crate::settings::identity(self)?;
        }
        match name {
            "open_manual" => {
                // Only the leased app can launch the bundled page. No user-supplied path or URL.
                let assets = self.plugin.join("assets");
                let page = assets.join("manual.html");
                if assets.is_symlink()
                    || !fs::symlink_metadata(&page).is_ok_and(|m| m.is_file() && m.len() > 0)
                {
                    return Err("操作手册缺失或不完整，请重新安装当前客户端插件。".into());
                }
                crate::desktop::launch(page.to_str().ok_or("无法识别操作手册路径。")?)
                    .map_err(|_| "请检查系统默认浏览器能否打开本地 HTML 文件。")?;
                Ok(Some(result(json!({"opened":true}))))
            }
            "context_budget" => {
                if !panel_request || module != "Explore" {
                    return Err("请从探索页查看上下文预算。".into());
                }
                let k: u64 = field(&a, "version")?.parse()?;
                let id = field(&a, "id")?;
                let focus = a["experiment"].as_str().unwrap_or("");
                let mut args = json!({"server":a["server"],"workspace":a["workspace"],
                    "id":id,"version":k,"ceiling":k,"registration":id});
                if !focus.is_empty() {
                    args["experiment"] = json!(focus);
                    args["boundExperiment"] = json!(focus);
                }
                let mut reply = remote
                    .read(self, "mainline_read", &args)?
                    .ok_or("上下文不可用。")?;
                let data = reply["structuredContent"].take();
                if data["contextSchema"] != 2
                    || data["version"] != k
                    || (!focus.is_empty()
                        && (data["experimentDetail"]["experiment"] != focus
                            || data["experimentDetail"]["version"] != k))
                {
                    return Err("请刷新后核对主线和实验归属。".into());
                }
                let (_, mut cursor) = crate::context::snapshot(data, focus)?;
                Ok(Some(result(cursor["budget"].take())))
            }
            "theory_review" if panel_request => remote.review_plan(self, &a).map(Some),
            "layout_prepare" | "layout_history" | "layout_ignore" | "layout_confirm"
            | "audit_layout" => remote.layout(self, name, &a).map(Some),
            "enable_sync" | "disable_sync" => self.schedule(&a, name == "enable_sync").map(Some),
            "plot_figure" | "validate_figure" => remote.read(self, name, &a),
            "team_panel" => self.team(&a).map(Some),
            "explore_fill" | "explore_suggest" | "explore_summarize" => {
                remote.generate(self, name, &a).map(Some)
            }
            "add_server" | "update_server" | "connect_server" | "explore_device"
            | "open_workspace" | "diagnose_server" | "select_environment" | "open_folder"
            | "open_vscode" | "monitor_sessions" => remote.settings(self, name, &a).map(Some),
            "chat_project" | "chat_prepare" | "chat_confirm" | "chat_open" | "chat_cite" => {
                remote.chat(self, name, &a).map(Some)
            }
            "remove_local_copy" | "restore_local_sync" => self.local_copy(name, &a).map(Some),
            "create_experiment"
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
            | "experiment_confirm"
            | "delete_subexperiment"
            | "explore_prepare"
            | "explore_confirm"
            | "explore_draft"
            | "explore_discard"
            | "mainline_propose"
            | "explore_leaf_save"
            | "explore_goal_save"
            | "conclusion_save"
            | "monitor_frame"
            | "gpu_status"
            | "dashboard"
            | "list_sessions"
            | "terminal_output"
            | "list_files"
            | "read_file"
            | "search_files"
            | "experiment_status"
            | "explore_files"
            | "mainline_read"
            | "archive_list" => remote.read(self, name, &a),
            "conclusion_read" => match self.shared(name, &a, false)? {
                Some(v) => Ok(Some(v)),
                None => remote.read(self, name, &a),
            },
            "get_palette" => Ok(Some(text_result(read(
                &self
                    .plugin
                    .join("skills/cube-plot-style/references/palette.json"),
            )?))),
            "sync_status" | "sync_outputs" | "preview_changes" | "review_sync" | "review_diff" => {
                self.sync(name, &a)
            }
            "list_servers" | "kuromimi" | "kuromimi_monitor" | "kuromimi_sync" => {
                self.profiles(&a).map(Some)
            }
            "panel_transfer" => Ok(Some(result(
                json!({"active":self.transferring(&a).unwrap_or(false)}),
            ))),
            "native_preview"
                if a.get("listing").is_none()
                    && a.get("content").is_none()
                    && a.get("action").is_none()
                    && field(&a, "path")?.starts_with("attachments/") =>
            {
                // Use the same edition and attachment checks as the inline reader.
                use base64::Engine;
                let reply = remote
                    .read(self, "explore_read", &a)?
                    .ok_or("无法读取附件。")?;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(field(&reply["structuredContent"], "data")?)?;
                Ok(Some(result(crate::reader::stage(
                    self,
                    field(&a, "path")?,
                    &bytes,
                )?)))
            }
            "published_policy" if panel_request => self.published(name, &a),
            "published_files" | "published_read" | "native_preview" => self.published(name, &a),
            "explore_state" | "list_workspaces" | "list_experiments" | "workspace_status"
            | "list_environments" | "panel_start" => {
                let overview = if name == "panel_start" {
                    module == "Explore"
                } else {
                    a["action"] == "overview"
                };
                if let Some(data) = self.shared(name, &a, overview)? {
                    return Ok(Some(data));
                }
                if name == "list_workspaces" {
                    return remote.workspaces(self, &a).map(Some);
                }
                if name == "panel_start" {
                    a["overview"] = json!(overview)
                }
                remote.read(self, name, &a)
            }
            "app_copy_clipboard" if self.agy => self.clipboard(&a).map(Some),
            "chat_bind" if self.agy => self.bind_agy(&a).map(Some),
            "update_check" | "update_status" | "update_prepare" | "update_confirm" => {
                remote.updates.call(self, name, &a).map(Some)
            }
            "chat_list" => self.listed_chats(&a).map(Some),
            "panel_pin" => self.pin(&a).map(Some),
            "activity_panel" => self.activity(&a).map(Some),
            "explore_read"
                if matches!(
                    a["path"].as_str(),
                    Some("baseline.md" | "mainline.md" | "evolution.md")
                ) =>
            {
                let Some(s) = Scope::load(self, &a)? else {
                    return remote.read(self, name, &a);
                };
                use base64::Engine;
                use std::io::Read;
                let client = self.pool.connect(s)?;
                let params = [
                    ("version", field(&a, "version")?),
                    ("path", field(&a, "path")?),
                ];
                if let Some(start) = a["offset"].as_u64() {
                    const CHUNK: u64 = 768 << 10;
                    if start >= 128 << 20 {
                        return Err("请重新打开文档。".into());
                    }
                    let reply = client.request_range(
                        "document",
                        &params,
                        None,
                        Some((start, start + CHUNK - 1)),
                    )?;
                    if let Some(stamp) = reply.header("ETag").map(str::to_owned) {
                        let range = reply.header("Content-Range").ok_or("缺少文档范围。")?;
                        let size = range
                            .split_once('/')
                            .ok_or("文档范围异常。")?
                            .1
                            .parse::<u64>()?;
                        if size > 128 << 20
                            || size <= start
                            || (start > 0 && a["sourceStamp"] != stamp)
                            || range
                                != format!("bytes {start}-{}/{size}", (start + CHUNK).min(size) - 1)
                        {
                            return Err("文档已变化，请重新打开。".into());
                        }
                        let mut bytes = vec![];
                        reply
                            .into_reader()
                            .take(CHUNK + 1)
                            .read_to_end(&mut bytes)?;
                        if bytes.len() as u64 != CHUNK.min(size - start) {
                            return Err("文档读取不完整。".into());
                        }
                        return Ok(Some(result(json!({"size":size,"sourceStamp":stamp,
                            "data":base64::engine::general_purpose::STANDARD.encode(bytes)}))));
                    }
                    if start > 0 {
                        return Err("文档读取服务已变化，请重新打开。".into());
                    }
                }
                // Legacy servers expose no entity tag. Never splice different revisions.
                let data = client.bytes("document", &params, 128 << 20)?;
                Ok(Some(result(
                    json!({"data":base64::engine::general_purpose::STANDARD.encode(data)}),
                )))
            }
            "explore_read" => remote.read(self, name, &a),
            _ => Ok(None),
        }
    }
}
