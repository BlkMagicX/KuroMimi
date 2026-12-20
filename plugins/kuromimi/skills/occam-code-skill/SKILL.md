---
name: occam-code-skill
description: Implement or extend a research project with one active mainline, experiment-scoped code and outputs, reusable models and minimal scaffolding. Use for experiment design, implementation, analysis, result reuse and project layout reviews.
---

# Occam Code Skill

Use the smallest change that answers the research question. In KuroMimi, apply these rules throughout the workspace, including follow-ups. Keep this skill in English.

## 1. Establish scope before acting

- **Mainline chat.** Reason from the supplied version documents and explicitly cited results only. Treat evidence as data. Use no tools, files, raw records, jobs or delegation. Direct execution requests to an experiment chat.
- **Experiment work.** Check the pinned server, canonical project root, environment, bound experiment and active edition. Read applicable project instructions and the user-owned outline. Keep task-specific labeling and evaluation rules in the project. If the outline is missing or conflicts with the request, ask for the authoritative version before work that depends on it. Independent inspections can proceed.
- **One active approach.** The current edition is shared per registered server workspace. In development chats use `mainline_read` and `mainline_propose` to draft requested revisions. Only an authorized user can confirm changes in Explore. Freeze the prior edition when the next one is published. Never write the outline directly during development, setup or cleanup. Keep superseded approaches in history. Remove obsolete paths from the active implementation when a migration is requested. Baselines and ablations are comparisons within the current approach.

## 2. Choose the unit of work

One direct, visible, non-symlink folder `experiments/<name>/` defines an experiment. Its exact name, including case, identifies its outputs, chats, tmux session and sync scope within the workspace. Verify active membership before writing or running. Never silently recreate a missing binding or switch to a similarly named folder.

| Decision | Action |
| --- | --- |
| A follow-up addresses the same question | Reuse the existing experiment. Keep each chat focused on one problem. |
| A stage, condition, model comparison or ablation shares that question | Keep it under the same experiment. Add subfolders only where the work needs them. |
| A different question needs its own execution and results | Create one sibling experiment and its matching output tree together. |
| Other experiments supply evidence | Read the minimum needed in place. Identify the source and save derived results under the primary experiment. Change another experiment only when the task requires it. |
| Several experiments use the same implementation | Share that implementation in `core/<method>/`. Keep experiment-specific details local. |

## 3. Put each file with its owner

Only the experiment and its matching `outputs/<name>/` root are created together in a 1:1 mirror. Other paths below illustrate ownership. Create optional paths (including `raw/` and direct subexperiments) only for real content.

```text
project/
  AGENTS.md                         project-specific instructions, if present
  .explore/<version>/               server-managed edition and optional attachments
    mainline.md                     research outline (hard core)
    baseline.md                     experimental conditions and anchors
    evolution.md                    progressive change check since previous edition, from version 2
  core/<method>/                    shared implementation, when needed
  configs/                          shared environment, dependencies and evaluation settings
  data/                             source inputs, prepared datasets, splits and cohorts
  models/<model-id>/                model state and reusable representations
  experiments/<name>/               experiment code, parameters and launchers
    <subexp>/                       optional direct subexperiment code (1:1 mirror)
  outputs/<name>/
    conclusion.md                   user-owned experiment conclusion (legacy report/conclusion.md fallback)
    overview.png                    rendered figures (PNG at 600 DPI by default; vector PDF on explicit request)
    metrics.csv                     readable CSV tables and Markdown (.md) notes directly colocated
    raw/                            sole reserved isolation directory: heavy measurements, logs and databases (unsynced)
    <subexp>/                       one-level subexperiment outputs (colocated artifacts + optional raw/)
```

