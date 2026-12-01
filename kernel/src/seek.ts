import { DOMAIN_ID } from '@seek/domain';
import { Controller, type ControllerOptions } from './controller/Controller';
import { Teaching } from './teaching/Teaching';
import { ROLE_CONTRACTS, type RoleContract } from './roles/contracts';
import type { LoopFiles } from './store/files';
import type { ProjectPaths } from './protocol/config';

/**
 * Static assembly of the kernel (design review §7.2): every entry point (the VS Code host, the
 * research-loop CLI, its MCP bridge, the hooks) builds its services here, so they share one set of
 * research rules. The profile chose the domain at build time (the `@seek/domain` slot); nothing is
 * resolved at run time and no plugin code is loaded dynamically.
 */
export interface Seek {
  /** The active domain, e.g. `math` for SEEK-MATH. */
  readonly domain: string;
  /** The research loop's local controller: stages, records, checks, and acceptance. */
  readonly controller: Controller;
  /** The core teaching module: verified results, study marks, and proof rewordings. */
  readonly teaching: Teaching;
  /** The contributor roles and their authority boundaries (paper v11, Table 3). */
  readonly roles: readonly RoleContract[];
}

export interface SeekOptions extends ControllerOptions {
  files: LoopFiles;
  paths: ProjectPaths;
}

export function createSeek({ files, paths, ...core }: SeekOptions): Seek {
  return {
    domain: DOMAIN_ID,
    controller: new Controller(files, paths, core),
    teaching: new Teaching(files, paths),
    roles: ROLE_CONTRACTS,
  };
}
