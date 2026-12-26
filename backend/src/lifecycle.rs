// A local mirror follows only a confirmed server deletion. A rename also
// changes private host bindings and stays with the host transaction adapter.
use crate::{
    host::*,
    reader::{checked, normal, windows_part, Local},
    remote::Connection,
    sync::save,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::{Instant, SystemTime},
};
use unicode_normalization::UnicodeNormalization;
#[derive(PartialEq)]
struct Target {
    path: PathBuf,
    identity: (u64, u64),
    changed: SystemTime,
}
pub struct Operation {
    start: Instant,
    scope: Value,
    profile: Value,
    revision: Value,
    local: Vec<Target>,
    related: Vec<String>,
}
pub(crate) fn recycle(p: &Path) -> Result<()> {
    let out = if cfg!(target_os = "macos") {
        let js = r#"ObjC.import('Foundation')
function run(args){
const url=$.NSURL.fileURLWithPath(args[0])
if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(url,null,null)) throw Error('Trash unavailable')
}"#;
        Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", js, "--"])
            .arg(p)
            .output()?
    } else if cfg!(windows) {
        let script = r#"$ErrorActionPreference='Stop'
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:KUROMIMI_FOLDER,
[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,
[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)"#;
        Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("KUROMIMI_FOLDER", p)
            .output()?
    } else if cfg!(target_os = "linux") {
        Command::new("gio").args(["trash", "--"]).arg(p).output()?
    } else {
        return Err("当前系统不支持移入回收站。".into());
    };
    if !out.status.success() || p.try_exists()? || p.is_symlink() {
        return Err("无法移至废纸篓。".into());
    }
    Ok(())
}
struct Mirror {
    local: Local,
    targets: Vec<Target>,
    prefixes: Vec<String>,
}
fn related_chats(db: &rusqlite::Connection, a: &Value) -> Result<Vec<String>> {
    if a["action"] != "rename" {
        return Ok(vec![]);
    }
    let mut stmt=db.prepare("SELECT id FROM conversation WHERE experiment=? AND server=? AND workspace=? AND state!='deleted' ORDER BY id")?;
    let rows = stmt.query_map(
        [
            field(a, "target")?,
            field(a, "server")?,
            field(a, "workspace")?,
        ],
        |r| r.get(0),
    )?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}
