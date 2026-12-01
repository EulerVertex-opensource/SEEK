# Contributing to SEEK

This repository builds SEEK-MATH, the VS Code extension. This guide covers building it from source and running it in one of two ways:

- **Development mode**: run your working copy in a separate VS Code window. Use this while changing code.
- **Packaged `.vsix`**: build an installable extension file. Use this to install a build in your everyday VS Code or to hand it to a collaborator.

How the code is organized is described in [Architecture](docs/architecture.md), and the ideas it implements in [Concepts](docs/concepts.md).

## Prerequisites

- [Node.js](https://nodejs.org/) 20 or newer
- [pnpm](https://pnpm.io/) 10.33 (the version is pinned in `package.json`; `corepack enable` installs it)
- [VS Code](https://code.visualstudio.com/) 1.85 or newer, with the `code` command on your `PATH` (Command Palette → **Shell Command: Install 'code' command in PATH**)
- Git

## Setup

```bash
git clone https://github.com/EulerVertex-opensource/SEEK.git
cd SEEK
pnpm install
pnpm run build
```

`pnpm run build` assembles the product described by [`profiles/seek-math.json`](profiles/seek-math.json). It writes the bundles to `apps/vscode/out/` and the skills to `apps/vscode/skills/`, and records build provenance in `apps/vscode/seek-build.json`. All three are build output and are ignored by Git.

## Option A: development mode

1. Open the repository root in VS Code.
2. Open the **Run and Debug** view, choose **Run SEEK-MATH on a test project**, and press **F5**.
3. When prompted, enter the absolute path of a scratch project folder, for example a fresh clone of a test Overleaf project.

The launch configuration runs `pnpm run build` first. It then opens an **Extension Development Host** window that runs your working copy. If you also have a released SEEK-MATH installed, your working copy takes its place in that window. **Run SEEK-MATH (last opened folder)** does the same with the folder that window opened last.

> Use a scratch project, not a real paper. The extension writes scaffold files, agent setup, and `.gitignore` entries into the folder it opens.

To iterate quickly, keep a watcher running in a terminal:

```bash
pnpm run watch
```

After saving a change, run **Developer: Reload Window** in the Extension Development Host. The watcher rebuilds bundles only. If you edit a skill (`*/skills/**`), run `pnpm run build` again.

Without F5, you can start the same window from a terminal:

```bash
pnpm run build
code --extensionDevelopmentPath="$PWD/apps/vscode" /path/to/scratch-project
```

## Option B: package a `.vsix`

```bash
pnpm run package
```

This produces a **development build**, `apps/vscode/seek-math-dev-<version>.vsix`. It is a separate extension, `EulerVertex.seek-math-dev`, shown as **SEEK-MATH (Dev)** and marked as a preview, and its description names the commit it was built from and whether the working tree had uncommitted changes. A build from source therefore never replaces or passes for a release. Packaging rebuilds from the profile first (the `vscode:prepublish` script), so the file always matches your working copy.

```bash
pnpm run package:release
```

This produces the **release**, `apps/vscode/seek-math-<version>.vsix`, with the extension ID `EulerVertex.seek-math`. It refuses to run when the working tree has uncommitted changes.

Both commands run [`tooling/package/vsix.cjs`](tooling/package/vsix.cjs). It changes the manifest only while packaging and restores it afterwards. It passes `--no-dependencies` to vsce, because esbuild already bundles every dependency into `out/`, and vsce cannot follow pnpm's symlinked `node_modules`.

Install a build:

```bash
code --install-extension apps/vscode/seek-math-dev-<version>.vsix
```

or use the Extensions view → **…** → **Install from VSIX…**, then reload VS Code. The development build and the release contribute the same commands, so keep only one of them installed. To remove one:

```bash
code --uninstall-extension EulerVertex.seek-math-dev    # or EulerVertex.seek-math
```

**Versioning.** Approvals and shared research records carry the extension version, and collaborators on one project should run the same version. Before you hand a build to someone else, raise `version` in [`apps/vscode/package.json`](apps/vscode/package.json), and in the root [`package.json`](package.json) to match. That keeps different builds distinguishable.

## Checks before a pull request

```bash
pnpm run typecheck     # TypeScript: extension, webview, and the kernel alone (no workflow or capability)
pnpm run check:deps    # package dependency rules and kernel layering
pnpm run check:vocabulary  # the kernel names no domain's or workflow's words
pnpm test              # build, then the test suite in tests/
```

`tooling/verify.sh` runs all of these together. For a refactor that should not change behavior, give it a baseline build of `main` and the commit to compare against:

```bash
tooling/verify.sh <baseline extension root> <baseline checkout>
```

It compares the built surface (commands, settings, MCP tools, CLI usage, skills) and recorded CLI, MCP, and hook runs against the baseline. It also checks that the tests are unchanged.

## Where changes go

| Change | Package |
| --- | --- |
| Domain-neutral research logic: records, store, controller, roles, teaching | `kernel/` |
| A research workflow, with its stages, settings, and file formats | A workflow: `workflows/proof/` |
| Anything else a product adds, such as the manuscript or Git sync | A capability: `capabilities/manuscript/` or `sync/` |
| A domain's object types, kinds, words, templates, and skills | `domains/<name>/`; SEEK-MATH's is `domains/math/` |
| The scripts agents run (loop CLI, MCP bridge, maintenance CLI, hooks) | `apps/cli/`. This code runs outside VS Code and must not import `vscode`. |
| The VS Code host and the React dashboard | `apps/vscode/src/`, `apps/vscode/webview/` |
| A new skill | The `skills/` folder of the package that owns it |

The kernel must not import `vscode`, an app, a workflow, a capability, or a concrete domain. `pnpm run check:deps` and `pnpm run check:vocabulary` enforce this. If a check fails, move the code; do not add an exception. [Architecture](docs/architecture.md) explains the slots and gives the steps for [adding a domain, workflow, capability, or stage](docs/architecture.md#adding-to-seek).

## Documentation

| Where | For | Keep it |
| --- | --- | --- |
| `README.md` | Everyone: what SEEK is, its principles and core concepts, what SEEK-MATH does, and links to every page | Short. Details go in a page under `docs/`. |
| `docs/concepts.md` | Everyone: the design principles, research objects, relations, states, roles, and review | Consistent with the code it names |
| `docs/*.md` (users and collaborators) | Using SEEK-MATH: setup, the loop, file formats, the manuscript, sync, the library, agents | One topic per page |
| `docs/architecture.md` | Contributors: packages, slots, the loop's stages and workflows, the rules that keep the kernel general | Updated with the code |
| `CONTRIBUTING.md` | Contributors: building, running, checking | Updated with the tooling |
| `apps/vscode/MARKETPLACE.md` | Users who find the extension: its page in the Marketplace and the Extensions view (the build copies it to `apps/vscode/README.md`) | Self-contained: requirements, getting started, commands, settings, data and privacy. Links are relative to the repository root, so vsce makes them full URLs from `repository`. |
| `apps/vscode/CHANGELOG.md` | Users: what each release changed (the Changelog tab) | One section per version, newest first |

When you change behavior, update the page that describes it in the same pull request. A new page also gets a row in the README's Documentation table. `notes/` is ignored by Git: keep personal drafts there.

## What is tracked and what stays local

| Path | Tracked | What it is |
| --- | --- | --- |
| `.vscode/launch.json`, `.vscode/tasks.json` | yes | The F5 launch configurations and the build task used in [development mode](#option-a-development-mode) |
| `.claude/settings.json` | yes | Project settings for contributors who work on this repository with Claude Code. They pre-approve the build and test commands (`pnpm install`, `pnpm run *`, `node --test tests/*`, `tooling/…`), so Claude Code does not ask each time. Put personal settings in `.claude/settings.local.json`; Claude Code does not share that file. |
| `node_modules/` (root and in each package) | no | Dependencies installed by `pnpm install`. Each package's `node_modules/` holds only links into the root store, and `node_modules/@seek/*` links point back to the workspace packages. Delete and reinstall whenever you like. |
| `apps/vscode/out/`, `apps/vscode/skills/`, `apps/vscode/seek-build.json`, `apps/vscode/README.md`, `apps/vscode/LICENSE` | no | Build output from `pnpm run build` |
| `*.vsix` | no | Packaged extensions |
| `notes/` | no | Local-only notes |

VS Code shows ignored files in grey. Do not confuse this repository's `.claude/` and `.vscode/` with the folders of the same names that the extension writes into a user's research project. Those hold installed skills and generated editor settings, and the project's own `.gitignore` keeps them out of Git (see [Project layout and configuration](docs/workspace.md)).
