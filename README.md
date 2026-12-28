![KuroMimi](docs/banner.png)

> **Keep the insight. Kick out the clutter.**

KuroMimi is a remote research plugin for **Codex** and **Antigravity**. It helps you follow one question from the first hypothesis to the argument of a paper.

[Download KuroMimi](https://github.com/BlkMagicX/KuroMimi/releases/latest) · **[在线操作手册 · Chinese manual](https://blkmagicx.github.io/KuroMimi/)** · [Get started](#get-started)

## One question, many experiments

An agent can try ten ideas before you finish reading the first result. Which of those results should change your mind?

KuroMimi treats a research project as a tree. Its **trunk** is a single line of reasoning, the mainline. Each version records what you think, the conditions under which you tested it, and what changed since the last version. **Experiments** are the leaves. Agents can pursue competing explanations in parallel while you keep the research goal in view.

Two decisions stay with you.

1. **Which evidence matters?** Keep results that support a claim, refute it, or reveal an anomaly. Prune attempts that tell you little. A negative result can be the most useful leaf on the tree.
2. **What changes next?** Weigh the evidence, revise the argument, and publish the next mainline. The previous version freezes, so you can always trace a decision back to what you knew at the time.

Suppose a compact model beats a larger one at forecasting rainfall. An agent repeats the experiment with a chronological split, and the advantage disappears. That result changes the next question. How much of the apparent gain came from training and testing on nearby dates?

## What travels forward

New conversations inherit a short account of the mainline and the evidence you kept. Earlier versions can never see later findings. The full documents and results remain available when you need to check a claim. Collaborators and agents share the research record while their conversations stay private.

That is how KuroMimi applies Occam’s razor to research. By the time you write the paper, you can follow the argument through the decisions that shaped it.

## Get started

1. Download the [latest release](https://github.com/BlkMagicX/KuroMimi/releases/latest) for your agent and platform. Extract the ZIP, run `Install-macOS.command` or `Install-Windows.cmd`, then reopen the desktop app.
2. In **Settings**, register a workspace on a Linux or WSL host over SSH, or join a collaborator’s workspace by invitation.
3. Set your goal in **Explore**. Follow remote runs in **Monitor** and inspect the evidence in **Sync**. Code, raw data, and compute stay on the server.

[Read the Chinese manual online](https://blkmagicx.github.io/KuroMimi/) or open **Settings → 打开操作手册** for the offline copy. Switch between creator and collaborator instructions and try the interactive CNN research tree without connecting to a server. The online manual follows the latest stable release.

## Versioning

KuroMimi uses `A.B.C.D`. **A** marks a major public launch and stays at 0 before launch. **B** marks a major feature or a substantial rewrite. **C** marks a smaller feature. **D** marks fixes and minor adjustments. Earlier three-part releases are read with a leading zero.

[MIT license](LICENSE) · [Brand rights and third-party notices](NOTICE.md)
