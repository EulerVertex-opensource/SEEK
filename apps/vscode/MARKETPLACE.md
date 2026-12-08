<!--
  The extension's page in the VS Code Marketplace and in the Extensions view. The build copies this
  file to apps/vscode/README.md (seek.assets in package.json), which is what vsce packages.
  Links are relative to the repository root: vsce turns them into full URLs from the `repository`
  field, so they follow the repository when it moves. They do not resolve when this file is read on GitHub.
  The screenshots are in apps/vscode/media/screenshots/ and are loaded from the repository, not packaged
  (.vscodeignore); they show a small demo project, Fermat's two-squares theorem, during an autonomous run.
-->

# SEEK-MATH

**Long-term mathematical research with AI agents, run as an engineering project.**

SEEK-MATH keeps a research project's claims, definitions, ideas, proof attempts, and reviews as versioned Markdown files in Git, next to your LaTeX. Claude Code, Codex, or Antigravity does the mathematical work, the extension coordinates it and checks every step, and you set the goals and decide what is accepted. A new agent session, or a collaborator, picks up exactly where the last one stopped: what has been tried, which lemmas are available, and which assumptions have changed.

![The Overview: what the agent is doing, what waits for you, and progress on each main result](apps/vscode/media/screenshots/overview.png)

SEEK-MATH is the mathematics edition of SEEK (Science Exploration Engine Kernel). It is a preview: features and the interface may still change, and `research-maintenance migrate` upgrades projects written by earlier versions.

## What it does

- **Keeps the structure of the research.** Every result, definition, idea, and plan is a file with its own identity, typed relations to others, and a version history. A statement is an interface and a proof one implementation: replacing a proof affects nothing that uses the result, while changing a statement flags every result that rests on it.
- **Runs a research loop with your agent.** It picks the next task, prepares the context the agent needs, and checks each report before the work counts: plan, prove, and have every proof checked by an independent agent.
- **Tests before proving.** It searches for counterexamples and constructions first, and records failed attempts with where they broke down, so later attempts learn from them.
- **Explores several approaches at once.** Parallel routes to a hard result, with lemmas they share proved once.
- **Takes in your own drafts.** Import an existing manuscript or notes, check the proofs, and repair the gaps.
- **Lets you catch up.** A separate teaching chat explains verified proofs at your own pace and records how well you know each one, on your computer only.
- **Helps write the paper.** Plan and draft the manuscript section by section, and see which passages a change in the research affects. Your manuscript is never modified without your request, and Overleaf compiles it as before.
- **Reuses known results.** Cite results from papers and import other projects' approved results as research packages, without proving them again.
- **Shares through Git.** Pull collaborators' work, check yours before sharing, and publish, with Overleaf as the remote or beside GitHub.

You decide how involved you are: review everything, approve only what is not routine, or let the agent work on its own for a while.

## Requirements

