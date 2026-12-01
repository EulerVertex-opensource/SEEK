import * as path from 'path';
import { PRODUCT_NAME } from '../protocol/vocabulary';
import { ProjectPaths, ResearchAssistantConfig } from '../protocol/config';
import { STORED } from '../protocol/stored';

/**
 * Pure path resolution shared by the extension and the bundled CLI scripts.
 * It must not import `vscode`.
 */

export const PROJECT_CONFIG_PATH = '.research-assistant.json';

export const SHARED_RESEARCH_DEFAULTS: ResearchAssistantConfig['research'] = {
  root: 'research',
  project: 'research/project.md',
  paperIndex: 'research/papers.md',
  assets: 'research/assets',
  definitions: 'research/definitions',
  ideas: 'research/ideas',
  plans: 'research/plans',
  papers: 'research/papers',
  localSourcePdfs: 'research-local/raw_papers',
};

export const LEGACY_RESEARCH_DEFAULTS: ResearchAssistantConfig['research'] = {
  root: '.',
  project: 'project.md',
  paperIndex: 'papers.md',
  assets: 'assets',
  definitions: 'definitions',
  ideas: 'ideas',
  plans: 'plans',
  papers: 'papers',
  localSourcePdfs: 'raw_papers',
};

export function normalizeRelative(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const normalized = path.posix.normalize(value.replace(/\\/g, '/')).replace(/^\.\//, '');
  if (path.posix.isAbsolute(normalized) || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`${PRODUCT_NAME} paths must stay inside the workspace: ${value}`);
  }
  return normalized || '.';
}

export function joinProjectPath(projectRoot: string, child: string): string {
  return projectRoot === '.' ? child : path.posix.join(projectRoot, child);
}

/**
 * The kernel's blocks of the config, normalized; every other block (the manuscript's, sync's) is
 * carried through as stored, for the package that owns it to normalize.
 */
export function normalizeConfig(raw: Partial<ResearchAssistantConfig>): ResearchAssistantConfig {
  const { version: _version, layout: rawLayout, contextBudgets: rawBudgets, research: rawResearch, ...blocks } = raw;
  const layout = rawLayout === 'legacy' ? 'legacy' : STORED.sharedLayout;
  const researchDefaults = layout === 'legacy' ? LEGACY_RESEARCH_DEFAULTS : SHARED_RESEARCH_DEFAULTS;
  const research = rawResearch ?? researchDefaults;
  const ideaPath = normalizeRelative(research.ideas, researchDefaults.ideas);

  const contextBudgets = normalizeContextBudgets(rawBudgets);
  return {
    ...blocks,
    version: 1,
    layout,
    ...(contextBudgets ? { contextBudgets } : {}),
    research: {
      root: normalizeRelative(research.root, researchDefaults.root),
      project: normalizeRelative(research.project, researchDefaults.project),
      paperIndex: normalizeRelative(research.paperIndex, researchDefaults.paperIndex),
      assets: normalizeRelative(research.assets, researchDefaults.assets),
      definitions: normalizeRelative(research.definitions, researchDefaults.definitions),
      ideas: ideaPath,
      plans: normalizeRelative(research.plans, path.posix.join(path.posix.dirname(ideaPath), 'plans')),
      ...(research.remarks ? { remarks: normalizeRelative(research.remarks, path.posix.join(path.posix.dirname(ideaPath), 'remarks')) } : {}),
      papers: normalizeRelative(research.papers, researchDefaults.papers),
      localSourcePdfs: normalizeRelative(research.localSourcePdfs, researchDefaults.localSourcePdfs),
      ...(research.library ? { library: normalizeRelative(research.library, joinProjectPath(normalizeRelative(research.root, researchDefaults.root), 'library')) } : {}),
    },
  };
}

/**
 * Where the manuscript's files sit when its block does not say, by layout. The bibliography is the
 * kernel's (the papers the research cites), and projects store its place in that block.
 */
export function manuscriptRootDefault(layout: unknown): string { return layout === 'legacy' ? 'manuscript' : '.'; }
export function bibliographyDefault(layout: unknown): string { return layout === 'legacy' ? 'reference.bib' : 'references.bib'; }

/** The bibliography's path, from the manuscript block's `projectRoot` and `bibliography` (STORED.manuscriptBlock). */
export function bibliographyPath(config: Partial<ResearchAssistantConfig>): string {
  const block = config[STORED.manuscriptBlock];
  const stored = block && typeof block === 'object' ? block as { projectRoot?: unknown; bibliography?: unknown } : {};
  const root = normalizeRelative(stored.projectRoot, manuscriptRootDefault(config.layout));
  return joinProjectPath(root, normalizeRelative(stored.bibliography, bibliographyDefault(config.layout)));
}

/** Keep positive whole token budgets keyed by stage name; undefined when none are set. */
export function normalizeContextBudgets(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>)
    .filter(([stage, value]) => /^[a-z_]+$/.test(stage) && typeof value === 'number' && Number.isFinite(value) && value > 0)
    .map(([stage, value]) => [stage, Math.round(value as number)] as const);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function resolvePaths(config: ResearchAssistantConfig): ProjectPaths {
  return {
    config: PROJECT_CONFIG_PATH,
    bibliography: bibliographyPath(config),
    researchRoot: normalizeRelative(config.research.root, 'research'),
    projectMd: normalizeRelative(config.research.project, 'research/project.md'),
    paperIndex: normalizeRelative(config.research.paperIndex, 'research/papers.md'),
    assets: normalizeRelative(config.research.assets, 'research/assets'),
    definitions: normalizeRelative(config.research.definitions, 'research/definitions'),
    ideas: normalizeRelative(config.research.ideas, 'research/ideas'),
    plans: normalizeRelative(config.research.plans, path.posix.join(path.posix.dirname(config.research.ideas), 'plans')),
    remarks: normalizeRelative(config.research.remarks, path.posix.join(path.posix.dirname(normalizeRelative(config.research.ideas, 'research/ideas')), 'remarks')),
    library: config.research.library ? normalizeRelative(config.research.library, 'research/library') : joinProjectPath(normalizeRelative(config.research.root, 'research'), 'library'),
    writingRoot: path.posix.join(normalizeRelative(config.research.root, 'research'), 'writing'),
    writingOutline: path.posix.join(normalizeRelative(config.research.root, 'research'), 'writing', 'outline.md'),
    writingSections: path.posix.join(normalizeRelative(config.research.root, 'research'), 'writing', 'sections'),
    papers: normalizeRelative(config.research.papers, 'research/papers'),
    localSourcePdfs: normalizeRelative(config.research.localSourcePdfs, 'research-local/raw_papers'),
  };
}

/** Resolve project paths from the raw contents of `.research-assistant.json`. */
export function pathsFromConfigText(raw: string): ProjectPaths {
  return resolvePaths(normalizeConfig(JSON.parse(raw) as Partial<ResearchAssistantConfig>));
}
