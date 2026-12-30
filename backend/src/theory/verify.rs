// Optional local verifiers always start in an empty private directory. A request
// can only choose the engine and expression, never a program, arguments or cwd.
use super::*;
use std::path::{Path, PathBuf};

fn program(host: &Host, engine: &str) -> Result<PathBuf> {
    let key = if engine == "lean" { "lean" } else { "python" };
    let policy = optional(&host.root.join("config/mainline.json"))?;
    let missing = format!("未找到本机 {key}，请在 config/mainline.json 的 math.{key} 指定已安装的可信可执行文件绝对路径。");
    if let Some(setting) = policy["math"].get(key) {
        let path = Path::new(setting.as_str().unwrap_or(""));
        if path.is_absolute() && path.is_file() {
            return Ok(path.into());
        }
        return Err(missing.into());
    }
    #[cfg(unix)]
    {
        let name = if engine == "lean" { "lean" } else { "python3" };
        for prefix in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
            let path = Path::new(prefix).join(name);
            if path.is_file() {
                return Ok(path);
            }
        }
    }
    #[cfg(windows)]
    if engine != "lean" {
        if let Some(base) = std::env::var_os("LOCALAPPDATA") {
            for minor in (9..=14).rev() {
                let path =
                    Path::new(&base).join(format!("Programs/Python/Python3{minor}/python.exe"));
                if path.is_absolute() && path.is_file() {
                    return Ok(path);
                }
            }
        }
    }
    Err(missing.into())
}

// Convert only closed natural-number equations into Lean expressions. In
// particular, no submitted source, proof, directives or names reach Lean.
fn equation(input: &str) -> Result<String> {
    let error = "Lean 仅验证自然数等式，例如 (2+3)*4=20，允许括号和 + - *。";
    let (lhs, rhs) = input.split_once('=').ok_or(error)?;
    let side = |s: &str| -> Result<String> {
        let mut out = String::new();
        let mut want_number = true;
        let mut depth = 0;
        let mut tokens = 0;
        let mut s = s.trim();
        while !s.is_empty() {
            tokens += 1;
            if tokens > 64 {
                return Err(error.into());
            }
            let len = s.bytes().take_while(u8::is_ascii_digit).count();
            if len > 0 {
                if !want_number || len > 18 {
                    return Err(error.into());
                }
                out.push_str(&s[..len].parse::<u64>()?.to_string());
                want_number = false;
                s = &s[len..];
            } else {
                let ch = s.as_bytes()[0];
                match ch {
                    b'(' if want_number && depth < 16 => depth += 1,
                    b')' if !want_number && depth > 0 => depth -= 1,
                    b'+' | b'-' | b'*' if !want_number => want_number = true,
                    _ => return Err(error.into()),
                }
                out.push(ch as char);
                s = &s[1..];
            }
            out.push(' ');
            s = s.trim_start();
        }
        if want_number || depth != 0 {
            return Err(error.into());
        }
        Ok(out)
    };
    Ok(format!("({} : Nat) = ({} : Nat)", side(lhs)?, side(rhs)?))
}

fn invoke(mut command: Command, input: &str) -> Result<String> {
    let dir = tempfile::tempdir()?;
    let mut data = tempfile::tempfile()?;
    data.write_all(input.as_bytes())?;
    data.rewind()?;
    let mut output = tempfile::tempfile()?;
    command
        .current_dir(dir.path())
        .env_clear()
        .env("HOME", dir.path())
        .env("TMPDIR", dir.path())
        .env("TMP", dir.path())
        .env("TEMP", dir.path());
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", root);
    }
    let mut child = command
        .stdin(data)
        .stdout(output.try_clone()?)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动本机数学验证器，请检查配置。")?;
    let start = Instant::now();
    while child.try_wait()?.is_none() {
        if start.elapsed() > Duration::from_secs(7) || output.metadata()?.len() > 65536 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("数学验证超出资源预算。".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    if !child.wait()?.success() || output.metadata()?.len() > 65536 {
        return Err("数学验证无法完成，请检查表达式、可用依赖或资源预算。".into());
    }
    output.rewind()?;
    let mut text = String::new();
    output.read_to_string(&mut text)?;
    Ok(text)
}

pub(super) fn run(host: &Host, engine: &str, expression: &str) -> Result<Value> {
    if expression.is_empty()
        || expression.len() > 2048
        || !expression.is_ascii()
        || expression.chars().any(char::is_control)
    {
        return Err("请提供不超过 2048 字节的单行 ASCII 算式。".into());
    }
    let mut cmd = Command::new(program(host, engine)?);
    let value = if engine == "lean" {
        let formula = equation(expression)?;
        cmd.args(["--stdin", "-j1", "-M512", "-T100000"]);
        let answer = invoke(cmd, &format!("#reduce decide ({formula})\n"))?;
        match answer.trim() {
            "true" => json!(true),
            "false" => json!(false),
            _ => return Err("Lean 未返回确定的自然数等式判定。".into()),
        }
    } else {
        cmd.args(["-I", "-S", "-B", "-c", include_str!("check.py"), engine]);
        let mut answer: Value = serde_json::from_str(&invoke(cmd, expression)?)?;
        if answer["error"] == "sympy" {
            return Err("本机所选 Python 环境缺少 SymPy，请配置已安装 SymPy 的可信解释器。".into());
        }
        if !(answer["value"].is_number() || engine == "sympy" && answer["value"].is_string()) {
            return Err("未获得有效的验证结果。".into());
        }
        answer["value"].take()
    };
    Ok(text_result(json!({"engine":engine,"value":value})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn natural_equation() {
        assert_eq!(
            equation("(1+2)*3=9").unwrap(),
            "(( 1 + 2 ) * 3  : Nat) = (9  : Nat)"
        );
        for s in [
            "a+b=1",
            "2--1=1",
            "1=2=3",
            "1=1\n#check Nat",
            "1=(+1)",
            "1=2/2",
            "1=()",
            "1=1 -- test",
        ] {
            assert!(equation(s).is_err(), "{s}");
        }
    }
    #[test]
    fn restricted_math() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut h = Host::delivery_check("codex")?;
        h.root = root.path().to_owned();
        if program(&h, "python").is_ok() {
            let run = |s: &str| math_check(&h, &json!({"engine":"python","expression":s}));
            assert_eq!(
                run("2**32 + 1")?["structuredContent"]["value"],
                4294967297i64
            );
            for s in [
                "open('a')",
                "x[2]",
                "(1).real",
                "9**(9**9)",
                "1/0",
                "1e1000",
                "2\n+3",
            ] {
                assert!(run(s).is_err(), "{s}");
            }
        }
        std::fs::create_dir(root.path().join("config"))?;
        std::fs::write(
            root.path().join("config/mainline.json"),
            r#"{"math":{"lean":"relative/lean"}}"#,
        )?;
        assert!(program(&h, "lean").is_err());
        Ok(())
    }
}
