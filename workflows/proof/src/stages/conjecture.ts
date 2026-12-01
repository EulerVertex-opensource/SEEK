import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import * as path from 'path';
import type { Controller } from '@seek/kernel/controller/Controller';
import { LoopState, LoopStage } from '@seek/kernel/controller/state';
import type { InstructionContext, StageFolders, StageReportContext, StageResult, StageSpec, StageWrites } from '@seek/kernel/controller/stages/types';
import { asList } from '@seek/kernel/controller/derive/ResearchContext';
import type { ContextPlanner } from '@seek/kernel/controller/derive/ResearchContext';
import type { Selection } from '@seek/kernel/controller/support';
import type { ChangedFile } from '@seek/kernel/controller/stages/types';
import type { ReportOutcome } from '@seek/kernel/controller/state';
import { TENTATIVE_TYPE } from '@seek/kernel/protocol/families';

/** The idea to make precise, the results it relates to, and the existing conjectures. */
function conjecturePack({ focus, sources, excluded, add, asset, definitionsOf }: ContextPlanner): void {
  const idea = focus.ideaId ? sources.ideas.get(focus.ideaId) : undefined;
  if (!idea) return;
  add('idea', idea.id, idea.file, 'all', 0, 'the conjecture idea to make precise');
  const related = asList(idea.data.related_assets);
  for (const id of related) asset(id, 'statement', 1, 'a result the idea relates to; serves may name it');
  definitionsOf(related, 1, 3);
  add('project', 'project', sources.projectFile, ['Main Problem', 'Required Results'], 1, 'the goals a conjecture may serve');
  for (const node of sources.assets.values()) if (!node.origin && node.data.type === TENTATIVE_TYPE && ['draft', 'approved'].includes(node.data.status)) asset(node.id, 'statement', 2, 'an existing conjecture; do not state it again');
  add('index', 'index', undefined, 'all', 3, 'existing IDs, for depends_on, uses_definitions, and serves');
  excluded.push('proofs (a conjecture is stated, not proved)', 'paper transcriptions');
}

/** Making a conjecture precise. */
export const conjectureStages = {
  conjecture: {
    kind: 'work', context: { budget: 10000, worker: 'deep' },
    pack: conjecturePack,
    validateFile(this: Controller, { state, stage, file, raw, data, modified, inLibrary, folders, isIn }: ChangedFile): string[] {
      const problems: string[] = [];
      if (isIn(folders.assets) && data.type !== TENTATIVE_TYPE) problems.push(`${file}: this stage writes one conjecture (type conjecture) and nothing else in ${folders.assets}.`);
      if (isIn(folders.ideas) && modified && path.posix.basename(file, '.md') === state.current.ideaId && parseMarkdown(raw).data.status !== 'draft') problems.push(`${file}: leave the idea draft; the loop resolves it from your report.`);
      if (modified && !inLibrary && !isIn(folders.ideas)) problems.push(`${file}: existing files may not be changed during ${stage}.`);
      return problems;
    },
    charges: (outcome: ReportOutcome) => outcome === 'complete' || outcome === 'none',
    async stale(this: Controller, state: LoopState): Promise<boolean> {
      const idea = state.current.ideaId ? await this.files.readFile(`${this.paths.ideas}/${state.current.ideaId}.md`).catch(() => '') : '';
      let draft = false;
      try { draft = Boolean(idea) && parseMarkdown(idea).data.status === 'draft'; } catch { /* unreadable: choose again */ }
      return !draft;
    },
    begin(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): void {
      if (selection.stage === 'conjecture') patch.ideaId = selection.ideaId;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.assets, folders.definitions] };
    },
    instruction(this: Controller, state: LoopState, { report }: InstructionContext): string {
      const idea = state.current.ideaId ?? '(none)';
      return `Stage conjecture for the idea ${idea}. The pack holds the idea, the results it relates to, the goals, and the existing conjectures. Make it precise as one new conjecture in ${this.paths.assets}/<id>.md: type conjecture, title, status draft, source.kind original, depends_on, uses_definitions, serves (the results it would unblock or strengthen: an open goal, a set-aside result, or a proved one), a precise statement, and ## Motivation (why it is believed: evidence, special cases; and what it would give). Use existing definitions (search the library first, ${LOOP_COMMAND} library search <words>) or draft new ones in ${this.paths.definitions}/. Do not search, plan, or prove it: the loop searches it for a counterexample next, and the researcher agrees on its statement. If it cannot be stated precisely, or it is known, false, or trivial, write nothing and report none with the reason; the idea stays for the researcher with your note. Run research-maintenance validate and links.${report('complete --asset <id>|none|question')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      const ideaId = state.current.ideaId;
      if (!ideaId) throw new Error(`No conjecture idea is open; run ${LOOP_COMMAND} next.`);
      const { added } = await validated();
      const created = added.filter((file) => path.posix.dirname(file) === this.paths.assets).map((file) => path.posix.basename(file, '.md'));
      state.conjectureTried = [...new Set([...(state.conjectureTried ?? []), ideaId])];
      this.dropConjectureRequest(ideaId);
      if (report.outcome === 'none') {
        if (created.length) throw new Error(`report none writes no conjecture; remove ${created.join(', ')} or report complete --asset <id>.`);
        if (!report.summary.trim()) throw new Error('Say in --summary why the idea cannot be made a precise conjecture now.');
        const file = `${this.paths.ideas}/${ideaId}.md`;
        const parsed = parseMarkdown(await this.files.readFile(file));
        await this.writeOwned(file, stringifyMarkdown(`${parsed.content.trimEnd()}\n\n## Not yet a conjecture\n\n${report.summary.trim()}\n`, parsed.data));
        return finish(`The idea ${ideaId} stays an idea, with your note. Continue with next.`, 'select', { ideaId: undefined });
      }
      if (report.outcome !== 'complete') throw new Error('conjecture outcome must be complete --asset <id>, none, or question.');
      const assetId = report.assetId ?? (created.length === 1 ? created[0] : undefined);
      if (!assetId) throw new Error(`Write exactly one new conjecture and pass --asset <id>; found ${created.length ? created.join(', ') : 'none'}.`);
      if (!created.includes(assetId)) throw new Error(`${assetId} is not a conjecture written in this stage.`);
      await this.resolveIdea(ideaId, assetId);
      return finish(`Conjecture ${assetId} recorded from the idea ${ideaId}. Next: the loop searches it for a counterexample (when allowed), then asks to agree on its statement. Continue with next.`, 'select', { ideaId: undefined });
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
