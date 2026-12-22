// Derive every route again under the workspace lock, including undo.
use super::*;
fn stamp(p: &Path) -> R<V> {
    let m = fs::symlink_metadata(safe(p)?)?;
    check(m.is_file() && m.nlink() == 1, "只支持独立普通文件。")?;
    Ok(json!([
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime() * 1000000000 + m.mtime_nsec(),
        m.ctime() * 1000000000 + m.ctime_nsec()
    ]))
}
fn route(path: &Path, exp: &str) -> Option<PathBuf> {
    let name = path.file_name()?.to_str()?;
    let lower = name.to_lowercase();
    let ext = lower.rsplit_once('.')?.1;
    let figure = matches!(ext, "png" | "jpg" | "jpeg" | "pdf" | "svg" | "webp");
    let code = path.starts_with("experiments");
    let mut dst = Path::new("outputs").join(exp);
    let mut raw = false;
    for part in path.parent()?.iter().skip(2) {
        if part.eq_ignore_ascii_case("raw") {
            raw = true;
        } else {
            dst.push(part);
        }
    }
    if !raw
        && (matches!(ext, "db" | "sqlite" | "sqlite3" | "log")
            || code && matches!(ext, "json" | "jsonl"))
    {
        dst.push("raw");
    } else if !(raw && figure
        || code
            && (figure
                || matches!(ext, "md" | "markdown" | "tex" | "txt")
                    && !matches!(
                        lower.as_str(),
                        "agents.md"
                            | "agents.override.md"
                            | "claude.md"
                            | "gemini.md"
                            | "skill.md"
                            | "conclusion.md"
                            | "mainline.md"
                            | "baseline.md"
                            | "evolution.md"
                    )
                || ext == "csv"))
    {
        return None;
    }
    Some(dst.join(name))
}
fn candidates(dir: &Path, depth: usize, exp: &str, out: &mut Vec<V>) -> R<()> {
    if !dir.is_dir() || dir.is_symlink() {
        return Ok(());
    }
    for item in fs::read_dir(dir)? {
        let item = item?;
        let path = item.path();
        let kind = item.file_type()?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if !valid(&name)
            || matches!(
                name.as_str(),
                "__pycache__" | "node_modules" | "venv" | "target"
            )
        {
            continue;
        }
        if kind.is_dir()
            && depth
                < std::env::var("KUROMIMI_LAYOUT_DEPTH")
                    .ok()
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(8)
                    .min(64)
        {
            candidates(&path, depth + 1, exp, out)?
        }
        if !kind.is_file() {
            continue;
        }
        let Some(target) = route(&path, exp) else {
            continue;
        };
        let mut row =
            json!({"path":path,"reason":"misplaced output","target":target,"state":"review"});
        if safe(&target).is_err() || target.try_exists()? {
            row["conflict"] = json!(true)
        } else if let Ok(stamp) = stamp(&path) {
            row["move"] = json!({"source":path,"target":target,"experiment":exp,"stamp":stamp});
        }
        out.push(row);
    }
    Ok(())
}
fn references(
    dir: &Path,
    candidates: &mut HashSet<String>,
    blocked: &mut HashSet<String>,
) -> R<()> {
    if candidates.is_empty() {
        return Ok(());
    }
    for entry in fs::read_dir(dir)? {
        let item = entry?;
        let p = item.path();
        let kind = item.file_type()?;
        let name = item.file_name();
        let n = name.to_string_lossy();
        if n.starts_with('.')
            || matches!(
                n.as_ref(),
                "models" | "data" | "raw" | "node_modules" | "venv" | "__pycache__" | "target"
            )
        {
            continue;
        }
        if kind.is_dir() {
            references(&p, candidates, blocked)?;
        } else if matches!(
            p.extension().and_then(|s| s.to_str()),
            Some(
                "py" | "sh"
                    | "r"
                    | "jl"
                    | "md"
                    | "ipynb"
                    | "toml"
                    | "yaml"
                    | "yml"
                    | "ini"
                    | "json"
                    | "js"
                    | "tex"
                    | "cfg"
            )
        ) {
            if !kind.is_file() {
                continue;
            }
            let origin = p.strip_prefix(".").unwrap_or(&p);
            let owner = origin.iter().nth(1);
            let relevant = |source: &str, line: &str| {
                let path = Path::new(source);
                if line.contains(source) {
                    return true;
                }
                let same = matches!(
                    origin.iter().next().and_then(|v| v.to_str()),
                    Some("experiments" | "outputs")
                ) && owner == path.iter().nth(1);
                let basename = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
                let local = origin.parent() == path.parent()
                    || same
                    || origin.iter().count() == 1
                    || origin.starts_with("core");
                // A bare relative reference can refer to an adjacent file.
                // A qualified reference to another experiment cannot.
                local
                    && line.match_indices(basename).any(|(index, _)| {
                        let before = &line[..index];
                        !before.ends_with(['/', '\\']) || before.ends_with("./")
                    })
            };
            let scan = || -> R<HashSet<String>> {
                let mut found = HashSet::new();
                let mut reader = io::BufReader::new(File::open(&p)?);
                let mut line = Vec::new();
                while reader.read_until(b'\n', &mut line)? > 0 {
                    let body = String::from_utf8_lossy(&line);
                    for source in candidates.iter() {
                        if relevant(source, &body) {
                            found.insert(source.clone());
                        }
                    }
                    line.clear();
                }
                Ok(found)
            };
            match scan() {
                Ok(found) => blocked.extend(found),
                Err(_) => blocked.extend(
                    candidates
                        .iter()
                        .filter(|s| {
                            owner == Path::new(s).iter().nth(1)
                                || !matches!(
                                    origin.iter().next().and_then(|v| v.to_str()),
                                    Some("experiments" | "outputs")
                                )
                        })
                        .cloned(),
                ),
            }
            candidates.retain(|s| !blocked.contains(s));
        }
    }
    Ok(())
}
impl Workspace {
    pub fn occam(&self, op: &str, a: &V, reg: &Path) -> R<V> {
        let dir = reg.join("occam");
        let log = dir.join(format!("{}.json", self.id));
        check(
            !dir.is_symlink()
                && !log.is_symlink()
                && !dir.starts_with(&self.root)
                && !self.root.starts_with(&dir),
            "整理记录必须位于项目之外。",
        )?;
        let mut history = if log.try_exists()? {
            read(&log)?
        } else {
            V::Null
        };
        if history["workspace"] != json!(self.root) {
            history = json!({"workspace":self.root,"batches":{}});
        }
        let rev = &self.data["revision"];
        let mut rows = vec![];
        let mut undo = json!({});
        for exp in &self.active {
            if self.past.contains_key(&fold(exp)) {
                continue;
            }
            for base in ["experiments", "outputs"] {
                let p = safe(Path::new(base).join(exp))?;
                if !p.is_dir() {
                    rows.push(
                        json!({"path":p,"reason":"missing experiment output","state":"advice"}),
                    );
                    continue;
                }
                candidates(&p, 0, exp, &mut rows)?;
            }
            let saved = &history["batches"][exp];
            let batch = saved
                .as_array()
                .and_then(|items| items.last())
                .unwrap_or(saved);
            if batch["revision"] == *rev {
                let mut list = vec![];
                for m in super::list(&batch["moves"]) {
                    let s = Path::new(field(m, "target")?);
                    let t = Path::new(field(m, "source")?);
                    if m["experiment"] != *exp
                        || !(t.starts_with(Path::new("experiments").join(exp))
                            || t.starts_with(Path::new("outputs").join(exp)))
                        || route(t, exp).as_deref() != Some(s)
                        || safe(t).is_err()
                        || t.exists()
                        || stamp(s).ok().as_ref() != Some(&m["stamp"])
                    {
                        list.clear();
                        break;
                    }
                    list.push(json!({"source":s,"target":t,"experiment":exp,"stamp":m["stamp"]}));
                }
                if !list.is_empty() {
                    undo[exp] = json!(list);
                }
            }
        }
        let mut candidates: HashSet<_> = rows
            .iter()
            .map(|v| &v["move"])
            .chain(undo.as_object().unwrap().values().flat_map(list))
            .filter_map(|m| m["source"].as_str().map(str::to_owned))
            .collect();
        let mut blocked = HashSet::new();
        if !candidates.is_empty() {
            references(Path::new("."), &mut candidates, &mut blocked)?;
        }
        let docs = self.data.to_string();
        let referenced =
            |m: &V| blocked.contains(get(m, "source")) || docs.contains(get(m, "source"));
        let mut counts = HashMap::new();
        for row in &rows {
            if row["move"].is_object() {
                *counts.entry(fold(get(row, "target"))).or_insert(0) += 1;
            }
        }
        rows.sort_by(|a, b| get(a, "path").cmp(get(b, "path")));
        for (i, row) in rows.iter_mut().enumerate() {
            row["id"] = json!(i.to_string());
            if row["move"].is_object()
                && (referenced(&row["move"]) || counts[&fold(get(row, "target"))] > 1)
            {
                row["referenced"] = json!(referenced(&row["move"]));
                row["conflict"] = json!(counts[&fold(get(row, "target"))] > 1);
                row.as_object_mut().unwrap().remove("move");
            }
        }
        undo.as_object_mut()
            .unwrap()
            .retain(|_, ms| !list(ms).any(&referenced));
        if op == "occam_scan" {
            return Ok(json!({"issues":rows,"revision":rev,"history":undo}));
        }
        let moves = a["moves"].as_array().ok_or("请选择文件。")?;
        check(!moves.is_empty() && a["revision"] == *rev, "请重新检查。")?;
        let reverse = a["undo"] == true;
        if reverse {
            check(
                undo[field(a, "experiment")?] == a["moves"],
                "撤销记录已变化。",
            )?;
        }
        let mut grouped = HashMap::<String, Vec<V>>::new();
        let mut paths = vec![];
        for m in moves {
            check(
                reverse || rows.iter().any(|r| r["move"] == *m && m.is_object()),
                "整理方案已变化。",
            )?;
            paths.push(safe(field(m, "source")?)?);
            paths.push(safe(field(m, "target")?)?);
        }
        lifecycle::idle(&paths)?;
        fs::create_dir_all(&dir)?;
        let mut stage = lifecycle::Stage::new(Path::new("."))?;
        let result = (|| -> R<()> {
            for m in moves {
                let s = safe(field(m, "source")?)?;
                let t = safe(field(m, "target")?)?;
                check(stamp(&s)? == m["stamp"], "文件已变化。")?;
                for p in t
                    .ancestors()
                    .skip(1)
                    .filter(|v| !v.as_os_str().is_empty())
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    if !p.exists() {
                        stage.mkdir(p)?;
                    }
                }
                stage.mv(&s, &t)?;
                let mut record = m.clone();
                record["stamp"] = stamp(&t)?;
                grouped
                    .entry(field(m, "experiment")?.into())
                    .or_default()
                    .push(record);
            }
            for (n, items) in grouped {
                let item = &mut history["batches"][&n];
                // Convert the original single-batch format on first use.
                if !item.is_array() {
                    let mut old = item.take();
                    let mut prior = vec![];
                    while old.is_object() {
                        let previous = old
                            .as_object_mut()
                            .unwrap()
                            .remove("previous")
                            .unwrap_or_default();
                        prior.push(old);
                        old = previous;
                    }
                    prior.reverse();
                    *item = V::Array(prior);
                }
                let batches = item.as_array_mut().ok_or("Invalid history")?;
                if reverse {
                    batches.pop();
                } else {
                    batches.push(json!({"revision":rev,"moves":items}));
                }
            }
            write(&log, &serde_json::to_vec(&history)?)
        })();
        stage.finish(result)?;
        Ok(json!({"count":moves.len()}))
    }
}
