use crate::host::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    io::{Read, Seek, Write},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

mod verify;

pub fn math_check(host: &Host, a: &Value) -> Result<Value> {
    let expression = field(a, "expression")?;
    match a["engine"].as_str().unwrap_or("builtin") {
        "builtin" => math(expression),
        engine @ ("python" | "sympy" | "lean") => verify::run(host, engine, expression),
        _ => Err("未知数学验证器。".into()),
    }
}

// A small arithmetic grammar, with right-associative powers and no evaluation of code.
// Coefficients in ascending powers of x. Scalar expressions use degree zero.
struct Polynomial(Vec<f64>);
impl Polynomial {
    fn constant(v: f64) -> Self {
        Self(vec![v])
    }
    fn scalar(&self) -> Option<f64> {
        (self.0.len() == 1).then_some(self.0[0])
    }
    fn normalize(&mut self) -> Option<()> {
        while self.0.len() > 1 && self.0.last() == Some(&0.0) {
            self.0.pop();
        }
        self.0.iter().all(|v| v.is_finite()).then_some(())
    }
    fn product(&self, other: &Self, budget: &mut usize) -> Option<Self> {
        let n = self.0.len() + other.0.len() - 1;
        if n > 1025 {
            return None;
        }
        *budget = budget.checked_sub(self.0.len() * other.0.len())?;
        let mut out = vec![0.; n];
        for (i, a) in self.0.iter().enumerate() {
            for (j, b) in other.0.iter().enumerate() {
                out[i + j] += a * b;
            }
        }
        let mut p = Self(out);
        p.normalize()?;
        Some(p)
    }
    fn combine(mut self, op: &str, rhs: Self, budget: &mut usize) -> Option<Self> {
        match op {
            "+" | "-" => {
                self.0.resize(self.0.len().max(rhs.0.len()), 0.);
                for (x, y) in self.0.iter_mut().zip(rhs.0) {
                    *x += if op == "+" { y } else { -y };
                }
            }
            "*" => return self.product(&rhs, budget),
            "/" => {
                let d = rhs.scalar()?;
                for x in &mut self.0 {
                    *x /= d;
                }
            }
            "**" => {
                let e = rhs.scalar()?;
                if let Some(a) = self.scalar() {
                    return Some(Self::constant(a.powf(e)));
                }
                if e.fract() != 0. || !(0.0..=1024.).contains(&e) {
                    return None;
                }
                let mut p = Self::constant(1.);
                for _ in 0..e as usize {
                    p = p.product(&self, budget)?;
                }
                return Some(p);
            }
            _ => return None,
        }
        self.normalize()?;
        Some(self)
    }
    fn derivative(self) -> Self {
        if self.0.len() == 1 {
            return Self::constant(0.);
        }
        Self(
            self.0
                .into_iter()
                .enumerate()
                .skip(1)
                .map(|(i, c)| c * i as f64)
                .collect(),
        )
    }
}
struct Arithmetic<'a> {
    products: usize,
    rest: &'a str,
    budget: u16,
}
impl Arithmetic<'_> {
    fn take(&mut self, token: &str) -> bool {
        self.rest = self.rest.trim_start();
        if let Some(s) = self.rest.strip_prefix(token) {
            self.rest = s;
            true
        } else {
            false
        }
    }
    fn expression(&mut self, min: u8, depth: u8) -> Option<Polynomial> {
        if depth >= 64 {
            return None;
        }
        self.budget = self.budget.checked_sub(1)?;
        let mut v = if self.take("-") {
            Polynomial::constant(-1.)
                .product(&self.expression(3, depth + 1)?, &mut self.products)?
        } else if self.take("+") {
            self.expression(3, depth + 1)?
        } else if self.take("(") {
            let n = self.expression(0, depth + 1)?;
            self.take(")").then_some(n)?
        } else {
            let len = self
                .rest
                .bytes()
                .take_while(u8::is_ascii_alphabetic)
                .count();
            let (name, s) = self.rest.split_at(len);
            self.rest = s;
            match name {
                "x" => Polynomial(vec![0., 1.]),
                "pi" => Polynomial::constant(std::f64::consts::PI),
                "e" => Polynomial::constant(std::f64::consts::E),
                "" => {
                    let mut len = s
                        .bytes()
                        .take_while(|b| b.is_ascii_digit() || *b == b'.')
                        .count();
                    if s[len..].starts_with(['e', 'E']) {
                        len += 1;
                        if s[len..].starts_with(['+', '-']) {
                            len += 1;
                        }
                        len += s[len..].bytes().take_while(u8::is_ascii_digit).count();
                    }
                    self.rest = &s[len..];
                    Polynomial::constant(s[..len].parse::<f64>().ok()?)
                }
                _ => {
                    self.take("(").then_some(())?;
                    let x = self.expression(0, depth + 1)?;
                    self.take(")").then_some(())?;
                    if name == "diff" {
                        x.derivative()
                    } else {
                        let x = x.scalar()?;
                        Polynomial::constant(match name {
                            "sqrt" => x.sqrt(),
                            "exp" => x.exp(),
                            "log" => x.ln(),
                            "sin" => x.sin(),
                            "cos" => x.cos(),
                            "tan" => x.tan(),
                            "abs" => x.abs(),
                            _ => return None,
                        })
                    }
                }
            }
        };
        loop {
            if v.normalize().is_none() {
                return None;
            }
            self.rest = self.rest.trim_start();
            let (left, right, len) = match self.rest.as_bytes() {
                [b'*', b'*', ..] => (4, 3, 2),
                [b'*' | b'/', ..] => (2, 3, 1),
                [b'+' | b'-', ..] => (1, 2, 1),
                _ => break,
            };
            if left < min {
                break;
            }
            let (op, s) = self.rest.split_at(len);
            self.rest = s;
            let rhs = self.expression(right, depth + 1)?;
            v = v.combine(op, rhs, &mut self.products)?;
        }
        Some(v)
    }
}
pub fn math(s: &str) -> Result<Value> {
    if s.len() > 1 << 20 {
        return Err("算式过长。".into());
    }
    let mut parser = Arithmetic {
        rest: s,
        budget: 16384,
        products: 2_000_000,
    };
    let value = parser
        .expression(0, 0)
        .filter(|_| parser.rest.is_empty())
        .ok_or("请使用有效的实数算式，幂运算使用 **。")?;
    Ok(text_result(
        if s.split(|c: char| !c.is_ascii_alphabetic())
            .any(|n| n == "x")
        {
            json!({"variable":"x","coefficients":value.0,"order":"ascending"})
        } else {
            json!({"value":value.scalar()})
        },
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_symbolic_math() {
        assert_eq!(
            math("diff((x+1)**3 - x)").unwrap()["structuredContent"]["coefficients"],
            json!([2., 6., 3.])
        );
        assert!(math("x**100000000").is_err());
        assert!(math("1/(x-x)").is_err());
        assert_eq!(
            math("sin(pi/2)+2**-2").unwrap()["structuredContent"]["value"],
            1.25
        );
    }
}

fn pdf_text(bytes: &[u8], page: u64) -> Result<(String, bool)> {
    let mut input = tempfile::tempfile()?;
    input.write_all(bytes)?;
    input.rewind()?;
    let output = tempfile::tempfile()?;
    let spawn = |command: &mut Command| -> std::io::Result<_> {
        command
            .stdin(input.try_clone()?)
            .stdout(output.try_clone()?)
            .stderr(Stdio::null())
            .spawn()
    };
    // Poppler emits a form feed after each page. Request one page of
    // lookahead to distinguish a blank page from the end of the document.
    let child = spawn(Command::new("pdftotext").args([
        "-enc",
        "UTF-8",
        "-f",
        &page.to_string(),
        "-l",
        &(page + 1).to_string(),
        "-",
        "-",
    ]));
    #[cfg(target_os = "macos")]
    let child = child.or_else(|_| {
        spawn(Command::new("/usr/bin/osascript").args([
            "-l",
            "JavaScript",
            "-e",
            r#"ObjC.import('PDFKit');
        function run(argv) {
            const data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
            const doc=$.PDFDocument.alloc.initWithData(data);
            const page=Number(argv[0]);
            if (!doc || page>doc.pageCount) throw Error("Invalid PDF page");
            const text=ObjC.unwrap(doc.pageAtIndex(page-1).string) || "";
            return text.replace(/\f/g,"\n")+String.fromCharCode(12)+(page<doc.pageCount?"more":"");
        }"#,
            &page.to_string(),
        ]))
    });
    let mut child = child.map_err(|_| "无法提取 PDF，请使用面板引用页面。")?;
    let timeout = std::env::var("KUROMIMI_PDF_TIMEOUT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(60u64)
        .clamp(5, 3600);
    let start = Instant::now();
    while child.try_wait()?.is_none() {
        if start.elapsed() > Duration::from_secs(timeout) || output.metadata()?.len() > 16 << 20 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("当前 PDF 页过大或读取超时。".into());
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    if !child.wait()?.success() || output.metadata()?.len() > 16 << 20 {
        return Err("无法提取 PDF 文字。".into());
    }
    let mut out = output;
    out.rewind()?;
    let mut text = String::new();
    out.read_to_string(&mut text)?;
    let (body, more) = text.split_once('\x0c').ok_or("无法确认 PDF 页码。")?;
    Ok((
        body.to_owned(),
        more.contains('\x0c') || !more.trim().is_empty(),
    ))
}

fn pdf_window(text: &str, page: u64, more: bool, args: &Value, revision: &Value) -> Value {
    let start = args["start"].as_u64().unwrap_or(1).max(1);
    let column = args["column"].as_u64().unwrap_or(0) as usize;
    let lines = args["lines"].as_u64().unwrap_or(200).clamp(1, 2000) as usize;
    let mut body = String::new();
    let mut next = Value::Null;
    let mut budget = 150000;
    for (index, line) in text
        .split_inclusive('\n')
        .skip((start - 1) as usize)
        .enumerate()
    {
        let offset = if index == 0 { column } else { 0 };
        if index >= lines || budget == 0 {
            next = json!({"pdfPage":page,"start":start+index as u64,"column":offset});
            break;
        }
        let mut chars = line.chars().skip(offset);
        let count = chars.clone().take(budget).count();
        body.extend(chars.by_ref().take(count));
        budget -= count;
        if chars.next().is_some() {
            next = json!({"pdfPage":page,"start":start+index as u64,"column":offset+count});
            break;
        }
    }
    if next.is_null() && more {
        next = json!({"pdfPage":page+1,"start":1,"column":0});
    }
    if next.is_object() && revision.is_string() {
        next["expectedRevision"] = revision.clone();
    }
    json!({"pdfPage":page,"text":body,"revision":revision,"more":!next.is_null(),"next":next,"noText":text.trim().is_empty()})
}

#[cfg(test)]
mod pdf_tests {
    use super::*;
    #[test]
    fn page_and_column_continuation() {
        let body = format!("{}结束\n末行", "长".repeat(150000));
        let rev = json!("r");
        let first = pdf_window(&body, 2, true, &json!({}), &rev);
        assert_eq!(first["next"]["column"], 150000);
        let second = pdf_window(&body, 2, true, &first["next"], &rev);
        assert_eq!(second["text"], "结束\n末行");
        assert_eq!(second["next"]["expectedRevision"], "r");
        assert_eq!(second["next"]["pdfPage"], 3);
        let blank = pdf_window("", 3, false, &second["next"], &rev);
        assert_eq!(blank["more"], false);
        assert_eq!(blank["noText"], true);
    }
}

pub fn read(
    h: &Host,
    remote: &mut crate::remote::Connection,
    mut args: Value,
) -> Result<Option<Value>> {
    let op = match field(&args, "operation")? {
        "documents" => "mainline_read",
        "read" => "read_file",
        "list" => "list_files",
        "search" => "search_files",
        _ => return Err("未知查阅方式。".into()),
    };
    let fields = args.as_object_mut().unwrap();
    fields.remove("operation");
    let page = fields.remove("pdfPage").and_then(|v| v.as_u64());
    if page.is_some() && op != "read_file" {
        return Err("页码仅适用于 PDF 查阅。".into());
    }
    let scope = fields
        .remove("registration")
        .ok_or("请从 KuroMimi 打开已绑定的主线对话。")?;
    let ceiling = fields.remove("ceiling").ok_or("缺少主线版本。")?;
    let owner = fields.remove("boundExperiment").ok_or("缺少主线归属。")?;
    if op == "mainline_read" {
        args["id"] = scope.clone();
    }
    validate(h.schema(op)?, &args)?;
    args["ceiling"] = ceiling;
    if op != "mainline_read" {
        args["registration"] = scope;
        args["boundExperiment"] = owner;
    }
    let Some(mut reply) = remote.read(h, op, &args)? else {
        return Ok(None);
    };
    let data = &mut reply["structuredContent"];
    if let Some(image) = data.get_mut("image").map(Value::take) {
        if data["mime"] == "application/pdf" {
            let page = page.unwrap_or(1);
            let (text, more) =
                pdf_text(&STANDARD.decode(image.as_str().ok_or("无效文档。")?)?, page)?;
            return Ok(Some(text_result(pdf_window(
                &text,
                page,
                more,
                &args,
                &data["revision"],
            ))));
        }
        let mime = data["mime"].clone();
        return Ok(Some(
            json!({"content":[{"type":"image","mimeType":mime,"data":image}],"structuredContent":{"mime":mime,"revision":data["revision"]}}),
        ));
    }
    Ok(Some(reply))
}
