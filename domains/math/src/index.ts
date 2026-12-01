import type { DeclarationKind, DomainModule, DomainWords, IdeaKindSpec } from '@seek/kernel/protocol/domain';

/**
 * SEEK-MATH: the mathematical object types within the kernel's four families (paper v11,
 * Tables 1 and 3), the workflow each goes through, and the words the loop uses for them. The
 * kernel reads these through the `@seek/domain` slot that a profile fills.
 */

export const DOMAIN_ID = 'math';
export const PRODUCT_NAME = 'SEEK-MATH';

/** The Markdown body a new research object of each type starts from. */
export { nodeTemplate } from './templates';

/** Asset types: a stated claim, result, or construction. A type does not imply that the claim is proved. */
/** Schema 3 retired `remark`: assumptions and conventions are definitions, explanations are remarks (protocol/remarks.ts). */
export const ASSET_TYPE_LIST = ['theorem', 'lemma', 'proposition', 'example', 'construction', 'conjecture'] as const;
/** Asset types the loop falsifies and proves; examples are not proved. */
export const TARGET_TYPE_LIST = ['theorem', 'lemma', 'proposition', 'construction'] as const;
/**
 * A conjecture is a precise statement the project believes but has not committed to prove: it
 * lies outside the required results, the loop searches it for counterexamples but never plans a
 * proof, and it may be stated in the paper. Promotion retypes it to one of these and makes it a
 * goal; demotion turns a draft result that no goal needs any more back into a conjecture.
 */
export const TENTATIVE_TYPE = 'conjecture';
export const COMMITTED_TYPES = ['theorem', 'lemma', 'proposition'] as const;
/** A counterexample is an example that refutes a claim. */
export const REFUTING_TYPE = 'example';
/** An observation that keeps recurring is promoted to a lemma (or a proposition). */
export const AUXILIARY_TYPES = ['lemma', 'proposition'] as const;
/** Every result, conjecture, and counterexample goes through the proof workflow. */
export const WORKFLOWS_OF_TYPE = { theorem: ['proof'], lemma: ['proof'], proposition: ['proof'], construction: ['proof'], conjecture: ['proof'], example: ['proof'] } as const;
/** A construction is searched for against the properties its statement lists. */
export const WORKFLOW_OPTIONS = { proof: { constructionType: 'construction', testCaseIdeaKind: 'test_case' } } as const;

/**
 * What a definition node fixes. All three are agreed on, never proved, and the results that rely
 * on one list it in `uses_definitions`, so a change makes them stale. `definition` introduces a
 * concept or notation; `assumption` is a hypothesis results take for granted in part of the
 * project ("from here on, $\Omega$ is bounded"); `convention` fixes notation or a normalization
 * without mathematical content. Assumptions for the whole project stay in project.md.
 */
export const DECLARATION_KINDS = [
  { kind: 'definition', title: 'Definition', hint: 'A concept or notation results use.' },
  { kind: 'assumption', title: 'Assumption', hint: 'A hypothesis results in part of the project take for granted; project-wide ones belong in project.md.' },
  { kind: 'convention', title: 'Convention', hint: 'Notation or a normalization, with no mathematical content.' },
] as const satisfies readonly DeclarationKind[];

/**
 * What an idea is for, so context retrieval can tell a question from an approach. Approaches and
 * observations are reused across results, so being used changes nothing about them; an
 * observation that keeps recurring is promoted to a lemma (`resolved` by it). A test case is tried
 * per result (the search records say where), so it is only open or dropped. `conjecture`: a
 * statement believed true but not yet precise or checked; the loop may turn it into a conjecture asset.
 */
export const IDEA_KINDS = [
  { kind: 'approach', statuses: ['draft', 'resolved', 'obstructed', 'archived'], reusable: true },
  { kind: 'question', statuses: ['draft', 'resolved', 'archived'] },
  { kind: 'observation', statuses: ['draft', 'resolved', 'refuted', 'archived'], reusable: true },
  { kind: 'test_case', statuses: ['draft', 'archived'] },
  { kind: 'risk', statuses: ['draft', 'resolved', 'archived'] },
  { kind: 'conjecture', statuses: ['draft', 'resolved', 'archived'] },
] as const satisfies readonly IdeaKindSpec[];
type IdeaKindName = (typeof IDEA_KINDS)[number]['kind'];
/** The kinds the loop gives a role: a conjecture idea may become a conjecture; an approach is the default; a recurring observation is promoted to a lemma. */
export const TENTATIVE_IDEA_KIND = 'conjecture' satisfies IdeaKindName;
export const DEFAULT_IDEA_KIND = 'approach' satisfies IdeaKindName;
export const QUESTION_IDEA_KIND = 'question' satisfies IdeaKindName;
export const DOUBT_IDEA_KIND = 'risk' satisfies IdeaKindName;
export const PROMOTED_IDEA_KIND = 'observation' satisfies IdeaKindName;

export const WORDS = {
  researcher: 'mathematician',
  subject: 'mathematics',
  subjective: 'mathematical',
  evidence: 'proof',
  establish: 'prove',
  establishing: 'proving',
  established: 'proved',
  refutation: 'counterexample',
  approach: 'route',
  resultNouns: ['theorem', 'lemma', 'proposition', 'corollary'],
  paperImportSkill: 'import-math-paper',
  extractionSkill: 'extract-research-nodes',
  notationSkill: 'check-notation',
} as const satisfies DomainWords;

/** Compile-time check that this module fills the kernel's domain slot completely. */
export type Conformance = DomainModule<typeof import('./index')>;
