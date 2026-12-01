import type { STORED } from './stored';

/** The project configuration (.research-assistant.json) and the paths resolved from it. */

/**
 * Where the research folders sit by default: beside the manuscript at the project root, or, in
 * projects from the first versions, at the root with the manuscript in a folder of its own.
 */
export type ProjectLayout = typeof STORED.sharedLayout | 'legacy';

/**
 * The kernel's part of .research-assistant.json. The packages that use the project's other files
 * keep their own blocks beside it (the manuscript capability's `latex`, the sync capability's
 * `sync`); the kernel carries them through unread, except where the bibliography sits (manuscriptBlock).
 */
export interface ResearchAssistantConfig {
  version: 1;
  layout: ProjectLayout;
  /** Per-stage token budgets for the loop's context packs, overriding the defaults. */
  contextBudgets?: Record<string, number>;
  /** The workflow each Asset type goes through, where the project chooses another the domain allows (protocol/families.ts). */
  workflows?: Record<string, string>;
  research: {
    root: string;
    project: string;
    paperIndex: string;
    assets: string;
    definitions: string;
    ideas: string;
    plans: string;
    papers: string;
    localSourcePdfs: string;
    /** Known results imported from earlier work or papers; defaults to `<root>/library`. */
    library?: string;
    /** Remarks (annotations on results); defaults to `remarks` beside the ideas folder. */
    remarks?: string;
  };
  /** The blocks of other packages, carried through unread. */
  [block: string]: unknown;
}

/** All paths are workspace-relative and normalized to POSIX separators. */
export interface ProjectPaths {
  config: string;
  /** The BibTeX entries of the papers the research cites (sources, library citations). */
  bibliography: string;
  researchRoot: string;
  projectMd: string;
  paperIndex: string;
  assets: string;
  definitions: string;
  ideas: string;
  plans: string;
  /** Remarks: annotations on results and definitions, one file each; not nodes. */
  remarks: string;
  /** Library of known results: `<library>/<collection>/assets|definitions/lib_*.md`. */
  library: string;
  writingRoot: string;
  writingOutline: string;
  writingSections: string;
  papers: string;
  localSourcePdfs: string;
}
