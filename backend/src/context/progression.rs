//! Context for an experiment is a bounded, question-oriented projection.
//! It has no effect on durable document storage or mainline inclusion.
use super::*;
use sha2::{Digest, Sha256};

const STANDALONE: [usize; 3] = [96_000, 128_000, 160_000];
const LINKED: [usize; 3] = [128_000, 192_000, 256_000];
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("").trim()
}

// Weights are mainline, parent, earlier path, current work, on-demand index.
fn weights(f: &Value) -> [usize; 5] {
    let prior = &f["priorWork"];
    if !prior.is_object() {
        return [65, 0, 0, 25, 10];
    }
    if num(prior) < num(f) {
        return [35, 35, 15, 10, 5];
    }
    let evidence = list(&f["evidence"]).count();
    let size = text(f, "conclusion").chars().take(3601).count();
    if size == 0 && evidence == 0 && matches!(text(f, "verdict"), "" | "active") {
        return [35, 40, 15, 5, 5];
    }
    if size > 3600
        || (size > 0 && evidence > 0)
        || f["knowledge"]["claims"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
    {
        return [25, 30, 10, 30, 5];
    }
    [30, 35, 15, 15, 5]
}

// Count serialized characters including escapes. Never truncate UTF-8 or
// present an excerpt as a complete conclusion.
fn clipped(s: &str, cap: usize) -> String {
    let mut out = String::new();
    let mut left = cap.saturating_sub(3);
    for c in s.chars() {
        let cost = match c {
            '"' | '\\' | '\n' | '\r' | '\t' => 2,
            '\0'..='\x1f' => 6,
            _ => 1,
        };
        if cost > left {
            out.push('…');
            break;
        }
        out.push(c);
        left -= cost;
    }
    out
}
fn fit(row: &mut Value, k: &str, value: Value, budget: usize) -> bool {
    if value.is_null() || value == "" {
        return true;
    }
    if length(row) + k.len() + length(&value) + 8 > budget {
        return false;
    }
    row[k] = value;
    true
}

fn stage(f: &Value, budget: usize) -> Value {
    if !f.is_object() {
        return Value::Null;
    }
    let mut row =
        json!({"experiment":f["experiment"],"version":f["version"],"verdict":f["verdict"]});
    for k in [
        "excerpt",
        "upstreamChanged",
        "unavailableUpstream",
        "snapshotUnavailable",
        "changed",
        "needsReview",
        "relation",
        "sourceRevision",
        "basisRevision",
    ] {
        fit(&mut row, k, f[k].clone(), budget);
    }
    if matches!(text(f, "verdict"), "refute" | "pruned" | "anomaly") {
        row["caution"] = json!("失败、剪枝或反常结果不能作为成立前提");
    }
    // Keep the motivating question and limitations ahead of long conclusions.
    for (key, share) in [("purpose", 4), ("basis", 5), ("summary", 8)] {
        fit(
            &mut row,
            key,
            json!(clipped(text(f, key), budget / share)),
            budget,
        );
    }
    if f["changed"] == true && f["original"].is_object() {
        let original = &f["original"];
        let v = json!({"purpose":clipped(text(original,"purpose"),budget/16),"verdict":original["verdict"],
            "conclusion":clipped(text(original,"conclusion"),budget/9)});
        fit(&mut row, "atCreation", v, budget);
    }
    let mut claims = Vec::new();
    let mut left = (budget.saturating_sub(length(&row))) / 2;
    for claim in list(&f["knowledge"]["claims"]) {
        let cost = length(claim) + 2;
        if cost <= left {
            claims.push(claim);
            left -= cost
        }
    }
    if !claims.is_empty() {
        fit(&mut row, "claims", json!(claims), budget);
    }
    let mut paths = vec![];
    let mut left = budget / 8;
    for path in list(&f["evidence"]).filter_map(Value::as_str) {
        let state = &f["evidenceState"][path];
        // Older helpers sent only the path. Never infer verification from it.
        let status = state["status"].as_str().unwrap_or("unverified");
        let item = json!({"path":path,"status":status});
        let n = length(&item) + 2;
        if n <= left {
            paths.push(item);
            left -= n
        }
    }
    if !paths.is_empty() {
        fit(&mut row, "evidence", json!(paths), budget);
    }
    let room = budget.saturating_sub(length(&row) + 55);
    let s = text(f, "conclusion");
    if !s.is_empty() {
        let mut passage = clipped(s, room);
        if passage != s {
            passage = blocks::excerpt(passage.strip_suffix('…').unwrap_or(&passage));
        }
        if passage != s {
            row["excerpt"] = json!(true)
        }
        if room > 8 {
            row["conclusion"] = json!(passage)
        }
    }
    row
}

fn tokens(s: &str) -> HashSet<String> {
    let mut result = HashSet::new();
    let mut prev = None;
    for c in s.chars().take(3200) {
        if ('\u{3400}'..='\u{9fff}').contains(&c) {
            if let Some(x) = prev {
                result.insert(format!("{x}{c}"));
            }
            prev = Some(c);
        } else {
            prev = None
        }
    }
    for word in s
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|s| s.len() >= 3)
        .take(400)
    {
        result.insert(word.to_ascii_lowercase());
    }
    result
}
struct Passage<'a> {
    doc: &'a str,
    line: usize,
    body: &'a str,
    score: usize,
    size: usize,
}
fn passages<'a>(data: &'a Value, focus: &Value) -> (Vec<Passage<'a>>, bool) {
    let mut query = HashSet::new();
    for s in [
        text(focus, "purpose"),
        text(&focus["priorWork"], "basis"),
        text(&focus["priorWork"], "purpose"),
        text(&data["l0"], "goal"),
        text(data, "summary"),
    ] {
        query.extend(tokens(&clipped(s, 1600)));
    }
    let mut out = vec![];
    let mut skipped = false;
    for doc in ["mainline.md", "baseline.md", "evolution.md"] {
        let body = data["documents"][doc].as_str().unwrap_or("");
        let (mut start, mut line, mut offset) = (0, 1, 0);
        let mut blocks = blocks::Blocks::default();
        let mut heading = 0;
        for (i, s) in body.split_inclusive('\n').enumerate() {
            let trimmed = s.trim();
            offset += s.len();
            if !blocks.advance(s) || (!trimmed.is_empty() && offset < body.len()) {
                continue;
            }
            let part = body[start..offset].trim_end();
            if part.len() > LINKED[2] * 4 {
                skipped = true;
            } else if !part.is_empty() {
                if part.starts_with('#') {
                    heading = tokens(part.lines().next().unwrap_or(""))
                        .intersection(&query)
                        .count()
                        .min(20);
                }
                let score = heading * 3
                    + tokens(part).intersection(&query).count() * 5
                    + usize::from(start == 0) * 2
                    + usize::from(doc == "mainline.md");
                let size = length(&json!(part)) + 90;
                out.push(Passage {
                    doc,
                    line,
                    body: part,
                    score,
                    size,
                });
            }
            start = offset;
            line = i + 2;
        }
        skipped |= !body[start..].trim().is_empty();
    }
    out.sort_by_key(|p| std::cmp::Reverse(p.score));
    (out, skipped)
}

