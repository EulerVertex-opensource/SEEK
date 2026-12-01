import * as crypto from 'crypto';
import { LOOP_COMMAND } from '../executors/AgentProviders';
import { parseMarkdown } from '../protocol/frontmatter';
import { LoopStage, LoopState, LoopExtension } from './state';
import { CONTEXT_MANIFEST_PATH, CONTEXT_PACK_PATH, SNAPSHOT_PATH, STATE_DIR } from '../store/files';
import { evidenceDigest } from '../protocol/digests';
import { ideaUsage } from '../protocol/ideaUsage';
import { normalizeContextBudgets } from '../store/ProjectPathsCore';
import { latestDirection } from '../store/ResearchRecords';
import { ContextFocus, ContextManifest, ContextSources, RenderedContext, planContext, projectPart, renderContext, renderShow } from './derive/ResearchContext';
import { Teaching } from '../teaching/Teaching';
import { findNodeFile } from '../store/registry';
import { type NextResult, EXTENSION_LISTED, directionFocus } from './support';
import type { Controller } from './Controller';
import { defaultContextBudgets, hasContextPack, stageSpec } from './stages';
import { workflows } from './workflows';
import { WORDS } from '../protocol/vocabulary';
import { DEFAULT_IDEA_KIND } from '../protocol/families';