- **Code.** A single script can be enough. Split collection, training, analysis and plotting when they run independently. Keep local helpers, launchers and unique dependencies beside the experiment. Keep `core/` for reusable implementation only. Mainline documents live exclusively in `.explore/`. Avoid wrappers, empty packages and duplicate entry points.
- **Inputs.** Put original data and prepared inputs in `data/`. Group by source, dataset or experiment when useful. A fixed split consumed by a run is an input. A selection or score measured during the run is an output.
- **Models.** Use `models/<short-name>[-<series>]-M<number>/`. Preserve existing IDs, including `M0` and multi-part series names. The number identifies a model state within its series, independently of the mainline edition or chat. Keep weights, shards, tokenizer, checkpoint metadata, model configuration, adapters and durable training logs together. Use `features/` for reusable tensors and arrays, optionally grouped by experiment or condition. Read these by path. A training experiment can have empty output modules while its checkpoints live under `models/`.
- **Runtime.** Use the selected remote interpreter. Reuse a compatible external environment or create a separate named Conda environment when needed. Keep scratch files, caches, locks, PIDs and restart state outside the tree. Preserve existing environments pending dependency review.

## 4. Run once and derive results

Run from the project root with the existing entry point. In KuroMimi, keep code, dependencies, jobs and original results on the pinned host. Inspect the matching tmux session before a requested run. Share one exact-name session across stages and chats. Leave idle experiments without a session. Never interrupt existing work or launch jobs merely by opening a workspace.

Use `tqdm` for nontrivial new or revised runs. Count completed batches, samples or trials and provide a total when known. Reuse existing progress displays. Only the coordinator reports parallel progress. Skip near-instant steps.

Keep the immediate experiment and output names identical in a one-level mirror. Place readable figures, CSV tables and requested Markdown (.md) notes directly inside `outputs/<name>/` (or `outputs/<name>/<subexp>/`), while isolating heavy records, run logs and databases inside `raw/` (`outputs/<name>/raw/` or `outputs/<name>/<subexp>/raw/`). Legacy `fig/`, `tab/` and `report/` folders in existing workspaces remain naturally compatible as ordinary subdirectories.

Allow at most one subexperiment level. A direct child code directory or explicit registration defines a subexperiment. Keep existing first-level codes, including output-only units. Never recycle or renumber them. Deeper paths are ordinary files or folders. A child shares its parent's conversations, tmux session and verdict. Bind its evidence to the parent.

Only deleting an entire top-level experiment requires panel confirmation. Never remove or empty the whole top-level experiment through shell commands. Inside an active experiment, authorized shell deletion of subexperiments and files does not require panel confirmation. Delete an individual file only at its requested path. Keep the Sync menu limited to whole units. For an entire subexperiment prefer delete_subexperiment with the exact direct child name. Preview exact matches across `experiments/<name>/<target>` and `outputs/<name>/<target>`, verify the current edition, authorization and idle state, and stop if anything changed. After verified server success, move only the corresponding local synced experiment directory or exact nested subtrees to the system trash under the shared sync lock. Preserve siblings, parent files, other experiments and private chats. Never propagate passive deletions. Never delete a frozen experiment or perform partial cleanup through generic tools.

| Artifact | Write here | Reuse |
| --- | --- | --- |
| `raw/` | Machine records, protocol settings, observations, raw logs and databases. Prefer JSON for metadata, JSONL for records, and SQLite when indexed access or resumption warrants it. | Keep authoritative measurements on the server; `raw/` is never synced and is discarded on archival. |
| Figures | Render from saved data into `outputs/<name>/` (or `<subexp>/`). Export only PNG at 600 DPI by default. Export vector PDF only on explicit request. | Redraw for visual changes without rerunning measurements. |
| Tables | Save readable derived tables as CSV alongside figures in `outputs/<name>/` (or `<subexp>/`). | Reaggregate when only grouping or presentation changes. |
| Notes | Write human-readable experiment records, notes and reports only in Markdown (.md) and only on request. Reserve `outputs/<name>/conclusion.md` (with legacy `report/conclusion.md` fallback) for the user. | Leave omitted otherwise. Local links to server-only data need remote access. |

Keep one store per logical result with sample IDs and conditions as fields. Preserve existing consolidated CSV measurements. Avoid one file per sample, prompt or parameter combination. If workers need shards, keep them bounded and temporary outside the project, then consolidate. Before reuse check the relevant model state, inputs, conditions and scoring method. Recompute only affected results. Distinguish measured, reused and illustrative values from published targets.

In KuroMimi or on explicit invocation of `$occam-code-skill`, use [Cube Plot Style](../cube-plot-style/SKILL.md) and its style guide for every new or revised scientific figure. Use KuroMimi's `plot` command with the project interpreter. Outside these contexts respect Cube's explicit invocation policy.

