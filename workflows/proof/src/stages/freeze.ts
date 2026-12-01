import { parseMarkdown } from '@seek/kernel/protocol/frontmatter';
import { routeLemmas } from '../protocol/routeSchema';
import type { Controller } from '@seek/kernel/controller/Controller';
import type { FrozenInput, LoopState } from '@seek/kernel/controller/state';
import type { FreezeInputs } from '@seek/kernel/controller/stages/types';

/** What the proof workflow's stages freeze when they begin (kernel frozenInputs.ts compares them at the report). */

/** A check of a candidate rests on the result's statement and what that statement rests on. */
export async function freezeStatement(this: Controller, current: LoopState['current'], { result, inputs }: FreezeInputs): Promise<FrozenInput[] | undefined> {
  if (!current.assetId) return undefined;
  await result(current.assetId, ['statement']);
  return inputs;
}

/** A route's reduction rests on its target's statement and dependencies and on each route lemma's statement. */
export async function freezeReduction(this: Controller, current: LoopState['current'], { add, result, inputs }: FreezeInputs): Promise<FrozenInput[] | undefined> {
  if (!current.assetId) return undefined;
  if (!current.planId) { await result(current.assetId, ['statement']); return inputs; }
  await result(current.assetId, ['statement']);
  let lemmas: string[] = [];
  try { lemmas = routeLemmas(parseMarkdown(await this.files.readFile(`${this.paths.plans}/${current.planId}.md`)).data); } catch { /* missing plan: the stage is recomputed */ }
  for (const lemma of lemmas) if (!inputs.some((input) => input.id === lemma && input.part === 'statement')) await add('asset', lemma, 'statement');
  return inputs;
}
