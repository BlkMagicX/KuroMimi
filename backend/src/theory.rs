use crate::host::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    io::{Read, Seek, Write},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

// A small arithmetic grammar, with right-associative powers and no evaluation of code.
struct Arithmetic<'a> {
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
    fn expression(&mut self, min: u8, depth: u8) -> Option<f64> {
        if depth >= 64 {
            return None;
        }
        self.budget = self.budget.checked_sub(1)?;
        let mut v = if self.take("-") {
            -self.expression(3, depth + 1)?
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
                "pi" => std::f64::consts::PI,
                "e" => std::f64::consts::E,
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
                    s[..len].parse::<f64>().ok()?
                }
                _ => {
                    self.take("(").then_some(())?;
                    let x = self.expression(0, depth + 1)?;
                    self.take(")").then_some(())?;
                    match name {
                        "sqrt" => x.sqrt(),
                        "exp" => x.exp(),
                        "log" => x.ln(),
                        "sin" => x.sin(),
                        "cos" => x.cos(),
                        "tan" => x.tan(),
                        "abs" => x.abs(),
                        _ => return None,
                    }
                }
            }
        };
        loop {
            if !v.is_finite() {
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
            v = match op {
                "**" => v.powf(rhs),
                "*" => v * rhs,
                "/" => v / rhs,
                "+" => v + rhs,
                "-" => v - rhs,
                _ => return None,
            };
        }
        Some(v)
    }
}
pub fn math(s: &str) -> Result<Value> {
    if s.len() > 1024 {
        return Err("算式过长。".into());
    }
    let mut parser = Arithmetic {
        rest: s,
        budget: 128,
    };
    let value = parser
        .expression(0, 0)
        .filter(|_| parser.rest.is_empty())
        .ok_or("请使用简短的实数算式，幂运算使用 **。")?;
    Ok(text_result(json!({"value":value})))
}

fn pdf_text(bytes: &[u8]) -> Result<String> {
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
    let child = spawn(Command::new("pdftotext").args(["-", "-"]));
    #[cfg(target_os="macos")]
    let child=child.or_else(|_|spawn(Command::new("/usr/bin/osascript").args(["-l","JavaScript","-e",
        "ObjC.import('PDFKit'); const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile; ObjC.unwrap($.PDFDocument.alloc.initWithData(data).string) || ''"])));
    let mut child = child.map_err(|_| "无法提取 PDF，请使用面板引用页面。")?;
    let start = Instant::now();
    while child.try_wait()?.is_none() {
        if start.elapsed() > Duration::from_secs(15) || output.metadata()?.len() > 16 << 20 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("PDF 过大或读取超时。".into());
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
    if text.trim().is_empty() {
        return Err("没有可提取的文字，请使用面板引用 PDF 页面。".into());
    }
    Ok(text)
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
            let text = pdf_text(&STANDARD.decode(image.as_str().ok_or("无效文档。")?)?)?;
            let skip = args["start"].as_u64().unwrap_or(1) - 1;
            let lines = args["lines"].as_u64().unwrap_or(200).min(2000);
            let text = text
                .lines()
                .skip(skip as usize)
                .take(lines as usize)
                .collect::<Vec<_>>()
                .join("\n");
            return Ok(Some(text_result(
                json!({"text":text.chars().take(150000).collect::<String>(),"revision":data["revision"]}),
            )));
        }
        let mime = data["mime"].clone();
        return Ok(Some(
            json!({"content":[{"type":"image","mimeType":mime,"data":image}],"structuredContent":{"mime":mime,"revision":data["revision"]}}),
        ));
    }
    Ok(Some(reply))
}
