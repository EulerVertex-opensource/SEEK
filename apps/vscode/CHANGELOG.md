# Changelog

## Unreleased

- SEEK-MATH is no longer marked as a preview.
- SEEK and SEEK-MATH are now licensed under the Apache License 2.0, in place of CC BY-NC-SA 4.0. Copyright © 2026 Mathhead, Inc.

## 0.0.5 (preview)

- SEEK-MATH also comes for the Antigravity App, as a plugin: the same dashboard opens in the App's side pane, and the App's agent drives the research loop. Both products are released together, with one version: `seek-math-vscode.vsix` and `seek-math-antigravity.zip`.
- `INSTALL.md`, in the repository: send an agent the repository's link, and it installs SEEK-MATH from the release with what it needs (Node.js, Git, a TeX distribution it does not already find), sets up the first example, L01, and gives you the message that runs it to a PDF.
- `research-loop setup` sets a project up from the command line, as the dashboard's Initialize does.
- The dashboard opens by itself the first time a set-up project is opened in VS Code, and opens on the Overview.
- Compiling an empty manuscript no longer ends in a LaTeX error: the Manuscript view says it is empty and offers to draft it from the approved results in a new chat.
- The research loop works on its own by default: a run lasts up to 6 hours with a budget of 50 attempts, stays silent while it runs, and hands back with one popup saying how much is done. Only you can start the next run, from the Overview or by writing in the chat.
- An autonomous run never stops to ask: while autonomous mode is on, refresh writes each agent's project settings so ordinary work needs no approval (Claude Code allow rules; Codex `approval_policy = "never"` with the workspace sandbox, used when the chat's permissions are *Custom (config.toml)*), and the hooks refuse any permission request that still comes up.
- In VS Code, Antigravity can drive the research loop, alongside Claude Code and Codex.
- With Antigravity, the hooks now answer in the form Antigravity accepts: the loop's hold on Stop takes effect, and an autonomous run's tool calls are approved without asking.
- On its own, the agent tries harder before it hands back:
  - it reassesses the goals when a lemma on one of its routes is set aside;
  - it revises a main definition that the independent check rejects, up to twice, before it hands the definition to you;
  - with budget left, it brings set-aside results back with a new direction rather than stopping.
- New defaults: 5 failed plans per result, 5 routes per round and at once, 5 rounds of routes, and 3 goal reassessments.

## 0.0.4 (preview)

- The extension's ID is `EulerVertex.seek-math`. Builds installed under another extension ID are a different extension: uninstall them before installing this one, since both contribute the same commands.
- Research objects (results, definitions, ideas, plans) as versioned Markdown files in Git, with typed relations, version-bound approvals, and change impact.
- The research loop with Claude Code or Codex: goals, scaffold, sources, counterexample and construction search, proof plans, proofs, and independent checks, at the involvement and thoroughness you choose, including an autonomous mode.
- Parallel routes to a result, intake and repair of your own drafts, conjectures, and ideas reused across results.
- The teaching chat for studying verified proofs, and remarks on results.
- Manuscript writing section by section, with the impact of research changes on each passage, and a local LaTeX build and preview.
- Git collaboration with Overleaf or GitHub, and research packages for reusing another project's approved results.
