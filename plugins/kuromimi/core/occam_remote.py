"""Streamed with the layout, lifecycle and workspace helpers on Linux."""
import stat


def occam_stamp(p):
    s = p.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
        raise ValueError("只支持独立普通文件。")
    return [s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]


def occam_route(root, path, active):
    # Only direct misplaced products with a known owner and existing module.
    parts = path.parts
    if (len(parts) not in (3, 4) or parts[0] not in ("outputs", "experiments")
            or parts[1] not in active or not re.fullmatch(r"[\w -][\w .-]*", path.name)
            or (len(parts) == 4 and (parts[0] != "outputs" or parts[2] not in MODULES))):
        return
    name = parts[1]
    ext = path.suffix.lower()
    if set(re.findall("[a-z]+",path.stem.lower())) & {"input","example","sample","source","template","dataset","reference","target","demo"}:
        return
    if ext in FIGURES:
        module = "fig"
    elif path.name.lower() == "report.md":
        module = "report"
    elif ext == ".csv" and re.search(r"(^|[-_ ])(table|summary|ablation)([-_ .]|$)", path.name.lower()):
        module = "tab"
    elif ext in (".json", ".jsonl") and re.search(r"^(metrics|observations|records|results)([-_.]|$)", path.name.lower()):
        module = "raw"
    else:
        return
    target = Path("outputs", name, module, path.name)
    if target == path:
        return
    for p in (path, target):
        parent = root
        for part in p.parts[:-1]:
            check_spelling(parent, part)
            parent /= part
            _folder(parent)
        check_spelling(parent, p.name)
    _unused(root / target)
    stamp = occam_stamp(root / path)
    if stamp[0] != (root / target.parent).stat().st_dev:
        return
    return dict(experiment=name, source=str(path), target=str(target), stamp=stamp)


def occam_references(root, names):
    # Bounded local reference check. Never send file contents to a client.
    if not names:
        return set()
    found = set()
    remaining = 16 * 1024 * 1024
    def failed(exc):
        raise exc
    for base, dirs, files in os.walk(root, onerror=failed):
        rel = Path(base).relative_to(root).parts
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in CACHES | SKIP | FORBIDDEN
                   and (rel or d not in ("data", "models"))
                   and not (len(rel) == 2 and rel[0] == "outputs" and d in ("fig","raw","tab"))]
        for f in files:
            p = Path(base) / f
            if f.startswith(".") or p.suffix.lower() not in (
                    ".py",".sh",".r",".jl",".md",".ipynb",".toml",".yaml",".yml",".ini",".json",".js",".tex",".cfg"):
                continue
            if p.is_symlink() or not stat.S_ISREG(p.lstat().st_mode):
                return names
            remaining -= p.stat().st_size
            if remaining < 0:
                return names
            text = p.read_bytes().lower()
            found.update(n for n in names if n.lower().encode() in text)
    return found


def occam_scan(root):
    data = lineage()
    active = experiment_names(data)
    issues = []
    audit(root, issues)
    routes = []
    for issue in issues:
        p = Path(issue["path"])
        try:
            if issue["path"].endswith("/") or p.name.startswith("."):
                continue
            route = occam_route(root, p, active)
            if route:
                issue["move"] = route
                routes.append(p.name)
        except (ValueError, OSError):
            continue
    from collections import Counter
    targets = Counter(i["move"]["target"].casefold() for i in issues if "move" in i)
    used = occam_references(root, set(routes))
    for row in issues:
        if "move" in row and Path(row["path"]).name in used:
            del row["move"]
            row["referenced"] = True
        elif "move" in row and targets[row["move"]["target"].casefold()]>1:
            del row["move"]
            row["conflict"] = True
    return dict(issues=issues, revision=data["revision"], active=active)


def occam_history(root, key):
    base = REGISTRY.parent / "occam"
    if (base.is_symlink() or root == base.resolve() or root in base.resolve().parents
            or base.resolve() in root.parents):
        raise ValueError("撤销记录必须位于项目之外。")
    log = base / (key + ".json")
    if log.is_symlink():
        raise ValueError("撤销记录路径异常。")
    history = json.loads(log.read_text(encoding="utf-8")) if log.exists() else {}
    if history.get("workspace") != str(root):
        history = dict(workspace=str(root), batches={})
    return log, history


def occam_move(src, dst):
    _unused(dst)
    rename = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
    if rename and not rename(-100, os.fsencode(src), -100, os.fsencode(dst), 1):
        return
    if rename and ctypes.get_errno() not in (errno.EINVAL, errno.ENOSYS, errno.EOPNOTSUPP):
        raise OSError("无法安全移动，文件或目标目录已变化。")
    # Older mounts: create exclusively, never use a clobbering rename.
    os.link(src, dst, follow_symlinks=False)
    try:
        src.unlink()
    except OSError:
        dst.unlink()
        raise


