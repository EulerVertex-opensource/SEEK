/**
 * The researcher-facing vocabulary: every loop stage, park reason, node state,
 * urgency group and recurring button label the dashboard, the status bar and
 * the popups show. Files, loop state, the CLI and the agent keep the internal
 * names; only this module turns them into words. Pure, so the webview can
 * use it too.
 */
import { COMMITTED_TYPES } from './families';
import { WORDS } from './vocabulary';
import { evidenceWords } from './evidence';
import type { WorkflowChoice } from './families';
import { protocols } from './workflows';

/** What the loop is doing at the kernel's stages, as a phrase that follows "The agent is …" or stands alone. `{result}` is a node title. */
const STAGE_TEXT: Record<string, string> = {
  discuss_goals: 'agreeing on the goals with you',
  draft_project: 'writing up the goals',
  review_project: 'waiting for you to accept the goals',
  scaffold: `setting up the results to ${WORDS.establish}`,
  sources: 'reading your sources',
  select: 'choosing what to work on next',
  batch: 'working on several results side by side',
  waiting: 'stopped until you act',
  ready: 'done with every main result',
};

/** The kernel's stage phrases and those the workflows add (WorkflowCopy.stages); a variant `stage_mode` tells modes of one stage apart. */
function stageTexts(): Readonly<Record<string, string>> {
  return Object.assign({}, STAGE_TEXT, ...protocols().map((protocol) => protocol.copy?.stages ?? {}));
}

/** A stage as a lower-case phrase, e.g. "proving Key bound"; `mode` picks a variant of the stage (`search_construct`, say) when there is one. */
export function stageText(stage: string, result?: string, mode?: string): string {
  const texts = stageTexts();
  const key = mode && texts[`${stage}_${mode}`] ? `${stage}_${mode}` : stage;
  const template = texts[key] ?? 'working';
  return template.replace(' {result}', result ? ` ${result}` : '').replace('{result}', result ?? '');
}

export function capitalize(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** Why a result is set aside, as a short label (graph nodes) and as a clause after "set aside" (cards); a workflow labels its own reasons. */
export function parkLabel(reason: string): string {
  const added = protocols().map((protocol) => protocol.copy?.parkLabels?.[reason]).find(Boolean);
  if (added) return added;
  if (reason === 'researcher') return 'Set aside by you';
  if (reason === 'agent_gave_up') return 'Set aside by the agent';
  return 'Set aside';
}

export function parkClause(reason: string, failedPlans = 0): string {
  const added = protocols().map((protocol) => protocol.copy?.parkClauses?.[reason]).find(Boolean);
  if (added) return added;
  if (reason === 'researcher') return 'by you';
  if (reason === 'agent_gave_up') return 'by the agent, working on its own, after its attempts ran out';
  if (reason === 'three_failures') return failedPlans ? `after ${failedPlans} failed ${WORDS.evidence} attempt${failedPlans > 1 ? 's' : ''}` : `after repeated failed ${WORDS.evidence} attempts`;
  return reason ? `(${reason.replace(/_/g, ' ')})` : '';
}

/** The five states a result takes on the graph, plus retired ones. */
export type NodeProgress = 'done' | 'working' | 'needs_you' | 'stuck' | 'waiting' | 'stalled' | 'inactive';

export const PROGRESS_LABEL: Record<NodeProgress, string> = {
  done: 'Done', working: 'Agent working', needs_you: 'Needs you', stuck: 'Stuck', waiting: 'Waiting', stalled: 'Agent stopped', inactive: 'Retired',
};

/** Legend text for each state. */
export const PROGRESS_LEGEND: Array<{ state: NodeProgress; label: string }> = [
  { state: 'done', label: 'Done' },
  { state: 'working', label: 'Agent working' },
  { state: 'needs_you', label: 'Needs you' },
  { state: 'stuck', label: 'Stuck' },
  { state: 'waiting', label: 'Waiting on other results' },
];

/** Urgency groups of the Needs you list, replacing P0–P3. */
export const URGENCY_LABEL: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'Waiting on you now',
  1: 'Holds up a main result',
  2: 'Can wait',
  3: 'Before you finish',
  4: 'Housekeeping',
};

