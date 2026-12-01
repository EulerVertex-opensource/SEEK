# Concepts

The ideas behind SEEK: the research objects and their relations, what each state means, how results are reviewed, and who may do what. For file formats see [Research file formats](research-files.md), for running the loop see [The research loop](research-loop.md), and for the code see [Architecture](architecture.md).

## Research as engineering

A mathematical investigation rarely goes straight from a question to its answer. One approach reduces the problem to several lemmas, and another approach needs some of the same lemmas. An attempt fails and reveals a missing assumption, without settling whether the claim is true. A lemma is proved only under a stronger hypothesis, and the arguments that used it must be reconsidered. The work spreads over many sessions and several people, and each of them needs to know what is established, what was tried, and what is still open.

SEEK organizes this work as an *engineering pipeline* with two foundations:

- **A research ontology.** Research is split into units that may need to be referenced, examined, revised, or reused on their own. This is *research-object atomization*. Each unit is an object with its own identity, state, and history, connected to other objects by typed relations. Objects are split by their mathematical role, not by length: a proof is not cut into individual inference steps.
- **Research practices.** Rules for how the objects are developed and used: breaking a goal into targets, exploring several approaches, examining arguments, accepting results under the project's policy, and reconsidering dependent work after a revision.

### Statements are interfaces, proofs are implementations

A result's interface is its definitions, hypotheses, and conclusion, and a proof justifies that interface. Several attempts may target one statement, and a dependent argument uses the result without repeating its proof. This is what allows work to be divided: one collaborator can prove a lemma while another works on the main theorem assuming it. The open dependency stays visible, and the main theorem is not accepted until the lemma is.

The analogy has limits. Checking examples is not a proof. A dependency graph records the relations that were declared, not whether an argument is correct. Mathematical creativity, taste, and judgment remain with the researcher.

## Research objects

Every research object belongs to one of four families. The family fixes the object's lifecycle and the relations it may carry. The domain names the types inside each family; the names below are SEEK-MATH's.

| Family | What it is | SEEK-MATH types | Statuses |
| --- | --- | --- | --- |
| **Asset** | A stated claim, result, or construction | theorem, lemma, proposition, example, construction, conjecture | `draft`, `approved`, `deprecated`, `archived` |
| **Declaration** | What results rest on, which is agreed and never proved | definition, assumption, convention (`definition_kind`) | `draft`, `approved`, `deprecated`, `archived` |
| **Idea** | Unfinished thinking | approach, question, observation, test case, risk, conjecture (`idea_kind`) | `draft`, `resolved`, `refuted`, `obstructed`, `archived` (which ones depend on the kind) |
| **Plan** | One attempt at one target, with its outcome | plan | `pending`, `failed`, `succeeded`, `abandoned`, `superseded` |

A few asset types have a special role:

- A *conjecture* is believed but not committed to, and promoting it makes it a goal.
- An *example* with `refutes` is a counterexample to a claim.
- A *construction* whose statement lists required properties is a specification: the loop searches for an object that meets it instead of proving a statement.

Idea kinds have roles in the same way:

- An *approach* is the default kind. An approach shown not to work in general is `obstructed`.
- A *question* holds an open question that the researcher was not asked or did not answer.
- A *risk* holds a doubt about a result.
- A *conjecture* idea may become a conjecture asset.
- An *observation* that plans for several results rely on is promoted to a lemma. One found false is `refuted`.
- A *test case* is never resolved: each search records where it tried it.

The domain names the types and kinds, and which ones have these roles; the tables show SEEK-MATH's.

Records sit around the nodes. They are not research objects, but they hold what the work learned and decided:

| Record | What it holds |
| --- | --- |
| Project contract (`project.md`) | The main problem, scope and assumptions, intended contribution, and the required results |
| Search candidate and round | One object a search tried, with a verdict per property; the directions, obstructions, and limits of a round |
| Falsification check | A counterexample search that found nothing, with its coverage |
| Verdict | An independent check of one version of a proof, definition, or citation |
| Decision and handoff | The researcher's directions, and where a collaborator stopped |
| Approval | Acceptance of one content version, with who, when, and on what basis |
| Remark | A margin note on a result (intuition, why a step is needed); nothing depends on it |
| Writing brief, manuscript section | The purpose and selection of a section, and the prose that presents results |

## Relations

Only forward relations are stored; reverse relations (what uses a node, which plans target it) are derived.

