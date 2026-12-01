import * as path from 'path';
import type matter from 'gray-matter';
import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import { ApprovalRequest, ApprovalKind, FrozenInput } from '@seek/kernel/controller/state';
import { NodeCheckTarget, isApproved } from '@seek/kernel/protocol/records';
import { evidenceDigest, statementDigest, researchDigest } from '@seek/kernel/protocol/digests';
import { evidenceText } from '@seek/kernel/protocol/evidence';
import { TENTATIVE_TYPE, INACTIVE_STATUSES } from '@seek/kernel/protocol/families';
import { isProofTarget } from './binding';
import { AUTONOMOUS_AUTO_APPROVE } from '@seek/kernel/protocol/loopSettings';
import { isCited } from '@seek/kernel/protocol/schema';
import { sectionContent, statementPart } from '@seek/kernel/protocol/sections';
import { DecisionInfo, sortDecisions } from '@seek/kernel/store/ResearchRecords';
import { constructionVouched, proofVouched } from './acceptance';
import { planContext, renderContext } from '@seek/kernel/controller/derive/ResearchContext';
import { changedDigests, isLiftableHold, sameDigests } from '@seek/kernel/contracts/versionBinding';
import { findNodeFile, ResultKind, locateNodeFile } from '@seek/kernel/store/registry';
import { type AssetInfo, checkPackPath, coverageTarget, batchDigest, withCheckNote, checkNote } from '@seek/kernel/controller/support';
import { nodeCheckWhat } from './stages/checks';
import type { Controller } from '@seek/kernel/controller/Controller';
import { AutoApprovePolicy } from '@seek/kernel/protocol/settings';

/** Beside an extraction check's pack: what the check reads, frozen when the task was written. */
function checkInputsPath(id: string): string {
  return checkPackPath(id).replace(/\.md$/, '.inputs.json');
}

