# Commands

The default client runtime is `~/kuromimi`. On macOS or Linux, run `~/kuromimi/kuromimi-agy` or `python3 -X utf8 ~/kuromimi/clients/antigravity/plugins/kuromimi/cli.py`. On Windows, run `py -3 -X utf8 "$HOME/kuromimi/clients/antigravity/plugins/kuromimi/cli.py"` in PowerShell, or use `python` if the launcher is unavailable. In a program, resolve the home directory before passing arguments.

```sh
~/kuromimi/kuromimi-agy start
~/kuromimi/kuromimi-agy start myserver 'D:/project' --no-editor
~/kuromimi/kuromimi-agy --server myserver --workspace /mnt/d/project run 'pwd'
```

- Select a server with `connect NAME`, browse with `ls PATH`, and choose a workspace with `use PATH`. Both `start` and `use` accept `--no-editor`. `servers`, `status`, and `doctor` show configuration, selection, and connection health.
- Pin the server and absolute Linux workspace using global options before each subcommand. `start NAME PATH` saves a selection. Per-call overrides keep concurrent chats independent.
- Use `run COMMAND`, `shell`, and `tunnel` for remote execution and port forwarding. Use `read PATH` to display the first 200 lines of text or return binary contents. Use `--start` and `--lines` for text ranges, or `--raw` for an exact byte stream.
- Use `write PATH` with standard input to send bytes into the workspace. On Windows, use Python subprocess input for UTF-8 data to avoid PowerShell text transcoding. The Python entry point also works when PowerShell script execution is restricted.
- For research, pass the pinned workspace to `layout extend experiment NAME` or `layout audit`. For scientific figures, use `plot --python /path/to/project/python experiments/ablation/plot.py`. KuroMimi makes the local Cube helpers and palette temporarily available on the server.

## Explore

Use the current edition menu to edit the outline, baseline or change notes. Import a Markdown file or ask the local Agent to draft it from the selected document. Review the proposed text and confirm before the signed update reaches the server. Other authorized clients refresh from the same registered project, even when output sync is paused. Publishing the next edition freezes the preceding one.

Development agents can use `mainline_read` and `mainline_propose`. Pass server, workspace and id to both. To propose an edit include revision, path and the full Markdown content. A pending draft is local until the user confirms in Explore. Do not approve drafts programmatically.

Select a version to read the outline and baseline. Select the link between two editions to review their evolution and compare the outlines. The experiment count opens that version in Experiments. Select a historical result for reading, or inherit source with a new name. Only the current version allows experiment execution.

Use the chat menu to cite a published figure, table or report. Citations are explicit snapshots. A PDF citation uses at most eight rendered pages. No turn starts when a user creates a conversation or attaches evidence. KuroMimi's Antigravity `PreToolUse` hook hard-blocks all tool calls in bound mainline theory conversations (`@mainline-*`), while `SessionStart` / `PreInvocation` hooks inject the read-only mainline documents and cited evidence automatically. Do not override these settings.

Publication uses a separate local key under the private runtime directory and signed requests verified with OpenSSH on the remote host. For a second device, copy its publication public key from the Explore menu and approve it from an authorized device. Never distribute the private key. These controls govern KuroMimi operations. Independent clients with direct filesystem access require separate operating system permissions.

## Collaborators

After the first edition, existing publication keys keep full access. Other devices with SSH access to this registered project default to read access. Open Explore and use the mainline menu to share the local public key. On a full-access device, open Collaboration permissions, add the key or select a member, choose a role and confirm. Reload Explore after a change. A grant applies to this server project, independently of the chat client.

- Full access permits mainline edits, member management and experiment changes.
- Experiment access permits active experiment edits, lifecycle actions, conclusions and scoped tasks. Use experiment paths and tools. General commands, shared source edits and the external editor require full access.
- Read access permits inspecting documents, results and conclusions. Every role can pull results. The original project stays on the server.

Use the same release on every client. These roles apply to KuroMimi operations. For isolation from other SSH clients, older versions and user-supplied scripts, provision separate server accounts and filesystem permissions. Unversioned projects retain their existing development behavior.

## Shared experiment selection

