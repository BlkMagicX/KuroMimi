"""Panel-only linear history and Spine & Leaf context engine on the registered Linux host."""
import base64
import datetime
import fcntl
import json
import os
import re
import secrets
import shutil
import tempfile
import time
from pathlib import Path

if __package__:
    from .watch_outputs import (
        REGISTRY,
        CONCLUSION_LABELS,
        access_guard,
        activity_receipt,
        all_experiments,
        device_role,
        directory,
        experiment_names,
        frozen_experiments,
        inventory,
        lineage,
        member_order,
        registration,
        store_access,
        workspace_access,
    )
    from .lifecycle import KEEP, _folder, _idle, _move, _unused

HISTORY = Path(".explore")
REQUIRED_DOCS = ("mainline.md", "baseline.md", "evolution.md")
VERDICTS = ("active", *CONCLUSION_LABELS, "pruned")
SOURCE_SUFFIXES = set(
    ".py .pyi .r .m .jl .sh .bash .ps1 .c .cc .cpp .h .hpp .cu .cuh .rs .go .java .js .ts .lua .scala .ipynb".split()
)
CONFIG_SUFFIXES = set(".toml .yaml .yml .ini .cfg .json .txt .conf .xml".split())


def _document(data):
    text = data.decode("utf-8-sig")
    if not text.strip() or "\0" in text:
        raise ValueError("必需的 Markdown 文档不能为空。")
    return text


def _clean_text(value, limit, label):
    if not isinstance(value, str) or "\0" in value:
        raise ValueError(f"请检查{label}的文本格式。")
    cleaned = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    if len(cleaned) > limit:
        raise ValueError(f"{label}不能超过 {limit} 个字符。")
    return cleaned


def _physical(path):
    if path.resolve(strict=True) != Path.cwd() / path or not path.is_file():
        raise ValueError("只能读取项目内的普通文件。")
    return path


def _allowed_suffixes(extensions):
    if isinstance(extensions, dict):
        return set().union(*extensions.values())
    return set(extensions)


def _normalize_evidence_item(exp, item, *, check_disk=False):
    if not isinstance(item, str) or not item.strip() or "\\" in item or "\0" in item:
        raise ValueError("证据路径格式无效。")
    raw = item.strip().lstrip("/")
    if not raw.startswith("outputs/"):
        raw = f"outputs/{exp}/{raw}"
    parts = Path(raw).parts
    if (
        len(parts) < 3
        or parts[0] != "outputs"
        or parts[1] != exp
        or any(not p or p in (".", "..") or p.startswith((".", "~")) or p.casefold() == "raw" for p in parts[2:])
    ):
        raise ValueError("关键证据必须位于当前实验的 outputs/<experiment>/ 下，且不能包含 raw。")
    norm = "/".join(parts)
    if check_disk:
        _physical(Path(norm))
    return norm


def _leaf_record(data, exp):
    raw = (data.get("leaves") or {}).get(exp)
    if not raw:
        return dict(verdict="active", included=False, hypothesis="", evidence=[])
    if not isinstance(raw, dict):
        raise ValueError(f"实验「{exp}」的科研树节点记录异常。")
    verdict = raw.get("verdict", "active")
    if verdict not in VERDICTS:
        raise ValueError(f"实验「{exp}」的裁决状态无效。")
    hypothesis = _clean_text(raw.get("hypothesis", ""), 500, "实验假设")
    ev_raw = raw.get("evidence", [])
    if not isinstance(ev_raw, list) or len(ev_raw) > 16:
        raise ValueError(f"实验「{exp}」的关键证据列表异常。")
    evidence = []
    for item in ev_raw:
        norm = _normalize_evidence_item(exp, item, check_disk=False)
        if norm not in evidence:
            evidence.append(norm)
    record = dict(verdict=verdict, included=raw.get("included", False), hypothesis=hypothesis, evidence=evidence)
    if isinstance(raw.get("modified"), int):
        record["modified"] = raw["modified"]
    if raw.get("summary") and raw.get("sourceStamp") == _source_stamp(exp):
        record.update(summary=raw["summary"], sourceStamp=raw["sourceStamp"])
    return record


def _source_stamp(exp):
    try:
        st = _conclusion_path(exp).stat()
        return f"{st.st_ino}:{st.st_mtime_ns}:{st.st_size}"
    except (OSError, ValueError):
        return ""


def _excerpt(text, limit=120):
    plain = re.sub(r"(?m)^#+\s*", "", text).strip()
    return re.split(r"(?<=[。！？!?])|(?<=\.)\s+|\n", plain, 1)[0][:limit].strip()



def _archive_names():
    base = Path(".archive")
    if not _folder(base, optional=True):
        return []
    if any(p.name.startswith(".pending-") for p in base.iterdir()):
        raise ValueError("存在未完成的归档，请先核对。")
    return sorted(p.name for p in base.iterdir() if directory(p))


