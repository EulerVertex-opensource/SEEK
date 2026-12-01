import { parseMarkdown } from '../protocol/frontmatter';
import { ApprovalKind, ApprovalRequest, LoopQuestion, QuestionKind } from './state';
import { approvalDigest, isApproved } from '../protocol/records';
import { researchDigest, statementDigest } from '../protocol/digests';
import { approvalKind, nodeChecks, questionKind, workflows } from './workflows';
import { AutoApprovePolicy, AutoApproveRule } from '../protocol/settings';
import { AUTONOMOUS_AUTO_APPROVE } from '../protocol/loopSettings';
import { projectSection } from '../protocol/project';
import { latestDirection } from '../store/ResearchRecords';
import { AcceptanceFacts, autoAcceptanceRule, combineRules } from '../contracts/acceptance';
import { ResultKind, findNodeFile, locateNodeFile } from '../store/registry';
import { withCheckNote } from './support';
import type { Controller } from './Controller';
import { WORDS } from '../protocol/vocabulary';
import { QUESTION_IDEA_KIND } from '../protocol/families';
import { evidenceWords } from '../protocol/evidence';

/**
 * Questions to the researcher and the approval queue, with acceptance by an enabled rule (contracts/acceptance.ts).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Questions {

  // ---------- questions and approval queue ----------

  async askQuestion(this: Controller, kind: QuestionKind, prompt: string, options: { assetId?: string; options?: string[]; timeoutSec?: number } = {}): Promise<LoopQuestion> {
    const state = this.require();
    const question: LoopQuestion = { id: this.id(), kind, prompt, assetId: options.assetId ?? state.current.assetId, options: options.options, createdAt: this.now(), timeoutSec: options.timeoutSec };
    state.pendingQuestion = question;
    await this.save();
    await this.event('question', { kind, assetId: question.assetId, questionId: question.id });
    return question;
  }

  async answerQuestion(this: Controller, questionId: string, decision: 'answer' | 'skip', text: string, source: string): Promise<void> {
    const state = this.require();
    const question = state.pendingQuestion?.id === questionId ? state.pendingQuestion : undefined;
    if (!question) {
      // Late answer to an expired question: keep it for the agent to pick up, and settle the question idea it left behind.
      state.answers.push({ questionId, decision, text, answeredAt: this.now(), source });
      if (decision === 'answer' && text.trim()) await this.resolveQuestionIdeas(questionId, text.trim());
      await this.save();
      await this.event('question_answered', { questionId, decision, hasText: Boolean(text.trim()), late: true });
      return;
    }
    state.pendingQuestion = undefined;
    state.answers.push({ questionId, decision, text, answeredAt: this.now(), source, consumed: true });
    await this.event('question_answered', { questionId, kind: question.kind, decision, hasText: Boolean(text.trim()) });
    const assetId = question.assetId;
    if (decision === 'answer' && text.trim()) state.researcherInput = { kind: question.kind, text: text.trim(), at: this.now() };
    if (decision === 'answer' && text.trim() && question.kind === 'discussion') {
      const decisionId = await this.writeDecision('answer', assetId ?? 'project', `${question.prompt}\n\n${text.trim()}`);
      await this.resolveQuestionIdeas(questionId, undefined, decisionId);
    }
    if (question.kind === 'goals') {
      if (decision === 'answer' && text.trim()) await this.setStage('draft_project');
      else if (projectSection(await this.files.readFile(this.paths.projectMd).catch(() => ''), 'Main Problem')) await this.setStage('draft_project');
      else await this.setStage('waiting');
    } else if (question.kind === 'blocked' && assetId) {
      // The target's workflow says what the direction's record carries and how the target resumes (Workflow.stuck).
      const stuck = (await this.workflowFor(await this.typeOf(assetId)))?.stuck;
      if (decision === 'answer' && text.trim()) {
        state.progress[assetId] = { ...state.progress[assetId], changesRequested: undefined };
        // The decision record is the one home of a direction (plan packs read the latest one). It answers every failed plan so far; the shared record resets the failure count on every machine.
        await this.writeDecision('direction', assetId, text, { failedPlansAtDirection: await this.failedPlans(assetId), ...(await stuck?.record.call(this, assetId)) });
        delete state.parked[assetId];
        await this.resumeStuck(assetId);
      } else {
        // With "retry", the agent gets one new approach of its own per stuck episode; a second time it is set aside.
        if ((await this.loopSettings()).rigor.whenStuck === 'retry' && latestDirection(await this.decisions(), assetId)?.reason !== 'agent_retry') {
          await this.writeDecision('direction', assetId, 'No direction from the researcher. Try one genuinely different approach of your own, unlike every failed one; if it fails too, the result is set aside.', { reason: 'agent_retry', failedPlansAtDirection: await this.failedPlans(assetId), ...(await stuck?.record.call(this, assetId)) });
          delete state.parked[assetId];
          await this.event('agent_retry', { assetId });
          await this.resumeStuck(assetId);
          return;
        }
        await this.park(assetId, (await stuck?.parkReason.call(this, assetId)) ?? 'three_failures', 'no new direction from the researcher');
        await this.setStage('select');
      }
    } else if (questionKind(question.kind) && (await questionKind(question.kind)!.answer.call(this, question, decision, text)) !== false) {
      // A question a workflow added: its answer moved the loop on.
    } else {
      if (decision === 'skip' || !text.trim()) {
        await this.saveIdea(`Open question: ${question.prompt.slice(0, 60)}`, `${question.prompt}\n\nThe researcher did not answer; the agent proceeded with its stated default.`, assetId ? [assetId] : [], 'agent', ['open-question'], QUESTION_IDEA_KIND, { question_id: questionId });
      }
      await this.save();
    }
  }

  async expireQuestion(this: Controller, questionId: string): Promise<void> {
    const state = this.require();
    if (state.pendingQuestion?.id !== questionId) return;
    state.pendingQuestion.expiredAt = this.now();
    await this.save();
    await this.event('question_expired', { questionId, kind: state.pendingQuestion.kind });
  }

  /**
   * A question past its timeout resolves as unanswered when the researcher's
   * setting says the agent goes on with its default; with "wait" it stays open.
   * Returns whether it resolved one. Callers: next, report, and the extension's
   * health check, so a question the loop raised itself never hangs forever.
   */
  async resolveOverdueQuestion(this: Controller, now = Date.now()): Promise<boolean> {
    const question = this.state?.pendingQuestion;
    if (!question?.timeoutSec) return false;
    if ((await this.loopSettings()).rigor.unansweredQuestions !== 'default') return false;
    if (now - Date.parse(question.createdAt) < question.timeoutSec * 1000) return false;
    await this.event('question_expired', { questionId: question.id, kind: question.kind });
    await this.autoResolveQuestion(question.id);
    return true;
  }

  /** Auto-mode resolution when a timed question got no answer. */
  async autoResolveQuestion(this: Controller, questionId: string): Promise<void> {
    const state = this.require();
    const question = state.pendingQuestion;
    if (!question || question.id !== questionId) return;
    await this.answerQuestion(questionId, 'skip', '', 'timeout');
  }

  async enqueueApproval(this: Controller, kind: ApprovalKind, target: string, reason: string): Promise<ApprovalRequest> {
    // The project has one approval record, keyed `project`; agents may name it by its path.
    if (kind === 'project') target = 'project';
    // A result of an imported package is reviewed with its package, once.
    if (kind === 'asset' || kind === 'definition' || kind === 'citation') {
      const alias = await this.importedPackageOf(kind === 'definition' ? 'definition' : 'asset', target);
      if (alias) return this.enqueueApproval('package', alias, await this.packageReason(alias));
    }
    const state = this.require();
    let digest: string;
    if (kind === 'package') {
      digest = (await this.packageLock(target).catch(() => undefined))?.digest ?? '';
    } else if (approvalKind(kind)?.digest) {
      digest = await approvalKind(kind)!.digest!.call(this, target);
    } else {
      const raw = kind === 'project' ? await this.files.readFile(this.paths.projectMd).catch(() => '') : await this.files.readFile(await this.nodeFile(kind === 'definition' ? 'definition' : 'asset', target)).catch(() => '');
      digest = raw ? approvalDigest(raw, kind === 'project' ? 'project' : kind === 'definition' ? 'definition' : 'asset') : '';
    }
    const existing = state.approvalQueue.find((item) => item.kind === kind && item.target === target);
    if (existing?.digest === digest) return existing;
    // The researcher reviews with the independent check's verdict on this version, when there is one.
    let note = '';
    for (const workflow of workflows()) if (!note && workflow.approvalNote) note = await workflow.approvalNote.call(this, kind, target);
    reason = withCheckNote(reason, note);
    if (existing) {
      existing.digest = digest; existing.reason = reason; existing.requestedAt = this.now(); await this.save();
      return existing;
    }
    const request: ApprovalRequest = { id: this.id(), kind, target, digest, reason, requestedAt: this.now() };
    state.approvalQueue.push(request);
    await this.save();
    await this.event('approval_requested', { kind, target, requestId: request.id });
    return request;
  }

  async resolveApproval(this: Controller, requestId: string, decision: 'approved' | 'changes_requested' | 'later', text: string, source: string): Promise<ApprovalRequest> {
    const state = this.require();
    const request = state.approvalQueue.find((item) => item.id === requestId);
    if (!request) throw new Error('This approval request is no longer pending.');
    await this.event('approval_resolved', { requestId, kind: request.kind, target: request.target, decision, hasText: Boolean(text.trim()) });
    if (decision === 'later') return request;
    if (decision === 'approved') {
      await this.approveRequest(request, source);
      if (request.kind === 'project' && this.state?.stage === 'review_project') await this.setStage('select');
      // A researcher's approval can unblock auto approvals that waited on it (a dependency, say).
      await this.autoApproveQueued();
      return request;
    }
    state.approvalQueue = state.approvalQueue.filter((item) => item.id !== requestId);
    state.researcherInput = { kind: `changes:${request.kind}:${request.target}`, text: text.trim() || 'Revise and resubmit.', at: this.now() };
    if (request.kind === 'asset') {
      const raw = await this.files.readFile(`${this.paths.assets}/${request.target}.md`).catch(() => '');
      await this.writeDecision('changes_requested', request.target, text.trim() || `Revise the ${evidenceWords(await this.typeOf(request.target), await this.workflowChoice()).evidence}.`, { digest: raw ? researchDigest(raw, 'asset') : undefined });
    }
    const reject = approvalKind(request.kind)?.reject;
    if (request.kind === 'project') await this.setStage('draft_project');
    else if (reject) await reject.call(this, request.target, text, source);
    else {
      state.progress[request.target] = { ...state.progress[request.target], changesRequested: text.trim() || `Revise the ${evidenceWords(await this.typeOf(request.target), await this.workflowChoice()).evidence}.` };
      await this.clearPark(request.target, 'changes requested');
      await this.setStage('select');
    }
    return request;
  }

  async approveRequest(this: Controller, request: ApprovalRequest, source: string): Promise<void> {
    const added = approvalKind(request.kind);
    if (request.kind === 'project') await this.approve('project', 'project', source);
    else if (request.kind === 'definition') await this.approve('definition', request.target, source);
    else if (request.kind === 'package') await this.approvePackage(request.target, source);
    else if (added) await added.approve.call(this, request.target, source);
    else await this.approve('asset', request.target, source);
  }

  /**
   * Queue an approval for the researcher, or grant it when auto mode covers it.
   * Used by the MCP request_approval tool; an approval that is already current is not queued again.
   */
  async requestApproval(this: Controller, kind: ApprovalKind, target: string, reason: string): Promise<{ status: 'queued' | 'auto_approved' | 'already_approved'; request?: ApprovalRequest }> {
    if (await this.isCurrentlyApproved(kind, target)) return { status: 'already_approved' };
    const request = await this.enqueueApproval(kind, target, reason);
    await this.autoApproveQueued();
    return { status: this.require().approvalQueue.some((item) => item.id === request.id) ? 'queued' : 'auto_approved', request };
  }

  async isCurrentlyApproved(this: Controller, kind: ApprovalKind, target: string): Promise<boolean> {
    if (kind === 'project') return this.isProjectApproved();
    if (kind === 'package') return (await this.packageStatus(target)).approved;
    const added = approvalKind(kind)?.isApproved;
    if (added) return added.call(this, target);
    const recordKind = kind === 'definition' ? 'definition' : 'asset';
    const raw = await this.files.readFile(await this.nodeFile(recordKind, target)).catch(() => '');
    if (!raw) return false;
    try { if (parseMarkdown(raw).data.status !== 'approved') return false; } catch { return false; }
    return isApproved((await this.approvals()).records, recordKind, target, raw);
  }

  /**
   * Grant every queued request that auto mode covers, repeating while one
   * approval unblocks another (a dependency before its dependant). Returns
   * `kind:target` for each request granted.
   */
  async autoApproveQueued(this: Controller): Promise<string[]> {
    if (!this.state?.approvalQueue.length) return [];
    const settings = await this.loopSettings();
    const policy = settings.autonomy.enabled ? AUTONOMOUS_AUTO_APPROVE : settings.autoApprove;
    if (!policy.enabled) return [];
    const granted: string[] = [];
    // Each request is granted at most once per call, so a queue that fails to shrink cannot loop forever.
    const done = new Set<string>();
    for (let progress = true; progress;) {
      progress = false;
      // Read the queue afresh: approving edits `this.state`, which a reload may have replaced since the call began.
      for (const request of [...this.require().approvalQueue]) {
        if (done.has(request.id) || !this.require().approvalQueue.some((item) => item.id === request.id)) continue;
        const rule = await this.autoRule(request, policy);
        if (!rule) continue;
        done.add(request.id);
        await this.approveRequest(request, 'auto');
        await this.event('auto_approved', { kind: request.kind, target: request.target, rule });
        // autoRule grants a held request only when the agent's re-check lifts the hold.
        if ((request.kind === 'asset' || request.kind === 'definition') && (await this.holds())[`${request.kind}:${request.target}`]) {
          for (const workflow of workflows()) await workflow.afterAutoApproval?.call(this, request.kind, request.target);
        }
        granted.push(`${request.kind}:${request.target}`);
        progress = true;
      }
    }
    return granted;
  }

  /**
   * Which auto-mode rule grants this request, judged from the target file
   * itself (never from the kind the agent asked for); undefined leaves it to the researcher.
   */
  async autoRule(this: Controller, request: ApprovalRequest, policy: AutoApprovePolicy): Promise<AutoApproveRule | undefined> {
    const rules = combineRules(workflows().map((workflow) => workflow.acceptance?.call(this, policy)));
    const decision = await autoAcceptanceRule(request, policy, this.acceptanceFacts(policy), rules);
    if (decision.heldBy !== undefined) {
      const note = ` (auto mode: needs your review — ${decision.heldBy.replace(/_/g, ' ')})`;
      const queued = this.state?.approvalQueue.find((item) => item.id === request.id);
      if (queued && !queued.reason.endsWith(note)) { queued.reason += note; await this.save(); }
      return undefined;
    }
    return decision.rule;
  }

  /** The project's files and state, as the acceptance contract (contracts/acceptance.ts) reads them. */
  acceptanceFacts(this: Controller, policy: AutoApprovePolicy): AcceptanceFacts {
    return {
      projectRaw: () => this.files.readFile(this.paths.projectMd).catch(() => ''),
      packageDigest: async (alias) => (await this.packageLock(alias).catch(() => undefined))?.digest,
      packageProblems: (alias) => this.packageProblemsFor(alias),
      nodeFile: (kind, id) => findNodeFile(this.files, this.paths, kind, id),
      readFile: (file) => this.files.readFile(file).catch(() => ''),
      isLibraryFile: (file) => locateNodeFile(file, this.paths)?.origin === 'library',
      hold: async (kind, id) => (await this.holds())[`${kind}:${id}`],
      holdLifted: async (kind, id, raw, data, file, heldAt) => Boolean(await nodeChecks()?.holdLifted.call(this, kind, id, raw, data, file, policy, heldAt)),
      nodeChecked: async (node, raw) => Boolean(await nodeChecks()?.checked.call(this, node, raw)),
      paperIndexed: async (paperId) => (await this.paperIds()).has(paperId),
    };
  }

  /** Every result in depends_on and every definition in uses_definitions is approved as it stands now. */
  async dependenciesApproved(this: Controller, data: Record<string, any>): Promise<boolean> {
    const records = (await this.approvals()).records;
    const refs: Array<[ResultKind, string]> = [
      ...(Array.isArray(data.depends_on) ? data.depends_on as string[] : []).map((id): [ResultKind, string] => ['asset', id]),
      ...(Array.isArray(data.uses_definitions) ? data.uses_definitions as string[] : []).map((id): [ResultKind, string] => ['definition', id]),
    ];
    for (const [kind, id] of refs) {
      const raw = await this.files.readFile(await this.nodeFile(kind, id)).catch(() => '');
      if (!raw || !isApproved(records, kind, id, raw)) return false;
    }
    return true;
  }

  /** Statement digests of an asset's dependencies and definitions; undefined when one is missing. */
  async dependencyDigests(this: Controller, data: Record<string, any>): Promise<Record<string, string> | undefined> {
    const digests: Record<string, string> = {};
    const refs: Array<[ResultKind, unknown]> = [
      ...(Array.isArray(data.depends_on) ? data.depends_on : []).map((id: unknown) => ['asset', id] as [ResultKind, unknown]),
      ...(Array.isArray(data.uses_definitions) ? data.uses_definitions : []).map((id: unknown) => ['definition', id] as [ResultKind, unknown]),
    ];
    for (const [kind, id] of refs) {
      const file = await findNodeFile(this.files, this.paths, kind, String(id));
      const raw = file ? await this.files.readFile(file).catch(() => '') : '';
      if (!raw) return undefined;
      digests[String(id)] = statementDigest(raw);
    }
    return digests;
  }

  /** A stuck target got a direction: its workflow moves the loop to its next step (Workflow.stuck.resume), else selection chooses again. */
  async resumeStuck(this: Controller, assetId: string): Promise<void> {
    const stuck = (await this.workflowFor(await this.typeOf(assetId)))?.stuck;
    if (stuck) await stuck.resume.call(this, assetId);
    else await this.setStage('select', { assetId: undefined });
  }
}