/**
 * Independent checks and their version-bound verdicts: the verifier role (paper v11, §4.3).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Verification {

  // ---------- extraction checks (research-loop check) ----------
  //
  // Run in the chat that extracted, right after extracting, whether or not a loop runs. These never
  // touch the loop's stage, lock, or context pack: they read the files, write decision records and
  // events, and write their packs under checks/. Only a verdict on a node that already waits in the
  // approval queue updates the loop state (its note, and auto mode).

  /** Whether the researcher wants extracted nodes checked right away, and where each named node stands. */
  /** `requested`: the researcher asked for these checks in this chat, so they run whatever the setting says. */
  async extractionChecks(this: Controller, ids: string[], options: { requested?: boolean } = {}): Promise<{ enabled: boolean; pending: NodeCheckTarget[]; checked: Array<{ id: string; mode: NodeCheckTarget['mode']; verdict: string; summary: string }>; skipped: Array<{ id: string; why: string }> }> {
    const enabled = options.requested === true || (await this.loopSettings()).rigor.verifyExtracted === 'agent';
    const pending: NodeCheckTarget[] = [];
    const checked: Array<{ id: string; mode: NodeCheckTarget['mode']; verdict: string; summary: string }> = [];
    const skipped: Array<{ id: string; why: string }> = [];
    for (const id of [...new Set(ids)]) {
      const { node, raw, skip } = await this.checkTargetOf(id);
      if (!node) { skipped.push({ id, why: skip ?? 'nothing to check' }); continue; }
      const verdict = await this.currentVerdict(node, raw);
      if (verdict) checked.push({ id, mode: node.mode, verdict: verdict.reason ?? '', summary: verdict.text.split('\n')[0] });
      else pending.push(node);
    }
    // Definitions first: the results are read in their terms.
    pending.sort((a, b) => Number(b.mode === 'definition') - Number(a.mode === 'definition'));
    return { enabled, pending, checked, skipped };
  }

  /** Write one check's pack beside the loop's (never over it) and return the worker's instruction. */
  async extractionCheckTask(this: Controller, node: NodeCheckTarget): Promise<{ file: string; tokens: number; instruction: string }> {
    const sources = await this.contextSources();
    const manifest = planContext({ stage: 'verify_node', node }, sources, await this.contextBudget('verify_node'));
    const rendered = renderContext(manifest, sources, `${LOOP_COMMAND} show`);
    const file = checkPackPath(node.id);
    await this.files.writeFile(file, rendered.text);
    // What this check reads, frozen with its pack: the verdict is recorded only if these are unchanged.
    const inputs = await this.freezeInputs('verify_node', { stageStartedAt: this.now(), node }) ?? [];
    await this.files.writeFile(checkInputsPath(node.id), JSON.stringify({ node, inputs }, null, 2) + '\n');
    const instruction = `Check ${nodeCheckWhat(node)}. Read only the pack ${file} and what you request with ${LOOP_COMMAND} show <id> [--section Heading]. Change no file. Record the verdict with ${LOOP_COMMAND} check verdict ${node.id} confirmed --summary "<what you checked>" or ${LOOP_COMMAND} check verdict ${node.id} rejected --summary "<the first problem: what is wrong and what would fix it>".`;
    return { file, tokens: rendered.tokens, instruction };
  }

  /** Record a verdict from an extraction check; one on a node that already waits for approval goes on its request. */
  async recordExtractionCheck(this: Controller, id: string, verdict: 'confirmed' | 'rejected', summary: string): Promise<string> {
    if (!summary.trim()) throw new Error('Give the verdict in --summary: what you checked, or the first problem and what would fix it.');
    const { node, raw, skip } = await this.checkTargetOf(id);
    if (!node) throw new Error(`${id}: nothing to check (${skip}).`);
    // The verdict covers what the check task froze; anything changed since (the node itself included: the checker changes no file) voids it.
    let frozen: { node: NodeCheckTarget; inputs: FrozenInput[] } | undefined;
    try { frozen = JSON.parse(await this.files.readFile(checkInputsPath(id))) as { node: NodeCheckTarget; inputs: FrozenInput[] }; } catch { frozen = undefined; }
    if (frozen) {
      const changed = frozen.node.mode !== node.mode ? frozen.inputs.filter((input) => input.id === id) : await this.changedInputs(frozen.inputs);
      if (changed.length) {
        const names = [...new Set(changed.map((input) => input.id))].join(', ');
        await this.event('inputs_changed', { check: id, changed: changed.map((input) => `${input.id}#${input.part}`) });
        throw new Error(`${names} changed since the check of ${id} began, so this verdict covers only the earlier version and is not recorded. Run ${LOOP_COMMAND} check next again for a fresh check of the current version. This is someone else's change: do not revert it.`);
      }
    }
    await this.writeCheckVerdict(node, raw, verdict, summary.trim(), 'extraction', frozen && node.mode === 'proof' ? this.frozenDependencies(id, frozen.inputs) ?? {} : undefined);
    if (frozen && this.files.deleteFile) await this.files.deleteFile(checkInputsPath(id));
    return this.afterCheckVerdict(id, verdict, summary.trim(), `Run ${LOOP_COMMAND} check next for what remains.`);
  }

  /**
   * Whether this batch from this source still needs its coverage check. Each batch is checked once;
   * after gaps were filled the larger batch is checked again, but two checks in a row that found gaps
   * end it: what is still missing goes to the researcher with the last verdict.
   */
  async coverageDue(this: Controller, source: string, ids: string[]): Promise<{ due: boolean; last?: DecisionInfo }> {
    const digest = batchDigest(ids);
    const history = sortDecisions(await this.decisions()).filter((decision) => decision.kind === 'extraction_check' && decision.target === coverageTarget(source));
    const exact = history.filter((decision) => decision.digest === digest).pop();
    if (exact) return { due: false, last: exact };
    const [before, last] = history.slice(-2);
    if (before?.reason === 'gaps' && last?.reason === 'gaps') return { due: false, last };
    return { due: true, last };
  }

  /** A pack listing what was extracted, for one worker to read against the source and name what is missing. */
  async coverageTask(this: Controller, source: string, ids: string[]): Promise<{ file: string; instruction: string }> {
    const lines = [`# Coverage check: ${source}`, '', `The nodes extracted from ${source}. Read the source itself in full (${LOOP_COMMAND} show <paper_slug> for an indexed paper, or the file) and compare.`, ''];
    for (const id of [...new Set(ids)].sort()) {
      const file = await findNodeFile(this.files, this.paths, 'asset', id) ?? await findNodeFile(this.files, this.paths, 'definition', id);
      const raw = file ? await this.files.readFile(file).catch(() => '') : '';
      if (!raw) { lines.push(`## ${id}`, '', '(missing)', ''); continue; }
      let parsed: matter.GrayMatterFile<string>;
      try { parsed = parseMarkdown(raw); } catch { lines.push(`## ${id}`, '', '(invalid YAML)', ''); continue; }
      const data = parsed.data;
      const statement = (sectionContent(parsed.content, 'Statement') ?? statementPart(parsed.content) ?? '').trim();
      lines.push(`## ${id} (${String(data.type ?? 'node')}): ${String(data.title ?? '')}`, '');
      if (data.source?.location) lines.push(`Source location: ${String(data.source.location)}`);
      if (Array.isArray(data.depends_on) && data.depends_on.length) lines.push(`depends_on: ${data.depends_on.join(', ')}`);
      if (Array.isArray(data.uses_definitions) && data.uses_definitions.length) lines.push(`uses_definitions: ${data.uses_definitions.join(', ')}`);
      lines.push(`Has a proof: ${evidenceText(parsed.content) ? 'yes' : 'no'}`, '', statement.slice(0, 1200) || '(no statement)', '');
    }
    const file = checkPackPath('coverage');
    await this.files.writeFile(file, lines.join('\n'));
    const instruction = `Check that the extraction from ${source} is complete. Read the source and ${file}. Name anything missing: a result, example, definition, assumption, or convention the source states that no node holds; a claim left in prose that no node proves; a \\ref or \\cite, or a use of a defined term, that is missing from depends_on or uses_definitions; a proof the source gives that the node lacks. Change no file. Record it with ${LOOP_COMMAND} check coverage --source "${source}" --ids ${[...new Set(ids)].join(',')} complete --summary "<what you compared>" or ... gaps --summary "<one line per missing item, with its place in the source>".`;
    return { file, instruction };
  }

  async recordCoverage(this: Controller, source: string, ids: string[], verdict: 'complete' | 'gaps', summary: string): Promise<string> {
    if (!summary.trim()) throw new Error('Say in --summary what you compared, or list each missing item with its place in the source.');
    await this.writeDecision('extraction_check', coverageTarget(source), summary.trim(), { reason: verdict, digest: batchDigest(ids) });
    await this.event('coverage_checked', { source, verdict, nodes: [...new Set(ids)].length });
    return verdict === 'complete' ? `Coverage of ${source} recorded: nothing missing.` : `Coverage of ${source} recorded with gaps. Extract each missing item, then run ${LOOP_COMMAND} check next with the new IDs added (the new nodes are checked too).`;
  }

  /**
   * The plan whose proof needs an independent check now, and what changed since it was written or
   * last checked. With "verify each proof", a proof counts as checked only against the current
   * statements of its dependencies and definitions. With no separate check, a proof is checked only
   * when something it rests on changed and auto mode would otherwise approve it. Never when the
   * researcher checks every proof, or for a proof no plan of the loop produced.
   */
  async proofToCheck(this: Controller, assetId: string, raw: string): Promise<{ planId: string; changed: string[] } | undefined> {
    const { verifyProofs } = (await this.loopSettings()).rigor;
    if (verifyProofs === 'researcher') return undefined;
    const plans = await this.vouchingPlans(assetId, raw);
    if (!plans.length) return undefined;
    let data: Record<string, any>;
    try { data = parseMarkdown(raw).data; } catch { return undefined; }
    const proof = evidenceDigest(raw);
    const deps = await this.dependencyDigests(data);
    const current = (plan: AssetInfo) => !deps || sameDigests(plan.data.dependency_digests, deps);
    if (plans.some((plan) => current(plan) && (verifyProofs !== 'agent' || plan.data.verified_proof_digest === proof))) return undefined;
    const plan = plans.find((item) => item.data.verified_proof_digest === proof) ?? plans[0];
    const changed = deps ? changedDigests(plan.data.dependency_digests, deps) : [];
    if (verifyProofs === 'agent') return { planId: plan.id, changed };
    return changed.length && await this.agentMayRecheck() ? { planId: plan.id, changed } : undefined;
  }

  /** Auto mode covers proofs and the researcher does not check every proof: an agent's re-check may stand in for them when something a proof rests on changed. */
  async agentMayRecheck(this: Controller): Promise<boolean> {
    const settings = await this.loopSettings();
    const policy = settings.autonomy.enabled ? AUTONOMOUS_AUTO_APPROVE : settings.autoApprove;
    return policy.enabled && policy.proofs && settings.rigor.verifyProofs !== 'researcher';
  }

  /** A result marked for re-check whose proof is vouched for against its current dependencies, none of which still waits for its own re-check. */
  async recheckSettled(this: Controller, assetId: string, raw: string): Promise<boolean> {
    let parsed: matter.GrayMatterFile<string>;
    try { parsed = parseMarkdown(raw); } catch { return false; }
    if (await this.heldDependency(parsed.data)) return false;
    return (await this.proofIsVouched(assetId, raw, parsed)) || (await this.constructionIsVouched(assetId, raw, parsed));
  }

  /** A result this one depends on is still held from auto mode (reverted or marked for re-check, and not settled again). */
  async heldDependency(this: Controller, data: Record<string, any>): Promise<boolean> {
    const holds = await this.holds();
    return (Array.isArray(data.depends_on) ? data.depends_on as unknown[] : []).some((dep) => Boolean(holds[`asset:${String(dep)}`]));
  }

  async clearRecheckByAgent(this: Controller, id: string, kind: 'asset' | 'definition' = 'asset'): Promise<void> {
    await this.clearHold(kind, id);
    await this.event('recheck_cleared', { id, by: 'agent' });
  }

  /** Keep a plan's earlier verdict under another heading before a re-check writes a new one. */
  async setAsideVerdict(this: Controller, planId: string): Promise<void> {
    const file = `${this.paths.plans}/${planId}.md`;
    const raw = await this.files.readFile(file).catch(() => '');
    if (!raw || !/^## Verdict[ \t]*$/m.test(raw)) return;
    await this.writeOwned(file, raw.replace(/^## Verdict[ \t]*$/gm, '## Earlier verdict'));
  }

  /**
   * A re-check found that the proof no longer holds after something it rests on changed. That is no
   * failed approach: the plan is abandoned, the proof leaves the asset (an approved one goes back to
   * draft and stays held from auto mode), and the loop plans the result anew.
   */
  async rejectStaleProof(this: Controller, assetId: string, planId: string, changed: string[]): Promise<string> {
    const planFile = `${this.paths.plans}/${planId}.md`;
    const plan = parseMarkdown(await this.files.readFile(planFile));
    plan.data.status = 'abandoned';
    delete plan.data.verified_proof_digest;
    await this.writeOwned(planFile, stringifyMarkdown(`${plan.content.trimEnd()}\n\n## Failure\n\nAfter ${changed.join(', ')} changed, the independent re-check found the proof no longer holds; ## Verdict names the step. Not counted as a failed approach.\n`, plan.data));
    const assetFile = `${this.paths.assets}/${assetId}.md`;
    const asset = parseMarkdown(await this.files.readFile(assetFile));
    const wasApproved = asset.data.status === 'approved';
    if (wasApproved) asset.data.status = 'draft';
    const body = asset.content.replace(/^## Proof[ \t]*\r?\n[\s\S]*?(?=^## |^<!-- research-assistant:|(?![\s\S]))/m, '').trimEnd() + '\n';
    await this.writeOwned(assetFile, stringifyMarkdown(body, asset.data));
    if (wasApproved) {
      const approvals = await this.approvals();
      approvals.records = approvals.records.filter((record) => !(record.kind === 'asset' && record.target === assetId));
      await this.writeApprovals(approvals);
    }
    await this.clearHold('asset', assetId);
    await this.addHold('asset', assetId, 'dependency_changed');
    await this.event('recheck_rejected', { assetId, planId, changed });
    return `After ${changed.join(', ')} changed, the proof of ${assetId} no longer holds (## Verdict in ${planId}); it ${wasApproved ? 'goes back to draft and ' : ''}will be planned anew. This is not counted as a failed approach. Continue with next.`;
  }

  /** Independent verification found a gap: the plan fails, pointing at its verdict, and the proof leaves the asset. */
  async rejectProof(this: Controller, assetId: string, planId: string): Promise<void> {
    const planFile = `${this.paths.plans}/${planId}.md`;
    const plan = parseMarkdown(await this.files.readFile(planFile));
    plan.data.status = 'failed';
    delete plan.data.verified_proof_digest;
    const content = sectionContent(plan.content, 'Failure') ? plan.content : `${plan.content.trimEnd()}\n\n## Failure\n\nIndependent verification rejected the proof; ## Verdict names the step that fails.\n`;
    await this.writeOwned(planFile, stringifyMarkdown(content, plan.data));
    const assetFile = `${this.paths.assets}/${assetId}.md`;
    const asset = parseMarkdown(await this.files.readFile(assetFile));
    const body = asset.content.replace(/^## Proof[ \t]*\r?\n[\s\S]*?(?=^## |^<!-- research-assistant:|(?![\s\S]))/m, '').trimEnd() + '\n';
    await this.writeOwned(assetFile, stringifyMarkdown(body, asset.data));
    await this.event('proof_rejected', { assetId, planId });
  }

  /**
   * A hold an agent's check may lift (something the node rests on changed): a proof re-checked
   * against its current dependencies, or a definition or cited result checked again since the hold.
   */
  async holdLifted(this: Controller, kind: 'asset' | 'definition', id: string, raw: string, data: Record<string, any>, file: string, policy: AutoApprovePolicy, heldAt: string): Promise<boolean> {
    if (kind === 'definition') return policy.definitions && this.nodeChecked({ id, mode: 'definition' }, raw, heldAt);
    if (isProofTarget(data.type, await this.workflowChoice()) && !isCited(data.source) && locateNodeFile(file, this.paths)?.origin !== 'library') return policy.proofs && this.recheckSettled(id, raw);
    if (locateNodeFile(file, this.paths)?.origin === 'library' || isCited(data.source)) return policy.citations && this.nodeChecked({ id, mode: 'citation' }, raw, heldAt);
    return false;
  }

  /** The latest independent check of exactly this version of the node confirmed it (and, with `after`, was made after that time). */
  async nodeChecked(this: Controller, node: NodeCheckTarget, raw: string, after?: string): Promise<boolean> {
    const verdict = await this.currentVerdict(node, raw);
    return verdict?.reason === 'confirmed' && (!after || verdict.createdAt > after);
  }

  /**
   * The latest check of this version of the node. A proof check covers this proof of this statement;
   * whether the dependencies it read are still current is `currentVerdict`'s question.
   */
  async nodeVerdict(this: Controller, node: NodeCheckTarget, raw: string): Promise<DecisionInfo | undefined> {
    const decisions = sortDecisions(await this.decisions());
    if (node.mode === 'proof') {
      const proof = evidenceDigest(raw);
      const statement = statementDigest(raw);
      return decisions.filter((decision) => decision.kind === 'proof_check' && decision.target === node.id && decision.digest === proof && decision.statementDigest === statement).pop();
    }
    const digest = researchDigest(raw, node.mode === 'definition' ? 'definition' : 'asset');
    return decisions.filter((decision) => decision.kind === 'node_check' && decision.target === node.id && decision.digest === digest).pop();
  }

  /** The verdict that still holds for this version: a proof check only while the statements it read are unchanged. */
  async currentVerdict(this: Controller, node: NodeCheckTarget, raw: string): Promise<DecisionInfo | undefined> {
    const verdict = await this.nodeVerdict(node, raw);
    if (!verdict || node.mode !== 'proof') return verdict;
    let data: Record<string, any>;
    try { data = parseMarkdown(raw).data; } catch { return undefined; }
    const deps = await this.dependencyDigests(data);
    return deps && sameDigests(verdict.dependencyDigests, deps) ? verdict : undefined;
  }

  /**
   * What an independent check of this node reads, or why there is nothing to check: a definition; a
   * library or cited result against its source; a written proof of a result or example as it stands.
   * A statement without a proof is the loop's to prove, and conjectures and counterexamples have checks of their own.
   */
  async checkTargetOf(this: Controller, id: string): Promise<{ node?: NodeCheckTarget; raw: string; skip?: string }> {
    const assetFile = await findNodeFile(this.files, this.paths, 'asset', id);
    const file = assetFile ?? await findNodeFile(this.files, this.paths, 'definition', id);
    const raw = file ? await this.files.readFile(file).catch(() => '') : '';
    if (!file || !raw) return { raw, skip: 'no such result or definition' };
    let parsed: matter.GrayMatterFile<string>;
    try { parsed = parseMarkdown(raw); } catch { return { raw, skip: 'invalid YAML' }; }
    const data = parsed.data;
    if (data.status === 'approved') return { raw, skip: 'already approved' };
    if (INACTIVE_STATUSES.has(data.status)) return { raw, skip: String(data.status) };
    if (!assetFile || data.type === 'definition') return { raw, node: { id, mode: 'definition' } };
    if (locateNodeFile(file, this.paths)?.origin === 'library' || isCited(data.source)) return { raw, node: { id, mode: 'citation' } };
    if (typeof data.refutes === 'string') return { raw, skip: 'a possible counterexample: the loop checks it' };
    if (data.type === TENTATIVE_TYPE) return { raw, skip: 'a conjecture: nothing to check yet' };
    if (!isProofTarget(data.type, await this.workflowChoice()) && data.type !== 'example') return { raw, skip: `a ${String(data.type)}: nothing to check` };
    if (!evidenceText(parsed.content)) return { raw, skip: 'no proof yet: the loop proves it' };
    return { raw, node: { id, mode: 'proof' } };
  }

  /** Record an independent check's verdict on exactly this version as a shared decision. */
  /** `checkedAgainst`: the dependency statements the check read, when the stage froze them; otherwise they are read now. */
  async writeCheckVerdict(this: Controller, node: NodeCheckTarget, raw: string, verdict: 'confirmed' | 'rejected', summary: string, from: 'extraction' | 'auto' | 'recheck', checkedAgainst?: Record<string, string>): Promise<void> {
    if (node.mode === 'proof') {
      const deps = checkedAgainst ?? await this.dependencyDigests(parseMarkdown(raw).data);
      await this.writeDecision('proof_check', node.id, summary, { reason: verdict, digest: evidenceDigest(raw), statementDigest: statementDigest(raw), dependencyDigests: deps ?? {} });
      await this.event('proof_checked', { assetId: node.id, verdict, from, ...(node.changed?.length ? { changed: node.changed } : {}) });
      return;
    }
    await this.writeDecision('node_check', node.id, summary, { reason: verdict, digest: researchDigest(raw, node.mode === 'definition' ? 'definition' : 'asset') });
    await this.event('node_checked', { assetId: node.id, mode: node.mode, verdict, from });
  }

  /** What a queued approval says about the latest independent check of the version it names. */
  async verdictNote(this: Controller, kind: ApprovalKind, target: string): Promise<string> {
    if (kind !== 'asset' && kind !== 'definition' && kind !== 'citation') return '';
    const { node, raw } = await this.checkTargetOf(target);
    if (!node) return '';
    const verdict = await this.currentVerdict(node, raw);
    return verdict?.reason === 'confirmed' || verdict?.reason === 'rejected' ? checkNote(verdict.reason, verdict.text) : '';
  }

  /** The node a queued approval names, when auto mode would approve it once an independent check confirms this version. */
  async nodeCheckFor(this: Controller, request: ApprovalRequest, policy: AutoApprovePolicy): Promise<NodeCheckTarget | undefined> {
    if (request.kind !== 'definition' && request.kind !== 'citation' && request.kind !== 'asset') return undefined;
    const kind: ResultKind = request.kind === 'definition' ? 'definition' : 'asset';
    const file = await findNodeFile(this.files, this.paths, kind, request.target);
    const raw = file ? await this.files.readFile(file).catch(() => '') : '';
    if (!file || !raw || researchDigest(raw, kind) !== request.digest) return undefined;
    let data: Record<string, any>;
    try { data = parseMarkdown(raw).data; } catch { return undefined; }
    if (data.status !== 'draft') return undefined;
    const node: NodeCheckTarget | undefined = kind === 'definition' ? (policy.definitions ? { id: request.target, mode: 'definition' } : undefined)
      : policy.citations && (locateNodeFile(file, this.paths)?.origin === 'library' || isCited(data.source)) && data.type !== 'example' ? { id: request.target, mode: 'citation' } : undefined;
    if (!node) return undefined;
    const hold = (await this.holds())[`${kind}:${request.target}`];
    if (hold && !isLiftableHold(hold.reason)) return undefined;
    // One check per version: a confirmed one is approved by autoRule, a rejected one stays with the researcher.
    const verdict = await this.nodeVerdict(node, raw);
    if (verdict && (!hold || verdict.createdAt > hold.at)) return undefined;
    return node;
  }

  /** The first queued definition or citation auto mode waits to see checked; before those, what the scaffold or sources stage just extracted. */
  async nodeToCheck(this: Controller): Promise<NodeCheckTarget | undefined> {
    const extracted = await this.extractedToCheck();
    if (extracted) return extracted;
    const settings = await this.loopSettings();
    const policy = settings.autonomy.enabled ? AUTONOMOUS_AUTO_APPROVE : settings.autoApprove;
    if (!policy.enabled) return undefined;
    // Definitions first: results are read in their terms.
    const queue = [...this.require().approvalQueue].sort((a, b) => Number(b.kind === 'definition') - Number(a.kind === 'definition'));
    for (const request of queue) {
      const node = await this.nodeCheckFor(request, policy);
      if (node) return node;
    }
    return undefined;
  }

  /** Extracted nodes still waiting for their check, definitions first; the list drops what was checked, approved, or removed. */
  async extractedToCheck(this: Controller): Promise<NodeCheckTarget | undefined> {
    const state = this.require();
    if (!state.extractedChecks?.length) return undefined;
    const pending: NodeCheckTarget[] = [];
    for (const id of state.extractedChecks) {
      const { node, raw } = await this.checkTargetOf(id);
      if (node && !(await this.currentVerdict(node, raw))) pending.push(node);
    }
    const kept = pending.map((node) => node.id);
    if (kept.length !== state.extractedChecks.length) {
      if (kept.length) state.extractedChecks = kept; else delete state.extractedChecks;
      await this.save();
    }
    return pending.find((node) => node.mode === 'definition') ?? pending[0];
  }

  /** Remember what an extracting stage added, when the researcher wants extracted nodes checked right away. */
  async noteExtracted(this: Controller, added: string[]): Promise<void> {
    if ((await this.loopSettings()).rigor.verifyExtracted !== 'agent') return;
    const folders = new Set([this.paths.assets, this.paths.definitions]);
    const ids = added.filter((file) => folders.has(path.posix.dirname(file)) && file.endsWith('.md')).map((file) => path.posix.basename(file, '.md'));
    if (!ids.length) return;
    const state = this.require();
    state.extractedChecks = [...new Set([...(state.extractedChecks ?? []), ...ids])];
    await this.save();
  }

  /**
   * A proof no loop plan wrote, confirmed by an independent check that read dependencies whose
   * statements have changed since: it is checked again, when proofs are verified independently or
   * auto mode would otherwise approve it. A rejected check stays with the researcher.
   */
  async checkedProofRecheck(this: Controller, assetId: string, raw: string): Promise<NodeCheckTarget | undefined> {
    const { verifyProofs } = (await this.loopSettings()).rigor;
    if (verifyProofs === 'researcher') return undefined;
    if ((await this.vouchingPlans(assetId, raw)).length) return undefined;
    let data: Record<string, any>;
    try { data = parseMarkdown(raw).data; } catch { return undefined; }
    const deps = await this.dependencyDigests(data);
    const prior = deps ? await this.nodeVerdict({ id: assetId, mode: 'proof' }, raw) : undefined;
    if (!deps || prior?.reason !== 'confirmed' || sameDigests(prior.dependencyDigests, deps)) return undefined;
    if (verifyProofs !== 'agent' && !(await this.agentMayRecheck())) return undefined;
    return { id: assetId, mode: 'proof', changed: changedDigests(prior.dependencyDigests, deps) };
  }

  async needsNodeCheck(this: Controller, node: NodeCheckTarget): Promise<boolean> {
    if (node.changed?.length) {
      const raw = await this.files.readFile(await this.nodeFile('asset', node.id)).catch(() => '');
      return Boolean(raw && await this.checkedProofRecheck(node.id, raw));
    }
    if (this.require().extractedChecks?.includes(node.id)) {
      const target = await this.checkTargetOf(node.id);
      if (target.node && !(await this.currentVerdict(target.node, target.raw))) return true;
    }
    if (node.mode === 'proof' && await this.repairConsent(node.id)) {
      const raw = await this.files.readFile(await this.nodeFile('asset', node.id)).catch(() => '');
      if (raw && (await this.repairWork(node.id, raw))?.stage === 'verify_node') return true;
    }
    const settings = await this.loopSettings();
    const policy = settings.autonomy.enabled ? AUTONOMOUS_AUTO_APPROVE : settings.autoApprove;
    if (!policy.enabled) return false;
    const request = this.require().approvalQueue.find((item) => item.target === node.id && (node.mode === 'definition' ? item.kind === 'definition' : item.kind === 'citation' || item.kind === 'asset'));
    return Boolean(request && await this.nodeCheckFor(request, policy));
  }

  /** Record the verdict of a node check as a shared decision, then let auto mode act on it. */
  async recordNodeCheck(this: Controller, node: NodeCheckTarget, verdict: 'confirmed' | 'rejected', summary: string): Promise<string> {
    const kind: ResultKind = node.mode === 'definition' ? 'definition' : 'asset';
    const file = await findNodeFile(this.files, this.paths, kind, node.id);
    const raw = file ? await this.files.readFile(file).catch(() => '') : '';
    if (!raw) throw new Error(`${node.id} is gone; run ${LOOP_COMMAND} next.`);
    const state = this.require();
    // The verdict covers the version frozen when the check began; one read now that differs is not what was checked.
    const frozen = state.current.inputs ? state.current.inputs.filter((input) => input.id === node.id) : [];
    for (const input of frozen) {
      const now = input.part === 'statement' ? statementDigest(raw) : input.part === 'proof' ? evidenceDigest(raw) : researchDigest(raw, kind);
      if (now !== input.digest) throw new Error(`${node.id} changed while the verdict was being recorded. Run ${LOOP_COMMAND} next.`);
    }
    const extracted = Boolean(state.extractedChecks?.includes(node.id));
    await this.writeCheckVerdict(node, raw, verdict, summary, node.changed?.length ? 'recheck' : extracted ? 'extraction' : 'auto', state.current.inputs && node.mode === 'proof' ? this.frozenDependencies(node.id) ?? {} : undefined);
    if (extracted) { state.extractedChecks = state.extractedChecks!.filter((id) => id !== node.id); if (!state.extractedChecks.length) delete state.extractedChecks; await this.save(); }
    if (node.mode === 'proof' && node.changed?.length) return this.afterProofRecheck(node.id, node.changed, raw, verdict, summary);
    return this.afterCheckVerdict(node.id, verdict, summary, 'Continue with next.');
  }

  /** Put a new verdict on the queued approval it concerns; a confirmed one may let auto mode approve it. */
  async afterCheckVerdict(this: Controller, id: string, verdict: 'confirmed' | 'rejected', summary: string, then: string): Promise<string> {
    const request = this.state?.approvalQueue.find((item) => item.target === id && item.kind !== 'counterexample' && item.kind !== 'specification');
    if (request) { request.reason = withCheckNote(request.reason, checkNote(verdict, summary)); await this.save(); }
    if (verdict === 'confirmed') {
      const granted = request ? await this.autoApproveQueued() : [];
      return granted.some((item) => item.endsWith(`:${id}`)) ? `${id} checked and approved automatically (auto mode). ${then}` : `${id} checked; the verdict goes with its approval request. ${then}`;
    }
    return `${id} did not pass the check; it waits for the researcher with your verdict. ${then}`;
  }

  /**
   * A proof no plan wrote, re-checked after something it rests on changed. Confirmed: an approved
   * result keeps its approval and loses its re-check mark, a draft goes to approval. Rejected: the
   * proof stays (it is the researcher's to revise, not the loop's to discard), an approved result
   * goes back to draft, and the researcher sees the verdict.
   */
  async afterProofRecheck(this: Controller, assetId: string, changed: string[], raw: string, verdict: 'confirmed' | 'rejected', summary: string): Promise<string> {
    const approved = parseMarkdown(raw).data.status === 'approved' && isApproved((await this.approvals()).records, 'asset', assetId, raw);
    if (verdict === 'confirmed') {
      if (approved) {
        await this.clearRecheckByAgent(assetId);
        return `The proof of ${assetId} still holds after ${changed.join(', ')} changed (independent re-check); its re-check mark is cleared. Continue with next.`;
      }
      await this.enqueueApproval('asset', assetId, `Proof re-checked independently after ${changed.join(', ')} changed.`);
      return this.afterCheckVerdict(assetId, verdict, summary, 'Continue with next.');
    }
    if (approved) {
      const file = await this.nodeFile('asset', assetId);
      const parsed = parseMarkdown(raw);
      parsed.data.status = 'draft';
      await this.writeOwned(file, stringifyMarkdown(parsed.content, parsed.data));
      const approvals = await this.approvals();
      approvals.records = approvals.records.filter((record) => !(record.kind === 'asset' && record.target === assetId));
      await this.writeApprovals(approvals);
    }
    await this.clearHold('asset', assetId);
    await this.addHold('asset', assetId, 'dependency_changed');
    await this.event('recheck_rejected', { assetId, changed, kept: true });
    await this.enqueueApproval('asset', assetId, `After ${changed.join(', ')} changed, an independent re-check found a problem in the proof; the proof is kept for you to revise.`);
    await this.afterCheckVerdict(assetId, verdict, summary, '');
    return `After ${changed.join(', ')} changed, the proof of ${assetId} did not pass the re-check; ${approved ? 'it goes back to draft and ' : ''}the proof stays for the researcher to revise, with your verdict. Continue with next.`;
  }

  /** acceptance.ts: proofVouched. */
  async proofIsVouched(this: Controller, assetId: string, raw: string, parsed: matter.GrayMatterFile<string>): Promise<boolean> {
    return proofVouched({ assetId, raw, parsed, changesRequested: Boolean(this.state?.progress[assetId]?.changesRequested) }, {
      verifyProofs: async () => (await this.loopSettings()).rigor.verifyProofs,
      dependencyDigests: (data) => this.dependencyDigests(data),
      vouchingPlans: (id, text) => this.vouchingPlans(id, text),
      nodeChecked: (node, text) => this.nodeChecked(node, text),
      dependenciesApproved: (data) => this.dependenciesApproved(data),
    });
  }

  /** acceptance.ts: constructionVouched. */
  async constructionIsVouched(this: Controller, assetId: string, raw: string, parsed: matter.GrayMatterFile<string>): Promise<boolean> {
    const progress = this.state?.progress[assetId];
    return constructionVouched({ raw, parsed, changesRequested: Boolean(progress?.changesRequested), constructionProof: progress?.constructionProof }, {
      verifyProofs: async () => (await this.loopSettings()).rigor.verifyProofs,
      dependenciesApproved: (data) => this.dependenciesApproved(data),
    });
  }
}
