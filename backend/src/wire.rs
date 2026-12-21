use serde_json::{json, Value};
// The existing workspace verifier signs sorted JSON with Python's default
// separators and ASCII escaping. Do not change the wire format in one client.
pub fn wire(v: &Value) -> String {
    match v {
        Value::Object(m) => {
            let mut keys = m.keys().collect::<Vec<_>>();
            keys.sort();
            let parts = keys
                .into_iter()
                .map(|key| format!("{}: {}", wire(&json!(key)), wire(&m[key])))
                .collect::<Vec<_>>();
            format!("{{{}}}", parts.join(", "))
        }
        Value::Array(a) => format!("[{}]", a.iter().map(wire).collect::<Vec<_>>().join(", ")),
        _ => {
            let mut out = String::new();
            for n in v.to_string().encode_utf16() {
                if n >= 127 {
                    out.push_str(&format!("\\u{n:04x}"))
                } else {
                    out.push(n as u8 as char)
                }
            }
            out
        }
    }
}
