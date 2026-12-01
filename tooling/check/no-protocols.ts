// The `@seek/protocols` slot with nothing in it, for the kernel-only typecheck
// (tooling/check/kernel.tsconfig.json): the kernel's protocol must compile without any workflow.
import type { WorkflowProtocol } from '../../kernel/src/protocol/workflows';

export const PROTOCOLS: readonly WorkflowProtocol[] = [];
