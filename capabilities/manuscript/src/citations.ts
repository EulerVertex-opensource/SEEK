import type { LoopFiles } from '@seek/kernel/store/files';
import type { CitationSource } from '@seek/kernel/library/PackageService';
import type { TexPaths } from './config';

/** Keys a TeX text cites with \cite, \citet, \citep, \nocite, and similar. */
export function texCitations(tex: string): Set<string> {
  const keys = new Set<string>();
  for (const match of tex.matchAll(/\\(?:no)?cite[a-zA-Z]*\*?\s*(?:\[[^\]]*\]\s*)*\{([^}]+)\}/g)) {
    for (const key of match[1].split(',')) if (key.trim()) keys.add(key.trim());
  }
  return keys;
}

/** The bibliography keys the manuscript cites (its main file and sections), which a package removal keeps. */
export function manuscriptCitations(files: LoopFiles, paths: Pick<TexPaths, 'mainTex' | 'sections'>): CitationSource {
  return async () => {
    const keys = new Set<string>();
    for (const file of [paths.mainTex, ...await files.listFiles(paths.sections, '.tex')]) {
      for (const key of texCitations(await files.readFile(file).catch(() => ''))) keys.add(key);
    }
    return keys;
  };
}
