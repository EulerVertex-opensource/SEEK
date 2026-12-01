import type matter from 'gray-matter';
import { parseMarkdown } from '@seek/kernel/protocol/frontmatter';
import { evidenceDigest, statementDigest } from '@seek/kernel/protocol/digests';
import { REFUTING_TYPE, TENTATIVE_TYPE, workflowOption, type WorkflowChoice } from '@seek/kernel/protocol/families';
import { isProofTarget } from './binding';
import { hasSection, sectionContent, statementPart, verdictOutcome } from '@seek/kernel/protocol/sections';
import { specProperties } from './protocol/search';
import type { AutoApprovePolicy, AutoApproveRule } from '@seek/kernel/protocol/settings';
import type { NodeCheckTarget } from '@seek/kernel/protocol/records';
import { sameDigests } from '@seek/kernel/contracts/versionBinding';
import { autoAcceptanceRule as kernelAcceptanceRule, type AcceptanceDecision, type AcceptanceFacts, type AcceptanceRequest, type AcceptanceRules } from '@seek/kernel/contracts/acceptance';

/**
 * The proof workflow's acceptance rules (paper v11, App. B "Checking and Acceptance"), around the
 * kernel's (kernel contracts/acceptance.ts):
 *
 * - an ordinary proof needs a succeeded Plan that produced exactly this proof of exactly this
 *   statement over unchanged dependency statements, or a confirmed independent check of this
 *   version; with agent checking, the Plan's proof must also be confirmed; prerequisite Assets and
 *   the Declarations the proof uses must be approved; researcher proof checking disables automatic
 *   proof acceptance;
 * - a construction search has its own branch: its verified construction, an unchanged proof, and
 *   approved prerequisites (this branch does not compare earlier dependency statements);
 * - a conjecture is an agreed statement, accepted only once a counterexample search found nothing;
 * - a counterexample, a construction specification, and a route map need explicit opt-in.
 */

/** The domain's type of a construction, searched for against the properties its statement lists. */
export const CONSTRUCTION_TYPE = workflowOption('proof', 'constructionType');

/** What the proof workflow's rules read beside the kernel's facts. */
export interface ProofAcceptanceFacts extends AcceptanceFacts {
  /** The digest of a result's route map as its routes stand now. */
  routeMapDigest(target: string): Promise<string>;
  /** The asset file a specification covers, or ''. */
  assetRaw(id: string): Promise<string>;
  /** A counterexample search of this statement found nothing. */
  falsified(id: string, raw: string): Promise<boolean>;
  refuteSearch(): Promise<string>;
  /** Whether a written proof is vouched for (see proofVouched and constructionVouched). */
  proofVouched(id: string, raw: string, parsed: matter.GrayMatterFile<string>): Promise<boolean>;
  /** The project's choice of workflow per type; without it, the domain's defaults. */
  workflowChoice?(): Promise<WorkflowChoice>;
}

const rule = (value: AutoApproveRule | undefined | false | '' | 0): AcceptanceDecision => (value ? { rule: value } : {});

/** The proof workflow's rules with the policy and facts bound. */
export function proofAcceptanceRules(policy: AutoApprovePolicy, facts: Pick<ProofAcceptanceFacts, 'routeMapDigest' | 'assetRaw' | 'falsified' | 'refuteSearch' | 'proofVouched' | 'workflowChoice'>): AcceptanceRules {
  return {
    kinds: {
      // Judged from the routes as they stand: only the map version the request names.
      routes: async (request) => (policy.routes ? rule(request.digest === await facts.routeMapDigest(request.target) ? 'routes' : undefined) : {}),
      specification: async (request) => {
        if (!policy.specifications) return {};
        const raw = await facts.assetRaw(request.target);
        return rule(raw && statementDigest(raw) === request.digest && isConstructionSpec(raw) ? 'specifications' : undefined);
      },
    },
    async early(request, { parsed, data }) {
      if (data.type === REFUTING_TYPE && typeof data.refutes === 'string') {
        if (request.kind !== 'counterexample' || !policy.counterexamples) return {};
        // Only the verdict's leading word decides; its explanation may say "rejection" or "not confirmed" of other things.
        return rule(verdictOutcome(sectionContent(parsed.content, 'Verdict')) === 'confirmed' ? 'counterexamples' : undefined);
      }
      return request.kind === 'counterexample' ? {} : undefined;
    },
    async late(request, { raw, parsed, data }) {
      if (data.type === TENTATIVE_TYPE) {
        // An agreed statement, not a proof: only once a counterexample search found nothing, unless the researcher turned that search off.
        if (!policy.conjectures) return {};
        const searched = await facts.falsified(request.target, raw);
        return rule(searched || (await facts.refuteSearch()) !== 'all' ? 'conjectures' : undefined);
      }
      if (!isProofTarget(data.type, await facts.workflowChoice?.())) return undefined;
      if (!policy.proofs) return {};
      return rule(await facts.proofVouched(request.target, raw, parsed) ? 'proofs' : undefined);
    },
  };
}

