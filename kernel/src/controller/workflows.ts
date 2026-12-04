import { WORKFLOWS } from '@seek/workflows';
import { WORKFLOWS_OF_TYPE } from '@seek/domain';
import { workflowChoiceProblems, workflowOfType, type WorkflowChoice } from '../protocol/families';
import type { AutoApprovePolicy, LoopSettings } from '../protocol/settings';
import type { ApprovalRecord, NodeCheckTarget } from '../protocol/records';
import type { Controller } from './Controller';
import type { assetClosure } from './derive/ResearchContext';
import type { FileRule, StageSpec } from './stages/types';
import type { RoleContract } from '../roles/contracts';
import type { ApprovalKind, LoopQuestion, LoopStage, LoopState, QuestionKind, ReportOutcome } from './state';
import type { AssetInfo, Selection } from './support';
import type { DecisionExtra } from '../store/ResearchRecords';
import type { AcceptanceRules } from '../contracts/acceptance';

/** A dependency closure: results in dependency order, the IDs missing, and a cycle if there is one. */
export type Closure = ReturnType<typeof assetClosure>;

/**
 * What one selection pass shares with the workflows (taskSelection.ts): the project's nodes and
 * goals, the targets in dependency order, and the results settled so far, which grows as the
 * pass visits them.
 */
export interface SelectionContext {
  state: LoopState;
  assets: Map<string, AssetInfo>;
  definitions: Map<string, AssetInfo>;
  approvals: ApprovalRecord[];
  required: string[];
  /** Every target in scope, in dependency order; `base` is the goals' own closure. */
  order: string[];
  base: string[];
  /** Results already taken by another worker of a batch. */
  skip: ReadonlySet<string>;
  /** Results settled so far in this pass: approved, taken from a source, or waiting for the researcher's review. */
  settled: Set<string>;
  /** What each result needs next, in the order met; the first in dependency order is chosen. */
  work: Map<string, Selection>;
  offer(id: string, selection: Selection): void;
  /** Whether a result waits on a definition the researcher has not agreed on yet. */
  waitsOnDefinition(id: string): boolean;
  settings: LoopSettings;
}

/** One workflow's part of a selection pass, made fresh for each pass (Workflow.selector). */
export interface WorkflowSelector {
  /** A target of this workflow that is not settled: offer its next step, settle it, or pass; a selection returned ends the pass with it. */
  visit(id: string, asset: AssetInfo): Promise<Selection | void>;
  /** A target of this workflow already approved with a matching record (a re-check, say). */
  settledVisit?(id: string, asset: AssetInfo): Promise<void>;
  /** The step this workflow chooses among its offers; default the first in dependency order. `reselect`: files changed on the way, so the pass runs again. */
  choose?(): Promise<Selection | 'reselect' | undefined>;
  /** Nothing on the way to the goals is actionable: work of this workflow's own, if the researcher allows it. */
  idle?(): Promise<Selection | undefined>;
  /** Whether something this workflow tracks keeps the project from being ready. */
  holdsReady?(): boolean;
}

/**
 * A workflow (paper: the way a kind of result is developed, examined, and accepted), as one
 * workflow package (seek.kind `workflow`, e.g. @seek/proof) gives it to the kernel: the controller
 * sections, stages, roles, and approval and question kinds it brings, then the decisions the
 * kernel's loop leaves to it. Its sections are installed on the Controller exactly like the
 * kernel's own and its stages registered with the kernel's; every hook runs on the controller
 * (`this`), and a hook left out means the workflow adds nothing there. The profile fills the
 * `@seek/workflows` slot at build time; nothing is loaded at run time, and the kernel reaches a
 * workflow only through what it gives here.
 */
