import { LOOP_COMMAND } from '../../executors/AgentProviders';
import type { Controller } from '../Controller';
import { WORDS } from '../../protocol/vocabulary';
import { workflows } from '../workflows';
import { LoopState, LoopStage } from '../state';
import * as path from 'path';
import { sectionContent } from '../../protocol/sections';
import type { StageChanges } from './types';
import type { InstructionContext, StageFolders, StageReportContext, StageResult, StageSpec, StageWrites } from './types';
import { assetClosure } from '../derive/ResearchContext';
import type { ContextPlanner } from '../derive/ResearchContext';
import { requiredAssetIds } from '../../protocol/project';
import { DEFINITION_REVISIONS } from '../support';

/** Building the research graph: the scaffold from the goals, and results and definitions taken from sources. */
/** What to scaffold, and the existing IDs. */
function scaffoldPack({ focus, sources, excluded, notes, add, asset }: ContextPlanner): void {
  add('project', 'project', sources.projectFile, ['Main Problem', 'Required Results'], 0, 'what to scaffold');
  add('index', 'index', undefined, 'all', 1, 'existing IDs; do not duplicate them');
  for (const id of focus.incomplete ?? []) asset(id, 'all', 1, 'statement to complete');
  if (focus.missing?.length) notes.push(`Missing asset IDs to create: ${focus.missing.join(', ')}`);
  excluded.push('bodies of existing assets and definitions (use show <id> when a new statement must match one)', 'paper transcriptions');
}

/** The draft results a source could support, and the indexed papers. */
function sourcesPack({ sources, excluded, add, asset }: ContextPlanner): void {
  add('project', 'project', sources.projectFile, ['Required Results'], 0, 'what needs support');
  const { order } = assetClosure(requiredAssetIds(sources.project), sources.assets);
  for (const id of order) if (sources.assets.get(id)?.data.status === 'draft') asset(id, 'statement', 1, 'draft result a source could support');
  add('papers', 'papers', sources.paperIndexFile, 'all', 2, 'indexed papers (headings and URLs)');
  add('index', 'index', undefined, 'all', 3, 'existing IDs');
  excluded.push('full paper transcriptions (use show <paper_slug> for an outline, then --section)', `${WORDS.evidence}s`);
}

