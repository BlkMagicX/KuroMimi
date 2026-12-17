"""Remote tmux control. Do not reuse a session from another workspace."""

import re
import subprocess
from pathlib import Path


if __package__:
    from .layout import ensure_layout
    from .watch_outputs import experiment_names


def pane_in_experiment(name, root, cwd, resolve=Path.resolve):
    """Allow project-root launches and reject panes in a sibling experiment."""
    project = Path.cwd()
    if not Path(root).is_absolute() or not Path(cwd).is_absolute():
        return False
    if resolve(Path(root)) not in (project, project / "experiments" / name):
        return False
    path = resolve(Path(cwd))
    if not path.is_relative_to(project):
        return False
    parts = path.relative_to(project).parts
    return len(parts) < 2 or parts[0] not in ("experiments", "outputs") or parts[1] == name


def tmux(*args, optional=False):
    result = subprocess.run(["tmux", *args], capture_output=True, text=True)
    if result.returncode and not optional:
        raise ValueError(result.stderr.strip() or "tmux command failed")
    return result.stdout.strip()


def sessions():
    fields = "#{session_id}\t#{session_name}\t#{session_path}\t#{?pane_dead,#{pane_start_path},#{pane_current_path}}\t#{pane_id}\t#{pane_current_command}\t#{pane_dead}\t#{@kuromimi_task}"
    names = set(experiment_names())
    groups = {}
    bad = set()
    for line in tmux("list-panes", "-a", "-F", fields, optional=True).splitlines():
        values = line.split("\t")
        if len(values) == 7:
            values.append("")
        if len(values) != 8:
            if len(values) > 1:
                bad.add(values[1])
            continue
        sid, name, root, cwd, pane, command, dead, task = values
        if dead == "1" and task == "1" and not cwd:
            cwd = root
        if name not in names or not pane_in_experiment(name, root, cwd):
            bad.add(name)
            continue
        groups.setdefault(name, []).append(
            dict(id=pane, command=command, finished=dead == "1", managed=task == "1")
        )
    return {k: v for k, v in groups.items() if k not in bad}


def experiment(action, args):
    if action not in {"list_experiments", "experiment_status", "start_experiment", "resume_experiment", "stop_experiment"}:
        raise ValueError("Unsupported experiment operation")
    if action == "list_experiments":
        return {"experiments": experiment_names()}
    group = sessions()
    if action == "experiment_status":
        target = args.get("experiment")
        if target:
            if target not in experiment_names():
                raise ValueError("Unknown experiment")
            group = {target: group[target]} if target in group else {}
        return {"sessions": group}
    name = args["experiment"]
    if not re.fullmatch(r"\w[\w -]*", name) or name.endswith(" "):
        raise ValueError("Use an experiment name compatible with tmux")
    if name not in experiment_names():
        raise ValueError("Create a matching experiment first")
    current = [p for p in group.get(name, []) if p["managed"]]
    if action == "stop_experiment":
        if len(current) != 1 or current[0]["finished"]:
            raise ValueError("No active KuroMimi-owned task in this workspace")
        tmux("send-keys", "-t", current[0]["id"], "C-c")
        return {"session": name, "interrupt_requested": True}
    if name in group:
        if action != "resume_experiment" or len(current) != 1:
            raise ValueError("Existing session. Check its status before resuming.")
        if not current[0]["finished"]:
            return {"session": name, "state": "running"}
        pane = current[0]["id"]

        # Reuse the session, replacing only its completed task pane. A fresh
        # window lets the configured GPU hook attach to the new task PID.
        target = ["new-window", "-t", "=" + name + ":"]
    else:
        pane = None
        target = ["new-session", "-s", name]
    ensure_layout(Path.cwd(), name)
    # Keep the original PID alive through GPU hook setup and command execution.
    gate = """for i in {1..100}; do
    if [[ "$(tmux show-options -pqv -t "$TMUX_PANE" @kuromimi_task)" == 1 ]]; then
        exec bash -lc "$1"
    fi
    sleep 0.1
done
exit 1"""
    new_pane = tmux(
        *target,
        "-d",
        "-P",
        "-F",
        "#{pane_id}",
        "-c",
        str(Path.cwd()),
        "bash",
        "-c",
        gate,
        "kuromimi",
        args["command"],
    )
    tmux("set-option", "-p", "-t", new_pane, "remain-on-exit", "on")
    tmux("set-option", "-p", "-t", new_pane, "@kuromimi_task", "1")
    if pane:
        tmux("select-window", "-t", new_pane)
        if tmux("display-message", "-p", "-t", pane, "#{pane_dead}:#{@kuromimi_task}") == "1:1":
            tmux("kill-pane", "-t", pane)
    return {"session": name, "pane": new_pane, "state": "resumed" if pane else "started"}
