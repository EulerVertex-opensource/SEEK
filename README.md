# SEEK

<p align="center">
  <a href="https://arxiv.org/abs/2612.16233"><img src="https://img.shields.io/badge/arXiv-2612.16233-b31b1b" alt="arXiv: 2612.16233"></a>
  <a href="https://discord.gg/xubN36NDTN"><img src="https://img.shields.io/badge/Discord-Join%20the%20community-5865f2?logo=discord&amp;logoColor=white" alt="Join the SEEK Discord community"></a>
  <a href="https://github.com/EulerVertex-opensource/SEEK/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-4c1" alt="License: Apache 2.0"></a>
</p>

**SEEK (Science Exploration Engine Kernel)** applies engineering practice to long-term research by humans and AI agents.

This repository contains **SEEK-MATH**, the implementation of SEEK for mathematical research, as a VS Code extension and an Antigravity App plugin.

> **To install SEEK-MATH and run a first example, see [Install](#install).** If you are an AI agent asked to install SEEK-MATH from this repository, follow [INSTALL.md](INSTALL.md).

## What SEEK is for

AI agents can now solve difficult problems and write proofs. A research project, however, is rarely a single result. A theorem leads to intermediate lemmas, competing approaches, failed attempts, and revisions that affect earlier work. When this work is spread across notes and chat histories, its structure is lost. A new agent session can read the theorem, but it does not know what has been tried, which lemmas are available, or which assumptions have changed.

SEEK organizes a research project as an engineering project. It has two parts:

- **Research objects.** Each claim, definition, idea, and proof attempt is a separate object with its own identity, typed relations to other objects, and a version history.
- **Research practices.** Rules for how objects are developed, checked, accepted, revised, and reused.

With both in place, researchers and agents can work on the same project over many sessions without losing context.

| Engineering practice | In research |
| --- | --- |
| **Interfaces and implementations** | A statement is an interface, and a proof is one implementation of it. Each result records the results and definitions it uses. Replacing a proof does not affect those uses. Changing a statement requires checking every result that uses it. |
| **Testing** | Search for counterexamples before attempting a proof. |
| **Recorded failures** | A failed attempt records where it broke down. The target remains open, and later attempts can use what was learned. |
| **Versioned review** | A check or an approval applies only to the version that was examined. Acceptance does not establish truth. |
| **Version control and CI** | All research is stored as plain files in Git. Each incoming change is checked for outdated approvals, missing dependencies, and affected results. |
| **Libraries** | Known results are reused with their sources and conditions, without being proved again. |

[Concepts](docs/concepts.md) describes the research objects, their relations and states, and the rules in full.

## SEEK-MATH

SEEK provides the kernel. **SEEK-MATH** is its current implementation for mathematics. It comes in two forms with the same dashboard and research loop: **SEEK-MATH for VS Code**, an extension that works with Claude Code, Codex, or Antigravity, and **SEEK-MATH for the Antigravity App**, a plugin. Both work with LaTeX and Git-based projects such as Overleaf. The work is divided as follows:

- **Agents** (Claude Code, Codex, or Antigravity) do the mathematical work. They propose approaches, write proofs, and examine arguments.
- **SEEK-MATH** maintains the research records and coordinates the work. It selects tasks, prepares context, and checks each report.
- **The researcher** sets the goals and decides what is accepted.

Research is stored as Markdown files under `research/`, next to the LaTeX source, and shared through Git. SEEK-MATH can:

- search for counterexamples and constructions;
- plan and write proofs, and have each proof checked by an independent agent;
- explore several approaches to a result in parallel, with shared lemmas proved once;
- import existing drafts and repair the gaps in their proofs;
- explain verified proofs in a separate teaching chat;
- help write the paper section by section, and show which passages a change affects;
- share work with collaborators through Git, so that one can continue where another stopped.

## Install

SEEK-MATH comes in two products, with the same dashboard, research loop, and version:

| Product | Where it runs | Agents |
| --- | --- | --- |
| **SEEK-MATH for VS Code** (an extension) | VS Code 1.85 or newer | Claude Code, Codex, or Antigravity, as VS Code extensions; at least one installed and signed in |
| **SEEK-MATH for the Antigravity App** (a plugin) | the Antigravity App | the App's own agent |

Both need Node.js 20 or newer on your `PATH` (the agents run SEEK-MATH's scripts, hooks, and MCP bridge with `node`), Git, and, to compile the paper, a TeX distribution with `latexmk`.

There are three ways to install it.

### 1. Ask an agent (fastest)

In Claude Code, Codex, or Antigravity, in VS Code or in the Antigravity App, send:

```text
Install SEEK-MATH from https://github.com/EulerVertex-opensource/SEEK, following its INSTALL.md.
```

The agent finds out where it runs and installs the right product from the latest release, with whatever Node.js, Git, or TeX is missing. It then offers to set up a first example, problem L01, in `~/SEEK-MATH/L01`, and gives you the message that runs it, in a new chat, through to a compiled PDF. [INSTALL.md](INSTALL.md) is its instructions.

### 2. Install the release yourself

Download from the [latest release](https://github.com/EulerVertex-opensource/SEEK/releases/latest):

| Product | Release file | Install |
| --- | --- | --- |
| SEEK-MATH for VS Code | `seek-math-vscode.vsix` | `code --install-extension seek-math-vscode.vsix`, or in the Extensions view **…** → **Install from VSIX…**; then reload VS Code |
| SEEK-MATH for the Antigravity App | `seek-math-antigravity.zip` | unpack it into `~/.gemini/config/plugins/seek-math` (Windows: `%USERPROFILE%\.gemini\config\plugins\seek-math`), so that `plugin.json` is directly in that folder; then restart the App |

`SHA256SUMS` on the release lists the checksum of each file, to check a download (`shasum -a 256 <file>` on macOS, `sha256sum` on Linux, `Get-FileHash` on Windows). [Getting started](docs/getting-started.md#install-the-extension) covers updating and removing the VS Code extension.

### 3. Build from source

For contributors: `pnpm run package` builds the VS Code extension and `pnpm run package:antigravity` the App plugin, as development builds that never replace a release. See [CONTRIBUTING.md](CONTRIBUTING.md#option-b-package-a-vsix) and [Option C](CONTRIBUTING.md#option-c-package-the-antigravity-app-plugin).

## Quick start

With your own project (an example set up by the agent is already prepared):

1. Put the LaTeX project in a Git repository. For Overleaf, enable its Git integration and clone the project.
2. Open the dashboard:
   - **VS Code:** open the folder, then run **SEEK-MATH: Open Dashboard**.
   - **Antigravity App:** add the folder under **Projects**, start a conversation in it, and open **SEEK-MATH** from the side pane's **+** menu.
3. Open **Project goals** and choose **Initialize Shared Research Scaffold**, then commit and push the new `research/` folder, `.research-assistant.json`, and `.gitignore`.
4. Start the research loop from the dashboard, then send `/research-loop` in the agent's chat (`$research-loop` in Codex).

For autonomous runs, set the agent so that it does not stop to ask: in Antigravity, the execution policy **Auto**; in Codex, trust the project, approve and turn on SEEK-MATH's hooks with `/hooks`, and choose the permissions **Custom (config.toml)**. Claude Code needs nothing.

SEEK-MATH does not modify your manuscript, and Overleaf compiles it as before. [Getting started](docs/getting-started.md) covers the setup in detail.

## Documentation

| For | Page | What it covers |
| --- | --- | --- |
| Everyone | [Concepts](docs/concepts.md) | Design principles, research objects and relations, what each state means, roles, and review |
| Users | [Getting started](docs/getting-started.md) | Setting up an Overleaf project, the dashboard panels |
| | [Project layout and configuration](docs/workspace.md) | Every folder SEEK-MATH creates, what is shared and what stays local, `.research-assistant.json` |
| | [The research loop](docs/research-loop.md) | Running the loop, involvement and thoroughness settings, proof checking, object search, parallel routes, intake and repair, the teaching chat |
| | [Research file formats](docs/research-files.md) | Project contract, result and definition nodes, ideas, plans, the paper index, upgrading old projects |
| | [Manuscript](docs/manuscript.md) | Local LaTeX build and preview, writing the paper section by section |
| Collaborators | [Collaboration](docs/collaboration.md) | Sync commands, Overleaf and GitHub setups, automatic pull |
| | [Library and research packages](docs/library.md) | Exporting and importing research packages, collections from papers |
| | [Agent setup](docs/agents.md) | Skills, `AGENTS.md`, hooks, and the MCP bridge for Claude Code and Codex |
| Contributors | [Architecture](docs/architecture.md) | The packages, the kernel's slots, how the research loop is assembled from stages and workflows, and how to add a domain, a workflow, or a capability |
| | [CONTRIBUTING.md](CONTRIBUTING.md) | Building from source, development mode, packaging a `.vsix`, checks before a pull request |

## Community

**WeChat.** Scan the QR code to join the SEEK-MATH open-source community group (SEEK-MATH 开源社区交流群). This QR code is valid until December 18, 2026.

<img src="docs/assets/wechat-community-qr.jpg" alt="QR code for the SEEK-MATH WeChat community group" width="320">

If the QR code doesn’t work or has expired, add `lens_doneright` on WeChat and ask to join the group.

**Discord.** [Join the SEEK-MATH community on Discord](https://discord.gg/xubN36NDTN).

## Development

```bash
pnpm install
pnpm run build      # builds apps/vscode from profiles/seek-math.json
pnpm test
```

[Architecture](docs/architecture.md) describes the packages and how they fit together. [CONTRIBUTING.md](CONTRIBUTING.md) covers development mode, packaging, and the checks to run before a pull request.

### What the packaged extension shows

This README is for the repository. The extension's own page, in the Marketplace and in the VS Code Extensions view, comes from these files in `apps/vscode/`:

| What users see | Source |
| --- | --- |
| The extension's page (Details tab) | [`MARKETPLACE.md`](apps/vscode/MARKETPLACE.md). The build copies it to `apps/vscode/README.md`, which `vsce` packages; do not edit that copy. |
| The Changelog tab | [`CHANGELOG.md`](apps/vscode/CHANGELOG.md) |
| Name, description, icon, banner, categories, keywords, preview flag, commands, and settings | [`package.json`](apps/vscode/package.json); the icon is `media/icon.png` |
| The license | The root [`LICENSE`](LICENSE), which the build copies into `apps/vscode/` |

Links in `MARKETPLACE.md` are relative to the repository root, and `vsce` turns them into full URLs from the `repository` field of `package.json`. `pnpm run package` builds a development `.vsix` and `pnpm run package:release` the release, as [CONTRIBUTING.md](CONTRIBUTING.md#option-b-package-a-vsix) describes.

## Citation

If you use SEEK in your research, please cite the [SEEK-MATH paper](https://arxiv.org/abs/2612.16233).

```bibtex
@misc{liu2026seekmathengineeringlongtermmathematical,
  title         = {SEEK-MATH: Engineering Long-Term Mathematical Research with Humans and AI},
  author        = {Mingshuo Liu and Xiangwei Peng and Tianhao Wang and Xiaokang Wang and Xu Zhuang and Lihua Lei and Lu Tian},
  year          = {2026},
  eprint        = {2612.16233},
  archivePrefix = {arXiv},
  primaryClass  = {cs.AI},
  url           = {https://arxiv.org/abs/2612.16233}
}
```

Mingshuo Liu, Xiangwei Peng, Tianhao Wang, and Xiaokang Wang contributed equally and are listed in alphabetical order by last name. Lu Tian is the corresponding author.

## License

[Apache License 2.0](LICENSE). Copyright © 2026 Mathhead, Inc.
