# Manuscript

Building and previewing the paper locally, and writing it section by section from approved results.

## Local manuscript build and preview

SEEK-MATH uses [LaTeX Workshop](https://marketplace.visualstudio.com/items?itemName=James-Yu.latex-workshop) as an optional build engine and renders its PDF directly in the **Manuscript** panel. Each collaborator who wants local builds must install:

1. The recommended LaTeX Workshop VS Code extension.
2. A local TeX distribution that provides `latexmk`, such as TeX Live, MacTeX, or MiKTeX.

After pulling the project and refreshing the SEEK-MATH scaffold, open **Manuscript**. An existing `.latex-out/<main-file-name>.pdf` opens in the panel automatically; **View compiled PDF** reloads it without building. Select **Compile Manuscript** to rebuild the configured main TeX file, even if an included section is currently open. Standard auxiliary files and the compiled PDF are written to the repository-root `.latex-out/` directory, and the embedded viewer refreshes when that PDF changes.

The locally generated workspace defaults are:

```json
{
  "latex-workshop.latex.outDir": "%WORKSPACE_FOLDER%/.latex-out",
  "latex-workshop.latex.auxDir": "%OUTDIR%",
  "latex-workshop.latex.autoBuild.run": "never"
}
```

Use the **Build on save** checkbox in Manuscript to switch the last setting between `never` and `onSave`. This is a local preference in each collaborator's clone; refresh preserves it. If a project already has conflicting output settings, SEEK-MATH shows them and waits for an explicit **Use SEEK-MATH build setup** action.

Overleaf still compiles the tracked source independently. Commit accepted manuscript section `.tex` files; do not push `.latex-out/`, auxiliary files, or compiled PDFs. Overleaf likewise [recommends excluding auxiliary and local output files](https://docs.overleaf.com/managing-projects-and-files/adding-files-to-a-project/uploading-files-to-a-project/files-that-should-not-be-included-in-a-project).

## Modular manuscript writing

The canonical paper is the configured main TeX file plus editable files in its configured sections folder. The writing plan is shared Markdown under `<research.root>/writing/`; it is separate from `research/plans/`, which records mathematical proof attempts. Refresh project setup to create an empty `outline.md` without changing existing TeX.

Under `## Sections`, add numbered links in presentation order. The link text must match the brief's `title`, and each stable ID names both a brief and a TeX file:

```markdown
1. [Introduction](sections/introduction.md)
2. [Main result](sections/main_result.md)
```

Each `writing/sections/<id>.md` brief has a short YAML header and prose:

```markdown
---
title: Main result
assets: [main_theorem, key_lemma]
---

## Purpose

Explain what the reader should learn in this section.

## Subsections

- State the main result, then establish the key lemma.

## Gaps

- Record any unproved step or draft result here.

## Excluded

- sanity_check_small_n: verified special case, not needed for the argument
```

Use `plan-manuscript` with a researcher to decide the section order (scope `manuscript`) or to refine one brief (scope `section`). The agents begin with a compact node index and read full content only for selected results. To validate a brief and list the exact approved assets, dependency definitions, preamble files, and BibTeX keys needed for drafting, run:

```bash
node .agents/skills/draft-latex/scripts/manuscript-writing.cjs prepare main_result --preview
node .agents/skills/draft-latex/scripts/manuscript-writing.cjs prepare main_result --apply
```

`--apply` creates `sections/main_result.tex` only if it is missing. The `draft-latex` skill replaces that untouched skeleton with a first draft and thereafter edits only requested passages. It marks uses of research nodes with `% [node_id]` comments; printed references use normal LaTeX labels and verified bibliography keys. Unknown or unapproved dependencies stop preparation.

Assets that were correct but only served completeness or an earlier experiment go under `## Excluded` in the brief, so drafts and updates leave them out. After drafting, `revise-manuscript-prose` reviews the section for an expert reader. It checks for transitions between blocks, compressed routine detail, no asset codes such as (M1), and direct wording, and it leaves the mathematics unchanged. The rules are in `draft-latex/references/style.md`.

When every listed TeX section exists, preview and apply the main document's input order:

```bash
node .agents/skills/draft-latex/scripts/manuscript-writing.cjs sync --preview
node .agents/skills/draft-latex/scripts/manuscript-writing.cjs sync --apply
```

For a new document, SEEK-MATH creates the input markers in `main.tex`. The command changes only the text between them; it refuses to guess an insertion point in an existing manuscript.

An existing manuscript (an Overleaf project whose `main.tex` already holds the paper) is adopted once:

```bash
node .agents/skills/draft-latex/scripts/manuscript-writing.cjs adopt --preview
node .agents/skills/draft-latex/scripts/manuscript-writing.cjs adopt --apply
```

It cuts the body at each `\section`, from the first heading up to the bibliography, and moves each piece unchanged into `sections/<id>.tex`. `main.tex` gets one `\input` per section between the markers and keeps its preamble, front matter, and bibliography. It then writes the outline in the manuscript's order and one brief per section. The ID comes from the heading's `\label{sec:...}`, or from its title. If `main.tex` already inputs files from `sections/`, only the markers are added. The section files concatenate to the original text, so the compiled document is unchanged. Moving text out of `main.tex` detaches Overleaf comments and tracked changes on it, so the agent asks before `--apply`. When you ask the agent to organize such a project, it first extracts the results and definitions into nodes, then adopts the manuscript, fills the briefs with those node IDs, and wraps the passages that present them in blocks; sections lock after you approve their nodes. Review the Git diff and compile after syncing. Use Git changes for coauthor review; [Overleaf warns](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/git-integration/advanced-git-operations) that Git pushes can displace comments and tracked changes.