/**
 * Context packs: the target, prerequisites, and prior work within a budget, with an omission manifest.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class ContextPacks {

  // ---------- context packs ----------

  async contextSources(this: Controller): Promise<ContextSources> {
    // Count reports only: a burst of context reads or search bookkeeping must not push an earlier report out of the window.
    const reports = await this.recentEvents(400, (event) => event.type === 'report');
    return {
      project: await this.files.readFile(this.paths.projectMd).catch(() => ''), projectFile: this.paths.projectMd,
      paperIndex: await this.files.readFile(this.paths.paperIndex).catch(() => ''), paperIndexFile: this.paths.paperIndex,
      assets: await this.collectKind('asset'), definitions: await this.collectKind('definition'),
      plans: await this.collect(this.paths.plans), ideas: await this.collect(this.paths.ideas), checks: await this.collect(this.shared.checks), candidates: await this.collect(this.shared.candidates),
      style: await new Teaching(this.files, this.paths).styleText(),
      reports: reports.map((event) => event as ContextSources['reports'][number]),
    };
  }

  /**
   * Compile the current stage's context pack, write it (and its manifest) to
   * the loop folder, and return it. Deterministic: same files, same pack.
   */
  async contextPack(this: Controller, budget?: number, out?: string): Promise<RenderedContext & { manifest: ContextManifest; packs?: Array<{ slot: number; direction: string; file: string; tokens: number }> }> {
    const state = this.require();
    if (state.stage === 'batch' && state.current.batch && !out) {
      // One pack per item, compiled as for its own stage; the driver never reads the workers' material.
      const packs: Array<{ slot: number; direction: string; file: string; tokens: number }> = [];
      const files = new Set<string>();
      let first: (RenderedContext & { manifest: ContextManifest }) | undefined;
      const saved = { stage: state.stage, current: state.current };
      try {
        for (const item of state.current.batch.items.filter((entry) => !entry.done)) {
          state.stage = item.stage;
          state.current = this.itemCurrent(item, saved.current);
          const file = `${STATE_DIR}/context/item-${item.item}.md`;
          const pack = await this.contextPack(budget, file);
          packs.push({ slot: item.item, direction: `${item.stage} ${item.assetId}`, file, tokens: pack.tokens });
          for (const entry of pack.files) files.add(entry);
          first ??= pack;
        }
      } finally { state.stage = saved.stage; state.current = saved.current; }
      const index = ['# Batch', '', 'One pack per item; each worker reads only its own.', '', ...packs.map((item) => `- item ${item.slot} (${item.direction}): ${item.file} (~${item.tokens} tokens)`), ''].join('\n');
      await this.files.writeFile(CONTEXT_PACK_PATH, index);
      const rendered = { ...first!, text: index, files: [...files], tokens: packs.reduce((sum, item) => sum + item.tokens, 0) };
      await this.files.writeFile(CONTEXT_MANIFEST_PATH, JSON.stringify({ stage: 'batch', stageStartedAt: state.current.stageStartedAt, tokens: rendered.tokens, packs }, null, 2) + '\n');
      return { ...rendered, manifest: { ...first!.manifest, stage: 'batch' }, packs };
    }
    const sources = await this.contextSources();
    const assetId = state.current.assetId;
    const limit = budget ?? (await this.contextBudget(state.stage));
    const spec = stageSpec(state.stage);
    const focus: ContextFocus = {
      stage: state.stage, assetId, planId: state.current.planId, ideaId: state.current.ideaId,
      missing: state.scaffoldBrief?.missing, incomplete: state.scaffoldBrief?.incomplete, researcherInput: state.researcherInput?.text,
      changesRequested: assetId ? state.progress[assetId]?.changesRequested : undefined,
      ...(assetId ? directionFocus(latestDirection(await this.decisions(), assetId)) : {}),
      // What the stage's own pack needs (StageSpec.focus).
      ...(await spec?.focus?.call(this, state)),
    };
    const writeManifest = (rendered: RenderedContext, manifest: ContextManifest, extra: Record<string, unknown> = {}) => this.files.writeFile(CONTEXT_MANIFEST_PATH, JSON.stringify({ stage: state.stage, assetId, stageStartedAt: state.current.stageStartedAt, tokens: rendered.tokens, budget: manifest.budget, worker: manifest.worker, files: rendered.files, omitted: rendered.omitted.map((item) => item.id), ...extra }, null, 2) + '\n');
    // One pack per worker slot (StageSpec.workerPacks); the stage pack only lists them, so the driver never reads the workers' material.
    const workers = await spec?.workerPacks?.call(this, state, focus);
    if (workers) {
      const packs: Array<{ slot: number; direction: string; file: string; tokens: number }> = [];
      const files = new Set<string>();
      let first: (RenderedContext & { manifest: ContextManifest }) | undefined;
      for (const slot of workers.slots) {
        const manifest = planContext(slot.focus, sources, limit);
        const rendered = renderContext(manifest, sources, `${LOOP_COMMAND} show`);
        await this.files.writeFile(slot.file, rendered.text);
        packs.push({ slot: slot.slot, direction: slot.direction, file: slot.file, tokens: rendered.tokens });
        for (const item of rendered.files) files.add(item);
        first ??= { ...rendered, manifest };
      }
      if (this.files.deleteFile) for (const file of await this.files.listFiles(`${STATE_DIR}/context`, '.md')) {
        const slot = workers.stale.exec(file);
        if (slot && Number(slot[1]) > workers.slots.length) await this.files.deleteFile(file);
      }
      const index = [workers.heading, '', 'One pack per worker slot; each worker reads only its own.', '', ...packs.map((item) => `- slot ${item.slot} (${item.direction}): ${item.file} (~${item.tokens} tokens)`), ''].join('\n');
      await this.files.writeFile(CONTEXT_PACK_PATH, index);
      const rendered = { ...first!, text: index, files: [...files], tokens: packs.reduce((sum, item) => sum + item.tokens, 0) };
      await writeManifest(rendered, first!.manifest, { packs });
      return { ...rendered, packs };
    }
    const manifest = planContext(focus, sources, limit);
    const rendered = renderContext(manifest, sources, `${LOOP_COMMAND} show`);
    await this.files.writeFile(out ?? CONTEXT_PACK_PATH, rendered.text);
    if (!out) await writeManifest(rendered, manifest);
    return { ...rendered, manifest };
  }

  async contextBudget(this: Controller, stage: LoopStage): Promise<number> {
    const configured: Partial<Record<string, number>> = this.contextBudgets ?? normalizeContextBudgets((await this.projectConfig()).contextBudgets) ?? {};
    // A budget set under a stage's former name still applies to the stage that replaced it.
    const formerly = stageSpec(stage)?.context?.formerly;
    if (formerly && configured[stage] === undefined && configured[formerly] !== undefined) return configured[formerly]!;
    return { ...defaultContextBudgets(), ...configured }[stage] ?? 8000;
  }

  /** One node (or paper transcription) on request, optionally only some sections; recorded so packs can be tuned. */
  async show(this: Controller, id: string, sections: string[] = [], full = false): Promise<string> {
    if (id === 'project') {
      const project = await this.files.readFile(this.paths.projectMd).catch(() => '');
      await this.event('context_request', { id, sections, stage: this.state?.stage });
      return sections.length ? sections.map((heading) => `## ${heading}\n\n${projectPart(project, heading)}`).join('\n\n') : project;
    }
    const files: Array<[string, string | undefined]> = [
      ['asset', await findNodeFile(this.files, this.paths, 'asset', id)], ['definition', await findNodeFile(this.files, this.paths, 'definition', id)],
      ['plan', `${this.paths.plans}/${id}.md`], ['idea', `${this.paths.ideas}/${id}.md`], ['check', `${this.shared.checks}/${id}.md`], ['candidate', `${this.shared.candidates}/${id}.md`],
    ];
    for (const [kind, file] of files) {
      if (!file) continue;
      const raw = await this.files.readFile(file).catch(() => undefined);
      if (raw === undefined) continue;
      const parsed = parseMarkdown(raw);
      await this.event('context_request', { id, kind, sections, stage: this.state?.stage });
      const shown = renderShow({ id, file, raw, data: parsed.data, body: parsed.content }, sections, kind);
      if (kind === 'asset' && !sections.length) return `${shown}\n\n${await this.derivedForAsset(id, raw)}`;
      if (kind === 'idea' && !sections.length) return `${shown}\n\n${await this.derivedForIdea(id)}`;
      return shown;
    }
    const paper = `${this.paths.papers}/${id}/paper.md`;
    const raw = await this.files.readFile(paper).catch(() => undefined);
    if (raw !== undefined) {
      await this.event('context_request', { id, kind: 'paper', sections, full, stage: this.state?.stage });
      if (full) return raw;
      let parsed: { data: Record<string, any>; content: string } = { data: {}, content: raw };
      try { parsed = parseMarkdown(raw); } catch { /* transcription without frontmatter */ }
      return renderShow({ id, file: paper, raw, data: parsed.data, body: parsed.content }, sections, 'paper');
    }
    throw new Error(`No node or paper named ${id}.`);
  }

  /** How this stage used context: pack size, explicit requests, and research files read outside the pack. */
  async contextAudit(this: Controller): Promise<{ tokens?: number; budget?: number; requests: string[]; outside: string[] }> {
    const state = this.state;
    const manifest = JSON.parse(await this.files.readFile(CONTEXT_MANIFEST_PATH).catch(() => '{}')) as { tokens?: number; budget?: number; stageStartedAt?: string };
    if (!state || manifest.stageStartedAt !== state.current.stageStartedAt) return { requests: [], outside: [] };
    const since = state.current.stageStartedAt;
    const events = await this.recentEvents(400, (event) => String(event.at ?? '') >= since && (event.type === 'context_request' || event.type === 'context_outside_read'));
    const requests = events.filter((event) => event.type === 'context_request').map((event) => `${String(event.id)}${Array.isArray(event.sections) && event.sections.length ? `#${(event.sections as string[]).join(',')}` : ''}`);
    const outside = [...new Set(events.filter((event) => event.type === 'context_outside_read').map((event) => String(event.file)))];
    return { tokens: manifest.tokens, budget: manifest.budget, requests, outside };
  }

  /** Record a research file the agent read outside the current pack (audit only; nothing is blocked). */
  async noteRead(this: Controller, file: string, tool: string): Promise<boolean> {
    const state = this.state;
    if (!state || state.status !== 'running' || !hasContextPack(state.stage)) return false;
    const manifest = JSON.parse(await this.files.readFile(CONTEXT_MANIFEST_PATH).catch(() => '{}')) as { files?: string[]; stageStartedAt?: string };
    if (manifest.stageStartedAt !== state.current.stageStartedAt || !manifest.files) return false;
    if (manifest.files.includes(file)) return false;
    // Files the agent wrote this stage are its own work, not extra context.
    const snapshot = JSON.parse(await this.files.readFile(SNAPSHOT_PATH).catch(() => '{}')) as Record<string, string>;
    const raw = await this.files.readFile(file).catch(() => undefined);
    const isFolder = raw === undefined;
    if (!isFolder && snapshot[file] !== crypto.createHash('sha256').update(raw).digest('hex')) return false;
    await this.event('context_outside_read', { file, tool, stage: state.stage, assetId: state.current.assetId });
    return true;
  }

  result(this: Controller, blocked?: string): NextResult {
    const state = this.require();
    const brief: Record<string, unknown> = {
      stage: state.stage, assetId: state.current.assetId, planId: state.current.planId, ...Object.assign({}, ...workflows().map((workflow) => workflow.brief?.(state, 'next') ?? {})),
      researcherInput: state.researcherInput?.text, changesRequested: state.current.assetId ? state.progress[state.current.assetId]?.changesRequested : undefined,
      parked: state.parked, approvalQueue: state.approvalQueue.map((item) => `${item.kind}:${item.target}`), scaffold: state.scaffoldBrief, extension: state.extension, autonomy: state.autonomy,
      paths: { project: this.paths.projectMd, assets: this.paths.assets, definitions: this.paths.definitions, ideas: this.paths.ideas, plans: this.paths.plans, checks: this.shared.checks, candidates: this.shared.candidates, papers: this.paths.paperIndex, bibliography: this.paths.bibliography },
    };
    const autonomous = state.status === 'running' && state.autonomy && !state.autonomy.handedOverAt ? `\n${this.autonomyNote(state.autonomy)}` : '';
    return { stage: state.stage, instruction: (blocked ?? this.instruction(state)) + autonomous, brief, blocked };
  }

  extensionInstruction(this: Controller, extension: LoopExtension): string {
    const retired = extension.retired ?? [];
    const kept = extension.baselineRequired.filter((id) => !retired.includes(id));
    // A long project is not listed in full: the list would crowd out the rest of the instruction, and the report checks it anyway.
    const entries = kept.length > EXTENSION_LISTED ? `all ${kept.length} existing required_results entries` : `every existing required_results entry (${kept.join(', ')})`;
    const keep = kept.length ? `keep ${entries} and leave approved statements unchanged` : 'leave approved statements unchanged';
    const replace = retired.length ? ` The required result(s) ${retired.join(', ')} were deprecated or archived: drop them from required_results, and give any revised statement a new asset ID.` : '';
    return ` This extends an approved project: ${keep}; add the new goal as new asset ID(s) and update ## Intended Contribution.${replace}`;
  }

  instruction(this: Controller, state: LoopState): string {
    const asset = state.current.assetId ?? '(none)';
    const input = state.researcherInput ? `\nResearcher input: ${state.researcherInput.text}` : '';
    const report = (outcomes: string) => `\nWhen done run: ${LOOP_COMMAND} report <${outcomes}> --summary "<= 5 lines"`;
    // Every stage declares what the agent is told (controller/stages).
    const spec = stageSpec(state.stage)?.instruction;
    return spec ? spec.call(this, state, { asset, input, report }) : `Run: ${LOOP_COMMAND} next`;
  }

  /** Plans, ideas, and counterexamples that point at an asset; derived on request, never stored in the asset. */
  async derivedForAsset(this: Controller, assetId: string, raw: string): Promise<string> {
    const current = evidenceDigest(raw);
    const plans = (await this.plans()).filter((plan) => plan.data.target_asset === assetId)
      .map((plan) => `${plan.id} (${String(plan.data.status)}${plan.data.status === 'succeeded' && typeof plan.data.proof_digest === 'string' && plan.data.proof_digest !== current ? `, outdated: the ${WORDS.evidence} changed since` : ''})`);
    const ideas = [...(await this.collect(this.paths.ideas)).values()].filter((idea) => Array.isArray(idea.data.related_assets) && idea.data.related_assets.includes(assetId)).map((idea) => `${idea.id} (${String(idea.data.idea_kind ?? DEFAULT_IDEA_KIND)}, ${String(idea.data.status)})`);
    const refutedBy = [...(await this.collect(this.paths.assets)).values()].filter((node) => node.data.refutes === assetId).map((node) => `${node.id} (${String(node.data.status)})`);
    const line = (label: string, items: string[]) => `- ${label}: ${items.length ? items.join(', ') : 'none'}`;
    return ['### Derived relations (not stored in the file)', line('Plans', plans), line('Ideas', ideas), line('Refuted by', refutedBy)].join('\n');
  }

  /** Plans that used an idea, derived from their inspired_by; never stored in the idea. */
  async derivedForIdea(this: Controller, ideaId: string): Promise<string> {
    const plans = (await this.plans()).filter((plan) => Array.isArray(plan.data.inspired_by) && plan.data.inspired_by.map(String).includes(ideaId))
      .map((plan) => ({ id: plan.id, target_asset: typeof plan.data.target_asset === 'string' ? plan.data.target_asset : undefined, status: String(plan.data.status ?? 'pending'), inspired_by: [ideaId] }));
    const usage = ideaUsage(plans).get(ideaId);
    return ['### Derived relations (not stored in the file)', `- Used by plans: ${usage?.uses.length ? usage.uses.map((use) => `${use.plan} for ${use.target} (${use.status})`).join(', ') : 'none'}`].join('\n');
  }
}
