use super::*;
pub fn valid_exp(n: &str) -> bool {
    valid(n)
        && !n.starts_with("__")
        && !n.ends_with([' ', '.'])
        && n.starts_with(|c: char| c == '_' || c.is_alphanumeric())
        && n.chars().all(|c| c.is_alphanumeric() || "_ .-".contains(c))
}
fn running() -> R<Vec<String>> {
    let proc = Command::new("tmux")
        .env("LC_ALL", "C")
        .args([
            "-u",
            "list-panes",
            "-a",
            "-F",
            "#{session_name}\t#{pane_dead}",
        ])
        .output();
    if proc
        .as_ref()
        .is_err_and(|e| e.kind() == io::ErrorKind::NotFound)
    {
        return Ok(vec![]);
    }
    let out = proc?;
    let err = String::from_utf8_lossy(&out.stderr).to_lowercase();
    check(
        out.status.success()
            || [
                "no server running",
                "no such file or directory",
                "no sessions",
            ]
            .iter()
            .any(|s| err.contains(s)),
        "无法核实 tmux 状态。",
    )?;
    let mut sessions = vec![];
    for row in String::from_utf8(out.stdout)?.lines() {
        match row.rsplit_once('\t') {
            Some((name, "0")) => sessions.push(name.to_owned()),
            Some((_, "1")) => (),
            _ => return Err("无法核实 tmux 状态。".into()),
        }
    }
    Ok(sessions)
}
pub fn idle(n: &str, paths: &[PathBuf]) -> R<()> {
    check(
        !running()?.iter().any(|s| s == n),
        "同名 tmux 会话仍在运行。",
    )?;
    let root = std::env::current_dir()?;
    let targets = paths.iter().map(|p| root.join(p)).collect::<Vec<_>>();
    let free = |p: &Path| {
        check(
            !targets.iter().any(|t| p.starts_with(t)),
            "仍有进程在使用实验目录。",
        )
    };
    if Path::new("/proc").is_dir() {
        for item in fs::read_dir("/proc")?.flatten() {
            let Some(pid) = item
                .file_name()
                .to_str()
                .and_then(|s| s.parse::<u32>().ok())
            else {
                continue;
            };
            if pid == std::process::id() {
                continue;
            }
            let p = item.path();
            let Ok(cwd) = fs::read_link(p.join("cwd")) else {
                continue;
            };
            free(&cwd)?;
            if let Ok(cmd) = fs::read(p.join("cmdline")) {
                for arg in String::from_utf8_lossy(&cmd).split('\0') {
                    let value = arg.split_once('=').map_or(arg, |x| x.1);
                    if value.contains('/') {
                        let path = cwd.join(value);
                        free(&path.canonicalize().unwrap_or(path))?;
                    }
                }
            }
            if let Ok(fds) = fs::read_dir(p.join("fd")) {
                for f in fds.flatten() {
                    if let Ok(path) = fs::read_link(f.path()) {
                        free(&path)?;
                    }
                }
            }
        }
    }
    Ok(())
}
fn snapshot(p: &Path, out: &mut Vec<V>) -> R<()> {
    let m = fs::symlink_metadata(p)?;
    check(
        !m.is_symlink() && (m.is_dir() || m.is_file()),
        "实验路径包含链接或特殊文件。",
    )?;
    out.push(json!([
        p,
        m.dev(),
        m.ino(),
        m.ctime(),
        m.ctime_nsec(),
        m.mtime(),
        m.mtime_nsec(),
        m.len()
    ]));
    if m.is_dir() {
        let mut children = fs::read_dir(p)?
            .map(|e| e.map(|v| v.path()))
            .collect::<io::Result<Vec<_>>>()?;
        children.sort();
        for child in children {
            snapshot(&child, out)?;
        }
    }
    Ok(())
}
// Keep staged files if any inverse move fails. Only discard after index commit.
pub struct Stage {
    pub path: PathBuf,
    moves: Vec<(PathBuf, PathBuf)>,
}
impl Stage {
    pub fn new(parent: &Path) -> R<Self> {
        let path = tempfile::Builder::new()
            .prefix(".pending-")
            .tempdir_in(parent)?
            .keep();
        Ok(Self {
            path,
            moves: vec![],
        })
    }
    pub fn mv(&mut self, from: impl AsRef<Path>, to: impl AsRef<Path>) -> R<()> {
        let (from, to) = (from.as_ref(), to.as_ref());
        check(!to.try_exists()? && !to.is_symlink(), "目标已存在。")?;
        fs::rename(from, to)?;
        self.moves.push((from.into(), to.into()));
        Ok(())
    }
    pub fn mkdir(&mut self, p: &Path) -> R<()> {
        fs::create_dir(p)?;
        self.moves.push((PathBuf::new(), p.into()));
        Ok(())
    }
    pub fn finish(mut self, result: R<()>) -> R<()> {
        if result.is_err() {
            for (from, to) in self.moves.drain(..).rev() {
                if from.as_os_str().is_empty() {
                    fs::remove_dir(to)?;
                    continue;
                }
                check(
                    !from.exists() && fs::rename(to, &from).is_ok(),
                    "未能完整回退，请检查暂存目录。",
                )?;
            }
        }
        fs::remove_dir_all(self.path)?;
        result
    }
}
impl Workspace {
    pub fn lifecycle(&mut self, op: &str, a: &V) -> R<V> {
        let archive = safe(".archive")?;
        let pending = archive.is_dir()
            && fs::read_dir(&archive)?
                .flatten()
                .any(|e| e.file_name().to_string_lossy().starts_with(".pending-"));
        if op == "archive_list" {
            return Ok(json!({"archives":self.archived,"pending":pending}));
        }
        let n = field(a, "experiment")?;
        let action = field(a, "action")?;
        check(
            valid_exp(n) && !self.past.contains_key(&fold(n)) && !pending,
            "请核对实验归属或未完成的整理。",
        )?;
        let code = safe(format!("experiments/{n}"))?;
        let out = safe(format!("outputs/{n}"))?;
        let saved = safe(archive.join(n))?;
        let restore = matches!(action, "restore" | "delete_archive");
        check(
            if restore {
                self.archived.iter().any(|s| s == n) && !code.exists() && !out.exists()
            } else {
                self.active.iter().any(|s| s == n) && !saved.exists()
            },
            "实验已变化。",
        )?;
        let mut paths = vec![];
        if action == "delete_stage" {
            let child = field(a, "target")?;
            check(
                valid(child)
                    && !child.starts_with("__")
                    && !child.starts_with('~')
                    && !child.ends_with([' ', '.'])
                    && !child.contains(':')
                    && !matches!(child, "node_modules" | "venv")
                    && !child.eq_ignore_ascii_case("raw"),
                "请指定一级子实验。",
            )?;
            let mut bases = vec![code.clone(), out.clone()];
            if !matches!(child, "fig" | "tab" | "report") {
                for m in ["fig", "tab", "report", "raw"] {
                    bases.push(out.join(m));
                }
            }
            for base in bases {
                let path = safe(base.join(child))?;
                if path.try_exists()? {
                    check(
                        path.is_dir()
                            && fs::read_dir(base)?
                                .flatten()
                                .any(|e| e.file_name() == child),
                        "请核对子实验目录。",
                    )?;
                    paths.push(path)
                }
            }
            check(!paths.is_empty(), "未找到子实验。")?;
        } else {
            if action == "rename" {
                let new = field(a, "target")?;
                check(
                    valid_exp(new)
                        && new.chars().count() <= 80
                        && !self.past.contains_key(&fold(new))
                        && !self
                            .active
                            .iter()
                            .chain(&self.archived)
                            .any(|v| fold(v) == fold(new))
                        && self.data["leaves"].get(new).is_none(),
                    "新实验名无效或已被使用。",
                )?;
                for base in ["experiments", "outputs", ".archive"] {
                    check(
                        !safe(Path::new(base).join(new))?.try_exists()?,
                        "目标已存在。",
                    )?;
                }
                idle(new, &[])?;
            } else {
                check(
                    a.get("target").is_none()
                        && matches!(action, "archive" | "restore" | "delete" | "delete_archive"),
                    "无效的实验操作。",
                )?;
            }
            if restore {
                paths.push(saved.clone())
            } else {
                paths.push(code.clone());
                if out.try_exists()? {
                    paths.push(out.clone())
                }
            }
        }
        idle(n, &paths)?;
        let mut rev = vec![];
        for p in &paths {
            check(p.is_dir(), "实验目录异常。")?;
            snapshot(p, &mut rev)?;
        }
        if op == "experiment_prepare" {
            return Ok(json!({"revision":rev}));
        }
        check(a["revision"] == json!(rev), "实验内容已变化，请重新确认。")?;
        fs::create_dir_all(&archive)?;
        let mut stage = Stage::new(&archive)?;
        let tmp = stage.path.clone();
        let paths_removed = paths.clone();
        let result = (|| -> R<()> {
            match action {
                "rename" => {
                    let new = field(a, "target")?;
                    stage.mv(&code, Path::new("experiments").join(new))?;
                    if out.exists() {
                        stage.mv(&out, Path::new("outputs").join(new))?;
                    }
                    if let Some(mut leaf) = self.data["leaves"].as_object_mut().unwrap().remove(n) {
                        if let Some(paths) = leaf["evidence"].as_array_mut() {
                            for p in paths {
                                if let Some(rel) = p
                                    .as_str()
                                    .and_then(|v| v.strip_prefix(&format!("outputs/{n}/")))
                                {
                                    *p = json!(format!("outputs/{new}/{rel}"));
                                }
                            }
                        }
                        self.data["leaves"][new] = leaf;
                        self.persist()?;
                    }
                }
                "archive" => {
                    let bundle = tmp.join("bundle");
                    fs::create_dir(&bundle)?;
                    stage.mv(&code, bundle.join("code"))?;
                    if out.exists() {
                        for (i, entry) in rev.iter().enumerate() {
                            let p = Path::new(entry[0].as_str().ok_or("Invalid path")?);
                            if p.starts_with(&out)
                                && p.file_name().is_some_and(|v| v.eq_ignore_ascii_case("raw"))
                                && p.is_dir()
                            {
                                stage.mv(p, tmp.join(format!("raw{i}")))?
                            }
                        }
                        stage.mv(&out, bundle.join("outputs"))?;
                    } else {
                        fs::create_dir(bundle.join("outputs"))?;
                    }
                    stage.mv(bundle, &saved)?;
                }
                "restore" => {
                    fs::create_dir_all("experiments")?;
                    fs::create_dir_all("outputs")?;
                    let modern = saved.join("outputs").is_dir();
                    stage.mv(&saved, tmp.join("saved"))?;
                    let old = tmp.join("saved");
                    if modern {
                        stage.mv(old.join("outputs"), &out)?;
                    } else {
                        stage.mkdir(&out)?;
                        for m in ["fig", "tab", "report"] {
                            if old.join(m).is_dir() {
                                stage.mv(old.join(m), out.join(m))?;
                            }
                        }
                    }
                    if !out.join("raw").exists() {
                        stage.mkdir(&out.join("raw"))?;
                    }
                    stage.mv(old.join("code"), code)?;
                    check(
                        fs::read_dir(old)?.next().is_none(),
                        "归档中存在未识别的内容。",
                    )?;
                }
                _ => {
                    for (i, p) in paths.iter().enumerate() {
                        stage.mv(p, tmp.join(i.to_string()))?;
                    }
                }
            }
            if action == "delete_stage" {
                if let Some(paths) = self.data["leaves"][n]["evidence"].as_array_mut() {
                    let size = paths.len();
                    paths.retain(|v| {
                        !v.as_str().is_some_and(|s| {
                            paths_removed.iter().any(|p| Path::new(s).starts_with(p))
                        })
                    });
                    if size != paths.len() {
                        self.persist()?;
                    }
                }
            }
            if matches!(action, "delete" | "delete_archive")
                && self.data["leaves"]
                    .as_object_mut()
                    .unwrap()
                    .remove(n)
                    .is_some()
            {
                self.persist()?;
            }
            Ok(())
        })();
        stage.finish(result)?;
        let _ = self.activity(action, &format!("e:{n}"), get(a, "target"));
        Ok(json!({"action":action,"experiment":n,"target":a["target"]}))
    }
}