def _conclusion_path(name):
    root = Path("outputs")
    exp_out = root / name
    primary = exp_out / "conclusion.md"
    report = exp_out / "report"
    legacy = report / "conclusion.md"
    for folder in (root, exp_out, report):
        _folder(folder, optional=True)
    for candidate in (primary, legacy):
        if candidate.is_symlink() or (candidate.exists() and not candidate.is_file()):
            raise ValueError("实验结论路径异常。")
    if primary.exists():
        if "conclusion.md" not in {p.name for p in exp_out.iterdir()}:
            raise ValueError("实验结论文件名大小写不一致。")
        return primary
    if legacy.exists():
        if "conclusion.md" not in {p.name for p in report.iterdir()}:
            raise ValueError("实验结论文件名大小写不一致。")
        return legacy
    if exp_out.is_dir():
        _unused(primary)
    return primary


def _conclusion_text(path):
    if not path.exists():
        return ""
    if path.stat().st_size > 24004:
        raise ValueError("已有同名报告超过结论长度限制，请从同步页查看。")
    text = _physical(path).read_bytes().decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    if "\0" in text or len(text) > 1500:
        raise ValueError("请核对实验结论的文本格式与 1500 字符限制。")
    return text if text.strip() else ""


def _strict_conclusion(name):
    try:
        return _conclusion_text(_conclusion_path(name))
    except (OSError, ValueError) as exc:
        raise ValueError(f"无法读取实验「{name}」的结论，请核对 conclusion.md。") from exc


def _safe_conclusion(name):
    try:
        return _conclusion_text(_conclusion_path(name))
    except (OSError, ValueError):
        return ""