impl Mirror {
    fn clear_index(&self) -> Result<()> {
        let cache = self.local.source.with_extension("files.json");
        if cache.is_symlink() {
            return Err("同步索引异常".into());
        }
        if !cache.try_exists()? {
            return Ok(());
        }
        let mut files = optional(&cache)?;
        let items = files.as_object_mut().ok_or("同步索引异常")?;
        let before = items.len();
        items.retain(|k, _| !self.prefixes.iter().any(|p| k.starts_with(p)));
        if items.len() != before {
            save(&cache, &files)?
        }
        Ok(())
    }
    fn inspect(h: &Host, a: &Value) -> Result<Self> {
        let exp = field(a, "experiment")?;
        let ws = field(a, "workspace")?;
        if !windows_part(exp) || !ws.starts_with('/') || ws == "/" {
            return Err("无效的实验路径。".into());
        }
        let local = Local::load_id(h, field(a, "server")?, field(a, "id")?, ws)?;
        let mut targets = vec![];
        let mut prefixes = vec![format!("{exp}/")];
        if a["action"] == "delete_stage" {
            let child = field(a, "target")?;
            if !windows_part(child)
                || child == "__pycache__"
                || child.starts_with('~')
                || child.eq_ignore_ascii_case("raw")
            {
                return Err("请指定一级子实验名。".into());
            }
            prefixes = if matches!(child, "fig" | "tab" | "report") {
                &[""][..]
            } else {
                &["", "fig/", "tab/", "report/"][..]
            }
            .iter()
            .map(|m| format!("{exp}/{m}{child}/"))
            .collect();
        } else if a["action"] == "rename" {
            let to = field(a, "target")?;
            if !windows_part(to)
                || to == exp
                || local.base.join(to).try_exists()?
                || local.base.join(to).is_symlink()
            {
                return Err("本地目标目录已存在或无效。".into());
            }
        } else if a.get("target").is_some() {
            return Err("删除范围不明确。".into());
        }
        'prefix: for prefix in &prefixes {
            let mut path = local.base.parent().unwrap().to_owned();
            for part in std::iter::once("outputs").chain(prefix.trim_end_matches('/').split('/')) {
                path.push(part);
                checked(&h.root, &path)?;
                if !path.try_exists()? {
                    continue 'prefix;
                }
                let parent = path.parent().unwrap();
                if !path.is_dir()
                    || !fs::read_dir(parent)?.filter_map(|x| x.ok()).any(|e| {
                        e.file_name()
                            .to_str()
                            .is_some_and(|n| n.nfc().eq(part.nfc()))
                    })
                {
                    return Err("本地目录与实验路径不一致，已停止删除。".into());
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    if path.metadata()?.dev() != parent.metadata()?.dev() {
                        return Err("不能操作挂载目录。".into());
                    }
                }
            }
            if !local.source.is_file() {
                return Err("无法核实本地同步目录的归属，已停止删除。".into());
            }
            let m = path.metadata()?;
            #[cfg(unix)]
            let identity = {
                use std::os::unix::fs::MetadataExt;
                (m.dev(), m.ino())
            };
            #[cfg(windows)]
            let identity = {
                use std::os::windows::fs::MetadataExt;
                (m.creation_time(), m.last_write_time())
            };
            targets.push(Target {
                path,
                identity,
                changed: m.modified()?,
            })
        }
        Ok(Self {
            local,
            targets,
            prefixes,
        })
    }
    fn exclusions(&self, names: &[String]) -> Result<()> {
        save(
            &self.local.source.with_extension("excluded.json"),
            &json!({"scope":self.local.identity,"names":names}),
        )
    }
    fn change(&self, name: &str, remove: bool) -> Result<Value> {
        let mut names = self.local.excluded.clone();
        names.retain(|s| normal(s) != normal(name));
        if !remove {
            self.exclusions(&names)?;
            return Ok(json!({"excluded":names,"trashed":false}));
        }
        if names.len() != self.local.excluded.len() {
            return Ok(json!({"excluded":self.local.excluded,"trashed":false}));
        }
        names.push(name.into());
        names.sort();
        self.exclusions(&names)?;
        if let Some(target) = self.targets.first() {
            if recycle(&target.path).is_err() {
                self.exclusions(&self.local.excluded)?;
                return Err("无法移除本地副本，已恢复原同步设置。".into());
            }
        }
        Ok(json!({"excluded":names,"trashed":!self.targets.is_empty()}))
    }
    fn rename(
        self,
        h: &Host,
        a: &Value,
        related: &[String],
        apply: impl FnOnce() -> Result<Value>,
    ) -> Result<Value> {
        let (old, new, server, ws) = (
            field(a, "experiment")?,
            field(a, "target")?,
            field(a, "server")?,
            field(a, "workspace")?,
        );
        let mut db = h.conversations()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let mut markers = vec![];
        let args = rusqlite::params![new, server, ws, old];
        if related_chats(&tx, a)? != related {
            return Err("关联对话有变化，请重新确认。".into());
        }
        for agent in crate::memory::AGENTS {
            let mut stmt=tx.prepare(&format!("SELECT binding,version,environment FROM {agent}_chats WHERE server=? AND workspace=? AND experiment=? AND state!='deleted'"))?;
            let mut rows = stmt.query([server, ws, old])?;
            while let Some(r) = rows.next()? {
                let name = r.get::<_, String>(1)?;
                let note = name
                    .strip_prefix("note:")
                    .map(String::from)
                    .unwrap_or_else(|| format!("v{name}"));
                let path = h
                    .root
                    .join("conversations")
                    .join(agent)
                    .join(r.get::<_, String>(0)?)
                    .join("AGENTS.md");
                checked(&h.root, &path)?;
                if path.is_file() {
                    let meta = json!({"server":server,"workspace":ws,"experiment":new,"note":note});
                    markers.push((
                        path,
                        crate::chats::marker(
                            &meta,
                            &r.get::<_, Option<String>>(2)?
                                .unwrap_or_else(|| "system".into()),
                        )?,
                    ));
                }
            }
            tx.execute(&format!("UPDATE {agent}_chats SET experiment=? WHERE server=? AND workspace=? AND experiment=? AND state!='deleted'"),args)?;
        }
        tx.execute("UPDATE conversation SET experiment=? WHERE server=? AND workspace=? AND experiment=? AND state!='deleted'",args)?;
        tx.execute("UPDATE shared.experiment_pins SET target=? WHERE server=? AND workspace=? AND target=?",args)?;
        let mut out = apply()?;
        if out["action"] != "rename" || out["target"] != new || out["experiment"] != old {
            return Err("服务器未确认重命名。".into());
        }
        tx.commit()?;
        for (path, body) in markers {
            fs::write(path, body)?;
        }
        if let Some(t) = self.targets.first() {
            fs::rename(&t.path, self.local.base.join(new))?;
        }
        if self.clear_index().is_err() {
            out["localWarning"] = json!("已重命名。同步索引异常，请重新同步。");
        }
        let mut names = self.local.excluded.clone();
        for n in &mut names {
            if n == old {
                *n = new.into();
            }
        }
        if names != self.local.excluded {
            self.exclusions(&names)?;
        }
        out["excluded"] = json!(names);
        Ok(out)
    }
    fn commit(
        self,
        h: &Host,
        scope: &Value,
        apply: impl FnOnce() -> Result<Value>,
    ) -> Result<Value> {
        let mut out = apply()?;
        if ["action", "experiment", "target"]
            .iter()
            .any(|&k| out[k] != scope[k])
        {
            return Err("服务器未确认删除范围，本地副本已保留。".into());
        }
        let cleanup = || -> Result<Vec<String>> {
            if Self::inspect(h, scope)?.targets != self.targets {
                return Err("同步目录已变化".into());
            }
            for target in &self.targets {
                recycle(&target.path)?;
            }
            self.clear_index()?;
            let mut names = self.local.excluded.clone();
            if scope["action"] == "delete" {
                names.retain(|n| *n != scope["experiment"]);
                if names != self.local.excluded {
                    self.exclusions(&names)?
                }
            }
            Ok(names)
        };
        match cleanup() {
            Ok(names) => {
                out["excluded"] = json!(names);
                out["trashed"] = json!(!self.targets.is_empty())
            }
            Err(_) => {
                out["localWarning"] =
                    json!("服务器已删除，但本地清理未完成。请检查同步目录和文件占用。")
            }
        }
        Ok(out)
    }
}
impl Host {
    pub fn local_copy(&self, op: &str, a: &Value) -> Result<Value> {
        let exp = field(a, "experiment")?;
        if !field(a, "confirm")?.eq(exp) {
            return Err("请重新确认本地实验名称".into());
        }
        let profiles = read(&self.root.join("config/servers.json"))?;
        if !profiles[field(a, "server")?].is_object() {
            return Err("请重新选择服务器。".into());
        }
        let _guard = self.shared_lock()?;
        Ok(text_result(
            Mirror::inspect(self, a)?.change(exp, op == "remove_local_copy")?,
        ))
    }
}
impl Connection {
    pub fn lifecycle(&mut self, h: &Host, op: &str, a: &Value, profile: &Value) -> Result<Value> {
        let server = field(a, "server")?;
        let ws = field(a, "workspace")?;
        let mut scope = a.clone();
        let direct = op == "delete_subexperiment";
        if direct {
            let exp = field(a, "experiment")?;
            if !windows_part(exp)
                || exp.starts_with('.')
                || field(a, "target")?.contains(['[', ']'])
            {
                return Err("请指定一级子实验名。".into());
            }
            scope["action"] = json!("delete_stage")
        }
        let action = field(&scope, "action")?.to_owned();
        let deleting = matches!(action.as_str(), "delete" | "delete_stage");
        if !deleting
            && !matches!(
                action.as_str(),
                "restore"
                    | "archive"
                    | "delete_archive"
                    | "rename"
                    | "recycle"
                    | "recycle_archive"
                    | "recover"
                    | "delete_recycled"
            )
        {
            return Err("无效的实验操作。".into());
        }
        self.operations
            .retain(|_, t| t.start.elapsed().as_secs() < 120);
        let record = if op == "experiment_confirm" {
            let args = scope.as_object_mut().unwrap();
            args.remove("ticket");
            args.remove("confirm");
            let mut expected = field(a, "experiment")?.to_owned();
            if action == "delete_stage" {
                expected.push('/');
                expected.push_str(field(a, "target")?)
            }
            self.operations
                .remove(field(a, "ticket")?)
                .filter(|t| t.scope == scope && t.profile == *profile && a["confirm"] == expected)
                .ok_or("确认已过期或不匹配，请重新操作。")?
        } else {
            let revision =
                self.rpc(h, server, ws, profile, "experiment_prepare", &scope)?["revision"].clone();
            if !revision.is_array() || direct && revision.as_array().unwrap().is_empty() {
                return Err("未找到对应实验。".into());
            }
            let local = if deleting || action == "rename" {
                let _guard = h.shared_lock()?;
                Mirror::inspect(h, &scope)?.targets
            } else {
                vec![]
            };
            let op = Operation {
                related: related_chats(&h.conversations()?, &scope)?,
                scope: scope.clone(),
                profile: profile.clone(),
                revision,
                local,
                start: Instant::now(),
            };
            if !direct {
                let ticket = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 24]>());
                let mut response = json!({"ticket":ticket,"relatedChats":op.related.len()});
                if deleting {
                    response["paths"] = Value::Array(
                        op.revision
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|v| v[0].clone())
                            .collect(),
                    );
                }
                self.operations.insert(ticket, op);
                return Ok(result(response));
            }
            op
        };
        let mut request = scope.clone();
        request["revision"] = record.revision;
        let apply = || self.rpc(h, server, ws, profile, "experiment_confirm", &request);
        if action == "rename" {
            let _guard = h.shared_lock()?;
            let local = Mirror::inspect(h, &scope)?;
            if local.targets != record.local {
                return Err("本地同步目录已变化，请重新确认。".into());
            }
            return local.rename(h, &scope, &record.related, apply).map(result);
        }
        if deleting {
            let _guard = h.shared_lock()?;
            let local = Mirror::inspect(h, &scope)?;
            if local.targets != record.local {
                return Err("本地同步目录已变化，请重新确认。".into());
            }
            let response = local.commit(h, &scope, apply)?;
            Ok(if direct {
                text_result(response)
            } else {
                result(response)
            })
        } else {
            let mut apply = apply;
            Ok(result(apply()?))
        }
    }
}
