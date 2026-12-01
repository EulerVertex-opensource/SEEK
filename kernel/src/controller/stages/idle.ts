import { LOOP_COMMAND } from '../../executors/AgentProviders';
import type { Controller } from '../Controller';
import { LoopState, LoopStage } from '../state';
import type { StageSpec } from './types';

/** Stages with no work of their own: choosing the next task, waiting on the researcher, and done. */
export const idleStages = {
  select: { kind: 'idle', reselect: true },
  waiting: {
    kind: 'researcher', reselect: true,
    instruction(this: Controller, state: LoopState): string {
      return `Stage waiting. ${state.lastError ?? 'Nothing is actionable.'} Tell the researcher what needs their decision, then stop; the loop resumes when they act.`;
    },
  },
  ready: {
    kind: 'idle', reselect: true,
    instruction(this: Controller, state: LoopState): string {
      const added = state.extension?.newResults ?? [];
      const step = this.readyStep?.(added) ?? 'Tell the researcher the project is ready.';
      if (added.length) return `Stage ready. Every required result and dependency is approved, including the new result(s) ${added.join(', ')}. ${step}`;
      return `Stage ready. Every required result and dependency is approved. ${step} To add a new result later, run: ${LOOP_COMMAND} extend --goal "..."`;
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
