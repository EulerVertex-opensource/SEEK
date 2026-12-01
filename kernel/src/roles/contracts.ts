/**
 * Contributor roles and their authority boundaries (paper v11, §3.6 and Table 3). Roles describe
 * kinds of work, not different AI systems: in SEEK-MATH each is a prompted Claude Code or Codex
 * session. This module states the contracts as data; tests/roles.test.cjs checks them against the
 * guards that enforce them.
 *
 * Enforcement has three tiers (design review ARCH-012), and only the first is a guarantee:
 * every commit through the controller is checked; provider hooks block what they recognize in the
 * tools they cover; anything else (another program, an unrestricted shell, a manual edit) is at
 * most detected afterwards by digest checks. An instruction in a skill is not an enforced constraint.
 */

import type { LoopStage } from '../controller/state';
import { WORKFLOWS } from '@seek/workflows';
import { ALWAYS, type AuthorityAction } from './authority';
import { STORED } from '../protocol/stored';
import { WORDS } from '../protocol/vocabulary';

/** The contributor roles, by id. The kernel's teacher is here; a workflow adds its roles by augmenting this interface. */
export interface RoleIds { teacher: true }
export type RoleId = keyof RoleIds & string;


export interface RoleContract {
  readonly id: RoleId;
  /** What the role contributes (Table 3). */
  readonly contribution: string;
  /** The limit of what that contribution establishes (Table 3). */
  readonly boundary: string;
  /** The loop stages that assign this role; the teacher works in its own chat. */
  readonly stages: readonly LoopStage[];
  readonly forbids: readonly AuthorityAction[];
}

/** The roles of the profile's workflows (Workflow.roles), then the kernel's teacher. */
export const ROLE_CONTRACTS: readonly RoleContract[] = [
  ...WORKFLOWS.flatMap((workflow) => workflow.roles ?? []),
  { id: 'teacher', contribution: `Explanation or proposed ${WORDS.evidence} rewording`, boundary: 'Understanding belongs to the researcher; revisions need review', stages: [], forbids: ALWAYS },
];

export interface Authority {
  /** Who may take the action. */
  readonly holder: string;
  /** How the controller enforces it for every entry point. */
  readonly controller: string;
  /** What the provider hooks block in the tools they cover; undefined when only the controller checks it. */
  readonly hooks?: string;
}

export const AUTHORITY: Readonly<Record<AuthorityAction, Authority>> = {
  accept: {
    holder: 'the researcher, or an approval rule the researcher enabled',
    controller: 'approval records are written only by the controller when the researcher or an enabled rule accepts; a status of approved without a matching record is reverted',
    hooks: 'agent writes to approval files, and setting status: approved on results, definitions, or library results, are denied',
  },
  'issue-credential': {
    holder: 'the controller, after a confirmed independent check of that version',
    controller: `${STORED.verifiedEvidenceDigest} is stamped by the controller from the verifier report; a verifier writes only its verdict`,
    hooks: `writing ${STORED.verifiedEvidenceDigest} is denied`,
  },
  'set-understanding': {
    holder: 'the researcher',
    controller: 'study marks are set only through the researcher-facing popup, dashboard, or an interactive terminal',
    hooks: 'writes to the study-mark file are denied',
  },
  'change-target': {
    holder: 'the researcher',
    controller: 'stage validation: execution may change only its active plan, and a plan keeps its target',
  },
  'write-shared-record': {
    holder: 'the controller',
    controller: 'decisions and handoffs are written by the controller (park, unpark, handoff, the researcher\'s answers)',
    hooks: 'writes to the shared decision and handoff folders are denied',
  },
};

export interface EnforcementTier { readonly tier: string; readonly covers: string; readonly guarantee: 'enforced' | 'best-effort' | 'detect-only' }

export const ENFORCEMENT_TIERS: readonly EnforcementTier[] = [
  { tier: 'controller operations', covers: 'every change committed through the controller: the VS Code host, the research-loop CLI, its MCP bridge, and the hooks', guarantee: 'enforced' },
  { tier: 'provider hooks', covers: 'Claude Code and Codex tool calls the hooks recognize (writes, edits, shell commands they parse)', guarantee: 'best-effort' },
  { tier: 'other code', covers: 'other programs, unrestricted shells, and manual edits', guarantee: 'detect-only' },
];

export function roleFor(stage: LoopStage): RoleContract | undefined {
  return ROLE_CONTRACTS.find((role) => role.stages.includes(stage));
}
