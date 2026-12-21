// Mirror the character budget used by chat initialization. Count JSON spaces
// without counting punctuation inside a quoted string as a separator.
use crate::{
    host::*,
    remote::{device, wire},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashSet;

fn length(v: &Value) -> usize {
    match v {
        Value::Array(a) => 2 + 2 * a.len().saturating_sub(1) + a.iter().map(length).sum::<usize>(),
        Value::Object(o) => {
            2 + 2 * o.len().saturating_sub(1)
                + o.iter()
                    .map(|(k, v)| length(&json!(k)) + 2 + length(v))
                    .sum::<usize>()
        }
        _ => v.to_string().chars().count(),
    }
}
pub fn excerpt(text: &str) -> String {
    let mut out = String::new();
    let mut last = None;
    for ch in text.trim_start_matches('#').trim().chars().take(120) {
        if ch == '\n' || last == Some('.') && ch.is_whitespace() {
            break;
        }
        out.push(ch);
        last = Some(ch);
        if matches!(ch, '。' | '！' | '？' | '!' | '?') {
            break;
        }
    }
    out.trim().into()
}
struct Item {
    value: Value,
    size: usize,
}
impl Item {
    fn new(value: Value) -> Self {
        Self {
            size: length(&value) + 2,
            value,
        }
    }
}
fn list(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}
fn num(v: &Value) -> u64 {
    v["version"].as_u64().unwrap_or_default()
}
fn name(v: &Value) -> &str {
    v["experiment"].as_str().unwrap_or_default()
}
pub fn limits(info: &Value) -> Result<Value> {
    let rows = info["versions"].as_array().ok_or("Invalid editions")?;
    let mut result = json!({});
    let mut spine = Vec::<Item>::new();
    let mut leaves = Vec::<Item>::new();
    let mut basis = HashSet::<String>::new();
    let empty = json!({});
    let mut total_spine = 0;
    let mut total_leaves = 0;
    for row in rows.iter().chain(rows.is_empty().then_some(&empty)) {
        let version = num(row);
        let group = if version == rows.len() as u64 {
            info
        } else {
            row
        };
        if version > 0 {
            let previous: HashSet<_> = leaves
                .iter()
                .rev()
                .take_while(|x| num(&x.value) + 1 == version)
                .map(|x| name(&x.value))
                .collect();
            let selected = list(&row["basis"])
                .filter_map(Value::as_str)
                .filter(|n| previous.contains(*n))
                .collect::<Vec<_>>();
            basis.extend(selected.iter().map(|s| s.to_string()));
            let summary = row["summary"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| row["title"].as_str())
                .unwrap_or_default()
                .trim();
            let node = Item::new(
                json!({"version":version,"date":row["date"].as_str().unwrap_or_default(),"summary":summary,"basis":selected}),
            );
            total_spine += node.size;
            spine.push(node);
        }
        for n in list(&group["experiments"]).filter_map(Value::as_str) {
            let leaf = &info["leaves"][n];
            let Some(text) = info["conclusions"][n].as_str().filter(|s| !s.is_empty()) else {
                continue;
            };
            if leaf["included"] != true || list(&group["archived"]).any(|v| v == n) {
                continue;
            }
            let summary = leaf["summary"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| excerpt(text));
            let item = Item::new(
                json!({"version":version,"experiment":n,"verdict":leaf["verdict"],"purpose":leaf["hypothesis"].as_str().unwrap_or_default(),"summary":summary}),
            );
            total_leaves += item.size;
            leaves.push(item)
        }
        let mut used = length(
            &json!({"goal":group["goal"].as_str().unwrap_or_default(),"spine":[],"validLeaves":[]}),
        ) + 100;
        if used + total_spine <= 21000 && used + total_spine + total_leaves <= 24000 {
            continue;
        }
        let mut kept = vec![];
        for item in spine.iter().rev() {
            if used + item.size <= 21000 {
                used += item.size;
                kept.push(num(&item.value))
            }
        }
        kept.reverse();
        let mut candidates = leaves.iter().collect::<Vec<_>>();
        candidates.sort_by_key(|item| {
            std::cmp::Reverse((
                num(&item.value) == version,
                basis.contains(name(&item.value)),
                num(&item.value),
            ))
        });
        let select = |focus: Option<&str>| {
            let mut size = used;
            let mut chosen = vec![];
            for item in &candidates {
                if focus != Some(name(&item.value)) && size + item.size <= 24000 {
                    size += item.size;
                    chosen.push(&item.value)
                }
            }
            chosen.sort_by_key(|v| num(v));
            chosen
        };
        let sources = select(None);
        if kept.len() == spine.len() && sources.len() == leaves.len() {
            continue;
        }
        let mut by_focus = json!({});
        for source in sources.iter().filter(|v| num(v) == version) {
            let focus = name(source);
            by_focus[focus] = json!(select(Some(focus))
                .into_iter()
                .map(name)
                .collect::<Vec<_>>());
        }
        result[version.to_string()] = json!({"spine":kept,"sources":sources.into_iter().map(name).collect::<Vec<_>>(),"byFocus":by_focus});
    }
    Ok(result)
}
impl Host {
    pub fn edition(&self, a: &Value, p: &Value, mut data: Value, overview: bool) -> Result<Value> {
        let id = device(&self.root.join("private/publication"))?;
        let admin = !id.is_empty() && data["admin"] == id;
        let full = !id.is_empty() && list(&data["devices"]).any(|v| v == &id);
        let role = if full {
            "full"
        } else if data["members"][&id]["role"] == "experiment" {
            "experiment"
        } else if data["admin"].as_str().is_some_and(|s| !s.is_empty())
            && data["members"].get(&id).is_none()
        {
            "pending"
        } else {
            "read"
        };
        let obj = data.as_object_mut().ok_or("Invalid edition")?;
        obj.remove("admin");
        if !admin {
            obj.remove("devices");
            obj.remove("members");
        }
        data["isAdmin"] = json!(admin);
        data["role"] = json!(role);
        data["allowed"] = json!(full);
        data["device"] = json!(id);
        if overview {
            data["contextLimits"] = limits(&data)?
        }
        data["draft"] = Value::Null;
        let path = self.root.join("private/mainline-drafts.sqlite3");
        if full && list(&data["versions"]).next().is_some() && path.try_exists()? {
            if path.is_symlink() {
                return Err("请检查本机草稿目录。".into());
            }
            let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let key = wire(&json!([
                a["server"],
                a["workspace"],
                a["id"],
                p["host"],
                data["revision"]
            ]));
            data["draft"] = json!(db
                .query_row("SELECT ticket FROM drafts WHERE scope=?", [key], |r| r
                    .get::<_, String>(
                    0
                ))
                .optional()?);
        }
        Ok(data)
    }
}

pub fn snapshot(mut data: Value, focus: &str) -> Result<(Value, Value)> {
    let k = num(&data);
    let mut l0 = json!({"goal":data["l0"]["goal"],"spine":[],"validLeaves":[]});
    let mut used = length(&l0) + 100;
    let mut omitted = 0;
    let mut basis = HashSet::new();
    let mut spine = vec![];
    for row in data["l0"]["spine"]
        .as_array()
        .ok_or("Missing research context")?
        .iter()
        .rev()
    {
        basis.extend(list(&row["basis"]).filter_map(Value::as_str));
        let cost = length(row) + 2;
        if used + cost > 21000 {
            omitted += 1;
            continue;
        }
        used += cost;
        spine.push(row.clone());
    }
    spine.reverse();
    l0["spine"] = json!(spine);
    let mut candidates = list(&data["l0"]["validLeaves"])
        .filter(|v| name(v) != focus)
        .collect::<Vec<_>>();
    candidates.sort_by_key(|v| std::cmp::Reverse((num(v) == k, basis.contains(name(v)), num(v))));
    let mut valid = json!({});
    let mut leaves = vec![];
    for row in candidates {
        let cost = length(row) + 2;
        if used + cost > 24000 {
            omitted += 1;
            continue;
        }
        used += cost;
        valid[name(row)] = row.clone();
        leaves.push(row.clone())
    }
    leaves.sort_by_key(num);
    l0["validLeaves"] = json!(leaves);
    if omitted != 0 {
        l0["omitted"] = json!(omitted)
    }
    let mut l1 = json!({"version":k,"revision":data["revision"],"current":data["current"],"updated":data["updated"],"documents":data["documents"],"documentTimes":data["documentTimes"],"attachmentsNotLoaded":data["attachments"]});
    if !focus.is_empty() {
        l1["experimentFocus"] = data["experimentDetail"].take();
    } else {
        l1["activeExperiments"] = data["activeExperiments"].take();
    }
    let cursor = json!({"goal":l0["goal"],"spine":spine,"valid":valid,"documents":l1["documentTimes"],"focus":l1["experimentFocus"],"active":l1["activeExperiments"]});
    let snap = json!({"version":k,"current":data["current"],"revision":data["revision"],"l0":l0,"l1":l1,"l2":{"historicalEditions":(1..k).map(|i|format!(".explore/{i}/")).collect::<Vec<_>>(),"outputsRoot":"outputs/<experiment>/","onDemandTools":if focus.is_empty(){json!([])}else{json!(["mainline_read","read_file"])}}});
    if length(&snap) > 160000 {
        return Err("主线文档与实验结论过长，无法完整加入对话。".into());
    }
    Ok((snap, cursor))
}