fn spine(data: &Value, parts: &[Passage], budget: usize) -> Value {
    let mut row = json!({"goal":clipped(text(&data["l0"],"goal"),budget/4),
        "summary":clipped(text(data,"summary"),budget/6),"passages":[]});
    let mut left = budget.saturating_sub(length(&row));
    let mut chosen = vec![];
    for p in parts {
        if p.size <= left {
            chosen.push(p);
            left -= p.size
        }
    }
    chosen.sort_by_key(|p| (p.doc, p.line));
    row["passages"] = json!(chosen
        .into_iter()
        .map(|p| json!({"document":p.doc,"start":p.line,"text":p.body}))
        .collect::<Vec<_>>());
    row
}

fn path(f: &Value, budget: usize) -> Value {
    let rows = list(&f["ancestors"]);
    let count = list(&f["ancestors"]).count();
    let mut left = budget.saturating_sub(50);
    let mut entries = vec![];
    for (i, v) in rows.enumerate() {
        let cap = (left / (count - i)).max(320).min(left);
        if cap < 180 {
            break;
        }
        let entry = stage(v, cap);
        let cost = length(&entry) + 2;
        if cost > left {
            break;
        }
        left -= cost;
        entries.push(entry);
    }
    json!({"omitted":count-entries.len(),"nearestFirst":entries})
}

