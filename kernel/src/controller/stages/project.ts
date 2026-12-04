import { assetClosure } from '../derive/ResearchContext';
import { LOOP_COMMAND } from '../../executors/AgentProviders';
import { projectSection, requiredAssetIds } from '../../protocol/project';
import { AUXILIARY_TYPES, COMMITTED_TYPES, INACTIVE_STATUSES, QUESTION_IDEA_KIND } from '../../protocol/families';
import { workflows } from '../workflows';
import type { LoopState as State } from '../state';
import type { Controller } from '../Controller';
import { LoopState, LoopStage } from '../state';
import { ASSESSMENT_PATH } from '../../store/files';
import type { InstructionContext, StageFolders, StageReportContext, StageResult, StageSpec, StageWrites } from './types';
import type { ContextPlanner } from '../derive/ResearchContext';
import { WORDS } from '../../protocol/vocabulary';

/** The project contract: agreeing the goals, drafting project.md, and its review. */
/** The current goals and the open questions. */
function discussGoalsPack({ sources, excluded, add }: ContextPlanner): void {
  add('project', 'project', sources.projectFile, ['Main Problem', 'Scope and Assumptions'], 0, 'current goals');
  // Open questions live in question ideas, not in project.md.
  for (const idea of sources.ideas.values()) if (idea.data.status === 'draft' && idea.data.idea_kind === QUESTION_IDEA_KIND) add('idea', idea.id, idea.file, 'summary', 1, 'open question');
  excluded.push('other research nodes (not needed to discuss goals)');
}

/** project.md, and the IDs the required results may reuse. */
function draftProjectPack({ sources, excluded, add }: ContextPlanner): void {
  add('project', 'project', sources.projectFile, 'all', 0, 'the file this stage edits');
  add('index', 'index', undefined, 'all', 2, 'existing node IDs, so required results reuse them');
  excluded.push('node bodies');
}

/** What the researcher approves. */
function reviewProjectPack({ sources, add }: ContextPlanner): void {
  add('project', 'project', sources.projectFile, ['Main Problem', 'Scope and Assumptions', 'Intended Contribution', 'Required Results'], 0, 'what the researcher approves');
}

/** The autonomous exploration a workflow started, if draft_project carries one out now (Workflow.exploration). */
function explorationOf(state: State) {
  const kind = state.researcherInput?.kind;
  return kind ? workflows().map((workflow) => workflow.exploration).find((exploration) => exploration?.inputKind === kind) : undefined;
}

