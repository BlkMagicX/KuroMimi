"""Read-only snapshots in the SSH account's existing tmux server."""

from functools import lru_cache
from pathlib import Path
import re
import subprocess


if __package__:
    from .experiment import pane_in_experiment
    from .watch_outputs import experiment_names


def monitor_panes(names):
    fields = ("session_name", "session_path", "pane_id", "window_active", "pane_active",
              "pane_dead", "pane_current_path", "pane_start_path", "@kuromimi_task",
              "@kuromimi_title", "pane_current_command", "pane_width",
              "pane_height", "cursor_x", "cursor_y")
    fmt = "\t".join("#{" + k + "}" for k in fields)
    try:
        result = subprocess.run(["tmux", "list-panes", "-a", "-F", fmt],
                                capture_output=True, timeout=4)
    except FileNotFoundError:
        return {}
    if result.returncode:
        if any(x in result.stderr for x in (b"no server running", b"no sessions", b"No such file")):
            return {}
        raise ValueError("Unable to list workspace terminals")
    # Reuse repeated paths only within one tmux listing. The second
    # listing after capture must resolve the pane locations independently.
    resolve = lru_cache(maxsize=64)(Path.resolve)
    groups, invalid = {}, set()
    for line in result.stdout.decode("utf-8", "replace").splitlines():
        values = line.split("\t")
        name = values[0]
        if len(values) != len(fields) or name not in names or not re.fullmatch(r"\w[\w -]*", name):
            invalid.add(name)
            continue
        item = dict(zip(fields, values))
        dead = item["pane_dead"] == "1"
        path = item["pane_start_path"] if dead else item["pane_current_path"]
        if dead and not path and item["@kuromimi_task"] == "1":
            path = item["session_path"]
        if (not pane_in_experiment(name, item["session_path"], path, resolve)
                or not re.fullmatch(r"%[0-9]+", item["pane_id"])):
            invalid.add(name)
            continue
        if item["window_active"] != "1":
            continue
        if "nvitop" in (item["@kuromimi_title"], item["pane_current_command"]):
            continue
        # Prefer the active task in the active window even when the GPU pane has focus.
        if name not in groups or item["pane_active"] == "1":
            groups[name] = item
    return {name: groups[name] for name in sorted(groups.keys() - invalid)}


def pane_busy(active):
    return bool(active and active["pane_dead"] == "0" and
                active["pane_current_command"].lstrip("-") not in
                ("", "bash", "zsh", "sh", "fish", "dash", "tmux", "nvitop", "login"))


def busy_experiments(names):
    try:
        return [name for name, pane in monitor_panes(set(names)).items() if pane_busy(pane)]
    except (OSError, ValueError, subprocess.SubprocessError):
        return []


def terminal_snapshot(session="", capture=False, experiment=""):
    names = experiment_names()
    groups = monitor_panes(set(names))
    if session and (session not in groups or (experiment and session != experiment)):
        raise ValueError("Unknown monitor session")
    # A pinned experiment stays selected while idle. Never substitute a sibling's frame.
    target = experiment or session or next(iter(groups), names[0] if names else "")
    selected = target if target in groups else ""
    data = dict(connected=True, experiments=names, experiment=target,
                sessions=list(groups), selected=selected, frames=[])
    active = groups.get(selected)
    data["running"] = pane_busy(active)
    if not selected or not capture:
        return data
    pane = groups[selected]
    cols, rows, x, y = (int(pane[k]) for k in ("pane_width", "pane_height", "cursor_x", "cursor_y"))
    # stdout only. Never attach a client, change the pane size, or use a paste buffer.
    result = subprocess.run(["tmux", "capture-pane", "-p", "-e", "-S", "-120",
                             "-t", pane["pane_id"]], capture_output=True, timeout=4)
    # Drop the frame if a pane moved, the session changed, or its scope changed mid-read.
    current = monitor_panes(set(experiment_names())).get(selected)
    if result.returncode or not current or current["pane_id"] != pane["pane_id"]:
        raise ValueError("Unknown monitor session")
    text = result.stdout.decode("utf-8", "replace").removesuffix("\n")
    # Preserve SGR colors while stripping other terminal control characters.
    text = re.sub(r"\x1b\[[0-9;:]{0,96}m|[\x00-\x09\x0b-\x1f\x7f-\x9f]",
                  lambda m: m[0] if len(m[0]) > 1 else "", text)
    data["frames"] = [dict(cols=cols, rows=rows, cursor=[x, y], gpu=False,
                           text="\n".join(text.split("\n")[-600:])[-400000:])]
    return data
