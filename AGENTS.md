# KuroMimi remote development

Read ~/kuromimi/clients/codex/plugins/kuromimi/skills/kuromimi/SKILL.md and its references. Use the KuroMimi MCP tools or ~/kuromimi/kuromimi. Pin the server and verified absolute workspace in this chat. Keep remote project source, dependencies, jobs and original outputs on the host. Apply Occam to research and Cube to every new or revised scientific figure. Keep mainline documents exclusively under .explore/<version>/ on the server. Reserve core/ for shared implementation. Never register roots or enable sync implicitly. Read monitoring snapshots only through SSH. Never deploy a monitor service or open a monitoring port.

Use the exact folder name under experiments/ as the shared unit for chats, tmux and output sync. Keep one primary question per chat, one same-name session per running experiment and one outputs/<experiment>/ tree. Reuse another experiment's evidence when necessary without moving the chat or its outputs. Apply the same project skills across all experiments.

Only the user in the KuroMimi panel confirms server rename, archive, restore or permanent deletion. Never perform those operations through the shell. Exclude .archive/<experiment>/{code,fig,tab,report}/ from active work, monitoring and sync. Archiving irreversibly discards raw. Restoring recreates an empty raw directory. Preserve shared methods, mainline, local copies and Codex chats.

Keep one active mainline. The current edition is shared on the server per registered workspace. Use mainline_read and mainline_propose for requested edits in a development chat. Only the user can confirm edits or publish through Explore. Freeze the previous edition only on successful advancement. Never edit .explore/ or historical experiments. Check current experiment membership before execution. For a mainline chat use only the supplied documents and cited published results. Never invoke tools or run or delegate experiments in a mainline chat. Use the Experiments tab for execution.

Opening a project is inspection only. Use ensure_layout for the active experiment before generic writes and runs. Keep organization requests in the KuroMimi review panel. Only the user confirms moves and undo. Preserve paused sync.

When developing KuroMimi itself, maintain one repository and release version. Change common code once. Keep Codex and Antigravity functionality aligned, including host-specific chat, preview, theme, hooks and clipboard behavior. Build both clients with python3 -B release.py and check all four installers. Never package the developer's state or team configuration.
