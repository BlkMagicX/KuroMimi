// One SSH channel is scoped to a single canonical workspace. No listening socket.
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use serde_json::{json, Value as V};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, BufRead, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use unicode_casefold::UnicodeCaseFold;
mod files;
mod layout;
mod lifecycle;
mod monitor;
mod tree;
#[path = "../../src/wire.rs"]
mod wire;
mod work;
type R<T> = Result<T, Box<dyn std::error::Error>>;
fn field<'a>(v: &'a V, k: &str) -> R<&'a str> {
    v[k].as_str().ok_or_else(|| format!("Missing {k}").into())
}
fn get<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn list(v: &V) -> impl Iterator<Item = &V> {
    v.as_array().into_iter().flatten()
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn check(ok: bool, reason: &str) -> R<()> {
    if ok {
        Ok(())
    } else {
        Err(reason.to_owned().into())
    }
}
fn valid(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\', '\0', '\r', '\n'])
}
fn fold(s: &str) -> String {
    s.case_fold().collect()
}
fn safe(path: impl AsRef<Path>) -> R<PathBuf> {
    let p = path.as_ref();
    check(
        !p.is_absolute()
            && p.components().all(|c| {
                matches!(
                    c,
                    std::path::Component::Normal(_) | std::path::Component::CurDir
                )
            })
            && !p.ancestors().any(|a| a.is_symlink()),
        "无效的工作区路径。",
    )?;
    Ok(p.to_owned())
}
fn read(path: impl AsRef<Path>) -> R<V> {
    check(!path.as_ref().is_symlink(), "Linked metadata")?;
    let bytes = fs::read(path)?;
    Ok(serde_json::from_slice(
        bytes.strip_prefix(&[239, 187, 191]).unwrap_or(&bytes),
    )?)
}
fn write(p: &Path, bytes: &[u8]) -> R<()> {
    let mut f = NamedTempFile::new_in(p.parent().ok_or("Invalid path")?)?;
    f.write_all(bytes)?;
    if p.try_exists()? {
        f.as_file().set_permissions(p.metadata()?.permissions())?;
    }
    f.persist(p)?;
    Ok(())
}
fn names(path: &str) -> R<Vec<String>> {
    let root = safe(path)?;
    let mut names = vec![];
    if root.try_exists()? {
        for item in fs::read_dir(root)? {
            let item = item?;
            let name = item.file_name().into_string().map_err(|_| "Invalid name")?;
            if valid(&name) && name != "__pycache__" && item.file_type()?.is_dir() {
                names.push(name)
            }
        }
    }
    names.sort();
    Ok(names)
}
fn verify(key: &str, req: &V, signature: &str, domain: &str) -> R<()> {
    let data = key.strip_prefix("ssh-ed25519 ").ok_or("无效的设备身份。")?;
    check(
        data.len() == 68 && STANDARD.decode(data)?.len() == 51,
        "无效的设备公钥。",
    )?;
    check(
        get(req, "workspace") == std::env::current_dir()?.to_str().ok_or("Invalid path")?
            && (now()..=now() + 180).contains(&req["expires"].as_u64().unwrap_or(0)),
        "设备请求已过期或工作区已变化。",
    )?;
    let dir = tempfile::tempdir()?;
    let allowed = dir.path().join("allowed");
    let sig = dir.path().join("signature");
    fs::write(&allowed, format!("kuromimi {key}\n"))?;
    fs::write(&sig, signature)?;
    let mut c = Command::new("ssh-keygen")
        .args(["-Y", "verify", "-f"])
        .arg(allowed)
        .args(["-I", "kuromimi", "-n", domain, "-s"])
        .arg(sig)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let sent = c
        .stdin
        .take()
        .unwrap()
        .write_all(wire::wire(req).as_bytes());
    let status = c.wait()?;
    sent?;
    check(status.success(), "设备签名验证失败。")
}
struct Workspace {
    root: PathBuf,
    id: String,
    acl_dir: PathBuf,
    data: V,
    actor: String,
    role: &'static str,
    head: usize,
    active: Vec<String>,
    past: HashMap<String, usize>,
    archived: Vec<String>,
}
impl Workspace {
    fn load(reg: &Path, actor: &str) -> R<Self> {
        let root = std::env::current_dir()?;
        let map = read(reg.join("workspaces.json"))?;
        let mut ids = map
            .as_object()
            .ok_or("Invalid workspace registry")?
            .iter()
            .filter(|(_, v)| {
                v.as_str().is_some_and(|s| {
                    Path::new(s) == root || fs::canonicalize(s).ok().as_ref() == Some(&root)
                })
            });
        let id = ids.next().ok_or("请先注册工作区。")?.0.clone();
        check(valid(&id) && ids.next().is_none(), "工作区注册信息不匹配。")?;
        let pointer = reg.join("access-root");
        let acl_dir = if pointer.try_exists()? {
            PathBuf::from(fs::read_to_string(pointer)?.trim())
        } else {
            reg.join("access")
        };
        check(
            acl_dir.is_absolute() && !acl_dir.starts_with(&root),
            "Invalid access root",
        )?;
        let acl = read(acl_dir.join(format!("{id}.json")))?;
        let admin = field(&acl, "admin")?;
        check(
            acl["id"] == id
                && acl["workspace"] == json!(root)
                && !admin.is_empty()
                && acl["members"].is_object()
                && acl["members"].get(admin).is_none(),
            "工作区管理员记录不匹配。",
        )?;
        let mut devices = vec![admin];
        for (k, v) in acl["members"].as_object().unwrap() {
            if v["role"] == "full" {
                devices.push(k)
            }
        }
        let role = if actor.is_empty() {
            "pending"
        } else if devices.contains(&actor) {
            "full"
        } else {
            match get(&acl["members"][actor], "role") {
                "experiment" => "experiment",
                "read" => "read",
                _ => "pending",
            }
        };
        let mut data = if safe(".explore")?.try_exists()? {
            read(".explore/index.json")?
        } else {
            json!({"versions":[],"revision":"initial"})
        };
        check(!field(&data, "revision")?.is_empty(), "Invalid revision")?;
        let versions = data["versions"].as_array().ok_or("主线索引异常。")?;
        let head = versions.len();
        let mut past = HashMap::new();
        for (i, v) in versions.iter().enumerate() {
            let n = i + 1;
            check(
                v["version"] == n && !Path::new(&format!(".explore/{n}")).is_symlink(),
                "主线版本异常。",
            )?;
            if n < head {
                for item in v["experiments"].as_array().ok_or("Missing experiments")? {
                    let name = item.as_str().ok_or("Invalid experiment")?;
                    check(
                        valid(name) && past.insert(fold(name), n).is_none(),
                        "历史实验归属异常。",
                    )?;
                }
            }
        }
        if head > 0 {
            check(
                safe(format!(".explore/{head}/mainline.md"))?.is_file(),
                "当前主线缺少总纲。",
            )?;
        }
        data["devices"] = json!(devices);
        data["activityOwner"] = acl.get("activityOwner").unwrap_or(&acl["admin"]).clone();
        data["workspaceLabel"] = acl["label"].clone();
        data["isolated"] = json!(acl["isolated"] == true);
        data["canSucceed"] = json!(acl["successor"] == actor && role == "full");
        data["hasSuccessor"] = json!(actor == admin && acl["successor"].is_string());
        for k in ["admin", "members", "accessRevision"] {
            data[k] = acl[k].clone();
        }
        if data.get("leaves").is_none() {
            data["leaves"] = json!({})
        }
        if data.get("goal").is_none() {
            data["goal"] = json!("")
        }
        for (n, leaf) in data["leaves"].as_object_mut().ok_or("Invalid leaves")? {
            check(valid(n) && leaf.is_object(), "实验节点异常。")?;
            leaf["included"] = json!(
                // Edition membership and a verdict do not establish consent to share.
                tree::label(get(leaf, "verdict")) && leaf["included"] == true
            );
        }
        let current = |folder| -> R<Vec<String>> {
            Ok(names(folder)?
                .into_iter()
                .filter(|n| !past.contains_key(&fold(n)))
                .collect())
        };
        let active = current("experiments")?;
        let archived = current(".archive")?;
        Ok(Self {
            root,
            id,
            acl_dir,
            data,
            actor: actor.into(),
            role,
            head,
            active,
            past,
            archived,
        })
    }
    fn authorize(&self, op: &str, a: &V, proof: &V, modify: bool) -> R<()> {
        check(
            self.role != "pending" && (!modify || self.role != "read"),
            "请先联系工作区管理员授权。",
        )?;
        if op == "explore_apply" {
            let p = &a["payload"];
            check(
                p["device"] == self.actor
                    && p["id"] == self.id
                    && p["accessRevision"] == self.data["accessRevision"],
                "主线或权限已变化。",
            )?;
            check(
                self.role == "full" || p["action"] == "inherit",
                "主线修改权限不足。",
            )?;
            verify(&self.actor, p, field(a, "signature")?, "kuromimi-explore")?;
            let current = if let Some(guard) = p.get("publicationScope") {
                *guard == self.publication_scope(p)?
            } else {
                p["revision"] == self.data["revision"]
            };
            return check(current, "主线文档或所选依据已变化，请重新核对。");
        }
        if op == "explore_goal_save" {
            check(self.role == "full", "主线修改权限不足。")?;
        }
        let mut req = proof.clone();
        let signature = req
            .as_object_mut()
            .ok_or("Missing proof")?
            .remove("signature")
            .ok_or("Missing signature")?;
        req["action"] = json!(op);
        req["arguments"] = a.clone();
        verify(
            &self.actor,
            &req,
            signature.as_str().ok_or("Missing proof")?,
            "kuromimi-workspace",
        )
    }
    fn activity(&self, action: &str, name: &str, target: &str) -> R<()> {
        use sha2::{Digest, Sha256};
        let digest = |s: &str| URL_SAFE_NO_PAD.encode(Sha256::digest(s.as_bytes()));
        let tag = digest(&format!(
            "{}\n{}\n{}",
            self.id,
            self.root.display(),
            field(&self.data, "activityOwner")?
        ));
        let inbox = self
            .acl_dir
            .parent()
            .ok_or("No activity directory")?
            .join("activity")
            .join(tag)
            .join("inbox");
        fs::create_dir_all(&inbox)?;
        let f = NamedTempFile::new_in(&inbox)?;
        let path = inbox.join(format!(
            "{}-{}.json",
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos(),
            f.path()
                .file_name()
                .unwrap()
                .to_string_lossy()
                .trim_start_matches('.')
        ));
        serde_json::to_writer(
            f.as_file(),
            &json!({"actor":digest(&self.actor),"action":action,"name":name,"target":target,"at":now()}),
        )?;
        f.persist_noclobber(path)?;
        Ok(())
    }
}
fn request(v: &V, once: bool) -> R<V> {
    let op = v[0].as_str().ok_or("Missing action")?;
    let a = &v[1];
    let proof = &v[2];
    let modify = matches!(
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
            | "occam_apply"
            | "experiment_confirm"
            | "explore_apply"
            | "explore_conclusion_save"
            | "explore_goal_save"
            | "explore_leaf_save"
    );
    check(!modify || once, "Read-only channel")?;
    let reg = std::env::home_dir()
        .ok_or("Missing home")?
        .join(".local/share/kuromimi");
    // A project may be opened for registration before it has any ACL. Do not
    // expose project contents, member information or execution in this state.
    let initial_status = || -> R<V> {
        Ok(
            json!({"workspace":std::env::current_dir()?,"id":"","registered":false,"writable":false,
            "role":"pending","experiments":[],"versions":[],"running":[],"archived":[],
            "environments":work::environments(),"system":std::env::var("WSL_DISTRO_NAME").unwrap_or("Linux".into())}),
        )
    };
    if matches!(op, "workspace_status" | "panel_start") && !reg.try_exists()? {
        return initial_status();
    }
    if op == "list_workspaces" && !reg.exists() {
        return Ok(json!({"workspaces":{}}));
    }
    if op == "register_workspace" {
        fs::create_dir_all(&reg)?;
    }
    let registry = File::open(&reg)?;
    let dir = File::open(".")?;
    for f in [&registry, &dir] {
        if modify {
            f.lock()?
        } else {
            f.lock_shared()?
        }
    }
    if matches!(
        op,
        "list_workspaces" | "register_workspace" | "unregister_workspace"
    ) {
        return work::registry(&reg, op, a, proof);
    }
    let actor = if op == "explore_apply" {
        field(&a["payload"], "device")?
    } else {
        get(proof, "device")
    };
    if matches!(op, "workspace_status" | "panel_start") {
        let index = reg.join("workspaces.json");
        let root = std::env::current_dir()?;
        if !index.try_exists()?
            || !read(index)?
                .as_object()
                .ok_or("Invalid registry")?
                .values()
                .any(|p| {
                    p.as_str().is_some_and(|s| {
                        Path::new(s) == root || fs::canonicalize(s).ok().as_ref() == Some(&root)
                    })
                })
        {
            return initial_status();
        }
    }
    let mut w = Workspace::load(&reg, actor)?;
    if let Some(id) = a.get("id") {
        check(*id == w.id, "请重新核对工作区。")?;
    }
    if let Some(ws) = a.get("workspace") {
        check(*ws == json!(w.root), "工作区不匹配。")?;
    }
    if (op == "explore_state" || a["overview"] == true) && w.role != "pending"
        || !matches!(
            op,
            "explore_state" | "panel_start" | "workspace_status" | "list_experiments"
        )
    {
        w.authorize(op, a, proof, modify || op == "experiment_prepare")?;
    }
    // Also cover the panel-independent mutation routes (stop, records and
    // subexperiment removal) that do not pass through Workspace::work.
    if matches!(op, "experiment_prepare" | "experiment_confirm" | "stop_experiment"
            | "occam_apply" | "explore_apply" | "explore_conclusion_save"
            | "explore_goal_save" | "explore_leaf_save") {
        w.validate_target(op, a)?;
    }
    // Recheck the planning scope under the same workspace lock as the mutation.
    if let Some(k) = a.get("planningEdition") {
        check(
            *k == w.head && w.head > 0 && a["id"] == w.id && w.role != "pending",
            "主线版本或工作区已变化。",
        )?;
        if let Some(rev) = a.get("planningRevision") {
            check(*rev == w.data["revision"], "科研树已变化，请重新核对。")?;
        }
        let n = if op == "extend_layout" {
            get(a, "name")
        } else {
            get(a, "experiment")
        };
        if !n.is_empty() && op != "create_experiment" && a["action"] != "restore" {
            check(
                w.active.iter().any(|s| s == n)
                    && (a["action"] == "archive"
                        || a["action"] == "rename"
                        || w.data["leaves"][n]["verdict"] != "pruned"),
                "实验已变化。",
            )?;
        }
    }
    match op {
        "explore_documents" if a.get("review").is_some() => {
            Ok(json!({"revision":w.data["revision"],"guard":w.publication_scope(&a["review"])?}))
        }
        "occam_scan" | "occam_apply" => w.occam(op, a, &reg),
        "read_file" | "search_files" | "list_files" => w.files(op, a),
        "experiment_prepare" | "experiment_confirm" | "archive_list" => w.lifecycle(op, a),
        "monitor_frame" | "gpu_status" | "dashboard" | "list_sessions" | "terminal_output"
        | "experiment_status" => w.monitor(op, a),
        "list_environments" => Ok(json!({"environments":work::environments()})),
        "stop_experiment" => w.task(op, a, ""),
        "create_experiment" | "extend_layout" | "ensure_layout" | "write_file"
        | "start_experiment" | "resume_experiment" | "run_command" => {
            if op == "run_command" {
                drop(dir);
                drop(registry);
            }
            w.work(op, a)
        }
        "plot_figure" | "validate_figure" => {
            drop(dir);
            drop(registry);
            w.figure(op, a)
        }
        _ => w.tree(op, a),
    }
}
fn main() {
    if std::env::args().nth(1).as_deref() == Some("--terminal-worker") {
        std::process::exit(monitor::terminal::worker().unwrap_or_else(|e| {
            eprintln!("实验终端异常：{e}");
            1
        }));
    }
    let once = std::env::args().nth(1).as_deref() == Some("--once");
    loop {
        // A signed, one-shot publish can carry binary streams after the JSON header.
        let mut line = String::new();
        if io::stdin().read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let out = serde_json::from_str(&line)
            .map_err(Into::into)
            .and_then(|q| request(&q, once))
            .unwrap_or_else(|e| json!({"error":e.to_string()}));
        if writeln!(io::stdout(), "{out}").is_err() || once {
            break;
        }
    }
}

#[cfg(test)]
mod workflow_tests {
    use super::*;
    // The agent uses a process-wide project cwd. Keep fixture files and
    // simulated commands inside a separate process and temporary workspace.
    #[test]
    fn workspace_roundtrip() -> R<()> {
        if std::env::var_os("KM_FIXTURE_CHILD").is_none() {
            let dir = tempfile::tempdir()?;
            fs::write(dir.path().join(".km-test-child"), "fixture")?;
            let result = Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "workflow_tests::workspace_roundtrip",
                    "--nocapture",
                ])
                .current_dir(dir.path())
                .env("KM_FIXTURE_CHILD", dir.path().canonicalize()?)
                .env("PATH", dir.path())
                .status()?;
            assert!(result.success());
            return Ok(());
        }
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::current_dir()?;
        assert_eq!(
            Some(root.as_os_str()),
            std::env::var_os("KM_FIXTURE_CHILD").as_deref()
        );
        assert_eq!(fs::read_to_string(".km-test-child")?, "fixture");
        assert_eq!(fs::read_dir(".")?.count(), 1);
        let mut w = Workspace {
            root: root.clone(),
            id: "demo".into(),
            actor: "demo".into(),
            role: "full",
            head: 0,
            data: json!({"versions":[],"leaves":{},"goal":"","revision":"init"}),
            acl_dir: root.join("acl"),
            active: vec![],
            past: HashMap::new(),
            archived: vec![],
        };
        let n = "model.v2";
        w.work("create_experiment", &json!({"experiment":n}))?;
        w.active = names("experiments")?;
        assert_eq!(w.active, [n]);
        w.work("extend_layout", &json!({"area":"model","name":"family-M0"}))?;
        assert!(Path::new("models/family-M0").is_dir());
        let alias = w.session_name(n);
        let fake = |name: &str, script: &str| -> R<()> {
            fs::write(name, format!("#!/bin/sh\n{script}\n"))?;
            fs::set_permissions(name, fs::Permissions::from_mode(0o755))?;
            Ok(())
        };
        fake(
            "nvidia-smi",
            r#"case "$1" in
        --query-gpu=*) echo '0,GPU-1,RTX,50,30,300,0,P1,100,200,55';;
        pmon) echo '0 4294967295 C 36 4 0 0 python3';;
        *) echo 'GPU-1,4294967295,85,[Not Found]';;
        esac"#,
        )?;
        fake("ps", "echo '4294967295 user 20 4 1:00 python3'")?;
        fake(
            "tmux",
            &format!(
                r#"case "$2" in
           list-panes)
             printf '{alias}\t%s\t%%1\t1\t1\t1\t%s\t\t1\t\tbash\t80\t24\t0\t1\t\t1\t0\n' "$PWD" "$PWD"
             printf '{alias}\t%s\t%%3\t1\t0\t0\t%s\t\t0\t\tbash\t80\t24\t0\t1\tnvitop\t1\t0\n' "$PWD" "$PWD"
             printf '{alias}\t%s\t%%2\t1\t0\t0\t/\t\t1\t\tpython\t80\t24\t0\t1\t\t1\t0\n' "$PWD";;
           capture-pane)
             if [ "$5" = "-J" ]; then echo 'epoch 12'; else printf 'epoch \n12\n'; fi;;
           *) exit 1;;
        esac"#
            ),
        )?;
        let frame = w.monitor("monitor_frame", &json!({"experiment":n}))?;
        assert_eq!(frame["processes"][0]["command"], "python3");
        assert_eq!(frame["frames"][0]["text"], "epoch 12");
        assert_eq!(frame["frames"][0]["reflow"], true);
        let fixed = w.monitor("terminal_output", &json!({"experiment":n}))?;
        assert_eq!(fixed["frames"][0]["reflow"], false);
        assert_eq!(fixed["frames"][0]["text"], "epoch \n12");
        assert_eq!(frame["running"], false);
        assert_eq!(frame["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(frame["pane"], "%1");
        assert_eq!(frame["processes"][0]["gpuUsage"]["0"]["usedMiB"], 85.0);
        assert_eq!(frame["processes"][0]["gpuUsage"]["0"]["utilization"], 36.0);
        assert!(frame.get("logText").is_none() && frame.get("logName").is_none());
        let skipped = w.monitor("monitor_frame", &json!({"experiment":n,"pane":"%3"}))?;
        assert!(skipped["frames"].as_array().unwrap().is_empty());
        for path in ["raw/a", "child/raw/b"] {
            let p = Path::new("outputs").join(n).join(path);
            fs::create_dir_all(p.parent().unwrap())?;
            fs::write(p, path)?;
        }
        for action in ["archive", "restore"] {
            let mut args = json!({"experiment":n,"action":action});
            args["revision"] = w.lifecycle("experiment_prepare", &args)?["revision"].take();
            w.lifecycle("experiment_confirm", &args)?;
            w.active = names("experiments")?;
            w.archived = names(".archive")?;
            let base = if action == "archive" {
                format!(".archive/{n}/outputs")
            } else {
                format!("outputs/{n}")
            };
            for path in ["raw/a", "child/raw/b"] {
                assert_eq!(fs::read_to_string(format!("{base}/{path}"))?, path);
            }
        }
        let mut args = json!({"experiment":n,"content":"结论".repeat(10000)});
        args["revision"] = w.tree("explore_conclusion_read", &args)?["revision"].take();
        let report = w.tree("explore_conclusion_save", &args)?;
        assert_eq!(report["text"], args["content"]);
        let res=w.tree("explore_leaf_save",&json!({"experiment":n,"summary":"short","sourceStamp":report["sourceStamp"],"sourceVerdict":"active","sourcePurpose":""}))?;
        assert_eq!(res["leaf"]["summary"], "short");
        assert_eq!(res["leaf"]["included"], false);
        let enc = |s: &str| STANDARD.encode(s);
        for v in [1, 2] {
            let mut files =
                json!({"mainline.md":enc("same text"),"evolution.md":enc("background")});
            if v == 2 {
                files["baseline.md"] = json!(enc("new baseline"));
            }
            w.publish(&json!({"action":"publish","version":v,"files":files,"basis":[],"scope":[w.active,w.archived]}))?;
            w.head = v;
        }
        w.publish(&json!({"action":"revise","version":2,"files":{"mainline.md":enc("new"),"baseline.md":enc("updated")}}))?;
        assert_eq!(fs::read_to_string(".explore/1/mainline.md")?, "same text");
        assert_eq!(fs::read_to_string(".explore/2/baseline.md")?, "updated");
        Ok(())
    }
}
