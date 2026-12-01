import { stampSearchRecord } from '@seek/kernel/store/ResearchRecords';
import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { sectionContent, verdictOutcome } from '@seek/kernel/protocol/sections';
import { NEGATED_CONCLUSION } from '../protocol/search';
import { DEFAULT_LOOP_SETTINGS } from '@seek/kernel/protocol/loopSettings';
import { parseMarkdown } from '@seek/kernel/protocol/frontmatter';
import * as path from 'path';
import type { Controller } from '@seek/kernel/controller/Controller';
import { LoopState, LoopStage } from '@seek/kernel/controller/state';
import { statementDigest } from '@seek/kernel/protocol/digests';
import type { InstructionContext, StageFolders, StageReportContext, StageResult, StageSpec, StageWrites } from '@seek/kernel/controller/stages/types';
import { DEAD_END_LIMIT, asList, similarIdeas } from '@seek/kernel/controller/derive/ResearchContext';
import type { ContextFocus, ContextPlanner } from '@seek/kernel/controller/derive/ResearchContext';
import type { Selection } from '@seek/kernel/controller/support';
import type { ChangedFile, DriftContext, StageChanges, WorkerPacks } from '@seek/kernel/controller/stages/types';
import type { ReportOutcome } from '@seek/kernel/controller/state';
import { candidateChecks, roundDigest } from '../protocol/search';
import { REFUTING_TYPE } from '@seek/kernel/protocol/families';
import { freezeStatement } from './freeze';
import { STATE_DIR } from '@seek/kernel/store/files';

/** One worker pack per search slot, beside the stage's index pack. */
export const searchPackPath = (slot: number) => `${STATE_DIR}/context/search-${slot}.md`;

/**
 * The shared records of an object search, in whatever stage they change: a round record is
 * written only during the search it records, and a candidate only by its round's slot (a check
 * edits an existing one).
 */
export function searchRecordProblems(this: Controller, { state, stage, file, data, folders, isIn }: ChangedFile): string[] {
  const problems: string[] = [];
  const search = state.current.search;
  const id = path.posix.basename(file, '.md');
  if (isIn(folders.checks) && !(search && data.type === 'search_round' && data.target_asset === state.current.assetId && id.startsWith(`search_${state.current.assetId}_r${search.round}_`))) {
    problems.push(`${file}: only the round record search_${state.current.assetId ?? '<asset>'}_r${search?.round ?? '<round>'}_<slug> (type search_round, target_asset ${state.current.assetId ?? '<asset>'}) may be written, during an object search; the loop writes falsification checks.`);
  }
  if (isIn(folders.candidates)) {
    const slot = search ? new RegExp(`^cand_${state.current.assetId}_r${search.round}_s(\\d+)_[a-z0-9_]+$`).exec(id) : null;
    if (stage !== 'search') { /* verification edits an existing candidate; checked below */ }
    else if (!search || !slot) problems.push(`${file}: a candidate must be named cand_${state.current.assetId ?? '<asset>'}_r${search?.round ?? '<round>'}_s<slot>_<slug>.`);
    else if (!search.slots.some((item) => item.slot === Number(slot[1]))) problems.push(`${file}: slot ${slot[1]} was not assigned this round (slots ${search.slots.map((item) => item.slot).join(', ')}).`);
    if (data.target_asset !== state.current.assetId) problems.push(`${file}: candidate targets ${String(data.target_asset)}, not ${state.current.assetId}.`);
    if (stage === 'search' && search?.mode === 'refute' && candidateChecks(data)[NEGATED_CONCLUSION] === undefined) problems.push(`${file}: a refute candidate needs the check ${NEGATED_CONCLUSION} (the conclusion fails), after one check per hypothesis.`);
    if (stage === 'search' && search?.mode === 'construct') {
      const names = Object.keys(candidateChecks(data));
      const missing = (search.properties ?? []).filter((name) => !names.includes(name));
      const extra = names.filter((name) => !(search.properties ?? []).includes(name));
      if (missing.length || extra.length) problems.push(`${file}: checks must be exactly the specification's properties ${(search.properties ?? []).join(', ')}${missing.length ? `; missing ${missing.join(', ')}` : ''}${extra.length ? `; unknown ${extra.join(', ')}` : ''}.`);
    }
    if (stage === 'verify_construction' && (id !== search?.candidateId || data.status !== 'survived')) problems.push(`${file}: verification may only add ## Verdict to the candidate ${search?.candidateId}, leaving its status survived.`);
  }
  return problems;
}

