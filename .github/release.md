KuroMimi 2.4.4 lets you start a research conversation directly from Antigravity's full-page view. Choose a mainline or experiment, enter a note and open the new conversation in the desktop sidebar. You can start with your question without copying any context.

### Antigravity full-page conversations

- KuroMimi creates an empty native conversation and binds its ID. The first turn receives the edition documents, scope and KuroMimi, Occam and Cube rules. No model prompt or experiment runs during creation.
- Reopening an older pending row refreshes its context and preserves citations. If the desktop reply was lost, KuroMimi checks the binding tag before creating another conversation.
- The bundled conversations sidecar runs under Antigravity and opens no listening port. If disabled, enable the KuroMimi conversations entry in Sidecars and reopen the pending row.

### Install

Choose one ZIP for your client and operating system. Extract the entire folder. Install Python 3.9+, OpenSSH, Git and the matching signed-in CLI. Use the same account as the desktop app.

- On macOS, open `Install-macOS.command` or run `python3 -B -X utf8 install.py`.
- On Windows, open `Install-Windows.cmd` or run `py -3 -B -X utf8 install.py`.

Restart your client. Add a server in Settings or supply a trusted team configuration separately with `--config`. Use your own authorized SSH key. Existing settings and sync pauses are preserved. No personal credentials, workspace profiles, research data or chat history are included.
