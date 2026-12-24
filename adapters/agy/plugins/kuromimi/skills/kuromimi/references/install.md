# Install KuroMimi for Antigravity

Use Python 3.9+ and an OpenSSH client. Run `python3 install.py` from the distribution root (on Windows use `py -3 install.py`). The installer copies the runtime under `~/kuromimi/clients/antigravity`, preserves existing personal state and credentials in `~/kuromimi`, and installs the native Antigravity plugin bundle directly into `~/.gemini/config/plugins/kuromimi/`. Antigravity discovers new plugins automatically with no manual config edits required. Repeating installation upgrades the plugin without resetting the selected project. Use `--runtime-only` for a CLI-only installation.

## Join by invitation

After installing the plugin, connect to the team's private network. Open a trusted KuroMimi invitation link with the panel available, or paste the link or KM code in Settings → Join workspace. Confirm the destination. The panel opens the workspace after approval. No team ZIP, shared login or private key exchange is needed. Keep invitations out of prompts and logs.

The workspace administrator uses Explore → … → Collaboration to create, review or withdraw invitations. Check the configured expiry and device count on the invitation. Every application requires administrator approval, including read-only requests. Withdrawing an invitation does not revoke an existing device. Revoke the device separately to stop future access. Editing and monitoring require independent SSH authorization. Use Settings → Connect development environment after login access is ready.

The most recently opened or refocused panel automatically takes control in that client. Inactive panels stop polling. Codex and Antigravity have independent panel sessions. Changing panels leaves running experiments and sync settings intact.

## Install from a trusted team configuration

Extract the plugin. Keep the internal configuration separate. Run one command from the extracted KuroMimi folder with the path to the supplied ZIP or JSON:

- macOS or Linux — `python3 -B -X utf8 install.py --config "/path/to/team.zip"`
- Windows PowerShell — `py -3 -B -X utf8 install.py --config "C:\path\to\team.zip"`

Alternatively, place the trusted `KuroMimi-config.json` beside `install.py` and run the standard installer. It checks the server host key, SSH access, registered workspace, environment, and monitoring before saving the selection. Open **KuroMimi** from Antigravity's left sidebar or the conversation side-pane `+` menu. No registration or automatic sync is enabled by setup.

Use your own SSH key, already authorized on the target and on both SSH hops for a Windows/WSL server. An existing profile or managed identity takes priority. Otherwise the installer uses a single standard `id_ed25519` or `id_rsa`. If ambiguous, supply `--identity PATH` to select a key. Never share a private key. Resolve any host key conflict with the administrator.

## Manual setup

Add a server through Settings or edit `~/kuromimi/config/servers.json` using `assets/servers.example.json`. Run `~/kuromimi/kuromimi-agy setup`, `~/kuromimi/kuromimi-agy --server NAME bootstrap`, and for a Windows target only `~/kuromimi/kuromimi-agy --server NAME authorize-wsl` in a trusted local terminal. Confirm host identities and perform first login interactively. For native Linux set `transport` to `linux`. Windows hosts need OpenSSH and WSL with SSH, an Ed25519 host public key, and `nc`. VS Code requires its CLI and Remote - SSH extension. Select the remote project with `~/kuromimi/kuromimi-agy start NAME PATH`.

Consider remote `tmux` for persistent runs. Monitor displays GPU metrics directly. Do not install automatic nvitop split hooks for KuroMimi tasks. A registered workspace uses SSH alone for monitoring. Install `tmux` and `nvidia-smi` on the remote host for terminal snapshots and GPU data respectively. No monitoring port or daemon is needed. Use Git for reviewing text changes. Cube requires `matplotlib >= 3.7`, `pypdf`, and `numpy`. macOS sync needs `rsync` on both ends.

## Antigravity conversations and hooks

Opening a registered workspace in KuroMimi prepares the local sync root at `~/kuromimi/workspaces/<server>/<workspace-id>/` with shared instructions in `AGENTS.md` and local results in `outputs/`, plus a directory alias under `~/kuromimi/workspaces/.projects/<server>/agy-<workspace-id>`.

Managed chats are tracked in `~/kuromimi/conversations/chats.sqlite3`. When Antigravity's `ConversationService` is available, creating/renaming/archiving/deleting a chat in KuroMimi synchronizes directly with Antigravity conversations. Bundled `hooks.json` (`kuromimi-mcp --agy-hook`) automatically injects experiment binding context, mainline theory documents, experiment rename updates, and cited evidence on the next turn, and restricts mainline tools as described in the [KuroMimi skill](../SKILL.md). Direct edits to `core/mainline.md` and `.explore/` are blocked.

## Full-page conversations

The Antigravity app runs the bundled KuroMimi sidecar (`sidecars/conversations`) as a native Sidecar Web UI in both the sidebar full-page view (`SIDECAR_UI_ENTRYPOINT_SIDEBAR`) and the conversation side pane (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`). Creating or selecting a mainline or experiment conversation binds its ID, queues the workspace rules and edition for the first turn, and opens or focuses the conversation directly in Antigravity via `window.sidecar.ui.toggleConversation` (including side-by-side Split View from full-page mode). If the sidecar is disabled, enable KuroMimi under Automations / Sidecars.

## Verification

After installation, validate the plugin bundle with:

```sh
agy plugin validate ~/.gemini/config/plugins/kuromimi --strict
```

If an older MCP server instance was already running, restart it in Antigravity's **MCP Servers** settings or reopen the KuroMimi panel.

## Two clients on one computer

Install the matching package for each client. Codex uses `~/kuromimi/clients/codex` and Antigravity uses `~/kuromimi/clients/antigravity`. Both read the same server profiles, workspace selection and sync state under `~/kuromimi`. Bindings stay in separate databases. Leave sync paused until explicitly requested.

Sign in to the corresponding native CLI for automatic Occam proposals. Eligible new files can use model quota. No extra API key is required. If the client fails, return to the experiment menu in Explore after resolving the CLI issue and explicitly request reanalysis. Checks and proposals never move files. Confirmation uses current server state. Undo is stored beside the server registry, outside the workspace.

## Desktop updates

Open the panel to check the latest stable GitHub release in the background. Both desktop clients reuse the result for up to 12 hours. A dot on Settings indicates a newer release. Click the installed version in Settings to check again or expand the release notes. Only the user can confirm an update in the panel. This downloads and verifies the package for the current client and operating system. Restart that client after installation. A failed installation attempts to restore the previous runtime and host registration. If recovery fails, keep the indicated backup for manual repair.
