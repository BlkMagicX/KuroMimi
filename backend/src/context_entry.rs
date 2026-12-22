// Compiled into both the workspace helper and the desktop preview.
// A missing short abstract must never split a formula or silently drop a condition.
use serde_json::{json, Value};
pub fn entry(version: u64, name: &str, leaf: &Value, conclusion: &str) -> Value {
    let content = conclusion.trim();
    let summary = leaf["summary"].as_str().filter(|s| !s.trim().is_empty());
    let fallback = if content.chars().count() <= 120 {
        content
    } else {
        ""
    };
    let review = leaf["needsReview"] == true;
    let claims = leaf["knowledge"]["claims"]
        .as_array()
        .is_some_and(|v| !v.is_empty());
    let directory_only = review || (!claims && summary.is_none() && fallback.is_empty());
    json!({"version":version,"experiment":name,"verdict":leaf["verdict"],"purpose":leaf["hypothesis"].as_str().unwrap_or_default(),
        "summary":summary.unwrap_or(fallback),"experimentId":leaf["experimentId"],"sourceRevision":leaf["sourceRevision"],
        "knowledge":leaf["knowledge"],"needsReview":review,"directoryOnly":directory_only})
}
