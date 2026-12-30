// Mirror the character budget used by chat initialization. Count JSON spaces
// without counting punctuation inside a quoted string as a separator.
#[path = "blocks.rs"]
mod blocks;
pub mod capacity;
#[path = "context_entry.rs"]
mod context_entry;
mod progression;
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
    let mut history_text = context_entry::MAX_DIRECTORY;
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
                .filter(|x| num(&x.value) < version)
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
        let mut current_text = context_entry::MAX_DIRECTORY;
        let remaining = if version == rows.len() as u64 {
            &mut current_text
        } else {
            &mut history_text
        };
        for n in list(&group["experiments"]).filter_map(Value::as_str) {
            let leaf = &info["leaves"][n];
            let Some(text) = info["conclusions"][n].as_str().filter(|s| !s.is_empty()) else {
                continue;
            };
            if leaf["included"] != true || list(&group["archived"]).any(|v| v == n) {
                continue;
            }
            let item = if info["contextSchema"] == 2 {
                Item::new(context_entry::entry(version, n, leaf, text, remaining))
            } else {
                let summary = leaf["summary"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| excerpt(text));
                Item::new(
                    json!({"version":version,"experiment":n,"verdict":leaf["verdict"],"purpose":leaf["hypothesis"].as_str().unwrap_or_default(),"summary":summary}),
                )
            };
            total_leaves += item.size;
            leaves.push(item)
        }
        if info["contextSchema"] == 2 {
            let order = ranked(&leaves, &basis, version);
            // This preview is for mainline selection only. An experiment's
            // sources come from its own ancestry, not the ranked mainline.
            let selected = choose(&spine, &order, "", &group["goal"], usize::MAX);
            if selected.spine.len() != spine.len() || selected.leaves.len() != leaves.len() {
                result[version.to_string()] = json!({"spine":selected.spine.iter().map(|v|num(v)).collect::<Vec<_>>(),"sources":selected.leaves.iter().map(name).collect::<Vec<_>>(),"byFocus":{}});
            }
            continue;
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
            data["contextLimits"] = limits(&data)?;
            if matches!(role, "full" | "experiment") && !a["id"].is_null() {
                data["plans"] = crate::planning::plans(self, a, list(&data["versions"]).count())?;
            }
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
                .query_row("SELECT ticket FROM drafts WHERE substr(scope,1,length(?1))=?1 ORDER BY scope=?2 DESC,created,rowid LIMIT 1", rusqlite::params![crate::publication::draft_prefix(a,p),key], |r| r
                    .get::<_, String>(
                    0
                ))
                .optional()?);
        }
        Ok(data)
    }
}

// Select the smallest tier covering the scoped serialized demand. The
// envelope controls admission, never the authority to read more sources.
const DIRECTORY: [usize; 3] = [96_000, 128_000, context_entry::MAX_DIRECTORY];
const DOCUMENTS: [usize; 3] = [400_000, 600_000, 800_000];
fn tier(demand: usize, limits: [usize; 3]) -> usize {
    limits
        .into_iter()
        .find(|&n| demand <= n)
        .unwrap_or(limits[2])
}

