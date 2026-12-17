"""Local folders, read-only terminal views, and desktop sync review."""

import os
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path, PurePosixPath
from types import SimpleNamespace

from . import sync
from . import server as conn

TEXT = {".json", ".jsonl", ".csv", ".md", ".txt", ".tex", ".rst", ".htm", ".html"}


def destination(key):
    if not key or not re.fullmatch(r"[\w-]+", key):
        raise ValueError("请先注册当前工作区")
    root = conn.ROOT
    sync.check_identity(root, conn.SERVER, conn.PROFILE["project"], key)
    dest = sync.workspace_dir(root, conn.SERVER, key) / "outputs"
    if dest.resolve() != dest:
        raise ValueError("同步目录不能使用符号链接")
    return dest


def reveal(args, remote):
    if sys.platform not in ("darwin", "win32"):
        raise ValueError("请使用 macOS 或 Windows。")
    dest = destination(remote("workspace_status", {})["id"])
    exp, module = args.get("experiment"), args.get("module")
    if module and not exp:
        raise ValueError("请先选择实验")
    if exp:
        if exp.startswith(".") or "/" in exp or exp not in remote("list_experiments", {})["experiments"]:
            raise ValueError("当前工作区没有此实验")
        if sys.platform == "win32":
            sync.windows.validate_part(exp)
        dest /= exp
    if module:
        if module not in sync.MODULES:
            raise ValueError("无效的同步范围")
        dest /= module
    if dest.resolve() != dest or not dest.is_dir():
        raise ValueError("本地还没有此目录，请先在同步页同步一次")
    if sys.platform == "win32":
        os.startfile(str(dest))
    else:
        subprocess.run(["/usr/bin/open", "-a", "Finder", str(dest)], check=True)
    return {"path": str(dest)}


def review(args, remote):
    scope = SimpleNamespace(experiment=args.get("experiment"), module=args.get("module"))
    if scope.module and not scope.experiment:
        raise ValueError("请先选择实验")
    packet = remote("review_inventory", args)
    key, units = packet["id"], packet["units"]
    dest = destination(key)
    plan = sync.plan(scope, conn.ROOT, conn.SERVER, conn.PROFILE["project"], key, units, dest)
    _, _, _, _, current, _, files, seen, skipped = plan
    excluded = {sync.local_name(n) for n in sync.exclusions(
        conn.ROOT, conn.SERVER, conn.PROFILE["project"], key)}
    changes = []
    for name in files:
        local = dest / name
        size = current[name][0]
        before = local.stat().st_size if local.is_file() else None
        changes.append(
            dict(
                path=name,
                before=before,
                after=size,
                text=local.suffix.lower() in TEXT and max(before or 0, size) <= 1048576,
                local=str(local) if before is not None else None,
            )
        )
    return dict(
        id=key,
        total=len(seen),
        changes=changes,
        skipped=skipped,
        experiments=[n for n in packet["experiments"] if sync.local_name(n) not in excluded],
    )


def diff(name, remote):
    parts = PurePosixPath(name).parts
    if len(parts) < 3 or parts[0].startswith(".") or parts[1] not in sync.MODULES:
        raise ValueError("请选择待同步文件")
    args = dict(experiment=parts[0], module=parts[1])
    pending = review(args, remote)
    item = next((c for c in pending["changes"] if c["path"] == name and c["text"]), None)
    if not item:
        raise ValueError("请选择待同步的文本文件，最大 1 MiB")
    data = remote("review_text", dict(args, path=name))
    if data["id"] != pending["id"]:
        raise ValueError("工作区已变更，请刷新")
    local = item["local"] or os.devnull
    if Path(local).resolve() != Path(local):
        raise ValueError("不能比较符号链接")
    result = subprocess.run(
        [
            "git",
            "--no-pager",
            "diff",
            "--no-index",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--",
            local,
            "-",
        ],
        input=data["text"].encode(),
        capture_output=True,
        cwd=conn.ROOT,
        timeout=12,
    )
    if result.returncode not in (0, 1):
        raise ValueError("Git 比较失败，请检查本机 Git")
    lines = result.stdout.decode(errors="replace").splitlines()
    start = next((i for i, line in enumerate(lines) if line.startswith("@@")), len(lines))
    body = "\n".join(lines[start:])
    return {"patch": body[:120000], "limited": len(body) > 120000}


def sessions(remote):
    names = remote("list_sessions", {})["sessions"]
    prefix = [str(conn.ROOT / "kuromimi")]
    if sys.platform == "win32":
        prefix = [sys.executable, "-X", "utf8", str(conn.PACKAGE / "cli.py")]
    result = []
    for name in names:
        args = prefix + ["--server", conn.SERVER, "--workspace", conn.PROFILE["project"],
                         "monitor", "--terminal", name]
        cmd = ("& " + " ".join("'" + arg.replace("'", "''") + "'" for arg in args)
               if sys.platform == "win32" else shlex.join(args))
        result.append(dict(name=name, command=cmd))
    return {"sessions": result}


def attach(name, remote):
    choices = remote("list_sessions", {})["sessions"]
    if not choices:
        print("当前工作区没有可查看的会话")
        return 0
    if not name:
        for i, label in enumerate(choices, 1):
            print(i, label)
        answer = input("选择会话编号，回车退出 › ").strip()
        if not answer:
            return 0
        if not answer.isdecimal() or not 1 <= int(answer) <= len(choices):
            raise ValueError("无效的会话编号")
        name = choices[int(answer) - 1]
    if name not in choices:
        raise ValueError("该会话已结束或不属于此工作区")
    interactive = sys.stdout.isatty()
    try:
        while True:
            data = remote("terminal_output", {"session": name})
            if interactive:
                print("\033[2J\033[H只读监控 · Ctrl+C 退出")
            frame = data["frames"][0]
            print("\n".join(frame["text"].split("\n")[-frame["rows"]:]), flush=True)
            if not interactive:
                return 0
            time.sleep(1.4)
    except KeyboardInterrupt:
        return 0


def review_terminal(remote):
    data = review({}, remote)
    print(conn.SERVER, conn.PROFILE["project"], "· 待同步", len(data["changes"]), "/", data["total"])
    for item in data["changes"]:
        name = item["path"]
        print("新增" if item["before"] is None else "修改", "".join(c if c.isprintable() else "�" for c in name), item["after"], "B")
        if item["text"]:
            patch = diff(name, remote)
            for line in patch["patch"].splitlines():
                clean = "".join(c if c.isprintable() or c == "\t" else "�" for c in line)
                color = {"+": "32", "-": "31", "@": "36"}.get(line[:1])
                print(f"\033[{color}m{clean}\033[0m" if color and sys.stdout.isatty() else clean)
            if patch["limited"]:
                print("差异已截断")
    return 0


def handle(name, args, remote):
    if name == "monitor_sessions":
        return sessions(remote)
    if name == "open_folder":
        return reveal(args, remote)
    if name == "review_diff":
        return diff(args["path"], remote)
    return review(args, remote)