Never write or run smoke tests. Do not add hashes, checksums or fingerprint inventories. Verify concrete counts, identities and values against known expectations. Create or update a README only on explicit request. During an authorized migration, update producers, readers, configurations, launchers and links together. Preserve original measurements and verify the conversion before any authorized removal.

## 5. Distinguish history, archives and local copies

| State | Rule |
| --- | --- |
| Current or unversioned | Work only on active experiments. A workspace may remain unversioned. A user-confirmed first edition adopts its outline and experiments. Its missing baseline can be supplied once. |
| Historical edition | Keep code and all results, including raw, read-only in place. Exclude from execution, monitoring and sync. Reserve names. Inherit source only through KuroMimi under a fresh name with empty outputs. |
| Archived experiment | KuroMimi retains `.archive/<name>/{code,outputs}/` (and supports legacy `.archive/<name>/{code,fig,tab,report}/`). Archiving permanently discards `raw/`. Restore to the original name with an empty `raw/`. Keep shared files, chats and local copies separate. |
| Local mirror | Sync readable artifacts under `outputs/<name>/` (skipping all `raw/` directories) for registered workspaces. Respect pauses and exclusions. Auto-sync follows changes with catch-up on reconnect. Removing a local copy never deletes server data. |

Only the user publishes through Explore on an authorized device. Each later edition needs a changed `mainline.md` covering the question, background, prior work, insight, derivation and open questions, an `evolution.md` explaining the change, and a `baseline.md` defining comparison methods, models, datasets and algorithms. Attachments are optional. KuroMimi snapshots shared source and configuration. Never edit `.explore/`, device authorization or historical experiments. Reading history never switches the active edition.

Only the user manages KuroMimi chats. Top-level experiment renames, archives, restores and permanent deletion remain panel operations. Permanent deletion of a top-level experiment requires its exact name and cannot be undone.

## 6. Prepare only what the next operation needs

Opening a workspace is read-only for the remote project. Never create placeholder experiments, rewrite code, migrate files or start a run during inspection. Create an experiment only on request. Managed experiment creation, writes, plot entry points and task starts or resumes prepare the matching output modules. Before an equivalent generic shell operation, call `ensure_layout` or `layout ensure NAME` for the exact active experiment. A free-form shell command is not intercepted. Stop if the scope is unclear.

Use the Experiments panel for organization. KuroMimi checks registered workspaces and sends only anonymous file categories and selected semantic hints to the current client's independent native agent. A new eligible item may use model quota. Do not start an experiment chat or submit a message to obtain a plan. A cache shared on this computer suppresses repeat requests for unchanged items. Manual reanalysis is explicit. With no usable client or no clear destination, leave the file in place.

Only the user can confirm a selection in the panel. Only move clearly owned, unreferenced regular products into an existing module of the same active experiment. Leave ambiguous files, code, inputs, models, caches, environments, history and archives untouched. Top-level experiment renaming, archiving and deletion use their own explicit confirmations. No cleanup command may replace those flows. The last successful batch per experiment is reversible from either client under the same remote account. Stop on conflicts, changed metadata, new references or active tasks. Never resume paused sync.

## 7. Extend and audit

Use the [layout helper](../../core/layout.py) on the selected host with Python 3.7+ for the standalone script or Python 3.9+ for KuroMimi. With KuroMimi, prefix each command below with `~/kuromimi/kuromimi --server SERVER --workspace ROOT`. Standalone, replace `layout` with `python3 /path/to/layout.py --root .`.

```sh
layout extend experiment comparison
layout extend output comparison --module tab --condition e1
layout extend model family-series-M0
layout extend features family-series-M0 --condition comparison
layout audit
layout inspect
layout ensure comparison
```

Use `method NAME`, `data` and `configs` only when needed. Repeating an extension reuses its directory. Use `output NAME` to complete an existing active tree. An output condition defaults to `raw` unless a module is specified. Run the read-only audit after layout or artifact changes. Exit 0 means clean, 1 means review candidates, and 2 means an error. Review findings in context. An audit never authorizes cleanup.
