import * as fs from 'fs';
import * as path from 'path';
import { ManuscriptProjectPaths } from '@seek/manuscript/config';
import { NO_PAGES_PATTERN, manuscriptIsEmpty } from '@seek/manuscript/emptiness';
import { FileService, LATEX_OUTPUT_DIRECTORY } from '@seek/cli/project/FileService';
import type { DashboardHost } from './host';

/** A build asked of a manuscript with nothing in it yet: the paper is not written, nothing is broken. */
export class EmptyManuscriptError extends Error {
  constructor(mainTex: string) {
    super(`The manuscript is empty: ${mainTex} has no content yet, so there is no PDF to make. The research loop proves results; writing the paper is a separate step. Ask the agent to plan and draft it from the approved results, then compile.`);
    this.name = 'EmptyManuscriptError';
  }
}

/** The manuscript's build, as the dashboard asks for it; the product builds it (DashboardHost.manuscript). */
export class ManuscriptBuildService {
  constructor(private readonly host: DashboardHost, private readonly fileService: FileService) {}

  outputPdfPath(paths: ManuscriptProjectPaths): string {
    const fileName = `${path.posix.basename(paths.mainTex, path.posix.extname(paths.mainTex))}.pdf`;
    return path.posix.join(LATEX_OUTPUT_DIRECTORY, fileName);
  }

  /** Whether this product can build the manuscript (VS Code: LaTeX Workshop is installed). */
  isAvailable(): boolean { return this.host.manuscript.available().ok; }

  unavailableReason(): string { return this.host.manuscript.available().reason ?? 'The manuscript cannot be built here.'; }

  configurationConflicts(): string[] { return this.host.manuscript.configurationConflicts(); }

  isAutoBuildEnabled(): boolean { return this.host.manuscript.autoBuild(); }

  applyRecommendedSettings(): Promise<void> { return this.host.manuscript.applyRecommendedSettings(); }

  setAutoBuild(enabled: boolean): Promise<void> { return this.host.manuscript.setAutoBuild(enabled); }

  install(): Promise<void> { return this.host.manuscript.install(); }

  /** Whether the main document typesets nothing yet (no sections drafted); false when it cannot be read. */
  isEmpty(paths: ManuscriptProjectPaths): boolean {
    const read = (file: string): string | undefined => { try { return fs.readFileSync(this.fileService.fullPath(file), 'utf8'); } catch { return undefined; } };
    const main = read(paths.mainTex);
    if (main === undefined) return false;
    const folder = path.posix.dirname(paths.mainTex);
    // LaTeX finds an input from the main document's folder, adding .tex when the name has no extension.
    return manuscriptIsEmpty(main, (name) => {
      const file = path.posix.join(folder, name);
      return read(path.posix.extname(file) ? file : `${file}.tex`) ?? read(file);
    });
  }

  async build(paths: ManuscriptProjectPaths, focusDashboard: () => void): Promise<void> {
    const reason = this.host.manuscript.available();
    if (!reason.ok) throw new Error(reason.reason ?? 'The manuscript cannot be built here.');
    if (!(await this.fileService.exists(paths.mainTex))) {
      throw new Error(`The configured main TeX file does not exist: ${paths.mainTex}`);
    }
    if (this.isEmpty(paths)) throw new EmptyManuscriptError(paths.mainTex);
    await this.fileService.ensureDirectory(LATEX_OUTPUT_DIRECTORY);
    try {
      await this.host.manuscript.build(paths.mainTex, this.outputPdfPath(paths), focusDashboard);
    } catch (error) {
      // Sections that typeset nothing (all blank) fail the same way: LaTeX's log says so.
      const log = this.outputPdfPath(paths).replace(/\.pdf$/, '.log');
      let text = '';
      try { text = fs.readFileSync(this.fileService.fullPath(log), 'utf8'); } catch { /* no log */ }
      if (NO_PAGES_PATTERN.test(text)) throw new EmptyManuscriptError(paths.mainTex);
      throw error;
    }
  }
}
