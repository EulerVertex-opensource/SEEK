# Research file formats

The format of every shared research file: the project contract, result and definition nodes, ideas, plans, search candidates, and the paper index.

## Project contract

`research/project.md` says why the work is done and when it is complete. Its frontmatter lists the results the project must establish; the research loop is `ready` when all of them and their dependencies are approved:

```markdown
---
type: project
schema_version: 2
required_results:
  - id: main_theorem
    role: central contribution
---

# Project

## Main Problem
## Scope and Assumptions
## Intended Contribution
## Background
```

A project approval covers the main problem, scope (including project-level decisions and assumptions), intended contribution, and required results; background is context. Known results, open questions (ideas with `idea_kind: question`), researcher decisions (`research/decisions/`), and writing progress each live in their own files and are shown above the editor in the Project panel, so project.md does not restate them.

## Node format

An asset at `research/assets/<id>.md` uses YAML frontmatter:

```markdown
---
type: theorem
title: Chebotarev Density Theorem
status: draft
source:
  kind: paper
  paper_id: lang_weil
  location: Theorem 3.1
depends_on:
  - frobenius_conjugacy_class
uses_definitions:
  - subgroup
tags:
  - arithmetic-geometry
---

Markdown body with inline math $x^2+y^2=r^2$.

$$
\sum_{p \leq x} 1 \sim \frac{x}{\log x}
$$
```

`source.kind` says where the content comes from: `paper` or `textbook` (a citation, with the paper index slug as `paper_id` and an exact `location`; the loop asks the researcher to check the citation instead of proving it), `note` (an informal source such as a talk or lecture notes; still proved here), or `original` (produced in this project; formerly `self_proved`, which is still read). Review state and lifecycle are the separate `status` field.

An `example` may refute a result with `refutes: <asset_id>` plus `## Assumptions`, `## Calculation`, and after verification `## Verdict`; `draft` is a candidate, `approved` a researcher-confirmed counterexample (the refuted asset becomes `deprecated`), `archived` a rejected one. The loop writes these from a search candidate that passed its checks. Provable assets keep the statement above `## Proof`; the statement is frozen while a plan is executed. A `construction` whose statement lists properties as `- P1: …` is a specification: a construction search adds `## Construction` (the object) and `## Proof` below it, and neither counts as part of the statement.

