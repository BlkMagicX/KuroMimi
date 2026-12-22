//! Follow an RFC 6901 path without materializing siblings.
use super::*;
use serde::de::{
    Deserialize, DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor,
};

#[derive(Clone, Copy)]
struct Select<'a>(&'a [String]);
impl<'de> DeserializeSeed<'de> for Select<'_> {
    type Value = Option<V>;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        if self.0.is_empty() {
            V::deserialize(d).map(Some)
        } else {
            d.deserialize_any(self)
        }
    }
}
impl<'de> Visitor<'de> for Select<'_> {
    type Value = Option<V>;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("an object or array on the requested path")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut selected = None;
        while let Some(key) = map.next_key::<String>()? {
            if key == self.0[0] {
                selected = map.next_value_seed(Select(&self.0[1..]))?;
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(selected)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let target = self.0[0]
            .parse::<usize>()
            .ok()
            .filter(|i| i.to_string() == self.0[0]);
        let mut selected = None;
        for i in 0.. {
            if Some(i) == target {
                let Some(item) = seq.next_element_seed(Select(&self.0[1..]))? else {
                    break;
                };
                selected = item;
            } else if seq.next_element::<IgnoredAny>()?.is_none() {
                break;
            }
        }
        Ok(selected)
    }
}
pub(super) fn read(reader: impl io::Read, path: &str) -> R<V> {
    let parts = path
        .strip_prefix('/')
        .ok_or("请核对 JSON 路径。")?
        .split('/')
        .map(|s| s.replace("~1", "/").replace("~0", "~"))
        .collect::<Vec<_>>();
    let mut parser = serde_json::Deserializer::from_reader(reader);
    let value = Select(&parts)
        .deserialize(&mut parser)?
        .ok_or("字段不存在。")?;
    parser.end()?;
    Ok(value)
}
#[test]
fn projection() -> R<()> {
    let raw = r#"{"ignore":[1,{"a":2}],"~":[null,{"a/b":12345678901234567890123}],"tail":true}"#;
    assert_eq!(
        read(raw.as_bytes(), "/~0/1/a~1b")?.to_string(),
        "12345678901234567890123"
    );
    assert_eq!(read(raw.as_bytes(), "/~0/0")?, V::Null);
    assert!(read(raw.as_bytes(), "/~0/01").is_err());
    assert!(read(raw.as_bytes(), "/~0/3").is_err());
    Ok(())
}
