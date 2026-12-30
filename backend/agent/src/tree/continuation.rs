//! A continuation creates independent directories under a fresh storage key.
//! A display label is never used to resolve paths, jobs or native conversations.
use super::*;
#[path = "progress.rs"]
mod progress;
use crate::lifecycle::{valid_exp, Stage};
use std::collections::BTreeMap;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

fn model(rel: &Path) -> bool {
    rel.components().any(|c| {
        let s = c.as_os_str().to_string_lossy().to_lowercase();
        matches!(
            s.as_str(),
            "models" | "model" | "checkpoints" | "checkpoint" | "weights" | "ckpt"
        ) || s.starts_with("checkpoint-")
    }) || matches!(
        rel.extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "pt" | "pth"
            | "ckpt"
            | "safetensors"
            | "onnx"
            | "gguf"
            | "h5"
            | "keras"
            | "bin"
            | "pkl"
            | "joblib"
            | "weights"
    )
}

fn fingerprint(m: &fs::Metadata) -> [u64; 7] {
    [
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime() as u64,
        m.mtime_nsec() as u64,
        m.ctime() as u64,
        m.ctime_nsec() as u64,
    ]
}

type Manifest = BTreeMap<PathBuf, [u64; 7]>;
fn inventory(
    root: &Path,
    rel: &Path,
    output: bool,
    plan: &V,
    selected: &HashSet<&str>,
    files: &mut Manifest,
) -> R<()> {
    for entry in fs::read_dir(safe(root.join(rel))?)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let name = entry.file_name();
        let name = name.to_str().ok_or("文件名无法识别。")?;
        let lower = fold(name);
        if !valid(name)
            || name.starts_with('~')
            || matches!(
                lower.as_str(),
                "raw" | "venv" | "node_modules" | "__pycache__" | "target" | "dist" | "build"
            )
        {
            continue;
        }
        let path = rel.join(name);
        if !output && matches!(lower.as_str(), "outputs" | "results" | "data" | "datasets") {
            continue;
        }
        if output
            && (path == Path::new("conclusion.md") || path == Path::new("report/conclusion.md"))
        {
            continue;
        }
        if kind.is_dir() {
            if !output || plan["models"] == true || !model(&path) {
                inventory(root, &path, output, plan, selected, files)?;
            }
            continue;
        }
        if !kind.is_file() || entry.metadata()?.nlink() != 1 {
            continue;
        }
        let explicit = !output && selected.contains(path.to_str().unwrap());
        let ext = lower.rsplit_once('.').map(|(_, x)| x).unwrap_or("");
        // A model package often holds Python implementation files beside its weights.
        let source = "py pyi r m jl sh bash ps1 c cc cpp h hpp cu cuh rs go java js ts lua scala ipynb sql zig swift tsx jsx rmd qmd tex"
            .split_whitespace().any(|s|s==ext);
        let config = matches!(
            ext,
            "yaml" | "yml" | "json" | "toml" | "ini" | "cfg" | "conf" | "xml" | "gradle" | "lock"
        ) || matches!(
            lower.as_str(),
            "makefile"
                | "dockerfile"
                | "cmakelists.txt"
                | "requirements.txt"
                | "go.mod"
                | "go.sum"
                | "justfile"
        );
        let include = if model(&path) && (output || !source) {
            plan["models"] == true || explicit && config
        } else if output {
            plan["outputs"] == true
        } else if !selected.is_empty() {
            explicit
        } else {
            plan["code"] == true && (source || config)
        };
        if include {
            files.insert(path, fingerprint(&entry.metadata()?));
        }
    }
    Ok(())
}

fn manifest(src: &Path, output: bool, plan: &V) -> R<Manifest> {
    let mut selected = HashSet::new();
    if !output {
        for name in list(&plan["sources"]) {
            let name = name.as_str().ok_or("无效的源码路径。")?;
            check(
                plan["code"] == true && name.split('/').all(valid) && selected.insert(name),
                "请核对源码路径。",
            )?;
        }
    }
    let mut files = Manifest::new();
    if (plan["models"] == true || plan[if output { "outputs" } else { "code" }] == true)
        && src.try_exists()?
    {
        inventory(src, Path::new(""), output, plan, &selected, &mut files)?;
    }
    check(
        selected
            .iter()
            .all(|name| files.contains_key(Path::new(name))),
        "所选文件不存在或属于排除范围。",
    )?;
    Ok(files)
}

