"""Panel-only release discovery and confirmed, single-client upgrades."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zipfile import ZipFile

from . import server as conn

REPO = "BlkMagicX/KuroMimi"
LATEST = f"https://api.github.com/repos/{REPO}/releases/latest"
RELEASES = f"https://github.com/{REPO}/releases/download"
MAX_ZIP = 64 << 20
TTL = 12 * 3600
OPS = {"update_check", "update_prepare", "update_confirm", "update_status"}
_lock = threading.Lock()
_tickets = {}
_job = {"state": "idle"}


class UpdateError(ValueError):
    pass


class ReleaseRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, url):
        dest = urlsplit(url)
        if dest.scheme != "https" or dest.netloc not in {
            "github.com", "api.github.com", "release-assets.githubusercontent.com",
            "objects.githubusercontent.com",
        }:
            raise UpdateError("下载地址无效。")
        return super().redirect_request(req, fp, code, msg, headers, url)


def fetch(url, limit):
    req = Request(url, headers={"User-Agent": "KuroMimi-Desktop"})
    with build_opener(ReleaseRedirect()).open(req, timeout=12) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise UpdateError("更新文件过大。")
    return data


def version(text):
    if not isinstance(text, str) or not re.fullmatch(r"(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}", text, re.ASCII):
        raise UpdateError("版本格式无效。")
    return tuple(map(int, text.split(".")))


def release():
    data = json.loads(fetch(LATEST, 2 << 20))
    tag = data["tag_name"]
    if data["draft"] or data["prerelease"] or not tag.startswith("v"):
        raise UpdateError("未找到正式版本。")
    number = tag[1:]
    version(number)
    assets = {}
    for a in data["assets"]:
        name = a["name"]
        if (a.get("state") == "uploaded" and 0 < a["size"] <= MAX_ZIP
                and re.fullmatch(r"sha256:[0-9a-f]{64}", a.get("digest") or "")
                and a["browser_download_url"] == f"{RELEASES}/{tag}/{name}"):
            assets[name] = a["digest"]
    return dict(version=number, notes=(data.get("body") or "")[:12000], assets=assets,
                checked=time.time())


def latest(force=False):
    cache = conn.ROOT / "cache/releases.json"
    # The short cross-process lock covers discovery only, never workspace sync.
    with (cache.parent / "release-check.lock").open("a+b") as stream:
        lock(stream, wait=True)
        if not force:
            try:
                data = json.loads(cache.read_bytes())
                if 0 <= time.time() - data["checked"] < TTL:
                    return data
            except (OSError, ValueError, KeyError, TypeError):
                pass
        data = release()
        conn.write_private(cache, json.dumps(data))
        return data


def lock(stream, wait=False):
    try:
        if os.name == "nt":
            import msvcrt
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK if wait else msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        raise UpdateError("另一客户端正在检查或安装更新，请稍后重试。") from None


def asset(number):
    version(number)
    host = "AGY" if conn.CLIENT == "antigravity" else "Codex"
    platform = {"darwin": "macOS", "win32": "Windows"}.get(sys.platform)
    return f"KuroMimi-{host}-{platform}-{number}.zip" if platform else None


def unpack(data, path, number, digest):
    if "sha256:" + hashlib.sha256(data).hexdigest() != digest:
        raise UpdateError("安装包校验失败，未安装。")
    archive = path / "release.zip"
    archive.write_bytes(data)
    with ZipFile(archive) as z:
        seen = set()
        total = 0
        for item in z.infolist():
            parts = item.filename.split("/")
            total += item.file_size
            if (parts[0] != "KuroMimi" or len(parts) < 2 or total > 256 << 20
                    or len(seen) >= 4096 or item.filename.casefold() in seen
                    or any(not s or s.startswith(" ") or s.endswith((" ", ".")) or "\\" in s
                           or ":" in s or Path(s).is_reserved() for s in parts)
                    or stat.S_ISLNK(item.external_attr >> 16)
                    or item.filename.casefold() == "kuromimi/kuromimi-config.json"):
                raise UpdateError("安装包结构异常，未安装。")
            seen.add(item.filename.casefold())
        z.extractall(path)
    stage = path / "KuroMimi"
    plugin = stage / "plugins/kuromimi"
    manifest = json.loads((plugin / "plugin.json").read_bytes())
    agy = conn.CLIENT == "antigravity"
    if (manifest.get("version") != number or manifest.get("name") != "kuromimi"
            or (plugin / "mcp_config.json").is_file() != agy
            or not (plugin / ("hooks.json" if agy else ".codex-plugin/plugin.json")).is_file()
            or not (stage / "install.py").is_file() or not (plugin / "server.py").is_file()):
        raise UpdateError("客户端或版本不匹配，未安装。")
    return stage


def run_installer(stage):
    env = dict(os.environ)
    cli = "agy" if conn.CLIENT == "antigravity" else "codex"
    hint = conn.ROOT / "private" / (cli + "-path.txt")
    if not shutil.which(cli) and hint.is_file():
        directory = Path(hint.read_text(encoding="utf-8").strip()).parent
        env["PATH"] = str(directory) + os.pathsep + env.get("PATH", "")
    if cli == "codex" and not shutil.which(cli, path=env.get("PATH")):
        raise UpdateError("未找到 Codex CLI。")
    cmd = [sys.executable, "-I", "-B", "-X", "utf8", str(stage / "install.py")]
    if cli == "agy":
        cmd.extend(["--home", str(conn.ROOT)])
    subprocess.run(cmd, cwd=stage, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                   timeout=120, check=True)


def apply(number, digest, temp):
    runtime = conn.ROOT / "clients" / conn.CLIENT
    plugin = runtime / "plugins/kuromimi"
    if (not (runtime / "install.py").is_file() or runtime.resolve() != runtime
            or (conn.CLIENT == "codex" and conn.ROOT != (Path.home() / "kuromimi").resolve())):
        raise UpdateError("请通过原安装包更新此自定义安装。")
    installed = json.loads((plugin / "plugin.json").read_bytes())["version"]
    if version(installed) >= version(number):
        return
    archive = fetch(f"{RELEASES}/v{number}/{asset(number)}", MAX_ZIP)
    stage = unpack(archive, temp, number, digest)
    backup = temp / "previous"
    shutil.copytree(runtime, backup, symlinks=True)
    try:
        run_installer(stage)
        if json.loads((plugin / "plugin.json").read_bytes())["version"] != number:
            raise UpdateError("安装版本不匹配。")
    except Exception:
        # Re-register the previous package with the host as well as restoring its files.
        try:
            runtime.rename(temp / "incomplete")
            shutil.copytree(backup, runtime, symlinks=True)
            run_installer(backup)
        except Exception:
            raise UpdateError("更新失败，未能完整回滚。旧版已保留在 " + str(backup)) from None
        shutil.rmtree(temp / "incomplete", ignore_errors=True)
        raise UpdateError("更新失败，已恢复旧版。") from None


def install(number, digest):
    global _job
    result = dict(state="done", version=number)
    try:
        with (conn.ROOT / "cache/release-install.lock").open("a+b") as stream:
            lock(stream)
            temp = Path(tempfile.mkdtemp(prefix="upgrade-", dir=conn.ROOT / "cache"))
            try:
                apply(number, digest, temp)
            finally:
                if not (temp / "incomplete").exists():
                    shutil.rmtree(temp, ignore_errors=True)
    except Exception as exc:
        message = str(exc) if isinstance(exc, UpdateError) else "无法下载或验证安装包，请稍后重试。"
        result = dict(state="failed", message=message)
    with _lock:
        _job = result


def handle(name, args, current):
    global _job
    if name == "update_status":
        return dict(_job)
    if name == "update_confirm":
        with _lock:
            ticket = _tickets.pop(args["ticket"], None)
            if not ticket or ticket[0] < time.monotonic() or ticket[1] != args["confirm"]:
                raise UpdateError("确认已失效，请重新检查。")
            if _job["state"] == "installing":
                raise UpdateError("正在安装更新。")
            _tickets.clear()
            _job = dict(state="installing", version=ticket[1])
            threading.Thread(target=install, args=ticket[1:], daemon=False).start()
            return dict(_job)
    # Never use cached metadata to authorize executable code.
    prepare = name == "update_prepare"
    data = latest(prepare or args.get("mode") == "manual")
    number = data["version"]
    newer = version(number) > version(current)
    digest = data["assets"].get(asset(number))
    if not prepare:
        return dict(current=current, version=number, newer=newer, ready=bool(digest),
                    notes=data["notes"] if newer else "", job=dict(_job))
    if not newer or not digest or args["version"] != number:
        raise UpdateError("发布内容已变化，请重新检查。")
    token = secrets.token_urlsafe(24)
    with _lock:
        for key, value in list(_tickets.items()):
            if value[0] < time.monotonic():
                _tickets.pop(key)
        _tickets[token] = (time.monotonic() + 150, number, digest)
    return dict(ticket=token, confirm=number)
