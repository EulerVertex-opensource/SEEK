import { LoopState, newState } from './state';
import { AgentProvider } from '../executors/AgentProviders';
import { INACTIVE_STATUSES } from '../protocol/families';
import { requiredAssetIds } from '../protocol/project';
import { LOCK_TTL_MS } from './support';
import type { Controller } from './Controller';
import { clearSelection } from './stages';

/**
 * Starting, extending, pausing, resuming, and stopping a run, and the session lock.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class RunControl {

  // ---------- run control ----------

  /**
   * `byResearcher`: the researcher started it from the dashboard (never set by the CLI or MCP), so an
   * autonomous run starts afresh. Otherwise a run in progress carries over, and one that handed back
   * needs the researcher's permit (renewRun): restarting is no way around the budget or the time limit.
   */
  async start(this: Controller, provider: AgentProvider, options: { goal?: string; sessionId?: string; force?: boolean; inputKind?: 'goals' | 'intake'; byResearcher?: boolean } = {}): Promise<LoopState> {
    if (this.state && this.state.status === 'running' && !options.force) {
      // A new goal for a running loop is an extension, never a reason to refuse it.
      if (options.goal?.trim()) return this.extend(options.goal, { provider, sessionId: options.sessionId, inputKind: options.inputKind });
      throw new Error('A research loop is already running. Use resume, or stop it first.');
    }
    const carried = options.byResearcher ? undefined : await this.carriedRun();
    const state = newState(provider, this.id(), this.now(), this.iterationCap ?? (await this.loopSettings()).iterationCap);
    this.state = state;
    if (carried) state.autonomy = carried;
    if (options.goal?.trim()) state.researcherInput = { kind: options.inputKind ?? 'goals', text: options.goal.trim(), at: this.now() };
    this.state = state;
    if (options.sessionId) state.lock = { sessionId: options.sessionId, provider, acquiredAt: this.now(), heartbeatAt: this.now() };
    await this.adoptExistingApprovals();
    await this.rebuildState();
    // A goal given to an already approved project extends it instead of being dropped.
    if (options.goal?.trim()) await this.markExtension(options.goal.trim());
    await this.save();
    await this.event('started', { provider });
    await this.next();
    return state;
  }

  /**
   * Add a new goal. On an approved project this reopens project.md for new required results, keeping the existing ones;
   * on a project still under revision the goal is folded into the draft.
   */
  async extend(this: Controller, goal: string, options: { provider?: AgentProvider; sessionId?: string; force?: boolean; inputKind?: 'goals' | 'intake'; byResearcher?: boolean } = {}): Promise<LoopState> {
    if (!goal.trim()) throw new Error('Describe the new goal to add.');
    const state = this.state;
    if (!state || state.status === 'stopped' || state.status === 'idle') {
      const started = await this.start(options.provider ?? state?.provider ?? 'claude', { goal, sessionId: options.sessionId, force: true, inputKind: options.inputKind, byResearcher: options.byResearcher });
      // An explicit extension of a project under revision drafts the goal in, rather than reviewing the old text.
      if (started.stage !== 'draft_project' && !(await this.isProjectApproved())) await this.setStage('draft_project', { assetId: undefined, planId: undefined, ...clearSelection() });
      return started;
    }
    // A new goal sends the loop on like a resume: an autonomous run that handed back starts afresh, with the researcher's permit.
    await this.renewRun(options.byResearcher);
    if (options.provider) state.provider = options.provider;
    if (options.sessionId && !this.heartbeat(options.sessionId, options.force)) throw new Error(`Another session (${state.lock?.sessionId}) is driving this loop. Pass --force to take over.`);
    if (state.status !== 'running') state.runningSince = this.now();
    state.status = 'running';
    state.lastError = null;
    state.researcherInput = { kind: options.inputKind ?? 'goals', text: goal.trim(), at: this.now() };
    // So does every chat's continuation count.
    state.autopilot.sessions = {};
    await this.markExtension(goal.trim());
    await this.setStage('draft_project', { assetId: undefined, planId: undefined, ...clearSelection() });
    return state;
  }

  async markExtension(this: Controller, goal: string): Promise<void> {
    const project = await this.files.readFile(this.paths.projectMd).catch(() => '');
    if (!project || !(await this.isProjectApproved(project))) return;
    const state = this.require();
    state.extension = { goal, at: this.now(), baselineRequired: requiredAssetIds(project) };
    await this.refreshRetired();
    await this.event('extended', { goal, baselineRequired: state.extension.baselineRequired });
  }

  /** Record which baseline results are retired, so the draft_project instruction stops asking to keep them. */
  async refreshRetired(this: Controller): Promise<void> {
    const extension = this.state?.extension;
    if (!extension || extension.projectApproved) return;
    const retired = await this.retiredBaseline();
    if (retired.length) extension.retired = retired; else delete extension.retired;
  }

  /** Baseline required results since deprecated or archived: the researcher retired them, so an extension may drop them. */
  async retiredBaseline(this: Controller): Promise<string[]> {
    const extension = this.state?.extension;
    if (!extension) return [];
    const assets = await this.collectKind('asset');
    return extension.baselineRequired.filter((id) => INACTIVE_STATUSES.has(assets.get(id)?.data.status));
  }

  /** While extending, project.md may only gain required results, apart from retired ones. */
  async extensionProblems(this: Controller, project: string): Promise<string[]> {
    const extension = this.state?.extension;
    if (!extension || extension.projectApproved) return [];
    const required = requiredAssetIds(project);
    const retired = await this.retiredBaseline();
    const removed = extension.baselineRequired.filter((id) => !required.includes(id) && !retired.includes(id));
    const added = required.filter((id) => !extension.baselineRequired.includes(id));
    const problems: string[] = [];
    if (removed.length) problems.push(`project.md: keep the existing required results ${removed.join(', ')}; extending only adds results (deprecate an asset to retire it).`);
    if (!added.length) problems.push('project.md: add the new goal as a new asset ID under required_results.');
    return problems;
  }

  async pause(this: Controller, reason?: string): Promise<void> {
    const state = this.require();
    if (state.status === 'running') { state.status = 'paused'; state.lastError = reason ?? null; await this.save(); await this.event('paused', { reason }); }
  }

  /** `byResearcher` and `hours`: the researcher resumed from the dashboard, giving the new run this long (never set by the CLI or MCP). */
  async resume(this: Controller, options: { sessionId?: string; provider?: AgentProvider; force?: boolean; focus?: string[]; byResearcher?: boolean; hours?: number } = {}): Promise<void> {
    const state = this.require();
    // Resuming after an autonomous run handed back starts a new run with a fresh budget, with the researcher's permit.
    await this.renewRun(options.byResearcher, options.hours);
    if (options.focus) await this.setFocus(options.focus);
    if (options.provider) state.provider = options.provider;
    if (options.sessionId && !this.heartbeat(options.sessionId, options.force)) throw new Error(`Another session (${state.lock?.sessionId}) is driving this loop. Pass --force to take over.`);
    if (state.status !== 'running') state.runningSince = this.now();
    state.status = 'running';
    state.lastError = null;
    // The continuation cap counts what a chat did since the researcher last sent the loop on, not over the chat's whole life.
    state.autopilot.sessions = {};
    await this.save();
    await this.event('resumed');
  }

  /** The autonomous run a restarted loop keeps: the one in progress, or a new one where the researcher's permit renews one that handed back. */
  async carriedRun(this: Controller): Promise<LoopState['autonomy']> {
    if (!this.state?.autonomy) return undefined;
    await this.renewRun();
    return this.state.autonomy;
  }

  async stop(this: Controller): Promise<void> {
    const state = this.require();
    state.status = 'stopped';
    state.pendingQuestion = undefined;
    state.lock = undefined;
    await this.save();
    await this.event('stopped');
  }

  /** Apply a changed iteration cap to the running loop too, not only to the next start. */
  async setIterationCap(this: Controller, cap: number): Promise<void> {
    if (!this.state || this.state.autopilot.iterationCap === cap) return;
    this.state.autopilot.iterationCap = cap;
    await this.save();
    await this.event('iteration_cap', { cap });
  }

  /**
   * Refresh the session lock; returns false when another session owns the loop.
   * A lock another session let go quiet is taken over only with `takeOver`: a
   * driver waiting on a long subagent sends no heartbeat, so a chat that merely
   * looks at the loop must not inherit it.
   */
  heartbeat(this: Controller, sessionId: string, force = false, takeOver = true): boolean {
    const state = this.state;
    if (!state) return true;
    const lock = state.lock;
    if (lock && lock.sessionId !== sessionId && !force) {
      const age = Date.now() - Date.parse(lock.heartbeatAt);
      if (!takeOver || (Number.isFinite(age) && age < LOCK_TTL_MS)) return false;
    }
    state.lock = { sessionId, provider: state.provider, acquiredAt: lock?.sessionId === sessionId ? lock.acquiredAt : this.now(), heartbeatAt: this.now() };
    return true;
  }

  /** A teaching chat may have taken an idle loop's lock before the hooks knew what it was; it gives the lock back. */
  async releaseLock(this: Controller, sessionId: string): Promise<void> {
    if (this.state?.lock?.sessionId !== sessionId) return;
    this.state.lock = undefined;
    await this.save();
  }

  async touch(this: Controller, sessionId?: string, force = false, takeOver = true): Promise<boolean> {
    if (!this.state) return true;
    const ok = sessionId ? this.heartbeat(sessionId, force, takeOver) : true;
    if (ok) await this.save();
    return ok;
  }
}