export interface Workflow {
  /** The name the domain's binding table uses, e.g. `proof`. */
  readonly name: string;
  /** Section classes whose methods are installed on the Controller. */
  readonly sections: ReadonlyArray<{ prototype: object; name: string }>;
  /** The stages this workflow runs, each with what it declares. */
  readonly stages: Partial<Record<LoopStage, StageSpec>>;
  /** The report outcomes its stages take beside the kernel's (complete, none, question). */
  readonly outcomes?: readonly ReportOutcome[];
  /** Rules for the files this workflow's records live in, applied in every stage (stageReports.ts). */
  readonly fileRules?: readonly FileRule[];
  /** The contributor roles of this workflow (roles/contracts.ts). */
  readonly roles?: readonly RoleContract[];
  /** How the loop digests, grants, and refuses each approval kind this workflow adds (questions.ts). */
  readonly approvals?: Partial<Record<ApprovalKind, ApprovalKindSpec>>;
  /** How the loop moves on when the researcher answers a question kind this workflow adds (questions.ts). */
  readonly questions?: Partial<Record<QuestionKind, QuestionKindSpec>>;
  /** The report outcome that says a stage established its result, e.g. `proved`. */
  readonly establishedOutcome?: ReportOutcome;
  /** What spends one attempt of an autonomous run, said to the agent, e.g. `an executed plan or a search round is one`. */
  readonly attempt?: string;
  /** Widen the targets in scope beyond the goals' closure (the lemmas of open routes, say). */
  scope?(this: Controller, roots: string[], base: Closure, assets: Map<string, AssetInfo>): Promise<Closure>;
  /** What results rest on beside their depends_on (the lemmas of a result's open routes, say), by result. */
  restsOn?(this: Controller, assets: Map<string, AssetInfo>): Promise<Map<string, string[]>>;
  /** A goal this workflow cannot pursue as it stands: the project stage that fixes it. */
  goals?(this: Controller, base: string[], assets: Map<string, AssetInfo>): Promise<Selection | undefined>;
  /** This workflow's part of a selection pass. */
  selector(this: Controller, context: SelectionContext): Promise<WorkflowSelector>;
  /** A check that goes before the selection chosen, when the work it would start rests on what the check covers. */
  preempt?(this: Controller, selection: Selection): Promise<Selection | undefined>;
  /** An autonomous exploration this workflow starts by giving draft_project a researcher input of this kind (taking up a conjecture as a goal, say). */
  readonly exploration?: {
    readonly inputKind: string;
    /** What editing project.md does, said after "edit only project.md", e.g. `the promote command retypes the conjecture`. */
    readonly edits?: string;
    /** What the run found when the agent reports none, after "it found", e.g. `no conjecture worth taking up`. */
    readonly nothing: string;
    /** What the agent should have done when it added no goal, e.g. `take up a conjecture (... conjecture promote ...)`. */
    readonly unchanged: string;
  };
  /** A problem with the goals as project.md states them, in their dependency order (a goal resting on a tentative claim, say). */
  goalsProblem?(order: string[], assets: Map<string, AssetInfo>): string | undefined;
  /** What the scaffold stage tells the agent about writing this workflow's results, after the kernel's rules for a statement. */
  readonly scaffoldNote?: string;
  /** A note `next` puts before the instruction (an intake that just closed, say). */
  notes?(this: Controller): Promise<string | undefined>;
  /** What `next` adds to the instruction when every goal is done. */
  atReady?(this: Controller): Promise<string | undefined>;
  /** An autonomous run has nothing else to do (`waiting`, with why) or every goal is done: work of its own; whether it started any. */
  whenIdle?(this: Controller, run: AutonomousRun, waiting?: string): Promise<boolean>;
  /** Fields of the current stage `next --json` and `status` report beside the kernel's. */
  brief?(state: LoopState, where: 'next' | 'status'): Record<string, unknown>;
  /** A revised version of a target's evidence (a rewording from the teaching chat): start its independent check. */
  checkRevision?(this: Controller, assetId: string, planId: string): Promise<void>;
  /** Park reasons this workflow keeps in local state only, never as a shared decision (a candidate counterexample waiting, say). */
  readonly localParkReasons?: readonly string[];
  /** One-time export of what older versions kept only in state.json: what it wrote, as `kind:id`. */
  migrate?(this: Controller): Promise<string[]>;
  /** A direction for a target is being recorded: the counts it restarts beside the failed plans (rounds of routes, say). */
  direction?(this: Controller, target: string, extra: DecisionExtra): Promise<DecisionExtra>;
  /** A stage extracted research files: anything this workflow does with them (an independent check, say). */
  extracted?(this: Controller, added: string[]): Promise<void>;
  /** Independent checks of nodes, which acceptance and holds rely on. */
  nodeChecks?: NodeChecks;
  /** This workflow's acceptance rules with the policy bound (contracts/acceptance.ts). */
  acceptance?(this: Controller, policy: AutoApprovePolicy): AcceptanceRules;
  /** What a queued approval says about the latest independent check of the version it names. */
  approvalNote?(this: Controller, kind: ApprovalKind, target: string): Promise<string>;
  /** After a held request was approved by an enabled rule: what the workflow clears with it. */
  afterAutoApproval?(this: Controller, kind: 'asset' | 'definition', target: string): Promise<void>;
  /** A target stuck after its failed attempts (questions.ts, autonomy.ts). */
  stuck?: StuckTargets;
  /** What was approved on an independent agent's check alone in a run, from its events, by group (shown when the run is summed up). */
  checkedAlone?(events: Array<Record<string, unknown>>): Record<string, string[]>;
  /** What an autonomous run's handover adds: to the attempts line, to the handoff, and to what the agent tells the researcher. */
  handover?(this: Controller, run: AutonomousRun): Promise<{ spent: string; handoff: string; tell: string }>;
  /** Options an autonomous reassessment of the goals offers beside the kernel's (a) and (b), and notes after them. */
  reassessment?(this: Controller, context: { blockers: string[]; setAside: string[]; assets: Map<string, AssetInfo> }): Promise<{ options: string[]; notes: string[] }>;
}

