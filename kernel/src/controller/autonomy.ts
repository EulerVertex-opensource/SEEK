import { LOOP_COMMAND } from '../executors/AgentProviders';
import { parseMarkdown } from '../protocol/frontmatter';
import { GoalAssessment, LoopStage, LoopState, QuestionKind } from './state';
import { ASSESSMENT_PATH } from '../store/files';
import { isApproved } from '../protocol/records';
import { AUXILIARY_TYPES, QUESTION_IDEA_KIND, TARGET_TYPES, TARGET_TYPE_LIST } from '../protocol/families';
import { CAPITAL, WORDS, orList } from '../protocol/vocabulary';
import { establishedOutcomes, questionKind, workflows } from './workflows';
import { clearSelection } from './stages';
import { LoopSettings } from '../protocol/settings';
import { type AutonomyView } from '../protocol/views';
import { DEFAULT_LOOP_SETTINGS } from '../protocol/loopSettings';
import { projectSection, requiredAssetIds } from '../protocol/project';
import { latestDirection } from '../store/ResearchRecords';
import { type AssetInfo, GAP_BRIEF, GAP_FRONTIER } from './support';
import type { Controller } from './Controller';

/** What spends an attempt, as the workflows say (Workflow.attempt), e.g. "an executed plan or a search round is one". */
const spends = () => workflows().map((workflow) => workflow.attempt).filter(Boolean).join('; ');

