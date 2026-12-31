# Commands

On macOS run `~/kuromimi/kuromimi`. On Windows use `& "$HOME/kuromimi/kuromimi.ps1"`. Both start the native CLI.

```sh
~/kuromimi/kuromimi start
~/kuromimi/kuromimi start myserver 'D:/project' --no-editor
~/kuromimi/kuromimi --server myserver --workspace /mnt/d/project run 'pwd'
```

- Select a server with `connect NAME`, browse with `ls PATH`, and choose a workspace with `use PATH`. Both `start` and `use` accept `--no-editor`. `servers`, `status`, and `doctor` show configuration, selection, and connection health.
- Pin the server and absolute Linux workspace using global options before each subcommand. `start NAME PATH` saves a selection. Per-call overrides keep concurrent chats independent.
- Use `run COMMAND`, `shell`, and `tunnel` for remote execution and port forwarding. Use `read PATH` to display the first 200 lines of text or return binary contents. Use `--start` and `--lines` for text ranges, or `--raw` for an exact byte stream.
- Use `write PATH` with UTF-8 text on standard input. Use the installed native launcher for your platform.
- For research, pass the pinned workspace to `layout extend experiment NAME` or `layout audit`. For scientific figures, use `plot --python /path/to/project/python experiments/ablation/plot.py`. KuroMimi makes the local Cube helpers and palette temporarily available on the server.

## Explore

Use 推进 from an experiment in the current edition to branch into independent work. A current mainline or the source experiment can use theory_manage progress_experiment with experiment, target, content and reason. Use continue_experiment to carry a historical experiment into the current edition. Both accept note and task for an unstarted conversation on the destination. A child directory shares a verdict and never establishes lineage. The signed plan keeps the upstream question, explicit reason to proceed and a revision of the supporting record. It copies selected files, excluding raw data and chats. A connection is not an inclusion decision. A changed ancestor requires review and does not reset the downstream verdict. Use 延续 for moving to a later edition.

In a bound experiment chat call mainline_read with view=upstream, the ancestor experiment key and optionally its version. Compare atCreation with the current conclusion and evidenceState. Only follow validated incoming links. If changed, unavailable or marked for review, do not assume a prior result still holds. Use view=section to read the mainline around an excerpt's document and start line. The stages use different budgets as work develops. Empty allocations are redistributed, never used to load unrequested sibling conversations.


Use the current edition menu to edit the outline, baseline or change notes. Import a Markdown file or ask the local Agent to draft it from the selected document. Review the proposed text and confirm before the signed update reaches the server. Other authorized clients refresh from the same registered project, even when output sync is paused. Publishing the next edition freezes the preceding one.

In Explore, use + beside the current edition’s attachment picker to add files. Select an attachment and use its menu to replace its contents, rename it or delete it. Replacement keeps the original filename. Confirm each change. Local mainline chats refresh the attachment list on their next turn. Read the contents on demand. New editions copy checked attachments by default. Clear a checkbox to omit a file from the new edition. Historical copies are read-only.

To continue unfinished work, open a historical experiment in Explore and choose Continue in current edition from its menu. Alternatively select active experiments when advancing the mainline. A fresh storage key keeps the old directories, chats and terminals intact. The same display name may be used in later editions. Both directions of the link are visible in the inspector.

Purpose, source and configuration, history links and prior evidence references are selected by default. Code selection accepts paths relative to the original experiment. Checkpoints and regular output files are opt-in copies on the server. The picker excludes raw subtrees, hidden paths, linked files, environment and build caches. Old conclusions, verdicts and inclusion decisions are never assigned to the new stage. Review absolute paths in copied scripts before running them. New chats may reuse an environment and explicitly quote up to 24 recent messages and 8,000 characters from one local source conversation. Native conversations and private history remain separate.

Development agents can use `mainline_read` and `mainline_propose`. Pass server, workspace and id to both (and optional `version` or `experiment` to `mainline_read` for on-demand L2 inspection). To propose an edit include revision, path and the full Markdown content. A pending draft is local until the user confirms in Explore. Do not approve drafts programmatically.