def occam_commit(root, args, log, history, view):
    moves = args["moves"]
    undo = args["undo"]
    if not moves or args["revision"] != view["revision"]:
        raise ValueError("主线或整理清单已变化。")
    allowed = [i["move"] for i in view["issues"] if "move" in i]
    batches = history["batches"]
    if undo:
        batch = batches.get(args["experiment"])
        if {m["experiment"] for m in moves} != {args["experiment"]} or not batch or batch["moves"] != moves or batch["revision"] != view["revision"]:
            raise ValueError("该批记录已变化。")
        if occam_references(root, {Path(m["source"]).name for m in moves}):
            raise ValueError("发现文件引用，请先核对。")
    elif any(m not in allowed for m in moves):
        raise ValueError("文件、归属或引用已变化，请重新检查。")
    names = {m["experiment"] for m in moves}
    for n in names:
        if n not in view["active"] or (root / ".archive").is_symlink() or (
            (root / ".archive").exists() and any(q.name.casefold()==n.casefold() for q in (root / ".archive").iterdir())
        ):
            raise ValueError("仅允许整理当前实验。")
        _idle(n, [root / group / n for group in ("experiments","outputs")])
    seen = set()
    def validate_pair(m):
        src, dst = (Path(m[k]) for k in ("source", "target"))
        if undo:
            src, dst = dst, src
        for p in (src, dst):
            if (len(p.parts) not in (3, 4) or p.parts[0] not in ("experiments","outputs")
                    or p.parts[1] != m["experiment"] or p.name != src.name
                    or any(c.startswith(".") for c in p.parts)
                    or (len(p.parts)==4 and (p.parts[0]!="outputs" or p.parts[2] not in MODULES))):
                raise ValueError("文件路径异常。")
            parent = root
            for c in p.parts[:-1]:
                check_spelling(parent, c)
                parent /= c
                _folder(parent)
            check_spelling(parent, p.name)
        if occam_stamp(root / src) != m["stamp"]:
            raise ValueError("文件已变化，已停止。")
        _unused(root / dst)
        return root / src, root / dst
    for m in moves:
        pair = validate_pair(m)
        for p in pair:
            if str(p).casefold() in seen:
                raise ValueError("存在重复目标，请重新选择。")
            seen.add(str(p).casefold())
    done = []
    log.parent.mkdir(mode=0o700, exist_ok=True)
    try:
        for m in moves:
            src, dst = validate_pair(m)
            occam_move(src, dst)
            done.append((src,dst,m))
            if occam_stamp(dst)[:4] != m["stamp"][:4]:
                raise ValueError("移动期间文件已变化。")
        if undo:
            del batches[args["experiment"]]
        else:
            for n in names:
                batches[n] = dict(revision=view["revision"], moves=[
                    dict(m, stamp=occam_stamp(dst)) for _,dst,m in done if m["experiment"]==n])
        with tempfile.NamedTemporaryFile("w", dir=log.parent, delete=False) as tmp:
            json.dump(history,tmp)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, log)
    except Exception:
        for src,dst,m in reversed(done):
            if occam_stamp(dst)[:4] != m["stamp"][:4]:
                raise ValueError("文件在操作中变化，回滚停止。请检查原路径和目标。")
            occam_move(dst,src)
        raise
    return dict(count=len(done))


def occam_remote(action, args):
    root = Path.cwd()
    if action == "occam_ensure":
        if args["experiment"] not in experiment_names():
            raise ValueError("请先选择当前实验。")
        ensure_layout(root, args["experiment"])
        return dict(ready=True)
    if args["workspace"] != str(root):
        raise ValueError("请重新打开工作区。")
    key = args["id"]
    fd = os.open(REGISTRY.parent, os.O_RDONLY)
    try:
        fcntl.flock(fd, (fcntl.LOCK_EX if action=="occam_apply" else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        if registry("list_workspaces", {})["workspaces"].get(key) != str(root):
            raise ValueError("请重新打开已注册工作区。")
        log, history = occam_history(root, key)
        view = occam_scan(root)
        if action == "occam_scan":
            return dict(view, history={n:b["moves"] for n,b in history["batches"].items()
                        if n in view["active"] and b["revision"] == view["revision"]})
        if action == "occam_apply":
            return occam_commit(root, args, log, history, view)
        raise ValueError("Unknown layout operation")
    finally:
        os.close(fd)
