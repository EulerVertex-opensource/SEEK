import * as path from 'path';
import { ProjectPaths } from '@seek/kernel/protocol/config';
import type { TexPaths } from './config';
import { researchDigest } from '@seek/kernel/protocol/digests';
import { ManuscriptNode, ImpactSectionInput, ManuscriptImpact, SectionBinding, manuscriptImpact } from './manuscriptImpact';
import { parseMarkdown } from '@seek/kernel/protocol/frontmatter';
import { LoopFiles } from '@seek/kernel/store/files';
import { listNodeFiles } from '@seek/kernel/store/registry';
import { currentProjectRevision, projectRevisionHistory, readApprovals } from '@seek/kernel/store/ApprovalStore';
import { SectionBrief, WritingSection, parseSectionBrief, parseWritingOutline } from './outline';

/**
 * Reads what manuscript impact needs through the loop's file interface, so the
 * manuscript CLI and the research loop (extension, CLI, hooks) share one reader.
 */

export type ManuscriptPaths = Pick<ProjectPaths, 'researchRoot' | 'projectMd' | 'assets' | 'definitions' | 'library' | 'writingRoot' | 'writingOutline' | 'writingSections'> & Pick<TexPaths, 'sections'> & Partial<Pick<ProjectPaths, 'remarks'>>;

export const bindingsFolder = (paths: ManuscriptPaths) => path.posix.join(paths.writingRoot, 'bindings');
export const bindingPath = (paths: ManuscriptPaths, id: string) => `${bindingsFolder(paths)}/${id}.json`;
export const sectionTexPath = (paths: ManuscriptPaths, id: string) => `${paths.sections}/${id}.tex`;

/** Every asset and definition; approved means `status: approved` not contradicted by a shared approval record. */
export async function loadImpactNodes(files: LoopFiles, paths: ManuscriptPaths): Promise<Map<string, ManuscriptNode>> {
  const approvals = (await readApprovals(files, paths.researchRoot)).records;
  const nodes = new Map<string, ManuscriptNode>();
  for (const kind of ['asset', 'definition'] as const) {
    for (const file of await listNodeFiles(files, paths, kind)) {
      const raw = await files.readFile(file);
      let data: Record<string, any>;
      try { data = parseMarkdown(raw).data; } catch { continue; }
      const id = path.posix.basename(file, '.md');
      const record = approvals.find((entry) => entry.kind === kind && entry.target === id);
      nodes.set(id, { id, kind, raw, data, approved: data.status === 'approved' && (!record || record.digest === researchDigest(raw, kind)) });
    }
  }
  // Remarks a brief may present: approved only with a record for this exact text (remarks carry no status: approved).
  if (paths.remarks) {
    for (const file of await files.listFiles(paths.remarks, '.md')) {
      const raw = await files.readFile(file).catch(() => '');
      let data: Record<string, any>;
      try { data = parseMarkdown(raw).data; } catch { continue; }
      if (data.type !== 'remark') continue;
      const id = path.posix.basename(file, '.md');
      const record = approvals.find((entry) => entry.kind === 'remark' && entry.target === id);
      nodes.set(id, { id, kind: 'remark', raw, data, approved: data.status === 'active' && Boolean(record) && record!.digest === researchDigest(raw, 'asset') });
    }
  }
  return nodes;
}

/** project.md and its approved revision number, if the current text is approved. */
export async function loadProjectRevision(files: LoopFiles, paths: ManuscriptPaths): Promise<{ project: string; revision?: number }> {
  const project = await files.readFile(paths.projectMd).catch(() => '');
  if (!project) return { project };
  const approvals = (await readApprovals(files, paths.researchRoot)).records;
  return { project, revision: currentProjectRevision(await projectRevisionHistory(files, paths.researchRoot, approvals), project)?.revision };
}

export async function readSectionBinding(files: LoopFiles, paths: ManuscriptPaths, id: string): Promise<SectionBinding | undefined> {
  const file = bindingPath(paths, id);
  const raw = await files.readFile(file).catch(() => '');
  if (!raw.trim()) return undefined;
  const binding = JSON.parse(raw) as SectionBinding;
  if (binding.version !== 1 || binding.section !== id || !Array.isArray(binding.sources)) throw new Error(`Invalid binding ${file}`);
  return binding;
}

export async function readSectionBriefFile(files: LoopFiles, paths: ManuscriptPaths, section: WritingSection): Promise<SectionBrief> {
  const brief = parseSectionBrief(await files.readFile(`${paths.writingSections}/${section.id}.md`), section.id);
  if (brief.title !== section.title) throw new Error(`Outline title and brief title differ for ${section.id}`);
  return brief;
}

export interface ManuscriptModel {
  impact: ManuscriptImpact;
  sections: ImpactSectionInput[];
  nodes: Map<string, ManuscriptNode>;
  project: string;
  revision?: number;
}

/** The outline's sections with their briefs, locks, and TeX, and the impact computed from them; undefined without an outline. */
export async function loadManuscriptModel(files: LoopFiles, paths: ManuscriptPaths, only?: string): Promise<ManuscriptModel | undefined> {
  const raw = await files.readFile(paths.writingOutline).catch(() => '');
  let outline: WritingSection[];
  try { outline = parseWritingOutline(raw); } catch { return undefined; }
  if (only && !outline.some((section) => section.id === only)) throw new Error(`Section ${only} is not listed in the writing outline`);
  const { project, revision } = await loadProjectRevision(files, paths);
  const sections = await Promise.all(outline.filter((section) => !only || section.id === only).map(async (section) => ({
    id: section.id, title: section.title,
    brief: await readSectionBriefFile(files, paths, section).catch(() => undefined),
    binding: await readSectionBinding(files, paths, section.id),
    texRaw: await files.readFile(sectionTexPath(paths, section.id)).catch(() => undefined),
  })));
  const nodes = await loadImpactNodes(files, paths);
  return { impact: manuscriptImpact({ project, projectRevision: revision, sections, nodes }), sections, nodes, project, revision };
}

/** Impact of the current research on the manuscript; undefined when there is no writing outline yet. */
export async function loadManuscriptImpact(files: LoopFiles, paths: ManuscriptPaths, only?: string): Promise<ManuscriptImpact | undefined> {
  return (await loadManuscriptModel(files, paths, only))?.impact;
}
