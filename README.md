# SEEK

**SEEK (Science Exploration Engine Kernel)** applies engineering practice to long-term research by humans and AI agents.

This repository contains **SEEK-MATH**, the implementation of SEEK for mathematical research, as a VS Code extension.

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

SEEK provides the kernel. **SEEK-MATH** is its current implementation for mathematics. It is a VS Code extension that works with Claude Code or Codex, LaTeX, and Git-based projects such as Overleaf. The work is divided as follows:

- **Agents** (Claude Code or Codex) do the mathematical work. They propose approaches, write proofs, and examine arguments.
- **The extension** maintains the research records and coordinates the work. It selects tasks, prepares context, and checks each report.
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

SEEK-MATH needs:

- VS Code 1.85 or newer;
- Claude Code or Codex in VS Code, signed in;
- Node.js 20 or newer on your `PATH`, because the agents run SEEK-MATH's scripts, hooks, and MCP bridge with `node`;
- Git, and a LaTeX project in a Git repository (for Overleaf, through its Git integration).

Install SEEK-MATH from its `.vsix` file:

```bash
code --install-extension seek-math-<version>.vsix
```

or in the Extensions view, choose **…** → **Install from VSIX…**. Then reload VS Code. To build the `.vsix` from source, see [CONTRIBUTING.md](CONTRIBUTING.md#option-b-package-a-vsix). [Getting started](docs/getting-started.md#install-the-extension) covers updating and removing the extension.

## Quick start

1. Enable Git integration for your Overleaf project, clone it, and open the clone in VS Code.
2. Run **SEEK-MATH: Open Dashboard**, then **Project → Initialize Shared Research Scaffold**.
3. Commit and push the new `research/` folder, `.research-assistant.json`, and `.gitignore`.
4. Run **SEEK-MATH: Start Research Loop**, then enter `/research-loop` in Claude Code (or `$research-loop` in Codex).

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

If you use SEEK in your research, please cite the SEEK-MATH paper. The citation metadata is in [`CITATION.cff`](CITATION.cff), and GitHub's **Cite this repository** button formats it. The paper is in preparation, and this entry will give its arXiv reference once it is available.

```bibtex
@software{liu2026seekmath,
  title   = {{SEEK-MATH}: Engineering Long-Term Mathematical Research with Humans and {AI}},
  author  = {Liu, Mingshuo and Peng, Xiangwei and Wang, Tianhao and Wang, Xiaokang and Zhuang, Xu and Lei, Lihua and Tian, Lu},
  year    = {2026},
  version = {0.0.4},
  url     = {https://github.com/EulerVertex-opensource/SEEK}
}
```

Mingshuo Liu, Xiangwei Peng, Tianhao Wang, and Xiaokang Wang contributed equally and are listed in alphabetical order by last name. Lu Tian is the corresponding author.

## License

[CC BY-NC-SA 4.0](LICENSE).