A `type: candidate` file in `research/candidates/` is one object a search worker tried. Its frontmatter carries `target_asset`, a `status` (`failed`, `survived`, or `archived` once independent verification rejected it), and a `checks` map with one entry per property (`H1`, `H2`, …, `NOT` in refute mode; the specification's `P1`, `P2`, … in construct mode), each `pass`, `fail`, or `unknown`. Its body has `## Object`, `## Checks` with one `###` per property, and `## Failure` naming the first failing property. The loop stamps the round, slot, direction, and statement digest on it, so a changed statement starts the search over. Plans written after failures need `## Difference from failed plans` naming each failed plan ID and may list `## Assumed definitions`.

Only forward relations are stored (`depends_on`, `uses_definitions`, `related_assets`, `target_asset`, `inspired_by`, `refutes`). What uses a node, and which plans target an asset, are derived and shown in the dashboard. Filename IDs are unique across all research folders.

A `type: idea` file in `research/ideas/` is a freeform intuition, possible approach, gap, or test case. It has an `idea_kind` (`approach`, `question`, `observation`, `test_case`, `risk`, or `conjecture`), zero or more `related_assets`, and a status that depends on the kind: `draft` (open), `resolved` (answered, or turned into an asset; `resolved_by` names the decision or asset), `refuted` (an observation found false, with `## Refutation`), `obstructed` (an approach shown not to work in general, with `## Obstruction`), or `archived` (dropped). A test case is only `draft` or `archived`: each search round that tries it adds a `tried_in` record for that result. It needs no checklist or target asset. Ideas are reused: a plan that uses one lists it in `inspired_by`, which never closes the idea, and the dashboard and `research-loop idea usage` show where each idea was used. Refuted and obstructed ideas stay visible to similar results as dead ends. A `type: plan` file in `research/plans/` is one proof attempt for one `target_asset`, with optional `inspired_by` idea IDs. Its body has `## Goal`, `## Plan` with ordered checkboxes (`1. [ ] ...`), and `## Verification`. Its status is `pending`, `failed` (with the obstruction under `## Failure`; one failed approach does not make the asset false), `succeeded` (the proof is in the asset and `## Outcome` says where), or `abandoned`. Plans are kept whatever their outcome, so collaborators see what was tried.

```yaml
---
type: plan
title: Prove the bound by induction
status: pending
target_asset: main_bound
inspired_by: []
tags: [induction]
---
```

A direction keeps its prose freeform and may have no related assets:

```yaml
---
type: idea
title: Explore prelimit toral collapse
status: draft
idea_kind: approach
related_assets: [cfg_nilpotent_killing_structure, local_to_global_kernel_separation]
tags: [collapse, holonomy]
---
```

Create a new proof plan when an idea becomes actionable (`research-loop idea convert`); the idea stays open, so plans for other results can use it too. A plan can cite several origins through `inspired_by`. When planning, the loop also offers ideas recorded for similar results (worded like the target, about a similar result, or used by the plan that proved one) and the dead ends near it. An observation that plans for two or more results rely on shows up in **Needs you** as one to make a lemma (`research-loop idea promote`): the lemma becomes a draft dependency of those results, so no proof rests on an unproved idea. A result you already approved never gets the new dependency automatically. When the loop records a proof, it stamps the plan's `proof_digest`; the dashboard marks a succeeded plan outdated if the asset's proof is edited later. When a counterexample is confirmed, the refuted asset's pending plans become `abandoned`. Node files store only forward relations: an asset's plans, related ideas, and counterexamples are shown in the dashboard and by `research-loop show <asset>`, never written into its body. Asset approval stays a separate researcher decision.

Definitions live in `research/definitions/<id>.md`, one concept per file. A definition has `type: definition`, a title such as `Definition (subgroup)`, `status`, `depends_on` listing other definition IDs, optional source and tags, and a Markdown body with its statement and notation. A concept becomes a definition when a kept result uses it, whether it is standard or introduced by the source. That includes every definition in your own manuscript and the conditions a paper defines, such as "$f$ satisfies (H)", with one node per labelled hypothesis, so a change to a condition marks the results that assume it stale. A source's definitions that no kept result uses are skipped, and a different meaning of the same word gets a qualified ID. Remark assets hold only what defines nothing: standing assumptions, conventions, and observations. Asset `depends_on` lists assets; `uses_definitions` lists definitions. Approved definitions are the primary source for notation checks; `notations.tex` remains a supplementary LaTeX reference.

Dependency order is derived, never written into files: the Assets and Definitions panels list active nodes in `depends_on` order with their position, and titles stay as written. Missing IDs, cycles, or dependencies on deprecated or archived nodes are reported in the dashboard and the SEEK-MATH output. From a project root, `node .agents/skills/research-maintenance/scripts/research-maintenance.cjs validate` checks node schema, global IDs, and dependencies and prints the order.

The research folders are kept valid at three points, whoever writes the files. Before an agent writes, the PreToolUse hook denies files and folders outside the research layout, including the destinations of `mv`, `cp`, `git mv`, and `rsync`. When the agent ends its turn, the Stop hook validates the whole workspace, loop or not, and sends the agent back (at most twice) to fix problems that were not there when the turn began; this catches what scripts wrote. On commit, a git pre-commit hook that refresh installs in `.git/hooks/pre-commit` validates the staged research files against the last commit and refuses a commit that adds problems; problems already committed never block. Skip it once with `git commit --no-verify`. Refresh leaves a pre-commit hook of your own, or a `core.hooksPath` setting, untouched.

Asset and definition bodies can link verified prose mentions with ordinary relative Markdown links. For example, an asset can link the term `subgroup` to `../definitions/subgroup.md` and `Subgroup Lemma` to `./subgroup_lemma.md`. The dashboard opens these links in the corresponding node tab, and relationship ID chips are clickable. Run `research-maintenance links --preview` to inspect a backfill across assets and definitions, then `--apply` for the reviewed changes; add `--file research/assets/<id>.md` to limit a run to one node. The linker skips math, code, headings, existing links, and ambiguous matches, and reports mentions without a verified relationship ID for review. Agents run this step after creating or materially revising nodes; the extension does not rewrite body links on every file change.

Markdown can also link to a local paper PDF. From `research/assets/theorem.md`, use a Markdown link with text `source paper` and target `../../research-local/raw_papers/lang_weil.pdf` to open the PDF in VS Code's viewer when clicked in the dashboard preview. The path is relative to the Markdown file; use the configured `localSourcePdfs` folder if it differs from the default. PDFs stay local and ignored by Git. Links must point directly to a PDF in that folder; missing files show an error in the dashboard.

### Upgrading an older project

Projects written by earlier versions stored plans under ideas, definitions under assets, successful plans as `type: proof_record`, `used_in` lists, numbered titles, managed link lists inside node bodies, `source.kind: self_proved`, and required results as a `## Required Results` list in project.md. When the extension opens such a project it offers to migrate it, showing every change before writing. From the command line, commit your work, then run `research-maintenance migrate --preview` and `--apply`. The migration moves files, rewrites only the affected frontmatter lines, moves project.md's required results into `required_results` frontmatter without discarding any paragraph, and carries a still-valid project approval over; it never approves anything that was not approved. Read the `REVIEW` lines it prints, for example to confirm that each definition moved out of assets defines a concept a result uses.

## Paper format

`research/papers.md` contains one section per slug; the slug must equal the key in the configured bibliography:

```markdown
## lang_weil

- Local file: `research-local/raw_papers/lang_weil.pdf`
- Source URL: https://example.org/stable-paper-location
- SHA-256: `...`
- Description: Original Lang–Weil theorem on rational points over finite fields.
```

The local file line is shared as a convention, but the PDF itself is ignored by Git.
