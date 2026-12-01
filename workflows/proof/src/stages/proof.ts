import { PROOF_EVIDENCE } from '../protocol';
import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { sectionContent } from '@seek/kernel/protocol/sections';
import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import * as path from 'path';
import type { Controller } from '@seek/kernel/controller/Controller';
import { LoopState, LoopStage } from '@seek/kernel/controller/state';
import { statementDigest, evidenceDigest } from '@seek/kernel/protocol/digests';
import { evidenceText } from '@seek/kernel/protocol/evidence';
import { isApproved } from '@seek/kernel/protocol/records';
import type { InstructionContext, StageFolders, StageReportContext, StageResult, StageSpec, StageWrites } from '@seek/kernel/controller/stages/types';
import { asList, libraryAnalogues, renderAnalogues, renderIdeaGuide } from '@seek/kernel/controller/derive/ResearchContext';
import type { ContextPlanner } from '@seek/kernel/controller/derive/ResearchContext';
import type { Selection } from '@seek/kernel/controller/support';
import type { BatchItemDraft, ChangedFile } from '@seek/kernel/controller/stages/types';
import type { BatchItem } from '@seek/kernel/controller/state';
import { TENTATIVE_TYPE } from '@seek/kernel/protocol/families';
import type { ContextFocus } from '@seek/kernel/controller/derive/ResearchContext';
import type { DriftContext, FreezeInputs, StageChanges } from '@seek/kernel/controller/stages/types';
import type { FrozenInput, ReportOutcome } from '@seek/kernel/controller/state';

/** A proof stage stops applying when its result is gone, approved, set aside, or a conjecture (which is searched, never proved). */
export function notForConjecture(this: Controller, _state: LoopState, target: Record<string, any> | undefined, fallback: boolean): boolean {
  return fallback || target?.type === TENTATIVE_TYPE;
}

/** A plan or its execution: the statement to prove, the plan, and what it rests on; planning also sees the failed plans and ideas. */
function attemptPack({ focus, sources, target, excluded, add, asset, deps, definitionsOf, text }: ContextPlanner): void {
  if (!target) return;
  asset(target, 'statement', 0, 'the statement to prove (frozen)');
  const current = focus.planId ? sources.plans.get(focus.planId) : undefined;
  if (current) add('plan', current.id, current.file, 'all', 0, focus.stage === 'execute' ? 'the plan to execute' : 'the pending plan to execute instead of writing a new one');
  // Before dependencies, so a result both used and adapted shows its proof.
  for (const id of asList(current?.data.adapts)) asset(id, 'all', 1, 'result whose proof the plan adapts');
  for (const dep of deps(target)) asset(dep, 'statement', 1, 'dependency, used as a black box');
  definitionsOf([target], 1, 2);
  if (focus.stage === 'plan') {
    for (const plan of sources.plans.values()) {
      if (plan.data.target_asset !== target || plan.id === focus.planId) continue;
      if (plan.data.type === 'plan' && plan.data.status === 'failed') add('plan', plan.id, plan.file, ['Goal', 'Failure'], 2, 'failed plan: name it under ## Difference from failed plans');
      else if (plan.data.type === 'plan' && plan.data.status === 'succeeded') add('plan', plan.id, plan.file, ['Outcome'], 3, 'earlier successful attempt');
    }
    // Open linked ideas, whether or not a plan used them; dead ends and ideas from similar results come in the idea guide.
    for (const idea of sources.ideas.values()) if (idea.data.status === 'draft' && asList(idea.data.related_assets).includes(target)) add('idea', idea.id, idea.file, 'summary', 3, 'related idea');
    const analogues = libraryAnalogues(target, sources);
    if (analogues.length && !current) {
      text('library_analogues', 2, 'known results resembling the target', renderAnalogues(analogues, { heading: PROOF_EVIDENCE.headings[0], words: PROOF_EVIDENCE.words }));
    }
    const guide = current ? '' : renderIdeaGuide(target, sources, PROOF_EVIDENCE.words);
    if (guide) {
      text('idea_guide', 2, 'ideas from similar results, dead ends, and observations to promote', guide);
    }
    excluded.push('proofs of dependencies', 'full checklists of failed plans (show <plan> for one when needed)');
  } else {
    excluded.push('other plans and ideas', 'proofs of dependencies');
    if (sources.style?.trim()) {
      text('proof_style', 1, 'how the researchers want proofs written: follow it', sources.style.trim());
    }
  }
}