Explore unifies the bottom-up Spine & Leaf research tree (`M1 -> ... -> Mn -> Goal`) and top-level experiment leaves (`support`, `refute`, `anomaly`, `active`, `pruned`) in one workbench. Select a mainline node or leaf to inspect its documents, verdict, context inclusion status, purpose, conclusion, key evidence (`📎`) and linked host chats. Use the embedded module tabs to switch views. Manage workspaces from Settings. Users with experiment or full access can revise a historical verdict in Explore. Changing it clears context inclusion. Historical documents and results remain frozen. Inherit source with a new name to continue work. Only the current version allows experiment execution.

Use the chat menu to cite a published figure, table or report. Citations are explicit snapshots. Select PDF pages for citation and send large selections in batches. Attaching evidence sends no prompt. For bound mainline chats follow [KuroMimi permissions](../SKILL.md). The CLI examples below are for development and experiment work.

Publication uses a separate local key under the private runtime directory and signed requests verified with OpenSSH on the remote host. For a second device, copy its publication public key from the Explore menu and approve it from the workspace administrator. Never distribute the private key. These controls govern KuroMimi operations. Independent clients with direct filesystem access require separate operating system permissions.

## Collaborators

Registration binds exactly one administrator to the registering device, before the first edition. Share only the local public key from the Explore menu. The administrator can grant, change or revoke a role there. A revoked device loses subsequent server access in KuroMimi. Already downloaded copies remain local. Pending devices can share their key. Codex and Antigravity use the same device identity.

- Full access permits mainline edits and experiment changes.
- Experiment access permits active experiment edits, lifecycle actions, conclusions and scoped tasks. Use experiment paths and tools. General commands, shared source edits and the external editor require full access.
- Read access permits inspecting documents, results and conclusions. Every role can pull results. The original project stays on the server.

Use the same release on every client. These roles apply to KuroMimi operations. For isolation from other SSH clients, older versions and user-supplied scripts, provision separate server accounts and filesystem permissions.

## Shared experiment selection

Select an experiment leaf in Explore, choose a folder in the Monitor terminal dropdown or choose an experiment in Sync. The current panel carries the selection across these views. Returning to Explore focuses that leaf. A workspace change clears the selection. The selection stays local to the panel. Use the `kuromimi` tool with server, workspace and experiment for an explicitly scoped opening.

Use a direct folder such as `experiments/ablation/`. Its chats address individual questions. They share results under outputs/ablation/. The panel shows an idle experiment even if no session or result exists. Managed sessions are mapped by workspace and experiment. Monitor filters panes individually. Experiment names can include periods.

Manual review and transfer in the panel use one experiment and, optionally, one module. The automatic sync switch controls the workspace watcher, which handles eligible experiments separately. The explicit CLI batch command remains available.

## Desktop shortcuts

The navigation bar shows the active workspace. Use the opposing arrows next to its name to open the workspace switcher. Pick a server, select a registered workspace or enter a custom path, then select the environment. Confirm to apply the change. Escape or Cancel keeps the previous workspace. The editor icon opens the active workspace in VS Code.

In the Monitor tab, use the dropdown with the terminal icon to choose an experiment. The GPU view stays above the experiment output even in a narrow sidebar. The terminal gets any unused GPU space on opening. Drag the horizontal divider to adjust heights or double-click to restore automatic sizing. Hover over either pane to copy or expand it. Terminal cells keep their native proportions. Scroll horizontally for long output in narrow views. Resizing the panel never changes remote tmux geometry. The panel reads snapshots only while visible. The upper panel reads GPU metrics and compute PIDs visible to nvidia-smi across the selected Linux or WSL host. Select a device row to filter by GPU and select it again to show all processes. Jobs with multiple GPU contexts appear once, with per-device SM and VRAM readings. Values marked 整卡 describe the whole device when per-process counters are unavailable. Only processes of the SSH account can show expanded command arguments. Common credential arguments are masked. The session dropdown only changes the lower terminal. Workspace access and registration checks still apply. It never attaches an interactive client. One SSH request returns both the GPU data and the selected task snapshot. No monitoring daemon, HTTP endpoint or extra port is required.

