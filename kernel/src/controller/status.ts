import { LOOP_COMMAND, PROVIDER_CHOICES } from '../executors/AgentProviders';
import { LoopState, isWaitingForHuman } from './state';
import { AUTO_APPROVE_RULES } from '../protocol/settings';
import { AUTONOMOUS_AUTO_APPROVE, describeRigor } from '../protocol/loopSettings';
import { BRIEF_PARKED } from './support';
import type { Controller } from './Controller';
import { workflows } from './workflows';
import { PRODUCT_NAME } from '../protocol/vocabulary';

/**
 * Status summaries for the researcher, the hooks, and the dashboard.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Status {

  // ---------- status ----------

  /** `recentParked` keeps only that many of the latest parked results (an agent's view); the full map is for scripts and the researcher. */
  statusSummary(this: Controller, options: { recentParked?: number } = {}): Record<string, unknown> {
    const state = this.state;
    if (!state) return { status: 'idle' };
    const parked = options.recentParked === undefined ? state.parked : Object.fromEntries(this.recentParked(options.recentParked));
    return {
      status: state.status, stage: state.stage, provider: state.provider, assetId: state.current.assetId, planId: state.current.planId,
      ...Object.assign({}, ...workflows().map((workflow) => workflow.brief?.(state, 'status') ?? {})), waitingForHuman: isWaitingForHuman(state), pendingQuestion: state.pendingQuestion,
      approvalQueue: state.approvalQueue, parked, parkedCount: Object.keys(state.parked).length, lock: state.lock, lastSummary: state.lastSummary, lastError: state.lastError,
      unreadAnswers: state.answers.filter((answer) => !answer.consumed), autonomy: state.autonomy, focus: state.focus, updatedAt: state.updatedAt,
    };
  }

  /** The latest parked results, newest first. */
  recentParked(this: Controller, limit: number): Array<[string, LoopState['parked'][string]]> {
    return Object.entries(this.state?.parked ?? {}).sort(([, a], [, b]) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, limit);
  }

  /**
   * The loop's state for the agent's context. The hooks send it every turn, so
   * it names only the latest parked results. `compact` is for turns that are
   * a subagent's hand-back rather than the researcher's: only what changes.
   */
  briefStatus(this: Controller, options: { compact?: boolean } = {}): string {
    const state = this.state;
    if (!state) return `Research loop: not started. Start it with \`${LOOP_COMMAND} start --provider ${PROVIDER_CHOICES}\` or the VS Code command "${PRODUCT_NAME}: Start research loop".`;
    const lines = [`Research loop: ${state.status}, stage ${state.stage}${state.current.assetId ? `, asset ${state.current.assetId}` : ''}${state.current.planId ? `, plan ${state.current.planId}` : ''}.`];
    if (state.pendingQuestion) lines.push(`Pending question (${state.pendingQuestion.kind}): ${state.pendingQuestion.prompt}`);
    const unread = state.answers.filter((answer) => !answer.consumed);
    if (unread.length) lines.push(`Late researcher answers: ${unread.map((answer) => `"${answer.text.slice(0, 120)}"`).join(' | ')}`);
    if (options.compact) return lines.join('\n');
    if (state.approvalQueue.length) lines.push(`Waiting for researcher approval: ${state.approvalQueue.map((item) => `${item.kind} ${item.target}`).join(', ')}.`);
    const parkedCount = Object.keys(state.parked).length;
    if (parkedCount) {
      const recent = this.recentParked(BRIEF_PARKED);
      lines.push(`Parked (${parkedCount}): ${recent.map(([id, info]) => `${id} (${info.reason})`).join(', ')}${parkedCount > recent.length ? `, and ${parkedCount - recent.length} earlier (${LOOP_COMMAND} status --json lists them)` : ''}.`);
    }
    if (state.lastError) lines.push(`Note: ${state.lastError}`);
    if (state.focus?.length) lines.push(`Focus (set by the researcher): ${state.focus.join(', ')}; the loop works toward these first.`);
    if (state.autonomy && !state.autonomy.handedOverAt) lines.push(this.autonomyNote(state.autonomy));
    const auto = this.lastSettings?.autonomy.enabled ? AUTONOMOUS_AUTO_APPROVE : this.lastSettings?.autoApprove;
    if (auto?.enabled) lines.push(`Auto mode (set by the researcher): approves ${AUTO_APPROVE_RULES.filter((rule) => auto[rule]).join(', ') || 'nothing'} without asking.`);
    const rigor = this.lastSettings?.rigor;
    if (rigor) lines.push(`How careful (set by the researcher): ${describeRigor(rigor).join('; ')}.`);
    if (state.stage === 'ready') lines.push(`If the researcher's message asks for a new result or goal, run: ${LOOP_COMMAND} extend --goal "<their goal>"`);
    lines.push(state.status === 'running' && !state.pendingQuestion ? `Continue with: ${LOOP_COMMAND} next` : 'Approval is a researcher action; never set status: approved.');
    return lines.join('\n');
  }

  /** Mark late answers as seen by the agent. */
  async consumeAnswers(this: Controller): Promise<void> {
    if (!this.state) return;
    let changed = false;
    for (const answer of this.state.answers) if (!answer.consumed) { answer.consumed = true; changed = true; }
    if (changed) await this.save();
  }
}
