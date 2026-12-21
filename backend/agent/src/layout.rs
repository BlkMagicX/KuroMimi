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
    let tokens = lower
        .split(|c: char| !c.is_ascii_alphabetic())
        .collect::<Vec<_>>();
    if tokens.iter().any(|s| {
        matches!(
            *s,
            "input"
                | "example"
                | "sample"
                | "source"
                | "template"
                | "dataset"
                | "reference"
                | "target"
                | "demo"
        )
    }) {
        return None;
    }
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
            || code
                && matches!(ext, "json" | "jsonl")
                && matches!(
                    tokens[0],
                    "metrics" | "observations" | "records" | "results"
                ))
    {
        dst.push("raw");
    } else if !(raw && figure
        || code
            && (figure
                || lower == "report.md"
                || ext == "csv"
                    && tokens
                        .iter()
                        .any(|s| matches!(*s, "summary" | "ablation" | "table"))))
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
        if kind.is_dir() && depth < 2 {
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
fn references(dir: &Path, budget: &mut u64, docs: &mut String) -> R<()> {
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
            references(&p, budget, docs)?;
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
            check(kind.is_file(), "无法检查引用")?;
            *budget = budget
                .checked_sub(item.metadata()?.len())
                .ok_or("引用检查超出预算")?;
            docs.push_str(&fs::read_to_string(&p)?.to_lowercase());
            docs.push('\n');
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
            let batch = &history["batches"][exp];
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
        let mut docs = self.data.to_string().to_lowercase();
        let need = rows.iter().any(|v| v["move"].is_object()) || undo != json!({});
        let uncertain = need && references(Path::new("."), &mut (16 << 20), &mut docs).is_err();
        let referenced = |m: &V| {
            uncertain
                || get(m, "source")
                    .rsplit('/')
                    .next()
                    .is_none_or(|n| docs.contains(&n.to_lowercase()))
        };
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
        let mut names = HashSet::new();
        for m in moves {
            check(
                reverse || rows.iter().any(|r| r["move"] == *m && m.is_object()),
                "整理方案已变化。",
            )?;
            let n = field(m, "experiment")?;
            if names.insert(n) {
                lifecycle::idle(
                    n,
                    &[
                        Path::new("experiments").join(n),
                        Path::new("outputs").join(n),
                    ],
                )?;
            }
        }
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
                if reverse {
                    history["batches"]
                        .as_object_mut()
                        .ok_or("Invalid history")?
                        .remove(&n);
                } else {
                    history["batches"][n] = json!({"revision":rev,"moves":items});
                }
            }
            write(&log, &serde_json::to_vec(&history)?)
        })();
        stage.finish(result)?;
        Ok(json!({"count":moves.len()}))
    }
}