def _experiment_modified(name, leaf):
    # Reuse recorded edits and filesystem metadata without walking output or raw trees.
    latest = leaf.get("modified", 0)
    paths = [Path("experiments") / name, Path("outputs") / name]
    try:
        paths.append(_conclusion_path(name))
    except (OSError, ValueError):
        pass
    for path in paths:
        try:
            latest = max(latest, path.lstat().st_mtime_ns // 1000000)
        except OSError:
            pass
    return latest


def _overview(data):
    raw_versions = data["versions"]
    active = experiment_names(data)
    reserved = frozen_experiments(data)
    archived = [n for n in _archive_names() if n.casefold() not in reserved]
    if len({n.casefold() for n in active + archived}) != len(active) + len(archived):
        raise ValueError("实验名与其他实验或归档重复，请核对。")
    versions = []
    known_exps = set(active) | set(archived) | set((data.get("leaves") or {}).keys())
    for idx, v in enumerate(raw_versions):
        entry = dict(v, summary=v.get("summary", ""), basis=list(v.get("basis", [])))
        if idx == len(raw_versions) - 1:
            entry.update(experiments=active, archived=archived)
        else:
            known_exps.update(v.get("experiments", []))
            known_exps.update(v.get("archived", []))
        versions.append(entry)
    leaves = {name: _leaf_record(data, name) for name in sorted(known_exps)}
    physical = set(all_experiments())
    conclusions = {}
    for name in sorted(known_exps & physical):
        leaves[name]["modified"] = _experiment_modified(name, leaves[name])
        text = _safe_conclusion(name)
        if text:
            conclusions[name] = text
    for name in leaves.keys() - conclusions.keys():
        leaves[name]["included"] = False
    return dict(
        versions=versions,
        revision=data["revision"],
        devices=data["devices"],
        admin=data.get("admin"),
        members=data.get("members", {}),
        accessRevision=data.get("accessRevision", ""),
        experiments=active,
        archived=archived,
        goal=data.get("goal", ""),
        leaves=leaves,
        conclusions=conclusions,
    )


def _version(data, number):
    if type(number) != int or not 1 <= number <= len(data["versions"]):
        raise ValueError("主线版本不存在。")
    return data["versions"][number - 1]


def _evidence(data, number, extensions, *, cite=False):
    v = _version(data, number)
    names = set(experiment_names(data) if number == len(data["versions"]) else v["experiments"])
    if cite:
        names = {n for n in names if _leaf_record(data,n)["verdict"] != "pruned"}
        for previous in data["versions"][:number-1]:
            names.update(n for n in previous["experiments"] if n not in previous.get("archived",[])
                         and _leaf_record(data,n)["included"] and _safe_conclusion(n))
    names.intersection_update(all_experiments())
    if not names or not Path("outputs").exists():
        return {}
    allowed = _allowed_suffixes(extensions)
    units = inventory("", "", lambda p: None, historical=True, scope=sorted(names))
    found = {}
    for group in units.values():
        for name, meta in group.items():
            parts = Path(name).parts
            if (
                len(parts) >= 2
                and parts[0] in names
                and Path(name).suffix.lower() in allowed
                and not name.lower().endswith((".tmp.csv", ".partial.csv"))
                and not any(p.lower() == "raw" or p.startswith((".", "~")) for p in parts[1:])
            ):
                found[name] = meta[0]
    return found


def _read_version(data, number, name, extensions, *, cite=False):
    v = _version(data, number)
    root = HISTORY / str(number)
    if name in REQUIRED_DOCS:
        return root / name
    if name in ("attachments/" + n for n in v["attachments"]):
        return root / name
    if name.startswith("outputs/") and name[8:] in _evidence(data, number, extensions, cite=cite):
        return Path(name)
    raise ValueError("只能阅读本版文档和已发布的实验成果。")


def _verify(data, payload, signature):
    key = payload["device"]
    if payload["action"] == "approve" and (not key or key != data.get("admin")):
        raise ValueError("仅工作区管理员可授权。")
    role = device_role(data, key)
    if role != "full" and not (role == "experiment" and payload["action"] == "inherit"):
        raise ValueError("当前设备未获授权。")
    if __package__:
        from . import remote
    verify = remote.verify_device if __package__ else verify_device
    verify(key, payload, signature, "kuromimi-explore")
    if payload.get("accessRevision", "") != data.get("accessRevision", ""):
        raise ValueError("协作权限已变化，请刷新后重试。")
    if (
        payload["revision"] != data["revision"]
        or payload["workspace"] != str(Path.cwd())
        or payload["id"] != registration()
        or payload["expires"] < time.time()
    ):
        raise ValueError("主线已更新或确认已过期，请刷新。")


def _snapshot(source, dest, config=False):
    if not _folder(source, optional=True):
        return
    dest.mkdir()
    for p in source.rglob("*"):
        rel = p.relative_to(source)
        if (
            any(
                k.startswith(".") or k in {"__pycache__", "node_modules", "venv", "raw", "models", "outputs", "data"}
                for k in rel.parts
            )
            or p.is_symlink()
            or not p.is_file()
        ):
            continue
        if p.suffix.lower() not in SOURCE_SUFFIXES | (CONFIG_SUFFIXES if config else set()):
            continue
        _physical(p)
        out = dest / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        if p.suffix.lower() == ".ipynb":
            doc = json.loads(p.read_text(encoding="utf-8"))
            for cell in doc["cells"]:
                cell.pop("attachments", None)
                if cell.get("cell_type") == "code":
                    cell.update(outputs=[], execution_count=None)
            out.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
        else:
            shutil.copyfile(p, out)


def _inherit(data, payload, stage, moves):
    version = payload["version"]
    name, new = payload["experiment"], payload["target"]
    if (
        version == len(data["versions"])
        or name not in _version(data, version)["experiments"]
        or name not in all_experiments()
        or not re.fullmatch(r"\w[\w -]{0,79}", new)
        or new.endswith(" ")
        or new.startswith("__")
        or new.casefold() in frozen_experiments()
    ):
        raise ValueError("请选择历史实验并使用不同的新实验名。")
    for root in ("experiments", "outputs", ".archive"):
        if _folder(Path(root), optional=root == ".archive"):
            _unused(Path(root) / new)
    _idle(new, [(Path.cwd() / root / new) for root in ("experiments", "outputs")])
    _snapshot(Path("experiments") / name, stage / "code")
    if not any(p.is_file() for p in (stage / "code").rglob("*")):
        raise ValueError("未找到可继承的代码文件。")
    (stage / "out").mkdir(parents=True)
    moves.extend([(stage / "code", Path("experiments") / new), (stage / "out", Path("outputs") / new)])


def _publish(data, payload, stage, moves):
    files = payload["files"]
    versions = data["versions"]
    n = len(versions) + 1
    if payload["version"] != n:
        raise ValueError("只能从最新版本继续。")
    if n > 1 and not versions[-1]["baseline"]:
        raise ValueError("请先补齐首版基线。")
    summary = _clean_text(payload.get("summary", ""), 400, "演进摘要")
    if versions:
        versions[-1]["goal"] = data.get("goal", "")
    if "goal" in payload and payload["goal"] is not None:
        data["goal"] = _clean_text(payload["goal"], 300, "研究目标")
    doc = stage / "edition"
    doc.mkdir()
    attachments = []
    for name, value in files.items():
        if (
            not name
            or name in (".", "..")
            or re.search(r"[/\\\x00-\x1f]", name)
            or name.casefold() in {k.casefold() for k in files if k != name}
        ):
            raise ValueError("附件名称无效或重复。")
        raw = base64.b64decode(value, validate=True)
        if name in REQUIRED_DOCS:
            _document(raw)
            target = doc / name
        else:
            attachments.append(name)
            (doc / "attachments").mkdir(exist_ok=True)
            target = doc / "attachments" / name
        with target.open("xb") as f:
            f.write(raw)
    if n == 1 and "evolution.md" in files:
        raise ValueError("首版没有上个版本。")
    if not (doc / "mainline.md").exists() or (n > 1 and not set(REQUIRED_DOCS) <= set(files)):
        raise ValueError("请补齐发布文档。")
    text = _document((doc / "mainline.md").read_bytes())
    if n > 1 and text.strip() == _document(_physical(HISTORY / str(n - 1) / "mainline.md").read_bytes()).strip():
        raise ValueError("新版本的总纲需有实质变化。")
    current = _overview(data)
    if [current["experiments"], current["archived"]] != payload["scope"]:
        raise ValueError("实验列表已变化，请重新确认。")
    raw_basis = payload.get("basis") or []
    if not isinstance(raw_basis, list):
        raise ValueError("演进依据列表无效。")
    basis = []
    for exp_name in raw_basis:
        if not isinstance(exp_name, str) or exp_name not in current["experiments"]:
            raise ValueError("演进依据必须是当前主线中的未归档实验。")
        if (not current["leaves"][exp_name]["included"]
                or not current["conclusions"].get(exp_name, "").strip()):
            raise ValueError("演进依据需为已有结论的有效实验。")
        if exp_name not in basis:
            basis.append(exp_name)
    if n > 1:
        last = versions[-1]
        last.update(experiments=current["experiments"], archived=current["archived"])
        last["experiments"] = list(last["experiments"]) + list(last["archived"])
        for name in current["experiments"]:
            _idle(name, [Path.cwd() / folder / name for folder in ("experiments", "outputs")])
        for folder in ("core", "configs"):
            _snapshot(Path(folder), stage / folder, folder == "configs")
            if (stage / folder).exists():
                moves.append((stage / folder, HISTORY / str(n - 1) / folder))

    moves.append((doc, HISTORY / str(n)))
    title = next((l.lstrip("# ").strip()[:120] for l in text.splitlines() if l.startswith("# ")), "")
    versions.append(
        dict(
            version=n,
            date=datetime.date.today().isoformat(),
            title=title,
            summary=summary,
            basis=basis,
            baseline="baseline.md" in files,
            attachments=attachments,
        )
    )


def _revise(data, payload, stage):
    """Stage one signed document change without advancing the edition."""
    number = payload["version"]
    v = _version(data, number)
    files = payload["files"]
    if number != len(data["versions"]) or len(files) != 1:
        raise ValueError("只能修改当前主线的一份文档。")
    name, encoded = next(iter(files.items()))
    if name not in REQUIRED_DOCS or (name == "evolution.md" and number == 1):
        raise ValueError("当前版本没有这份文档。")
    raw = base64.b64decode(encoded, validate=True)
    text = _document(raw)
    if len(raw) > 24 * 1024 * 1024:
        raise ValueError("主线文档不能超过 24 MiB。")
    target = HISTORY / str(number) / name
    previous = _physical(target).read_bytes()
    new_summary = (
        _clean_text(payload["summary"], 400, "演进摘要")
        if "summary" in payload and payload["summary"] is not None
        else v.get("summary", "")
    )
    if previous == raw and new_summary == v.get("summary", ""):
        raise ValueError("文档没有变化。")
    if name == "mainline.md":
        v["title"] = next((s[2:].strip()[:120] for s in text.splitlines() if s.startswith("# ")), "")
    if "summary" in payload and payload["summary"] is not None:
        v["summary"] = new_summary
    (stage / "saved.md").write_bytes(previous)
    (stage / "revision.md").write_bytes(raw)
    v["updated"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    return target


def _persist_index_only(data):
    """Atomically write .explore/index.json for metadata mutations (goal, leaves, summary)."""
    existed = HISTORY.exists()
    if existed and (HISTORY.is_symlink() or not HISTORY.is_dir()):
        raise ValueError("主线目录异常。")
    admin = data.get("admin") or (data.get("devices") or [None])[0]
    if not admin:
        raise ValueError("请先注册工作区以保存科研树元数据。")
    saved = dict(
        versions=data["versions"],
        devices=[admin],
        revision=secrets.token_hex(16),
        goal=data.get("goal", ""),
        leaves=data.get("leaves", {}),
    )
    if not existed:
        HISTORY.mkdir(mode=0o755)
    index_path = HISTORY / "index.json"
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=HISTORY, prefix=".index-", delete=False) as tmp:
            temp_path = Path(tmp.name)
            json.dump(saved, tmp, ensure_ascii=False, indent=2)
            tmp.flush()
            os.fsync(tmp.fileno())
        if index_path.exists():
            if index_path.is_symlink():
                raise ValueError("主线索引路径异常。")
            shutil.copymode(index_path, temp_path)
        os.replace(temp_path, index_path)
    except Exception:
        if "temp_path" in locals():
            temp_path.unlink(missing_ok=True)
        if not existed and not any(HISTORY.iterdir()):
            HISTORY.rmdir()
        raise
    data["revision"] = saved["revision"]
    return saved["revision"]


def _apply(data, p):
    action = p["action"]
    existed = HISTORY.exists()
    if not data["versions"] and action not in ("publish", "approve"):
        raise ValueError("请先建立主线。")
    moved = []
    with tempfile.TemporaryDirectory(prefix=".pending-", dir=HISTORY if existed else Path.cwd()) as tmp:
        stage = Path(tmp)
        moves = []
        revision_target = None
        if action == "revise":
            revision_target = _revise(data, p, stage)
        elif action == "publish":
            _publish(data, p, stage, moves)
        elif action == "baseline":
            if len(data["versions"]) != 1 or data["versions"][0]["baseline"] or set(p["files"]) != {"baseline.md"}:
                raise ValueError("仅可补齐首版缺少的 baseline.md。")
            raw = base64.b64decode(p["files"]["baseline.md"], validate=True)
            _document(raw)
            (stage / "baseline.md").write_bytes(raw)
            moves.append((stage / "baseline.md", HISTORY / "1/baseline.md"))
            data["versions"][0].update(baseline=True, updated=datetime.datetime.now(datetime.timezone.utc).isoformat())
        elif action == "approve":
            key, role, label = p["target"], p["role"], p["label"]
            if (
                not data.get("admin")
                or p["device"] != data["admin"]
                or key == p["device"]
                or not re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/]{68}", key)
                or not base64.b64decode(key.split()[1], validate=True).startswith(
                    b"\0\0\0\x0bssh-ed25519\0\0\0 "
                )
            ):
                raise ValueError("请提供其他设备的有效公钥。")
            if role not in ("full", "experiment", "read", "revoke") or len(label) > 48 or not all(
                c.isprintable() for c in label
            ):
                raise ValueError("请检查权限和设备备注。")
            with access_guard(p["id"]):
                acl = workspace_access(p["id"])
                if not acl or acl["admin"] != p["device"] or acl["accessRevision"] != p["accessRevision"]:
                    raise ValueError("请重新核对授权。")
                member_order(acl)
                if role == "revoke":
                    if not acl["members"].pop(key, None):
                        raise ValueError("该设备未授权。")
                else:
                    acl["members"][key] = dict(role=role, label=label)
                acl["accessRevision"] = secrets.token_hex(16)
                member_order(acl)
                store_access(p["id"], acl)
            return {"version": len(data["versions"])}
        elif action == "inherit":
            _inherit(data, p, stage, moves)
        else:
            raise ValueError("无效的主线操作。")
        data["revision"] = secrets.token_hex(16)
        # Keep collaborator data outside of edition history.
        data["devices"] = [data.pop("admin")]
        data.pop("members", None)
        data.pop("accessRevision", None)
        data.setdefault("goal", "")
        data.setdefault("leaves", {})
        index = stage / "index.json"
        index.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        revised = False
        if not existed:
            HISTORY.mkdir()
        try:
            for src, dst in moves:
                _move(src, dst)
                moved.append((src, dst))
            if revision_target:
                if _physical(revision_target).read_bytes() != (stage / "saved.md").read_bytes():
                    raise ValueError("原文已变化，请重新核对。")
                shutil.copymode(revision_target, stage / "revision.md")
                os.replace(stage / "revision.md", revision_target)
                revised = True
            if (HISTORY / "index.json").exists():
                shutil.copymode(HISTORY / "index.json", index)
            os.replace(index, HISTORY / "index.json")
        except Exception:
            if revised:
                shutil.copymode(revision_target, stage / "saved.md")
                os.replace(stage / "saved.md", revision_target)
            for src, dst in reversed(moved):
                _move(dst, src)
            if not existed:
                HISTORY.rmdir()
            raise
    return {"version": len(data["versions"])}


