KuroMimi 0.3.0.9 synchronizes output folders from the server to the desktop.

- On the administrator device, mirror regular files and empty directories under `outputs/<experiment>/` without extension filters. Nested `raw/` folders and links stay out. Shared devices keep their existing publication permissions.
- Manual sync, live updates and reconnection reconcile moves, renames and deletions. The desktop stages downloads, verifies missing paths with the server and moves obsolete tracked copies to Trash or Recycle Bin. Unrelated local files stay in place. Keep personal edits outside synced paths.
- Existing pauses and experiment selections remain in effect. Use `sync --dry-run` to review counts.

Install the matching Codex or Antigravity package and restart the client. Server administrators must update the separate sync service from this tag for mirroring. Older services continue to support downloads without automatic deletion.