Expand an experiment in Experiments, choose a folder in the terminal dropdown or choose an experiment in Sync. The current panel carries the selection across these views. Returning to Experiments expands that folder. A workspace change clears the selection. The selection stays local to the panel. Use the `kuromimi` tool with server, workspace and experiment for an explicitly scoped opening.

Use a direct folder such as `experiments/ablation/`. Its chats address individual questions. They share one tmux session named `ablation` and one result tree in `outputs/ablation/`. The panel shows an idle experiment even if no session or result exists. Only a same-name session rooted in the project or its matching experiment directory can supply the terminal. Nonmatching sessions remain untouched. Use letters, numbers, underscores, spaces and hyphens for new experiment names. Start with a letter, number or underscore and avoid a double underscore prefix.

Manual review and transfer in the panel use one experiment and, optionally, one module. The automatic sync switch controls the workspace watcher, which handles eligible experiments separately. The explicit CLI batch command remains available.

## Desktop shortcuts

The navigation bar shows the active workspace. Use the opposing arrows next to its name to open the workspace switcher. Pick a server, select a registered workspace or enter a custom path, then select the environment. Confirm to apply the change. Escape or Cancel keeps the previous workspace. The editor icon opens the active workspace in VS Code.

In the Monitor tab, use the dropdown with the terminal icon to choose an experiment. The GPU view stays above the experiment output even in a narrow sidebar. The terminal gets any unused GPU space on opening. Drag the horizontal divider to adjust heights or double-click to restore automatic sizing. Hover over either pane to copy or expand it. Terminal cells keep their native proportions. Scroll horizontally for long output in narrow views. Resizing the panel never changes remote tmux geometry. The panel reads snapshots only while visible. The upper panel reads GPU metrics and compute PIDs visible to nvidia-smi across the selected Linux or WSL host. Select a device row to filter by GPU and select it again to show all processes. Jobs with multiple GPU contexts appear once. Only processes of the SSH account can show expanded command arguments. Common credential arguments are masked. The session dropdown only changes the lower terminal. Workspace access and registration checks still apply. It never attaches an interactive client. One SSH request returns both the GPU data and the selected task snapshot. No monitoring daemon, HTTP endpoint or extra port is required.

For a per-chat pin use the command returned by `monitor_sessions` or run the following in your terminal:

```sh
~/kuromimi/kuromimi-agy --server NAME --workspace PATH monitor --terminal
~/kuromimi/kuromimi-agy --server NAME --workspace PATH review-sync
```

The first command refreshes a read-only snapshot of a chosen workspace session. Ctrl+C stops the local viewer and leaves the task running. The second reads pending changes and calls Git in no-index mode for text files up to 1 MiB. It does not create a repository or sync files. The desktop panel can open existing local copies with the host file viewer. Finder opens the corresponding local experiment folder without initiating a transfer.

## SSH monitoring

Run `kuromimi --server NAME --workspace PATH monitor` for the registration ID, GPU status and eligible tmux sessions. The viewer lists panes in the SSH account's tmux server. It selects the active window's task pane, skips nvitop and reads with `tmux capture-pane -p`. It rejects unregistered roots, sessions outside the workspace and panes that move during capture. Never attach, send input or start a service for monitoring.

Use the existing remote registry if present. New installations use `~/.local/share/kuromimi/workspaces.json` on the remote account. Keep one canonical root per ID. Change registrations only at the user's explicit request.

## GPU and task panes

Install the bundled `assets/tmux-layout.sh` on the remote Linux account as `~/.local/bin/kuromimi-tmux-layout` (mode 755). Add these hooks to the user's active tmux configuration and source that configuration in a running server. Set `@kuromimi_nvitop` to the actual executable if tmux cannot find it on PATH.

```tmux
set-hook -g after-new-session[8765] 'run-shell "$HOME/.local/bin/kuromimi-tmux-layout #{q:socket_path} #{q:pane_id}"'
set-hook -g after-new-window[8765] 'run-shell "$HOME/.local/bin/kuromimi-tmux-layout #{q:socket_path} #{q:pane_id}"'
```

