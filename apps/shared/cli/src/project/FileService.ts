import * as path from 'path';
import * as fsp from 'fs/promises';
import { applyEdits, modify, parse, ParseError } from 'jsonc-parser';
import { ResearchAssistantConfig } from '@seek/kernel/protocol/config';
import { ManuscriptProjectPaths } from '@seek/manuscript/config';
import { AGENT_PROVIDERS, PROVIDER_IDS } from '@seek/kernel/executors/AgentProviders';
import { migrateApprovals } from '@seek/kernel/store/ApprovalStore';
import { sharedFolders } from '@seek/kernel/store/files';
import { NodeLoopFiles } from '@seek/kernel/host/fsFiles';
import { PROJECT_TEMPLATE } from '@seek/kernel/protocol/project';
import { assertWritableInside } from '@seek/kernel/host/PathBoundary';
import { generatedAgentIgnores } from './AgentIntegrationCore';
import { ASSET_TYPE_LIST } from '@seek/kernel/protocol/families';
import { PRODUCT_NAME, WORDS } from '@seek/kernel/protocol/vocabulary';

const GITIGNORE_START = '# research-assistant:local:start';
const WRITING_OUTLINE_TEMPLATE = `# Manuscript outline

List sections in presentation order using stable IDs. Each entry points to a brief in sections/<id>.md. Keep proof plans in the configured research plans folder.

## Sections

`;
const GITIGNORE_END = '# research-assistant:local:end';
const GITATTRIBUTES_START = '# research-assistant:merge:start';
const GITATTRIBUTES_END = '# research-assistant:merge:end';
const LATEX_WORKSHOP_ID = 'james-yu.latex-workshop';

export const LATEX_OUTPUT_DIRECTORY = '.latex-out';
export const LATEX_WORKSHOP_SETTINGS = {
  'latex-workshop.latex.outDir': `%WORKSPACE_FOLDER%/${LATEX_OUTPUT_DIRECTORY}`,
  'latex-workshop.latex.auxDir': '%OUTDIR%',
  'latex-workshop.latex.autoBuild.run': 'never',
} as const;

/**
 * The project's files, for the dashboard's back end: the loop's file interface (NodeLoopFiles, as
 * the CLI uses it) plus what setting up and showing a project needs.
 */
export class FileService extends NodeLoopFiles {
  /** The full path of a file in the project. */
  fullPath(...segments: string[]): string {
    return path.join(this.root, ...segments);
  }