On Codex for macOS the plugin includes `assets/environment.toml`. Only copy it to a local project with no existing `.codex/environments/environment.toml`. Preserve project edits. For a per-chat pin use the command returned by `monitor_sessions` or run the following commands in your terminal.

```sh
~/kuromimi/kuromimi --server NAME --workspace PATH monitor --terminal
~/kuromimi/kuromimi --server NAME --workspace PATH review-sync
```

The first command lists visible sessions. Append the exact session name to read its terminal snapshot. The second command reads pending changes without creating a repository or syncing files. Opening the local folder starts no transfer.

## SSH monitoring

Run `kuromimi --server NAME --workspace PATH monitor` for the registration ID, GPU status and eligible tmux sessions. The viewer lists panes in the SSH account's tmux server. It selects the active window's task pane, skips nvitop and reads with `tmux capture-pane -p`. It rejects unregistered roots, sessions outside the workspace and panes that move during capture. Never attach, send input or start a service for monitoring.

Use the existing remote registry if present. New installations use `~/.local/share/kuromimi/workspaces.json` on the remote account. Keep one canonical root per ID. Change registrations only at the user's explicit request.

## GPU and task panes

Monitor reads nvitop hardware and process snapshots above a single read-only tmux terminal for the selected experiment. It falls back to nvidia-smi when nvitop is unavailable. To use a separate nvitop installation, put its absolute Python interpreter path in ~/.config/kuromimi/nvitop-python on the remote account. No tmux GPU window, automatic split or monitoring daemon is needed.

Use one persistent terminal per experiment. Resume a finished task in its original pane. Do not start a second window or split the terminal. Keep progress visible on stdout. If a log is needed, preserve the command's exit status and mirror output with tee.

## Desktop output sync

Use Python 3.9+ and OpenSSH. Open the registered workspace once to enroll the HTTPS endpoint and its private trust anchor over SSH. The read-only Rust service shares a native filesystem index across clients. Each client signs a short-lived challenge with its local publication key. Keep SSH for development, administration and monitoring. Legacy servers without an endpoint still require rsync for macOS.

The sync target is `~/kuromimi/workspaces/SERVER/REGISTERED_ID/outputs/` or its equivalent in a custom runtime.

All sync commands require an exact registered directory in the shared server registry, except stopping a job. This is the KuroMimi workspace registry. Each entry maps a unique ID to an absolute Linux directory, for example `{"project": "/mnt/d/project"}`. Use the existing file, preserve other registrations and change entries only on explicit user request. A child directory does not inherit a registration. Monitoring and sync share this registry.

```sh
~/kuromimi/kuromimi --server NAME --workspace PATH sync --enable
~/kuromimi/kuromimi --server NAME --workspace PATH sync
~/kuromimi/kuromimi --server NAME --workspace PATH sync ablation
~/kuromimi/kuromimi --server NAME --workspace PATH sync --dry-run
~/kuromimi/kuromimi --server NAME --workspace PATH sync --disable
```

Use `sync EXPERIMENT` to pull one unit-cohesive experiment folder (`outputs/<experiment>/`, skipping any `raw/` subtree at any depth), or `sync` for the authorized outputs tree. Legacy `sync EXPERIMENT MODULE` calls remain accepted for compatibility. Sync is one-way. Use Remove local copy in the experiment overflow menu to stop pulls for one experiment and move its synced folder to Trash or Recycle Bin. Both automatic and manual pulls respect the exclusion. Restore local sync makes it eligible again without enabling a paused watcher. These controls never issue remote commands. Remote updates may replace local copies. A mirror-capable server rechecks paths before the desktop moves tracked deletions and replaced files to Trash. Moves and renames appear at their new paths. Local-only files survive. Older servers continue download-only sync. Module-only pulls leave other files untouched. A confirmed permanent deletion of an active experiment or subexperiment also trashes its matching local copy on the confirming device after server success. Keep personal edits separately.

