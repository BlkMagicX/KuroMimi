KuroMimi 0.2.7.3 fixes desktop startup, panel handoff and mainline conversations.

- Codex now starts the plugin from its installed path.
- Opening another KuroMimi panel automatically transfers control within the same client. The previous panel stops polling.
- Antigravity can reopen mainline conversations without treating their read-only label as a Python environment.

**Upgrading from 2.7.2 or earlier?** Download the ZIP for your client and platform, extract it, run the installer and restart the desktop app. Older updaters only recognize three-part versions. No sync service restart is required.

Releases now use `A.B.C.D` for public launches, major updates, smaller features and fixes. The previous 2.7.2 corresponds to 0.2.7.2.
