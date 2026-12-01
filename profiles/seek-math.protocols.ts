// The `@seek/protocols` slot of the seek-math profile, in profile order.
// Generated from profiles/seek-math.json by tooling/build/build.cjs; do not edit.
import { proofProtocol } from '@seek/proof/protocol';
import type { WorkflowProtocol } from '@seek/kernel/protocol/workflows';

export const PROTOCOLS: readonly WorkflowProtocol[] = [proofProtocol];