export const sourcesStages = {
  scaffold: {
    kind: 'work', keepsExisting: true, context: { budget: 12000, worker: 'light' },
    pack: scaffoldPack,
    writes(this: Controller, state: LoopState, folders: StageFolders): StageWrites {
      // Revising a rejected definition changes that definition's file, and no other existing one.
      return { folders: [folders.assets, folders.definitions], files: (state.scaffoldBrief?.reviseDefinitions ?? []).map((id) => `${folders.definitions}/${id}.md`) };
    },
    instruction(this: Controller, state: LoopState, { input, report }: InstructionContext): string {
      const brief = state.scaffoldBrief;
      if (brief?.reviseDefinitions?.length) {
        const run = state.autonomy;
        const ids = brief.reviseDefinitions;
        return `Stage scaffold: revise rejected definitions (autonomous mode, so the researcher is not asked). A main result's statement uses ${ids.join(', ')}, and the independent check rejected the current version of ${ids.length > 1 ? 'each' : 'it'}. The verdict:\n${ids.map((id) => `- ${id}: ${brief.verdicts?.[id] ?? `the latest node_check decision on it in ${this.paths.researchRoot}/decisions/`}`).join('\n')}\nRevise ${this.paths.definitions}/<id>.md so it says what the original problem says: fix what the verdict names, keep the ID, status: draft, and change nothing else. Revision ${ids.map((id) => `${(run?.definitionRevisions?.[id] ?? 0) + 1} of ${DEFINITION_REVISIONS} for ${id}`).join(', ')}; the loop checks the new version independently. If it is still rejected after the last one, the run hands back: only the researcher can then confirm or change it. Do not modify other existing assets or definitions; never approve a definition. Run research-maintenance validate and links.${input}${report('complete|question')}`;
      }
      if (brief?.missingDefinitions?.length && !brief.missing?.length && !brief.incomplete?.length) {
        return `Stage scaffold. These definitions are used but have no file: ${brief.missingDefinitions.join(', ')}. Draft each in ${this.paths.definitions}/<id>.md with type: definition, a title "Definition (concept)", status: draft, source (original, or paper/textbook with paper_id and location when the meaning is taken from a source), depends_on for the definitions it uses, and the defining statement with its notation. When the ID names a hypothesis the results take for granted rather than a concept, add definition_kind: assumption and title it "Assumption (...)"; for notation or a normalization with no ${WORDS.subjective} content, definition_kind: convention and "Convention (...)". Read the results that use it so the definition says what they need; search the library first (${LOOP_COMMAND} library search <words>) and, if a lib_ definition means the same, point the users at it instead of drafting. Do not modify existing assets or definitions; never approve a definition. Run research-maintenance validate and links.${input}${report('complete|question')}`;
      }
      return `Stage scaffold. Create missing draft assets in ${this.paths.assets}/ for ${brief?.missing?.length ? `missing IDs: ${brief.missing.join(', ')}` : 'every required result and dependency'}${brief?.incomplete?.length ? `; complete the statements of: ${brief.incomplete.join(', ')}` : ''}. Each needs type, title, status: draft, source.kind original (or paper/textbook with paper_id and location when genuinely cited), depends_on, uses_definitions, and a precise ## Statement.${workflows().map((workflow) => workflow.scaffoldNote ? ` ${workflow.scaffoldNote}` : '').join('')} Create draft definitions in ${this.paths.definitions}/ as needed. Before creating a dependency or definition, search the library of known results (${LOOP_COMMAND} library search <words>) and reference a matching lib_ ID in depends_on/uses_definitions instead of re-creating it. Do not modify existing assets or definitions. Use the ${WORDS.extractionSkill} skill, then run research-maintenance validate and links.${input}${report('complete|question')}`;
    },
    async report(this: Controller, { state, finish, validated }: StageReportContext): Promise<StageResult> {
      await this.extracted((await validated()).added);
      const revised = state.scaffoldBrief?.reviseDefinitions;
      delete state.scaffoldBrief;
      await this.stashStageFiles();
      if (revised?.length && state.autonomy) {
        state.autonomy.definitionRevisions = { ...state.autonomy.definitionRevisions, ...Object.fromEntries(revised.map((id) => [id, (state.autonomy!.definitionRevisions?.[id] ?? 0) + 1])) };
        await this.event('definitions_revised', { ids: revised });
        return finish(`Revision recorded; the loop checks ${revised.join(', ')} again. Continue with next.`, 'select');
      }
      return finish('Scaffold recorded. Next: sources.', 'sources');
    },
  },
  sources: {
    kind: 'work', keepsExisting: true, context: { budget: 16000, worker: 'light' },
    pack: sourcesPack,
    async validate(this: Controller, { added, modified, folders }: StageChanges): Promise<string[]> {
      const problems: string[] = [];
      const { before } = await this.changedFiles();
      for (const file of [this.paths.paperIndex, this.paths.bibliography]) {
        if (!modified.includes(file)) continue;
        const raw = await this.files.readFile(file);
        const original = await this.originalFromGitOrSnapshot(file, before);
        if (original !== undefined && !raw.startsWith(original.trimEnd())) problems.push(`${file}: append only; existing entries changed.`);
      }
      const existing = await this.paperIds();
      const index = await this.files.readFile(this.paths.paperIndex).catch(() => '');
      const bib = await this.files.readFile(this.paths.bibliography).catch(() => '');
      for (const paperId of existing) {
        const section = sectionContent(index, paperId);
        if (added.some((file) => path.posix.dirname(file) === folders.assets) && !/https?:\/\//.test(section) && !new RegExp(`^@\\w+\\{${paperId},`, 'm').test(bib)) problems.push(`${paperId}: paper needs a stable source URL and a BibTeX entry.`);
      }
      return problems;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.assets, folders.definitions], files: [this.paths.paperIndex, this.paths.bibliography] };
    },
    instruction(this: Controller, _state: LoopState, { report }: InstructionContext): string {
      return `Stage sources. Find results from indexed papers (or a verifiable new paper) that the required results can use; ${WORDS.paperImportSkill} and ${WORDS.extractionSkill} cover transcription and extraction. For a new paper append a ## slug section with a stable DOI/arXiv/publisher URL to ${this.paths.paperIndex} and a matching BibTeX entry to ${this.paths.bibliography}; never change existing entries. Create only draft, paper-sourced assets (paper_id and exact location) and draft definitions. If a source cannot be verified, do not cite it: ask the researcher or record an idea. Return none when nothing verifiable exists.${report('complete|none|question')}`;
    },
    async report(this: Controller, { finish, validated }: StageReportContext): Promise<StageResult> {
      await this.extracted((await validated()).added);
      return finish('Sources recorded. Next: select.', 'select');
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