`sync --enable` starts a macOS login job or a Windows user task for the selected registered workspace. The initial connection and reconnects reconcile published results. While connected, server-sent events invalidate affected modules. Coalesce writes, reconcile on reconnect and batch small transfers over reusable HTTPS connections. Never switch a configured workspace to SSH on a sync error. A sleeping or offline client catches up after reconnection. Use `sync --disable` to stop the login job even offline and preserve local results. Removing registration stops active transfers on the next registration check. Never enable a paused workspace merely because a new chat opens.

On the administrator device mirror every regular file and empty directory under `outputs/<experiment>/`, including hidden files and files without extensions. Shared devices follow the configured publication scope. No changes flow back to the server. Default to 600 DPI PNG and choose vector PDF when useful. Choose suitable table and note formats. Keep links and `raw/` trees out of sync. Preview and transfer are separate actions.


Use ordinary nested folders for stages that share an experiment. A direct subexperiment can share the parent’s chat and verdict. For a unit needing its own chat, tasks and verdict, choose a parent in New experiment and use the separate experiment identifier shown there. Groups can be nested. Preserve existing folder identities. Bind evidence to the owning experiment and keep heavy data under `raw/`.

Sync lists files by edition and experiment. Search by name, path or code. Use the attachment control to toggle key evidence. File clicks prefer the host viewer. Option or Alt opens an embedded preview. Explore keeps inline evidence inspection. See [desktop behavior](desktop.md) for viewer availability. A preview never enables sync. Historical editions have no download or sync controls.

## Tools

Inside an active experiment, authorized shell deletion of files and subexperiments needs no panel confirmation. For a whole subexperiment use the delete_subexperiment tool with server, workspace, id, experiment and target. The target is a single direct child name such as round-3. Pass one target per call. The tool checks the workspace, permissions, active edition, matching paths and running tasks before removing the nested code and results and trashing matching local copies. It cannot delete the top-level experiment. Keep whole top-level deletion in the panel.

Run `~/kuromimi/kuromimi tool list` for the complete catalogue. For a pinned tool, use `~/kuromimi/kuromimi --server NAME --workspace PATH tool review_sync`. To register an exact root after explicit authorization, use `~/kuromimi/kuromimi --server NAME --workspace PATH tool register_workspace '{"id":"project"}'`. Use unregister_workspace with the same ID and path to remove it. Prefer these operations over editing the registry. Use the MCP server for structured arguments. A direct shell has the remote account's permissions. The dedicated file writer enforces a protected mainline path.

## Structure management

Use `tool run_command '{"experiment":"NAME","step":"Check inputs","command":"python check.py"}'` for a short experiment step. Long steps use `start_experiment` or `resume_experiment` with the same arguments. Only add `"enqueue":true` to an authorized long step to execute it after the current batch succeeds. Queued work stops at the first failed or interrupted command. Commands with no experiment outside a bound chat stay outside tmux. Output persists on the remote host under `$HOME/.local/share/kuromimi/terminals` and is readable by workspace members with monitor access. It does not sync as a research result. Do not print secrets.

**Experiment progress**

Use short English labels such as `Step 5.2 · Benchmark all layers`. The terminal shows Beijing time. Keep raw measurements intact. Print one public `[PLAN]` line and a `[DONE]` line per completed stage. Use `[WARN]` and `[ERROR]` for diagnostics. Use one coordinator across workers. Report real counts every 2–5 seconds and immediately on stage changes. Keep the same unit within a stage. A count of 100% can still mean the script is finalizing. Only the worker reports exit status.

A standard tqdm display with count, total, elapsed time and rate works without changes. For structured progress, atomically replace the current step's JSON file with a single UTF-8 record under 4096 bytes. Use the provided run ID and increase the sequence number on each update. Keep the stage label stable and put the active item in `current`. Omit `total` if unknown. Optional `rate` is units per second and `eta_s` is the estimated seconds remaining in this step. Do not report an estimate for the whole experiment. The panel estimates from recent samples if needed. Keep labels public and never include credentials.