pub fn snapshot(mut data: Value, focus: &str) -> Result<(Value, Value)> {
    if data["contextSchema"] == 2 {
        if !focus.is_empty() && data["experimentDetail"]["experiment"] == focus {
            return progression::build(&data);
        }
        return v2_snapshot(data, focus, usize::MAX);
    }
    // Legacy workspaces retain their original schema and projection.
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
    let mut l1 = json!({"version":k,"revision":data["revision"],"current":data["current"],"updated":data["updated"],"documents":data["documents"],"documentTimes":data["documentTimes"],"attachmentsNotLoaded":data["attachments"],"attachmentRevision":data["attachmentRevision"]});
    if !focus.is_empty() {
        l1["experimentFocus"] = data["experimentDetail"].take();
    } else {
        l1["activeExperiments"] = data["activeExperiments"].take();
    }
    let cursor = json!({"goal":l0["goal"],"spine":spine,"valid":valid,"documents":l1["documentTimes"],"attachments":data["attachments"],"attachmentRevision":data["attachmentRevision"],"focus":l1["experimentFocus"],"active":l1["activeExperiments"]});
    let mut snap = json!({"version":k,"current":data["current"],"revision":data["revision"],"l0":l0,"l1":l1,"l2":{"historicalEditions":(1..k).map(|i|format!(".explore/{i}/")).collect::<Vec<_>>(),"outputsRoot":"outputs/<experiment>/","onDemandTools":if focus.is_empty(){json!(["theory_read"])}else{json!(["mainline_read","read_file"])}}});
    if length(&snap) > 160000 {
        snap["l1"] = json!({"version":k,"deferred":true,"view":"documents"});
        if length(&snap["l0"]) > 24000 {
            snap["l0"] = json!({"deferred":true});
        }
        return Ok((snap, json!({"deferred":true})));
    }
    Ok((snap, cursor))
}
// One budget policy for both the inspector and the actual snapshot.
// Costs include JSON escaping and separator overhead. Leave space for the catalog and continuation.
struct Selection<'a> {
    limit: usize,
    spine: Vec<&'a Value>,
    leaves: Vec<Value>,
}
fn ranked<'a>(leaves: &'a [Item], basis: &HashSet<String>, k: u64) -> Vec<&'a Item> {
    let mut items = leaves
        .iter()
        .filter(|v| v.value["directoryOnly"] != true && v.value["needsReview"] != true)
        .collect::<Vec<_>>();
    items.sort_by_cached_key(|x| {
        (
            std::cmp::Reverse((
                num(&x.value) == k,
                basis.contains(name(&x.value)),
                num(&x.value),
            )),
            get_id(&x.value).to_owned(),
        )
    });
    items
}
fn get_id(v: &Value) -> &str {
    v["experimentId"].as_str().unwrap_or_else(|| name(v))
}
fn choose<'a>(
    spine: &'a [Item],
    candidates: &[&'a Item],
    focus: &str,
    goal: &Value,
    ceiling: usize,
) -> Selection<'a> {
    let mut used = length(goal) + 640;
    let demand = used
        + spine.iter().map(|x| x.size).sum::<usize>()
        + candidates
            .iter()
            .filter(|x| name(&x.value) != focus)
            .map(|x| x.size)
            .sum::<usize>();
    let limit = tier(demand, DIRECTORY).min(ceiling);
    let mut rows = Vec::new();
    let mut left = Vec::new();
    for item in spine.iter().rev() {
        if used + item.size <= limit / 2 {
            used += item.size;
            rows.push(&item.value)
        } else {
            left.push(item)
        }
    }
    let mut selected = vec![];
    // Admit summaries and knowledge cards before spending spare room
    // on full conclusions. A partial entry is explicit and can be re-read by card.
    for item in candidates
        .iter()
        .filter(|i| !i.value["conclusion"].is_string())
        .chain(
            candidates
                .iter()
                .filter(|i| i.value["conclusion"].is_string()),
        )
    {
        if name(&item.value) == focus {
            continue;
        }
        if used + item.size <= limit {
            used += item.size;
            selected.push(item.value.clone());
        } else if let Some(text) = item.value["conclusion"].as_str() {
            let mut excerpt = item.value.clone();
            excerpt["conclusion"] = json!("");
            excerpt["conclusionPartial"] = json!(true);
            let available = limit.saturating_sub(used + length(&excerpt) + 2);
            let prefix = context_entry::passage(text, available);
            if !prefix.is_empty() {
                excerpt["conclusion"] = json!(prefix);
                used += length(&excerpt) + 2;
                selected.push(excerpt);
            }
        }
    }
    for item in left {
        if used + item.size <= limit {
            used += item.size;
            rows.push(&item.value)
        }
    }
    rows.sort_by_key(|v| num(v));
    selected.sort_by_key(|v| num(v));
    Selection {
        limit,
        spine: rows,
        leaves: selected,
    }
}

