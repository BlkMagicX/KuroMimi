KuroMimi 2.4.1 lets a research team revise its current mainline without starting a new edition or moving experiments.

### Edit the current mainline

- In Explore, open the current edition’s menu to edit the outline, baseline or change notes. Write directly or ask your local Codex or Antigravity client to draft a revision. Review the text and confirm before the server changes.
- In a development chat, ask the agent to propose an edit. The draft stays on your machine until you confirm it in Explore. A newer server revision blocks stale submissions.
- Publishing the next edition freezes the previous edition and its experiment membership. Reopening a theory chat through Explore picks up revisions to its own edition.

### Share one server copy

Explore stores the documents in `.explore/<version>/` in each registered server workspace. Readers with workspace access see the same documents even when output sync is paused. Publishing requires an authorized device.

Upgrade every client that uses the workspace. Earlier versions expect a matching `core/mainline.md`. KuroMimi now reads only the Explore copy and leaves any existing files in `core/` untouched. For an unversioned project, select your outline when publishing the first edition.

### Antigravity fix

The pre-tool hook now returns an explicit decision for ordinary tool calls. Read-only theory chats and independent analysis retain their restrictions.

### Install

Choose one ZIP for your client and operating system. Extract the entire folder. Install Python 3.9+, OpenSSH, Git and the matching signed-in CLI. Use the same account as the desktop app.

- On macOS, open `Install-macOS.command` or run `python3 -B -X utf8 install.py`.
- On Windows, open `Install-Windows.cmd` or run `py -3 -B -X utf8 install.py`.

Restart your client. Add a server in Settings or supply a trusted team configuration separately with `--config`. Use your own authorized SSH key. Existing settings and sync pauses are preserved. No personal credentials, workspace profiles, research data or chat history are included.