- **VS Code** 1.85 or newer.
- **Claude Code** ([extension](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code)), **Codex** ([extension](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt)), or **Antigravity**, signed in. The agent does the research; SEEK-MATH works with any of them. SEEK-MATH also comes for the Antigravity App, as a plugin with the same dashboard; see the [repository](README.md#install).
- **Node.js** 20 or newer on your `PATH`: the agents run SEEK-MATH's research-loop scripts, hooks, and MCP bridge with `node`.
- **Git**, and a LaTeX project in a Git repository. For an Overleaf project, use Overleaf's Git integration (available on Overleaf's paid plans) and work in a local clone.
- Optional: a TeX distribution with `latexmk` (TeX Live or MacTeX) to build and preview the PDF inside VS Code, and the [LaTeX Workshop](https://marketplace.visualstudio.com/items?itemName=James-Yu.latex-workshop) extension for editing.

## Getting started

1. Clone your LaTeX project (for Overleaf, through its Git integration) and open the folder in VS Code.
2. Run **SEEK-MATH: Open Dashboard** from the Command Palette, open **Project goals**, and choose **Initialize Shared Research Scaffold**. SEEK-MATH finds your main `.tex` file and bibliography, and never overwrites existing files.
3. Commit and push the new `research/` folder, `.research-assistant.json`, and `.gitignore`. Generated agent setup and local settings stay out of Git.
4. Run **SEEK-MATH: Start Research Loop**, choose the agent, and enter `/research-loop` in its chat (`$research-loop` in Codex).
5. Answer the agent's questions about your goals. From then on, **Needs you** on the dashboard lists everything that waits for you.

Collaborators who use the same extension version clone the project and run **SEEK-MATH: Refresh Project Setup**. [Getting started](docs/getting-started.md) covers the setup in detail.

## The dashboard

| Panel | What it shows |
| --- | --- |
| **Overview** | What the agent is doing, the most urgent thing that waits for you, and progress on each main result |
| **Needs you** | Every approval, question, and problem that waits for you, with what it holds up |
| **Results** | The research structure as a list or a graph, with what each result rests on and what rests on it |
| **Activity** | The timeline of what the agent and you did |
| **Definitions, Assets, Plans, Ideas, Remarks** | Browse and edit the research files |
| **Library, Papers** | Known results, imported packages, the bibliography, and source PDFs |
| **Manuscript** | Build and read the PDF, and see which section presents each result and whether it is up to date |
| **Settings** | How involved you are, how thorough the checks are, the agent, sync, and context budgets |

![Results as a graph: what each result rests on, what is done, and what holds up the main results](apps/vscode/media/screenshots/results-graph.png)

![Needs you: a proof that waits for your review, with what it holds up](apps/vscode/media/screenshots/needs-you.png)

## Commands

All commands are in the Command Palette under **SEEK-MATH**.

| Area | Commands |
| --- | --- |
| Dashboard | Open Dashboard · Show Loop Status (Overview) · Show in SEEK-MATH Dashboard (also in the editor title menu of a research file) · Show Output |
| Research loop | Start Research Loop · Pause · Resume · Stop · Extend Research Project (Add a Goal) · Answer Pending Loop Question · Review Pending Approvals · Capture Research Idea · Open Agent Chat |
| Teaching | Study Verified Results (Teaching Chat) |
| Collaboration (Git) | Sync Research (Pull and Publish) · Pull Collaborators' Research · Check Research Before Sharing · Publish Research to Collaborators · Git Sync Status |
| Research packages | Import · Export This Project · Update · Accept Imported Research Package |
| Setup | Refresh Project Setup · Refresh Agent Hooks and MCP Setup |

## Settings

The research loop's own policy (involvement, thoroughness, search, parallel routes) is set in the dashboard's **Settings** panel and stored per project. These VS Code settings apply on your machine:

| Setting | Default | What it does |
| --- | --- | --- |
| `researchAssistant.loop.provider` | `auto` | Which agent chat the status bar and commands open |
| `researchAssistant.loop.useDefaultAgentOnStart` | `false` | Start the loop with the default agent instead of asking |
| `researchAssistant.loop.questionTimeoutSeconds` | `240` | How long a question popup waits for you before the agent continues |
| `researchAssistant.loop.iterationCap` | `10` | Automatic continuations per chat session before the loop pauses |
| `researchAssistant.sync.autoPull` | `pull` | Check the remote for collaborators' commits: pull, only notify, or off |
| `researchAssistant.sync.autoPullIntervalMinutes` | `5` | Minutes between remote checks; 0 checks only on startup and on focus |

## Data and privacy

- SEEK-MATH collects no telemetry and makes no network requests of its own. It reaches the network only through Git, when you pull or publish.
- Your research files stay in your project folder and in the Git remotes you choose. What you study in the teaching chat is recorded on your computer only.
- The agent you choose (Claude Code, Codex, or Antigravity) reads the research and manuscript files it works on, under that service's terms. SEEK-MATH prepares that context; it does not send it anywhere itself.

## Documentation

- [Concepts](docs/concepts.md): research objects, relations, states, roles, and review
- [Getting started](docs/getting-started.md) and [project layout](docs/workspace.md)
- [The research loop](docs/research-loop.md): settings, proof checking, object search, parallel routes, intake and repair, the teaching chat
- [Research file formats](docs/research-files.md) · [Manuscript](docs/manuscript.md) · [Collaboration](docs/collaboration.md) · [Library and research packages](docs/library.md) · [Agent setup](docs/agents.md)

Release notes are in the Changelog tab. Report problems through the repository's issue tracker.

## License

[Apache License 2.0](LICENSE). Copyright © 2026 Mathhead, Inc.
