# Project layout and configuration

Which files SEEK-MATH creates in your project, which of them are shared through Git and which stay on your machine, and how paths are configured.

## Folder structure

```text
overleaf-project/
  main.tex                         ← existing Overleaf main document
  sections/                        ← manuscript sections, when used
  figures/                         ← manuscript figures
  macros.tex                       ← optional; discovered/configured
  notations.tex                    ← optional; discovered/configured
  references.bib                   ← discovered/configured bibliography

  research/                        ← authored research context is shared
    README.md                     ← generated locally; ignored
    project.md                     ← research contract: problem, scope, required results
    style.md                       ← proof style the researchers agreed on (teach style --add)
    papers.md                      ← paper index keyed by BibTeX slug
    assets/                        ← theorem/lemma/etc. nodes
    definitions/                   ← definitions and their notation
    ideas/                         ← freeform research ideas
    plans/                         ← proof plans, one per attempt (pending/failed/succeeded)
    library/<collection>/          ← known results (earlier theorems, useful papers), lib_ IDs
      assets/ definitions/        ← approved once, used as known, never re-proved; edits return them to draft
    library/<alias>/               ← an imported research package: same layout, read-only
      package.lock.json           ← version, source, and digest of every imported file
    package/                       ← this project as a package: manifest.json, releases.json, citation.bib
    writing/
      outline.md                  ← ordered manuscript section links
      sections/<id>.md            ← section briefs and asset IDs
    papers/<slug>/                 ← shared metadata and working transcriptions
    checks/                        ← falsification checks and object-search round summaries (obstructions, limitations)
    candidates/                    ← object-search candidates: each object tried, with a pass/fail verdict per property
    decisions/                     ← researcher directions, change requests, parked results (loop-written)
    handoffs/                      ← where each collaborator stopped and what comes next
    approvals/                     ← one approval record per approved result, one per accepted package (extension-written)

  research-local/                  ← local only; ignored by Git
    raw_papers/                    ← authoritative source PDFs
    packages/                      ← exported .rpkg.json files (default location)
    package-cache/                 ← local clones of packages imported from git
    understanding.json             ← what you marked as understood (teach skill); yours alone

  .latex-out/                     ← local PDF and LaTeX build artifacts; ignored

  .research-assistant.json         ← committed path configuration
  .gitignore                       ← committed local/generated-file exclusions
  .gitattributes                   ← union merge for the append-only paper index and BibTeX
  .vscode/                         ← generated local build settings/recommendations
  .github/copilot-instructions.md  ← generated local Copilot guidance
  .agents/skills/                  ← bundled Codex skills local; project skills shared
  .claude/skills/                  ← bundled Claude skills local; project skills shared
  AGENTS.md                        ← generated local agent guidance (Codex and Claude Code)
```

Overleaf should compile the existing root document exactly as before. SEEK-MATH does not insert inputs into an adopted manuscript or replace its bibliography.

## What is shared

Commit these files:

- LaTeX, BibTeX, figures required by the manuscript, and project-specific class/style files.
- `.research-assistant.json` and the managed `.gitignore`.
- Authored research files: `research/project.md`, `research/papers.md`, nodes in `research/assets/`, `research/definitions/`, `research/ideas/`, and `research/plans/`, writing plans in `research/writing/`, and metadata/transcriptions in `research/papers/`.
- Research loop records: `research/checks/`, `research/candidates/`, `research/decisions/`, `research/handoffs/`, and `research/approvals/`. These carry what the loop learned (which counterexample and construction searches were done and which objects failed which property, why a result is parked, what direction a researcher gave, who approved which version on which commit), so a collaborator's loop continues from the same point. The loop's run mechanics in `.research-assistant-loop/` (bridge token, session lock, stage snapshot, autopilot counters) stay local.
- Project skills under `.agents/skills/` or `.claude/skills/` whose names do not match an extension-bundled skill.

Do not normally commit:

