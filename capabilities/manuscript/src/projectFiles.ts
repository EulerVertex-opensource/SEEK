import * as fs from 'fs/promises';
import * as path from 'path';
import type { ResearchAssistantConfig } from '@seek/kernel/protocol/config';
import { PROJECT_CONFIG_PATH, normalizeConfig, resolvePaths } from '@seek/kernel/store/ProjectPathsCore';
import { ManuscriptConfig, ManuscriptProjectPaths, normalizeManuscriptConfig, texPaths } from './config';

/** Node readers of a project's manuscript configuration, for the CLI tools. */

async function storedConfig(root: string): Promise<Partial<ResearchAssistantConfig>> {
  return JSON.parse(await fs.readFile(path.join(root, PROJECT_CONFIG_PATH), 'utf8')) as Partial<ResearchAssistantConfig>;
}

export async function loadManuscriptConfig(root: string): Promise<ManuscriptConfig> {
  return normalizeManuscriptConfig(await storedConfig(root));
}

/** The project's paths with the manuscript's. */
export async function loadManuscriptProjectPaths(root: string): Promise<ManuscriptProjectPaths> {
  const raw = await storedConfig(root);
  return { ...resolvePaths(normalizeConfig(raw)), ...texPaths(raw) };
}