/** The kernel's acceptance rules with the proof workflow's around them. */
export function autoAcceptanceRule(request: AcceptanceRequest, policy: AutoApprovePolicy, facts: ProofAcceptanceFacts): Promise<AcceptanceDecision> {
  return kernelAcceptanceRule(request, policy, facts, proofAcceptanceRules(policy, facts));
}

/** What vouching for a proof reads. */
export interface ProofFacts {
  verifyProofs(): Promise<string>;
  /** Statement digests of the asset's dependencies and definitions; undefined when one is missing. */
  dependencyDigests(data: Record<string, any>): Promise<Record<string, string> | undefined>;
  /** The succeeded plans that produced exactly this proof of exactly this statement. */
  vouchingPlans(assetId: string, raw: string): Promise<Array<{ data: Record<string, any> }>>;
  nodeChecked(node: NodeCheckTarget, raw: string): Promise<boolean>;
  /** Every Asset in depends_on and every Declaration in uses_definitions is approved in its current version. */
  dependenciesApproved(data: Record<string, any>): Promise<boolean>;
}

/**
 * A proof qualifies for auto approval only when a succeeded plan produced exactly this proof of
 * exactly this statement, over dependencies whose statements have not changed since, and every
 * dependency is approved; and, per the researcher's setting, an independent verification confirmed
 * it (or never, when the researcher verifies every proof). A proof no plan of the loop wrote (the
 * researcher's manuscript, say) qualifies when checked independently as written.
 */
export async function proofVouched(input: { assetId: string; raw: string; parsed: matter.GrayMatterFile<string>; changesRequested: boolean }, facts: ProofFacts): Promise<boolean> {
  const { assetId, raw, parsed } = input;
  if (!sectionContent(parsed.content, 'Proof') || input.changesRequested) return false;
  const verifyProofs = await facts.verifyProofs();
  if (verifyProofs === 'researcher') return false;
  const dependencies = await facts.dependencyDigests(parsed.data);
  if (!dependencies) return false;
  const proof = evidenceDigest(raw);
  const vouched = (await facts.vouchingPlans(assetId, raw)).some((plan) => sameDigests(plan.data.dependency_digests, dependencies)
    && (verifyProofs !== 'agent' || plan.data.verified_proof_digest === proof))
    || await facts.nodeChecked({ id: assetId, mode: 'proof' }, raw);
  if (!vouched) return false;
  return facts.dependenciesApproved(parsed.data);
}

/** A proof a search construction wrote, after its independent check, and unchanged since. */
export async function constructionVouched(input: { raw: string; parsed: matter.GrayMatterFile<string>; changesRequested: boolean; constructionProof?: string }, facts: Pick<ProofFacts, 'verifyProofs' | 'dependenciesApproved'>): Promise<boolean> {
  if (!sectionContent(input.parsed.content, 'Proof') || input.changesRequested || input.constructionProof !== evidenceDigest(input.raw)) return false;
  if ((await facts.verifyProofs()) === 'researcher') return false;
  return facts.dependenciesApproved(input.parsed.data);
}

/** A construction to search for: it lists required properties (`- P1: ...`) and no construction has been written yet. */
export function isConstructionSpec(raw: string): boolean {
  let parsed: { data: Record<string, any>; content: string };
  try { parsed = parseMarkdown(raw); } catch { return false; }
  return parsed.data.type === CONSTRUCTION_TYPE && parsed.data.status === 'draft' && !hasSection(parsed.content, 'Construction') && specProperties(statementPart(parsed.content)).length > 0;
}
