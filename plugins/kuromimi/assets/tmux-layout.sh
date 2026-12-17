#!/usr/bin/env bash
# Run from the tmux after-new-session/after-new-window hook.
set -eu
if [[ ${1:-} == gpu ]]; then
    tail --pid="$2" -f /dev/null &
    watch_pid=$!
    "$3" --monitor full --interval 2 </dev/tty &
    gpu_pid=$!
    trap 'kill "$watch_pid" "$gpu_pid" 2>/dev/null || true' EXIT
    wait -n
    exit
fi

socket=$1
task=$2
tm() { tmux -S "$socket" "$@"; }
info=$(tm display-message -p -t "$task" '#{pane_id} #{window_panes} #{pane_pid} #{window_width} #{window_height}')
read -r actual count owner width height <<< "$info"
[[ $actual == "$task" && $count == 1 ]] || exit 0
gpu=$(tm show-options -gqv @kuromimi_nvitop)
if [[ -z $gpu ]]; then gpu=$(command -v nvitop); fi
[[ -x $gpu ]] || { echo "nvitop executable unavailable: $gpu" >&2; exit 1; }
# Give nvitop enough columns even when a detached session defaults to 80x24.
if (( width < 204 || height < 46 )); then
    tm resize-window -t "$task" -x "$((width < 204 ? 204 : width))" -y "$((height < 46 ? 46 : height))"
fi
pane=$(tm split-window -bdh -l 50% -P -F '#{pane_id}' -t "$task" "$0" gpu "$owner" "$gpu")
tm set-option -p -t "$pane" @kuromimi_title nvitop
