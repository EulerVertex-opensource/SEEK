import { KERNEL_SETTINGS, type RigorSetting, type SettingsContribution } from './kernelSettings';
import { protocols } from './workflows';

/**
 * Settings shown in the dashboard's Settings view. Shared by the extension,
 * the bundled CLI, and the webview; must not import vscode or node modules.
 * The kernel's settings are in kernelSettings.ts; a workflow adds its own through its protocol.
 */

/**
 * A value assembled from the kernel's and the workflows' contributions the first time it is
 * read, never while modules load (protocol/workflows.ts), with the shape of a plain object or
 * array for every reader.
 */
export function lazy<T extends object>(make: () => T, shape: T): T {
  let value: T | undefined;
  const real = () => (value ??= make());
  return new Proxy(shape, {
    get: (_target, key) => { const target = real(); const found = Reflect.get(target, key, target); return typeof found === 'function' && Array.isArray(target) ? found.bind(target) : found; },
    has: (_target, key) => Reflect.has(real(), key),
    ownKeys: () => Reflect.ownKeys(real()),
    // An array's `length` is the target's too and stays non-configurable; every other key exists only on the assembled value.
    getOwnPropertyDescriptor: (_target, key) => { const descriptor = Reflect.getOwnPropertyDescriptor(real(), key); return descriptor && !(key === 'length' && Array.isArray(shape)) ? { ...descriptor, configurable: true } : descriptor; },
  });
}

/** The kernel's settings and every workflow's, sorted by their `order`. */
export function settingsOrder<K extends keyof SettingsContribution>(part: K): NonNullable<SettingsContribution[K]> {
  const all = [KERNEL_SETTINGS, ...protocols().map((protocol) => protocol.settings ?? {})].flatMap((contribution) => (contribution[part] ?? []) as Array<{ order: number }>);
  return all.sort((a, b) => a.order - b.order) as unknown as NonNullable<SettingsContribution[K]>;
}

/**
 * Kinds of approval that auto mode may grant without the researcher's click: the kernel's here, and
 * those a workflow adds (its protocol's settings contribution, protocol/workflows.ts), which
 * also extends this interface. `supporting`: a supporting result no workflow establishes.
 */
export interface AutoApproveRules { supporting: true; citations: true; definitions: true; project: true }
export type AutoApproveRule = keyof AutoApproveRules & string;
/** Every rule, in the order the Settings view and the settings file list them. */
export const AUTO_APPROVE_RULES: readonly AutoApproveRule[] = lazy(() => settingsOrder('autoApprove').map((entry) => entry.key as AutoApproveRule), []);

export type AutoApprovePolicy = { enabled: boolean } & Record<AutoApproveRule, boolean>;

/**
 * Numeric loop settings: the kernel's here, and those a workflow adds, which also extends this
 * interface. Each one has exactly one entry in LOOP_NUMBER_FIELDS (protocol/loopSettings.ts),
 * which drives defaults, clamping, validation, and the Settings view, so every one is adjustable there.
 */
export interface LoopNumbers {
  maxFailedPlans: number; iterationCap: number; questionTimeoutSeconds: number;
  autonomyBudget: number; autonomyHours: number; autonomyRevisions: number;
  studyAhead: number; parallelWorkers: number;
}
export type LoopNumberKey = keyof LoopNumbers & string;
export const LOOP_NUMBER_KEYS: readonly LoopNumberKey[] = lazy(() => settingsOrder('numbers').map((entry) => entry.key as LoopNumberKey), []);

/** Local loop policy in `.research-assistant-loop/settings.json`; the agent may not write it. */
/**
 * How careful the loop is: the policies that trade rigor for speed, each with its choices. The
 * kernel's are here; a workflow adds its own, extending this interface. Each key has one entry
 * in RIGOR_FIELDS (protocol/loopSettings.ts), which drives defaults, validation, presets, and the
 * Settings view.
 */
export interface RigorOptions {
  /** The definitions main results use must be agreed before any work on them, or are checked at the end. */
  agreeDefinitions: 'main' | 'off';
  /** When a statement or definition a result rests on changes: send everything downstream back to review, or mark it for re-check. */
  onDependencyChange: 'revert' | 'flag';
  /** A definition used but missing: the agent drafts it, then waits for the researcher or goes on with the draft. */
  missingDefinitions: 'wait' | 'continue';
  /** A result stuck with no direction from the researcher: set it aside, or let the agent try one new approach itself. */
  whenStuck: 'park' | 'retry';
  /** A question nobody answers: the loop waits, or the agent goes on with its stated default after the timeout. */
  unansweredQuestions: 'wait' | 'default';
}
export type RigorKey = keyof RigorOptions & string;
/** Each policy's choices, in the order the settings file lists the policies. */
export const RIGOR_OPTIONS: Readonly<Record<RigorKey, readonly string[]>> = lazy(() => Object.fromEntries(settingsOrder('rigor').map((entry) => [entry.key, (entry as RigorSetting).options])) as Record<RigorKey, readonly string[]>, {} as Record<RigorKey, readonly string[]>);
export const RIGOR_KEYS: readonly RigorKey[] = lazy(() => settingsOrder('rigor').map((entry) => entry.key as RigorKey), []);
export type RigorPolicy = { [K in RigorKey]: RigorOptions[K] };

/**
 * Autonomous mode: the agent never asks the researcher, decides every question
 * itself, spends `autonomyBudget` attempts (and at most `autonomyHours`), then
 * hands the loop back. It applies every auto-approve rule while it is on.
 */
export interface AutonomyPolicy { enabled: boolean }

export type LoopSettings = { version: 1; autoApprove: AutoApprovePolicy; rigor: RigorPolicy; autonomy: AutonomyPolicy } & Record<LoopNumberKey, number>;

/** The agent setting: one of the agents (executors/AgentProviders), or whichever is installed. */
export const PROVIDER_SETTINGS = ['auto', 'claude', 'codex', 'antigravity'] as const;
export type ProviderSetting = typeof PROVIDER_SETTINGS[number];

/** The kernel's groups of the Settings view; a host adds its capabilities' groups beside them (the sync capability's `sync`). */
export interface SettingsPayload {
  agent: { provider: ProviderSetting; useDefaultOnStart: boolean; installed: Record<Exclude<ProviderSetting, 'auto'>, boolean> };
  loop: LoopSettings & { file: string; problems: string[]; queued: number };
  contextBudgets: { values: Record<string, number>; defaults: Record<string, number> };
  recentAutoApprovals: Array<{ at: string; kind: string; target: string }>;
}

/** A partial update of the kernel's groups; `null` clears an optional field (or resets a budget to its default). */
export interface SettingsPatch {
  agent?: { provider?: ProviderSetting; useDefaultOnStart?: boolean };
  loop?: { autoApprove?: Partial<AutoApprovePolicy>; rigor?: Partial<RigorPolicy>; autonomy?: Partial<AutonomyPolicy> } & Partial<Record<LoopNumberKey, number>>;
  contextBudgets?: Record<string, number | null>;
}

/** Validation errors keyed by field path, e.g. `loop.maxFailedPlans`; `''` holds a general error. */
export type SettingsErrors = Record<string, string>;