export const URGENCY_HINT: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'The loop or the agent cannot go on until you act.',
  1: 'A main result waits on this; other work continues.',
  2: 'Nothing is held up, but the paper or the research lags behind.',
  3: 'Research goes on without these, but the project counts as done only after you check them.',
  4: 'Tidying up; nothing depends on it.',
};

/** Results whose review is a review of their evidence; a tentative claim's review is of its statement. */
const COMMITTED: ReadonlySet<string> = new Set(COMMITTED_TYPES);

/** "Theorem", "Lemma", …; a node's type as a capitalized noun. */
export function kindLabel(type: string): string {
  return capitalize((type || 'result').replace(/_/g, ' '));
}

/** Whether a result of this type is reviewed by its evidence (a proof, in SEEK-MATH) rather than its statement alone. */
export function isCommittedType(type: string): boolean {
  return COMMITTED.has(type);
}

/** The words a workflow gives an approval kind it adds (WorkflowCopy.approvals). */
function addedApproval(kind: string) {
  return protocols().map((protocol) => protocol.copy?.approvals?.[kind]).find(Boolean);
}

/** Card title for an approval request about `title` (a node title); `choice` is the project's workflow choice, which names the evidence. */
export function approvalTitle(kind: string, title: string, type: string, library = false, choice?: WorkflowChoice): string {
  if (kind === 'project') return 'Accept the goals in project.md';
  if (kind === 'definition') return `Review the definition of ${title}`;
  const added = addedApproval(kind);
  if (added) return added.title(title);
  if (kind === 'citation') return `Check the citation for ${title}`;
  if (kind === 'package') return `Accept the imported package ${title}`;
  if (library) return `Accept the known result ${title}`;
  return isCommittedType(type) ? `Review the ${evidenceWords(type, choice).evidence} of ${title}` : `Review ${kindLabel(type).toLowerCase()} ${title}`;
}

/** The accept button for an approval request. */
export function acceptLabel(kind: string, type: string, choice?: WorkflowChoice): string {
  if (kind === 'project') return 'Accept the goals';
  if (kind === 'definition') return 'Accept definition';
  const added = addedApproval(kind);
  if (added) return added.accept;
  if (kind === 'citation') return 'The citation matches';
  if (kind === 'package') return 'Accept package';
  return isCommittedType(type) ? `Accept ${evidenceWords(type, choice).evidence}` : 'Accept';
}

/** The short node label while an approval waits, e.g. "Needs your review". */
export function needsLabel(kind: string | undefined): string {
  const added = kind ? addedApproval(kind) : undefined;
  if (added) return added.label;
  if (kind === 'citation') return 'Check citation';
  if (kind === 'package') return 'Accept package';
  if (kind === 'question') return 'Question for you';
  return 'Needs your review';
}

/** "Main Theorem", "Main Theorem and Sharpness", "A, B and 2 more". */
export function listTitles(titles: string[], max = 2): string {
  if (titles.length <= max) return titles.length === 2 ? `${titles[0]} and ${titles[1]}` : titles.join('');
  return `${titles.slice(0, max).join(', ')} and ${titles.length - max} more`;
}

export function plural(count: number, noun: string, pluralNoun = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : pluralNoun}`;
}

/** Minutes, hours or days since `then`, e.g. "42 min", "3 h". */
export function elapsed(then: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - then) / 60000));
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 36 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

/** The instruction the "continue" buttons copy for the chat. */
export const CONTINUE_PROMPT = 'Continue the research loop: run research-loop next and follow it.';

/** Tooltip of every button that copies an instruction for the agent chat. */
export const CHAT_BUTTON_HINT = 'Copies an instruction and opens the agent chat; paste it there.';

/** The two ways on from a set-aside result: the researcher's own idea, or back to the agent unchanged (unpark); a workflow words its own reasons. */
export function newIdeaLabel(reason: string): string {
  return protocols().map((protocol) => protocol.copy?.parkActions?.[reason]?.newIdea).find(Boolean) ?? 'Give the agent an idea';
}

export function keepTryingLabel(reason: string): string {
  return protocols().map((protocol) => protocol.copy?.parkActions?.[reason]?.keepTrying).find(Boolean) ?? 'Let the agent keep trying';
}

export const KEEP_TRYING_HINT = 'No new idea from you: it goes back in the agent’s queue, and the agent tries again on its own, knowing what failed before.';