export type AutonomousRun = NonNullable<LoopState['autonomy']>;

/** Independent checks of nodes (definitions, cited results, proofs as written). */
export interface NodeChecks {
  /** The latest independent check of exactly this version confirmed it. */
  checked(this: Controller, node: NodeCheckTarget, raw: string, after?: string): Promise<boolean>;
  /** Whether an agent's re-check since `heldAt` lifts a hold that a change underneath placed. */
  holdLifted(this: Controller, kind: 'asset' | 'definition', id: string, raw: string, data: Record<string, any>, file: string, policy: AutoApprovePolicy, heldAt: string): Promise<boolean>;
}

/** A stuck target's direction from the researcher or the agent (questions.ts, autonomy.ts). */
export interface StuckTargets {
  /** What the direction's decision record carries beside the failed plans so far (where a search stood, say). */
  record(this: Controller, assetId: string): Promise<Record<string, unknown>>;
  /** Move the loop to the target's next step after a direction: a new plan, or selection (a search, or routes). */
  resume(this: Controller, assetId: string): Promise<void>;
  /** The park reason when no direction came. */
  parkReason(this: Controller, assetId: string): Promise<string>;
  /** What a new allotment of attempts is called for the target, e.g. `proof attempt(s)`. */
  attempts(this: Controller, assetId: string): Promise<string>;
  /** What the agent reads before it decides alone, e.g. `its failed plans and search board (...)`; default its failed plans. */
  review?(this: Controller, assetId: string): string;
}

/** How the loop handles one approval kind a workflow adds. */
export interface ApprovalKindSpec {
  /** The request is about an asset (its target names one): approving that asset settles it too. */
  ofAsset?: boolean;
  /** The digest the request names; default the target node's approval digest. */
  digest?(this: Controller, target: string): Promise<string>;
  /** Grant it. */
  approve(this: Controller, target: string, source: string): Promise<void>;
  /** Refuse it with the researcher's words; default: changes requested on the target, which the loop chooses again. */
  reject?(this: Controller, target: string, text: string, source: string): Promise<void>;
  /** Whether it is approved as things stand; default: the target node is approved with a matching record. */
  isApproved?(this: Controller, target: string): Promise<boolean>;
}

/** How the loop moves on when the researcher answers one question kind a workflow adds. */
export interface QuestionKindSpec {
  /** Move the loop on from the answer; false leaves the question to the kernel's handling of any other question. */
  answer(this: Controller, question: LoopQuestion, decision: 'answer' | 'skip', text: string): Promise<boolean | void>;
  /** In an autonomous run the researcher is not asked: what the agent is told instead. */
  decideAlone?(this: Controller, prompt: string, assetId?: string): Promise<string>;
}

/**
 * The registry: the profile's workflows, the approval and question kinds they add, and the
 * binding of the domain's types to them. A profile that does not include the default workflow of
 * each type its domain binds is refused here, when the controller is assembled; a project may
 * choose another workflow the domain allows and the profile includes (workflowChoice).
 */