fn copy(src: &Path, dst: &Path, output: bool, files: &Manifest) -> R<()> {
    fs::create_dir(dst)?;
    for (rel, stamp) in files {
        let from = safe(src.join(rel))?;
        let to = dst.join(rel);
        fs::create_dir_all(to.parent().unwrap())?;
        let mut input = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(from)?;
        let metadata = input.metadata()?;
        check(
            metadata.is_file() && metadata.nlink() == 1 && fingerprint(&metadata) == *stamp,
            "源文件已变化，请重试。",
        )?;
        let mut out = File::create_new(&to)?;
        if !output
            && rel
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("ipynb"))
        {
            let mut book: V = serde_json::from_reader(&mut input)?;
            for cell in book["cells"].as_array_mut().ok_or("无法解析笔记本。")? {
                cell.as_object_mut()
                    .ok_or("无法解析笔记本。")?
                    .remove("attachments");
                if cell["cell_type"] == "code" {
                    cell["outputs"] = json!([]);
                    cell["execution_count"] = V::Null;
                }
            }
            serde_json::to_writer(&mut out, &book)?;
        } else {
            io::copy(&mut input, &mut out)?;
        }
        check(
            fingerprint(&input.metadata()?) == *stamp,
            "复制期间源文件已变化，请重试。",
        )?;
        use std::os::unix::fs::PermissionsExt;
        if !output && metadata.mode() & 0o111 != 0 {
            out.set_permissions(fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

impl Workspace {
    // Bind the signed review to source identity, membership, selected files and
    // destination availability. Recompute under the workspace write lock.
    pub(super) fn continuation_scope(&self, p: &V) -> R<V> {
        let plans = p["continuations"].as_array().ok_or("请核对延续实验。")?;
        let advancing = p["action"] == "publish";
        check(
            self.head > 0 && (advancing || p["action"] == "inherit" && plans.len() == 1),
            "请选择有效的来源版本。",
        )?;
        let mut seen = HashSet::new();
        let next = self.head + usize::from(advancing);
        let mut guard = json!({});
        let mut targets = HashSet::new();
        for plan in plans {
            let n = field(plan, "experiment")?;
            let v = version(plan, 0)?;
            let target = field(plan, "target")?;
            let label = field(plan, "label")?;
            let progress = plan["relation"] == "progress";
            check(
                plan.get("relation").is_none() || progress || plan["relation"] == "continuation",
                "未知的实验关系。",
            )?;
            if progress {
                check(
                    !advancing
                        && plan["history"] == false
                        && plan["references"] == true
                        && plan["purpose"] == false
                        && plan["environment"].is_boolean(),
                    "请核对推进范围。",
                )?;
                clean(&plan["hypothesis"], TEXT_BYTES)?;
                clean(&plan["basis"], TEXT_BYTES)?;
            }
            check(
                valid(n)
                    && v > 0
                    && if advancing {
                        v == self.head
                            && version(p, 0)? == v + 1
                            && self.active.iter().any(|s| s == n)
                    } else {
                        v == version(p, 0)?
                            && p["target"] == target
                            && p["experiment"] == n
                            && if progress {
                                v == self.head && self.active.iter().any(|s| s == n)
                            } else {
                                v < self.head
                                    && self.edition_members(v).contains(&n)
                                    && !list(&self.data["versions"][v - 1]["archived"])
                                        .any(|s| s == n)
                            }
                    },
                "实验不存在、已归档或所属版本已变化。",
            )?;
            check(
                valid_exp(target)
                    && valid_exp(label)
                    && (target == label || target == format!("{label}--KM{next}"))
                    && seen.insert(fold(label))
                    && targets.insert(fold(target))
                    && (advancing
                        || !self.active.iter().chain(&self.archived).any(|key| {
                            let display = get(&self.data["leaves"][key], "displayName");
                            fold(if display.is_empty() { key } else { display }) == fold(label)
                        }))
                    && !self.past.contains_key(&fold(target))
                    && self.data["leaves"].get(target).is_none()
                    && !self
                        .active
                        .iter()
                        .chain(&self.archived)
                        .any(|s| fold(s) == fold(target)),
                "目标实验名无效或已使用，请指定其他名称。",
            )?;
            for base in ["experiments", "outputs", ".archive"] {
                check(
                    !safe(Path::new(base).join(target))?.try_exists()?,
                    "目标目录已存在。",
                )?;
            }
            for key in [
                "purpose",
                "history",
                "references",
                "outputs",
                "models",
                "code",
            ] {
                check(plan[key].is_boolean(), "请核对延续范围。")?;
            }
            check(
                plan.get("sources").is_none_or(V::is_array),
                "无效的文件选择。",
            )?;
            let code = safe(format!("experiments/{n}"))?;
            let out = safe(format!("outputs/{n}"))?;
            check(code.is_dir(), "来源实验目录不存在。")?;
            if plan["promoteEmpty"] == true {
                check(
                    progress
                        && valid_exp(n)
                        && target == label
                        && plan["code"] == false
                        && plan["outputs"] == false
                        && plan["models"] == false
                        && !matches!(
                            fold(target).as_str(),
                            "fig" | "tab" | "report" | "raw" | "venv" | "node_modules"
                        ),
                    "仅可将同名空子目录推进为独立实验，不可同时复制上游文件。",
                )?;
                let paths = [safe(code.join(target))?, safe(out.join(target))?];
                for path in &paths {
                    check(
                        path.is_dir() && fs::read_dir(path)?.next().is_none(),
                        "请核对同名子实验，代码及输出目录必须同时存在且为空。",
                    )?;
                }
                crate::lifecycle::idle(&paths)?;
            }
            let files = manifest(&code, false, plan)?;
            let results = manifest(&out, true, plan)?;
            let identity = knowledge::identity(&self.id, n);
            check(
                self.data["leaves"][n]
                    .get("experimentId")
                    .is_none_or(|id| id == &identity),
                "来源实验身份已变化，请核对实验目录。",
            )?;
            let hash = knowledge::digest(&serde_json::to_vec(&(
                &files,
                &results,
                &self.data["leaves"][n],
                identity,
            ))?);
            let revision = if plan["references"] == true {
                Some(knowledge::digest(&self.progress_source(n)?))
            } else {
                None
            };
            guard[target] = json!({"selection":hash,"sourceRevision":revision});
        }
        Ok(guard)
    }

    pub(super) fn continue_experiments(&mut self, p: &V, stage: &mut Stage) -> R<()> {
        let guard = self.continuation_scope(p)?;
        check(
            guard == p["publicationScope"]["continuations"],
            "延续范围已变化，请重新核对。",
        )?;
        let mut prepared = vec![];
        for (i, plan) in list(&p["continuations"]).enumerate() {
            let n = field(plan, "experiment")?;
            let target = field(plan, "target")?;
            let code = safe(format!("experiments/{n}"))?;
            let out = safe(format!("outputs/{n}"))?;
            let dir = stage.path.join(format!("continuation-{i}"));
            fs::create_dir(&dir)?;
            copy(
                &code,
                &dir.join("code"),
                false,
                &manifest(&code, false, plan)?,
            )?;
            copy(&out, &dir.join("out"), true, &manifest(&out, true, plan)?)?;
            let source = self.leaf(n)?;
            let mut leaf = json!({"verdict":"active","included":false,"evidence":[],
                "displayName":plan["label"],"continuedFrom":source["experimentId"],
                "lineageId":source.get("lineageId").unwrap_or(&source["experimentId"]),
                "continuation":{"source":n,"version":version(plan,0)?,"history":plan["history"],"references":plan["references"]},
                "hypothesis":if plan["purpose"]==true {get(&source,"hypothesis")}else{""}});
            let progress = plan["relation"] == "progress";
            leaf["continuation"]["relation"] =
                json!(if progress { "progress" } else { "continuation" });
            if progress {
                leaf["hypothesis"] = json!(clean(&plan["hypothesis"], TEXT_BYTES)?);
                leaf["continuation"]["basis"] = json!(clean(&plan["basis"], TEXT_BYTES)?);
                leaf["continuation"]["environment"] = plan["environment"].clone();
            }
            if plan["references"] == true {
                let revision = field(&guard[target], "sourceRevision")?;
                let bytes = self.progress_source(n)?;
                check(
                    knowledge::digest(&bytes) == revision,
                    "推进依据已变化，请重新核对。",
                )?;
                let snapshots = safe(".explore/.upstream")?;
                if !snapshots.try_exists()? {
                    stage.mkdir(&snapshots)?;
                }
                let target = safe(snapshots.join(format!("{revision}.json")))?;
                if target.try_exists()? {
                    check(fs::read(&target)? == bytes, "上游快照已变化。")?;
                } else {
                    let tmp = dir.join("basis.json");
                    write(&tmp, &bytes)?;
                    stage.mv(tmp, target)?;
                }
                leaf["continuation"]["sourceRevision"] = json!(revision);
            }
            leaf["version"] = json!(self.data["versions"].as_array().unwrap().len());
            prepared.push((dir, target, leaf,plan["promoteEmpty"]==true));
        }
        check(
            guard == self.continuation_scope(p)?,
            "源文件在复制期间变化，请重新核对。",
        )?;
        let outputs = safe("outputs")?;
        if !outputs.try_exists()? {
            stage.mkdir(&outputs)?;
        }
        for (dir, target, mut leaf, promote) in prepared {
            if promote {
                let parent = field(&leaf["continuation"], "source")?;
                for base in ["experiments", "outputs"] {
                    let src = safe(Path::new(base).join(parent).join(target))?;
                    let dest = safe(Path::new(base).join(target))?;
                    stage.mv(&src, &dest)?;
                    check(
                        !dest.is_symlink() && fs::read_dir(&dest)?.next().is_none(),
                        "子目录已变化，已取消推进。",
                    )?;
                }
            } else {
                stage.mv(dir.join("code"), format!("experiments/{target}"))?;
                stage.mv(dir.join("out"), outputs.join(target))?;
            }
            // Pin the ID even for a new experiment without saved metadata.
            // Lifecycle operations then have an identity to follow on rename.
            if leaf["continuation"]["relation"] == "progress" {
                let parent = field(&leaf["continuation"], "source")?;
                self.data["leaves"][parent]["experimentId"] = leaf["continuedFrom"].clone();
            }
            leaf["experimentId"] = json!(knowledge::identity(&self.id, target));
            self.data["leaves"][target] = leaf;
        }
        Ok(())
    }
}
