import type matter from 'gray-matter';
import { parseMarkdown } from '../protocol/frontmatter';
import { researchDigest } from '../protocol/digests';
import { projectSection, requiredAssetIds } from '../protocol/project';
import { isCited } from '../protocol/schema';
import type { AutoApprovePolicy, AutoApproveRule } from '../protocol/settings';
import type { NodeCheckTarget } from '../protocol/records';
import { isLiftableHold } from './versionBinding';

/**
 * Examination and acceptance (paper v11, §3.4 and App. B "Checking and Acceptance").
 *
 * A verification verdict and an approval are different records. Acceptance belongs to the
 * researcher or to an explicitly enabled rule; this module decides which enabled rule, if any,
 * may accept a queued request. It judges the target file itself, never the kind the agent asked
 * for, and every lookup goes through `AcceptanceFacts`, so the rules read as the paper states them.
 * The kernel's rules are here:
 *
 * - the project contract and an imported package need explicit opt-in;
 * - a sourced result or a Declaration is accepted by rule only after its independent check;
 * - a held node stays with the researcher unless the agent's re-check lifted a hold that a change
 *   underneath placed;
 * - a supporting result (a type no workflow establishes) by its own rule.
 *
 * A workflow's rules come around them (AcceptanceRules): the request kinds it adds, a node only it
 * judges before the sourced-result rules, and its targets and tentative claims after them (the
 * proof workflow's: a proof needs a succeeded plan or a confirmed check of this version).
 */

export interface AcceptanceRequest { kind: string; target: string; digest: string }

/** What the decision reads; the controller implements each from the project's files and state. */
export interface AcceptanceFacts {
  /** project.md, or '' when unreadable. */
  projectRaw(): Promise<string>;
  /** The imported package's lock digest, or undefined when it cannot be read. */
  packageDigest(alias: string): Promise<string | undefined>;
  /** Files of the imported package that no longer match its lock. */
  packageProblems(alias: string): Promise<string[]>;
  /** Where the node lives (project or library); undefined when it does not exist. */
  nodeFile(kind: 'asset' | 'definition', id: string): Promise<string | undefined>;
  /** A file's text, or '' when unreadable. */
  readFile(file: string): Promise<string>;
  isLibraryFile(file: string): boolean;
  /** The auto-mode hold on this node, if any. */
  hold(kind: 'asset' | 'definition', id: string): Promise<{ reason: string; at: string } | undefined>;
  /** Whether an agent's re-check since `heldAt` lifts a hold that a change underneath placed. */
  holdLifted(kind: 'asset' | 'definition', id: string, raw: string, data: Record<string, any>, file: string, heldAt: string): Promise<boolean>;
  /** The latest independent check of exactly this version confirmed it. */
  nodeChecked(node: NodeCheckTarget, raw: string): Promise<boolean>;
  paperIndexed(paperId: string): Promise<boolean>;
}

/** The node a request names, as the rules read it. */
export interface AcceptanceNode { kind: 'asset' | 'definition'; file: string; raw: string; parsed: matter.GrayMatterFile<string>; data: Record<string, any> }

/** A workflow's acceptance rules, with the policy and its own facts bound (Workflow.acceptance). */
export interface AcceptanceRules {
  /** Request kinds the workflow adds and judges whole (a route map, say). */
  kinds?: Readonly<Record<string, (request: AcceptanceRequest) => Promise<AcceptanceDecision>>>;
  /** Before the sourced-result rules: a node only this workflow judges. */
  early?(request: AcceptanceRequest, node: AcceptanceNode): Promise<AcceptanceDecision | undefined>;
  /** After them: the workflow's targets and tentative claims. */
  late?(request: AcceptanceRequest, node: AcceptanceNode): Promise<AcceptanceDecision | undefined>;
}

/** Several workflows' rules as one: the first that decides wins. */
export function combineRules(all: ReadonlyArray<AcceptanceRules | undefined>): AcceptanceRules {
  const rules = all.filter((item): item is AcceptanceRules => Boolean(item));
  const first = (phase: 'early' | 'late') => async (request: AcceptanceRequest, node: AcceptanceNode) => {
    for (const rule of rules) { const decision = await rule[phase]?.(request, node); if (decision) return decision; }
    return undefined;
  };
  return { kinds: Object.assign({}, ...rules.map((rule) => rule.kinds ?? {})), early: first('early'), late: first('late') };
}

/** The rule that accepts the request, or `heldBy` when a hold leaves it to the researcher; neither when no rule applies. */
export interface AcceptanceDecision { rule?: AutoApproveRule; heldBy?: string }

export async function autoAcceptanceRule(request: AcceptanceRequest, policy: AutoApprovePolicy, facts: AcceptanceFacts, rules: AcceptanceRules = {}): Promise<AcceptanceDecision> {
  const rule = (value: AutoApproveRule | undefined | false | '' | 0): AcceptanceDecision => (value ? { rule: value } : {});
  if (request.kind === 'project') {
    if (!policy.project) return {};
    const raw = await facts.projectRaw();
    return rule(raw && researchDigest(raw, 'project') === request.digest && requiredAssetIds(raw).length && projectSection(raw, 'Main Problem') ? 'project' : undefined);
  }
  if (request.kind === 'package') {
    // A package holds known results, which auto mode treats like citations; only an intact package of the requested version.
    if (!policy.citations) return {};
    const digest = await facts.packageDigest(request.target);
    return rule(digest !== undefined && digest === request.digest && !(await facts.packageProblems(request.target)).length ? 'citations' : undefined);
  }
  const whole = rules.kinds?.[request.kind];
  if (whole) return whole(request);
  const kind = request.kind === 'definition' ? 'definition' : 'asset';
  const file = await facts.nodeFile(kind, request.target);
  if (!file) return {};
  const raw = await facts.readFile(file);
  if (!raw || researchDigest(raw, kind) !== request.digest) return {};
  let parsed: matter.GrayMatterFile<string>;
  try { parsed = parseMarkdown(raw); } catch { return {}; }
  const data = parsed.data;
  if (data.status !== 'draft') return {};
  const hold = await facts.hold(kind, request.target);
  // Held because something it rests on changed: the agent's re-check against the current dependencies may lift it.
  if (hold && !(isLiftableHold(hold.reason) && await facts.holdLifted(kind, request.target, raw, data, file, hold.at))) return { heldBy: hold.reason };
  if (kind === 'definition') return rule(policy.definitions && await facts.nodeChecked({ id: request.target, mode: 'definition' }, raw) ? 'definitions' : undefined);
  const node: AcceptanceNode = { kind, file, raw, parsed, data };
  const early = await rules.early?.(request, node);
  if (early) return early;
  if (facts.isLibraryFile(file)) return rule(policy.citations && await facts.nodeChecked({ id: request.target, mode: 'citation' }, raw) ? 'citations' : undefined);
  if (isCited(data.source)) {
    const source = data.source as { paper_id?: unknown; location?: unknown };
    const indexed = typeof source.paper_id === 'string' && await facts.paperIndexed(source.paper_id);
    return rule(policy.citations && indexed && typeof source.location === 'string' && source.location.trim() && await facts.nodeChecked({ id: request.target, mode: 'citation' }, raw) ? 'citations' : undefined);
  }
  // A citation request for a result that cites nothing is not a citation.
  if (request.kind === 'citation') return {};
  const late = await rules.late?.(request, node);
  if (late) return late;
  return rule(policy.supporting ? 'supporting' : undefined);
}

