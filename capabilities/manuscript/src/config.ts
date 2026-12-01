import * as path from 'path';
import type { ProjectPaths, ResearchAssistantConfig } from '@seek/kernel/protocol/config';
import { STORED } from '@seek/kernel/protocol/stored';
import { bibliographyDefault, bibliographyPath, joinProjectPath, manuscriptRootDefault, normalizeRelative } from '@seek/kernel/store/ProjectPathsCore';

/**
 * The manuscript's place in the project: the `latex` block of .research-assistant.json, which this
 * capability owns, and the paths resolved from it. The bibliography sits in the same folder, but
 * it is the kernel's (the papers the research cites), so its path comes from the kernel.
 */
export interface ManuscriptConfig {
  projectRoot: string;
  main: string;
  bibliography: string;
  macros: string[];
  notations: string | null;
  sections: string;
}

/** The manuscript's files, project-relative. */
export interface TexPaths {
  mainTex: string;
  bibliography: string;
  macroFiles: string[];
  notations: string | null;
  sections: string;
}

/** A project's paths with its manuscript's, as the hosts and the manuscript tools use them. */
export type ManuscriptProjectPaths = ProjectPaths & TexPaths;

/** The `latex` block, normalized; its defaults depend on the project layout. */
export function normalizeManuscriptConfig(raw: Partial<ResearchAssistantConfig>): ManuscriptConfig {
  const legacy = raw.layout === 'legacy';
  const defaults: ManuscriptConfig = legacy
    ? { projectRoot: manuscriptRootDefault('legacy'), main: 'main.tex', bibliography: bibliographyDefault('legacy'), macros: ['macro.tex'], notations: 'notations.tex', sections: 'sections' }
    : { projectRoot: manuscriptRootDefault(STORED.sharedLayout), main: 'main.tex', bibliography: bibliographyDefault(STORED.sharedLayout), macros: [], notations: null, sections: 'sections' };
  const latex = (raw[STORED.manuscriptBlock] ?? defaults) as Partial<ManuscriptConfig>;
  return {
    projectRoot: normalizeRelative(latex.projectRoot, defaults.projectRoot),
    main: normalizeRelative(latex.main, defaults.main),
    bibliography: normalizeRelative(latex.bibliography, defaults.bibliography),
    macros: Array.isArray(latex.macros) ? latex.macros.map((item) => normalizeRelative(item, 'macros.tex')) : defaults.macros,
    notations: latex.notations === null || latex.notations === undefined ? null : normalizeRelative(latex.notations, 'notations.tex'),
    sections: normalizeRelative(latex.sections, defaults.sections),
  };
}

/** The manuscript's files, from the config (normalized or as stored). */
export function texPaths(config: Partial<ResearchAssistantConfig>): TexPaths {
  const latex = normalizeManuscriptConfig(config);
  const root = latex.projectRoot;
  return {
    mainTex: joinProjectPath(root, latex.main),
    bibliography: bibliographyPath(config),
    macroFiles: latex.macros.map((item) => joinProjectPath(root, item)),
    notations: latex.notations ? joinProjectPath(root, latex.notations) : null,
    sections: joinProjectPath(root, latex.sections),
  };
}

/** The manuscript's files a publish commits, in order: the main file, the bibliography, macros, notations, and the sections folder. */
export function manuscriptFiles(paths: TexPaths): string[] {
  return [paths.mainTex, paths.bibliography, ...paths.macroFiles, ...(paths.notations ? [paths.notations] : []), paths.sections];
}

/** Build command for `sync prepare --latex` when sync.latexCommand is unset: latexmk with Overleaf's default pdflatex engine, output in .latex-out. */
export function defaultLatexCommand(latex: Pick<ManuscriptConfig, 'projectRoot' | 'main'>): string {
  const root = normalizeRelative(latex.projectRoot, '.');
  const main = joinProjectPath(root, normalizeRelative(latex.main, 'main.tex'));
  // -cd runs latexmk in the main file's folder, so the repository-root .latex-out is relative to it.
  const outdir = path.posix.relative(path.posix.dirname(main), '.latex-out');
  const quote = (value: string) => /^[\w./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
  return `latexmk -pdf -interaction=nonstopmode -halt-on-error -cd -outdir=${quote(outdir)} ${quote(main)}`;
}
