import { LOOP_COMMAND } from '../../executors/AgentProviders';
import type { Controller } from '../Controller';
import { LoopState, LoopStage } from '../state';
import type { StageSpec } from './types';

/** Several stages for different results at once, each item run by its own worker. */
export const batchStages = {
  batch: {
    kind: 'work', keeps: ['batch'], context: { budget: 30000, worker: 'deep' },
    instruction(this: Controller, state: LoopState): string {
      const open = (state.current.batch?.items ?? []).filter((item) => !item.done);
      if (!open.length) return `Run: ${LOOP_COMMAND} next`;
      const lines = open.map((item) => `Item ${item.item}: ${this.instruction({ ...state, stage: item.stage, current: this.itemCurrent(item, state.current) }).replace('--summary "<= 5 lines"', `--item ${item.item} --summary "<= 5 lines"`)}`);
      return `Stage batch: ${open.length} result(s) worked on side by side, each by its own worker. Spawn one subagent per item in a single message (research-worker-deep), give each only its item's instruction below and its own pack, and require at most five lines back. Then report every item on its own with --item <n>, in any order, and run next only once all are reported. A partial execution gets a fresh worker for that item alone.${state.pendingQuestion ? ' A question waits for the researcher; report the items meanwhile.' : ''}\n\n${lines.join('\n\n')}`;
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
