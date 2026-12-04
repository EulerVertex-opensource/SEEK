# The research loop

How to run the loop from the agent chat, what each setting does, how results are checked, and how to study the proofs in the teaching chat. The ideas behind it are in [Concepts](concepts.md).

```mermaid
flowchart LR
  goals["Agree on goals<br/>project.md"] --> sources["Scaffold and<br/>extract sources"]
  sources --> search
  subgraph each["for each required result"]
    search["Search for a<br/>counterexample"] --> plan["Plan a proof"] --> execute["Write the proof"]
    execute --> verify["Independent<br/>check"]
    verify -- rejected --> plan
  end
  verify -- confirmed --> approve["Your approval"]
  search -- counterexample found --> goals
  approve --> ready["Ready"]
```

## Running the loop

The loop is driven from the Claude Code or Codex chat. The extension keeps the state, validates the files, shows questions, and records approvals. The loop never runs without a chat.

1. Run **SEEK-MATH: Start Research Loop**, choose the agent, and optionally enter the goal. The extension opens that agent's chat.
2. Enter `/research-loop` in Claude Code or `$research-loop` in Codex. The skill runs `status` and `next`, does the stage (larger stages in a subagent), and `report`s the result. The Stop hook keeps the agent working until the loop waits for you, is paused, or reaches the session limit (`researchAssistant.loop.iterationCap`).
3. **Questions** appear as VS Code popups. You can answer, skip, or pause. If a question times out, the setting *When a question goes unanswered* decides whether the loop waits for you (Careful) or the agent continues with the default it stated (Fast). A late answer is shown to the agent on its next turn.
4. **Approvals** wait as cards in the *Needs you* list in the Overview (**Read it / Accept / Ask for changes…**), without a popup. Setting `status: approved` in the dashboard or the editor also counts. Only the extension writes `research/approvals/`. A hook stops the agent from writing there, and `validate --fix` reverts any approved node that has no record.
5. **The status bar** shows whose turn it is (yellow when a result is holding up a main result, red when nothing is moving) and opens the Overview. A popup appears only when the loop is waiting for you, when the agent has been silent for 20 minutes during a stage, or when the loop has paused at its continuation limit. Other commands: Pause, Resume, Stop, Answer Pending Loop Question, Review Pending Approvals, Capture Research Idea, Show Loop Status.
6. **Links in the chat.** The agent writes each result, definition, plan, or idea as a link to `.research-assistant-loop/open/<id>.md`. Opening the link opens that page in the dashboard. A file is used because chats show only web links and file paths.

## Stages

`discuss_goals` → `draft_project` → `review_project` → `scaffold` → `sources` → for each result: `search` → (`search_summary`, `verify_counterexample`) → `plan` → `execute` → your approval → `ready`.

- **A confirmed counterexample** deprecates the refuted result. The corrected statement gets a new ID, and the loop returns to the project goals.
- **Failed plans.** After a set number of failed plans since your last direction, the loop asks you for a new direction. Without one, the result is set aside, or (Fast) the agent first tries one new approach of its own.
- **No new approach.** If the plan stage finds no genuinely new approach, it reports `none` instead of writing a filler plan. No attempt is spent, and the loop asks you for a direction.
- **Definitions** used by the main results are agreed before proof work (Careful) or checked at the end (Fast). Every definition must be approved before `ready`.

## Settings

All settings are under **⚙ Settings → Research loop**.

