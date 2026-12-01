import { AGENT_PROVIDERS } from '@seek/kernel/executors/AgentProviders';
import type { LoopFiles } from '@seek/kernel/store/files';
import { renderImpact } from './manuscriptImpact';
import { ManuscriptPaths, loadManuscriptImpact } from './ManuscriptImpactLoader';

/** The manuscript CLI as the draft-latex skill documents it. */
export const MANUSCRIPT_COMMAND = `node ${AGENT_PROVIDERS.codex.skillsDir}/draft-latex/scripts/manuscript-writing.cjs`;

/**
 * The manuscript's freshness against the research, a second status beside the loop stage:
 * research can be ready while the manuscript is uncovered or stale. Undefined before an outline exists.
 * The hosts add it to `status` and, through ControllerOptions.atReady, to the instruction at `ready`.
 */
export async function manuscriptStatus(files: LoopFiles, paths: ManuscriptPaths): Promise<string | undefined> {
  let impact;
  try { impact = await loadManuscriptImpact(files, paths); } catch (error) { return `Manuscript: unreadable (${error instanceof Error ? error.message : String(error)})`; }
  if (!impact) return undefined;
  if (impact.state === 'current' && !impact.unplacedRemarks.length) return renderImpact(impact).split('\n')[0];
  return `${renderImpact(impact)}\nUpdate only these sections: plan-manuscript for uncovered results${impact.unplacedRemarks.length ? ' and approved remarks (propose where each goes, or list it under ## Excluded of the brief of its result; the researcher decides)' : ''}, draft-latex for stale ones (${MANUSCRIPT_COMMAND} prepare <section> lists only what changed). After the researcher reviews a section, they lock it with ${MANUSCRIPT_COMMAND} lock <section> --apply.`;
}

/** The next step once the research is ready (ControllerOptions.readyStep): plan the paper, or place an extension's new results in it. */
export function manuscriptReadyStep(newResults: readonly string[]): string {
  if (newResults.length) return 'If a manuscript already exists, use the plan-manuscript skill to place only these into the existing outline (new or adjusted section briefs), then redraft only the affected sections; keep the other briefs and TeX files. Otherwise tell the researcher the project is ready for the plan-manuscript skill.';
  return 'Tell the researcher the project is ready for the plan-manuscript skill.';
}
