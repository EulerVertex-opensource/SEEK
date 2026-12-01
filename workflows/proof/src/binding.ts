import { TARGET_TYPES, workflowOfType, type WorkflowChoice } from '@seek/kernel/protocol/families';

/** This workflow's name, as the domain binds types to it (WORKFLOWS_OF_TYPE). */
export const PROOF_WORKFLOW = 'proof';

/**
 * Whether this workflow establishes Assets of this type: a target type that the project's choice,
 * else the domain's default, binds to proof. A target another workflow establishes is not this one's.
 */
export function isProofTarget(type: unknown, choice?: WorkflowChoice): boolean {
  return typeof type === 'string' && TARGET_TYPES.has(type) && workflowOfType(type, choice) === PROOF_WORKFLOW;
}