| Setting | Options | Effect |
| --- | --- | --- |
| How involved are you | *Review everything*, *Approve routine work*, *Work on its own* (default) | Review everything: every result, definition, and goal waits for your approval. Approve routine work: the kinds you select are approved automatically after their checks (by default proofs, supporting results, citations, and definitions). Work on its own: see [Autonomous mode](#autonomous-mode). |
| When you do not respond | Per situation | Whether the loop waits for definitions it drafted, what happens to a stuck result when you give no direction, whether unanswered questions wait for you, and the question timeout |
| How thorough | *Careful* (default) or *Fast*, each check adjustable | Counterexample search before proving (every result, main results only, or never); who checks each proof (an independent agent, you, or nobody); whether definitions are agreed before proving; whether a change sends dependent results back to review or marks them *needs re-check*; whether extracted results are checked |
| Search effort | Rounds, workers, limits | How much effort each object search spends |
| Parallel routes and workers | Routes per round, rounds of routes, results worked on at once | See [Parallel routes](#parallel-routes) |
| Keeping up with the proofs | How far the loop may get ahead of you | The loop starts no new proof while this many verified results are new to you. Off by default. |

## Checks

| What is checked | When | How | If rejected |
| --- | --- | --- | --- |
| A proof | After it is written (Careful) | A new agent (`verify_proof`) sees the statement, the proof, and its dependencies' statements, but not the plan. It writes a `## Verdict` that names the first failing step. | The plan fails and counts as an attempt. The next plan starts from the verdict. |
| A proof whose dependencies changed | When a dependency's statement or a definition it uses changes | `verify_proof` again, with a note on what changed | The result returns to planning, without counting a failed attempt |
| A definition, cited result, or library result | Before any automatic approval | A new agent (`verify_node`) checks a definition for being well formed and fit for its uses, and a citation against its source | The node waits for you with the verdict |
| Extracted results and definitions | Right after extraction, if *Check what is extracted* is on | Checked one by one in the extracting chat (`research-loop check`), plus a check for anything the extraction missed | A failed proof is kept for you to revise |

With *I verify every proof myself*, proofs always come to you. With *No separate check* (Fast), a proof goes to approval as soon as it is written. Automatic approval of a proof always requires a confirmed check.

## Autonomous mode

With *Work on its own*, the agent works without you. It asks no questions: each question is kept as an idea, together with the default the agent chose. It approves all kinds automatically. When a result runs out of attempts, the agent either gives it more (`budget allocate <asset> <n> --reason "..."`, which becomes the direction for its next plans) or sets it aside. When only set-aside results remain, it reassesses the goals up to *Goal reassessments* times (3 by default). A set-aside lemma counts whether a main result lists it in `depends_on` or reaches it through one of its open routes. The agent may bring back a set-aside result or add a weaker statement, a special case, or another route as a new required result, but it never removes yours.

If the independent check rejects a definition that a main result's statement uses, the agent revises it from the verdict, and the loop checks it again, up to two times. If it is still rejected, the run hands back: such a definition decides what the goals mean, so only you can confirm or change it. Outside autonomous mode, it waits for you at once.

Each executed plan and each search round uses one attempt of the *Budget* (50 by default). A run lasts at most the *Time limit* (6 hours by default), counted from when it starts; when time is up the run ends at the agent's next tool call, even in the middle of a stage. A run also ends when every main result is established and accepted. With budget left, a run that has nothing more it can do on its own does not end: the set-aside results on the way to the goals come back, sharing what is left of the budget, each with the direction to take an approach unlike its failed plans. Going on costs one attempt itself, so the run still ends with its budget. It hands back early only when a main definition is still rejected (above) or nothing set aside stands in the way of the goals.

While a run is going the extension stays quiet: no popups, no automatic pulls that need an answer, and the agent's own question tool is refused. When it ends, the loop writes a handoff, pauses, and shows one popup with the outcome (how many main results are established, set aside, or refuted). The handoff lists everything that was approved on an agent's check alone.

After a hand-back the agent may only read files and run read-only loop commands. Only you can start the next run: click *Run 6 more hours* (or *Longer…*) on the Overview, or write to the agent in its chat. The agent cannot start a new run itself.

## Running unattended

An autonomous run never stops to ask you anything: nobody is there to answer. The loop's hooks refuse the agent's own question tool and any permission request that still comes up during a run, and the agent goes on without it. So that ordinary work raises no request, refresh writes each agent's project settings while *Work on its own* is on, and takes them out when it is off:

- **Claude Code**: allow rules for its shell, file, and web tools in `.claude/settings.local.json`.
- **Codex**: `approval_policy = "never"` and `sandbox_mode = "workspace-write"` in the project's `.codex/config.toml`. Codex reads it only when the project is trusted and the chat's permissions are set to **Custom (config.toml)**; approve and turn on the project's hooks with `/hooks`. A command that needs more than the workspace sandbox allows (the network, say) fails instead of asking.
- **Antigravity**: it has no project file for this; set its agent preset to **Auto** in Antigravity's settings (Default stops to ask).

## Object search

Before a result is proved, the loop searches for a counterexample, unless *How thorough* skips this step. A construction whose statement lists required properties (`- P1: …`, `- P2: …`) is searched for instead of proved, once you approve the specification. A search runs in rounds:

- **Workers.** In each round, parallel subagents each take a different direction: small cases, degenerate cases, adapting a known construction, repairing the best near-miss, trying to prove that no object exists, or one of your `test_case` ideas. Candidates go to `research/candidates/` with a verdict per property.
- **Shared board.** Workers share a short board of obstructions, the best near-misses, and the directions already tried. A summary stage turns each round's failures into obstructions.
- **Survivors.** A candidate that passes every check goes to an independent verifier. A verified counterexample waits for your confirmation. A verified construction is written into the result as `## Construction` and `## Proof` for your approval.
- **When nothing is found.** A counterexample search records what it covered and moves on to planning. A construction search that reaches its limit asks you for a new direction, or sets the result aside.

The loop does not repeat a search on its own. To ask for another one, have the agent run `search request <asset> [--rounds N]`.

## Parallel routes

With *Parallel routes and workers* enabled, the loop can prove a main result through several **routes** at once. A route proves the result from a few lemmas by a short reduction, and each lemma is then proved as an ordinary result.

- **Rounds.** The loop first asks you for routes of your own (except in autonomous mode), then plans up to *Routes per round* routes in parallel (`plan-routes`). The `merge-routes` stage merges lemmas that state the same thing and links a lemma to one it implies. With *Review route maps* on, you approve, drop, or add routes before work begins.
- **Order.** The loop works on the most promising step across all routes: a route's reduction first, then its lemmas, with shared lemmas first. The first route whose reduction holds and whose lemmas are settled proves the result, and the others are marked `superseded`.
- **When stuck.** A route fails when its reduction fails or a lemma is refuted. When every route has failed and the rounds are used up, the loop asks you for a direction.
- **Commands.** `route status`, `route request`, `route fork`, and `route drop`. Results → Routes in the dashboard shows every route and its lemmas.
- **Workers.** With *Results worked on at once* above 1, several stages for different results run in parallel, each in its own subagent.

## Your own proofs: intake and repair

To hand over your own results (a draft, partial results, or proofs to check), use `extract-research-nodes`. It extracts them as written and checks each proof independently, and `check summary` lists what passed, each gap found, and what has no proof. If you agree, `start --intake` lets the loop complete the work. It drafts `project.md` from your main results, fills each gap with a repair plan that keeps your argument, and proves what has no proof. Results → Repair shows each repaired proof next to your original. For a result already in the project, use `repair request <id>`. A failed repair restores your proof as you wrote it.

## Token usage

`research-loop usage`, and the Usage card on the dashboard's Activity page, show the tokens each run spent, by role, stage, and result. In Claude Code, a PreCompact hook tells the driver chat what to keep when it compacts its context.

## Studying the proofs: the teaching chat

The loop can prove results faster than you can read them. To study them at your own pace, open a second chat and enter `/teach` in Claude Code or `$teach` in Codex. You can also use **SEEK-MATH: Study Verified Results**, or *Walk me through it* on a result. The teacher explains only verified results: those that are approved or have a confirmed independent check.

- **Order.** `teach list` shows what is new to you or has changed since you studied it, ordered by dependency. The teacher first explains how the results fit together, then takes one result at a time.
- **Depth.** You choose the level: the statement, the key idea, the outline, the hard step, or line by line. The teacher's material includes the failed attempts and the verifier's verdict.
- **Remarks.** The teacher records useful explanations as remarks on the result, in `research/remarks/`. The loop adds remarks too, marked as unchecked. Remarks are notes only: nothing depends on them, and the loop never reads them.
- **Rewording a proof.** If you dislike how a proof is written, the teacher rewords it with you and proposes it with `teach revise`. The loop applies it between stages and always checks it independently. If confirmed, it replaces the old proof and comes back to you for approval. If rejected, the old proof and its approval are restored. The statement never changes.
- **Proof style.** Preferences for the whole project, such as "use we" or "number the constants", go to `research/style.md` with `teach style --add`. The file is shared, and new proofs follow it.
- **Doubts.** When you doubt a step, the teacher checks it with you and records the doubt as a risk idea on the result, where the loop finds it.
- **Limits.** Hooks prevent the teaching chat from driving the loop or editing project files.

For each verified result you can record one of three levels of understanding: *what it says*, *the key idea*, or *every step*. Set it in the teaching chat's popup, under **What you know of it** on a result in Results, or with `teach mark <id> --level … --interactive` in your own terminal. Agents cannot set it. It is stored in `research-local/understanding.json` and never shared. If the statement changes, the result shows as new to you again. If only the proof changes, your level drops to *what it says*. The status bar and the Overview show how many verified results are new to you.
