# Architecture

How the code is organized: the packages and the kernel's slots, how the research loop is assembled from stages and workflows, the rules that keep the kernel domain-neutral, and how to add to SEEK. For the ideas these implement, read [Concepts](concepts.md) first.

## Packages

The repository is a pnpm workspace. The `seek` field in each package's `package.json` states what kind of package it is and what it contributes.

```mermaid
flowchart TB
  subgraph apps["apps/: one folder per product, independent"]
    vscode["vscode<br/>VS Code extension"]
    antigravity["antigravity<br/>Antigravity App plugin"]
  end
  subgraph shared["apps/shared/"]
    dashboard["dashboard<br/>the dashboard page"]
    cli["cli<br/>tools agents call:<br/>loop CLI · MCP bridge · hooks"]
  end
  subgraph flows["workflows/"]
    proof["proof<br/>search · proofs · checks · routes"]
  end
  subgraph caps["capabilities/"]
    manuscript["manuscript"]
    sync["sync"]
  end
  math["domains/math"]
  kernel["kernel<br/>domain-neutral core"]

  apps --> shared
  shared --> flows
  shared --> caps
  shared --> kernel
  apps --> flows
  apps --> caps
  apps --> kernel
  flows --> kernel
  caps --> kernel
  math -- "fills @seek/domain" --> kernel
  proof -- "fills @seek/workflows and @seek/protocols" --> kernel
```

Arrows point from a package to what it depends on. The kernel imports no app, no workflow, no capability, no concrete domain, and not `vscode`. It reaches the other packages only through three slots that the builder fills.

A *workflow* package holds one kind of research process that the controller runs on a target, such as proving a result: its decisions, stages, roles, file formats, and skills. The controller is the one research loop. It hands each target to the workflow its domain binds the target's type to. A *capability* is a library for anything else, such as writing the manuscript or syncing through Git. The apps use it, and the kernel never reaches it.

