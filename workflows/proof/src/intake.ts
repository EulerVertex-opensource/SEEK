import { sortDecisions } from '@seek/kernel/store/ResearchRecords';
import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { requiredAssetIds } from '@seek/kernel/protocol/project';
import { parseMarkdown } from '@seek/kernel/protocol/frontmatter';
import { INACTIVE_STATUSES, TENTATIVE_IDEA_KIND, TENTATIVE_TYPE } from '@seek/kernel/protocol/families';
import { isProofTarget } from './binding';
import type { Controller } from '@seek/kernel/controller/Controller';
import { LoopState } from '@seek/kernel/controller/state';
import { AgentProvider } from '@seek/kernel/executors/AgentProviders';
import { NodeCheckTarget, isApproved } from '@seek/kernel/protocol/records';
import { evidenceDigest } from '@seek/kernel/protocol/digests';

/** Where the researcher's own results stand after their checks (see intakeReport). */
export interface IntakeReport {
  /** The results no other result of the set rests on: the goals of an intake. */
  main: string[];
  titles: Record<string, string>;
  confirmed: Array<{ id: string; title: string; mode: NodeCheckTarget['mode'] }>;
  gaps: Array<{ id: string; title: string; mode: NodeCheckTarget['mode']; summary: string }>;
  unproved: Array<{ id: string; title: string }>;
  unchecked: Array<{ id: string; title: string; mode: NodeCheckTarget['mode'] }>;
  other: Array<{ id: string; title: string; why: string }>;
}