export const projectStages = {
  discuss_goals: {
    kind: 'researcher', reselect: true, context: { budget: 4000 },
    pack: discussGoalsPack,
    instruction(this: Controller, _state: LoopState, { input }: InstructionContext): string {
      return `Stage discuss_goals. Ask the researcher for the research goal, the main claim, and constraints with ask_researcher(kind: "goals"). If they answer, the loop moves to draft_project automatically. Without the MCP tool, ask in chat and record the answer with: ${LOOP_COMMAND} question answer --text "..." (or report complete --summary "<their goal>").${input}`;
    },
    async report(this: Controller, { state, report, finish }: StageReportContext): Promise<StageResult> {
      if (!report.summary.trim()) throw new Error('Report the researcher\'s goal in --summary.');
      state.researcherInput = { kind: 'goals', text: report.summary.trim(), at: this.now() };
      return finish('Goals recorded. Draft project.md.', 'draft_project');
    },
  },
  draft_project: {
    kind: 'work', context: { budget: 8000 },
    pack: draftProjectPack,
    writes(this: Controller, _state: LoopState, _folders: StageFolders): StageWrites {
      return { files: [this.paths.projectMd] };
    },
    instruction(this: Controller, state: LoopState, { input, report }: InstructionContext): string {
      // An autonomous exploration a workflow started (Workflow.exploration): its own words, then the extension's.
      const exploration = explorationOf(state);
      if (exploration) return `Stage draft_project: an autonomous exploration.\n${state.researcherInput!.text}\nIf you take one up, edit only ${this.paths.projectMd}${exploration.edits ? ` (${exploration.edits})` : ''}.${state.extension && !state.extension.projectApproved ? this.extensionInstruction(state.extension) : ''}`;
      if (state.researcherInput?.kind === 'autonomous_revision') return `Stage draft_project: an autonomous reassessment of the goals.\n${state.researcherInput.text}\nIf you add goals, edit only ${this.paths.projectMd}.${state.extension && !state.extension.projectApproved ? this.extensionInstruction(state.extension) : ''}`;
      if (state.researcherInput?.kind === 'intake') return `Stage draft_project, from the researcher's own results (extracted from what they uploaded). Draft or revise ${this.paths.projectMd} only; never edit the extracted results. Keep its frontmatter \`type: project\` and list under \`required_results\` every main result named below (\`- id: <id>\` with \`role: ...\`); their ${AUXILIARY_TYPES[0]}s follow through depends_on. ## Main Problem states what the main results establish; ## Scope and Assumptions the standing hypotheses of the upload; ## Intended Contribution that the project completes and verifies these results, naming the gaps the checks found and the results still without a ${WORDS.evidence}; ## Background what the upload builds on. Record open questions as ideas. Report with a summary the researcher reads with the approval: one line on the goals, then the gaps the loop will try to fill, by result title.${state.extension && !state.extension.projectApproved ? this.extensionInstruction(state.extension) : ''}${input}${report('complete|question')}`;
      return `Stage draft_project. Draft or revise ${this.paths.projectMd} only. Keep its frontmatter \`type: project\` and list every result the project must establish under \`required_results\` (one entry per stable snake_case asset ID: \`- id: main_${COMMITTED_TYPES[0]}\` with \`role: ...\`). Fill ## Main Problem, ## Scope and Assumptions (including scope decisions), ## Intended Contribution, and ## Background. Record open questions as ideas (record_idea with kind question), not in project.md; do not list known results or writing status: the dashboard derives them. Do not claim approval.${state.extension && !state.extension.projectApproved ? this.extensionInstruction(state.extension) : ''}${input}${report('complete|question')}`;
    },
    async report(this: Controller, { state, report, stage, run, finish, validated }: StageReportContext): Promise<StageResult> {
      await validated();
      const project = await this.files.readFile(this.paths.projectMd);
      if (!projectSection(project, 'Main Problem')) throw new Error('project.md needs a ## Main Problem.');
      if (!requiredAssetIds(project).length) throw new Error('project.md needs required_results with asset IDs.');
      if (state.researcherInput?.kind === 'intake' && state.intake) {
        const assets = await this.collectKind('asset');
        const unlisted = state.intake.main.filter((id) => assets.has(id) && !INACTIVE_STATUSES.has(assets.get(id)!.data.status) && !requiredAssetIds(project).includes(id));
        if (unlisted.length) throw new Error(`List the researcher's main result(s) ${unlisted.join(', ')} under required_results: the researcher asked the loop to complete and verify them. If they asked to leave one out, ask them to deprecate it in the dashboard first.`);
      }
      const assessment = run && state.researcherInput?.kind === 'autonomous_revision' ? run.assessment ?? { at: this.now(), proved: [], setAside: [] } : undefined;
      const exploration = run ? explorationOf(state) : undefined;
      const exploring = Boolean(exploration);
      const added = (assessment || exploring) && state.extension ? requiredAssetIds(project).filter((id) => !state.extension!.baselineRequired.includes(id)) : [];
      if (exploring && report.outcome === 'none') {
        // No conjecture worth the budget: the goals stay as they were, and the run ends.
        delete state.extension;
        state.researcherInput = undefined;
        await this.setStage('select', { assetId: undefined });
        const kind = await this.idleKind();
        const going = kind === 'stuck' && run ? await this.goOn(run, `it found ${exploration!.nothing}`) : undefined;
        return { stage: 'select', message: going ?? await this.handOver(kind, `it found ${exploration!.nothing} (${report.summary.split('\n')[0]})`) };
      }
      if (exploring && !added.length) throw new Error(`Nothing changed: ${exploration!.unchanged}, or run ${LOOP_COMMAND} report none --summary "<why>".`);
      // The goals as project.md now states them: a workflow may refuse ones it cannot pursue (Workflow.goalsProblem).
      const goalAssets = await this.collectKind('asset');
      const order = assetClosure(requiredAssetIds(project), goalAssets).order;
      for (const workflow of workflows()) {
        const problem = workflow.goalsProblem?.(order, goalAssets);
        if (problem) throw new Error(problem);
      }
      if (assessment) {
        const broughtBack = (assessment.broughtBack ?? []).filter((id) => !state.parked[id]);
        if (report.outcome === 'none' && !broughtBack.length) {
          // A first `none` is answered with the leading candidates: the run ends only once the agent has said why each stays set aside.
          const candidates = assessment.candidates ?? [];
          if (candidates.length && !assessment.declined) {
            if (report.confirm) throw new Error(`Run ${LOOP_COMMAND} report none --summary "<why>" without --confirm first; the loop then names the results to go through.`);
            assessment.declined = report.summary.trim();
            await this.save();
            await this.event('autonomy_none_questioned', { candidates });
            return { stage, message: `Before the loop hands back, go through the leading set-aside results one by one: ${candidates.join(', ')}. Read each (${LOOP_COMMAND} show <id>; their obstructions are in ${ASSESSMENT_PATH}) and judge whether something ${WORDS.established} since it was set aside, or a different idea, gets past its obstruction, and whether a new ${AUXILIARY_TYPES[0]} could supply its missing step (option b). If one can be brought back, run ${LOOP_COMMAND} budget allocate <id> <n> --reason "..."; if a ${AUXILIARY_TYPES[0]} can supply a step, add it to project.md; then report complete. Otherwise run: ${LOOP_COMMAND} report none --confirm --summary "<one line per result: <id>: why it stays set aside, and why no ${AUXILIARY_TYPES[0]} can supply its missing step now>"` };
          }
          if (candidates.length) {
            if (!report.confirm) throw new Error(`Add --confirm once you have gone through ${candidates.join(', ')}, or bring one back with ${LOOP_COMMAND} budget allocate.`);
            const missing = candidates.filter((id) => !report.summary.includes(id));
            if (missing.length) throw new Error(`Say for each leading result why it stays set aside; the summary does not mention ${missing.join(', ')}.`);
          }
          // The agent found nothing sound to do: the goals stay as they were, and the run ends.
          const why = (assessment.declined || report.summary).split('\n')[0];
          delete state.extension;
          state.researcherInput = undefined;
          await this.setStage('select', { assetId: undefined });
          const going = run ? await this.goOn(run, 'it found no sound revision of the goals') : undefined;
          return { stage: 'select', message: going ?? await this.handOver('stuck', `it found no sound revision of the goals (${why})`) };
        }
        if (!added.length && !broughtBack.length) throw new Error(`Nothing changed: bring back a set-aside result (${LOOP_COMMAND} budget allocate <id> <n> --reason "..."), add a goal under a new asset ID in required_results, or run ${LOOP_COMMAND} report none --summary "<why>".`);
        const blocked = await this.setAsideDependencies(broughtBack);
        if (blocked.length) throw new Error(`The results you brought back still depend on set-aside ${blocked.join(', ')}: bring those back too, or set a result aside again (${LOOP_COMMAND} park <id> --reason agent_gave_up --note "...").`);
        delete assessment.broughtBack;
        if (!added.length) {
          // Only brought back: there is nothing to extend, and an untouched project needs no approval.
          delete state.extension;
          if (await this.isProjectApproved(project)) {
            state.researcherInput = undefined;
            return finish(`Brought back ${broughtBack.join(', ')}. Continue with ${LOOP_COMMAND} next.`, 'select');
          }
        }
      }
      const extensionProblems = await this.extensionProblems(project);
      if (extensionProblems.length) throw new Error(`Stage draft_project validation failed:\n- ${extensionProblems.join('\n- ')}`);
      if (added.length) await this.event('autonomy_goals_added', { ids: added });
      await this.enqueueApproval('project', 'project', report.summary || 'Project goals drafted.');
      state.researcherInput = undefined;
      if ((await this.autoApproveQueued()).includes('project:project')) return finish('project.md drafted and approved automatically (auto mode). Continue with next.', 'select');
      return finish('project.md drafted; request the researcher\'s approval with request_approval(kind: "project").', 'review_project');
    },
  },
  review_project: {
    kind: 'researcher', reselect: true, context: { budget: 4000 },
    pack: reviewProjectPack,
    instruction(this: Controller, _state: LoopState): string {
      return `Stage review_project. Call request_approval(kind: "project", target: "project", summary: "<what changed>") so the researcher can approve project.md. Do not edit files. Then run: ${LOOP_COMMAND} next`;
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
