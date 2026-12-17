![KuroMimi](docs/banner.png)

# Keep the insight. Kick out the clutter.

KuroMimi brings a remote research project into **Codex** and **Antigravity**. Follow a question from its first derivation to a running experiment and the figure that answers it. The code runs on your server. The evidence stays within reach of the conversation.

[Get KuroMimi 2.4.0](https://github.com/BlkMagicX/KuroMimi/releases/tag/v2.4.0) · [Codex guide](plugins/kuromimi/skills/kuromimi/references/install.md) · [Antigravity guide](adapters/agy/plugins/kuromimi/skills/kuromimi/references/install.md)

## Research First

Imagine a forecasting study. A smaller model seems more accurate on rainy days. Is it learning weather patterns, or did the split leak future observations?

Start a **theory conversation** to derive what leakage would look like. Cite an existing result directly. Theory chats can reason about the supplied evidence but cannot run experiments. When a prediction is testable, open an experiment conversation to test it.

## One Mainline

Explore keeps one active line of inquiry. Read an earlier version without changing the working version. Publishing a revision is a deliberate, signed action. Each experiment remains attached to the version that motivated it.

| Version | Question in `mainline.md` | Change in `evolution.md` | Conditions in `baseline.md` |
| --- | --- | --- | --- |
| 1 | Does model size affect forecast error? | Initial hypothesis | Fixed data and forecast horizon |
| 2 | Does the advantage survive a time split? | Prevent overlap between train and test | Same models, chronological split |

## Everything Is an Experiment

Select **time-split** once. The experiments, monitor and sync views follow that same folder. Give each conversation one question. Reuse evidence from a neighboring experiment when it helps.

| What you want to do | Where it lives |
| --- | --- |
| Inspect the split and change its implementation | `experiments/time-split/` |
| Follow the running job | The read-only `time-split` tmux session |
| Compare predictions against observations | `outputs/time-split/tab/` |
| Inspect the error curve | `outputs/time-split/fig/` |
| Read a requested write-up | `outputs/time-split/report/` |

Archive an experiment to remove it from active work. **Archiving discards raw outputs.** You can restore its code, figures, tables and reports. Permanent deletion requires separate confirmation.

## Occam

Opening a workspace inspects its structure. Missing folders are created when a managed write or run needs them. For misplaced results, the native agent reviews anonymous file hints in a separate request. Repeated findings reuse the decision. This can use model quota.

Review the proposed moves together. Only confirmed moves run. Ambiguous files stay put. Either client can undo the most recent batch for an experiment while the files remain unchanged.

## Cube

[Cube Plot Style](plugins/kuromimi/skills/cube-plot-style/SKILL.md) keeps color and mark choices consistent across figures. Trajectories use depth 4, comparison lines use depth 3 and bars use depth 2. Scatter plots adapt to density. Keep semantic color pairs stable and export PDF by default.

![Cube palette with six color families and four depths](plugins/kuromimi/skills/cube-plot-style/references/palette.png)

## Remote by Design

SSH connects your desktop to Linux or WSL. Code, environments, model weights and raw data stay on the host. Monitor GPU activity across the machine and inspect the selected experiment’s terminal without opening a monitoring port. The small rabbit in the toolbar signals connection, task and transfer activity.

Sync is opt-in. Once enabled, file changes bring published figures, tables and reports to the desktop. Pause it and keep browsing results on demand.

## One Workspace, Multiple Agents

Both plugins share connections, workspace results, experiment pins, preferences and organization history under `~/kuromimi/`. Each keeps its own open view, conversations, chat pins and citations. You can read a derivation in one client while checking a run in the other.

## Get Started

Download the [release](https://github.com/BlkMagicX/KuroMimi/releases/latest) for your desktop client and operating system. Extract the folder and run `Install-macOS.command` or `Install-Windows.cmd`. Reopen the client and choose KuroMimi. Add your SSH server in Settings, select a workspace and choose its environment. Register that workspace to use monitoring and sync.

Open the plugin with `$kuromimi` in Codex or `/kuromimi` in Antigravity.

[MIT license](LICENSE) · [Brand rights and third-party notices](NOTICE.md)
