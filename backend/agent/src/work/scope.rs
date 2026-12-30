//! The local client adds the verified binding to the signed RPC. Check it
//! again against the live registry before dispatching scoped writes.
use super::*;

fn formal_record(parts: &[&str]) -> bool {
    matches!(
        parts,
        ["outputs", _, "conclusion.md"] | ["outputs", _, "report", "conclusion.md"]
    )
}

impl Workspace {
    fn binding_for_write<'a>(&self, a: &'a V) -> R<Option<&'a str>> {
        if ["boundExperiment", "ceiling", "registration"]
            .iter()
            .all(|k| a.get(*k).is_none())
        {
            return Ok(None);
        }
        let bound = field(a, "boundExperiment")?;
        check(
            matches!(self.role, "full" | "experiment")
                && a["ceiling"].as_u64() == Some(self.head as u64)
                && a["registration"] == self.id
                && self.active.iter().any(|e| e == bound),
            "对话所属实验已冻结或授权已变化。",
        )?;
        Ok(Some(bound))
    }

    pub(crate) fn validate_target<'a>(&self, op: &str, a: &'a V) -> R<Option<&'a str>> {
        let bound = self.binding_for_write(a)?;
        if let Some(name) = bound {
            // Pruning does not interrupt a process already running. Keep the
            // owner's explicit stop action available.
            check(
                op == "stop_experiment" || self.data["leaves"][name]["verdict"] != "pruned",
                "实验已剪枝，请先核对当前裁决。",
            )?;
            let same = match op {
                "create_experiment" => false,
                "extend_layout" => {
                    matches!(get(a, "area"), "experiment" | "output") && a["name"] == name
                }
                "experiment_prepare" | "experiment_confirm" => {
                    a["action"] == "delete_stage" && a["experiment"] == name
                }
                "explore_leaf_save" => {
                    a["experiment"] == name
                        && ["included", "verdict", "rawIndex", "knowledge"]
                            .iter()
                            .all(|k| a.get(*k).is_none())
                }
                "explore_conclusion_save" => a["experiment"] == name,
                "ensure_layout" | "start_experiment" | "resume_experiment" | "stop_experiment" => {
                    a["experiment"] == name
                }
                "write_file" | "run_command" | "plot_figure" | "validate_figure" => {
                    get(a, "experiment").is_empty() || a["experiment"] == name
                }
                _ => false,
            };
            check(same, "请在对话绑定的实验中操作。")?;
        }
        Ok(bound)
    }

    // reviewedTarget is internal to the desktop's signed confirmation, never
    // a model-supplied write_file capability. A review covers one exact file.
    pub(super) fn write_scope(
        &self,
        a: &V,
        p: &Path,
        parts: &[&str],
        bound: Option<&str>,
    ) -> R<()> {
        check(!formal_record(parts), "正式结论请使用实验结论操作。")?;
        let target = match parts {
            ["experiments" | "outputs", owner, _, ..] => Some(*owner),
            _ => None,
        };
        if a.get("reviewedTarget").is_none() {
            return check(
                bound.is_none() || target == bound,
                "跨实验修改需由用户逐文件确认。",
            );
        }
        let owner = target.ok_or("请核对目标文件。")?;
        let allow = bound.is_some_and(|n| n != owner)
            && a["reviewedTarget"] == owner
            && a["id"] == self.id
            && a["planningEdition"] == self.head
            && self.head > 0
            && a["planningRevision"].is_string()
            && a["planningRevision"] == self.data["revision"]
            && self.active.iter().any(|n| n == owner)
            && self.data["leaves"][owner]["verdict"] != "pruned"
            && parts[2..]
                .iter()
                .all(|s| valid(s) && !s.starts_with('~') && !s.eq_ignore_ascii_case("raw"))
            && p.is_file()
            && p.metadata()?.len() <= 24 << 20;
        check(allow, "跨实验修改的授权、版本或文件范围已变化。")?;
        let bytes = fs::read(p)?;
        check(
            std::str::from_utf8(&bytes).is_ok()
                && !bytes.contains(&0)
                && !field(a, "content")?.contains('\0')
                && a["expectedRevision"] == tree::knowledge::digest(&bytes),
            "目标文件已变化或不是文本，请重新读取并提交审核。",
        )
    }
}

