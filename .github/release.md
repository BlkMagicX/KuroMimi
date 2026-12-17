KuroMimi 2.4.3 initializes new research conversations from the server edition and the installed workspace skills in both Codex and Antigravity.

### Chat initialization

- A mainline conversation receives its selected edition's outline, baseline and evolution where available. It stays read-only, including when discussing figures.
- An experiment conversation receives the current edition and one exact experiment binding with the remote environment, code, outputs and tmux session. Opening a conversation starts no jobs.
- KuroMimi, Occam and Cube rules apply from the first message. Text attachments are included, other files are listed by name. If a required reference cannot be loaded, creation stops before starting a conversation.
- Fix the incomplete Antigravity adapter import in the 2.4.2 source tag. Retain automatic recovery of unbound conversations, the pending state and the full-page copy option.

### Install

Choose one ZIP for your client and operating system. Extract the entire folder. Install Python 3.9+, OpenSSH, Git and the matching signed-in CLI. Use the same account as the desktop app.

- On macOS, open `Install-macOS.command` or run `python3 -B -X utf8 install.py`.
- On Windows, open `Install-Windows.cmd` or run `py -3 -B -X utf8 install.py`.

Restart your client. Add a server in Settings or supply a trusted team configuration separately with `--config`. Use your own authorized SSH key. Existing settings and sync pauses are preserved. No personal credentials, workspace profiles, research data or chat history are included.