- `research-local/raw_papers/*.pdf`.
- OCR caches or extraction scratch files.
- Python bytecode caches (`__pycache__/`, `*.pyc`).
- LaTeX output such as `.aux`, `.log`, `.fls`, `.fdb_latexmk`, `.synctex.gz`, and `.toc` files.
- A compiled copy of the manuscript PDF.
- Everything under `.latex-out/`.
- Extension-bundled skill folders under `.agents/skills/` and `.claude/skills/`, `.github/copilot-instructions.md`, `AGENTS.md`, a local `CLAUDE.md` if you keep one, and generated `.vscode` settings/recommendations.

The generated `.gitignore` names each extension-bundled skill folder separately. On refresh, it replaces the former broad `.agents/skills/` and `.claude/skills/` ignore rules, so other skill folders can be added to Git. Bundled skill names are reserved because refresh updates those folders. Ignore rules do not remove files Git already tracks. For an existing project, review tracked generated files and remove only those from the Git index with `git rm --cached` (or `git rm -r --cached` for generated directories), then commit that change. Their local copies remain. Keep `.research-assistant.json`, TeX/BibTeX, authored research context, and project skills tracked. Refresh no longer creates `research/workflows/` or ignores its files; existing workflow files remain in place and can be reviewed for removal or tracking.

`AGENTS.md` is the single agent guidance file: Codex reads it, and Claude Code reads it natively whenever no `CLAUDE.md` exists in the project folder or above it. Refresh therefore deletes a `CLAUDE.md` that only held the old generated copy; if you keep your own `CLAUDE.md`, refresh replaces the old copy with an `@AGENTS.md` import so Claude still loads the same guidance. This needs a Claude Code version that reads `AGENTS.md`. `AGENTS.md` and `CLAUDE.md` are ignored by default even though refresh preserves local text outside the generated markers. Put guidance that must reach every collaborator in tracked `research/project.md`, or explicitly force-track a custom instruction file after deciding that its generated section will change on refresh.

For each paper, share a stable DOI, arXiv, or publisher URL and a checksum when available. This lets collaborators retrieve and verify the same authoritative PDF without storing large binaries in the Overleaf repository.

## Configuration

The default generated `.research-assistant.json` is:

```json
{
  "version": 1,
  "layout": "overleaf-shared",
  "latex": {
    "projectRoot": ".",
    "main": "main.tex",
    "bibliography": "references.bib",
    "macros": ["macros.tex"],
    "notations": "notations.tex",
    "sections": "sections"
  },
  "research": {
    "root": "research",
    "project": "research/project.md",
    "paperIndex": "research/papers.md",
    "assets": "research/assets",
    "definitions": "research/definitions",
    "ideas": "research/ideas",
    "plans": "research/plans",
    "papers": "research/papers",
    "localSourcePdfs": "research-local/raw_papers"
  }
}
```

An optional `sync` block configures git collaboration. Defaults are shown; `overleafRemote`, `latexCommand`, and `identity` are unset by default:

```json
"sync": {
  "remote": "origin",
  "branch": "main",
  "overleafRemote": "overleaf",
  "overleafBranch": "master",
  "strategy": "rebase",
  "include": [],
  "latexCommand": "latexmk -pdf -interaction=nonstopmode -halt-on-error -cd -outdir=.latex-out main.tex",
  "signCommits": false,
  "identity": "alice@example.edu"
}
```

`branch` defaults to the current branch. `overleafBranch` is used only for pushes and pulls to `overleafRemote`; when `remote` is itself the Overleaf clone, the current branch (Overleaf's `master`) is used. When `latexCommand` is unset, `sync prepare --latex` runs `latexmk -pdf` on `latex.main` with output in `.latex-out/`. `include` adds paths to publish commits beyond the research folders, the manuscript files, and `.research-assistant.json`. `identity` overrides `git config user.email` as the name recorded on approvals, checks, decisions, and handoffs.

All paths must remain within the workspace. LaTeX paths are relative to `latex.projectRoot`; research paths are workspace-relative. Macro files may be an empty array and `notations` may be `null` for projects without dedicated files.

Existing workspaces using `manuscript/`, root `assets/`, root `ideas/`, and `raw_papers/` are detected as `legacy`. Their plans folder defaults to root `plans/`. Existing plans in `ideas/` remain readable until migrated.