/** A search round with one worker, and the round summary, write exactly one round record. */
function roundRecordProblems(state: LoopState, added: string[], folders: StageFolders): string[] {
  const records = added.filter((item) => path.posix.dirname(item) === folders.checks).length;
  return records !== 1 ? [`Write exactly one round record ${folders.checks}/search_${state.current.assetId}_r${state.current.search?.round}_<slug>.md (type search_round, ## Obstructions, ## Limitations); found ${records}.`] : [];
}

/** Object search: rounds of workers, the round summary, and the independent check of a counterexample or a construction. */
/** One worker's pack for a search round: the statement or specification, the board, and its slot's direction. */
function searchPack({ focus, sources, target, items, excluded, notes, add, asset, deps, definitionsOf, text }: ContextPlanner): void {
  if (!target || !focus.search) return;
  const { mode, slot } = focus.search;
  asset(target, 'statement', 0, mode === 'refute' ? 'the statement to refute' : 'the specification to construct');
  add('text', 'search_board', undefined, 'all', 0, 'what earlier rounds found');
  for (const dep of deps(target)) asset(dep, 'statement', 1, 'direct dependency');
  definitionsOf([target], 1, 3);
  const idea = slot ? sources.ideas.get(slot.direction) : undefined;
  if (idea) add('idea', idea.id, idea.file, 'all', 0, 'the test case this slot tries');
  const nearMiss = slot?.candidateId ? sources.candidates?.get(slot.candidateId) : undefined;
  if (nearMiss) add('candidate', nearMiss.id, nearMiss.file, 'all', 0, 'the near-miss to repair');
  for (const check of sources.checks.values()) if (check.data.target_asset === target && check.data.type === 'falsification_check') add('check', check.id, check.file, ['Limitations'], 3, 'what an earlier check did not cover');
  // A refuted observation linked to or worded like the target: its counterexample may point at one here.
  const refuted = [...sources.ideas.values()].filter((item) => item.data.status === 'refuted' && asList(item.data.related_assets).includes(target)).map((item) => item.id);
  for (const id of [...refuted, ...similarIdeas(target, sources).filter((item) => sources.ideas.get(item.id)?.data.status === 'refuted').map((item) => item.id)].slice(0, DEAD_END_LIMIT)) {
    const node = sources.ideas.get(id)!;
    add('idea', id, node.file, ['Refutation'], 2, 'a refuted observation: its counterexample may point at one here');
  }
  // A search the researcher asked for after proofs failed: where a proof broke can show where a counterexample lives.
  if (focus.search.requested) for (const plan of sources.plans.values()) if (plan.data.target_asset === target && plan.data.type === 'plan' && plan.data.status === 'failed') add('plan', plan.id, plan.file, ['Failure'], 3, 'where a proof attempt broke');
  if (slot) notes.push(`Your slot: ${slot.slot}, round ${focus.search.round}. Direction ${slot.direction}: ${slot.label}`);
  if (focus.search.requested) notes.push('The researcher asked for this deeper search; the failed proof attempts below show where proofs broke.');
  excluded.push(`the proof of ${target} (${mode === 'refute' ? 'refute the statement, not the argument' : 'construct from the specification'})`, 'indirect dependencies', focus.search.requested ? 'plan checklists' : 'plans', 'the other slots of this round');
  // The search board and the round's candidates are compiled by the loop.
  if (focus.search) {
    for (const item of items) {
      if (item.id === 'search_board') item.text = focus.search.board;
      if (item.id === 'search_round') item.text = `## Round ${focus.search.round} candidates\n\n${focus.search.roundDigest ?? '- none'}`;
    }
  }
}

