KuroMimi 2.4.0 brings the same experiment workflow to Codex and Antigravity on macOS and Windows.

- Open a workspace with one remote snapshot. Structure checks and server diagnostics run in the background.
- Occam prepares the current experiment's missing output directories before managed writes and runs. Opening the panel does not alter the remote project.
- In Experiments, expand suggestions or choose the structure check from an experiment menu. The signed-in native CLI reviews new eligible files independently. Only anonymous file categories and selected hints are passed to the model. This can use model quota. Unchanged items reuse cached decisions.
- Review exact moves and confirm once. Uncertain files stay put. Reopen the structure check to undo the last batch per experiment from either client. Changes, conflicts or running tasks stop the operation.
- Both clients share workspace data, experiment pins, preferences, preview files, review decisions and one sync job. Chat bindings, pins and citations stay separate.
- The rabbit in the toolbar reflects SSH connectivity, active experiment tasks and file transfers. It respects reduced motion and pauses when the panel is hidden.

### Install

Choose one ZIP for your client and operating system. Extract the entire folder. Install Python 3.9+, OpenSSH, Git and the matching signed-in CLI. Use the same account as the desktop app.

- On macOS, open `Install-macOS.command` or run `python3 -B -X utf8 install.py`.
- On Windows, open `Install-Windows.cmd` or run `py -3 -B -X utf8 install.py`.

Restart your client. Add a server in Settings or supply a trusted team configuration separately with `--config`. Use your own authorized SSH key. Existing settings and sync pauses are preserved. No personal credentials, workspace profiles, research data or chat history are included.