function unique<T>(entries: Array<[string, string, T]>, what: string): Map<string, T> {
  const found = new Map<string, T>();
  const owner = new Map<string, string>();
  for (const [name, from, value] of entries) {
    if (owner.has(name)) throw new Error(`${what} ${name} is registered twice (${owner.get(name)} and ${from}).`);
    owner.set(name, from); found.set(name, value);
  }
  return found;
}

interface Registry {
  workflows: readonly Workflow[];
  byName: Map<string, Workflow>;
  approvals: ReadonlyMap<string, ApprovalKindSpec>;
  questions: ReadonlyMap<string, QuestionKindSpec>;
}

/** Assembled on first use, like the stage registry (controller/stages): the workflows may still be loading when this module does. */
let assembled: Registry | undefined;

function registry(): Registry {
  if (assembled) return assembled;
  const workflows = [...unique(WORKFLOWS.map((workflow): [string, string, Workflow] => [workflow.name, workflow.name, workflow]), 'Workflow').values()];
  const byName = new Map(workflows.map((workflow) => [workflow.name, workflow]));
  const unbound = Object.entries(WORKFLOWS_OF_TYPE as Readonly<Record<string, readonly string[]>>).map(([type, names]): [string, string] => [type, names[0]]).filter(([, name]) => name && !byName.has(name));
  if (unbound.length) throw new Error(`This profile does not include ${unbound.map(([type, name]) => `the ${name} workflow (for ${type})`).join(', ')}.`);
  const approvals = unique(WORKFLOWS.flatMap((workflow) => Object.entries(workflow.approvals ?? {}).map(([kind, spec]): [string, string, ApprovalKindSpec] => [kind, workflow.name, spec!])), 'Approval kind');
  const questions = unique(WORKFLOWS.flatMap((workflow) => Object.entries(workflow.questions ?? {}).map(([kind, spec]): [string, string, QuestionKindSpec] => [kind, workflow.name, spec!])), 'Question kind');
  return (assembled = { workflows, byName, approvals, questions });
}

/** Every workflow the profile runs, in profile order. */
export function workflows(): readonly Workflow[] { return registry().workflows; }

/** The workflow an Asset type goes through, by the project's choice (workflowChoice) or the domain's default; undefined for a type the researcher reviews alone. */
export function workflowOf(type: unknown, choice?: WorkflowChoice): Workflow | undefined {
  const name = workflowOfType(type, choice);
  return name ? registry().byName.get(name) : undefined;
}

/**
 * A project's workflow choice (`workflows` in .research-assistant.json), checked against the domain
 * and the profile: a choice the domain does not allow, or of a workflow this profile does not
 * include, is an error the researcher sees rather than a silent default.
 */
export function workflowChoice(raw: unknown): WorkflowChoice {
  const problems = workflowChoiceProblems(raw);
  const choice = (problems.length ? {} : raw ?? {}) as WorkflowChoice;
  for (const [type, name] of Object.entries(choice)) if (!registry().byName.has(name)) problems.push(`workflows.${type}: this profile does not include the ${name} workflow.`);
  if (problems.length) throw new Error(`.research-assistant.json: ${problems.join(' ')}`);
  return choice;
}

/** How the loop handles an approval kind a workflow added; undefined for the kernel's own kinds. */
export function approvalKind(kind: string): ApprovalKindSpec | undefined { return registry().approvals.get(kind); }

/** How an answer to a question kind a workflow added moves the loop; undefined for the kernel's own kinds. */
export function questionKind(kind: string): QuestionKindSpec | undefined { return registry().questions.get(kind); }

/** The independent checks of nodes, from the workflow that provides them; none means no node is ever checked, so none is accepted on a check. */
export function nodeChecks(): NodeChecks | undefined {
  const providers = registry().workflows.filter((workflow) => workflow.nodeChecks);
  if (providers.length > 1) throw new Error(`Independent checks of nodes are provided twice (${providers.map((workflow) => workflow.name).join(' and ')}).`);
  return providers[0]?.nodeChecks;
}

/** The report outcomes that say a stage established its result (Workflow.establishedOutcome). */
export function establishedOutcomes(): ReadonlySet<string> { return new Set(registry().workflows.map((workflow) => workflow.establishedOutcome).filter((outcome): outcome is NonNullable<typeof outcome> => Boolean(outcome)) as string[]); }

/** Assemble the registry now, so a profile that cannot run is refused when the controller is assembled rather than at its first step. */
export function assembleWorkflows(): void { registry(); }
