/** What the dashboard shows beside the research nodes: the project summary, its layout state, paper entries, and the manuscript build. */

/** What the dashboard derives for project.md instead of storing it there: progress, open questions, writing. */
export interface ProjectSummary {
  /** project.md predates schema 2; `research-maintenance migrate` upgrades it. */
  legacy: boolean;
  required: Array<{ id: string; role?: string; title?: string; status?: string }>;
  assets: { approved: number; draft: number };
  openQuestions: Array<{ id: string; title: string }>;
  /** Section titles in manuscript order, or empty when there is no outline yet. */
  writingSections: string[];
}

export type LayoutMode = 'editor' | 'preview' | 'split';

export interface UIState {
  layoutMode: LayoutMode;
  splitRatio: number;     // fraction of width given to editor in split mode, 0.2–0.8
  nodeListWidth: number;  // pixel width of the node list column
  metadataHeight: number; // pixel height of the metadata pane in NodeDetail
  showTechnical: boolean; // show IDs, file paths, and the agent's raw last step on the research pages
}

export const DEFAULT_UI_STATE: UIState = {
  layoutMode: 'split',
  splitRatio: 0.5,
  nodeListWidth: 240,
  metadataHeight: 220,
  showTechnical: false,
};

export interface PaperEntry {
  slug: string;
  mdSection: string; // raw text of the ## slug section body (without the header line)
  bibEntry: string;  // full @type{slug,...} bib entry text
}