/**
 * Intake of the researcher’s own results (`start --intake`): goals drafted from their main results,
 * where each result stands, and the close of an intake once every result is settled.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Intake {

  /**
   * Where the researcher's own results stand: per node, whether an independent check confirmed it,
   * found a gap, or has not run, and which results have no proof yet; and the main results among
   * them (those no other result of the set rests on), which become the goals of an intake.
   */
  async intakeReport(this: Controller, ids: string[]): Promise<IntakeReport> {
    const report: IntakeReport = { main: [], titles: {}, confirmed: [], gaps: [], unproved: [], unchecked: [], other: [] };
    const assets = await this.collectKind('asset');
    const unique = [...new Set(ids)];
    const choice = await this.workflowChoice();
    const provable = unique.filter((id) => assets.has(id) && !assets.get(id)!.origin && isProofTarget(assets.get(id)!.data.type, choice) && !INACTIVE_STATUSES.has(assets.get(id)!.data.status));
    const used = new Set(provable.flatMap((id) => Array.isArray(assets.get(id)!.data.depends_on) ? assets.get(id)!.data.depends_on as string[] : []));
    report.main = provable.filter((id) => !used.has(id));
    if (!report.main.length) report.main = provable;
    for (const id of unique) {
      const { node, raw, skip } = await this.checkTargetOf(id);
      const title = (() => { try { return String(parseMarkdown(raw).data.title ?? id); } catch { return id; } })();
      report.titles[id] = title;
      if (!node) {
        if (skip?.startsWith('no proof yet')) report.unproved.push({ id, title });
        else report.other.push({ id, title, why: skip ?? 'nothing to check' });
        continue;
      }
      const verdict = await this.currentVerdict(node, raw);
      if (!verdict) report.unchecked.push({ id, title, mode: node.mode });
      else if (verdict.reason === 'rejected') report.gaps.push({ id, title, mode: node.mode, summary: verdict.text.trim() });
      else report.confirmed.push({ id, title, mode: node.mode });
    }
    return report;
  }

  /**
   * Close every intake whose results are all settled (approved, set aside, or retired) once the
   * goals are approved: a shared record with what was sound, repaired, proved, and still open, and
   * the conjectures the researcher may take up next. Returns what the agent tells the researcher.
   */
  async closeIntakes(this: Controller): Promise<string | undefined> {
    const decisions = sortDecisions(await this.decisions());
    const closed = new Set(decisions.filter((item) => item.kind === 'intake_closed').map((item) => item.target));
    const open = decisions.filter((item) => item.kind === 'intake' && !closed.has(item.id) && item.ids?.length);
    if (!open.length) return undefined;
    const project = await this.files.readFile(this.paths.projectMd).catch(() => '');
    if (!project || !(await this.isProjectApproved(project))) return undefined;
    const state = this.require();
    const records = (await this.approvals()).records;
    const assets = await this.collectKind('asset');
    const plans = await this.plans();
    const ideas = [...(await this.collect(this.paths.ideas)).values()];
    const choice = await this.workflowChoice();
    const messages: string[] = [];
    for (const intake of open) {
      const results = intake.ids!.filter((id) => assets.has(id) && !assets.get(id)!.origin && isProofTarget(assets.get(id)!.data.type, choice));
      if (!results.length) continue;
      const approved = (id: string) => assets.get(id)!.data.status === 'approved' && isApproved(records, 'asset', id, assets.get(id)!.raw);
      if (!results.every((id) => approved(id) || state.parked[id] || INACTIVE_STATUSES.has(assets.get(id)!.data.status))) continue;
      const title = (id: string) => String(assets.get(id)?.data.title ?? id);
      const vouching = (id: string) => { const digest = evidenceDigest(assets.get(id)!.raw); return plans.filter((plan) => plan.data.target_asset === id && plan.data.status === 'succeeded' && plan.data.proof_digest === digest); };
      const repaired = results.filter((id) => approved(id) && vouching(id).some((plan) => plan.data.purpose === 'repair'));
      const proved = results.filter((id) => approved(id) && !repaired.includes(id) && vouching(id).length > 0);
      const sound = results.filter((id) => approved(id) && !repaired.includes(id) && !proved.includes(id));
      const unresolved = results.filter((id) => !approved(id) && state.parked[id]);
      const inIntake = new Set(intake.ids);
      const conjectures = [...assets.values()].filter((asset) => asset.data.type === TENTATIVE_TYPE && ['draft', 'approved'].includes(asset.data.status)
        && (inIntake.has(asset.id) || (Array.isArray(asset.data.serves) && asset.data.serves.some((id: string) => inIntake.has(id)))));
      const conjectureIdeas = ideas.filter((idea) => idea.data.idea_kind === TENTATIVE_IDEA_KIND && idea.data.status === 'draft'
        && Array.isArray(idea.data.related_assets) && idea.data.related_assets.some((id: string) => inIntake.has(id)));
      const candidates = [...conjectures.map((item) => item.id), ...conjectureIdeas.map((item) => item.id)];
      const named = (ids: string[]) => ids.map(title).join('; ');
      const lines = [
        sound.length ? `Sound as written: ${named(sound)}.` : '',
        repaired.length ? `Repaired where the check found a gap: ${named(repaired)}.` : '',
        proved.length ? `Proved here: ${named(proved)}.` : '',
        unresolved.length ? `Still open: ${unresolved.map((id) => `${title(id)}${state.parked[id]?.note ? ` (${state.parked[id].note})` : ''}`).join('; ')}.` : '',
      ].filter(Boolean);
      await this.writeDecision('intake_closed', intake.id, lines.join('\n'), { ids: requiredAssetIds(project), candidates });
      await this.event('intake_closed', { intake: intake.id, sound: sound.length, repaired: repaired.length, proved: proved.length, open: unresolved.length });
      const offer = candidates.length
        ? `conjectures from their work: ${candidates.map((id) => `${String((assets.get(id) ?? ideas.find((idea) => idea.id === id))?.data.title ?? id)} (${id})`).join('; ')}, or a goal of their own`
        : 'a goal of their own';
      messages.push(`The researcher's results${intake.source ? ` from ${intake.source}` : ''} are settled. ${lines.join(' ')} Tell the researcher in a few lines, then offer a new research goal: ${offer}. On their choice run ${LOOP_COMMAND} extend --goal "..." (for a conjecture: --goal "Take up the conjecture <id>", then promote it in draft_project).`);
    }
    return messages.length ? messages.join('\n\n') : undefined;
  }

  /**
   * Take the researcher's own results into the loop (`start --intake`): the loop drafts the goals
   * from their main results, then checks each proof as written and repairs the gaps, as the
   * researcher asked. Starts the loop, or extends a running or approved one.
   */
  async intake(this: Controller, ids: string[], options: { provider: AgentProvider; sessionId?: string; force?: boolean; source?: string }): Promise<LoopState> {
    const report = await this.intakeReport(ids);
    if (!report.main.length) throw new Error(`None of ${ids.join(', ')} is a draft result of this project the loop could prove; extract the researcher's results first.`);
    const proved = [...report.confirmed, ...report.gaps, ...report.unchecked].filter((item) => item.mode === 'proof').map((item) => item.id);
    if (proved.length) await this.requestRepair(proved);
    const line = (items: Array<{ id: string; title: string }>) => items.map((item) => `${item.title} (${item.id})`).join('; ');
    const goal = [
      `Complete and verify the researcher's own results${options.source ? ` from ${options.source}` : ''}.`,
      `Main results, to list under required_results: ${line(report.main.map((id) => ({ id, title: report.titles[id] ?? id })))}.`,
      report.gaps.length ? `Gaps the independent checks found: ${report.gaps.map((item) => `${item.title} (${item.id}): ${item.summary.split('\n')[0].replace(/[.\s]+$/, '')}`).join('; ')}.` : '',
      report.unproved.length ? `Without a proof yet: ${line(report.unproved)}.` : '',
      report.unchecked.length ? `Not checked yet (the loop checks them): ${line(report.unchecked)}.` : '',
    ].filter(Boolean).join('\n');
    const state = this.state && this.state.status !== 'stopped' && this.state.status !== 'idle' && !options.force
      ? await this.extend(goal, { provider: options.provider, sessionId: options.sessionId, inputKind: 'intake' })
      : await this.start(options.provider, { goal, sessionId: options.sessionId, force: options.force, inputKind: 'intake' });
    const current = this.require();
    const taken = [...new Set(ids)];
    // Shared, so collaborators' dashboards show the same repair, and the loop knows when it is settled.
    const decision = await this.writeDecision('intake', options.source ?? 'upload', goal, { ids: taken, main: report.main, ...(options.source ? { source: options.source } : {}) });
    current.intake = { ids: taken, main: report.main, ...(options.source ? { source: options.source } : {}), at: this.now(), decision };
    await this.save();
    await this.event('intake', { ids: current.intake.ids, main: report.main, gaps: report.gaps.map((item) => item.id) });
    return state;
  }
}
