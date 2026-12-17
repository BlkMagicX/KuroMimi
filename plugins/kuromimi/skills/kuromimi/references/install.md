# Install KuroMimi

Use Python 3.9+ and an OpenSSH client. For a local Codex marketplace, run `python3 install.py` from the distribution root. On Windows use `py -3 install.py`. The installer copies the package under ~/kuromimi/clients/codex, keeps personal state and credentials in ~/kuromimi and registers the local marketplace if the Codex CLI is available. Refresh the desktop app after installation. Repeating installation upgrades the runtime without resetting the selected project. Use `--runtime-only` for other hosts or a CLI installation. Use `--skills-dir PATH` for a separate skill host. For an MCP host, run `python3 -B -X utf8 /absolute/path/to/kuromimi/clients/codex/plugins/kuromimi/server.py` over stdio with the local user's environment. Use python on Windows. A host without skills can read ~/kuromimi/AGENTS.md.

## Install from a trusted team configuration

Use the same account and Codex home as the desktop app. Extract the plugin. Keep the internal configuration separate. Run one command from the extracted KuroMimi folder with the path to the supplied ZIP or JSON.

- macOS or Linux — `python3 -B -X utf8 install.py --config "/path/to/team.zip"`
- Windows PowerShell — `py -3 -B -X utf8 install.py --config "C:\path\to\team.zip"`

Alternatively, place the trusted `KuroMimi-config.json` beside `install.py` and run the standard installer. It checks the server host key, SSH access, registered workspace, environment and monitoring before saving the selection. Reopen Codex and open KuroMimi. No registration or automatic sync is enabled by setup.

Use your own SSH key, already authorized on the target and on both SSH hops for a Windows/WSL server. An existing profile or managed identity takes priority. Otherwise the installer uses a single standard id_ed25519 or id_rsa. If ambiguous, supply `--identity PATH` to select a key. Never share a private key. Resolve any host key conflict with the administrator.

## Manual setup

Add a server through Settings or edit ~/kuromimi/config/servers.json using assets/servers.example.json. Run `~/kuromimi/kuromimi setup`, `~/kuromimi/kuromimi --server NAME bootstrap`, and for a Windows target only `~/kuromimi/kuromimi --server NAME authorize-wsl` in a trusted local terminal. Confirm host identities and perform first login interactively. For native Linux set transport to linux. Windows hosts need OpenSSH and WSL with SSH, an Ed25519 host public key and nc. VS Code requires its CLI and Remote - SSH extension. Select the remote project with `~/kuromimi/kuromimi start NAME PATH`.

Use remote tmux for persistent runs. The optional native GPU layout needs nvitop and GNU tail. A registered workspace uses SSH alone for monitoring. Install tmux and nvidia-smi on the remote host for terminal snapshots and GPU data respectively. No monitoring port or daemon is needed. Use Git for reviewing text changes. The optional macOS project actions are in the plugin’s `assets/environment.toml`. Cube requires matplotlib >=3.7, pypdf and numpy. Mac sync needs rsync on both ends. Use file notifications on Linux or Windows PowerShell interop on mounted WSL drives.

## Shared Codex project

Use a current Codex CLI with app-server project and thread support. Reopen the desktop app after installing. Open a registered workspace in KuroMimi. Its local Codex project uses the same folder as the sync root, with shared instructions in `AGENTS.md` and local results in `outputs/`. For example, the registered ID `demo` creates `codex-demo`. Each new experiment chat joins that project. The desktop opens the project directory once. Confirm the folder if prompted. New chats appear under the project before you send a message on supported versions of Codex. KuroMimi uses the chat title as the preview. If your client lacks this capability, the panel tells you when a first message is needed. After archive or deletion the name is available again. Deleting a chat through KuroMimi also deletes it in Codex. Returning to the experiment list hides chats removed or archived in Codex. Restoring an archive makes it visible again.

## macOS desktop

Extract the macOS ZIP from the release. Open `Install-macOS.command` in the extracted folder or run `python3 -B -X utf8 install.py` in Terminal. Verify that the Codex CLI uses the same account as the desktop app. Restart Codex and open KuroMimi. Use Settings to add your own server.

## Windows desktop

Extract the complete Windows package and run Install-Windows.cmd as your normal user. Install Python 3.9+, OpenSSH Client, Git, Codex desktop and a current Codex CLI first. Verify that the CLI and desktop share the same local Codex home and account. Managed chats require app-server thread support and a registered codex:// handler. The installer records the local interpreter and CLI paths. For manual installation use `py -3 -B -X utf8 install.py`. Run CLI commands with `py -3 -X utf8 "$HOME/kuromimi/clients/codex/plugins/kuromimi/cli.py"` followed by the same arguments as on macOS.

File Explorer opens synced folders. Local removal uses Recycle Bin. Automatic sync uses Windows Task Scheduler for the current user only after explicit opt-in. It starts at login, watches server file events, and reconciles on reconnect. A one-time sync requires no scheduled task. Windows desktop and Windows server are independent choices.

## Two clients on one computer

Install the matching package for each client. Codex uses `~/kuromimi/clients/codex` and Antigravity uses `~/kuromimi/clients/antigravity`. Both read the same server profiles, workspace selection and sync state under `~/kuromimi`. Bindings stay in separate databases. Leave sync paused until explicitly requested.

Sign in to the corresponding native CLI for automatic Occam proposals. Eligible new files can use model quota. No extra API key is required. If the client fails, return to the Experiments menu after resolving the CLI issue and explicitly request reanalysis. Checks and proposals never move files. Confirmation uses current server state. Undo is stored beside the server registry, outside the workspace.
