// Shared by the workspace helper and the desktop preview. A fallback is never
// persisted as a generated summary, nor used to bypass a stale knowledge card.
use super::blocks::Blocks;
use serde_json::{json, Value};

pub const MAX_DIRECTORY: usize = 192_000;

// Count serialized characters (including JSON escapes) and keep a whole
// paragraph boundary outside a code fence, formula or proof.
pub fn passage(content: &str, limit: usize) -> &str {
    let mut blocks = Blocks::default();
    let (mut used, mut end, mut offset) = (0, 0, 0);
    for line in content.split_inclusive('\n') {
        for ch in line.chars() {
            used += match ch {
                '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
                '\0'..='\u{1f}' => 6,
                _ => 1,
            };
            if used > limit {
                return content[..end].trim_end();
            }
        }
        offset += line.len();
        if blocks.advance(line) && line.trim().is_empty() {
            end = offset;
        }
    }
    content
}

pub fn entry(
    version: u64,
    name: &str,
    leaf: &Value,
    conclusion: &str,
    remaining: &mut usize,
) -> Value {
    let content = conclusion.trim();
    let summary = leaf["summary"].as_str().filter(|s| !s.trim().is_empty());
    let review = leaf["needsReview"] == true;
    let claims = leaf["knowledge"]["claims"]
        .as_array()
        .is_some_and(|v| !v.is_empty());
    let short = !review && content.chars().take(121).count() <= 120;
    let mut item = json!({"version":version,"experiment":name,"verdict":leaf["verdict"],"purpose":leaf["hypothesis"].as_str().unwrap_or_default(),
        "summary":summary.unwrap_or(if short {content} else {""}),"experimentId":leaf["experimentId"],"sourceRevision":leaf["sourceRevision"],
        "knowledge":leaf["knowledge"],"needsReview":review,"directoryOnly":review});
    if !review && !claims && summary.is_none() && !short {
        let body = passage(content, *remaining);
        if body.is_empty() {
            item["directoryOnly"] = json!(true);
        } else {
            *remaining -= body.chars().count();
            item["conclusion"] = json!(body);
            if body.len() < content.len() {
                item["conclusionPartial"] = json!(true);
            }
        }
    }
    item
}