def _save_leaf(data, args):
    exp = args["experiment"]
    active = experiment_names(data)
    if exp not in active or exp not in all_experiments() or exp in _archive_names():
        raise ValueError("只能编辑当前主线中的未归档实验节点。")
    previous = _leaf_record(data, exp)
    record = previous.copy()
    if "verdict" in args and args["verdict"] is not None:
        if args["verdict"] not in VERDICTS:
            raise ValueError("无效的实验裁决状态。")
        if args["verdict"] != record["verdict"]:
            if "included" in args:
                raise ValueError("结论标签已变化，请重新核对后再选择。")
            if args["verdict"] in CONCLUSION_LABELS and not _strict_conclusion(exp):
                raise ValueError("请先填写实验结论。")
            record.update(verdict=args["verdict"], included=False)
    if "included" in args:
        if type(args["included"]) is not bool:
            raise ValueError("无效的证据选择。")
        if args["included"] and (record["verdict"] not in CONCLUSION_LABELS or not _strict_conclusion(exp)):
            raise ValueError("请先填写实验结论并选择证明、证伪或反常。")
        record["included"] = args["included"]
    if not record["included"]:
        record.pop("summary", None)
        record.pop("sourceStamp", None)
    if "summary" in args:
        if (not record["included"] or not args.get("sourceStamp")
                or args["sourceStamp"] != _source_stamp(exp)
                or args.get("sourceVerdict") != record["verdict"]):
            raise ValueError("结论或裁决已更新，已忽略过期摘要。")
        record.update(summary=_clean_text(args["summary"], 120, "摘要"), sourceStamp=args["sourceStamp"])
    if "hypothesis" in args and args["hypothesis"] is not None:
        record["hypothesis"] = _clean_text(args["hypothesis"], 500, "实验假设")
    if "evidence" in args and args["evidence"] is not None:
        raw_ev = args["evidence"]
        if isinstance(raw_ev, str):
            raw_ev = json.loads(raw_ev) if raw_ev.strip() else []
        if not isinstance(raw_ev, list) or len(raw_ev) > 16:
            raise ValueError("关键证据最多绑定 16 个文件。")
        checked = []
        for item in raw_ev:
            norm = _normalize_evidence_item(exp, item, check_disk=True)
            if norm not in checked:
                checked.append(norm)
        record["evidence"] = checked
    leaves = data.setdefault("leaves", {})
    # Context selection and generated summaries must not reorder the tree.
    if any(record[key] != previous[key] for key in ("verdict", "hypothesis", "evidence")):
        record["modified"] = time.time_ns() // 1000000
    leaves[exp] = record
    rev = _persist_index_only(data)
    return dict(experiment=exp, leaf=dict(record, modified=_experiment_modified(exp, record)), revision=rev)