/**
 * Bounded autonomy: the delegated attempt budget and the goal revisions it allows (App. B).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Autonomy {

  // ---------- autonomous mode ----------

  /**
   * Start, keep, or drop the autonomous run to match the researcher's setting.
   * Returns the run while autonomous mode is on and it has not handed back yet.
   */
  async autonomy(this: Controller): Promise<NonNullable<LoopState['autonomy']> | undefined> {
    const state = this.state;
    if (!state) return undefined;
    if (!(await this.loopSettings()).autonomy.enabled) {
      if (state.autonomy) { delete state.autonomy; await this.save(); await this.event('autonomy_off'); }
      return undefined;
    }
    if (!state.autonomy) { state.autonomy = { startedAt: this.now(), spent: 0 }; await this.save(); await this.event('autonomy_started'); }
    return state.autonomy.handedOverAt ? undefined : state.autonomy;
  }

  /** Why the autonomous run is over, or undefined while budget and time remain. */
  autonomyOver(this: Controller, run: NonNullable<LoopState['autonomy']>, settings: LoopSettings): string | undefined {
    if (run.spent >= settings.autonomyBudget) return `it spent its budget of ${settings.autonomyBudget} attempt(s)`;
    if (settings.autonomyHours > 0 && Date.parse(this.now()) - Date.parse(run.startedAt) >= settings.autonomyHours * 3600_000) return `it reached its time limit of ${settings.autonomyHours} hour(s)`;
    return undefined;
  }

  /** One attempt spent on `assetId`; returns the hand-back message when that was the last one. */
  async charge(this: Controller, assetId: string | undefined, stage: LoopStage, outcome: string): Promise<string | undefined> {
    const run = await this.autonomy();
    if (!run) return undefined;
    run.spent += 1;
    await this.save();
    await this.event('autonomy_spent', { assetId, stage, outcome });
    // Mid-batch the run does not end: the other items' work is reported first, and the batch's close checks the budget.
    const state = this.require();
    if (state.stage === 'batch' && state.current.batch?.items.some((item) => !item.done)) return undefined;
    const over = this.autonomyOver(run, await this.loopSettings());
    return over ? this.handOver(over) : undefined;
  }

  /** End the autonomous run: a handoff tells the researcher what happened, and the loop pauses for them. */
  async handOver(this: Controller, reason: string): Promise<string> {
    const state = this.require();
    const run = state.autonomy!;
    run.handedOverAt = this.now();
    delete run.deciding;
    const text = `Autonomous run finished: ${reason}.`;
    await this.event('autonomy_handover', { reason, spent: run.spent });
    // Each workflow adds what the run left for the researcher to take up (conjectures, in the proof workflow).
    const added = { spent: '', handoff: '', tell: '' };
    for (const workflow of workflows()) {
      const part = await workflow.handover?.call(this, run);
      if (part) { added.spent += part.spent; added.handoff += part.handoff; added.tell += part.tell; }
    }
    await this.writeHandoff(`${text} ${run.spent} attempt(s) spent${run.revisions ? `; the agent reassessed what the goals still need ${run.revisions} time(s), keeping yours` : ''}${added.spent}.${added.handoff}`);
    await this.pause(text);
    return `${text} The loop is handed back to the researcher: stop working now and tell them briefly what was ${WORDS.established}, what was set aside, and what waits for their review${added.tell}.`;
  }

  autonomyNote(this: Controller, run: NonNullable<LoopState['autonomy']>): string {
    const settings = this.lastSettings ?? DEFAULT_LOOP_SETTINGS;
    const until = settings.autonomyHours > 0 ? `, until ${new Date(Date.parse(run.startedAt) + settings.autonomyHours * 3600_000).toISOString()}` : '';
    return `Autonomous mode (set by the researcher): they are away. Never call ask_researcher or report question; decide every question yourself and say what you chose and why in the report summary. Budget: ${run.spent} of ${settings.autonomyBudget} attempts spent${spends() ? ` (${spends()})` : ''}${until}. When a result's attempts run out, decide yourself whether it deserves more (${LOOP_COMMAND} budget allocate) or should be set aside.`;
  }

  /**
   * Nothing is left that the agent can do alone, but results it could not prove are set aside on
   * the way to the goals: while reassessments remain, it judges what still separates the project
   * from its goals and acts on that itself. It brings back a set-aside result that something new
   * gets past (`budget allocate`), adds goals of its own (an extension of the approved project, so
   * it never drops the researcher's), or both. A later reassessment needs something proved or set
   * aside since the last one, so the run cannot circle. Returns whether a reassessment started.
   */
  async assessGoals(this: Controller, run: NonNullable<LoopState['autonomy']>): Promise<boolean> {
    const state = this.require();
    const settings = await this.loopSettings();
    if ((run.revisions ?? 0) >= settings.autonomyRevisions || !(await this.isProjectApproved())) return false;
    const progress = await this.progress();
    const gap = await this.goalGap(progress, run.assessment);
    if (!gap.blockers.length || (run.assessment && !gap.changed)) return false;
    run.revisions = (run.revisions ?? 0) + 1;
    run.assessment = { at: this.now(), proved: [...progress.proved.keys()], setAside: progress.setAside.map(([id, info]) => `${id}@${info.at}`), candidates: gap.candidates };
    await this.files.writeFile(ASSESSMENT_PATH, gap.full);
    const left = Math.max(0, settings.autonomyBudget - run.spent);
    // Each workflow may offer more ways on, and notes after them (a conjecture to take up, in the proof workflow).
    const offered = { options: [] as string[], notes: [] as string[] };
    for (const workflow of workflows()) {
      const part = await workflow.reassessment?.call(this, { blockers: gap.blockers, setAside: progress.setAside.map(([id]) => id), assets: progress.assets });
      if (part) { offered.options.push(...part.options); offered.notes.push(...part.notes); }
    }
    // The lead and the choice come first and stay short: an agent may see only the head of a long instruction.
    const goal = [
      `Autonomous reassessment ${run.revisions} of ${settings.autonomyRevisions} (the researcher is away): nothing is actionable, but ${gap.focus.length ? `the researcher's focus ${gap.focus.join(', ')} is open${gap.outside ? ` (${gap.outside} other open required result(s) lie outside it)` : ''}` : `${gap.open} required result(s) are open`}. Before you stop, judge what still separates ${gap.focus.length ? 'the focus' : 'the project'} from its goals and act on it.`,
      gap.brief,
      gap.narrow ? 'The frontier is narrow: unless an obstruction above is false, the way on is (b), a result that supplies it.' : '',
      `Read a candidate before you judge it (show <id>), then do ${offered.options.length ? 'any' : 'either or both'}:`,
      `(a) Bring back a set-aside result when something ${WORDS.established} since it was set aside, or a genuinely different idea, gets past its recorded obstruction: ${LOOP_COMMAND} budget allocate <id> <n> --reason "<what changed and how it gets past the obstruction>" (${left} attempt(s) of the budget left; the reason becomes the direction its plans must follow). Bring back the set-aside results it depends on too.`,
      `(b) Add the missing step as a new result under new asset ID(s): a ${AUXILIARY_TYPES[0]} that supplies an obstruction above, or a weaker form of it that still serves the goal; or a weaker statement, a special case, or another approach to the goal. Say in ## Intended Contribution what changed and why; once it is ${WORDS.established}, the next reassessment can bring back what it unblocks, and the researcher decides at hand-back whether to keep the originals.`,
      ...offered.options,
      ...offered.notes,
      `Then run: ${LOOP_COMMAND} report complete --summary "<the gap as you see it, and what you chose>". Only if ${offered.options.length ? 'none' : 'neither'} is sound, run: ${LOOP_COMMAND} report none --summary "<why>"; the loop then asks you about each leading candidate before it hands back.`,
    ].filter(Boolean).join('\n');
    await this.markExtension(goal);
    state.researcherInput = { kind: 'autonomous_revision', text: goal, at: this.now() };
    state.lastError = null;
    await this.event('autonomy_revision', { revision: run.revisions, setAside: gap.blockers });
    await this.setStage('draft_project', { assetId: undefined, planId: undefined, ...clearSelection() });
    return true;
  }

  /** Results proved (approved with a matching record), with when, and the results the agent may bring back. */
  async progress(this: Controller): Promise<{ assets: Map<string, AssetInfo>; proved: Map<string, string>; setAside: Array<[string, LoopState['parked'][string]]> }> {
    const state = this.require();
    const assets = await this.collectKind('asset');
    const records = (await this.approvals()).records;
    const established = new Map<string, string>();
    for (const [id, asset] of assets) {
      if (asset.data.status !== 'approved' || !isApproved(records, 'asset', id, asset.raw)) continue;
      established.set(id, records.filter((record) => record.kind === 'asset' && record.target === id).map((record) => record.approvedAt).sort().pop() ?? '');
    }
    const local = new Set(workflows().flatMap((workflow) => workflow.localParkReasons ?? []));
    return { assets, proved: established, setAside: Object.entries(state.parked).filter(([, info]) => !local.has(info.reason)) };
  }

  /**
   * What still separates the project from its goals: the set-aside results on the paths of the open
   * required results (below a proved result nothing is in the way), those with something proved
   * since they were set aside first, each with its recorded obstruction and the goals it blocks;
   * and what changed since the last reassessment. `brief` leads with the first few, `full` (written
   * to ASSESSMENT_PATH) has them all with their whole notes.
   */
  async goalGap(this: Controller, progress: Awaited<ReturnType<Controller['progress']>>, before?: GoalAssessment): Promise<{ open: number; focus: string[]; outside: number; narrow: boolean; brief: string; full: string; candidates: string[]; blockers: string[]; changed: boolean }> {
    const state = this.require();
    const { assets, proved: established } = progress;
    const parked = new Map(progress.setAside);
    const required = requiredAssetIds(await this.files.readFile(this.paths.projectMd).catch(() => '')).filter((id) => !established.has(id));
    // With a focus, only its open goals count; once all of it is proved, the whole project does again.
    const focus = (state.focus ?? []).filter((id) => required.includes(id));
    const open = focus.length ? focus : required;
    const blocks = new Map<string, string[]>();
    const unblocked: string[] = [];
    for (const goal of open) {
      const seen = new Set<string>();
      const visit = (id: string) => {
        if (seen.has(id) || established.has(id)) return;
        seen.add(id);
        const deps = assets.get(id)?.data.depends_on;
        for (const dep of Array.isArray(deps) ? deps as string[] : []) visit(dep);
        if (parked.has(id)) blocks.set(id, [...(blocks.get(id) ?? []), goal]);
      };
      visit(goal);
      if (![...blocks.values()].some((goals) => goals.includes(goal))) unblocked.push(goal);
    }
    const recent = [...established].sort(([, a], [, b]) => b.localeCompare(a));
    const establishedSince = (id: string) => recent.filter(([, at]) => at > parked.get(id)!.at).map(([result]) => result);
    const blockers = [...blocks.keys()].sort((a, b) => Number(establishedSince(b).length > 0) - Number(establishedSince(a).length > 0) || blocks.get(b)!.length - blocks.get(a)!.length || parked.get(b)!.at.localeCompare(parked.get(a)!.at));
    const few = (ids: string[], n: number) => `${ids.slice(0, n).join(', ')}${ids.length > n ? ` and ${ids.length - n} more` : ''}`;
    const describe = (id: string, noteLength: number, shown: number) => {
      const info = parked.get(id)!;
      const note = info.note ? `: ${info.note.length > noteLength ? `${info.note.slice(0, noteLength)}…` : info.note}` : '';
      const since = establishedSince(id);
      const goals = blocks.get(id)!;
      return `- ${id} (${info.reason.replace(/_/g, ' ')}${note}); blocks ${goals.length === 1 && goals[0] === id ? 'itself' : few(goals, shown)}; set aside ${info.at.slice(0, 10)}, ${since.length ? `${WORDS.established} since: ${few(since, shown)}` : `nothing ${WORDS.established} since`}`;
    };
    const others = progress.setAside.length - blockers.length;
    const fresh = before ? [...established.keys()].filter((id) => !before.proved.includes(id)) : [];
    const newlySetAside = before ? progress.setAside.filter(([id, info]) => !before.setAside.includes(`${id}@${info.at}`)).map(([id]) => id) : [];
    const changed = fresh.length || newlySetAside.length ? `Since the last reassessment: ${[fresh.length ? `${WORDS.established} ${fresh.join(', ')}` : '', newlySetAside.length ? `set aside ${newlySetAside.join(', ')}` : ''].filter(Boolean).join('; ')}.` : '';
    const candidates = blockers.slice(0, GAP_BRIEF);
    // A few blockers are the whole frontier: they get their notes in full.
    const narrow = blockers.length > 0 && blockers.length <= GAP_FRONTIER;
    const brief = [
      narrow ? `Only ${blockers.length} set-aside result(s) stand in the way, the whole frontier (${ASSESSMENT_PATH} has the rest of the report):` : `${blockers.length} set-aside result(s) stand in their way. The leading ones (something ${WORDS.established} since they were set aside first; all of them with their whole notes: ${ASSESSMENT_PATH}):`,
      ...candidates.map((id) => narrow ? describe(id, 800, 3) : describe(id, 160, 2)),
      changed,
    ];
    const full = [
      `# Reassessment of the goals\n\n${open.length} required result(s) are open; ${blockers.length} set-aside result(s) stand in their way, with the obstruction as recorded:\n`,
      ...blockers.map((id) => describe(id, Number.MAX_SAFE_INTEGER, 10)),
      unblocked.length ? `\nOpen with nothing set aside in the way (they wait on the researcher): ${unblocked.join(', ')}.` : '',
      others ? `\n${others} other set-aside result(s) lie on no path to an open goal: ${progress.setAside.map(([id]) => id).filter((id) => !blocks.has(id)).join(', ')}.` : '',
      changed ? `\n${changed}` : '',
      state.approvalQueue.length ? `\nWaiting for the researcher: ${state.approvalQueue.map((item) => `${item.kind} ${item.target}`).join(', ')}.` : '',
    ];
    return { open: open.length, focus, outside: focus.length ? required.length - focus.length : 0, narrow, brief: brief.filter(Boolean).join('\n'), full: full.filter(Boolean).join('\n') + '\n', candidates, blockers, changed: Boolean(changed) };
  }

  /** Set-aside results that the given results depend on, directly or through other results. */
  async setAsideDependencies(this: Controller, ids: string[]): Promise<string[]> {
    const state = this.require();
    const assets = await this.collectKind('asset');
    const found: string[] = [];
    const seen = new Set<string>();
    const visit = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const deps = assets.get(id)?.data.depends_on;
      for (const dep of Array.isArray(deps) ? deps as string[] : []) {
        if (state.parked[dep] && !found.includes(dep)) found.push(dep);
        visit(dep);
      }
    };
    ids.forEach(visit);
    return found;
  }

  /** The current or last autonomous run for the Overview; undefined when there has been none since the loop last resumed. */
  async autonomySummary(this: Controller, state = this.state): Promise<AutonomyView | undefined> {
    const run = state?.autonomy;
    if (!state || !run) return undefined;
    const settings = await this.loopSettings();
    const events = (await this.recentEvents(Number.MAX_SAFE_INTEGER)).filter((event) => String(event.at ?? '') >= run.startedAt);
    const spending = new Map<string, number>();
    const established: string[] = [];
    const setAside: Array<{ id: string; note?: string }> = [];
    const addedGoals: string[] = [];
    let decided = 0;
    for (const event of events) {
      const assetId = typeof event.assetId === 'string' ? event.assetId : undefined;
      if (event.type === 'autonomy_spent' && assetId) {
        spending.set(assetId, (spending.get(assetId) ?? 0) + 1);
        if (establishedOutcomes().has(String(event.outcome)) && !established.includes(assetId)) established.push(assetId);
      }
      if (event.type === 'parked' && event.reason === 'agent_gave_up' && assetId && state.parked[assetId] && !setAside.some((item) => item.id === assetId)) setAside.push({ id: assetId, note: state.parked[assetId].note });
      if (event.type === 'autonomy_goals_added' && Array.isArray(event.ids)) for (const id of event.ids) if (!addedGoals.includes(String(id))) addedGoals.push(String(id));
      if (event.type === 'autonomy_decided') decided += 1;
    }
    const handover = events.filter((event) => event.type === 'autonomy_handover').pop();
    // Approved on an agent's check alone, as each workflow groups it (Workflow.checkedAlone).
    const agentChecked: Record<string, string[]> = Object.assign({}, ...workflows().map((workflow) => workflow.checkedAlone?.(events) ?? {}));
    return {
      active: state.status === 'running' && !run.handedOverAt, startedAt: run.startedAt, handedOverAt: run.handedOverAt,
      reason: run.handedOverAt && typeof handover?.reason === 'string' ? handover.reason : undefined,
      spent: run.spent, budget: settings.autonomyBudget,
      deadline: settings.autonomyHours > 0 ? new Date(Date.parse(run.startedAt) + settings.autonomyHours * 3600_000).toISOString() : undefined,
      revisions: run.revisions ?? 0, revisionLimit: settings.autonomyRevisions,
      spending: [...spending].map(([id, attempts]) => ({ id, attempts })).sort((a, b) => b.attempts - a.attempts),
      proved: established, setAside, addedGoals, decided,
      ...(Object.values(agentChecked).some((ids) => ids.length) ? { agentChecked } : {}),
    };
  }

  /** Required results the agent added in any autonomous revision of the goals; they stay marked after the run. */
  async agentGoals(this: Controller): Promise<string[]> {
    const ids = (await this.recentEvents(Number.MAX_SAFE_INTEGER, (event) => event.type === 'autonomy_goals_added')).flatMap((event) => Array.isArray(event.ids) ? event.ids.map(String) : []);
    return [...new Set(ids)];
  }

  /** Attempts the agent gave an asset with `budget allocate`, while that is its latest direction. */
  async allotment(this: Controller, assetId: string): Promise<number | undefined> {
    const direction = latestDirection(await this.decisions(), assetId);
    return direction?.reason === 'autonomous' ? direction.rounds : undefined;
  }

  async isDraftResult(this: Controller, assetId: string): Promise<boolean> {
    const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`).catch(() => '');
    try { return Boolean(raw) && parseMarkdown(raw).data.status === 'draft'; } catch { return false; }
  }

  /** A result's attempts ran out: the loop waits on the agent's own decision, never on the researcher. */
  async decideStuck(this: Controller, assetId: string, what: string): Promise<string> {
    const run = this.require().autonomy!;
    run.deciding = assetId;
    await this.save();
    await this.event('autonomy_deciding', { assetId });
    return this.decisionInstruction(assetId, what);
  }

  async decisionInstruction(this: Controller, assetId: string, what?: string): Promise<string> {
    const run = this.require().autonomy!;
    const left = Math.max(0, (await this.loopSettings()).autonomyBudget - run.spent);
    const review = ((await this.workflowFor(await this.typeOf(assetId)))?.stuck?.review?.call(this, assetId)) ?? `its failed plans (${LOOP_COMMAND} show <plan>)`;
    return `${what ?? `The attempts for ${assetId} are used up.`} Decide yourself, without the researcher: read ${review} and judge whether a genuinely different approach is in sight. Then either give it more attempts with that approach: ${LOOP_COMMAND} budget allocate ${assetId} <n> --reason "<what the failures show and what to try instead>" (${left} attempt(s) of the budget left; weigh what other results still need), or set it aside: ${LOOP_COMMAND} park ${assetId} --reason agent_gave_up --note "<the obstruction, and the kind of idea that would get past it>".`;
  }

  /**
   * Autonomous mode: the agent gives an asset `attempts` more tries with a
   * direction of its own. Recorded as a direction, so failed plans before it
   * stop counting and the plan pack shows it; a set-aside asset comes back.
   */
  async allocate(this: Controller, assetId: string, attempts: number, reason: string): Promise<string> {
    const state = this.require();
    const run = await this.autonomy();
    if (!run) throw new Error('budget allocate works only in autonomous mode, which the researcher turns on in Settings.');
    if (!reason.trim()) throw new Error('Say in --reason what the failures show and what to try instead.');
    const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`).catch(() => '');
    if (!raw) throw new Error(`Unknown asset ${assetId}.`);
    const data = parseMarkdown(raw).data;
    if (data.status !== 'draft' || !TARGET_TYPES.has(data.type)) throw new Error(`${assetId} is not a draft ${orList(TARGET_TYPE_LIST)}.`);
    const left = (await this.loopSettings()).autonomyBudget - run.spent;
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > left) throw new Error(`Give a whole number of attempts from 1 to ${left} (the budget left).`);
    // The target's workflow says what its attempts are and how it resumes (Workflow.stuck).
    const stuck = (await this.workflowFor(data.type))?.stuck;
    const noun = (await stuck?.attempts.call(this, assetId)) ?? 'attempt(s)';
    await this.writeDecision('direction', assetId, reason.trim(), { reason: 'autonomous', rounds: attempts, failedPlansAtDirection: await this.failedPlans(assetId), ...(await stuck?.record.call(this, assetId)) });
    delete state.parked[assetId];
    await this.event('budget_allocated', { assetId, attempts });
    // Brought back while reassessing the goals: the reassessment's report settles what comes next.
    const assessment = state.researcherInput?.kind === 'autonomous_revision' ? run.assessment : undefined;
    if (assessment) {
      assessment.broughtBack = [...new Set([...(assessment.broughtBack ?? []), assetId])];
      await this.save();
      return `${assetId} comes back with ${attempts} more ${noun} and your direction. Bring back others or add goals, then run: ${LOOP_COMMAND} report complete --summary "<the gap as you see it, and what you chose>"`;
    }
    if (run.deciding === assetId) {
      delete run.deciding;
      await this.resumeStuck(assetId);
    } else await this.save();
    return `${assetId} has ${attempts} more ${noun} with your direction. Run: ${LOOP_COMMAND} next`;
  }

  /**
   * Autonomous mode answers in the researcher's place, without a popup: a stuck
   * result waits on the agent's own decision; any other question is kept as an
   * idea for the researcher, and the agent goes on with its stated default.
   * Returns what the agent does next.
   */
  async decideAlone(this: Controller, kind: QuestionKind, prompt: string, assetId?: string): Promise<string> {
    const state = this.require();
    const target = assetId ?? state.current.assetId;
    if (kind === 'blocked' && target && await this.isDraftResult(target)) return this.decideStuck(target, `You are stuck on ${target}: ${prompt}`);
    await this.event('autonomy_decided', { kind, assetId: target });
    if (kind === 'goals') {
      if (!projectSection(await this.files.readFile(this.paths.projectMd).catch(() => ''), 'Main Problem')) return this.handOver('it has no research goal to work on; give one and resume');
      await this.setStage('draft_project');
      return `Autonomous mode: the researcher is not asked. project.md already states the goal; continue with ${LOOP_COMMAND} next.`;
    }
    const added = questionKind(kind)?.decideAlone;
    if (added) return added.call(this, prompt, target);
    if (prompt.trim()) await this.saveIdea(`Open question: ${prompt.slice(0, 60)}`, `${prompt}\n\nAutonomous mode: the researcher was not asked; the agent went on with its stated default.`, target && await this.files.exists(`${this.paths.assets}/${target}.md`) ? [target] : [], 'agent', ['open-question'], QUESTION_IDEA_KIND);
    return 'Autonomous mode: the researcher is not asked. Go on with the default you stated; the question is kept as an idea for their review.';
  }
}