```python
import itertools, json, os
from pathlib import Path

_sequence = itertools.count()
def report_progress(stage, current, done, total=None, unit="items", **estimate):
    path = os.getenv("KUROMIMI_PROGRESS_FILE")
    if not path:
        return
    record = dict(run_id=os.environ["KUROMIMI_RUN_ID"], seq=next(_sequence),
                  stage=stage, current=current, done=done, total=total, unit=unit,
                  **estimate)
    tmp = Path(path + ".tmp")
    try:
        tmp.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass  # Monitoring must not interrupt the experiment.
```

For example, call `report_progress("Benchmark", "Layer 7 / 10 · M5", 52, 80, "cases", rate=1.63, eta_s=17)` with values from the actual loop.


Run `layout audit` for a read-only report. Before a generic write or run for an existing active experiment, use `tool ensure_layout '{"experiment":"NAME"}'` with the pinned server and workspace, or call `ensure_layout` through MCP. Never use it to create an experiment. Only the user can confirm or undo organization in Explore.

## Desktop access

Open KuroMimi from the sidebar or side panel without sending a message or launching an editor. Check the saved server and path. Preserve the workspace across tabs and notifications. The switch icon selects server, workspace or custom path and environment. Only successful Open or Switch saves changes. A tool response does not prove the panel is visible.

Monitor reads host-wide GPU metrics and visible processes plus scoped read-only terminal journal pages or live tmux snapshots over one SSH request per refresh. For other accounts show program names only. Never send keystrokes, resize panes or copy terminal output or arguments into chat. In development use monitor_sessions on request. In mainline use only planning operations. Open synced folders in Finder or File Explorer.

Sync groups legacy and direct files by child and type. Search by name, path or experiment code. Preserve gaps in numeric order. Permanent deletion of a whole top-level experiment requires the panel. Inside an active experiment, authorized shell deletion of subexperiments and files does not require panel confirmation. A request to delete a file applies to that file alone. For a whole subexperiment prefer delete_subexperiment with the exact top-level experiment name and direct child name. It removes the exact match under `experiments/<experiment>/<target>` and `outputs/<experiment>/<target>` plus matching legacy raw, fig, tab and report subtrees, even when the code folder no longer exists. Never infer a path from a prefix or delete a same-name sibling in another branch. After verified success, move only the matching local sync tree to the system trash on the confirming device. Preserve siblings, other experiments, conversations and the existing chat hierarchy.

In Explore, only people label a conclusion as proof (`support`), refutation or anomaly and separately choose whether to include it as evidence. A label change clears inclusion unless the user explicitly confirms inclusion with that change. A nonempty text edit preserves inclusion. Clearing the conclusion withdraws inclusion. Before inclusion a knowledge card is private to the editing device. The user may bind cross-experiment evidence from included experiments in the same edition and authorize metadata-only raw indexes. Active and pruned experiments are excluded. Pruning leaves files in place. Publication selects all included experiments from the current edition by default. Earlier included experiments are optional citations. Deselecting a citation preserves inclusion.

Use the `⋯` menu for top-level rename, archive, restore, recycle and permanent deletion. Never remove or empty an entire experiment via shell or cleanup. Confirm each action separately, including reversal. Require the exact name for permanent deletion. Rename moves matching code and outputs including raw and updates local bindings. Leave source paths untouched. Resolve destination conflicts and check writers on affected paths. An idle shell or same-named session alone does not establish activity. Never interrupt jobs or overwrite a destination.

An archive at `.archive/<experiment>/{code,outputs}/` (compatible with legacy `{code,fig,tab,report}/`) retains code and all outputs, including raw data. Restore to an available name. Older archives cannot recover previously discarded files. Never copy or change shared code, models, datasets or mainline history. Recycling allows recovery. Permanent deletion removes the selected server data irreversibly. Keep conversation deletion independent.

Explore runs background layout and server checks. Report actionable issues. Never run jobs or clean up automatically. Removing a local copy requires confirmation and excludes that experiment from pulls. Keep remote preview available and leave server files and jobs alone. Restoring eligibility preserves pauses. Inspect transfers with `review_sync` and `review_diff`. Never initialize Git for sync review.