/** The round summary: the statement searched, the board, and the round's candidates. */
function searchSummaryPack({ focus, target, items, excluded, add, asset, text }: ContextPlanner): void {
  if (!target || !focus.search) return;
  asset(target, 'statement', 0, focus.search.mode === 'refute' ? 'the statement searched' : 'the specification searched');
  add('text', 'search_board', undefined, 'all', 0, 'obstructions and limitations so far');
  add('text', 'search_round', undefined, 'all', 0, `this round's candidates and why they failed`);
  excluded.push('candidate bodies (show <candidate id> for one when a failure line is unclear)', 'proofs', 'plans');
  // The search board and the round's candidates are compiled by the loop.
  if (focus.search) {
    for (const item of items) {
      if (item.id === 'search_board') item.text = focus.search.board;
      if (item.id === 'search_round') item.text = `## Round ${focus.search.round} candidates\n\n${focus.search.roundDigest ?? '- none'}`;
    }
  }
}

/** The candidate counterexample and the statement it claims to refute. */
function counterexampleCheckPack({ focus, target, excluded, asset, deps, definitionsOf }: ContextPlanner): void {
  if (focus.counterexampleId) asset(focus.counterexampleId, 'all', 0, 'the candidate to recheck');
  if (target) {
    asset(target, 'statement', 0, 'the statement it claims to refute');
    definitionsOf([target, ...(focus.counterexampleId ? [focus.counterexampleId] : [])], 1, 3);
    for (const dep of deps(target)) asset(dep, 'statement', 2, 'direct dependency');
  }
  excluded.push('the search reasoning (verify independently)', `the proof of ${target ?? 'the target'}`);
}

/** The object found and the specification it must meet. */
function constructionCheckPack({ focus, sources, target, excluded, add, asset, deps, definitionsOf }: ContextPlanner): void {
  if (!target) return;
  asset(target, 'statement', 0, 'the specification to verify against');
  const found = focus.counterexampleId ? sources.candidates?.get(focus.counterexampleId) : undefined;
  if (found) add('candidate', found.id, found.file, ['Object'], 0, 'the object to verify');
  definitionsOf([target], 1, 3);
  for (const dep of deps(target)) asset(dep, 'statement', 2, 'direct dependency');
  excluded.push(`the candidate's own checks and the search reasoning (verify independently)`, 'proofs');
}

