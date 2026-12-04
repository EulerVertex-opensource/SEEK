# Getting started

Install SEEK-MATH, set it up in an Overleaf project, and find your way around the dashboard.

## Install the extension

You need:

- **VS Code** 1.85 or newer, with the `code` command on your `PATH` (Command Palette → **Shell Command: Install 'code' command in PATH**) if you install from the terminal.
- **Claude Code** or **Codex** in VS Code, signed in. The agent does the research; SEEK-MATH works with either.
- **Node.js** 20 or newer on your `PATH`. The agents run SEEK-MATH's research-loop scripts, hooks, and MCP bridge with `node`.
- **Git**, and a LaTeX project in a Git repository. For an Overleaf project, use Overleaf's Git integration and work in a local clone.
- Optional: a TeX distribution with `latexmk` (TeX Live or MacTeX) to build and preview the PDF inside VS Code.

SEEK-MATH for VS Code comes as a `.vsix` file: `seek-math-vscode.vsix` on the [latest release](https://github.com/EulerVertex-opensource/SEEK/releases/latest), or `seek-math-dev-<version>.vsix` for a development build packaged from source ([CONTRIBUTING.md](../CONTRIBUTING.md#option-b-package-a-vsix)). Install it from the terminal:

```bash
code --install-extension seek-math-vscode.vsix
```

or in the Extensions view, choose **…** → **Install from VSIX…**. Then reload VS Code (Command Palette → **Developer: Reload Window**). **SEEK-MATH: Open Dashboard** in the Command Palette shows that it is installed.

- **Updating.** Install the newer `.vsix` the same way; it replaces the installed version. Approvals and shared research records carry the extension version, so collaborators on one project should run the same version.
- **Release or development build.** Both contribute the same commands, so keep only one installed.

To remove the extension:

```bash
code --uninstall-extension EulerVertex.seek-math    # or EulerVertex.seek-math-dev
```

## Set up an Overleaf project

1. Create or open a project in Overleaf and enable its Git integration.
2. Clone the Overleaf project and open that clone in VS Code:

   ```bash
   git clone https://git.overleaf.com/<project-id> my-paper
   cd my-paper
   code .
   ```

3. Run **SEEK-MATH: Open Dashboard**.
4. Open the Project panel and select **Initialize Shared Research Scaffold**.
5. Review and commit the authored research context, `.research-assistant.json`, and `.gitignore`, then push them to Overleaf. Generated skills, guidance, and local editor settings are ignored.
6. Collaborators using the same extension version clone the project, open it in VS Code, and run **SEEK-MATH: Refresh Project Setup**. The committed `.research-assistant.json` makes every installation use the same paths and context.

Initialization discovers an existing root-level `.tex` file containing `\documentclass`, preferring `main.tex`, and discovers common BibTeX, preamble, macro, and notation files. Existing files are never overwritten. Edit `.research-assistant.json` if the detected layout needs adjustment, then run **SEEK-MATH: Refresh Project Setup**.

## Dashboard

| Panel | Purpose |
|---|---|
| **Overview** | What is happening now and whether you are needed: what the agent is doing, the most urgent item that waits for you (with its next two), progress on each main result, and the last few events. No graph here |
| **Needs you** | Everything that waits for you, grouped by consequence; pick one to see why, what it holds up, and what you can do |
| **Results** | The research structure as a list or a graph (one switch): *Still to do* per main result with finished branches folded, *Held up*, or *Everything*. A chosen result opens in a side panel, which can narrow the view to what it rests on or what rests on it, including the passages of the paper |
| **Activity** | The full timeline of what the agent and you did |
| **Project goals** | Edit the project contract, with derived status (required results, open questions, manuscript sections) above it; initialize or refresh shared setup |
| **Definitions** | Browse and edit definitions, assumptions, and conventions (`definition_kind`) and their notation, listed in dependency order |
| **Assets** | Browse and edit theorem, lemma, proposition, example, construction, and conjecture nodes, with their remarks |
| **Library** | Known results (`lib_` IDs) as one card per collection: imported packages (accepted once, as a whole) and collections extracted from papers and notes (each result checked against its source, one at a time). Each collection is a fold, like the Results list, that opens onto its results; folds that need you start open |
| **Plans** | Browse and edit proof plans, including failed and succeeded attempts |
| **Ideas** | Browse and edit freeform research ideas |
| **Remarks** | Every remark on a result (yours, the loop's, the teaching chat's): filter, read, edit, archive, approve one for the paper, or write a new one |
| **Papers** | Edit the configured bibliography and paper index; add local PDFs plus shared source URLs |
| **Manuscript** | Compile the configured main TeX file and read the generated PDF inside SEEK-MATH; *Which results it covers* shows which section presents each result and whether it is up to date |
| **⚠ File problems** | Appears only when research files do not fit together (duplicate IDs, a dependency on a retired result); lists them and can ask the agent to fix them |
| **⟳ Refresh** | Re-read the configuration and every research file from disk and update all panels |
| **⇅ Sync** | Pull collaborators' changes and share yours (see [Collaboration](collaboration.md)) |
| **⚙ Settings** | Display (*Show technical details*: node IDs, file paths, and the agent's raw last step; off by default), agent, research loop (how involved you are, how thorough it is, search and effort), sync, and context-budget settings |

Node changes are reflected live; **Refresh** catches anything the file watchers missed. New or materially changed assets and definitions remain `draft`; only a researcher should promote them to `approved`. New directions start `draft`, and new proof plans start `pending`.