| Relation | From → to | Meaning | What it does not mean |
| --- | --- | --- | --- |
| `depends_on` | asset → asset, declaration → declaration | A declared prerequisite of the argument or the definition | It does not verify that the argument is correct |
| `uses_definitions` | asset → declaration | The statement or argument relies on the concept as defined | A definition change can change what the result says |
| `target_asset` | plan → asset | The attempt seeks to establish that statement | Several attempts may target it with different outcomes |
| `inspired_by` | plan → idea | Where the approach came from | Inspiration is not a logical prerequisite |
| `adapts` | plan → result | The attempt follows that result's proof, with changes | Not a dependency: the adapted result's statement is not used |
| `refutes` | example → asset | The example is put forward as a witness against the claim | Its verification and review decide whether the refutation is accepted |
| `derived_from` | asset or declaration → library result | The project node was promoted from that known result | The project node is reviewed on its own |
| `serves` | conjecture → asset | The results the conjecture would unblock or strengthen, which rank it | It does not create a dependency |
| `related_assets` | idea → asset | The idea is about these results | It is not evidence for them |

A result can also cite a source (`source.kind: paper`, with an exact location). A citation still needs a check that the source supports the stated use.

## What states mean

A state records an object's standing in the project. It does not certify mathematical truth. The main rules:

| Event | Response | Reason |
| --- | --- | --- |
| An attempt fails | Record the obstruction and keep the target open | Failure is not refutation |
| A search finds no counterexample | Record the search and its coverage | A finite search proves nothing beyond its coverage |
| A construction's specification is approved | Search for an object that meets it | Approving the properties does not show that such an object exists |
| A search candidate passes the worker's own checks | Send it to an independent verifier | `survived` is not acceptance |
| A proof is replaced and the statement is unchanged | Check the new proof | Results that use the statement are not affected |
| A statement or definition changes | Return the dependent results to review, or mark them *needs re-check* | They may no longer hold |
| A verifier confirms a proof | Record the verdict for that version | A check can miss errors |
| A result is accepted | Bind the acceptance to that content | Acceptance does not establish truth |

A result can keep its approval while it carries a *needs re-check* mark, so its status alone does not show every open obligation. The loop's `ready` state means that the required results and their dependencies meet the approval conditions. It does not mean that the paper is finished.

## Review and checks

- **Approval.** Only the researcher, through the extension, writes approval records. Each record contains the digests of the approved content and statement, the base commit, and the extension version. A node marked approved without a record is reverted.
- **Independent checks.** A new agent that has not seen the plan checks a proof against its statement and the statements of its dependencies. Definitions and cited results are checked in the same way before an automatic approval. A verdict is bound to the inputs at the start of the check, so a check of an old version does not count.
- **Automatic acceptance.** The researcher can allow routine kinds of results to be approved without asking. Each is judged from its own file and check, and these approvals remain distinguishable from the researcher's own.

## Roles and authority

The *controller* is a software component, not an agent. It selects the next task, gives the agent the relevant context, checks the agent's report, and asks the researcher when a decision belongs to them. Mathematical judgments are made by the agents and the researcher.

Roles are kinds of work, not different AI systems. In SEEK-MATH, each role is a Claude Code or Codex session with its own instructions.

| Role | Contributes | Limit of what that establishes |
| --- | --- | --- |
| Searcher | Candidates or counterexamples | A finite search does not establish completeness |
| Prover | An argument or an obstruction for a fixed target | Does not silently change or accept the target |
| Verifier | A version-specific verdict with reasons | Examining is not accepting |
| Teacher | Explanations, and proposed rewordings of a proof | Understanding belongs to the researcher; a rewording needs review |

No role may accept a result, issue a check credential, record what the researcher understood, or write the shared records directly. A prover also may not change its target. These limits are enforced at three levels:

1. Every write through the controller is checked. This is the only guarantee.
2. Agent hooks block the writes they recognize in the tools they cover.
3. Other changes, such as edits by another program or by hand, are detected afterwards through digest checks.

An instruction in a skill is guidance, not an enforced rule.

## Teaching and understanding

The loop can prove results faster than anyone can read them. A separate teaching chat explains verified results one level at a time: the statement, the key idea, the outline, the hard step, and the full proof. What the researcher has understood is recorded for each version of a statement and proof. This record stays on the researcher's machine, and no agent can set it.

## Library and reuse

Known results enter a project's library with their statements, assumptions, definitions, and sources. A *research package* exported from a finished project is approved once, as a whole. A collection extracted from papers is checked one result at a time against its source. Library results are used without being proved again, but each use still requires that their hypotheses hold. See [Library and research packages](library.md).