pub(super) fn removable(path: &str) -> bool {
    let parts = path.split('/').collect::<Vec<_>>();
    !formal_record(&parts)
        && !(matches!(&parts[..], ["outputs", _, "report"])
            && Path::new(path).join("conclusion.md").exists())
}

// This checks explicit workspace operands, including common redirections.
// Arbitrary user programs still run with the server account's OS privileges.
pub(super) fn explicit_operands(line: &str, bound: &str) -> bool {
    let cmd = line.trim();
    let read_only = matches!(
        cmd.split_whitespace().next(),
        Some("cat" | "ls" | "head" | "tail" | "wc" | "stat" | "du" | "file")
    ) && !cmd.contains(['>', '|', ';', '&', '\n', '$', '`', '(', ')']);
    if read_only {
        return true;
    }
    let shared = |arg: &str| {
        let p = Path::new(arg);
        let p = p.strip_prefix(".").unwrap_or(p);
        ["core", "configs", "models", "data"]
            .iter()
            .any(|s| p.starts_with(s))
    };
    if cmd
        .split('>')
        .skip(1)
        .filter_map(|s| s.split_whitespace().next())
        .any(shared)
    {
        return false;
    }
    for part in cmd.split([';', '|', '&', '\n']) {
        let mut words = part.split_whitespace();
        let Some(program) = words.next() else {
            continue;
        };
        let touch_shared = match program.rsplit('/').next().unwrap_or("") {
            "cp" | "install" | "rsync" => words.last().is_some_and(shared),
            "touch" | "mkdir" | "mv" | "ln" | "tee" | "chmod" | "truncate" | "patch" => {
                words.any(shared)
            }
            _ => false,
        };
        if touch_shared {
            return false;
        }
    }
    for root in ["experiments/", "outputs/"] {
        for (at, _) in line.match_indices(root) {
            if line[..at].ends_with(|c: char| c.is_alphanumeric() || "_-".contains(c)) {
                continue;
            }
            let rest = &line[at + root.len()..];
            let Some(rest) = rest.strip_prefix(bound) else {
                return false;
            };
            if !rest.is_empty()
                && !rest
                    .starts_with(|c: char| c == '/' || c.is_whitespace() || ",;|&<>)]".contains(c))
            {
                return false;
            }
            if let Some(file) = rest.strip_prefix('/') {
                let end = file
                    .split(|c: char| c.is_whitespace() || ",;|&<>)]".contains(c))
                    .next()
                    .unwrap_or_default();
                if end.split('/').any(|c| c == "..")
                    || root == "outputs/" && matches!(end, "conclusion.md" | "report/conclusion.md")
                {
                    return false;
                }
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scoped_steps_and_record_paths() {
        for cmd in [
            "python experiments/model.v2/run.py --out outputs/model.v2/report",
            "cat outputs/model.v1/conclusion.md",
            "python -m train --config configs/dev.yml > outputs/model.v2/task.log",
            "cp configs/dev.yml experiments/model.v2/task.yml",
            "python experiments/model.v2/other_experiments/train.py",
        ] {
            assert!(explicit_operands(cmd, "model.v2"), "{cmd}");
        }
        for cmd in [
            "echo change > outputs/model.v2/conclusion.md",
            "touch core/utils.py",
            "cp configs/dev.yml configs/train.yml",
            "echo abc > configs/bad",
            "python experiments/model.v23/run.py",
            "echo new >outputs/other/checkpoint",
            "mv experiments/model.v2/main.py experiments/other/new.py",
            "cd outputs/model.v2/../other && touch test",
        ] {
            assert!(!explicit_operands(cmd, "model.v2"), "{cmd}");
        }
        assert!(!literal_cleanup(
            "rm outputs/model.v2/report/conclusion.md",
            &["model.v2".into()]
        ));
    }

    #[test]
    fn signed_change_scope() -> R<()> {
        // Run with a disposable cwd. The agent treats cwd as the workspace.
        if std::env::var_os("KM_TEST_SCOPE_CHILD").is_none() {
            let dir = tempfile::tempdir()?;
            let result = Command::new(std::env::current_exe()?)
                .args(["--exact", "work::scope::tests::signed_change_scope"])
                .current_dir(dir.path())
                .env("KM_TEST_SCOPE_CHILD", dir.path().canonicalize()?)
                .status()?;
            assert!(result.success());
            return Ok(());
        }
        let root = std::env::current_dir()?;
        assert_eq!(
            Some(root.as_os_str()),
            std::env::var_os("KM_TEST_SCOPE_CHILD").as_deref()
        );
        assert_eq!(fs::read_dir(".")?.count(), 0);
        let mut w = Workspace {
            root,
            id: "test".into(),
            acl_dir: "acl".into(),
            data: json!({"revision":"r1","versions":[{"version":1}],"leaves":{}}),
            actor: "test".into(),
            role: "experiment",
            head: 1,
            active: vec!["a".into(), "b".into()],
            past: HashMap::new(),
            archived: vec![],
        };
        for key in ["a", "b"] {
            w.work("ensure_layout", &json!({"experiment":key}))?;
        }
        let req = json!({"boundExperiment":"a","registration":"test","ceiling":1,"experiment":"a","path":"experiments/a/test.py","content":"v1"});
        let update = |v: &V, k: &str, x: V| {
            let mut data = v.clone();
            data[k] = x;
            data
        };
        w.work("write_file", &req)?;
        let other = update(&req, "experiment", json!("b"));
        for op in [
            "ensure_layout",
            "create_experiment",
            "start_experiment",
            "resume_experiment",
            "stop_experiment",
            "run_command",
            "plot_figure",
            "validate_figure",
            "explore_leaf_save",
            "explore_conclusion_save",
        ] {
            assert!(w.validate_target(op, &other).is_err(), "{op}");
        }
        let sub = update(&req, "action", json!("delete_stage"));
        assert!(w.validate_target("experiment_confirm", &sub).is_ok());
        assert!(w
            .validate_target(
                "experiment_confirm",
                &update(&sub, "experiment", json!("b"))
            )
            .is_err());
        assert!(w
            .validate_target(
                "experiment_confirm",
                &update(&sub, "action", json!("archive"))
            )
            .is_err());
        let ext = update(&update(&req, "area", json!("output")), "name", json!("a"));
        assert!(w.validate_target("extend_layout", &ext).is_ok());
        assert!(w
            .validate_target("extend_layout", &update(&ext, "name", json!("b")))
            .is_err());
        for key in ["ceiling", "boundExperiment", "registration"] {
            let mut malformed = req.clone();
            malformed.as_object_mut().unwrap().remove(key);
            assert!(w.work("write_file", &malformed).is_err());
        }
        for path in [
            "core/utils.py",
            "outputs/a/conclusion.md",
            "outputs/a/report/conclusion.md",
            "experiments/b/main.py",
            "outputs/b/report.txt",
            "experiments/a/../b/run.py",
        ] {
            assert!(
                w.work("write_file", &update(&req, "path", json!(path)))
                    .is_err(),
                "{path}"
            );
            assert!(!Path::new(path).exists(), "{path}");
        }
        let target = "experiments/b/main.py";
        fs::write(target, "original")?;
        let mut approved = update(&req, "path", json!(target));
        let digest = w.files("read_file", &approved)?["revision"].clone();
        assert_eq!(digest, tree::knowledge::digest(b"original"));
        approved["id"] = json!("test");
        approved["planningEdition"] = json!(1);
        approved["planningRevision"] = json!("r1");
        approved["reviewedTarget"] = json!("b");
        approved["expectedRevision"] = digest;
        for (k, v) in [
            ("ceiling", json!(2)),
            ("registration", json!("another")),
            ("reviewedTarget", json!("a")),
            ("expectedRevision", json!("invalid")),
            ("planningRevision", json!("r2")),
            ("planningEdition", json!(2)),
        ] {
            assert!(
                w.work("write_file", &update(&approved, k, v)).is_err(),
                "{k}"
            );
            assert_eq!(fs::read_to_string(target)?, "original");
        }
        w.data["leaves"]["a"]["verdict"] = json!("pruned");
        assert!(w.validate_target("stop_experiment", &req).is_ok());
        assert!(w.validate_target("start_experiment", &req).is_err());
        w.data["leaves"]["a"]["verdict"] = json!("active");
        w.data["leaves"]["b"]["verdict"] = json!("pruned");
        assert!(w.work("write_file", &approved).is_err());
        w.data["leaves"]["b"]["verdict"] = json!("active");
        w.work("write_file", &approved)?;
        assert_eq!(fs::read_to_string(target)?, "v1");
        assert!(w.work("write_file", &approved).is_err());
        Ok(())
    }
}
