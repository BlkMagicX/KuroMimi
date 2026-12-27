//! Shared streaming boundaries for Markdown, display math and LaTeX proofs.
//! Oversized atomic blocks stay available by reference instead of being split.
#[derive(Default)]
pub(crate) struct Blocks {
    fence: Option<(u8, usize)>,
    math: Option<&'static str>,
    envs: usize,
}
impl Blocks {
    pub(crate) fn advance(&mut self, line: &str) -> bool {
        let s = line.trim_start();
        if let Some(&ch) = s.as_bytes().first().filter(|c| matches!(**c, b'~' | b'`')) {
            let n = s.bytes().take_while(|b| *b == ch).count();
            if let Some((mark, len)) = self.fence {
                if ch == mark && n >= len && s[n..].trim().is_empty() {
                    self.fence = None;
                }
                return self.fence.is_none();
            }
            if n >= 3 && self.math.is_none() {
                self.fence = Some((ch, n));
                return false;
            }
        }
        if self.fence.is_some() {
            return false;
        }
        let mut rest = s;
        while let Some(i) = rest.find(['\\', '$', '`']) {
            rest = &rest[i..];
            if let Some(end) = self.math {
                if let Some(t) = rest.strip_prefix(end) {
                    self.math = None;
                    rest = t;
                    continue;
                }
            } else {
                if rest.starts_with('`') {
                    let n = rest.bytes().take_while(|&b| b == b'`').count();
                    let mark = &rest[..n];
                    rest = &rest[n..];
                    if let Some((_, tail)) = rest.split_once(mark) {
                        rest = tail
                    }
                    continue;
                }
                if let Some(t) = rest.strip_prefix(r"\begin{") {
                    self.envs += 1;
                    rest = t;
                    continue;
                }
                if let Some(t) = rest.strip_prefix(r"\end{") {
                    self.envs = self.envs.saturating_sub(1);
                    rest = t;
                    continue;
                }
                if let Some((start, end)) =
                    [("$$", "$$"), ("$", "$"), (r"\[", r"\]"), (r"\(", r"\)")]
                        .into_iter()
                        .find(|(m, _)| rest.starts_with(m))
                {
                    self.math = Some(end);
                    rest = &rest[start.len()..];
                    continue;
                }
            }
            rest = if rest.starts_with(r"\\") || rest.starts_with(r"\$") {
                &rest[2..]
            } else {
                &rest[1..]
            };
        }
        self.math.is_none() && self.envs == 0
    }
}
// Prefer a complete paragraph. If a single long paragraph is plain prose,
// a marked excerpt is more helpful than an empty result.
pub(crate) fn excerpt(prefix: &str) -> String {
    let mut blocks = Blocks::default();
    let (mut offset, mut end, mut line_end) = (0, 0, 0);
    for line in prefix.split_inclusive('\n') {
        offset += line.len();
        if blocks.advance(line) {
            line_end = offset;
            if line.trim().is_empty() {
                end = offset;
            }
        }
    }
    format!("{}…", &prefix[..if end > 0 { end } else { line_end }])
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keep_proof_and_math_whole() {
        for start in ["\\begin{proof}", "\\[", "$$", "~~~rust", "$x+", "````js"] {
            assert_eq!(excerpt(&format!("ok\n{start}\n\nbad")), "ok\n…");
        }
        let mut blocks = Blocks::default();
        assert!(!blocks.advance("\\begin{proof}"));
        assert!(!blocks.advance("\\begin{align*}a=1\\end{align*}"));
        assert!(blocks.advance("\\end{proof}"));
        assert!(blocks.advance(r"\$ and `$x`"));
    }
}
