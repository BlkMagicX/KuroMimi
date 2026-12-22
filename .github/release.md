KuroMimi 0.3.0.0 updates the research workflow and fixes live monitoring in Codex and Antigravity.

- Monitor now falls back to the system process name when the GPU driver reports a placeholder. It shows individual task panes and automatically looks for output in another pane of the same experiment when the default pane is empty. Manual selection stays on the chosen pane.
- Mainline drafts can inherit unchanged documents and be reviewed together. Independent local writing works offline. Opening a chat no longer depends on the original Python environment being available.
- New experiment archives retain raw data. The update cannot recover data discarded by older archives. File operations check the affected paths, and managed jobs can share an experiment.
- Conclusions, evidence, knowledge cards and summaries support longer research records. Search, history, preview and synchronization support more granular reading and selection.
- Workspace access, local documents, Occam organization and Cube plotting have new configuration options. Publication, verdicts, inclusion and destructive actions still require the appropriate user decisions.

Choose the ZIP for your client and operating system, run the installer and restart the desktop app. The Linux workspace helper updates automatically on connection. Administrators running a separate Windows sync service should update it from the matching syncd source. Back up existing data before upgrading.
