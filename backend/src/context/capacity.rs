//! Use only native, binding-scoped capacity reports. Never infer a model
//! window from a display name, a transcript, a tool argument or a total bill.
use super::*;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Capacity(pub usize);
impl Capacity {
    pub const UNKNOWN: Self = Self(usize::MAX);
    pub fn read(event: &Value) -> Self {
        let usage = &event["tokenUsage"];
        let window = usage["modelContextWindow"]
            .as_u64()
            .or_else(|| event["modelContextWindow"].as_u64())
            .or_else(|| event["model_context_window"].as_u64());
        let Some(size) = window.filter(|v| (1..=100_000_000).contains(v)) else {
            return Self::UNKNOWN;
        };
        let remaining = usage["remainingTokens"]
            .as_u64()
            .or_else(|| event["remainingTokens"].as_u64())
            .or_else(|| event["remaining_tokens"].as_u64());
        let last = usage["last"]["totalTokens"]
            .as_u64()
            .map(|used| size.saturating_sub(used));
        let Some(left) = remaining
            .filter(|n| *n <= size)
            .into_iter()
            .chain(last)
            .min()
        else {
            return Self::UNKNOWN;
        };
        // Leave at least a quarter for reasoning, outputs and tools. UTF-8
        // bytes conservatively bound text cost without assuming a tokenizer.
        Self(left.saturating_sub((left / 4).max(4096)) as usize)
    }
    pub fn after(self, bytes: usize) -> Self {
        if self.0 == usize::MAX {
            self
        } else {
            Self(self.0.saturating_sub(bytes))
        }
    }
    pub fn fit(self, data: &Value, focus: &str) -> Result<Option<(Value, Value)>> {
        if data["contextSchema"] != 2 {
            return Ok(None);
        }
        let mut cap = self.0;
        for _ in 0..5 {
            if cap < 2048 {
                break;
            }
            let (snap, mut cursor) = if focus.is_empty() {
                v2_snapshot(data.clone(), focus, cap)?
            } else if data["experimentDetail"]["experiment"] == focus {
                progression::bounded(data, cap)?
            } else {
                return Ok(None);
            };
            let bytes = snap.to_string().len();
            if bytes <= self.0 {
                cursor["budget"]["hostLimited"] = json!(true);
                return Ok(Some((snap, cursor)));
            }
            cap = (length(&snap) * self.0 / bytes).min(cap * 9 / 10);
        }
        Ok(None)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn measured_room_only() {
        for v in [
            json!({}),
            json!({"modelContextWindow":10000}),
            json!({"model_context_window":10000,"remaining_tokens":12000}),
            json!({"tokenUsage":{"modelContextWindow":10000,"total":{"totalTokens":8000}}}),
        ] {
            assert_eq!(Capacity::read(&v).0, usize::MAX)
        }
        let c = Capacity::read(
            &json!({"tokenUsage":{"modelContextWindow":100000,"last":{"totalTokens":60000}}}),
        );
        assert_eq!(c.0, 30000);
        assert_eq!(
            Capacity::read(&json!({"model_context_window":90000,"remaining_tokens":3000})).0,
            0
        );
        let data = json!({"contextSchema":2,"version":1,"l0":{"goal":"说明"},"documents":{"mainline.md":"中文段落。\n\n".repeat(40000)},"experimentDetail":{"version":1,"experiment":"E","conclusion":"实测".repeat(90000)}});
        for n in ["", "E"] {
            let (s, cursor) = c.fit(&data, n).unwrap().unwrap();
            assert!(s.to_string().len() <= c.0);
            assert_eq!(cursor["budget"]["hostLimited"], true);
            assert_eq!(cursor["budget"]["deferred"], true);
            assert!(c.after(c.0).fit(&data, n).unwrap().is_none());
        }
    }
}
