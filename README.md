![KuroMimi](docs/banner.png)

> **Keep the insight. Kick out the clutter.**

KuroMimi brings remote research into your **AI Agent**. Each project follows one clear hierarchy.

```text
Workspace ──► Single Mainline ──► Mainline Versions ──► Experiments ──► Chats · Monitor · Sync
```

The mainline governs research direction, experiments govern execution, conversations carry research questions, Monitor reflects live runs, Sync delivers experimental evidence, and Occam and Cube unify structure and visual language across the entire project.

[Get KuroMimi 2.5.0](https://github.com/BlkMagicX/KuroMimi/releases/tag/v2.5.0) · [Get started](#get-started)

---

## Research First

Research stalls when hypotheses, terminal logs, stray scripts, and half-remembered plots compete for the same attention. KuroMimi separates thinking from running so you can stay on the scientific question.

Consider a fictional rainfall-forecasting study. A compact model appears to outperform a deeper baseline on storm days. Is it capturing real synoptic structure, or did a random split leak nearby timestamps?

- **Start in a theory conversation** under the active mainline to work through the derivation, establish intuition, and cite published results from the current version. Theory chats reason over supplied documents and evidence only—they cannot run code or launch jobs.
- **Move to an experiment conversation** once you have a testable prediction. Every code edit, live run, and generated figure stays tied to the experiment that tests it.

---

## One Mainline

**Explore** maintains a single active line of inquiry for each workspace. Every mainline version bundles its research thesis (`mainline.md`), experimental conditions (`baseline.md`), attachments, theory conversations, and attached experiments. Revisions are connected linearly by `evolution.md`.

| Version | Question in `mainline.md` | Change in `evolution.md` | Conditions in `baseline.md` |
| --- | --- | --- | --- |
| V1 (Frozen) | Does model capacity reduce rainfall forecast error? | Initial hypothesis | Fixed station set, random split |
| V2 (Frozen) | Does the gain survive a chronological split? | Remove train–test temporal overlap | Same models, strict time split |
| V3 (Active) | Does a storm-weighted loss improve peak-event skill? | Shift from uniform MSE to tail-weighted loss | Chronological split, storm-day evaluation |

You can read any earlier mainline version at any time without disturbing active work. Publishing a new mainline version is a deliberate, user-confirmed step:

- **The previous version freezes in place.** Its original code, full outputs (including `raw/`), and conversation ownership remain intact, while further execution is blocked and it exits live monitoring and automatic sync.
- **The new version becomes the sole active mainline.** New experiments can optionally inherit code from a prior experiment while starting with fresh conversations, a dedicated `tmux` session, and an empty output tree.

Mainline versioning and experiment archiving serve two distinct purposes:

| Behavior | Mainline Versioning (Freeze) | Experiment Archiving |
| --- | --- | --- |
| Experiment code | Preserved | Preserved |
| `raw/` outputs | Preserved on server | Permanently discarded |
| `fig/`, `tab/`, `report/` | Preserved | Preserved |
| Storage location | Original path | `.archive/<experiment>/` |
| Continue work | Inherit code into a new experiment | Restore archived experiment |
| Monitor & auto-sync | Exited | Exited |

---

## Everything Is an Experiment

An experiment folder under `experiments/<name>/` is the atomic unit of execution. One folder unifies code, multiple focused conversations, a live terminal session, and structured outputs:

```text
                experiments/time-split/
                           │
         ┌─────────────────┼─────────────────┐
         │                 │                 │
   Conversations        Monitor            Sync
         │                 │                 │
    ┌────┼────┐            │        outputs/time-split/
    │    │    │            │                 │
  Impl  Run  Plot   tmux: time-split    ┌────┼────┐
                                       fig  tab  report
```

Multiple conversations inside the same experiment share its code, `tmux` session, and output directory while keeping independent contexts—give each chat one concrete question. Switching experiments in the panel never alters the ownership of existing conversations, and you can still cite evidence from a neighboring experiment whenever needed.

### How the Four Modules Stay Linked

KuroMimi coordinates views across two selection levels:

- **Mainline version level:** Explore lets you browse any historical version independently; clicking a version's experiment count opens that version in Experiments. Experiments and Sync share the selected version filter, while Monitor always tracks the active mainline.
- **Active experiment level:** Experiments, Monitor, and Sync share the selected experiment bidirectionally. Opening `time-split` in Experiments switches Monitor to `tmux: time-split` and Sync to `outputs/time-split/`; switching in Monitor or Sync updates the other two views in lockstep.

From the Experiments panel you can create, rename, pin, reveal locally, archive, restore, or permanently delete experiments (with explicit confirmation for destructive actions).

---

## Occam

Research repositories accumulate dead scripts, temporary dumps, and unnamed plots faster than anyone cleans them up. **Occam** keeps project complexity bounded without getting in the way:

- **Inspect first, scaffold on demand.** Opening a workspace only inspects its structure. Required directories (`experiments/<name>/`, `outputs/<name>/{raw,fig,tab,report}/`) are created when a managed write or run actually needs them.
- **Reviewable cleanup proposals.** When misplaced outputs appear, the native agent reviews anonymized file hints in a separate request and proposes a structured organization plan. Repeated findings reuse prior decisions.
- **User-confirmed and reversible.** Proposals never move files on their own. You review and confirm the plan in the Experiments panel, ambiguous files stay untouched, and the most recent batch for an experiment can be undone while files remain unchanged.

---

## Cube

[Cube Plot Style](plugins/kuromimi/skills/cube-plot-style/SKILL.md) enforces one consistent visual language across every figure in a workspace—whether generated during an experiment or revised in a follow-up chat.

![Cube palette with six color families, four shades, neutrals, derived bar edges, and continuous scales](plugins/kuromimi/skills/cube-plot-style/references/palette.png)

- **Structured color semantics:** Six categorical families across four shades, paired with neutral inks/frames, derived bar edges (75% fill), and continuous/density scales. Use **Shade 4** for trajectories, **Shade 3** for statistical lines, **Shade 2** for bars, and size-aware shades for scatter plots. Within a single family, pick shades `1, 3` for two ordered groups, `1, 3, 4` for three, and `1–4` for four.
- **Minimal, publication-ready layout:** Draw only what the comparison needs. Place each legend once (a shared centered legend above multi-panel figures or one complete in-axis legend per panel) and target ~90% useful canvas coverage.
- **Checked vector export:** Export vector PDF by default and verify rendered paint colors against the Cube palette before saving.

---

## Remote by Design

Your AI Agent uses SSH for development and monitoring on a remote **Linux** or **Windows/WSL** host. On workspaces with the sync service, published results travel over a separate HTTPS connection. Source code, Python environments, model weights, datasets, and heavy `raw/` artifacts stay on the server.

- **Agentless SSH monitoring:** Monitor inspects global server GPU metrics (device info, VRAM usage, utilization, active compute processes) alongside read-only `tmux` terminal snapshots and run status for the active mainline's experiments—without deploying a monitoring daemon or opening any extra port.
- **Selective, opt-in sync:** `raw/` never leaves the server. Only `fig/`, `tab/`, and `report/` sync to your desktop for fast local preview. Enable workspace-level automatic sync driven by remote file changes, run one-time incremental downloads, preview pending changes, configure local exclusion rules, or browse historical outputs read-only even when sync is paused.

---

## One Workspace, Multiple AI Agents

Switch between AI Agent clients on the same computer. Each keeps its own conversations and view of the project. Both see the same evidence.

```text
                      ~/kuromimi/
                           │
             ┌─────────────┴─────────────┐
             │                           │
        AI Agent A                   AI Agent B
             │                           │
   • Independent mainline chats   • Independent mainline chats
   • Independent experiment chats • Independent experiment chats
   • Independent browsing state   • Independent browsing state
             │                           │
             └─────────────┬─────────────┘
                           │
               Shared Workspace State
     Mainline & versions · Experiments & pins · Remote tmux
     Outputs · Sync state · Occam history · Cube standards
```

Work through a derivation in one AI Agent while inspecting figures in another. Each client keeps one active panel. Opening another panel lets you take over without restarting the experiment.

---

## Get Started

1. Download the [latest release](https://github.com/BlkMagicX/KuroMimi/releases/latest) for your AI Agent and operating system.
2. Extract the archive, run `Install-macOS.command` or `Install-Windows.cmd` and reopen your AI Agent.
3. Open the invitation link or paste the link or KM code into **Settings → Join workspace**. Check the workspace and submit your request. Each invitation lasts 24 hours, covers one device and requires administrator approval.

**Starting a project?** Add your SSH server in Settings, select a workspace and register it. The registering device becomes its sole administrator. In **Explore → … → Collaboration**, invite readers, experiment editors or full-access collaborators. All three can sync published results. Development and monitoring also require separate SSH access.

[MIT license](LICENSE) · [Brand rights and third-party notices](NOTICE.md)
