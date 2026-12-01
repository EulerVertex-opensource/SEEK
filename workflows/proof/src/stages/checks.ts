import type { NodeCheckTarget } from '@seek/kernel/protocol/records';
import { PROOF_EVIDENCE } from '../protocol';
import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { DEFAULT_LOOP_SETTINGS } from '@seek/kernel/protocol/loopSettings';
import type { Controller } from '@seek/kernel/controller/Controller';
import { LoopState, LoopStage } from '@seek/kernel/controller/state';
import type { InstructionContext, StageReportContext, StageResult, StageSpec } from '@seek/kernel/controller/stages/types';
import { asList } from '@seek/kernel/controller/derive/ResearchContext';
import type { ContextFocus, ContextPlanner } from '@seek/kernel/controller/derive/ResearchContext';
import type { Selection } from '@seek/kernel/controller/support';
import type { BatchItemDraft, FreezeInputs } from '@seek/kernel/controller/stages/types';
import type { FrozenInput } from '@seek/kernel/controller/state';

/** The node to check: a proof as written, a definition with the results that use it, or a result taken from a source. */
function nodeCheckPack({ focus, sources, excluded, add, asset, definition, deps, definitionsOf }: ContextPlanner): void {
  const node = focus.node;
  if (!node) return;
  if (node.mode === 'proof') {
    asset(node.id, 'all', 0, 'the statement and the proof to verify, as written');
    for (const dep of deps(node.id)) asset(dep, 'statement', 1, 'dependency the proof may use as a black box');
    definitionsOf([node.id], 1, 2);
    excluded.push('remarks', 'proofs of dependencies');
    return;
  }
  if (node.mode === 'definition') {
    definition(node.id, 0, 'the definition to check');
    for (const dep of asList(sources.definitions.get(node.id)?.data.depends_on)) definition(dep, 1, 'a definition it builds on');
    const users = [...sources.assets.values()].filter((item) => asList(item.data.uses_definitions).includes(node.id));
    for (const user of users) asset(user.id, 'statement', 1, 'a result that uses it: the definition must say what this statement needs');
    add('project', 'project', sources.projectFile, ['Main Problem', 'Required Results'], 2, 'the goals: a definition must not make them trivial or vacuous');
  } else {
    asset(node.id, 'all', 0, 'the result taken from a source: check it against the cited location');
    definitionsOf([node.id], 1, 2);
    add('papers', 'papers', sources.paperIndexFile, 'all', 2, 'indexed papers: read the cited location with show <paper_slug> --section ...');
  }
  excluded.push('remarks', 'plans and proofs of other results');
}

/** What an independent check of a node looks at, said once for the loop's stage and for research-loop check. */
export function nodeCheckWhat(node: NodeCheckTarget): string {
  if (node.mode === 'definition') return `the definition ${node.id}: it is well formed (every symbol and term it uses is defined, by itself or by a definition it lists in depends_on, and nothing is circular), it says what the results that use it need, and it does not make a goal trivial, vacuous, or a different problem (an empty class, a condition that already contains the conclusion, a weaker notion than the goals mean); when it cites a source, it matches the source`;
  if (node.mode === 'citation') return `the result ${node.id}, taken from a source: read the cited location (${LOOP_COMMAND} show <paper_slug> --section ...; a library collection names its paper) and check that the statement matches it exactly: every hypothesis kept, quantifiers and their order, constants, the theorem number or page`;
  return `the ${PROOF_EVIDENCE.words.evidence} of ${node.id} as written, against its statement, step by step as a referee would (the verify-${PROOF_EVIDENCE.words.evidence} skill's standard): every step follows, every hypothesis of a cited result or dependency holds where it is used, nothing is assumed that the statement does not give, and every case is covered. A gap that a short argument closes is still a gap: name it`;
}


/** The independent check of a definition, a cited result, or a written proof before auto mode accepts it. */
export const checksStages = {
  verify_node: {
    kind: 'check', batchable: true, keeps: ['node'], context: { budget: 12000, worker: 'deep' },
    pack: nodeCheckPack,
    packNotes: (focus: ContextFocus) => (focus.node?.changed?.length ? [`Re-check: ${focus.node.changed.join(', ')} changed since this proof was last checked. The pack shows their current text. Check every step that uses them against it: a step that held for the old text may not hold now.`] : []),
    focus: (state: LoopState) => (state.current.node ? { node: state.current.node, assetId: undefined } : {}),
    async freeze(this: Controller, current: LoopState['current'], { add, result, inputs }: FreezeInputs): Promise<FrozenInput[] | undefined> {
      const node = current.node;
      if (!node) return undefined;
      if (node.mode === 'proof') await result(node.id, ['statement', 'proof']);
      else await add(node.mode === 'definition' ? 'definition' : 'asset', node.id, 'node');
      return inputs;
    },
    frozenTarget: (current: LoopState['current']) => current.node?.id,
    // A node check whose target no longer waits for auto mode (approved meanwhile, changed, or held for the researcher) is dropped.
    async stale(this: Controller, state: LoopState): Promise<boolean> {
      return !(state.current.node && await this.needsNodeCheck(state.current.node));
    },
    begin(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): void {
      if (selection.stage !== 'verify_node') return;
      patch.node = selection.node;
      patch.assetId = selection.node.id;
    },
    async batchItem(this: Controller, selection: Selection, item: number): Promise<BatchItemDraft | undefined> {
      return selection.stage === 'verify_node' ? { item, stage: 'verify_node', assetId: selection.node.id, node: selection.node } : undefined;
    },
    selectionKey: (selection: Selection) => (selection.stage === 'verify_node' ? selection.node.id : undefined),
    instruction(this: Controller, state: LoopState, { report }: InstructionContext): string {
      const node = state.current.node;
      if (!node) return `Run: ${LOOP_COMMAND} next`;
      const settings = this.lastSettings ?? DEFAULT_LOOP_SETTINGS;
      const why = node.changed?.length ? `This is a re-check: ${node.changed.join(', ')} changed since the proof was last checked; check every step that uses them against their current text (the pack notes it).`
        : settings.autonomy.enabled || settings.autoApprove.enabled ? 'Auto mode approves it only after an independent check; the researcher is not asked.' : 'The researcher reviews it with your verdict.';
      return `Stage verify_node for ${node.id}. ${why} Use the verify-node skill and check ${nodeCheckWhat(node)}. Read only the pack and what you request with show. Change no file: your verdict is the report. Report confirmed --summary "<what you checked>" or rejected --summary "<the first problem: what is wrong and what would fix it>"; question only when the source cannot be read.${report('confirmed|rejected|question')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      await validated();
      const node = state.current.node;
      if (!node) throw new Error(`No node check is in progress. Run: ${LOOP_COMMAND} next`);
      if (report.outcome !== 'confirmed' && report.outcome !== 'rejected') throw new Error('verify_node outcome must be confirmed, rejected, or question.');
      if (!report.summary.trim()) throw new Error('Give your verdict in --summary: what you checked, or the first problem and what would fix it.');
      return finish(await this.recordNodeCheck(node, report.outcome, report.summary.trim()), 'select', { assetId: undefined, node: undefined });
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