fn v2_snapshot(mut data: Value, focus: &str, ceiling: usize) -> Result<(Value, Value)> {
    let k = num(&data);
    let raw = &data["l0"];
    let spine = list(&raw["spine"])
        .cloned()
        .map(Item::new)
        .collect::<Vec<_>>();
    let leaves = list(&raw["validLeaves"])
        .cloned()
        .map(Item::new)
        .collect::<Vec<_>>();
    let basis = spine
        .iter()
        .flat_map(|v| list(&v.value["basis"]))
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    let picked = choose(
        &spine,
        &ranked(&leaves, &basis, k),
        focus,
        &raw["goal"],
        ceiling / 2,
    );
    let omitted = leaves.iter().filter(|v| name(&v.value) != focus).count() - picked.leaves.len();
    let partial = picked
        .leaves
        .iter()
        .filter(|v| v["conclusionPartial"] == true)
        .count();
    let l0 = json!({"goal":raw["goal"],"spine":picked.spine,"validLeaves":picked.leaves,
      "omitted":omitted+spine.len()-picked.spine.len(),"catalog":{"eligible":leaves.len(),"notLoaded":omitted,"partial":partial,"view":"catalog","detail":"card","document":"section","peers":"same edition on demand only","note":"Use view=card for claims, conditions and evidence. Use view=card for the rest of a conclusionPartial entry. Catalog entries are not delivered claims."}});
    let mut valid = json!({});
    for v in &picked.leaves {
        valid[name(v)] = (*v).clone();
    }
    let mut l1 = json!({"version":k,"revision":data["revision"],"current":data["current"],"updated":data["updated"],"documentTimes":data["documentTimes"],"attachmentsNotLoaded":data["attachments"],"attachmentRevision":data["attachmentRevision"],"documents":{}});
    if focus.is_empty() {
        l1["activeExperiments"] = data["activeExperiments"].take();
    } else {
        l1["experimentFocus"] = data["experimentDetail"].take();
    }
    let mut snap = json!({"contextSchema":2,"version":k,"current":data["current"],"revision":data["revision"],"l0":l0,"l1":l1,
    "l2":{"outputsRoot":"outputs/<experiment>/","historyThrough":k.saturating_sub(1),"onDemandTools":if focus.is_empty(){json!(["theory_read"])}else{json!(["mainline_read","read_file"])} }});
    if length(&snap) > (DOCUMENTS[0] - 50_000).min(ceiling.saturating_sub(1200)) {
        let one = &mut snap["l1"];
        if focus.is_empty() {
            one["activeExperiments"] = Value::Null;
            one["directoryOnly"] = json!(true);
        } else {
            one["experimentFocus"] = json!({"experiment":focus,"view":"card","deferred":true});
        }
    }
    let keys = ["mainline.md", "baseline.md", "evolution.md"];
    // Reserve room for all three continuation cursors, including hashes.
    let mut used = length(&snap) + 1000;
    let demand = used
        + keys
            .iter()
            .filter_map(|key| data["documents"].get(key))
            .filter(|v| v.is_string())
            .map(|doc| length(doc) + 40)
            .sum::<usize>();
    let total_limit = tier(demand, DOCUMENTS).min(ceiling);
    for key in keys {
        let Some(doc) = data["documents"][key].as_str() else {
            continue;
        };
        let cost = length(&data["documents"][key]) + 40;
        if used + cost <= total_limit {
            snap["l1"]["documents"][key] = json!(doc);
            used += cost;
            continue;
        }
        let before = used;
        // Never split a formula, fenced block or a claim. Resume from an exact line.
        let mut prefix = String::new();
        let mut blocks = blocks::Blocks::default();
        let mut end = 0;
        for line in doc.split_inclusive('\n') {
            if blocks.advance(line) && line.trim().is_empty() {
                end = prefix.len();
            }
            let cost = length(&json!(line));
            if used + cost > total_limit {
                break;
            }
            prefix.push_str(line);
            used += cost;
        }
        let head = &prefix[..end];
        // A rejected block consumes no space in subsequent documents.
        used = before;
        if !head.is_empty() {
            snap["l1"]["documents"][key] = json!(head);
            used += length(&snap["l1"]["documents"][key]) + 40;
        }
        use sha2::{Digest, Sha256};
        snap["l1"]["continue"][key] = json!({"view":"section","document":key,"start":head.lines().count()+1,"expectedRevision":format!("{:x}",Sha256::digest(doc.as_bytes()))});
    }
    let reduced = length(&snap) > total_limit || length(&snap["l0"]) > picked.limit;
    if length(&snap["l0"]) > picked.limit {
        snap["l0"] = json!({"deferred":true,"catalog":{"view":"catalog","detail":"card"}});
    }
    if length(&snap) > total_limit {
        snap["l1"] = json!({"version":k,"deferred":true,"view":"documents"});
    }
    let mut cursor = if reduced {
        json!({"policy":2,"deferred":true})
    } else {
        json!({"policy":2,"goal":snap["l0"]["goal"],"spine":picked.spine,"valid":valid,"documents":snap["l1"]["documentTimes"],"attachments":data["attachments"],"attachmentRevision":data["attachmentRevision"],"focus":snap["l1"]["experimentFocus"],"active":snap["l1"]["activeExperiments"],"catalog":snap["l0"]["catalog"],"continue":snap["l1"]["continue"]})
    };
    if focus.is_empty() {
        let l0 = &snap["l0"];
        let sizes =
            ["goal", "spine", "validLeaves", "catalog"].map(|key| l0.get(key).map_or(0, length));
        let delivered = list(&l0["validLeaves"]).count();
        let partial = partial.min(delivered);
        cursor["budget"] = json!({"kind":"mainline",
            "experiments":{"loaded":delivered-partial,"partial":partial,"onDemand":leaves.len()-delivered},"used":length(l0),"limit":picked.limit,
            "base":DIRECTORY[0],"maximum":DIRECTORY[2],"total":length(&snap),
            "totalLimit":total_limit,"totalBase":DOCUMENTS[0],"totalMaximum":DOCUMENTS[2],
            "sizes":sizes,"deferred":reduced || partial>0 || snap["l1"]["directoryOnly"]==true
                || snap["l1"]["continue"].is_object() || l0["omitted"].as_u64().unwrap_or(0)>0});
    }
    Ok((snap, cursor))
}

