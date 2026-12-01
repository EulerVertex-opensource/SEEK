import * as path from 'path';
import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import { LoopStage } from '@seek/kernel/controller/state';
import { evidenceDigest, statementDigest } from '@seek/kernel/protocol/digests';
import { PROMOTED_IDEA_KIND, TENTATIVE_TYPE, workflowOption } from '@seek/kernel/protocol/families';
import { isProofTarget } from './binding';

/** The domain's idea kind for a case the search tries first (WORKFLOW_OPTIONS.proof.testCaseIdeaKind); each round records where it tried one (`tried_in`). */
const TEST_CASE_KIND = workflowOption('proof', 'testCaseIdeaKind');
import { triedRecords } from '@seek/kernel/protocol/ideaUsage';
import { LoopSettings } from '@seek/kernel/protocol/settings';
import { LOOP_NUMBER_FIELDS } from '@seek/kernel/protocol/loopSettings';
import { CandidateInfo, NEGATED_CONCLUSION, RoundInfo, SearchMode, SearchProgress, TriedIdea, assignDirections, checkSections, parseCandidate, parseRound, renderBoard, searchProgress, specProperties, triedOutcome } from './protocol/search';
import { appendToSection, hasSection, sectionContent, statementPart } from '@seek/kernel/protocol/sections';
import { DecisionInfo, sortDecisions, latestDirection, stamp } from '@seek/kernel/store/ResearchRecords';
import { CheckInfo, checkMarkdown, parseCheck } from './protocol/checks';
import { isConstructionSpec } from './acceptance';
import { type Finish } from '@seek/kernel/controller/support';
import type { SearchRound } from './state';
import type { Controller } from '@seek/kernel/controller/Controller';

