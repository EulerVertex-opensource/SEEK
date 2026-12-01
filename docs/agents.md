# Agent setup

What Refresh Project Setup installs for Claude Code and Codex: skills, guidance files, hooks, and the MCP bridge.

## Skills and guidance files

The extension installs its bundled skills to `.agents/skills/` and `.claude/skills/` and maintains a protected generated section in `AGENTS.md` (and only an `@AGENTS.md` import in a `CLAUDE.md` you keep). The seventeen bundled skills are: `research-loop` (the driver), `explore-research` (find and summarize nodes), `research-maintenance` (validate, links, backlinks, migrate), `teach` (walk the researcher through verified results), `import-math-paper`, `extract-research-nodes`, `check-notation`, `search-object` (counterexample and construction search), `plan-proof`, `plan-routes` (one route to a result: lemmas and a reduction), `merge-routes` (merge the lemmas of a round of routes), `execute-proof`, `verify-proof` (independent referee check of a draft proof), `verify-node` (independent check of a definition, cited result, or written proof), `plan-manuscript`, `draft-latex`, and `revise-manuscript-prose`. Refresh removes installed copies of skills that earlier versions shipped and later merged. Only the bundled skill folders are ignored by the generated `.gitignore`; project skills with distinct names can be committed. Local LaTeX build instructions are in [Manuscript](manuscript.md) and the Manuscript panel. Generated guidance is ignored.

Generated instructions are deliberately compact and deterministic. They point agents to canonical node and paper files instead of duplicating every node body, reducing Git noise and merge conflicts.

Run **SEEK-MATH: Refresh Project Setup** after editing `.research-assistant.json` or upgrading the extension. Refresh reconciles the shared scaffold, agent instructions, local LaTeX settings, extension recommendation, output directory, file watchers, and Manuscript status without replacing existing research or TeX source files.

## Hooks, MCP bridge, and providers

Generated locally on refresh and ignored by Git: `.claude/settings.local.json` (hooks, permissions), `.mcp.json`, `.codex/hooks.json`, and `.research-assistant-loop/` (state, events, bridge). Claude Code asks once to trust the project MCP server; Codex asks once to trust the project hooks under `/hooks`. Codex reads MCP servers only from its user config, so refresh registers the bundled bridge once with `codex mcp add research-assistant`; the bridge finds the open project through `~/.research-assistant/bridges.json`, which the extension maintains while it runs. The CLI behind the skill is `node .agents/skills/research-loop/scripts/research-loop.cjs`; run it without arguments to list its commands. On `start` and after every `sync pull`, parked assets, change requests, falsification, search progress, and failure counts are re-derived from the shared records, so a fresh clone continues where a collaborator stopped.

Claude Code and Codex use the same skills, CLI, hooks, and MCP bridge. Everything that differs between them (extension ID, chat command, `/` or `$` prefix, skill folder, hooks file, write-tool matcher, MCP registration) lives in one table, `kernel/src/executors/AgentProviders.ts`. Both agents receive the same JSON hook output. Codex reads `kernel/skills/research-loop/agents/openai.yaml`, which disables implicit invocation just as `disable-model-invocation` does for Claude Code.