def _save_goal(data, args):
    if args.get("revision") and data["revision"] != args["revision"]:
        raise ValueError("主线已更新，已忽略过期摘要。")
    changed = False
    if "goal" in args and args["goal"] is not None:
        goal = _clean_text(args["goal"], 300, "研究目标")
        if goal != data.get("goal", ""):
            data["goal"] = goal
            changed = True
    summary_out = data["versions"][-1].get("summary", "") if data["versions"] else ""
    if "summary" in args and args["summary"] is not None:
        if not data["versions"]:
            raise ValueError("请先建立首版主线，再填写版本摘要。")
        if "version" in args and args["version"] and int(args["version"]) != len(data["versions"]):
            raise ValueError("只能修改当前主线的版本摘要。")
        summary = _clean_text(args["summary"], 400, "演进摘要")
        if summary != data["versions"][-1].get("summary", ""):
            data["versions"][-1]["summary"] = summary
            data["versions"][-1]["updated"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
            changed = True
        summary_out = summary
    rev = _persist_index_only(data) if changed else data["revision"]
    return dict(goal=data.get("goal", ""), summary=summary_out, revision=rev)


def _edition_experiments(data, j):
    """Non-archived experiments belonging to edition M_j (1 <= j <= head)."""
    head = len(data["versions"])
    if j == head:
        archived = set(_archive_names())
        return [e for e in experiment_names(data) if e not in archived], archived
    vj = _version(data, j)
    archived = set(vj.get("archived", []))
    return [e for e in vj.get("experiments", []) if e not in archived], archived


def _causal_context(data, k, *, exp=None, create=False, hypothesis=""):
    """Compute causal L0 + L1 + L2 at edition Mk. Strictly masks M > k, pruned and archived."""
    head = len(data["versions"])
    if k < 0 or k > head:
        raise ValueError("主线版本不存在。")
    physical = set(all_experiments())
    spine = []
    valid_leaves = []
    member_editions = {}

    for j in (range(1, k + 1) if k else [0]):
        names, _ = _edition_experiments(data, j)
        if j:
            v = _version(data, j)
            valid = {leaf["experiment"] for leaf in valid_leaves if leaf["version"] == j-1}
            spine.append(dict(version=j, date=v["date"],
                              summary=(v.get("summary") or v.get("title") or "").strip(),
                              basis=[b for b in v.get("basis", []) if b in valid]))
        for name in names:
            if name not in physical or (name == exp and create):
                continue
            leaf = _leaf_record(data, name)
            if leaf["verdict"] == "pruned":
                continue
            member_editions[name] = j
            if leaf["included"]:
                conclusion = _strict_conclusion(name)
                if conclusion:
                    valid_leaves.append(dict(experiment=name, version=j, verdict=leaf["verdict"],
                                             summary=leaf.get("summary") or _excerpt(conclusion)))
    goal = data.get("goal","") if k == head else _version(data,k).get("goal","") if k else ""
    l0 = dict(goal=goal, spine=spine, validLeaves=valid_leaves)
    l2 = dict(
        historicalEditions=[f".explore/{j}/" for j in range(1, k)],
        outputsRoot="outputs/<experiment>/",
        onDemandTools=["mainline_read", "read_file"] if exp is not None else [],
    )

    if exp is not None:
        leaf = _leaf_record(data, exp)
        hyp = _clean_text(hypothesis, 500, "实验假设") if (create and hypothesis) else ("" if create else leaf["hypothesis"])
        conc = "" if create else _strict_conclusion(exp)
        focus = dict(
            experiment=exp,
            verdict="active" if create else leaf["verdict"],
            hypothesis=hyp,
            conclusion=conc,
            evidence=[] if create else leaf["evidence"],
        )
        return dict(l0=l0, experimentFocus=focus, l2=l2, memberEditions=member_editions)

    active_exps = []
    if k > 0:
        exps_k, _ = _edition_experiments(data, k)
        for name in exps_k:
            if name not in physical:
                continue
            # Verify conclusion path integrity (rejects symlink tampering) without injecting active conclusions.
            _conclusion_path(name)
            if _leaf_record(data, name)["verdict"] == "active":
                active_exps.append(name)
    return dict(l0=l0, activeExperiments=active_exps, l2=l2, memberEditions=member_editions)


def _conclusion(data, args, save):
    """A short user-authored report. Supports outputs/<exp>/conclusion.md with report/conclusion.md fallback."""
    name = args["experiment"]
    versions = data["versions"]
    version = int(args.get("version") or 0)
    if version:
        edition = _version(data, version)
        if save or version >= len(versions) or name in edition.get("archived", []):
            raise ValueError("历史实验只能阅读。")
        allowed = edition["experiments"]
    else:
        allowed = experiment_names(data)
    if name not in allowed or name not in all_experiments():
        raise ValueError("实验归属已变化，请刷新。")
    path = _conclusion_path(name)
    parent = path.parent

    def stamp(file):
        s = file.stat()
        return f"{s.st_dev}:{s.st_ino}:{s.st_mtime_ns}:{s.st_ctime_ns}:{s.st_size}"

    def revision():
        exp = (Path("experiments") / name).stat()
        token = stamp(path) if path.exists() else "new"
        return f"{len(versions)}:{exp.st_dev}:{exp.st_ino}:{token}"

    rev = revision()
    if not save:
        return dict(text=_conclusion_text(path), revision=rev, path=path.as_posix(),
                    modified=path.stat().st_mtime_ns // 1000000 if path.exists() else 0)
    text = args["content"].replace("\r\n", "\n").replace("\r", "\n")
    if not text.strip() or "\0" in text or len(text) > 1500:
        raise ValueError("结论不能为空，且不能超过 1500 个字符。")
    if rev != args["revision"]:
        raise ValueError("结论或实验已变化，请重新打开后核对。")
    parent.mkdir(parents=True, exist_ok=True)
    temp = parent / (".conclusion-" + secrets.token_hex(12))
    # Respect the workspace umask on creation and preserve permissions on edits.
    with temp.open("x", encoding="utf-8") as out:
        try:
            out.write(text)
            out.close()
            if path.is_symlink() or revision() != rev:
                raise ValueError("结论已变化，请重新打开后核对。")
            if path.exists():
                os.chmod(temp, path.stat().st_mode & 0o777)
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)
    return dict(text=text, revision=revision(), path=path.as_posix(), modified=path.stat().st_mtime_ns // 1000000)


def explore(action, args, extensions, proof=None):
    # Different SSH users have distinct registries. Serialize on the shared project too.
    fd = os.open(REGISTRY.parent, os.O_RDONLY)
    project_fd = None
    try:
        project_fd = os.open(".", os.O_RDONLY)
        write_ops = ("explore_apply", "explore_conclusion_save", "explore_leaf_save", "explore_goal_save")
        lock = fcntl.LOCK_EX if action in write_ops else fcntl.LOCK_SH
        fcntl.flock(fd, lock)
        fcntl.flock(project_fd, lock)
        if registration() != args["id"] or str(Path.cwd()) != args["workspace"]:
            raise ValueError("请重新选择已注册工作区。")
        data = lineage()
        if action in ("explore_conclusion_save", "explore_leaf_save", "explore_goal_save"):
            if __package__:
                from . import remote
            authorize = remote.require_write if __package__ else require_write
            authorize(action, args, proof or {}, data)
        if action == "explore_leaf_save":
            result = _save_leaf(data, args)
            activity_receipt(proof["device"], "edit", "e:" + args["experiment"], registry=REGISTRY)
            return result
        if action == "explore_goal_save":
            result = _save_goal(data, args)
            subject = "v:" + str(len(data["versions"])) if data["versions"] else "v:0"
            if data["versions"]:
                activity_receipt(proof["device"], "edit", subject, registry=REGISTRY)
            return result
        if action in ("explore_conclusion_read", "explore_conclusion_save"):
            result = _conclusion(data, args, action == "explore_conclusion_save")
            if action == "explore_conclusion_save":
                activity_receipt(proof["device"], "edit", "e:" + args["experiment"], registry=REGISTRY)
            return result
        if action in ("explore_documents", "explore_chat"):
            if "ceiling" in args:
                cap = args["ceiling"]
                if (cap == 0 and data["versions"]) or int(args.get("version") or cap) > cap:
                    raise ValueError("对话不能读取后续主线。")
                if cap:
                    args = dict(args,version=args.get("version") or str(cap))
            if action == "explore_chat" and "experiment" in args:
                # Check membership and read the head while holding the same project lock.
                exp = args["experiment"]
                n = args["head"]
                if args.get("legacy") and args.get("refresh") and not args["create"]:
                    matches = [j for j in range(1,len(data["versions"])) if exp in _edition_experiments(data,j)[0]]
                    if exp in experiment_names(data):
                        matches.append(len(data["versions"]))
                    if len(matches) != 1:
                        raise ValueError("无法确认原实验所属版本。")
                    n = matches[0]
                if n != len(data["versions"]):
                    if not args.get("refresh") or args["create"] or not n or exp not in _edition_experiments(data,n)[0]:
                        raise ValueError("主线已演进，请刷新后再新建对话。")
                elif args["create"]:
                    if exp.casefold() in frozen_experiments(data):
                        raise ValueError("同名实验已随历史主线冻结。")
                    if any(name.casefold() == exp.casefold() for name in all_experiments()):
                        raise ValueError("实验已存在，请展开该实验并新建对话。")
                    if any(name.casefold() == exp.casefold() for name in _archive_names()):
                        raise ValueError("同名实验已归档，请从归档列表恢复。")
                elif exp not in experiment_names(data):
                    raise ValueError("当前主线中找不到该实验，请刷新。")
                if not args["create"] and _leaf_record(data, exp)["verdict"] == "pruned":
                    raise ValueError("请先恢复已剪枝的实验。")
                causal = _causal_context(
                    data,
                    n,
                    exp=exp,
                    create=bool(args["create"]),
                    hypothesis=args.get("hypothesis", ""),
                )
                if not n:
                    return dict(
                        version=0,
                        revision=data["revision"],
                        current=True,
                        updated="",
                        documents={},
                        attachments=[],
                        l0=causal["l0"],
                        experimentFocus=causal["experimentFocus"],
                        l2=causal["l2"],
                    )
            else:
                if not data["versions"] and action == "explore_documents" and not args.get("version"):
                    causal = _causal_context(data, 0)
                    out = dict(
                        version=0,
                        revision=data["revision"],
                        current=True,
                        updated="",
                        documents={},
                        l0=causal["l0"],
                        activeExperiments=causal["activeExperiments"],
                    )
                    target_exp = args.get("experiment")
                    if target_exp:
                        if target_exp not in causal["memberEditions"] or target_exp not in all_experiments():
                            raise ValueError("在可见主线范围内找不到该实验。")
                        leaf = _leaf_record(data, target_exp)
                        out["experimentDetail"] = dict(
                            experiment=target_exp,
                            version=0,
                            verdict=leaf["verdict"],
                            hypothesis=leaf["hypothesis"],
                            conclusion=_strict_conclusion(target_exp),
                            evidence=leaf["evidence"],
                        )
                    return out
                n = int(args.get("version") or len(data["versions"]))
                causal = _causal_context(data, n)

            v = _version(data, n)
            names = ["mainline.md"] + (["baseline.md"] if v["baseline"] else []) + (["evolution.md"] if n > 1 else [])
            docs = {k: _document(_physical(HISTORY / str(n) / k).read_bytes()) for k in names}
            result = dict(
                version=n,
                revision=data["revision"],
                current=n == len(data["versions"]),
                updated=v.get("updated", ""),
                summary=(v.get("summary") or v.get("title") or "").strip(),
                basis=causal["l0"]["spine"][-1]["basis"],
                documents=docs,
                l0=causal["l0"],
            )
            if action == "explore_documents":
                result["manualSummary"] = bool(v.get("summary"))
                result["activeExperiments"] = causal["activeExperiments"]
                target_exp = args.get("experiment")
                if target_exp:
                    if target_exp not in causal["memberEditions"] or target_exp not in all_experiments():
                        raise ValueError("在所选主线及前序版本中找不到该未归档实验。")
                    leaf = _leaf_record(data, target_exp)
                    if causal["memberEditions"][target_exp] < args.get("ceiling",n) and not any(
                            item["experiment"]==target_exp for item in causal["l0"]["validLeaves"]):
                        raise ValueError("历史实验未纳入有效证据。")
                    result["experimentDetail"] = dict(
                        experiment=target_exp,
                        version=causal["memberEditions"][target_exp],
                        verdict=leaf["verdict"],
                        hypothesis=leaf["hypothesis"],
                        conclusion=_strict_conclusion(target_exp),
                        evidence=leaf["evidence"],
                    )
                return result
            result["documentTimes"] = {name:(HISTORY / str(n) / name).stat().st_mtime_ns for name in names}
            remaining = ["attachments/" + name for name in v["attachments"]]
            extra = (
                dict(experimentFocus=causal["experimentFocus"])
                if "experiment" in args
                else dict(activeExperiments=causal["activeExperiments"])
            )
            return dict(result, attachments=remaining, l2=causal["l2"], **extra)
        if action == "explore_state":
            if device_role(data, (proof or {}).get("device")) == "pending":
                return dict(
                    versions=[],
                    experiments=[],
                    archived=[],
                    devices=[],
                    members={},
                    admin=data["admin"],
                    revision="pending",
                    accessRevision="",
                    goal="",
                    leaves={},
                    conclusions={},
                )
            if args.get("summaryFor"):
                name = args["summaryFor"]
                if name not in experiment_names(data):
                    raise ValueError("实验已变更。")
                return dict(experiments=[name],leaves={name:_leaf_record(data,name)},
                            conclusionStamps={name:_source_stamp(name)},conclusions={name:_strict_conclusion(name)})
            result = _overview(data)
            if data.get("admin") and data["admin"] == (proof or {}).get("device"):
                acl = workspace_access(args["id"])
                result["memberSlots"] = member_order(acl) if acl else {}
                result["pendingCount"] = sum(
                    1
                    for i in (acl or {}).get("invitations", {}).values()
                    if i.get("Issued") and i["Expires"] > time.time()
                    for v in i["Applications"].values()
                    if v["State"] == "pending" and v["Device"] not in data.get("members", {})
                )
            return result
        if action == "explore_apply":
            _verify(data, args["payload"], args["signature"])
            payload = args["payload"]
            result = _apply(data, payload)
            kind = payload["action"]
            if kind == "inherit":
                activity_receipt(payload["device"], "create", "e:" + payload["target"], registry=REGISTRY)
            elif kind in ("publish", "revise", "baseline"):
                activity_receipt(
                    payload["device"],
                    "publish" if kind == "publish" else "edit",
                    "v:" + str(result["version"]),
                    registry=REGISTRY,
                )
            return result
        number = int(args["version"])
        if action == "explore_files":
            return dict(files=_evidence(data, number, extensions, cite=args.get("action")=="cite"))
        if action == "explore_read":
            file = _physical(_read_version(data, number, args["path"], extensions, cite=args.get("action")=="cite"))
            if file.stat().st_size > 24 * 1024 * 1024:
                raise ValueError("预览上限为 24 MiB。")
            return dict(data=base64.b64encode(file.read_bytes()).decode())
        raise ValueError("未知的主线操作。")
    finally:
        if project_fd is not None:
            os.close(project_fd)
        os.close(fd)
