use super::*;
pub fn valid_exp(n: &str) -> bool {
    valid(n)
        && n.len() <= 255
        && !matches!(
            fold(n).as_str(),
            "__pycache__" | "node_modules" | "venv" | "raw"
        )
        && !n.ends_with([' ', '.'])
        && !n.starts_with(' ')
        && n.chars()
            .all(|c| c.is_alphanumeric() || "_ .-+()[]".contains(c))
}
pub fn idle(paths: &[PathBuf]) -> R<()> {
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
            // An idle interactive shell can keep its cwd after a rename.
            // Do not infer file use from command line strings.
            if let Ok(cwd) = fs::read_link(p.join("cwd")) {
                let cmd = fs::read(p.join("cmdline")).unwrap_or_default();
                let args = cmd
                    .split(|b| *b == 0)
                    .filter(|a| !a.is_empty())
                    .collect::<Vec<_>>();
                let shell = args.first().is_some_and(|a| {
                    matches!(
                        a.rsplit(|b| *b == b'/').next().unwrap_or_default(),
                        b"sh"
                            | b"bash"
                            | b"zsh"
                            | b"fish"
                            | b"dash"
                            | b"-sh"
                            | b"-bash"
                            | b"-zsh"
                            | b"-fish"
                    )
                });
                if !shell
                    || args
                        .iter()
                        .skip(1)
                        .any(|a| !matches!(*a, b"-l" | b"-i" | b"--login"))
                {
                    free(&cwd)?;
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
        m.is_symlink() || m.is_dir() || m.is_file(),
        "实验路径包含特殊文件。",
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
// Recycled experiments are not members of an edition. A separate key lets
// the user reuse an experiment name without overwriting its previous contents.
fn recycled_record(dir: &Path, id: &str) -> R<V> {
    check(
        id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()),
        "回收记录无效。",
    )?;
    let item = read(safe(dir.join(id).join("record.json"))?)?;
    check(
        item["recycleId"] == id
            && valid_exp(field(&item, "experiment")?)
            && item["archived"].is_boolean()
            && item["version"].is_u64()
            && (item["leaf"].is_object() || item["leaf"].is_null()),
        "回收记录异常。",
    )?;
    Ok(item)
}
fn recycled_items(dir: &Path) -> R<Vec<V>> {
    let mut result = vec![];
    if !dir.is_dir() {
        return Ok(result);
    }
    for item in fs::read_dir(dir)?.flatten() {
        if let Ok(mut record) = recycled_record(dir, &item.file_name().to_string_lossy()) {
            record.as_object_mut().unwrap().remove("leaf");
            result.push(record);
        }
    }
    result.sort_by(|a, b| get(b, "recycleId").cmp(get(a, "recycleId")));
    Ok(result)
}
fn remap_leaf(leaf: &mut V, from: &str, to: &str) {
    if leaf.get("displayName").is_some() {
        leaf["displayName"] = json!(to);
    }
    if let Some(paths) = leaf["evidence"].as_array_mut() {
        for value in paths {
            if let Some(relative) = value
                .as_str()
                .and_then(|p| p.strip_prefix(&format!("outputs/{from}/")))
            {
                *value = json!(format!("outputs/{to}/{relative}"));
            }
        }
    }
}
impl Workspace {
    // Resolve links by the original identity, not a possibly reused folder
    // name. This also repairs an absent child restored after a parent rename.
    fn relink_progress(&mut self) {
        let Some(rows) = self.data["leaves"].as_object_mut() else { return };
        let ids: HashMap<String, String> = rows.iter()
            .filter(|(n, _)| !self.past.contains_key(&fold(n)))
            .filter_map(|(n, row)| Some((row["experimentId"].as_str()?.to_owned(), n.clone())))
            .collect();
        for (n, row) in rows {
            if !self.past.contains_key(&fold(n))
                && row["continuation"]["version"] == self.head
                && row["continuation"]["relation"] == "progress"
            {
                if let Some(parent) = ids.get(get(row,"continuedFrom")) {
                    row["continuation"]["source"] = json!(parent);
                }
            }
        }
    }
    fn recycle_experiment(&mut self, op: &str, a: &V, dir: &Path) -> R<V> {
        let n = field(a, "experiment")?;
        let action = field(a, "action")?;
        let recovering = action == "recover";
        let in_bin = recovering || action == "delete_recycled";
        let dest = if recovering {
            a["target"].as_str().unwrap_or(n)
        } else {
            n
        };
        check(
            (recovering || a.get("target").is_none()) && valid_exp(dest),
            "无效的回收目标。",
        )?;
        let mut entry = V::Null;
        let mut paths = vec![];
        if in_bin {
            let id = field(a, "recycleId")?;
            entry = recycled_record(dir, id)?;
            check(entry["experiment"] == n, "回收记录与实验名称不符。")?;
            paths.push(safe(dir.join(id))?);
            if recovering {
                check(
                    !self.past.contains_key(&fold(dest))
                        && !self
                            .active
                            .iter()
                            .chain(&self.archived)
                            .any(|name| fold(name) == fold(dest))
                        && self.data["leaves"].get(dest).is_none(),
                    "名称已被使用，请指定新的恢复名称。",
                )?;
                for base in ["experiments", "outputs", ".archive"] {
                    check(
                        !safe(Path::new(base).join(dest))?.try_exists()?,
                        "目标已存在，请指定新的恢复名称。",
                    )?;
                }
                if entry["archived"] == true {
                    check(
                        safe(paths[0].join("archive"))?.is_dir(),
                        "回收的归档目录缺失。",
                    )?;
                } else {
                    check(
                        safe(paths[0].join("code"))?.is_dir()
                            && safe(paths[0].join("outputs"))?.is_dir(),
                        "回收目录不完整。",
                    )?;
                }
            }
        } else if action == "recycle_archive" {
            check(
                self.archived.iter().any(|name| name == n)
                    && !self.active.iter().any(|name| name == n),
                "归档已变化。",
            )?;
            paths.push(safe(Path::new(".archive").join(n))?);
        } else {
            check(
                action == "recycle"
                    && self.active.iter().any(|name| name == n)
                    && !self.archived.iter().any(|name| name == n),
                "实验已变化。",
            )?;
            check(!self.running_in(n), "实验有活动任务，请先核对监控。")?;
            paths.push(safe(Path::new("experiments").join(n))?);
            let out = safe(Path::new("outputs").join(n))?;
            if out.try_exists()? {
                paths.push(out);
            }
        }
        idle(&paths)?;
        let mut revision = vec![json!([n, self.head, self.data["revision"]])];
        for path in &paths {
            check(path.is_dir(), "回收目录异常。")?;
            snapshot(path, &mut revision)?;
        }
        if op == "experiment_prepare" {
            return Ok(json!({"revision":revision}));
        }
        check(
            a["revision"] == json!(revision),
            "回收内容或主线已变化，请重新确认。",
        )?;
        fs::create_dir_all(dir)?;
        let mut stage = Stage::new(Path::new(".archive"))?;
        let tmp = stage.path.join("item");
        let result = (|| -> R<()> {
            fs::write(stage.path.join("scope.json"), json!([n, dest]).to_string())?;
            if in_bin {
                stage.mv(&paths[0], &tmp)?;
                if recovering {
                    if entry["archived"] == true {
                        stage.mv(tmp.join("archive"), Path::new(".archive").join(dest))?;
                    } else {
                        fs::create_dir_all("experiments")?;
                        fs::create_dir_all("outputs")?;
                        stage.mv(tmp.join("code"), Path::new("experiments").join(dest))?;
                        stage.mv(tmp.join("outputs"), Path::new("outputs").join(dest))?;
                    }
                    check(
                        fs::read_dir(&tmp)?.count() == 1 && tmp.join("record.json").is_file(),
                        "回收区有额外文件，已取消恢复。",
                    )?;
                    if let Some(mut leaf) = entry.get("leaf").filter(|v| v.is_object()).cloned() {
                        if n != dest {
                            remap_leaf(&mut leaf, n, dest);
                        }
                        if entry["version"] != self.head || n != dest {
                            leaf["included"] = json!(false);
                        }
                        self.data["leaves"][dest] = leaf;
                        self.relink_progress();
                        self.persist()?;
                    }
                }
            } else {
                let id = format!(
                    "{:032x}",
                    SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
                );
                fs::create_dir(&tmp)?;
                let leaf = self.data["leaves"]
                    .as_object_mut()
                    .ok_or("Invalid leaves")?
                    .remove(n);
                entry = json!({"experiment":n,"recycleId":id,"archived":action=="recycle_archive",
                    "timestamp":now(),"version":self.head,"leaf":leaf});
                write(&tmp.join("record.json"), &serde_json::to_vec(&entry)?)?;
                if action == "recycle_archive" {
                    stage.mv(&paths[0], tmp.join("archive"))?;
                } else {
                    stage.mv(&paths[0], tmp.join("code"))?;
                    if let Some(out) = paths.get(1) {
                        stage.mv(out, tmp.join("outputs"))?;
                    } else {
                        fs::create_dir(tmp.join("outputs"))?;
                    }
                }
                stage.mv(&tmp, dir.join(id))?;
                if leaf.is_some() {
                    self.persist()?;
                }
            }
            Ok(())
        })();
        stage.finish(result)?;
        let _ = self.activity(action, &format!("e:{n}"), get(a, "target"));
        Ok(
            json!({"action":action,"experiment":n,"target":a["target"],"recycleId":entry["recycleId"],"archived":entry["archived"]}),
        )
    }

    pub fn lifecycle(&mut self, op: &str, a: &V) -> R<V> {
        let archive = safe(".archive")?;
        let pending = archive.is_dir()
            && fs::read_dir(&archive)?
                .flatten()
                .any(|e| e.file_name().to_string_lossy().starts_with(".pending-"));
        if op == "archive_list" {
            let recycled = recycled_items(&safe(archive.join(".recycle"))?)?;
            return Ok(json!({"archives":self.archived,"pending":pending,"recycled":recycled}));
        }
        let n = field(a, "experiment")?;
        let action = field(a, "action")?;
        let dest = if matches!(action, "restore" | "recover") {
            a["target"].as_str().unwrap_or(n)
        } else {
            n
        };
        let mut blocked = false;
        if pending {
            for e in fs::read_dir(&archive)? {
                let e = e?;
                if !e.file_name().to_string_lossy().starts_with(".pending-") {
                    continue;
                }
                // Legacy transactions have no scope. Preserve them for manual recovery.
                if e.file_type()?.is_dir() {
                    if let Ok(marker) = safe(e.path().join("scope.json")).and_then(read) {
                        blocked |=
                            list(&marker).any(|v| v == n || v == dest || v == get(a, "target"));
                    }
                }
            }
        }
        if matches!(
            action,
            "recycle" | "recycle_archive" | "recover" | "delete_recycled"
        ) {
            check(valid_exp(n) && !blocked, "请核对回收实验及未完成的操作。")?;
            return self.recycle_experiment(op, a, &safe(archive.join(".recycle"))?);
        }
        check(
            valid_exp(n) && !self.past.contains_key(&fold(n)) && !blocked,
            "请核对实验归属或未完成的整理。",
        )?;
        check(
            valid_exp(dest) && !self.past.contains_key(&fold(dest)),
            "无效的恢复名称。",
        )?;
        let code = safe(format!("experiments/{dest}"))?;
        let out = safe(format!("outputs/{dest}"))?;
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
                    && child != "__pycache__"
                    && !child.starts_with('~')
                    && !child.ends_with([' ', '.'])
                    && !child.contains(':')
                    && !matches!(child, "node_modules" | "venv")
                    && !child.eq_ignore_ascii_case("raw"),
                "请指定一级子实验。",
            )?;
            check(
                !child.eq_ignore_ascii_case("report") || !out.join(child).join("conclusion.md").exists(),
                "正式实验结论仍位于该目录内，无法删除。",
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
            if action == "rename" || action == "restore" && dest != n {
                let new = field(a, "target")?;
                check(
                    valid_exp(new)
                        && !self.past.contains_key(&fold(new))
                        && !self
                            .active
                            .iter()
                            .chain(&self.archived)
                            .any(|v| v != n && fold(v) == fold(new))
                        && self.data["leaves"].get(new).is_none(),
                    "新实验名无效或已被使用。",
                )?;
                for base in ["experiments", "outputs", ".archive"] {
                    check(
                        !safe(Path::new(base).join(new))?.try_exists()?,
                        "目标已存在。",
                    )?;
                }
            } else {
                check(
                    (a.get("target").is_none() || action == "restore" && dest == n)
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
        if matches!(action, "archive" | "rename" | "delete") {
            check(!self.running_in(n), "实验有活动任务，请先核对监控。")?;
        }
        idle(&paths)?;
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
            fs::write(tmp.join("scope.json"), json!([n, a["target"]]).to_string())?;
            match action {
                "rename" => {
                    let new = field(a, "target")?;
                    stage.mv(&code, Path::new("experiments").join(new))?;
                    if out.exists() {
                        stage.mv(&out, Path::new("outputs").join(new))?;
                    }
                }
                "archive" => {
                    let bundle = tmp.join("bundle");
                    fs::create_dir(&bundle)?;
                    stage.mv(&code, bundle.join("code"))?;
                    if out.exists() {
                        stage.mv(&out, bundle.join("outputs"))?;
                    } else {
                        fs::create_dir(bundle.join("outputs"))?;
                    }
                    stage.mv(bundle, &saved)?;
                }
                "restore" => {
                    fs::create_dir_all("experiments")?;
                    fs::create_dir_all("outputs")?;
                    let modern = safe(saved.join("outputs"))?.is_dir();
                    check(safe(saved.join("code"))?.is_dir(), "归档代码目录异常。")?;
                    if !modern {
                        for dir in ["fig", "tab", "report"] {
                            safe(saved.join(dir))?;
                        }
                    }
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
                    if !out.join("raw").is_symlink() && !out.join("raw").exists() {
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
            if action == "rename" || action == "restore" && dest != n {
                let new = field(a, "target")?;
                if let Some(mut leaf) = self.data["leaves"].as_object_mut().unwrap().remove(n) {
                    remap_leaf(&mut leaf, n, new);
                    self.data["leaves"][new] = leaf;
                    self.relink_progress();
                    self.persist()?;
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

#[cfg(test)]
mod recycle_tests {
    use super::*;
    fn apply(w: &mut Workspace, mut a: V) -> R<V> {
        a["revision"] = w.lifecycle("experiment_prepare", &a)?["revision"].take();
        let result = w.lifecycle("experiment_confirm", &a)?;
        w.active = names("experiments")?;
        w.archived = names(".archive")?;
        Ok(result)
    }
    #[test]
    fn recycle_roundtrip() -> R<()> {
        const ENV: &str = "KUROMIMI_TEST_RECYCLE_CHILD";
        if std::env::var_os(ENV).is_none() {
            let dir = tempfile::tempdir()?;
            let status = Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "lifecycle::recycle_tests::recycle_roundtrip",
                    "--nocapture",
                ])
                .env(ENV, dir.path().canonicalize()?)
                .current_dir(dir.path())
                .status()?;
            assert!(status.success());
            return Ok(());
        }
        let root = std::env::current_dir()?;
        assert_eq!(Some(root.as_os_str()), std::env::var_os(ENV).as_deref());
        assert_eq!(fs::read_dir(".")?.count(), 0);
        let mut w = Workspace {
            root: root.clone(),
            id: "test".into(),
            actor: "test".into(),
            role: "full",
            head: 0,
            data: json!({"versions":[],"leaves":{"sample":{"hypothesis":"retained","evidence":["outputs/sample/one.csv"]}},"goal":"","revision":"init"}),
            acl_dir: root.join("acl"),
            active: vec!["sample".into()],
            past: HashMap::new(),
            archived: vec![],
        };
        fs::create_dir_all("experiments/sample")?;
        fs::create_dir_all("outputs/sample/raw")?;
        fs::write("outputs/sample/raw/a", "original")?;
        let args = json!({"action":"recycle","experiment":"sample"});
        let first = apply(&mut w, args.clone())?;
        let listing = w.lifecycle("archive_list", &json!({}))?;
        assert_eq!(listing["archives"], json!([]));
        assert_eq!(listing["recycled"][0]["recycleId"], first["recycleId"]);
        assert!(w.data["leaves"].get("sample").is_none());
        fs::create_dir_all("experiments/sample")?;
        fs::create_dir_all("outputs/sample/raw")?;
        fs::write("outputs/sample/raw/a", "second")?;
        w.active = names("experiments")?;
        let mut recover =
            json!({"action":"recover","experiment":"sample","recycleId":first["recycleId"]});
        assert!(w.lifecycle("experiment_prepare", &recover).is_err());
        let second = apply(&mut w, args)?;
        recover["target"] = json!("restored");
        apply(&mut w, recover)?;
        assert_eq!(fs::read_to_string("outputs/restored/raw/a")?, "original");
        assert_eq!(w.data["leaves"]["restored"]["hypothesis"], "retained");
        assert_eq!(
            w.data["leaves"]["restored"]["evidence"][0],
            "outputs/restored/one.csv"
        );
        assert!(w.lifecycle("experiment_prepare",&json!({"action":"delete_recycled","experiment":"restored","recycleId":second["recycleId"]})).is_err());
        apply(
            &mut w,
            json!({"action":"delete_recycled","experiment":"sample","recycleId":second["recycleId"]}),
        )?;
        assert_eq!(fs::read_to_string("outputs/restored/raw/a")?, "original");
        apply(&mut w, json!({"action":"archive","experiment":"restored"}))?;
        let archived = apply(
            &mut w,
            json!({"action":"recycle_archive","experiment":"restored"}),
        )?;
        assert!(w.archived.is_empty());
        apply(
            &mut w,
            json!({"action":"recover","experiment":"restored","recycleId":archived["recycleId"]}),
        )?;
        assert_eq!(w.archived, ["restored"]);
        assert_eq!(
            fs::read_to_string(".archive/restored/outputs/raw/a")?,
            "original"
        );
        Ok(())
    }
}
