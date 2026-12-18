KuroMimi 2.4.5 brings device permissions, shared experiment conclusions and a folder view for published results to Codex and Antigravity.

### Collaborate on one research workspace

After the first mainline publication, existing authorized publication devices keep full access. Other devices with SSH access to the registered workspace start with read access. In Explore, use the mainline menu to share your device public key. A full-access member can add it under Collaboration permissions, change an existing role and confirm the update.

| Device role | Read editions, changes and conclusions | Sync results | Edit experiments | Edit the mainline and manage access |
| --- | --- | --- | --- | --- |
| Full access | Yes | Yes | Yes | Yes |
| Experiment access | Yes | Yes | Yes | No |
| Read access | Yes | Yes | No | No |

Access changes apply to the workspace without publishing a new edition. Devices cannot change their own role. General shell commands and external editor launches require full access. Unversioned workspaces retain the previous development behavior.

Upgrade all collaborators to 2.4.5. These controls govern KuroMimi operations. Use separate SSH accounts and filesystem permissions when direct shell access, older clients or custom experiment scripts must also be restricted.

### Results and reading

- Add or edit an experiment conclusion of up to 1,500 characters. Type it or import Markdown or text. Expand it to read Markdown and math. The report follows the experiment through sync, archiving and restoration.
- Import and review Markdown when editing a mainline document. Publishing the next edition still freezes the previous one.
- Browse Sync by experiment and expand folders in place. File icons distinguish PDFs, images, tables, documents and code.

### Install

Choose one ZIP for your client and operating system. Extract the entire folder. Install Python 3.9+, OpenSSH, Git and the matching signed-in CLI. Use the same account as the desktop app.

- On macOS, open `Install-macOS.command` or run `python3 -B -X utf8 install.py`.
- On Windows, open `Install-Windows.cmd` or run `py -3 -B -X utf8 install.py`.

Restart your client. Add a server in Settings or supply a trusted team configuration separately with `--config`. Use your own authorized SSH key. Existing settings and sync pauses are preserved. No personal credentials, workspace profiles, research data or chat history are included.