| Package | Kind | Holds |
| --- | --- | --- |
| `@seek/kernel` (`kernel/`) | kernel | Research records and their store, the controller, contracts, roles, teaching, library, executor adapters, and the `research-loop` (the driver), `teach`, `explore-research`, and `research-maintenance` skills |
| `@seek/math` (`domains/math/`) | domain | SEEK-MATH's object types, declaration and idea kinds, words, node templates, its source skills (`import-math-paper`, `extract-research-nodes`, `check-notation`), and the mathematical examples in the driver skill |
| `@seek/proof` (`workflows/proof/`) | workflow | The proof workflow: object search, planning, execution, independent checks, parallel routes, intake and repair, conjectures, with its roles, settings, file formats, evidence form (`## Proof`), dashboard views, its stage skills, and its passages of the driver skill |
| `@seek/manuscript` (`capabilities/manuscript/`) | capability | The LaTeX manuscript: its block of `.research-assistant.json` and its paths, writing the paper section by section, how a change in the research affects it, the writing chat's skills, and its passages of the `research-loop` and `teach` skills |
| `@seek/sync` (`capabilities/sync/`) | capability | Sharing committed research between checkouts through Git, with an optional Overleaf remote; its block of `.research-assistant.json` and its Settings group |
| `@seek/cli` (`apps/shared/cli/`) | shared | The scripts agents run: `research-loop.cjs` (with `research-loop setup`), the MCP bridge, `research-maintenance.cjs`, and the hooks; and a project's setup (`src/project/`: scaffold, skills, agent hooks and MCP configuration, agent guidance) |
| `@seek/dashboard` (`apps/shared/dashboard/`) | shared | The dashboard every product shows: the page (the React app, its HTML and theme, its messages) and its back end (`src/server/`: it answers the page, watches the files, runs the loop's host side, and owns the commands and settings every product offers). The back end reaches the product only through `DashboardHost` |
| `seek-math` (`apps/vscode/`) | app | The VS Code extension: `VsCodeHost` (VS Code's popups, settings, webview, and status bar), the LaTeX Workshop build, and the editor's events |
| `@seek/antigravity` (`apps/antigravity/`) | app | The Antigravity App plugin: a sidecar with one host process per project, `AntigravityHost` (the side pane's page shows what VS Code would), and the page's bridge |

Inside `kernel/src/`, `protocol/` holds the file formats and shared types (the dashboard uses them too), `store/` reads, writes, validates, and migrates research files, `contracts/` holds pure rules such as change impact and version binding, and `controller/` is the research loop. The other folders are `roles/`, `teaching/`, `library/`, `executors/` (the Claude Code and Codex adapters), and `host/` (file and Git access). Every entry point gets its services from `createSeek()` in `seek.ts`.

## Profiles and slots

A profile, such as [`profiles/seek-math.json`](../profiles/seek-math.json), names one kernel, one domain, the workflows, the capabilities, the shared packages, and the apps. `node dev/build/build.cjs --profile <profile>` checks that every required package is included and of the kind its list says, generates the slot files, bundles the apps, copies the packages' skills (two skills with the same name are an error), and records what went in to `apps/vscode/seek-build.json`. `pnpm run build` uses the SEEK-MATH profile. Nothing is loaded at run time.

| Slot | Filled with | Contract |
| --- | --- | --- |
| `@seek/domain` | The domain's `src/index.ts`: its product name, object types, the workflows each type may go through, the default first (`WORKFLOWS_OF_TYPE`), declaration and idea kinds, the types and kinds the loop gives a role (`TENTATIVE_TYPE`, `DEFAULT_IDEA_KIND`, and the like), words, and node templates | `DomainModule` in `kernel/src/protocol/domain.ts` |
| `@seek/workflows` | Each workflow's controller code: its Controller sections, stages, roles, the approval and question kinds it adds, and the decisions the loop leaves to it | `Workflow` in `kernel/src/controller/workflows.ts` |
| `@seek/protocols` | Each workflow's pure data: relations, validation, wording, settings, and record kinds. The dashboard reads it without the controller. | `WorkflowProtocol` in `kernel/src/protocol/workflows.ts` |

Only workflow packages fill these two slots; the builder refuses `seek.controller` or `seek.protocol` on any other package. When a workflow adds stages, question kinds, state, or settings, it extends the kernel's TypeScript interfaces with `declare module`, as `workflows/proof/src/state.ts` does. Registries are read through functions such as `stages()` and `workflows()`, because the modules import each other.

## The research loop in code

The `Controller` (`kernel/src/controller/Controller.ts`) owns the loop's state and its persistence. Its methods live in sections, one file per responsibility, such as `step.ts` (`next`), `stageReports.ts` (`report`), `taskSelection.ts`, and `contextPacks.ts`. A workflow's sections are installed beside them and share the same state.

Choosing the next task has three layers. Each belongs to a different package, so a new domain or a new kind of research does not change the kernel:

1. **Scheduling, in the kernel** (`taskSelection.ts`). First the researcher's pending questions and approvals, then stale work, then each target in dependency order, then batches of independent stages, then idle. The kernel also owns budgets, parallel workers, version binding, and holds.
2. **Workflow, in a workflow package.** `Workflow.selector()` decides what one target needs next and which candidate to prefer. The proof workflow is `workflows/proof/src/workflow.ts`, with its selector in `selection.ts`.
3. **Binding, in the domain and the project.** `WORKFLOWS_OF_TYPE` lists the workflows each target type may go through, the default first. A project may choose another listed workflow per type with `workflows` in `.research-assistant.json`. The kernel resolves this in one place (`workflowOfType`, `workflowOf`). A profile that lacks a type's default workflow is refused at load time. A project choice that the domain does not allow, or that names a workflow the profile does not include, is reported as an error.

**Stages.** Each stage is declared once, as a `StageSpec` (`controller/stages/types.ts`): its kind, the files it may write, its instruction and context pack, how its report advances the loop, and its budget. The comments in `types.ts` describe each field. Stages are assembled in this order: the kernel's project and sources stages, the workflows' stages, then batch and idle. A stage that is missing or declared twice is an error at load time.

**Evidence.** A result is a statement and its evidence. The kernel owns that shape, and each workflow gives its evidence form in its protocol (`WorkflowProtocol.evidence`): the heading the evidence sits under and what it is called. Proof's form is `## Proof`; proof, prove, proved. `protocol/evidence.ts` finds a result's evidence by heading, whichever workflow wrote it, so a file can be read on its own. Text about one result uses the words of that result's workflow. The domain's `WORDS` are for text about no single result.

**Reliability.** Only one process writes the loop state at a time, through a lock (`.research-assistant-loop/state.lock`). A stage records the versions of its inputs when it begins, and if one of them changes before the report, the work is redone. Writes never leave the project, even through a symbolic link (`host/PathBoundary.ts`).

## Rules that keep the kernel general

- **Imports.** `pnpm run check:deps` enforces which packages may import which. `pnpm run typecheck` also compiles the kernel alone, with empty slots. If a check fails, move the code instead of adding an exception.
- **Words.** `pnpm run check:vocabulary` reports any domain or workflow word, such as theorem, proof, or route, and any word of the manuscript's format, such as LaTeX or Overleaf, in the kernel's code and skills. Comments are not checked. Kernel code uses the domain's words through `WORDS` (`protocol/vocabulary.ts`). Skills use placeholders that the builder fills: `{{word}}` for a domain word, `{{product}}` for the product name, and `{{fragment:name}}` for text the profile's packages supply (`seek.skillFragments`, `<folder>/<skill>/<name>.md`, joined in profile order). The kernel's `research-loop` and `teach` skills are written this way: each workflow fills the slots for its stages, commands, and kinds, the domain fills the slots for its examples, and the manuscript capability fills those about the paper. Each slot is a list item or a whole passage, so a second workflow adds its own text beside the first.
- **Stored names do not change.** Names that project files already use, such as `proof_digest`, are listed once in `protocol/stored.ts` and never renamed, so existing projects need no migration.

## Adding to SEEK

- **A domain.** Create `domains/<name>/` with `seek.kind: domain`, export the `DomainModule` fields from `src/index.ts`, and add `export type Conformance = DomainModule<typeof import('./index')>` so the compiler reports a missing field. Add its templates and skills, and the examples for the driver skill's slots in `skill-fragments/research-loop/`. Then write a profile for it. A domain whose results are proved binds its target types to `proof`.
- **A workflow.** Create `workflows/<name>/` with `seek.kind: workflow`. Export one `Workflow` and name it in `seek.controller`. Export its `WorkflowProtocol`, with its `evidence` form, and name it in `seek.protocol`. Fill the driver skill's slots in `skill-fragments/research-loop/`. List the package under `workflows` in the profile, and have the domain list the workflow's name for the types it serves: first to make it the default, later to let a project choose it.
- **A capability.** Create `capabilities/<name>/` with `seek.kind: capability`, as a library on the kernel. List it under `capabilities` in the profile. The kernel never imports it: the apps pass what it adds to the loop when they build the services, through `ControllerOptions` (`atReady` for notes once the research is ready, `readyStep` for the researcher's next step) and through the services' own options (the citation source of `PackageService`). It keeps its settings in its own block of `.research-assistant.json`, which the kernel carries through unread, and it may fill the kernel skills' slots like a workflow. The manuscript capability does all of these.
- **A stage.** Declare one `StageSpec` in the workflow's `stages`.

The checks to run before a pull request, including the behavior comparison for refactors, are in [CONTRIBUTING.md](../CONTRIBUTING.md#checks-before-a-pull-request).

## Concepts in the code

| Concept ([Concepts](concepts.md)) | Where |
| --- | --- |
| Four families, types, statuses | `kernel/src/protocol/families.ts`; a Declaration is stored as `type: definition` |
| Relations | `KERNEL_RELATION_FIELDS` in `kernel/src/protocol/schema.ts` |
| Rules for change impact, acceptance, and version binding | `kernel/src/contracts/` |
| Roles and authority | `kernel/src/roles/`; the proof roles in `workflows/proof/src/roles.ts` |
| Controller | `kernel/src/controller/Controller.ts` |
| Proof workflow | `workflows/proof/src/workflow.ts`, `selection.ts` |
| The math domain | `domains/math/src/index.ts` |
| Teaching and understanding | `kernel/src/teaching/` |