  async writeBinary(relativePath: string, data: Uint8Array): Promise<void> {
    const full = this.fullPath(relativePath);
    await assertWritableInside(this.root, full, relativePath);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, data);
  }

  async renameFile(oldRelativePath: string, newRelativePath: string): Promise<void> {
    const from = this.fullPath(oldRelativePath);
    const to = this.fullPath(newRelativePath);
    await assertWritableInside(this.root, from, oldRelativePath);
    await assertWritableInside(this.root, to, newRelativePath);
    // Never over an existing file.
    if (await this.exists(newRelativePath)) throw new Error(`A file already exists at ${newRelativePath}`);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.rename(from, to);
  }

  async listFilesRecursive(relativeDir: string, extension: string): Promise<string[]> {
    const results: string[] = [];
    let entries: import('fs').Dirent[];
    try { entries = await fsp.readdir(this.fullPath(relativeDir), { withFileTypes: true }); } catch { return results; }
    for (const entry of entries) {
      const childPath = path.posix.join(relativeDir, entry.name);
      if (entry.isFile() && entry.name.endsWith(extension)) results.push(childPath);
      else if (entry.isDirectory()) results.push(...await this.listFilesRecursive(childPath, extension));
    }
    return results;
  }

  async ensureDirectory(relativeDir: string): Promise<void> {
    const full = this.fullPath(relativeDir);
    await assertWritableInside(this.root, full, relativeDir);
    await fsp.mkdir(full, { recursive: true });
  }

  async ensureProjectStructure(
    config: ResearchAssistantConfig,
    paths: ManuscriptProjectPaths,
    createLatexDefaults: boolean,
    bundledSkillNames: string[]
  ): Promise<void> {
    const researchFolders = [
      paths.researchRoot,
      paths.assets,
      paths.definitions,
      paths.ideas,
      paths.plans,
      paths.library,
      paths.writingSections,
      paths.papers,
      paths.localSourcePdfs,
      LATEX_OUTPUT_DIRECTORY,
      ...PROVIDER_IDS.map((id) => AGENT_PROVIDERS[id].skillsDir),
      '.github',
    ];

    for (const folder of researchFolders) await this.ensureDirectory(folder);

    await this.writeIfMissing(paths.projectMd, PROJECT_TEMPLATE);
    await this.writeIfMissing(paths.paperIndex, '# Papers\n');
    await this.writeIfMissing(paths.writingOutline, WRITING_OUTLINE_TEMPLATE);

    if (config.layout === 'overleaf-shared') {
      await this.writeIfMissing(`${paths.researchRoot}/README.md`, this.researchReadme(paths));
    }

    await this.upsertGitignore(paths, bundledSkillNames);
    await this.upsertGitattributes(paths);
    // One file per approval, so collaborators approving different results do not conflict.
    await migrateApprovals(this, paths.researchRoot);
    await this.ensureLatexWorkspaceConfiguration();

    if (createLatexDefaults) {
      await this.ensureDirectory(paths.sections);
      for (const macroPath of paths.macroFiles) {
        await this.writeIfMissing(macroPath, '% Centralized macros and theorem environments\n');
      }
      if (paths.notations) {
        await this.writeIfMissing(paths.notations, '% Centralized notation reference\n');
      }
      await this.writeIfMissing(paths.bibliography, '% BibTeX references\n');

      const preambleInputs = [
        ...paths.macroFiles,
        ...(paths.notations ? [paths.notations] : []),
      ].map((inputPath) => `\\input{${inputPath.replace(/\.tex$/i, '')}}`).join('\n');
      await this.writeIfMissing(
        paths.mainTex,
        `\\documentclass{amsart}\n${preambleInputs}${preambleInputs ? '\n' : ''}\n\\begin{document}\n\n% research-assistant:sections:start\n% research-assistant:sections:end\n\n\\end{document}\n`
      );
    }
  }

  private async writeIfMissing(relativePath: string, content: string): Promise<void> {
    if (!(await this.exists(relativePath))) await this.writeFile(relativePath, content);
  }

  private researchReadme(paths: ManuscriptProjectPaths): string {
    const shared = sharedFolders(paths.researchRoot);
    return `# Shared research context

This directory is the version-controlled source of truth for ${PRODUCT_NAME}.

- \`${paths.projectMd}\` is the research contract: the problem, scope, intended contribution, and the \`required_results\` that decide when the work is complete.
- \`${paths.assets}/\` contains ${ASSET_TYPE_LIST.join(', ')} nodes.
- \`${paths.definitions}/\` contains ${WORDS.subjective} definitions and their notation.
- \`${paths.ideas}/\` contains freeform research ideas.
- \`${paths.plans}/\` contains proof plans, one per attempt; failed and succeeded plans are kept as the record of what was tried.
- \`${paths.library}/<collection>/assets|definitions/\` holds known results imported from earlier work or papers, grouped by source (one folder per collection). Their IDs start with \`lib_\`; project results reference them in \`depends_on\`/\`uses_definitions\`. A researcher approves each one once; the loop never re-proves them. Library files can be edited at any time (git keeps the history); editing an approved one returns it to draft for re-approval.
- \`${paths.writingOutline}\` orders manuscript sections; \`${paths.writingSections}/\` contains section briefs. LaTeX section files remain the manuscript source of truth.
- \`${paths.paperIndex}\` indexes cited papers; \`${paths.papers}/\` contains shared metadata and working transcriptions.
- \`${shared.checks}/\` records falsification checks (what was tried against which statement, and what was not covered) and the summary of each object-search round (obstructions, limitations).
- \`${shared.candidates}/\` holds object-search candidates: each object a worker proposed for a counterexample or construction, with a pass/fail verdict per property, so collaborators and later rounds do not repeat them.
- \`${shared.decisions}/\` records researcher decisions (new directions, change requests, parked results); \`${shared.handoffs}/\` says where work stopped and what comes next.
- \`${shared.approvals}/\` holds one approval record per approved result; approvals are made only by a researcher in VS Code.

Nothing else belongs here: nodes sit directly in their folders (group them with tags), with no subfolders, new folders, or index, README, or overview notes. Files elsewhere are never read by the dashboard or the loop; \`research-maintenance validate\` and \`sync prepare\` report them.

Share work with \`research-loop sync prepare\` and the "Publish Research to Collaborators" command; bring in collaborators' work with \`research-loop sync pull\`. Keep research discussion in these files rather than Overleaf comments, which Git synchronization can drop.

Original source PDFs are intentionally stored in \`${paths.localSourcePdfs}/\`, which is ignored by Git. Record stable URLs, DOI/arXiv identifiers, checksums, and page-level provenance in shared paper metadata so collaborators can retrieve the same source.
`;
  }

  /** Rewrite the managed .gitignore block; writes only when it changed (e.g. a newer extension bundles a new skill). */
  async upsertGitignore(paths: ManuscriptProjectPaths, bundledSkillNames: string[]): Promise<void> {
    const current = await this.readFile('.gitignore').catch(() => '');
    const localPdfs = paths.localSourcePdfs.replace(/\/$/, '');
    const managed = [
      GITIGNORE_START,
      '# Local-only research files, source PDFs, and LaTeX output',
      '/research-local/',
      ...(localPdfs.startsWith('research-local/') ? [] : [`/${localPdfs}/`]),
      `/${LATEX_OUTPUT_DIRECTORY}/`,
      '*.aux',
      '*.fdb_latexmk',
      '*.fls',
      '*.log',
      '*.out',
      '*.run.xml',
      '*.synctex.gz',
      '*.toc',
      '__pycache__/',
      '*.pyc',
      `# Recreated by the same ${PRODUCT_NAME} extension version`,
      '# Preinstalled skills, worker subagents, hooks, and MCP files are local; your own skills and agents can be tracked',
      ...generatedAgentIgnores(bundledSkillNames),
      '/.github/copilot-instructions.md',
      '/AGENTS.md',
      '/CLAUDE.md',
      '/.vscode/settings.json',
      '/.vscode/extensions.json',
      '/.research-assistant-loop/',
      ...(paths.researchRoot !== '.' ? [`/${paths.researchRoot}/README.md`] : []),
      GITIGNORE_END,
    ].join('\n');
    const start = current.indexOf(GITIGNORE_START);
    const end = current.indexOf(GITIGNORE_END);
    const updated = start !== -1 && end > start
      ? current.slice(0, start) + managed + current.slice(end + GITIGNORE_END.length)
      : current.trim()
        ? `${current.trimEnd()}\n\n${managed}\n`
        : `${managed}\n`;
    if (updated !== current) await this.writeFile('.gitignore', updated);
  }

  /** Append-only indexes merge by keeping both sides' new entries instead of conflicting. */
  private async upsertGitattributes(paths: ManuscriptProjectPaths): Promise<void> {
    const current = await this.readFile('.gitattributes').catch(() => '');
    const managed = [
      GITATTRIBUTES_START,
      `# ${PRODUCT_NAME} appends to these; union merge keeps both collaborators' new entries`,
      `/${paths.paperIndex} merge=union`,
      `/${paths.bibliography} merge=union`,
      GITATTRIBUTES_END,
    ].join('\n');
    const start = current.indexOf(GITATTRIBUTES_START);
    const end = current.indexOf(GITATTRIBUTES_END);
    const updated = start !== -1 && end > start
      ? current.slice(0, start) + managed + current.slice(end + GITATTRIBUTES_END.length)
      : current.trim() ? `${current.trimEnd()}\n\n${managed}\n` : `${managed}\n`;
    if (updated !== current) await this.writeFile('.gitattributes', updated);
  }

  private async ensureLatexWorkspaceConfiguration(): Promise<void> {
    const existingSettings = await this.readFile('.vscode/settings.json').catch(() => '');
    let settings = existingSettings || '{}\n';
    const parsedSettings = this.parseJsoncObject(settings, '.vscode/settings.json');
    for (const [key, value] of Object.entries(LATEX_WORKSHOP_SETTINGS)) {
      if (parsedSettings && Object.prototype.hasOwnProperty.call(parsedSettings, key)) continue;
      settings = applyEdits(settings, modify(settings, [key], value, {
        formattingOptions: { insertSpaces: true, tabSize: 2 },
      }));
    }
    settings = settings.endsWith('\n') ? settings : `${settings}\n`;
    if (settings !== existingSettings) await this.writeFile('.vscode/settings.json', settings);

    const existingExtensions = await this.readFile('.vscode/extensions.json').catch(() => '');
    let extensions = existingExtensions || '{}\n';
    const parsedExtensions = this.parseJsoncObject(extensions, '.vscode/extensions.json');
    const existing = Array.isArray(parsedExtensions?.recommendations)
      ? parsedExtensions.recommendations.filter((item): item is string => typeof item === 'string')
      : [];
    if (!existing.includes(LATEX_WORKSHOP_ID)) {
      extensions = applyEdits(extensions, modify(
        extensions,
        ['recommendations'],
        [...existing, LATEX_WORKSHOP_ID],
        { formattingOptions: { insertSpaces: true, tabSize: 2 } }
      ));
    }
    extensions = extensions.endsWith('\n') ? extensions : `${extensions}\n`;
    if (extensions !== existingExtensions) await this.writeFile('.vscode/extensions.json', extensions);
  }

  private parseJsoncObject(content: string, relativePath: string): Record<string, unknown> {
    const errors: ParseError[] = [];
    const parsed = parse(content, errors, {
      allowTrailingComma: true,
      allowEmptyContent: true,
      disallowComments: false,
    });
    if (errors.length || (parsed !== undefined && (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)))) {
      throw new Error(`${PRODUCT_NAME} cannot merge ${relativePath} because it is not valid JSON with comments.`);
    }
    return (parsed ?? {}) as Record<string, unknown>;
  }
}