export const searchStages = {
  search: {
    kind: 'work', perTarget: true, keeps: ['search'], keepsExisting: true, context: { budget: 8000, worker: 'deep', formerly: 'falsify' },
    pack: searchPack,
    async workerPacks(this: Controller, state: LoopState, focus: ContextFocus): Promise<WorkerPacks | undefined> {
      const assetId = state.current.assetId;
      const search = state.current.search;
      if (!assetId || !search) return undefined;
      const board = await this.searchBoard(assetId, search.mode, search.round);
      return {
        heading: `# Search round ${search.round} (${search.mode}) for ${assetId}`,
        slots: search.slots.map((slot) => ({ slot: slot.slot, direction: slot.direction, file: searchPackPath(slot.slot), focus: { ...focus, search: { mode: search.mode, round: search.round, slot, board, requested: search.requested } } })),
        stale: /search-(\d+)\.md$/,
      };
    },
    async validate(this: Controller, { state, added, folders }: StageChanges): Promise<string[]> {
      const problems: string[] = [];
      const search = state.current.search;
      if (!search) return problems;
      const isIn = (file: string, folder: string) => path.posix.dirname(file) === folder;
      const perWorker = (await this.loopSettings()).candidatesPerWorker;
      const counts = new Map<string, number>();
      for (const file of added.filter((item) => isIn(item, folders.candidates))) {
        const slot = /_s(\d+)_/.exec(path.posix.basename(file, '.md').slice(`cand_${state.current.assetId}_r${search.round}`.length))?.[1] ?? '?';
        counts.set(slot, (counts.get(slot) ?? 0) + 1);
      }
      for (const [slot, count] of counts) if (count > perWorker) problems.push(`slot ${slot} wrote ${count} candidates; at most ${perWorker} per worker. Keep the best; an object you have not checked may become a test_case idea, a failed one never.`);
      if (search.slots.length === 1) problems.push(...roundRecordProblems(state, added, folders));
      return problems;
    },
    charges: (outcome: ReportOutcome) => outcome === 'searched',
    async begin(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): Promise<string | 'again' | void> {
      if (selection.stage !== 'search') return;
      const search = await this.nextSearchRound(selection.assetId, selection.mode);
      if (!search) {
        if (selection.mode === 'construct') return this.exhaustConstructionSearch(selection.assetId);
        // The records already hold every allowed round (the limit was lowered, or an earlier run stopped before the check).
        await this.finishRefuteSearch(selection.assetId);
        return 'again';
      }
      patch.search = search;
    },
    writes(this: Controller, state: LoopState, folders: StageFolders): StageWrites {
      return { folders: state.current.search?.slots.length === 1 ? [folders.candidates, folders.checks] : [folders.candidates] };
    },
    instruction(this: Controller, state: LoopState, { asset, input, report }: InstructionContext): string {
      const search = state.current.search;
      if (!search) return `Run: ${LOOP_COMMAND} next`;
      const perWorker = (this.lastSettings ?? DEFAULT_LOOP_SETTINGS).candidatesPerWorker;
      const single = search.slots.length === 1;
      const checks = search.mode === 'refute' ? `H1, H2, … (one per hypothesis) and ${NEGATED_CONCLUSION} (the conclusion fails)` : `${(search.properties ?? []).join(', ')} (every property of the specification)`;
      return `Stage search (${search.mode}) for asset ${asset}, round ${search.round}. Use the search-object skill. ${single ? 'Run one subagent' : `Run ${search.slots.length} subagents in parallel, all in one message`}, one per slot, each given only its own pack: ${search.slots.map((slot) => `slot ${slot.slot} (${slot.direction})`).join(', ')}. Each worker writes at most ${perWorker} new candidate file(s) ${this.shared.candidates}/cand_${asset}_r${search.round}_s<slot>_<slug>.md (type candidate, title, status failed|survived, target_asset ${asset}, checks {${checks}: pass|fail|unknown}, ## Object, ## Checks with one ### per check, ## Failure naming the first failing check) and stops checking a candidate at its first failing check.${single ? ` The worker also writes the round record ${this.shared.checks}/search_${asset}_r${search.round}_<slug>.md (type search_round, title, target_asset ${asset}, ## Obstructions, ## Limitations).` : ''} Finding no plausible candidate is a valid result: write none. Never write assets or change existing files. A failed proof idea is not a candidate.${input}${report('searched')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      if (report.outcome !== 'searched') throw new Error('search outcome must be searched or question.');
      const { added } = await validated();
      const assetId = state.current.assetId!;
      const search = state.current.search!;
      const digest = statementDigest(await this.files.readFile(`${this.paths.assets}/${assetId}.md`));
      const provenance = await this.provenance();
      const candidates: string[] = [];
      for (const file of added.filter((item) => path.posix.dirname(item) === this.shared.candidates)) {
        const id = path.posix.basename(file, '.md');
        const slot = Number(/_s(\d+)_/.exec(id.slice(`cand_${assetId}_r${search.round}`.length))![1]);
        await this.writeOwned(file, stampSearchRecord(await this.files.readFile(file), { mode: search.mode, round: search.round, slot, direction: search.slots.find((item) => item.slot === slot)?.direction }, digest, provenance));
        candidates.push(id);
      }
      for (const file of added.filter((item) => path.posix.dirname(item) === this.shared.checks)) {
        await this.writeOwned(file, stampSearchRecord(await this.files.readFile(file), { mode: search.mode, round: search.round, directions: search.slots.map((item) => item.direction), candidates }, digest, provenance));
      }
      await this.closeTriedIdeas(assetId, search, digest);
      await this.event('search_round', { assetId, mode: search.mode, round: search.round, candidates });
      return this.afterSearchRound(assetId, finish);
    },
  },
  search_summary: {
    kind: 'work', perTarget: true, keeps: ['search'], keepsExisting: true, context: { budget: 4000, worker: 'light' },
    pack: searchSummaryPack,
    async focus(this: Controller, state: LoopState): Promise<Partial<ContextFocus>> {
      const assetId = state.current.assetId;
      const search = state.current.search;
      if (!assetId || !search) return {};
      const board = await this.searchBoard(assetId, search.mode, search.round);
      const progress = await this.searchProgressFor(assetId);
      return { search: { mode: search.mode, round: search.round, board, roundDigest: roundDigest(progress.candidates.filter((item) => item.round === search.round)) } };
    },
    validate(this: Controller, { state, added, folders }: StageChanges): string[] {
      return roundRecordProblems(state, added, folders);
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.checks] };
    },
    instruction(this: Controller, state: LoopState, { asset, report }: InstructionContext): string {
      const round = state.current.search?.round ?? 1;
      return `Stage search_summary for asset ${asset}, round ${round}. Use the search-object skill (Summarize). Write one round record ${this.shared.checks}/search_${asset}_r${round}_<slug>.md (type search_round, title, target_asset ${asset}, ## Obstructions with one line per reason a family of candidates fails, ## Limitations naming what no worker covered). Record an obstruction that reads like a proof step with record_idea (kind approach). Change nothing else.${report('summarized')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      if (report.outcome !== 'summarized') throw new Error('search_summary outcome must be summarized or question.');
      const { added } = await validated();
      const assetId = state.current.assetId!;
      const search = state.current.search!;
      const digest = statementDigest(await this.files.readFile(`${this.paths.assets}/${assetId}.md`));
      const candidates = (await this.searchProgressFor(assetId)).candidates.filter((item) => item.round === search.round).map((item) => item.id);
      const provenance = await this.provenance();
      for (const file of added.filter((item) => path.posix.dirname(item) === this.shared.checks)) {
        await this.writeOwned(file, stampSearchRecord(await this.files.readFile(file), { mode: search.mode, round: search.round, directions: search.slots.map((item) => item.direction), candidates }, digest, provenance));
      }
      return this.afterSearchRound(assetId, finish);
    },
  },
  verify_counterexample: {
    kind: 'check', perTarget: true, keeps: ['search'], clears: ['counterexampleId'], context: { budget: 10000, worker: 'deep' },
    pack: counterexampleCheckPack,
    focus: (state: LoopState) => ({ counterexampleId: state.current.counterexampleId }),
    validateFile(this: Controller, { state, file, data, folders, isIn }: ChangedFile): string[] {
      const problems: string[] = [];
      if (isIn(folders.assets) && file !== `${folders.assets}/${state.current.counterexampleId}.md`) problems.push(`${file}: verification may change only the candidate example.`);
      if (isIn(folders.assets) && file !== `${folders.assets}/${state.current.assetId}.md` && (data.type !== REFUTING_TYPE || data.refutes !== state.current.assetId)) problems.push(`${file}: only a counterexample example refuting ${state.current.assetId} may be written now.`);
      return problems;
    },
    freeze: freezeStatement,
    async afterDrift(this: Controller, { state }: DriftContext): Promise<undefined> {
      if (state.current.counterexampleId) await this.setAsideVerdictIn(`${this.paths.assets}/${state.current.counterexampleId}.md`);
      return undefined;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.assets] };
    },
    instruction(this: Controller, state: LoopState, { asset, report }: InstructionContext): string {
      return `Stage verify_counterexample for ${state.current.counterexampleId} (refutes ${asset}). Independently recheck every hypothesis and calculation; write ## Verdict in the example, beginning with the word confirmed or rejected, then the reason. confirmed: leave it draft (the researcher will confirm). rejected: set the example status to archived. Never edit ${asset}.${report('confirmed|rejected|question')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      await validated();
      const assetId = state.current.assetId!;
      const exampleId = state.current.counterexampleId!;
      const example = parseMarkdown(await this.files.readFile(`${this.paths.assets}/${exampleId}.md`));
      if (report.outcome === 'confirmed') {
        const verdict = sectionContent(example.content, 'Verdict');
        if (!verdict) throw new Error(`${exampleId} needs a ## Verdict.`);
        if (verdictOutcome(verdict) !== 'confirmed') throw new Error(`## Verdict of ${exampleId} must begin with the word confirmed (the reason follows), matching the reported outcome.`);
        await this.enqueueApproval('counterexample', exampleId, `Independently verified counterexample to ${assetId}; confirm or reject.`);
        state.parked[assetId] = { reason: 'counterexample_pending', at: this.now() };
        if ((await this.autoApproveQueued()).includes(`counterexample:${exampleId}`)) return finish(`Counterexample ${exampleId} confirmed automatically (auto mode); ${assetId} is deprecated. Continue with next.`, 'select', { assetId: undefined, counterexampleId: undefined });
        return finish(`Counterexample ${exampleId} verified; the researcher must confirm it. Call request_approval(kind: "counterexample", target: "${exampleId}").`, 'select', { assetId: undefined, counterexampleId: undefined });
      }
      if (report.outcome !== 'rejected') throw new Error('verify_counterexample outcome must be confirmed, rejected, or question.');
      if (example.data.status !== 'archived') throw new Error(`Set ${exampleId} status to archived when rejecting it.`);
      const candidateId = state.current.search?.candidateId;
      if (candidateId) {
        // The survivor stays on the board as a near-miss, and the search goes on.
        await this.archiveCandidate(candidateId, sectionContent(example.content, 'Verdict') || report.summary);
        return this.afterSearchRound(assetId, finish);
      }
      await this.writeCheck(assetId, 'counterexample_rejected', `Candidate ${exampleId} was checked independently and rejected:\n\n${sectionContent(example.content, 'Verdict') || report.summary}`, 'Only this candidate family was examined; no systematic search beyond it is recorded here.');
      if (await this.isTentative(assetId)) return finish(`Candidate rejected; the conjecture ${assetId} stands. Continue with next.`, 'select', { assetId: undefined, counterexampleId: undefined });
      const [nextStage, patch] = await this.afterSurvived(assetId);
      return finish(`Candidate rejected. Next: ${nextStage === 'plan' ? `plan for ${assetId}` : `routes to ${assetId}; continue with next`}.`, nextStage, patch);
    },
  },
  verify_construction: {
    kind: 'check', perTarget: true, keeps: ['search'], context: { budget: 10000, worker: 'deep' },
    pack: constructionCheckPack,
    // A construction check reads a search candidate, named like the candidate a counterexample check reads.
    focus: (state: LoopState) => ({ counterexampleId: state.current.search?.candidateId }),
    freeze: freezeStatement,
    async afterDrift(this: Controller, { state }: DriftContext): Promise<undefined> {
      const assetId = state.current.assetId;
      if (assetId && state.current.search?.candidateId) {
        const candidate = (await this.searchProgressFor(assetId)).candidates.find((item) => item.id === state.current.search?.candidateId);
        if (candidate) await this.setAsideVerdictIn(candidate.file);
      }
      return undefined;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.candidates] };
    },
    instruction(this: Controller, state: LoopState, { asset, report }: InstructionContext): string {
      const candidateId = state.current.search?.candidateId ?? '(none)';
      return `Stage verify_construction for ${candidateId} (a construction for ${asset}). Use the search-object skill (Verify a construction). Independently check that the object in ## Object has every property ${(state.current.search?.properties ?? []).join(', ')}, from the specification, not from the candidate's own checks. Add ## Verdict to ${this.shared.candidates}/${candidateId}.md: first line confirmed or rejected, then one ### <property> per property with the complete argument (it becomes the proof). Change nothing else; never edit ${asset}.${report('confirmed|rejected|question')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      await validated();
      const assetId = state.current.assetId!;
      const search = state.current.search!;
      const candidate = (await this.searchProgressFor(assetId)).candidates.find((item) => item.id === search.candidateId);
      if (!candidate) throw new Error(`Candidate ${search.candidateId} is missing.`);
      const verdict = sectionContent(parseMarkdown(await this.files.readFile(candidate.file)).content, 'Verdict');
      if (!verdict) throw new Error(`${candidate.id} needs a ## Verdict.`);
      if (report.outcome === 'confirmed') {
        const missing = (search.properties ?? []).filter((name) => !new RegExp(`^### ${name}\\b`, 'm').test(verdict));
        if (missing.length) throw new Error(`## Verdict of ${candidate.id} needs a ### section with the argument for ${missing.join(', ')}.`);
        await this.recordConstruction(assetId, candidate, verdict);
        return finish(`Construction for ${assetId} verified and written into it as its proof; it is approved like an independently verified proof. Continue with next.`, 'select', { assetId: undefined });
      }
      if (report.outcome !== 'rejected') throw new Error('verify_construction outcome must be confirmed, rejected, or question.');
      await this.archiveCandidate(candidate.id, verdict);
      return this.afterSearchRound(assetId, finish);
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
