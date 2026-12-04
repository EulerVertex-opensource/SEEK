import * as crypto from 'crypto';
import * as path from 'path';
import { LOOP_COMMAND } from '../executors/AgentProviders';
import { parseMarkdown } from '../protocol/frontmatter';
import { LoopStage, LoopState, QuestionKind, StageReport } from './state';
import { SNAPSHOT_PATH } from '../store/files';
import { validateResearchFile } from '../store/validation';
import { evidenceWords } from '../protocol/evidence';
import type { EvidenceWords } from '../protocol/domain';
import { REFUTING_TYPE } from '../protocol/families';
import { requiredAssetIds } from '../protocol/project';
import { sectionContent } from '../protocol/sections';
import { approvalFiles, isApprovalPath } from '../store/ApprovalStore';
import { isLibraryPath, libraryFolders, listNodeFiles, locateNodeFile } from '../store/registry';
import { EMPTY_HASH } from './support';
import type { Controller } from './Controller';
import { fileRules, stageSpec } from './stages';
import { workflows } from './workflows';
import type { ChangedFile } from './stages/types';

/**
 * Stage reports: the controller checks the agent's report and changed records before advancing.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class StageReports {

  // ---------- report and validation ----------

  async takeSnapshot(this: Controller): Promise<void> {
    await this.files.writeFile(SNAPSHOT_PATH, JSON.stringify(await this.fingerprints(), null, 0) + '\n');
  }

  async fingerprints(this: Controller): Promise<Record<string, string>> {
    const map: Record<string, string> = {};
    const add = async (file: string) => { const raw = await this.files.readFile(file).catch(() => undefined); if (raw !== undefined) map[file] = crypto.createHash('sha256').update(raw).digest('hex'); };
    const shared = this.shared;
    for (const folder of [this.paths.assets, this.paths.definitions, this.paths.ideas, this.paths.plans, shared.checks, shared.candidates, shared.decisions, shared.handoffs, ...await libraryFolders(this.files, this.paths)]) for (const file of await this.files.listFiles(folder)) await add(file);
    for (const file of [this.paths.projectMd, this.paths.paperIndex, this.paths.bibliography, ...await approvalFiles(this.files, this.paths.researchRoot)]) await add(file);
    return map;
  }

  /** Files added, modified, or removed since the current stage started (the loop's own writes and deletions excepted). */
  async changedFiles(this: Controller): Promise<{ added: string[]; modified: string[]; removed: string[]; before: Record<string, string> }> {
    const before = JSON.parse(await this.files.readFile(SNAPSHOT_PATH).catch(() => '{}')) as Record<string, string>;
    const after = await this.fingerprints();
    const added = Object.keys(after).filter((file) => !(file in before) && after[file] !== EMPTY_HASH).sort();
    const modified = Object.keys(after).filter((file) => file in before && before[file] !== after[file]).sort();
    const removed = Object.keys(before).filter((file) => !(file in after) && before[file] !== EMPTY_HASH).sort();
    return { added, modified, removed, before };
  }

  folders(this: Controller) { return { assets: this.paths.assets, definitions: this.paths.definitions, ideas: this.paths.ideas, plans: this.paths.plans, library: this.paths.library, checks: this.shared.checks, candidates: this.shared.candidates, decisions: this.shared.decisions, handoffs: this.shared.handoffs }; }

  async paperIds(this: Controller): Promise<Set<string>> {
    const index = await this.files.readFile(this.paths.paperIndex).catch(() => '');
    return new Set(index.match(/^##\s+([a-z][a-z0-9_]*)\s*$/gm)?.map((heading) => heading.replace(/^##\s+/, '').trim()) ?? []);
  }

  /** Validate the files written during the current stage against that stage's rules. */
  async validateStageFiles(this: Controller, ignore: Set<string> = new Set()): Promise<{ added: string[]; modified: string[]; problems: string[] }> {
    const state = this.require();
    const changes = await this.changedFiles();
    const scope = this.itemScope ?? (() => true);
    const [added, modified, removed] = [changes.added, changes.modified, changes.removed].map((files) => files.filter((file) => !ignore.has(file) && scope(file)));
    const problems: string[] = [];
    const stage = state.stage;
    const folders = this.folders();
    // No stage deletes research files (ideas aside; library packages are removed by the researcher and checked against their lockfile).
    for (const file of removed) {
      if (path.posix.dirname(file) === folders.ideas || locateNodeFile(file, this.paths)?.origin === 'library') continue;
      problems.push(`${file}: deleted during stage ${stage}. Restore it with git; a result that should go is retired or deprecated, never removed.`);
    }
    const isIn = (file: string, folder: string) => path.posix.dirname(file) === folder;
    // Each stage declares what it may write and its own rules (controller/stages); every stage may write ideas.
    const spec = stageSpec(stage);
    const writes = spec?.writes?.call(this, state, folders);
    const allowedFolders = new Set<string>([folders.ideas, ...(writes?.folders ?? [])]);
    const allowedFiles = new Set<string>(writes?.files ?? []);
    const paperIds = await this.paperIds();
    const choice = await this.workflowChoice();
    const knownAssets = new Set((await listNodeFiles(this.files, this.paths, 'asset')).map((file) => path.posix.basename(file, '.md')));
    const knownDefinitions = new Set((await listNodeFiles(this.files, this.paths, 'definition')).map((file) => path.posix.basename(file, '.md')));
    const cache = new Map<string, unknown>();
    for (const file of [...added, ...modified]) {
      if (isApprovalPath(this.paths.researchRoot, file)) { problems.push(`${file}: approval records were modified; only the researcher may approve. Restore it with git.`); continue; }
      const folder = path.posix.dirname(file);
      if (folder === folders.decisions || folder === folders.handoffs) { problems.push(`${file}: decisions and handoffs are written only by the loop. Restore it with git.`); continue; }
      // The library is curated alongside the research at any stage; git keeps its history, and an edit to an approved result reverts it to draft.
      const inLibrary = isLibraryPath(file, this.paths);
      if (!inLibrary && !allowedFiles.has(file) && !allowedFolders.has(folder)) { problems.push(`${file}: not writable during stage ${stage}.`); continue; }
      if (file === this.paths.paperIndex || file === this.paths.bibliography) continue; // append-only check below
      if (file === this.paths.projectMd) {
        if (!requiredAssetIds(await this.files.readFile(file)).length) problems.push('project.md needs required_results with asset IDs.');
        continue;
      }
      const raw = await this.files.readFile(file);
      // A plan is worded by the workflow of the result it targets.
      let planWords: EvidenceWords | undefined;
      if (isIn(file, folders.plans)) {
        let target: unknown;
        try { target = parseMarkdown(raw).data.target_asset; } catch { /* the validator reports the YAML */ }
        planWords = evidenceWords(typeof target === 'string' ? await this.typeOf(target) : undefined, choice);
      }
      try { validateResearchFile(file, raw, folders, paperIds, planWords ? { planEvidence: () => planWords! } : {}); } catch (error) { problems.push(error instanceof Error ? error.message : String(error)); continue; }
      const data = parseMarkdown(raw).data;
      const changed: ChangedFile = { state, stage, file, raw, data, modified: modified.includes(file), inLibrary, folders, isIn: (target) => isIn(file, target), cache };
      if (changed.modified && spec?.keepsExisting && !inLibrary && !isIn(file, folders.ideas) && !allowedFiles.has(file)) problems.push(`${file}: existing files may not be changed during ${stage}.`);
      if (spec?.validateFile) problems.push(...await spec.validateFile.call(this, changed));
      for (const rules of fileRules()) problems.push(...await rules.call(this, changed));
      if (isIn(file, folders.plans) && data.type === 'plan') {
        const failed = (await this.failedPlans(String(data.target_asset))).filter((id) => id !== path.posix.basename(file, '.md'));
        // Only a plan being written answers the failures so far; an older plan given more work later need not name failures that came after it.
        if (failed.length && data.status === 'pending' && spec?.draftsPlans) {
          const section = sectionContent(parseMarkdown(raw).content, 'Difference from failed plans');
          const missing = failed.filter((id) => !section.includes(id));
          if (missing.length) problems.push(`${file}: ## Difference from failed plans must mention ${missing.join(', ')}.`);
        }
        const adapted = sectionContent(parseMarkdown(raw).content, 'Adapted from');
        for (const id of Array.isArray(data.adapts) ? data.adapts : []) {
          if (typeof id !== 'string' || !knownAssets.has(id)) problems.push(`${file}: adapts unknown result ${String(id)}.`);
          else if (id === data.target_asset) problems.push(`${file}: a plan cannot adapt its own target.`);
          else if (data.status === 'pending' && !adapted.includes(id)) problems.push(`${file}: ## Adapted from must name ${id}, with the hypotheses that transfer and the steps that change.`);
        }
      }
      const isDefinition = locateNodeFile(file, this.paths)?.kind === 'definition';
      for (const dep of Array.isArray(data.depends_on) ? data.depends_on : []) {
        if (typeof dep !== 'string' || !(isDefinition ? knownDefinitions : knownAssets).has(dep)) problems.push(`${file}: unknown dependency ${String(dep)}.`);
      }
      for (const definition of Array.isArray(data.uses_definitions) ? data.uses_definitions : []) if (typeof definition !== 'string' || !knownDefinitions.has(definition)) problems.push(`${file}: unknown definition ${String(definition)}.`);
      if (data.type === REFUTING_TYPE && typeof data.refutes === 'string' && !(await this.files.exists(`${folders.assets}/${data.refutes}.md`))) problems.push(`${file}: refutes unknown asset ${data.refutes}.`);
      for (const target of Array.isArray(data.serves) ? data.serves : []) if (typeof target !== 'string' || !knownAssets.has(target)) problems.push(`${file}: serves unknown result ${String(target)}.`);
    }
    if (spec?.validate) problems.push(...await spec.validate.call(this, { state, stage, added, modified, folders }));
    return { added, modified, problems };
  }

  async originalFromGitOrSnapshot(this: Controller, file: string, _before: Record<string, string>): Promise<string | undefined> {
    // Append-only checks compare against the content recorded at stage start, else the stage's base commit.
    const stash = await this.files.readFile(`${path.posix.dirname(SNAPSHOT_PATH)}/stage-files/${file.replace(/\//g, '__')}`).catch(() => undefined);
    if (stash !== undefined || !this.git) return stash;
    return this.git.showFile(this.state?.current.baseCommit ?? 'HEAD', file);
  }

  /**
   * Refuse to attribute files that git changed during the stage (a pull, a
   * merge, a collaborator's commit) to the agent. Local commits by this
   * researcher at a commit point are fine: they do not change the working tree.
   */
  async staleBaseProblem(this: Controller): Promise<string | undefined> {
    const base = this.state?.current.baseCommit;
    if (!this.git || !base) return undefined;
    const head = await this.git.head();
    if (!head || head === base) return undefined;
    const { added, modified } = await this.changedFiles();
    const touched = [...added, ...modified];
    if (!touched.length) return undefined;
    const viaGit = new Set((await this.git.diffNameStatus(base, head, touched).catch(() => [])).map((entry) => entry.path));
    const overlap = touched.filter((file) => viaGit.has(file));
    if (!overlap.length) return undefined;
    const me = (await this.provenance()).performed_by;
    const authors = await this.git.authors(`${base}..${head}`, overlap);
    const merges = Number((await this.git.run(['rev-list', '--count', '--merges', `${base}..${head}`])).stdout.trim()) || 0;
    if (!merges && authors.every((author) => author === me)) return undefined;
    return `HEAD moved from ${base.slice(0, 8)} to ${head.slice(0, 8)} during stage ${this.state!.stage} and changed ${overlap.join(', ')} (by ${authors.join(', ') || 'unknown'}). These are not this stage's edits. Run \`${LOOP_COMMAND} sync pull --continue\` to re-baseline, then redo the stage.`;
  }

  async stashStageFiles(this: Controller): Promise<void> {
    for (const file of [this.paths.paperIndex, this.paths.bibliography]) {
      const raw = await this.files.readFile(file).catch(() => undefined);
      if (raw !== undefined) await this.files.writeFile(`${path.posix.dirname(SNAPSHOT_PATH)}/stage-files/${file.replace(/\//g, '__')}`, raw);
    }
  }

  async report(this: Controller, report: StageReport): Promise<{ stage: LoopStage; message: string }> {
    const state = this.require();
    if (report.item !== undefined && state.stage !== 'batch') throw new Error('--item belongs to a batch; none is open.');
    // A batch item is charged like the stage it is.
    const item = state.stage === 'batch' ? state.current.batch?.items.find((entry) => entry.item === report.item) : undefined;
    const stage = item?.stage ?? state.stage;
    const assetId = item?.assetId ?? state.current.assetId;
    const result = state.stage === 'batch' ? await this.reportBatchItem(report) : await this.reportStage(report);
    // An autonomous run pays for each attempt a stage says it spent (StageSpec.charges).
    const attempt = Boolean(stageSpec(stage)?.charges?.(report.outcome));
    const handover = attempt ? await this.charge(assetId, stage, report.outcome) : undefined;
    return handover ? { stage: this.require().stage, message: `${result.message}\n${handover}` } : result;
  }

  async reportStage(this: Controller, report: StageReport): Promise<{ stage: LoopStage; message: string }> {
    const state = this.require();
    if (state.status !== 'running') throw new Error(`The loop is ${state.status}; resume it first.`);
    await this.resolveOverdueQuestion();
    // The other items of a batch were done alongside: a question or a decision one of them raised waits until the batch is reported.
    if (state.pendingQuestion && !this.itemMode) throw new Error(`Question ${state.pendingQuestion.id} is still pending; answer it (or wait) before reporting.`);
    const run = await this.autonomy();
    if (run?.deciding && report.outcome !== 'question' && !this.itemMode) throw new Error(await this.decisionInstruction(run.deciding));
    const stale = report.outcome === 'question' ? undefined : await this.staleBaseProblem();
    if (stale) throw new Error(stale);
    const stage = state.stage;
    const finish = async (message: string, next: LoopStage, patch: Partial<LoopState['current']> = {}) => {
      state.lastSummary = { stage, assetId: state.current.assetId, outcome: report.outcome, summary: report.summary, files: [], at: this.now() };
      await this.event('report', { stage, outcome: report.outcome, summary: report.summary, assetId: state.current.assetId, planId: state.current.planId });
      await this.setStage(next, patch);
      return { stage: next, message };
    };
    const validated = async () => {
      const { added, modified, problems } = await this.validateStageFiles();
      if (problems.length) throw new Error(`Stage ${stage} validation failed:\n- ${problems.join('\n- ')}\nFix the files (restore your own unintended changes with git) and report again. A file listed here that you did not change was changed by someone else: do not revert it; ask the researcher (report question).`);
      if (state.lastSummary) state.lastSummary.files = [...added, ...modified];
      return { added, modified };
    };
    if (report.outcome === 'question') {
      // A stage may say what kind of question its report raises (StageSpec.questionKind); any other is a discussion.
      const kind: QuestionKind = stageSpec(stage)?.questionKind?.(report.question ?? '') ?? 'discussion';
      if (run) return { stage: this.require().stage, message: await this.decideAlone(kind, report.question || report.summary) };
      await this.askQuestion(kind, report.question || report.summary);
      return { stage, message: `Question recorded for the researcher. Ask it in chat, then record the answer with: ${LOOP_COMMAND} question answer --text "..."` };
    }
    // Something this stage worked from changed since it began: the work covered an earlier version, and the change is not the agent's to undo.
    const drift = await this.inputDrift();
    if (drift.length) {
      const { problems } = await this.validateStageFiles(new Set(drift.map((input) => input.file)));
      if (problems.length) throw new Error(`Stage ${stage} validation failed:\n- ${problems.join('\n- ')}\nRestore your own unintended changes with git and report again. (Separately, ${[...new Set(drift.map((input) => input.id))].join(', ')} changed during the stage: that is someone else's change; do not revert it.)`);
      const message = await this.afterInputDrift(drift);
      return { stage: this.require().stage, message };
    }
    // Every stage declares how its report advances the loop (controller/stages).
    const handler = stageSpec(stage)?.report;
    if (!handler) throw new Error(`Stage ${stage} takes no report. Run: ${LOOP_COMMAND} next`);
    return handler.call(this, { state, report, stage, run, finish, validated });
  }

  /** A stage extracted research files: each workflow does what it does with them (an independent check, say). */
  async extracted(this: Controller, added: string[]): Promise<void> {
    for (const workflow of workflows()) await workflow.extracted?.call(this, added);
  }
}