/** The statement and the proof to verify, and what the proof may use as a black box. */
function proofCheckPack({ target, excluded, asset, deps, definitionsOf }: ContextPlanner): void {
  if (!target) return;
  asset(target, 'all', 0, 'the statement and the proof to verify');
  for (const dep of deps(target)) asset(dep, 'statement', 1, 'dependency the proof may use as a black box');
  definitionsOf([target], 1, 2);
  excluded.push('the plan and its reasoning (verify the proof as written)', 'proofs of dependencies');
}

/** One proof attempt: the plan, its execution, and the independent check of the proof. */
export const proofStages = {
  plan: {
    kind: 'work', perTarget: true, batchable: true, keeps: ['repair'], draftsPlans: true, context: { budget: 16000, worker: 'deep' },
    pack: attemptPack,
    stale: notForConjecture,
    async begin(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): Promise<void> {
      if (selection.stage !== 'plan') return;
      patch.planId = await this.pendingPlan(selection.assetId);
      patch.repair = selection.repair;
    },
    /** A plan that already exists is executed instead. */
    async batchItem(this: Controller, selection: Selection, item: number): Promise<BatchItemDraft | undefined> {
      if (selection.stage !== 'plan') return undefined;
      const assetId = selection.assetId;
      const pending = await this.pendingPlan(assetId);
      if (!pending) return { item, stage: 'plan', assetId, ...(selection.repair ? { repair: selection.repair } : {}) };
      const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`).catch(() => '');
      const repair = await this.repairGapOf(pending);
      return { item, stage: 'execute', assetId, planId: pending, ...(raw ? { statementDigest: statementDigest(raw) } : {}), ...(repair ? { repair } : {}) };
    },
    /** A plan item owns the plan it writes for its result. */
    async itemOwns(this: Controller, item: BatchItem, file: string): Promise<boolean> {
      if (path.posix.dirname(file) !== this.paths.plans) return false;
      try { return parseMarkdown(await this.files.readFile(file)).data.target_asset === item.assetId; } catch { return false; /* unreadable: the item's rules report it */ }
    },
    validateFile(this: Controller, { state, stage, file, data, modified, inLibrary, folders, isIn }: ChangedFile): string[] {
      const problems: string[] = [];
      if (modified && !inLibrary && !isIn(folders.ideas) && !(isIn(folders.plans) && data.status === 'pending')) problems.push(`${file}: existing files may not be changed during ${stage}.`);
      if (isIn(folders.plans) && data.target_asset !== state.current.assetId) problems.push(`${file}: plan targets ${data.target_asset}, not ${state.current.assetId}.`);
      return problems;
    },
    // Being stuck without a new approach is report none at the plan stage; a question there is a genuine one, unless it names the failures.
    questionKind: (question: string) => (question.toLowerCase().includes('fail') ? 'blocked' : 'discussion'),
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.plans] };
    },
    instruction(this: Controller, state: LoopState, { asset, input, report }: InstructionContext): string {
      const requested = state.current.assetId ? state.progress[state.current.assetId]?.changesRequested : undefined;
      if (state.current.repair && !state.current.planId) return `Stage plan for asset ${asset}: a repair of the researcher's own proof, which they asked the loop to complete. The independent check found: ${state.current.repair}\nUse the plan-proof skill (Repairing a proof). Read the proof as written (${LOOP_COMMAND} show ${asset} --section Proof). Write one new pending plan in ${this.paths.plans}/ that closes this gap and keeps the researcher's argument: the steps that hold stay as they are, and the checklist covers only what the gap needs (the missing case, estimate, or lemma, proved inside the proof). Goal with the target link, Plan checklist, Verification, Assumed definitions; with failed repair plans present also ## Difference from failed plans. Do not edit the asset: the loop keeps the proof as written in the plan. If the gap cannot be closed without changing the statement, write no plan and report none --summary "<what the statement would need>".${input}${report('complete --plan <id>|none|question')}`;
      return `Stage plan for asset ${asset}. Use the plan-proof skill. ${state.current.planId ? `Execute the existing pending plan ${state.current.planId} instead of writing a new one: report complete --plan ${state.current.planId}.` : `First check the pack's library analogues: a known result proving a version of this statement can be adapted (list it under adapts) instead of proving from scratch. Write one new pending plan in ${this.paths.plans}/ (Goal with the target link, Plan checklist, Verification, Assumed definitions; with an adapted result also ## Adapted from; with failed plans present also ## Difference from failed plans, one bullet per failed plan ID). If no genuinely new approach is in sight, write no plan and report none --summary "<what the failed plans show and why nothing new is in sight>": it spends no attempt, and the result counts as stuck.`}${requested ? `\nThe researcher requested changes: ${requested}` : ''}${input}${report(state.current.planId ? 'complete --plan <id>|question' : 'complete --plan <id>|none|question')}`;
    },
    async report(this: Controller, { state, report, run, finish, validated }: StageReportContext): Promise<StageResult> {
      if (report.outcome === 'none') return this.noNewPlan(await validated(), report.summary, finish, Boolean(run));
      if (report.outcome !== 'complete') throw new Error('plan outcome must be complete --plan <id>, none, or question.');
      const { added } = await validated();
      const assetId = state.current.assetId!;
      const newPlans = added.filter((file) => path.posix.dirname(file) === this.paths.plans);
      if (newPlans.length > 1) throw new Error(`Write one plan per plan stage; found ${newPlans.length} new plans (${newPlans.join(', ')}). Keep the best one and record the others as ideas.`);
      const planId = report.planId ?? state.current.planId ?? added.filter((file) => path.posix.dirname(file) === this.paths.plans).map((file) => path.posix.basename(file, '.md'))[0];
      if (!planId) throw new Error('Planning did not produce a plan; pass --plan <id>.');
      const plan = parseMarkdown(await this.files.readFile(`${this.paths.plans}/${planId}.md`));
      if (plan.data.type !== 'plan' || plan.data.status !== 'pending' || plan.data.target_asset !== assetId) throw new Error(`${planId} must be a pending plan targeting ${assetId}.`);
      const assetRaw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`);
      const repair = await this.repairWork(assetId, assetRaw);
      if (repair?.stage === 'plan' && repair.repair) await this.markRepairPlan(planId, assetRaw, repair.repair);
      state.progress[assetId] = { ...state.progress[assetId], changesRequested: undefined };
      state.current.statementDigest = statementDigest(assetRaw);
      state.researcherInput = undefined;
      return finish(`Plan ${planId} recorded${repair?.stage === 'plan' ? ' (a repair of the researcher\'s proof)' : ''}. Next: execute it.`, 'execute', { planId, ...(repair?.stage === 'plan' && repair.repair ? { repair: repair.repair } : {}) });
    },
  },
  execute: {
    kind: 'work', perTarget: true, keeps: ['repair'], context: { budget: 30000, worker: 'deep' },
    pack: attemptPack,
    stale: notForConjecture,
    /** An execution item owns its target's proof. */
    async itemOwns(this: Controller, item: BatchItem, file: string): Promise<boolean> {
      return file === `${this.paths.assets}/${item.assetId}.md`;
    },
    validateFile(this: Controller, { state, file, data, folders, isIn }: ChangedFile): string[] {
      const problems: string[] = [];
      if (isIn(folders.assets) && file !== `${folders.assets}/${state.current.assetId}.md`) problems.push(`${file}: execution may change only its target asset.`);
      if (isIn(folders.plans) && file !== `${folders.plans}/${state.current.planId}.md`) problems.push(`${file}: execution may change only its active plan.`);
      if (isIn(folders.plans) && data.target_asset !== state.current.assetId) problems.push(`${file}: plan targets ${data.target_asset}, not ${state.current.assetId}.`);
      return problems;
    },
    async validate(this: Controller, { state, folders }: StageChanges): Promise<string[]> {
      if (!state.current.assetId) return [];
      const file = `${folders.assets}/${state.current.assetId}.md`;
      const raw = await this.files.readFile(file).catch(() => '');
      const frozen = state.current.statementDigest;
      return raw && frozen && statementDigest(raw) !== frozen ? [`${file}: the statement changed during execution. Restore it; a new statement needs a new asset ID.`] : [];
    },
    charges: (outcome: ReportOutcome) => outcome === 'proved' || outcome === 'failed',
    async freeze(this: Controller, current: LoopState['current'], { result, inputs }: FreezeInputs): Promise<FrozenInput[] | undefined> {
      if (!current.assetId) return undefined;
      // Execution writes the proof itself, and its own statement is held fixed by the stage rules: it works from what the result rests on.
      await result(current.assetId, []);
      return inputs.filter((input) => input.id !== current.assetId);
    },
    async afterDrift(this: Controller, { state, list, notOurs }: DriftContext): Promise<string | undefined> {
      const assetId = state.current.assetId;
      if (!assetId) return undefined;
      const planId = state.current.planId;
      if (planId) {
        const planFile = `${this.paths.plans}/${planId}.md`;
        const raw = await this.files.readFile(planFile).catch(() => '');
        if (raw) {
          const plan = parseMarkdown(raw);
          plan.data.status = 'abandoned';
          const note = `Set aside: ${list} changed during execution, so this execution worked against an earlier version. Not counted as a failed approach.`;
          await this.writeOwned(planFile, stringifyMarkdown(`${plan.content.trimEnd()}\n\n## ${sectionContent(plan.content, 'Failure') ? 'Superseded' : 'Failure'}\n\n${note}\n`, plan.data));
        }
      }
      await this.setStage('plan', { planId: await this.pendingPlan(assetId), statementDigest: undefined });
      return `${list} changed during execution, so this execution worked against an earlier version. ${planId ? `Plan ${planId} is set aside (not counted as a failed approach); ` : ''}${assetId} is planned anew against the current version, and any draft proof stays in it for reference. ${notOurs} Continue with next.`;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.plans, folders.assets] };
    },
    instruction(this: Controller, state: LoopState, { asset, report }: InstructionContext): string {
      if (state.current.repair) return `Stage execute plan ${state.current.planId} for asset ${asset}: a repair of the researcher's proof. Use the execute-proof skill (Repairing a proof). The gap: ${state.current.repair}\nFollow the checklist; tick boxes only for established steps. Success: replace ## Proof in the asset with the complete repaired proof, keeping the researcher's steps and wording wherever they hold and changing only what the gap needs (statement unchanged, status draft); set the plan status succeeded and add ## Outcome saying what was added or changed. The proof as written stays in the plan under ## Previous proof: never edit that section. Obstruction: leave the asset's proof as it is, set the plan status failed with ## Failure. Never set status approved.${report('proved|failed|question')}`;
      return `Stage execute plan ${state.current.planId} for asset ${asset}. Use the execute-proof skill. Follow the checklist; tick boxes only for established steps. A result the plan adapts comes with its proof in the pack: follow it and check each changed step, rather than proving the step anew. Success: write the complete proof under ## Proof in the asset (statement unchanged, status draft), then set the plan status succeeded and add ## Outcome. Obstruction: set the plan status failed with ## Failure. Never set status approved.${report('proved|failed|question')}`;
    },
    async report(this: Controller, { state, report, run, finish, validated }: StageReportContext): Promise<StageResult> {
      await validated();
      const assetId = state.current.assetId!;
      const planId = state.current.planId!;
      const plan = parseMarkdown(await this.files.readFile(`${this.paths.plans}/${planId}.md`));
      if (report.outcome === 'proved') {
        const asset = parseMarkdown(await this.files.readFile(`${this.paths.assets}/${assetId}.md`));
        if (plan.data.type !== 'plan' || plan.data.status !== 'succeeded' || !sectionContent(plan.content, 'Outcome')) throw new Error(`${planId} must get status succeeded and a ## Outcome.`);
        if (!evidenceText(asset.content)) throw new Error(`${assetId} needs the proof under ## Proof.`);
        if (asset.data.status !== 'draft') throw new Error(`${assetId} must stay draft until the researcher approves it.`);
        // Tie the succeeded plan to the proof it produced; a later proof edit shows the plan as outdated.
        const assetRaw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`);
        if (plan.data.purpose === 'repair' && evidenceDigest(assetRaw) === plan.data.repairs_proof_digest) throw new Error(`The proof of ${assetId} is unchanged: write the repaired proof under ## Proof in the asset, closing the gap named in ${planId}.`);
        plan.data.proof_digest = evidenceDigest(assetRaw);
        // What the proof stands on, so auto mode can tell when a statement it relied on changed.
        plan.data.statement_digest = statementDigest(assetRaw);
        plan.data.dependency_digests = await this.dependencyDigests(asset.data) ?? {};
        // Only a confirmed verification of this proof stamps it.
        delete plan.data.verified_proof_digest;
        await this.writeOwned(`${this.paths.plans}/${planId}.md`, stringifyMarkdown(plan.content, plan.data));
        for (const definition of report.assumedDefinitions ?? []) if (await this.files.exists(`${this.paths.definitions}/${definition}.md`)) await this.enqueueApproval('definition', definition, `Used by the proof of ${assetId}.`);
        delete state.current.statementDigest;
        if ((await this.loopSettings()).rigor.verifyProofs === 'agent') return finish(`Proof recorded for ${assetId}. Next: verify it independently.`, 'verify_proof', { planId });
        await this.enqueueApproval('asset', assetId, `${plan.data.purpose === 'repair' ? `Your proof, repaired by ${planId} where the check found a gap (your version is kept in the plan)` : `Proof from ${planId}`}${report.assumedDefinitions?.length ? `; uses draft definitions ${report.assumedDefinitions.join(', ')}` : ''}.`);
        if ((await this.autoApproveQueued()).includes(`asset:${assetId}`)) return finish(`Proof recorded for ${assetId} and approved automatically (auto mode). Continue with next.`, 'select', { assetId: undefined, planId: undefined });
        return finish(`Proof recorded for ${assetId}. Call request_approval(kind: "asset", target: "${assetId}") and continue with next.`, 'select', { assetId: undefined, planId: undefined });
      }
      if (report.outcome !== 'failed') throw new Error('execute outcome must be proved, failed, or question.');
      if (plan.data.type !== 'plan' || plan.data.status !== 'failed' || !sectionContent(plan.content, 'Failure')) throw new Error(`${planId} must have status failed and a ## Failure section.`);
      if (plan.data.purpose === 'repair') await this.restoreRepairedProof(assetId, plan.content);
      delete state.current.statementDigest;
      return this.afterFailedPlan(assetId, planId, `Plan ${planId} failed`, finish, Boolean(run));
    },
  },
  verify_proof: {
    kind: 'check', perTarget: true, batchable: true, checksEvidence: true, keeps: ['recheck', 'repair'], context: { budget: 20000, worker: 'deep' },
    pack: proofCheckPack,
    packNotes: (focus: ContextFocus) => (focus.recheck?.length ? [`Re-check: ${focus.recheck.join(', ')} changed since this proof was written or last checked. The pack shows their current text. Check every step that uses them against it: a step that held for the old text may not hold now.`] : []),
    focus: (state: LoopState) => (state.current.recheck?.length ? { recheck: state.current.recheck } : {}),
    stale(this: Controller, state: LoopState, target: Record<string, any> | undefined): boolean {
      const assetId = state.current.assetId;
      if (!assetId) return false;
      // A re-check of an approved result marked for re-check runs on an approved asset.
      const recheckingApproved = Boolean(state.current.recheck?.length) && target?.status === 'approved';
      return !target || (target.status !== 'draft' && !recheckingApproved) || Boolean(state.parked[assetId]) || target.type === TENTATIVE_TYPE;
    },
    async begin(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): Promise<void> {
      if (selection.stage !== 'verify_proof') return;
      patch.planId = selection.planId;
      patch.recheck = selection.recheck?.length ? selection.recheck : undefined;
      // A re-check writes a fresh verdict: the earlier one stays in the plan under another heading, so it cannot pass for the new one.
      if (selection.recheck?.length) await this.setAsideVerdict(selection.planId);
    },
    async batchItem(this: Controller, selection: Selection, item: number): Promise<BatchItemDraft | undefined> {
      if (selection.stage !== 'verify_proof') return undefined;
      if (selection.recheck?.length) await this.setAsideVerdict(selection.planId);
      return { item, stage: 'verify_proof', assetId: selection.assetId, planId: selection.planId, ...(selection.recheck?.length ? { recheck: selection.recheck } : {}) };
    },
    validateFile(this: Controller, { state, file, data, folders, isIn }: ChangedFile): string[] {
      return isIn(folders.plans) && (file !== `${folders.plans}/${state.current.planId}.md` || data.status !== 'succeeded') ? [`${file}: verification may only add ## Verdict to the plan ${state.current.planId}, leaving its status succeeded.`] : [];
    },
    async freeze(this: Controller, current: LoopState['current'], { result, inputs }: FreezeInputs): Promise<FrozenInput[] | undefined> {
      if (!current.assetId) return undefined;
      await result(current.assetId, ['statement', 'proof']);
      return inputs;
    },
    async afterDrift(this: Controller, { state }: DriftContext): Promise<undefined> {
      if (state.current.planId) await this.setAsideVerdict(state.current.planId);
      return undefined;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.plans] };
    },
    instruction(this: Controller, state: LoopState, { asset, report }: InstructionContext): string {
      return `Stage verify_proof for asset ${asset} (plan ${state.current.planId}).${state.current.recheck?.length ? ` This is a re-check: ${state.current.recheck.join(', ')} changed since the proof was written or last checked; check every step that uses them against their current text (the pack notes it).` : ''} Use the verify-proof skill. Check the ## Proof in the pack against the statement, step by step, as a referee would: every step follows, every hypothesis of a cited result holds, nothing is assumed that the statement does not give. Do not read the plan's reasoning. Add ## Verdict to ${this.paths.plans}/${state.current.planId}.md: first line confirmed or rejected; for rejected, name the first step that fails and why. Change nothing else; never edit ${asset}.${report('confirmed|rejected|question')}`;
    },
    async report(this: Controller, { state, report, run, finish, validated }: StageReportContext): Promise<StageResult> {
      await validated();
      const assetId = state.current.assetId!;
      const planId = state.current.planId!;
      const planFile = `${this.paths.plans}/${planId}.md`;
      const plan = parseMarkdown(await this.files.readFile(planFile));
      const verdict = sectionContent(plan.content, 'Verdict');
      if (!verdict) throw new Error(`${planId} needs a ## Verdict.`);
      if (report.outcome === 'confirmed') {
        if (!/^confirmed\b/i.test(verdict)) throw new Error(`## Verdict of ${planId} must begin with confirmed.`);
        const assetRaw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`);
        // The verdict covers the versions frozen when the check began (the drift check above found them unchanged), never what is read now.
        const frozenProof = this.frozenPart(assetId, 'proof');
        if (frozenProof && (evidenceDigest(assetRaw) !== frozenProof || statementDigest(assetRaw) !== this.frozenPart(assetId, 'statement'))) throw new Error(`${assetId} changed while the verdict was being recorded. Run ${LOOP_COMMAND} next.`);
        plan.data.verified_proof_digest = frozenProof ?? evidenceDigest(assetRaw);
        const assetData = parseMarkdown(assetRaw).data;
        const checkedAgainst = state.current.inputs ? this.frozenDependencies(assetId) : await this.dependencyDigests(assetData);
        if (checkedAgainst) plan.data.dependency_digests = checkedAgainst;
        await this.writeOwned(planFile, stringifyMarkdown(plan.content, plan.data));
        const recheck = state.current.recheck;
        await this.event('proof_verified', { assetId, planId, ...(recheck?.length ? { recheck } : {}) });
        if (recheck?.length && assetData.status === 'approved' && isApproved((await this.approvals()).records, 'asset', assetId, assetRaw)) {
          // An approved result marked for re-check: it stays approved, and the mark goes.
          await this.clearRecheckByAgent(assetId);
          return finish(`The proof of ${assetId} still holds after ${recheck.join(', ')} changed (independent re-check); its re-check mark is cleared. Continue with next.`, 'select', { assetId: undefined, planId: undefined });
        }
        const rewrite = plan.data.purpose === 'rewrite';
        if (rewrite) await this.finishRewrite(assetId, plan.content, plan.data, assetRaw);
        await this.enqueueApproval('asset', assetId, rewrite ? 'Proof reworded at your request in the teaching chat, verified independently.' : plan.data.purpose === 'repair' ? `Your proof, repaired by ${planId} where the check found a gap and verified independently (your version is kept in the plan).` : `Proof from ${planId}, verified independently.`);
        if ((await this.autoApproveQueued()).includes(`asset:${assetId}`)) return finish(`Proof of ${assetId} verified independently and approved automatically (auto mode). Continue with next.`, 'select', { assetId: undefined, planId: undefined });
        return finish(`Proof of ${assetId} verified independently. Call request_approval(kind: "asset", target: "${assetId}") and continue with next.`, 'select', { assetId: undefined, planId: undefined });
      }
      if (report.outcome !== 'rejected') throw new Error('verify_proof outcome must be confirmed, rejected, or question.');
      if (!/^rejected\b/i.test(verdict)) throw new Error(`## Verdict of ${planId} must begin with rejected.`);
      // A rejected rewording costs nothing: the verified proof it would have replaced comes back.
      if (plan.data.purpose === 'rewrite') return finish(await this.rejectRewrite(assetId, planId), 'select', { assetId: undefined, planId: undefined });
      if (state.current.recheck?.length) return finish(await this.rejectStaleProof(assetId, planId, state.current.recheck), 'select', { assetId: undefined, planId: undefined });
      await this.rejectProof(assetId, planId);
      if (plan.data.purpose === 'repair') await this.restoreRepairedProof(assetId, plan.content);
      return this.afterFailedPlan(assetId, planId, `Independent verification rejected the proof from ${planId}`, finish, Boolean(run));
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
