KuroMimi 2.4.2 fixes reopening unbound Antigravity conversations created without live `ConversationService` credentials or from the full-page sidebar view.

### Antigravity unbound chat recovery

- Reopening an unbound Antigravity chat (`thread = NULL`) now creates and binds the conversation automatically when `ConversationService` is available, or returns its full initial binding context so the conversation side-pane can create and bind it in one click via `sendMessage`.
- In the full-page sidebar view (where host `sendMessage` is unavailable), clicking an unbound chat now keeps its `pending` state, explains how to bind it, and offers a one-click **Copy binding context** button instead of failing with a dead-end error.

### Install

Choose one ZIP for your client and operating system. Extract the entire folder. Install Python 3.9+, OpenSSH, Git and the matching signed-in CLI. Use the same account as the desktop app.

- On macOS, open `Install-macOS.command` or run `python3 -B -X utf8 install.py`.
- On Windows, open `Install-Windows.cmd` or run `py -3 -B -X utf8 install.py`.

Restart your client. Add a server in Settings or supply a trusted team configuration separately with `--config`. Use your own authorized SSH key. Existing settings and sync pauses are preserved. No personal credentials, workspace profiles, research data or chat history are included.