/**
 * Bounded counterexample and construction search: the searcher role (paper v11, Table 3).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class ObjectSearch {

  // ---------- object search ----------

  async searchRecords(this: Controller): Promise<{ candidates: CandidateInfo[]; rounds: RoundInfo[] }> {
    const candidates = [...(await this.collect(this.shared.candidates)).values()].map(parseCandidate).filter((item): item is CandidateInfo => Boolean(item));
    const rounds = [...(await this.collect(this.shared.checks)).values()].map(parseRound).filter((item): item is RoundInfo => Boolean(item));
    return { candidates, rounds };
  }

  /** The shared search records on an asset's current statement. */
  async searchProgressFor(this: Controller, assetId: string): Promise<SearchProgress> {
    const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`);
    const { candidates, rounds } = await this.searchRecords();
    return searchProgress(assetId, statementDigest(raw), candidates, rounds);
  }

  searchLimits(this: Controller, mode: SearchMode, settings: LoopSettings): { width: number; rounds: number } {
    return mode === 'refute' ? { width: settings.refuteWidth, rounds: settings.refuteRounds } : { width: settings.constructWidth, rounds: settings.constructRounds };
  }

  /** A draft construction that lists its required properties and has no construction yet: it is searched for, not falsified. */
  async isConstructionSearch(this: Controller, assetId: string): Promise<boolean> {
    const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`).catch(() => '');
    return Boolean(raw) && isConstructionSpec(raw);
  }

  /** Rounds and candidates of a construction search since the researcher's last direction, which the limits count. */
  async constructionUsage(this: Controller, assetId: string): Promise<{ rounds: number; candidates: number }> {
    const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`);
    const { candidates, rounds } = await this.searchRecords();
    const recent = searchProgress(assetId, statementDigest(raw), candidates, rounds, latestDirection(await this.decisions(), assetId)?.searchRound ?? 0);
    return { rounds: new Set([...recent.rounds.map((item) => item.round), ...recent.candidates.map((item) => item.round)]).size, candidates: recent.candidates.length };
  }

  /** The next round of a search: its number and each worker slot's direction; undefined when the limits are used up. */
  async nextSearchRound(this: Controller, assetId: string, mode: SearchMode): Promise<SearchRound | undefined> {
    const settings = await this.loopSettings();
    const limits = this.searchLimits(mode, settings);
    const progress = await this.searchProgressFor(assetId);
    const round = progress.lastRound + 1;
    const requested = mode === 'refute' ? await this.searchRequest(assetId) : undefined;
    if (mode === 'refute' && !requested && round > limits.rounds) return undefined;
    if (mode === 'construct') {
      const used = await this.constructionUsage(assetId);
      if (used.rounds >= ((await this.allotment(assetId)) ?? limits.rounds) || used.candidates >= settings.constructMaxCandidates) return undefined;
    }
    // An idea a round already took up stays tried even after the statement changes: its outcome is on the board instead.
    const { candidates: allCandidates, rounds: allRounds } = await this.searchRecords();
    const everTried = new Set([...allRounds.filter((item) => item.target === assetId).flatMap((item) => item.directions), ...allCandidates.filter((item) => item.target === assetId).map((item) => item.direction ?? '')]);
    // Tried is per result: a test case tried for another result is still open for this one.
    const ideas = [...(await this.collect(this.paths.ideas)).values()]
      .filter((idea) => idea.data.idea_kind === TEST_CASE_KIND && idea.data.status !== 'archived' && Array.isArray(idea.data.related_assets) && idea.data.related_assets.includes(assetId) && !everTried.has(idea.id) && !triedRecords(idea.data).some((record) => record.target === assetId))
      .map((idea) => ({ id: idea.id, title: String(idea.data.title ?? idea.id), origin: typeof idea.data.origin === 'string' ? idea.data.origin : undefined }));
    const slots = assignDirections({ mode, round, width: limits.width, tried: progress.directionsTried, ideas, specialFromRound: settings.specialDirectionsFromRound, nearMiss: progress.nearMisses[0]?.id });
    if (mode === 'refute') return { mode, round, slots, ...(requested ? { requested: true } : {}) };
    return { mode, round, slots, properties: specProperties(statementPart(parseMarkdown(await this.files.readFile(`${this.paths.assets}/${assetId}.md`)).content)) };
  }

  /** The researcher's latest request for more counterexample search on an asset, while it still has rounds left. */
  async searchRequest(this: Controller, assetId: string, decisions?: DecisionInfo[]): Promise<{ remaining: number } | undefined> {
    const request = sortDecisions(decisions ?? await this.decisions()).filter((item) => item.kind === 'search_request' && item.target === assetId).pop();
    if (!request) return undefined;
    const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`).catch(() => '');
    if (!raw) return undefined;
    const { candidates, rounds } = await this.searchRecords();
    const recent = searchProgress(assetId, statementDigest(raw), candidates, rounds, request.searchRound ?? 0);
    const used = new Set([...recent.rounds.map((item) => item.round), ...recent.candidates.map((item) => item.round)]).size;
    const remaining = (request.rounds ?? 1) - used;
    return remaining > 0 ? { remaining } : undefined;
  }

  /**
   * The researcher asks for a deeper counterexample search on an asset, even one already checked.
   * Never automatic: the agent runs this only when the researcher asks. Returns the message for the agent.
   */
  async requestSearch(this: Controller, assetId: string, rounds?: number): Promise<string> {
    const file = `${this.paths.assets}/${assetId}.md`;
    const raw = await this.files.readFile(file).catch(() => '');
    if (!raw) throw new Error(`Unknown asset ${assetId}.`);
    const data = parseMarkdown(raw).data;
    const conjecture = data.type === TENTATIVE_TYPE && ['draft', 'approved'].includes(data.status);
    if (!conjecture && (data.status !== 'draft' || !isProofTarget(data.type, await this.workflowChoice()))) throw new Error(`${assetId} is not a draft theorem, lemma, proposition, or construction, nor a conjecture; there is nothing to refute.`);
    if (isConstructionSpec(raw)) throw new Error(`${assetId} is a construction search; give it a new direction instead (answer its blocked question, or ask the researcher for one).`);
    const field = LOOP_NUMBER_FIELDS.requestedSearchRounds;
    const count = rounds ?? (await this.loopSettings()).requestedSearchRounds;
    if (!Number.isInteger(count) || count < field.range[0] || count > field.range[1]) throw new Error(`--rounds must be a whole number from ${field.range[0]} to ${field.range[1]}.`);
    await this.writeDecision('search_request', assetId, `Search ${count} more round(s) for a counterexample to ${assetId}.`, { rounds: count, searchRound: (await this.searchProgressFor(assetId)).lastRound });
    if (this.state) {
      if (this.state.parked[assetId]) await this.clearPark(assetId, 'counterexample search requested');
      // A plan not yet written gives way at once; a plan being executed finishes first.
      if (this.state.current.assetId === assetId && this.state.stage === 'plan') await this.setStage('select', { assetId: undefined });
      await this.save();
    }
    await this.event('search_requested', { assetId, rounds: count });
    return `Requested ${count} more round(s) of counterexample search for ${assetId}; it starts at the next selection. Run: ${LOOP_COMMAND} next`;
  }

  /** A construction search used its limits: ask the researcher for a direction; silence parks the asset. */
  async exhaustConstructionSearch(this: Controller, assetId: string): Promise<string> {
    const used = await this.constructionUsage(assetId);
    const observations = [...(await this.collect(this.paths.ideas)).values()].filter((idea) => idea.data.status === 'draft' && idea.data.idea_kind === PROMOTED_IDEA_KIND && Array.isArray(idea.data.related_assets) && idea.data.related_assets.includes(assetId)).map((idea) => idea.id);
    await this.setStage('select', { assetId });
    if (await this.autonomy()) {
      await this.event('search_finished', { assetId, mode: 'construct', ...used });
      return this.decideStuck(assetId, `The construction search for ${assetId} used ${used.rounds} round(s) and ${used.candidates} candidate(s) since the last direction without an object that passes every property.`);
    }
    await this.askQuestion('blocked', `The construction search for ${assetId} used ${used.rounds} round(s) and ${used.candidates} candidate(s) since the last direction without an object that passes every property${observations.length ? `; see the observations ${observations.join(', ')}` : ''}. Give a new direction (or relax the specification under a new asset ID), or skip to park it.`, { assetId, timeoutSec: (await this.loopSettings()).questionTimeoutSeconds });
    await this.event('search_finished', { assetId, mode: 'construct', ...used });
    return `The construction search for ${assetId} is exhausted. Ask the researcher with ask_researcher(kind: "blocked"); if nobody answers, the loop acts on the researcher's setting (sets it aside, or records one new approach for you); do not park it yourself.`;
  }

  /** The search board workers read: obstructions, near-misses, and directions tried on the current statement. */
  async searchBoard(this: Controller, assetId: string, mode?: SearchMode, round?: number): Promise<string> {
    const settings = await this.loopSettings();
    const progress = await this.searchProgressFor(assetId);
    const searchMode = mode ?? this.state?.current.search?.mode ?? ((await this.isConstructionSearch(assetId)) ? 'construct' : 'refute');
    const properties = searchMode === 'construct' ? specProperties(statementPart(parseMarkdown(await this.files.readFile(`${this.paths.assets}/${assetId}.md`)).content)) : undefined;
    const { triedIdeas, observations } = await this.boardIdeas(assetId, progress);
    return renderBoard(progress, { mode: searchMode, target: assetId, round: round ?? progress.lastRound + 1, obstructions: settings.boardObstructions, nearMisses: settings.boardNearMisses, properties, triedIdeas, observations });
  }

  /**
   * The board's memory of ideas: test cases a round already tried (what came of each, also under an older
   * statement) and open observations on the asset. Ideas a round took up before the loop recorded outcomes
   * show the candidates written in their direction.
   */
  async boardIdeas(this: Controller, assetId: string, progress: SearchProgress): Promise<{ triedIdeas: TriedIdea[]; observations: Array<{ id: string; title: string }> }> {
    const digest = statementDigest(await this.files.readFile(`${this.paths.assets}/${assetId}.md`));
    const ideas = [...(await this.collect(this.paths.ideas)).values()];
    const related = (idea: { data: Record<string, any> }) => Array.isArray(idea.data.related_assets) && idea.data.related_assets.includes(assetId);
    const triedIdeas: TriedIdea[] = [];
    for (const idea of ideas) {
      if (idea.data.idea_kind !== TEST_CASE_KIND) continue;
      const record = triedRecords(idea.data).filter((item) => item.target === assetId).pop();
      const title = String(idea.data.title ?? idea.id);
      if (record) {
        triedIdeas.push({ id: idea.id, title, round: typeof record.round === 'number' ? record.round : undefined, outcome: String(record.outcome ?? 'tried'), earlier: record.statement_digest !== digest });
      } else if (related(idea) && progress.directionsTried.includes(idea.id)) {
        const written = progress.candidates.filter((item) => item.direction === idea.id);
        triedIdeas.push({ id: idea.id, title, round: written[0]?.round ?? progress.rounds.find((item) => item.directions.includes(idea.id))?.round, outcome: triedOutcome(written, idea.id) });
      }
    }
    triedIdeas.sort((a, b) => (a.round ?? 0) - (b.round ?? 0) || a.id.localeCompare(b.id));
    const observations = ideas.filter((idea) => idea.data.idea_kind === PROMOTED_IDEA_KIND && idea.data.status === 'draft' && related(idea)).map((idea) => ({ id: idea.id, title: String(idea.data.title ?? idea.id) }));
    return { triedIdeas, observations };
  }

  /**
   * A round took up test-case ideas as directions: each records what came of it for this result, so
   * no later round for this result assigns it again and the board shows the outcome. The idea stays
   * open: a search on another result it relates to still tries it.
   */
  async closeTriedIdeas(this: Controller, assetId: string, search: SearchRound, digest: string): Promise<void> {
    const progress = await this.searchProgressFor(assetId);
    for (const slot of search.slots) {
      const file = `${this.paths.ideas}/${slot.direction}.md`;
      const raw = await this.files.readFile(file).catch(() => '');
      if (!raw) continue;
      const parsed = parseMarkdown(raw);
      if (parsed.data.type !== 'idea' || parsed.data.status === 'archived') continue;
      const records = triedRecords(parsed.data);
      if (records.some((record) => record.target === assetId && record.round === search.round)) continue;
      const written = progress.candidates.filter((item) => item.round === search.round && item.slot === slot.slot);
      const outcome = triedOutcome(written, slot.direction);
      parsed.data.tried_in = [...records, { target: assetId, round: search.round, slot: slot.slot, statement_digest: digest, outcome }];
      await this.writeOwned(file, stringifyMarkdown(appendToSection(parsed.content, 'Tried', `- Search round ${search.round} for ${assetId} (slot ${slot.slot}): ${outcome}`), parsed.data));
      await this.event('idea_tried', { ideaId: slot.direction, assetId, round: search.round, outcome });
    }
  }

  /** End a refute search that found nothing: the loop writes the falsification check from the search records. */
  async finishRefuteSearch(this: Controller, assetId: string): Promise<void> {
    const progress = await this.searchProgressFor(assetId);
    const cases = progress.candidates.map((item) => `- Round ${item.round ?? '?'}, ${item.direction ?? 'unknown direction'}: ${item.id} ${item.status === 'archived' ? 'rejected by independent verification' : 'failed'}${item.failure ? ` — ${item.failure}` : ''}`);
    for (const round of progress.rounds) for (const direction of round.directions) {
      if (!progress.candidates.some((item) => item.round === round.round && item.direction === direction)) cases.push(`- Round ${round.round}, ${direction}: no plausible candidate.`);
    }
    cases.push(...progress.obstructions.map((item) => `- Obstruction: ${item}`));
    const limitations = `${progress.limitations || 'No limitations were recorded.'}\n\nObject search: ${progress.candidates.length} candidate(s) in ${progress.lastRound} round(s).`;
    await this.writeCheck(assetId, 'no_counterexample_found', cases.join('\n') || '- No candidate was proposed.', limitations);
    await this.event('search_finished', { assetId, mode: 'refute', rounds: progress.lastRound, candidates: progress.candidates.length });
  }

  /** Copy a refute survivor into a draft counterexample (an example with refutes), the form verification and the researcher confirm. */
  async promoteCounterexample(this: Controller, candidate: CandidateInfo, assetId: string): Promise<string> {
    const parsed = parseMarkdown(await this.files.readFile(candidate.file));
    const checks = checkSections(parsed.content);
    const hypotheses = Object.keys(candidate.checks).filter((name) => name !== NEGATED_CONCLUSION);
    const target = parseMarkdown(await this.files.readFile(`${this.paths.assets}/${assetId}.md`)).data;
    const base = `cx_${candidate.id.replace(/^cand_/, '')}`;
    let id = base;
    for (let index = 2; await this.files.exists(`${this.paths.assets}/${id}.md`); index++) id = `${base}_${index}`;
    const body = [
      '', '## Statement', '', candidate.object, '',
      '## Assumptions', '', hypotheses.map((name) => `### ${name}\n\n${checks[name] || '(see the candidate)'}`).join('\n\n') || '(no hypotheses listed)', '',
      '## Calculation', '', checks[NEGATED_CONCLUSION] || '(see the candidate)', '',
      `Promoted from search candidate ${candidate.id}.`, '',
    ].join('\n');
    await this.writeOwned(`${this.paths.assets}/${id}.md`, stringifyMarkdown(body, {
      type: 'example', title: `Counterexample to ${assetId}: ${String(parsed.data.title ?? candidate.id)}`, status: 'draft', source: { kind: 'original' },
      refutes: assetId, depends_on: [], uses_definitions: Array.isArray(target.uses_definitions) ? target.uses_definitions : [], tags: [],
    }));
    await this.event('search_survivor', { assetId, candidateId: candidate.id, exampleId: id });
    return id;
  }

  /** Write the verified construction and its per-property proof into the asset; its specification (the statement) stays as approved. */
  async recordConstruction(this: Controller, assetId: string, candidate: CandidateInfo, verdict: string): Promise<void> {
    const file = `${this.paths.assets}/${assetId}.md`;
    const parsed = parseMarkdown(await this.files.readFile(file));
    const proof = verdict.replace(/^\s*(confirmed|rejected)\b[.:]?\s*/i, '').trim() || verdict.trim();
    const content = `${parsed.content.trimEnd()}\n\n## Construction\n\n${candidate.object.trim()}\n\n## Proof\n\n${proof}\n\nFound by search candidate ${candidate.id} (round ${candidate.round ?? '?'}) and verified independently.\n`;
    const written = stringifyMarkdown(content, parsed.data);
    await this.writeOwned(file, written);
    // The independent check vouches for this proof, as a verified plan does, so auto mode may approve it.
    const state = this.require();
    state.progress[assetId] = { ...state.progress[assetId], constructionProof: evidenceDigest(written) };
    await this.save();
    await this.event('construction_found', { assetId, candidateId: candidate.id });
  }

  /** Independent verification rejected a survivor: it stays on the board as a near-miss. */
  async archiveCandidate(this: Controller, candidateId: string, reason: string): Promise<void> {
    const file = `${this.shared.candidates}/${candidateId}.md`;
    const parsed = parseMarkdown(await this.files.readFile(file));
    parsed.data.status = 'archived';
    const content = sectionContent(parsed.content, 'Failure') ? parsed.content : `${parsed.content.trimEnd()}\n\n## Failure\n\nRejected by independent verification: ${reason.replace(/\s+/g, ' ').trim()}\n`;
    await this.writeOwned(file, stringifyMarkdown(content, parsed.data));
  }

  /** After a round's candidates are recorded: verify a survivor, summarize the round, run the next one, or end the search. */
  async afterSearchRound(this: Controller, assetId: string, finish: Finish): Promise<{ stage: LoopStage; message: string }> {
    const search = this.require().current.search!;
    const progress = await this.searchProgressFor(assetId);
    const survivor = progress.survivors.find((item) => item.round === search.round);
    if (survivor && search.mode === 'refute') {
      const exampleId = await this.promoteCounterexample(survivor, assetId);
      return finish(`Candidate ${survivor.id} passed its own checks and was copied to ${exampleId}. Next: verify it independently.`, 'verify_counterexample', { counterexampleId: exampleId, search: { ...search, candidateId: survivor.id } });
    }
    if (survivor) return finish(`Candidate ${survivor.id} passed its own checks. Next: verify it independently.`, 'verify_construction', { search: { ...search, candidateId: survivor.id } });
    if (!progress.rounds.some((item) => item.round === search.round)) {
      return finish(`Round ${search.round} recorded. Next: summarize it.`, 'search_summary', { counterexampleId: undefined, search: { ...search, candidateId: undefined } });
    }
    const next = await this.nextSearchRound(assetId, search.mode);
    if (next) return finish(`Round ${search.round} found nothing. Next: round ${next.round}.`, 'search', { counterexampleId: undefined, search: next });
    if (search.mode === 'construct') {
      const result = await finish(`Round ${search.round} found nothing.`, 'select', { counterexampleId: undefined });
      return { stage: this.require().stage, message: `${result.message} ${await this.exhaustConstructionSearch(assetId)}` };
    }
    await this.finishRefuteSearch(assetId);
    if (await this.isTentative(assetId)) {
      this.dropConjectureRequest(assetId);
      return finish(`No counterexample found for the conjecture ${assetId} in ${search.round} round(s); its statement goes to the researcher to agree on. Continue with next.`, 'select', { assetId: undefined, counterexampleId: undefined });
    }
    const [nextStage, patch] = await this.afterSurvived(assetId);
    return finish(`No counterexample found for ${assetId} in ${search.round} round(s). Next: ${nextStage === 'plan' ? 'plan' : 'its routes; continue with next'}.`, nextStage, patch);
  }

  /** Researcher confirmed a counterexample: approve the example and deprecate the refuted asset. */
  async confirmCounterexample(this: Controller, exampleId: string, source: string): Promise<string> {
    const file = `${this.paths.assets}/${exampleId}.md`;
    const data = parseMarkdown(await this.files.readFile(file)).data;
    if (data.type !== 'example' || typeof data.refutes !== 'string') throw new Error(`${exampleId} is not a counterexample.`);
    const target = data.refutes as string;
    await this.approve('asset', exampleId, source);
    const targetFile = `${this.paths.assets}/${target}.md`;
    if (await this.files.exists(targetFile)) {
      const parsed = parseMarkdown(await this.files.readFile(targetFile));
      parsed.data.status = 'deprecated';
      await this.writeOwned(targetFile, stringifyMarkdown(parsed.content, parsed.data));
      const approvals = await this.approvals();
      approvals.records = approvals.records.filter((record) => !(record.kind === 'asset' && record.target === target));
      await this.writeApprovals(approvals);
      await this.abandonPlans(target, `Target ${target} was refuted by counterexample ${exampleId} and deprecated.`);
    }
    if (this.state) {
      await this.clearPark(target, `refuted by ${exampleId}`);
      this.state.approvalQueue = this.state.approvalQueue.filter((item) => item.target !== exampleId);
      await this.save();
    }
    await this.event('refuted', { assetId: target, exampleId, source });
    return target;
  }

  async rejectCounterexample(this: Controller, exampleId: string, reason: string, source: string): Promise<void> {
    const file = `${this.paths.assets}/${exampleId}.md`;
    const parsed = parseMarkdown(await this.files.readFile(file));
    parsed.data.status = 'archived';
    const body = hasSection(parsed.content, 'Verdict') ? parsed.content : `${parsed.content.trimEnd()}\n\n## Verdict\n\nrejected: ${reason || 'rejected by the researcher'}\n`;
    await this.writeOwned(file, stringifyMarkdown(body, parsed.data));
    if (this.state) {
      const target = parsed.data.refutes as string | undefined;
      if (target && this.state.parked[target]?.reason === 'counterexample_pending') delete this.state.parked[target];
      this.state.approvalQueue = this.state.approvalQueue.filter((item) => item.target !== exampleId);
      await this.save();
    }
    await this.event('counterexample_rejected', { exampleId, source });
  }

  /** A falsification check covers the asset's current statement; a changed statement needs a new check. */
  isFalsified(this: Controller, assetId: string, raw: string, checks: CheckInfo[]): boolean {
    const digest = statementDigest(raw);
    return checks.some((check) => check.target === assetId && check.statementDigest === digest);
  }

  async writeCheck(this: Controller, assetId: string, outcome: 'no_counterexample_found' | 'counterexample_rejected', cases: string, limitations: string): Promise<string> {
    const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`);
    const provenance = await this.provenance();
    const id = `check_${assetId}_${stamp(provenance.created_at)}_${this.shortId()}`;
    const file = `${this.shared.checks}/${id}.md`;
    await this.writeOwned(file, checkMarkdown(assetId, outcome, cases, limitations, statementDigest(raw), provenance));
    return file;
  }

  /** The falsification checks in the shared checks folder. */
  async checks(this: Controller): Promise<CheckInfo[]> {
    const result: CheckInfo[] = [];
    for (const file of await this.files.listFiles(this.shared.checks)) {
      const info = parseCheck(path.posix.basename(file, '.md'), await this.files.readFile(file).catch(() => ''));
      if (info) result.push(info);
    }
    return result;
  }
}
