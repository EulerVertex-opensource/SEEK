/**
 * Names in the files on disk that predate the domain-general kernel: the kernel calls these things
 * by general names (a result's evidence, its evidence digest), but a project written by any version
 * stores them as below, so they never change. Each is written and read through this table only.
 */
export const STORED = {
  /** On a plan: the digest of the evidence it produced; on a library entry, of the evidence it carries. */
  evidenceDigest: 'proof_digest',
  /** On a plan: the digest of the evidence an independent check confirmed. */
  verifiedEvidenceDigest: 'verified_proof_digest',
  /** On a rewording plan: the digest of the evidence it replaced. */
  rewritesEvidenceDigest: 'rewrites_proof_digest',
  /** The evidence part of a frozen input, an understanding mark, a manuscript component, and a library entry. */
  evidencePart: 'proof',
  /** An understanding mark's state when the evidence changed since the researcher studied it. */
  evidenceChanged: 'proof_changed',
  /** A manuscript source's role when it presents what refutes a claim. */
  refutationRole: 'counterexample',
  /** A shared decision recording an independent check of evidence as written. */
  evidenceCheck: 'proof_check',
  /** The project layout (.research-assistant.json `layout`) that keeps the research beside the manuscript. */
  sharedLayout: 'overleaf-shared',
  /**
   * The manuscript capability's block of .research-assistant.json. The bibliography's place is
   * stored there (`projectRoot`, `bibliography`), so the kernel reads those two fields of it.
   */
  manuscriptBlock: 'latex',
} as const;

/** Names of schema 1 and earlier, read until `research-maintenance migrate` rewrites them. */
export const LEGACY = {
  /** The plan type before plans: a recorded proof. */
  planType: 'proof_record',
  /** An idea kind that was a plan. */
  planKind: 'proof_plan',
  /** The link block older versions wrote into idea bodies. */
  linkBlock: 'proof-ideas',
  /** The source kind before `original`. */
  sourceKind: 'self_proved',
  /** Skills earlier versions installed, which an install removes (executors/AgentProviders.ts RETIRED_SKILLS). */
  establishSkill: 'prove-asset',
  convertIdeasSkill: 'convert-proof-ideas',
  extractResultsSkill: 'extract-theorems',
  objectSearchSkill: 'falsify-asset',
} as const;
