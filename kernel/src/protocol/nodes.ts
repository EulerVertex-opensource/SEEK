import type { DefinitionKind, IdeaKind, NodeType, ResearchStatus } from './families';
import type { NodeSource } from './schema';

/** Research nodes as the dashboard and the services read them: frontmatter with forward relations only (reverse ones are derived), and remarks as shown under their result. */

/** Frontmatter as the dashboard edits it: forward relations only; reverse ones are derived. */
export interface NodeFrontmatter {
  type: NodeType;
  title: string;
  status?: ResearchStatus;
  tags: string[];
  source?: NodeSource;
  depends_on: string[];
  uses_definitions: string[];
  related_assets: string[];
  target_asset?: string;
  inspired_by?: string[];
  refutes?: string;
  /** Only on a conjecture: the results it would unblock or strengthen. */
  serves?: string[];
  idea_kind?: IdeaKind;
  /** Only on a definition: definition (absent), assumption, or convention. */
  definition_kind?: DefinitionKind;
}

/** A remark as the dashboard shows it under its result (see protocol/remarks.ts). */
export interface RemarkView {
  id: string;
  title: string;
  /** The asset or definition it is on, and that result's title. */
  target: string;
  targetTitle?: string;
  status: 'active' | 'archived';
  body: string;
  anchor?: string;
  origin: 'researcher' | 'agent';
  from: 'teaching' | 'loop' | 'other';
  /** Written for an earlier version of the result. */
  stale: boolean;
  /** The researcher approved this exact text for the paper. */
  approved: boolean;
  /** The researcher's own, or an agent's they checked as worded now. */
  checked: boolean;
  file: string;
  at: string;
}

export interface ResearchNode extends NodeFrontmatter {
  id: string;
  filePath: string;
  body: string;
  /** 1-based position in dependency order among active assets or definitions; derived, never stored. */
  order?: number;
  /** A succeeded plan whose target's proof changed since the plan produced it; derived, never stored. */
  outdated?: boolean;
  /** Set on library nodes (known results under the library folder); derived from the path. */
  origin?: 'library';
  collection?: string;
}
