import { WORKFLOWS } from '@seek/workflows';
import type { LoopStage, ReportOutcome } from '../state';
import type { FileRule, StageSpec } from './types';
import { projectStages } from './project';
import { sourcesStages } from './sources';
import { batchStages } from './batch';
import { idleStages } from './idle';

export type { BatchItemDraft, ChangedFile, FileRule, DriftContext, FreezeInputs, InstructionContext, StageChanges, StageFolders, StageKind, StageReportContext, StageResult, StageSpec, StageWrites } from './types';

/**
 * The stages of the research loop, in order: the kernel's project and sources stages, then the
 * stages of the workflows the profile assembles (search, proofs, checks, routes in @seek/proof),
 * then the kernel's batch and idle stages. The order is the order settings list them in.
 */
const families = (): Array<[string, Partial<Record<LoopStage, StageSpec>>]> => [
  ['kernel', projectStages], ['kernel', sourcesStages],
  ...WORKFLOWS.map((workflow): [string, Partial<Record<LoopStage, StageSpec>>] => [workflow.name, workflow.stages]),
  ['kernel', batchStages], ['kernel', idleStages],
];

function assemble(): Record<LoopStage, StageSpec> {
  const stages: Partial<Record<LoopStage, StageSpec>> = {};
  const owner = new Map<string, string>();
  for (const [from, family] of families()) {
    for (const [stage, spec] of Object.entries(family) as Array<[LoopStage, StageSpec]>) {
      if (owner.has(stage)) throw new Error(`Stage ${stage} is declared twice (${owner.get(stage)} and ${from}).`);
      if (spec.batchable && !spec.batchItem) throw new Error(`Stage ${stage} (${from}) is batchable but says no batch item.`);
      owner.set(stage, from); stages[stage] = spec;
    }
  }
  return stages as Record<LoopStage, StageSpec>;
}

/**
 * The registry is assembled on first use, not when this module loads: a workflow's own modules
 * import kernel modules that import this one, so the workflows may still be loading then.
 */
let assembled: Record<LoopStage, StageSpec> | undefined;

/** Every stage of the research loop and what it declares: the kernel's and each workflow's. */
export function stages(): Readonly<Record<LoopStage, StageSpec>> {
  return (assembled ??= assemble());
}
/** The stages by name, in the order above. */
export function loopStages(): readonly LoopStage[] {
  return Object.keys(stages()) as LoopStage[];
}
/** The stage's spec; undefined for a name no stage of this profile has (a stage of an earlier version, say). */
export function stageSpec(stage: string): StageSpec | undefined {
  const all = stages();
  return Object.prototype.hasOwnProperty.call(all, stage) ? all[stage as LoopStage] : undefined;
}
/** Fields of `current` some stage keeps (StageSpec.keeps): setStage drops each one the new stage does not keep. */
export function stageFields(): readonly string[] {
  return [...new Set(loopStages().flatMap((stage) => stages()[stage].keeps ?? []))];
}
/** The fields of `current` a fresh selection clears (StageSpec.clears), beside the target, plan, and idea, as a patch for setStage. */
export function clearSelection(): Record<string, undefined> {
  return Object.fromEntries([...new Set(loopStages().flatMap((stage) => stages()[stage].clears ?? []))].map((field) => [field, undefined]));
}
/** The default token budget of each stage that has a context pack. */
export function defaultContextBudgets(): Readonly<Partial<Record<LoopStage, number>>> {
  return Object.fromEntries(loopStages().filter((stage) => stages()[stage].context).map((stage) => [stage, stages()[stage].context!.budget]));
}
/** Whether the stage gets a context pack. */
export function hasContextPack(stage: string): boolean { return Boolean(stageSpec(stage)?.context); }
/** The workflows' rules for the files their records live in (Workflow.fileRules). */
export function fileRules(): readonly FileRule[] {
  return WORKFLOWS.flatMap((workflow) => workflow.fileRules ?? []);
}
/** Every report outcome: the kernel's first two, those the workflows' stages take (Workflow.outcomes, which may place the kernel's `question`), then `question`. */
export function reportOutcomes(): readonly ReportOutcome[] {
  return [...new Set<ReportOutcome>(['complete', 'none', ...WORKFLOWS.flatMap((workflow) => workflow.outcomes ?? []), 'question'])];
}
