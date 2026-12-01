// The `@seek/workflows` slot with nothing in it, for the kernel-only typecheck
// (tooling/check/kernel.tsconfig.json): the kernel must compile without any workflow.
import type { Workflow } from '../../kernel/src/controller/workflows';

export const WORKFLOWS: readonly Workflow[] = [];