#[cfg(test)]
mod v2_tests {
    use super::*;
    #[test]
    fn missing_abstract_keeps_conclusions_and_respects_review_and_capacity() {
        let mut remaining = context_entry::MAX_DIRECTORY;
        let mut make = |n: &str, meta: Value, text: &str| {
            context_entry::entry(3, n, &meta, text, &mut remaining)
        };
        let a = "观测".repeat(1376);
        let b = "验证".repeat(2322);
        let data = json!({"contextSchema":2,"version":3,"l0":{"goal":"goal","spine":[],
            "validLeaves":[make("lean",json!({"summary":"proof"}),&a),
                make("41",json!({"knowledge":{"claims":[{"statement":"claim"}]}}),&b),
                make("42",json!({}),&a),make("43",json!({"summary":"  "}),&b),
                make("stale",json!({"needsReview":true}),&a)]}});
        let (snap, c) = snapshot(data, "").unwrap();
        assert_eq!(c["valid"]["42"]["conclusion"], a);
        assert_eq!(c["valid"]["43"]["conclusion"], b);
        assert!(c["valid"]["41"]["conclusion"].is_null());
        assert!(c["valid"]["lean"]["conclusion"].is_null());
        assert!(c["valid"].get("stale").is_none());
        assert_eq!(
            c["budget"]["experiments"],
            json!({"loaded":4,"partial":0,"onDemand":1})
        );
        assert_eq!(snap["l0"]["catalog"]["notLoaded"], 1);

        let huge = format!(
            "完整的段落。\n\n$$\n{}\n\n{}\n$$",
            "x".repeat(2500),
            "y".repeat(5000)
        );
        let clipped = json!({"contextSchema":2,"version":3,"l0":{"goal":"g","spine":[],
            "validLeaves":[make("42",json!({}),&huge),make("43",json!({}),&b)]}});
        let (snap, c) = v2_snapshot(clipped, "", 8000).unwrap();
        assert!(length(&snap["l0"]) <= 4000);
        assert_eq!(c["valid"]["42"]["conclusion"], "完整的段落。");
        assert_eq!(c["valid"]["42"]["conclusionPartial"], true);
        assert_eq!(c["budget"]["deferred"], true);
        assert_eq!(
            c["budget"]["experiments"],
            json!({"loaded":0,"partial":1,"onDemand":1})
        );
        assert!(c["valid"].get("43").is_none());
        assert_eq!(
            context_entry::passage("中文\n\n```py\n\na=42\n```", 16),
            "中文"
        );
    }
    #[test]
    fn mainline_directory_and_documents_scale_independently() {
        for (n, d, expected, total) in [
            (1, 1, 96000, 400000),
            (110000, 1000, 128000, 400000),
            (1, 505000, 96000, 600000),
            (146000, 490000, 192000, 800000),
        ] {
            let data = json!({"version":1,"contextSchema":2,"l0":{"goal":"g","spine":[],
                "validLeaves":[{"experiment":"X","version":1,"summary":"文".repeat(n)}]},
                "documents":{"mainline.md":"d".repeat(d),"baseline.md":"保留底座"}});
            let (s, c) = snapshot(data, "").unwrap();
            let b = &c["budget"];
            assert_eq!(b["limit"], expected);
            assert_eq!(b["totalLimit"], total);
            assert_eq!(b["used"], length(&s["l0"]));
            assert_eq!(b["total"], length(&s));
            assert!(length(&s) <= total);
            assert_eq!(s["l1"]["documents"]["baseline.md"], "保留底座");
        }
    }
    #[test]
    fn preview_matches_delivery_and_large_documents_continue() {
        let mut data = json!({"contextSchema":2,"version":100,"versions":[],"goal":"goal","archived":[],"leaves":{},"conclusions":{},"l0":{"goal":"goal","spine":[],"validLeaves":[]}});
        let mut remaining = context_entry::MAX_DIRECTORY;
        for k in 1..=100 {
            let row = json!({"version":k,"date":"","summary":"主线".repeat(110),"basis":[]});
            let mut version = row.clone();
            let mut names = vec![];
            for j in 1..=10 {
                let n = format!("exp_{k}_{j}");
                let leaf = json!({"included":true,"hypothesis":"条件".repeat(100),"summary":"结论","verdict":"support","experimentId":n,"sourceRevision":"r"});
                data["leaves"][&n] = leaf.clone();
                data["conclusions"][&n] = json!("结论");
                data["l0"]["validLeaves"]
                    .as_array_mut()
                    .unwrap()
                    .push(context_entry::entry(k, &n, &leaf, "结论", &mut remaining));
                names.push(n);
            }
            version["experiments"] = json!(names);
            data["experiments"] = json!(names);
            data["versions"].as_array_mut().unwrap().push(version);
            data["l0"]["spine"].as_array_mut().unwrap().push(row);
        }
        data["documents"] =
            json!({"mainline.md":format!("开头 $x$\n\n$$\n{}\n$$","x".repeat(850000))});
        let preview = limits(&data).unwrap();
        let mut experiment = data.clone();
        experiment["experimentDetail"] = json!({"experiment":"exp_100_1","version":100});
        let (_, isolated) = snapshot(experiment, "exp_100_1").unwrap();
        assert_eq!(isolated["valid"], json!({}));
        assert_eq!(preview["100"]["byFocus"], json!({}));
        let (snap, c) = snapshot(data, "").unwrap();
        assert_eq!(c["budget"]["limit"], 192000);
        assert_eq!(c["budget"]["totalLimit"], 800000);
        assert!(length(&snap) <= 800000 && length(&snap["l0"]) <= 192000);
        assert_eq!(snap["l0"]["catalog"]["eligible"], 1000);
        assert!(snap["l0"]["omitted"].as_u64().unwrap() > 0);
        assert_eq!(snap["l1"]["documents"]["mainline.md"], "开头 $x$\n");
        assert_eq!(snap["l1"]["continue"]["mainline.md"]["start"], 2);
        assert_eq!(
            preview["100"]["sources"],
            json!(list(&snap["l0"]["validLeaves"])
                .map(name)
                .collect::<Vec<_>>())
        );
    }
}