fn index(data: &Value, budget: usize) -> Value {
    let mut row = json!({"eligible":list(&data["l0"]["validLeaves"]).count(),"attachments":list(&data["attachments"]).count(),
        "view":"catalog","detail":"card","document":"section","ancestor":"upstream","attachmentsNotLoaded":[]});
    let mut left = budget.saturating_sub(length(&row));
    for a in list(&data["attachments"]) {
        let size = length(a) + 2;
        if size <= left {
            row["attachmentsNotLoaded"]
                .as_array_mut()
                .unwrap()
                .push(a.clone());
            left -= size
        }
    }
    row
}

pub(super) fn build(data: &Value) -> Result<(Value, Value)> {
    bounded(data, usize::MAX)
}
pub(super) fn bounded(data: &Value, ceiling: usize) -> Result<(Value, Value)> {
    let f = &data["experimentDetail"];
    let weights = weights(f);
    let (parts, skipped) = passages(data, f);
    let mut snap = json!({"contextSchema":2,"version":data["version"],"current":data["current"],"revision":data["revision"],
        "l0":{"mainline":null,"upstream":null,"ancestors":null,"catalog":null,"weights":weights},
        "l1":{"experimentFocus":null},
        "l2":{"onDemandTools":["mainline_read","read_file"],"instructions":"摘录仅供定位。以主线问题与上游未解问题为先，核对条件、局限和变动。用 mainline_read 的 view=upstream 和实验名对照原始依据与现状，view=section 按行续读主线。"}});
    let tiers = if weights[1] > 0 { LINKED } else { STANDALONE };
    let reserve = length(&snap) + 64;
    let mut layers: [Value; 5] = std::array::from_fn(|_| Value::Null);
    let render = |i: usize, budget: usize| match i {
        0 => spine(data, &parts, budget),
        1 => stage(&f["priorWork"], budget),
        2 => path(f, budget),
        3 => stage(f, budget),
        _ => index(data, budget),
    };
    // Probe each allowed layer at most once at the ceiling. This measures only
    // material a renderer can actually emit, without counting raw data, peer
    // bodies or attachments. Recalculate from scratch on every revision.
    let mut demand: [usize; 5] = std::array::from_fn(|i| {
        if weights[i] == 0 {
            0
        } else {
            length(&render(i, tiers[2]))
        }
    });
    // Falling back to a paragraph boundary can hide nearly the whole source
    // during a probe. Count that demand even when only a tiny prefix fits.
    for (i, entry) in [(1, &f["priorWork"]), (3, f)] {
        if weights[i] > 0 {
            demand[i] = demand[i].max(text(entry, "conclusion").chars().take(tiers[2]).count());
        }
    }
    if parts.iter().any(|part| part.size > tiers[2]) {
        demand[0] = tiers[2];
    }
    let requested = reserve + demand.iter().sum::<usize>();
    let limit = tier(requested, tiers).min(ceiling);
    let available = limit.saturating_sub(reserve);
    let pressure = (0..5)
        .max_by_key(|&i| demand[i].saturating_sub(tiers[0] * weights[i] / 100))
        .unwrap();
    let cause = if limit > tiers[0] {
        Some(["mainline", "upstream", "ancestors", "current", "catalog"][pressure])
    } else {
        None
    };
    for i in 0..5 {
        if weights[i] > 0 {
            layers[i] = render(i, available * weights[i] / 100)
        }
    }
    // Keep the first pass stable. Only eligible sources with more material
    // compete for reclaimed space. Never pull in an unrelated experiment.
    let sizes = |rows: &[Value; 5]| {
        rows.each_ref()
            .map(|v| if v.is_null() { 0 } else { length(v) })
    };
    let first = sizes(&layers);
    let upstream = f["priorWork"]["changed"] == true || f["upstreamChanged"] == true;
    let results =
        !text(f, "conclusion").is_empty() || list(&f["knowledge"]["claims"]).next().is_some();
    let mut priority = weights;
    if upstream || demand[1] > available * weights[1] / 100 {
        priority[1] *= 2;
    }
    if list(&f["ancestors"]).count() >= 2 {
        priority[2] *= 2;
    }
    if demand[0] > available * weights[0] / 100
        && parts
            .iter()
            .filter(|p| p.body.contains('$') || p.body.contains(r"\["))
            .take(3)
            .count()
            >= 3
    {
        priority[0] *= 2;
    }
    if results {
        priority[3] *= 2;
    }
    // Measure available growth with the same renderer, including whole
    // paragraphs and escaped text. Bounded rounds keep previews inexpensive.
    let mut free = available.saturating_sub(layers.iter().map(length).sum());
    // Before weighted redistribution, finish the immediate premise when
    // reclaimed space can hold the entire conclusion. Preserve every other
    // layer's initial share, including the mainline question.
    if weights[1] > 0 && !text(&f["priorWork"], "conclusion").is_empty() {
        let used = length(&layers[1]);
        let full = render(1, used + free);
        let cost = length(&full);
        if cost > used && cost <= used + free && full["conclusion"] == f["priorWork"]["conclusion"]
        {
            free -= cost - used;
            layers[1] = full;
        }
    }
    let mut active = priority;
    for _ in 0..5 {
        if free < 8 {
            break;
        }
        let mut candidates: [Option<Value>; 5] = std::array::from_fn(|_| None);
        for i in 0..5 {
            if active[i] == 0 {
                continue;
            }
            let size = length(&layers[i]);
            let candidate = render(i, size + free);
            let next = length(&candidate);
            if next <= size || next > size + free {
                active[i] = 0;
            } else {
                candidates[i] = Some(candidate);
            }
        }
        let total: usize = active.iter().sum();
        if total == 0 {
            break;
        }
        let pool = free;
        let order = [1, 0, 3, 2, 4];
        for i in order {
            let Some(full) = candidates[i].as_ref() else {
                continue;
            };
            let size = length(&layers[i]);
            let quota = pool * active[i] / total;
            if length(full) <= size + quota {
                free -= length(full) - size;
                layers[i] = candidates[i].take().unwrap();
                active[i] = 0;
                continue;
            }
            let candidate = render(i, size + quota);
            let next = length(&candidate);
            if next > size && next <= size + quota {
                layers[i] = candidate;
                free -= next - size;
            }
        }
        if free == pool {
            // A complete paragraph may fit only in the combined remainder.
            if let Some(i) = order
                .into_iter()
                .filter(|&i| active[i] > 0)
                .max_by_key(|&i| active[i])
            {
                let candidate = candidates[i].take().unwrap();
                free -= length(&candidate) - length(&layers[i]);
                layers[i] = candidate;
                active[i] = 0;
            }
        }
    }
    let [mainline, parent, ancestors, current, catalog] = layers;
    snap["l0"]["mainline"] = mainline;
    snap["l0"]["upstream"] = parent;
    snap["l0"]["ancestors"] = ancestors;
    snap["l0"]["catalog"] = catalog;
    snap["l1"]["experimentFocus"] = current;
    let reduced = length(&snap) > limit;
    if reduced {
        // Degenerate escaped filenames and metadata must not prevent opening.
        snap["l0"]["ancestors"] = json!({"omitted":list(&f["ancestors"]).count()});
        snap["l0"]["catalog"] = index(data, 260);
    }
    if length(&snap) > limit {
        snap["l0"]["mainline"] = spine(data, &parts, 4000);
    }
    if length(&snap) > limit {
        snap["l1"]["experimentFocus"] = stage(f, 1200);
        snap["l0"]["upstream"] = stage(&f["priorWork"], 2000);
    }
    let mut valid = json!({});
    for entry in list(&snap["l0"]["ancestors"]["nearestFirst"]).chain([&snap["l0"]["upstream"]]) {
        if let Some(n) = entry["experiment"].as_str() {
            valid[n] = entry.clone()
        }
    }
    let used = length(&snap);
    if used > limit {
        return Err("实验上下文超出字符预算。".into());
    }
    let actual = [
        &snap["l0"]["mainline"],
        &snap["l0"]["upstream"],
        &snap["l0"]["ancestors"],
        &snap["l1"]["experimentFocus"],
        &snap["l0"]["catalog"],
    ]
    .map(|v| if v.is_null() { 0 } else { length(v) });
    // Diagnostic counts live only in the local cursor, outside the model input.
    let partial = reduced
        || skipped
        || snap["l0"]["ancestors"]["omitted"].as_u64().unwrap_or(0) > 0
        || list(&snap["l0"]["mainline"]["passages"]).count() < parts.len()
        || list(&snap["l0"]["ancestors"]["nearestFirst"])
            .chain([&snap["l0"]["upstream"], &snap["l1"]["experimentFocus"]])
            .any(|v| v["excerpt"] == true)
        || (0..5).any(|i| actual[i] < demand[i]);
    let budget = json!({"kind":"experiment","limit":limit,"base":tiers[0],"maximum":tiers[2],"cause":cause,
        "used":used,"sizes":actual,"first":first,"weights":weights,"priority":priority,"deferred":partial});
    let cursor = json!({"policy":2,"budget":budget,"goal":snap["l0"]["mainline"]["goal"],"documents":data["documentTimes"],
        "valid":valid,"focus":snap["l1"]["experimentFocus"],"attachmentRevision":data["attachmentRevision"],
        "projection":format!("{:x}",Sha256::digest(snap["l0"].to_string()))});
    Ok((snap, cursor))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evidence_status_survives_initialization_and_refresh() {
        let mut data = json!({"version":1,"experimentDetail":{"experiment":"E","version":1,
            "evidence":["one","two","legacy"],"evidenceState":{"one":{"status":"unchanged"},"two":{"status":"verified"}}}});
        let (initial, cursor) = build(&data).unwrap();
        let evidence = &initial["l1"]["experimentFocus"]["evidence"];
        assert_eq!(evidence[0]["status"], "unchanged");
        assert_eq!(evidence[1]["status"], "verified");
        assert_eq!(evidence[2]["status"], "unverified");
        data["experimentDetail"]["evidenceState"]["one"]["status"] = json!("verified");
        let (next, updated) = build(&data).unwrap();
        assert_ne!(updated, cursor);
        assert_eq!(
            next["l1"]["experimentFocus"]["evidence"][0]["status"],
            "verified"
        );
        assert!(length(&next) <= STANDALONE[0]);
    }
    #[test]
    fn adaptive_reclaim_and_escaped_accounting() {
        let mut data = json!({"version":3,"l0":{"goal":"为什么？"},
            "experimentDetail":{"version":3,"experiment":"C","conclusion":"数值\n".repeat(14000),
              "priorWork":{"version":3,"experiment":"B","conclusion":"结果".repeat(23000),
                 "changed":true,"original":{"conclusion":"原始测量"}}}});
        let (snap, cursor) = build(&data).unwrap();
        let b = &cursor["budget"];
        assert_eq!(b["priority"], json!([25, 60, 10, 60, 5]));
        assert_eq!(b["used"], length(&snap));
        assert!(length(&snap) <= LINKED[0] && length(&snap) > 64000);
        assert_eq!(
            snap["l0"]["upstream"]["atCreation"]["conclusion"],
            "原始测量"
        );
        for i in [1, 3] {
            assert!(b["sizes"][i].as_u64() > b["first"][i].as_u64());
        }
        assert_eq!(b["sizes"][3], length(&snap["l1"]["experimentFocus"]));
        assert!(!snap.to_string().contains("priority"));
        assert_eq!(build(&data).unwrap().1, cursor);
        data["experimentDetail"]["priorWork"] = Value::Null;
        let (_, c) = build(&data).unwrap();
        assert_eq!(c["budget"]["sizes"][1], 0);
        assert_eq!(c["budget"]["sizes"][2], 0);
        let row = stage(
            &json!({"experiment":"C","conclusion":format!("第一段。\n\n$$\n{}", "x".repeat(4000))}),
            500,
        );
        assert_eq!(row["conclusion"], "第一段。\n\n…");
    }
    #[test]
    fn tiers_follow_eligible_demand_and_shrink() {
        let mut data = json!({"version":2,"l0":{"validLeaves":[{"summary":"private".repeat(100000)}]},
            "experimentDetail":{"version":2,"experiment":"E","conclusion":"短文"}});
        for (size, limit) in [(8, 96000), (110000, 128000), (180000, 160000), (4, 96000)] {
            data["experimentDetail"]["conclusion"] = json!("字".repeat(size));
            let (s, c) = build(&data).unwrap();
            assert_eq!(c["budget"]["limit"], limit);
            assert_eq!(c["budget"]["used"], length(&s));
            assert!(length(&s) <= limit);
            assert!(!s.to_string().contains("private"));
        }
        for edition in [1, 2] {
            for (size, limit) in [
                (10, 128000),
                (151000, 192000),
                (300000, 256000),
                (0, 128000),
            ] {
                data["experimentDetail"]["priorWork"] =
                    json!({"experiment":"D","version":edition,"conclusion":"上".repeat(size)});
                let (s, c) = build(&data).unwrap();
                assert_eq!(c["budget"]["limit"], limit);
                assert_eq!(c["budget"]["deferred"], size > limit);
                assert!(length(&s) <= limit);
                if limit > 128000 {
                    assert_eq!(c["budget"]["cause"], "upstream");
                }
            }
        }
    }
    #[test]
    fn paragraph_fallback_preserves_demand_and_deferral() {
        let mut data = json!({"version":2,"experimentDetail":{"version":2,"experiment":"E",
            "conclusion":format!("摘要。\n\n{}", "字".repeat(190000))}});
        let (_, c) = build(&data).unwrap();
        assert_eq!(c["budget"]["limit"], 160000);
        assert_eq!(c["budget"]["deferred"], true);
        data["experimentDetail"]["conclusion"] = Value::Null;
        data["documents"] = json!({"mainline.md":"a".repeat(1100000)});
        assert_eq!(build(&data).unwrap().1["budget"]["deferred"], true);
    }
    #[test]
    fn direct_parent_finishes_before_competing_results() {
        let d = json!({"version":2,"experimentDetail":{"version":2,"experiment":"E",
            "conclusion":"x".repeat(220000),"priorWork":{"experiment":"P","version":2,"conclusion":"证".repeat(148000)}}});
        let (snap, c) = build(&d).unwrap();
        assert_eq!(
            snap["l0"]["upstream"]["conclusion"],
            d["experimentDetail"]["priorWork"]["conclusion"]
        );
        assert_eq!(snap["l1"]["experimentFocus"]["excerpt"], true);
        assert_eq!(c["budget"]["limit"], 256000);
    }
    #[test]
    fn staged_weights_and_isolation() {
        let mut data = json!({"contextSchema":2,"version":3,"l0":{"goal":"控制误差","validLeaves":[{"experiment":"private-sibling","summary":"sibling-secret"}]},
        "documents":{"mainline.md":format!("{}\n\n# 泛化条件\n\n关键依据：泛化条件需验证。", "不相关内容。\n\n".repeat(5000))},
        "experimentDetail":{"version":3,"experiment":"d","purpose":"复核泛化条件","verdict":"active"}});
        assert_eq!(weights(&data["experimentDetail"]), [65, 0, 0, 25, 10]);
        data["experimentDetail"]["priorWork"] = json!({"version":3,"experiment":"c","purpose":"验证上界","basis":"尚未验证泛化条件","verdict":"refute","changed":true,"original":{"conclusion":"旧上界"},"conclusion":"\\\n试验".repeat(18000)});
        data["experimentDetail"]["ancestors"]=json!((0..120).map(|i|json!({"version":3,"experiment":format!("A{i}"),"purpose":"前提","conclusion":"旧结论".repeat(500)})).collect::<Vec<_>>());
        for (ver, body, expected) in [
            (3, "", [35, 40, 15, 5, 5]),
            (3, "观测", [30, 35, 15, 15, 5]),
            (3, "阶段", [25, 30, 10, 30, 5]),
            (2, "", [35, 35, 15, 10, 5]),
        ] {
            data["experimentDetail"]["priorWork"]["version"] = json!(ver);
            data["experimentDetail"]["conclusion"] =
                json!(body.repeat(if body == "阶段" { 5000 } else { 1 }));
            let (s, c) = build(&data).unwrap();
            assert_eq!(s["l0"]["weights"], json!(expected));
            assert!(length(&s) <= LINKED[2]);
            assert!(s.to_string().contains("关键依据"));
            assert!(s["l0"]["upstream"]["caution"].is_string());
            assert!(s["l0"]["upstream"]["atCreation"].is_object());
            assert_eq!(s["l0"]["ancestors"]["nearestFirst"][0]["experiment"], "A0");
            assert!(!s.to_string().contains("sibling-secret"));
            assert!(c["valid"]["c"].is_object());
        }
    }
}
