// Preserve the persisted field names and stable ordinals of existing workspaces.
use super::*;
fn legacy_map<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> std::result::Result<Map<T>, D::Error> {
    Ok(Option::<Map<T>>::deserialize(d)?.unwrap_or_default())
}
use index::{safe, stage};
use std::collections::BTreeSet as Set;
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase", default)]
struct Numbers {
    #[serde(deserialize_with = "legacy_map")]
    codes: Map<String>,
    #[serde(deserialize_with = "legacy_map")]
    last: Map<u64>,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Stamp {
    viewed: u64,
    edited: u64,
}
#[derive(Serialize, Deserialize)]
struct Subject {
    id: String,
    owner: usize,
    #[serde(deserialize_with = "legacy_map")]
    people: Map<Stamp>,
}
impl Default for Subject {
    fn default() -> Self {
        Self {
            id: random(),
            owner: 0,
            people: Map::new(),
        }
    }
}
impl Subject {
    fn touch(&mut self, who: usize, t: u64, edit: bool) -> bool {
        let s = self.people.entry(who.to_string()).or_default();
        if !edit && s.viewed > 0 && t < s.viewed + 60 {
            return false;
        }
        s.viewed = s.viewed.max(t);
        if edit {
            s.edited = s.edited.max(t)
        }
        true
    }
}
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Snapshot {
    workspace: String,
    #[serde(deserialize_with = "legacy_map")]
    items: Map<Subject>,
    #[serde(default)]
    last_experiment: u64,
    #[serde(default)]
    #[serde(deserialize_with = "legacy_map")]
    numbers: Map<Numbers>,
    #[serde(default)]
    #[serde(deserialize_with = "legacy_map")]
    applied: Map<bool>,
}
#[derive(Deserialize)]
struct Receipt {
    actor: String,
    name: String,
    target: String,
    action: String,
    at: u64,
}
impl Snapshot {
    fn apply(&mut self, a: &Access, r: Receipt) {
        let Some(who) = a.seat(&r.actor).filter(|_| r.at > 0) else {
            return;
        };
        match r.action.as_str() {
            "delete" | "delete_archive" => {
                if let Some(t) = self.items.remove(&r.name) {
                    self.numbers.remove(&t.id);
                }
            }
            "delete_stage" => {
                if let Some(t) = self.items.get_mut(&r.name) {
                    if let Some(b) = self.numbers.get_mut(&t.id) {
                        let prefix = format!("{}/", r.target);
                        b.codes
                            .retain(|k, _| k != &r.target && !k.starts_with(&prefix));
                        b.last
                            .retain(|k, _| k != &r.target && !k.starts_with(&prefix));
                    }
                    t.touch(who, r.at, true);
                }
            }
            "create" | "publish" | "rename" | "edit" | "archive" | "restore" => {
                let mut s = self.items.remove(&r.name).unwrap_or_default();
                if matches!(r.action.as_str(), "create" | "publish") {
                    s.owner = who
                }
                s.touch(who, r.at, true);
                self.items.insert(
                    if r.action == "rename" {
                        r.target
                    } else {
                        r.name
                    },
                    s,
                );
            }
            _ => (),
        }
    }
    fn folders(
        &mut self,
        x: &index::Index,
        visible: &Set<String>,
        writer: bool,
    ) -> (Map<Value>, Map<u64>) {
        let mut folders = Map::new();
        let mut dirs = Map::new();
        for b in self.numbers.values() {
            if let Some(n) = b
                .codes
                .get("")
                .and_then(|s| s.strip_prefix("exp-"))
                .and_then(|n| n.parse().ok())
            {
                self.last_experiment = self.last_experiment.max(n)
            }
        }
        let mut names: Vec<_> = x.units.iter().collect();
        names.sort_by_key(|(n, u)| (u.stages.get(*n), *n));
        for (n, u) in names {
            let k = format!("e:{n}");
            if !visible.contains(&k) {
                continue;
            }
            let b = self
                .numbers
                .entry(self.items[&k].id.clone())
                .or_insert_with(|| {
                    self.last_experiment += 1;
                    Numbers {
                        codes: Map::from([(
                            String::new(),
                            format!("exp-{}", self.last_experiment),
                        )]),
                        ..Default::default()
                    }
                });
            let Some(code) = b.codes.get("").cloned() else {
                continue;
            };
            let prefix = format!("{code}-");
            let last = b.last.entry(String::new()).or_default();
            for (k, v) in &b.codes {
                if !k.contains('/') {
                    if let Some(num) = v.strip_prefix(&prefix).and_then(|v| v.parse().ok()) {
                        *last = (*last).max(num)
                    }
                }
            }
            let mut sizes = Map::<i64>::new();
            let mut shown = Set::new();
            let mut times = u.stages.clone();
            let unit = |p: &str| {
                let mut parts = p.split('/').skip(1);
                let mut part = parts.next()?;
                if matches!(part.to_ascii_lowercase().as_str(), "fig" | "tab" | "report") {
                    part = parts.next()?
                }
                stage(part).then(|| format!("{n}/{part}"))
            };
            for (d, ts) in &u.dirs {
                dirs.insert(d.clone(), *ts);
                if let Some(child) = unit(d) {
                    shown.insert(child.clone());
                    if b.codes.contains_key(&child[n.len() + 1..]) && !u.stages.contains_key(&child)
                    {
                        let entry = times.entry(child).or_insert(*ts);
                        if *entry == 0 || (*ts > 0 && *ts < *entry) {
                            *entry = *ts
                        }
                    }
                }
            }
            let mut total = 0;
            for (path, m) in &u.files {
                total += m[0];
                if let Some(sub) = path.rsplit_once('/').and_then(|(d, _)| unit(d)) {
                    *sizes.entry(sub).or_default() += m[0]
                }
            }
            folders.insert(
                n.clone(),
                json!({"code":code,"created":times.remove(n).unwrap_or(0),"size":total}),
            );
            let mut children: Vec<_> = times.into_iter().map(|(k, v)| (v, k)).collect();
            children.sort();
            for (ts, path) in children {
                let name = &path[n.len() + 1..];
                let value = b.codes.entry(name.into()).or_insert_with(|| {
                    *last += 1;
                    format!("{prefix}{last}")
                });
                if writer || shown.contains(&path) {
                    folders.insert(path.clone(),json!({"code":value,"created":ts,"size":sizes.get(&path).copied().unwrap_or(0)}));
                }
            }
        }
        (folders, dirs)
    }
}
impl Project {
    pub fn activity(&self, a: &Access, key: &str, visit: &str) -> Result<Value> {
        let who = a.seat(&digest(key)).ok_or(DENIED)?;
        let _guard = self.activity_lock.lock().map_err(|_| BUSY)?;
        let dir = a.dir();
        let path = dir.join("state.json");
        let inbox = dir.join("inbox");
        let mut s: Snapshot = match fs::read(&path) {
            Ok(raw) => serde_json::from_slice(&raw).map_err(|_| STALE)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Snapshot {
                workspace: a.workspace.clone(),
                ..Default::default()
            },
            _ => return Err(BUSY),
        };
        if s.workspace != a.workspace {
            return Err(STALE);
        }
        let before = serde_json::to_vec(&s).map_err(|_| BUSY)?;
        let mut receipts = Map::new();
        for e in fs::read_dir(&inbox).map_err(|_| BUSY)? {
            let e = e.map_err(|_| BUSY)?;
            let name = e.file_name().to_string_lossy().into_owned();
            if name.ends_with(".json") && e.file_type().is_ok_and(|t| t.is_file()) {
                receipts.insert(name, true);
            }
        }
        for name in receipts.keys() {
            if !s.applied.contains_key(name) {
                s.apply(
                    a,
                    serde_json::from_slice(&fs::read(inbox.join(name)).map_err(|_| BUSY)?)
                        .map_err(|_| STALE)?,
                )
            }
        }
        if !receipts.is_empty() {
            s.applied = receipts.clone()
        }
        let x = self.index.read().map_err(|_| BUSY)?;
        let mut names: Set<String> = x.units.keys().map(|n| format!("e:{n}")).collect();
        for (i, v) in x.history.iter().enumerate() {
            names.insert(format!("v:{}", i + 1));
            for k in ["experiments", "archived"] {
                for n in v[k]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .filter(|n| safe(n))
                {
                    names.insert(format!("e:{n}"));
                }
            }
        }
        if let Ok(paths) = fs::read_dir(a.root.join(".archive")) {
            for e in paths.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                if safe(&name) && e.file_type().is_ok_and(|m| m.is_dir()) {
                    names.insert(format!("e:{name}"));
                }
            }
        }
        names.retain(|k| {
            !k.starts_with("e:")
                || s.items.contains_key(k)
                || ["experiments", ".archive"].iter().any(|d| {
                    fs::symlink_metadata(a.root.join(d).join(&k[2..])).is_ok_and(|m| m.is_dir())
                })
        });
        let mut found = visit.is_empty();
        for k in &names {
            let t = s.items.entry(k.clone()).or_default();
            if t.id == visit {
                found = true;
                t.touch(who, now(), false);
            }
        }
        let (folders, dirs) = s.folders(&x, &names, matches!(a.role(key), "full" | "experiment"));
        drop(x);
        if !path.exists() || before != serde_json::to_vec(&s).map_err(|_| BUSY)? {
            save(&path, &s)?;
            self.activity.send_replace(random());
        }
        for name in receipts.keys() {
            let _ = fs::remove_file(inbox.join(name));
        }
        if !found {
            return Err(StatusCode::GONE);
        }
        let mut members = json!({});
        let admin = a.seat(&digest(&a.admin)).ok_or(DENIED)?;
        members[admin.to_string()] = json!({"role":"admin"});
        for (k, v) in &a.members {
            if let Some(i) = a.seat(&digest(k)) {
                members[i.to_string()] =
                    json!({"role":v["role"],"label":v["label"].as_str().unwrap_or("")})
            }
        }
        s.items.retain(|k, _| names.contains(k));
        Ok(
            json!({"folders":folders,"publishedDirs":dirs,"self":who,"members":members,"items":s.items,"workspace":a.workspace,"id":a.id}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_empty_maps() {
        let snapshot: Snapshot = serde_json::from_value(
            json!({"Workspace":"a","Items":{},"Numbers":null,"Applied":null}),
        )
        .unwrap();
        assert!(snapshot.numbers.is_empty() && snapshot.applied.is_empty());
    }
    #[test]
    fn stable_ordinals_and_activity() {
        let a: Access = serde_json::from_value(
            json!({"workspace":"/demo","root":"/demo","admin":"owner","id":"demo","members":{}}),
        )
        .unwrap();
        let mut x = index::Index::default();
        let mut unit = index::Unit::default();
        for k in ["exp", "exp/code"] {
            unit.stages.insert(k.into(), 1);
        }
        for k in [
            "exp",
            "exp/legacy",
            "exp/legacy/details",
            "exp/fig/code",
            "exp/other",
        ] {
            unit.dirs.insert(k.into(), 1);
        }
        for k in ["exp/fig/code/1.png", "exp/code/2.csv"] {
            unit.files.insert(k.into(), [7, 0, 0, 0]);
        }
        x.units.insert("exp".into(), unit);
        let mut s:Snapshot=serde_json::from_value(json!({"LastExperiment":5,"Workspace":"/demo","Items":{"e:exp":{"id":"x","owner":0,"people":{}}},"Numbers":{"x":{"Codes":{"":"exp-8","legacy":"exp-8-11"},"Last":{"":3}}}})).unwrap();
        let view = Set::from(["e:exp".into()]);
        let (f, _) = s.folders(&x, &view, true);
        assert_eq!(f.len(), 3);
        assert_eq!(f["exp/code"]["code"], "exp-8-12");
        assert_eq!(f["exp/legacy"]["code"], "exp-8-11");
        assert_eq!(f["exp/code"]["size"], 14);
        let receipt = |action: &str, target: &str| Receipt {
            actor: digest("owner"),
            name: "e:exp".into(),
            action: action.into(),
            target: target.into(),
            at: 5,
        };
        s.apply(&a, receipt("delete_stage", "code"));
        assert_eq!(s.folders(&x, &view, true).0["exp/code"]["code"], "exp-8-13");
        s.apply(&a, receipt("rename", "e:next"));
        assert_eq!(s.items["e:next"].id, "x");
        assert_eq!(s.items["e:next"].people["0"].edited, 5);
        assert!(!s.items.get_mut("e:next").unwrap().touch(0, 10, false));
    }
}