When launching a task manually from the project root, use the exact experiment name as the session name. Check for an existing session first. The hook splits its window horizontally, places nvitop on the left and keeps the task selected on the right. Each additional window uses the same pair. The nvitop pane exits when the task ends. This optional layout is independent of the SSH monitor.

## Desktop output sync

Use Python 3.9+ and OpenSSH. On macOS install rsync on both ends. Windows receives selected files over SSH with Python and needs no rsync. For WSL use the KuroMimi WSL SSH identity. The sync target is `~/kuromimi/workspaces/SERVER/REGISTERED_ID/outputs/` or its equivalent in a custom runtime.

All sync commands require an exact registered directory in the shared server registry, except stopping a job. This is the KuroMimi workspace registry. Each entry maps a unique ID to an absolute Linux directory, for example `{"project": "/mnt/d/project"}`. Use the existing file, preserve other registrations and change entries only on explicit user request. A child directory does not inherit a registration. Monitoring and sync share this registry.

```sh
~/kuromimi/kuromimi-agy --server NAME --workspace PATH sync --enable
~/kuromimi/kuromimi-agy --server NAME --workspace PATH sync
~/kuromimi/kuromimi-agy --server NAME --workspace PATH sync ablation tab
~/kuromimi/kuromimi-agy --server NAME --workspace PATH sync --dry-run
~/kuromimi/kuromimi-agy --server NAME --workspace PATH sync --disable
```

Use `sync EXPERIMENT MODULE` to pull one unit, `sync EXPERIMENT` for all three published modules, or `sync` for all experiments. Sync is one-way. Use Remove local copy in the experiment overflow menu to stop pulls for one experiment and move its synced folder to Trash or Recycle Bin. Both automatic and manual pulls respect the exclusion. Restore local sync makes it eligible again without enabling a paused watcher. These controls never issue remote commands. Remote updates may replace local copies. Remote deletions never delete local files. Keep personal edits separately.

`sync --enable` starts a macOS login job or a Windows user task for the selected registered workspace. The initial connection and reconnects reconcile published results. While connected, the remote helper waits for Linux inotify events or Windows FileSystemWatcher events for WSL drive mounts. The latter requires Windows PowerShell and WSL interoperability. Events are grouped before comparing file metadata. Only changed or missing files are transferred. There is no periodic file scan, new network port or installed server daemon. A sleeping or offline client catches up after reconnection. Use `sync --watch` to run in the foreground instead. Use `sync --disable` to stop the login job even offline and preserve local results. Removing registration stops active transfers on the next registration check. Never enable a paused workspace merely because a new chat opens.

Only normal files under matching experiment directories are eligible. Figures include PDF and standard image formats. Write tables as CSV. The browser can also read published JSON and JSONL in tab or report. Reports include Markdown, PDF, plain text, HTML, Word, TeX, reStructuredText and notebooks. Links, hidden files and raw subtrees are excluded. Report links to raw data, models and source files work on the server only.


Sync lists all experiments for the chosen edition. Selecting an experiment narrows its file list only. Explore and Sync send individual previews to Antigravity's native side-pane file viewer (`com.google.antigravity/toggle-aux-pane`) when available on a conversation surface. Remote previews up to 24 MiB use read-only copies under the private previews directory. Staging another file removes expired previews older than one day. A verified up-to-date local file opens directly. The built-in offline inline reader is used automatically on the global sidebar view or if the host cannot open a file. A preview never enables sync. Historical editions have no download or sync controls.

## Tools

Run `~/kuromimi/kuromimi-agy tool list` for the complete catalogue. For a pinned tool, use `~/kuromimi/kuromimi-agy --server NAME --workspace PATH tool review_sync`. To register an exact root after explicit authorization, use `~/kuromimi/kuromimi-agy --server NAME --workspace PATH tool register_workspace '{"id":"project"}'`. Use unregister_workspace with the same ID and path to remove it. Prefer these operations over editing the registry. Use the MCP server for structured arguments. A direct shell has the remote account's permissions. The dedicated file writer enforces a protected mainline path.

## Structure management

Run `layout inspect` for JSON review items. Run `layout ensure NAME` immediately before a generic write or run in an existing active experiment. In MCP use `ensure_layout`. Never use either to create an experiment. The desktop panel alone owns the one-time confirmation and undo controls.
