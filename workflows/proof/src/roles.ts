import { ALWAYS } from '@seek/kernel/roles/authority';
import type { RoleContract } from '@seek/kernel/roles/contracts';

/** The proof workflow's contributor roles (paper v11, Table 3) and the stages that assign them. */

declare module '@seek/kernel/roles/contracts' {
  interface RoleIds { searcher: true; prover: true; verifier: true }
}

export const PROOF_ROLES: readonly RoleContract[] = [
  { id: 'searcher', contribution: 'Candidates or counterexamples', boundary: 'Finite search does not establish completeness', stages: ['search', 'search_summary'], forbids: ALWAYS },
  { id: 'prover', contribution: 'Argument or obstruction for a fixed target', boundary: 'Does not silently alter or accept the target', stages: ['plan', 'execute'], forbids: [...ALWAYS, 'change-target'] },
  { id: 'verifier', contribution: 'Version-specific verdict and reasons', boundary: 'Examination is not acceptance', stages: ['verify_proof', 'verify_node', 'verify_counterexample', 'verify_construction'], forbids: ALWAYS },
];
