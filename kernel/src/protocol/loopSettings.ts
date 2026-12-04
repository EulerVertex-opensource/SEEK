import { AUTO_APPROVE_RULES, AutoApprovePolicy, AutonomyPolicy, LOOP_NUMBER_KEYS, LoopNumberKey, LoopSettings, PROVIDER_SETTINGS, RIGOR_KEYS, RIGOR_OPTIONS, RigorKey, RigorPolicy, SettingsErrors, SettingsPatch, lazy, settingsOrder } from './settings';
import type { LoopNumberField, RigorField, RigorGroup, RigorSetting } from './kernelSettings';
import { protocols } from './workflows';

export type { LoopNumberField, RigorField, RigorGroup } from './kernelSettings';

/**
 * Pure defaults, normalization, and validation for the Settings view and the
 * local loop policy file. Shared by the extension, the CLI, and the webview.
 * The settings are the kernel's (kernelSettings.ts) and the workflows' (their protocols),
 * assembled the first time they are read.
 */

const rigorSettings = (): RigorSetting[] => settingsOrder('rigor');
const rigorSetting = (key: string) => rigorSettings().find((entry) => entry.key === key)!;
/** A kernel setting's hint, as a workflow words it when it gives the setting more to mean. */
const hintFor = (part: 'numbers' | 'rigor', key: string) => protocols().map((protocol) => protocol.settings?.hints?.[part]?.[key]).find(Boolean);

export const DEFAULT_AUTO_APPROVE: AutoApprovePolicy = lazy(() => ({ enabled: false, ...Object.fromEntries(settingsOrder('autoApprove').map((entry) => [entry.key, entry.default])) }) as AutoApprovePolicy, {} as AutoApprovePolicy);

/** What autonomous mode approves: every rule, each still judged from the file itself. */
export const AUTONOMOUS_AUTO_APPROVE: AutoApprovePolicy = lazy(() => ({ enabled: true, ...Object.fromEntries(AUTO_APPROVE_RULES.map((rule) => [rule, true])) }) as AutoApprovePolicy, {} as AutoApprovePolicy);
/** The loop works on its own unless the researcher chooses to review each step. */
export const DEFAULT_AUTONOMY: AutonomyPolicy = { enabled: true };

/**
 * Where each rigor policy appears in the Settings view: `checks` under "How thorough" (what the loop
 * verifies before building on a result), `away` under "How involved are you" (what happens when the
 * researcher does not respond), `parallel` under the parallel work group. Presets cover the checks only.
 */
export const RIGOR_GROUP: Readonly<Record<RigorKey, RigorGroup>> = lazy(() => Object.fromEntries(rigorSettings().map((entry) => [entry.key, entry.group])) as Record<RigorKey, RigorGroup>, {} as Record<RigorKey, RigorGroup>);
export const CHECK_KEYS: readonly RigorKey[] = lazy(() => RIGOR_KEYS.filter((key) => RIGOR_GROUP[key] === 'checks'), []);
export const AWAY_KEYS: readonly RigorKey[] = lazy(() => RIGOR_KEYS.filter((key) => RIGOR_GROUP[key] === 'away'), []);
export const PARALLEL_KEYS: readonly RigorKey[] = lazy(() => RIGOR_KEYS.filter((key) => RIGOR_GROUP[key] === 'parallel'), []);
type CheckPolicy = Partial<RigorPolicy>;

/** How thorough: Careful is the default; Fast trades checks for progress. Presets cover the checks only. */
export const RIGOR_PRESETS: Record<'careful' | 'fast', CheckPolicy> = lazy(() => ({
  careful: Object.fromEntries(CHECK_KEYS.map((key) => [key, rigorSetting(key).presets!.careful])) as CheckPolicy,
  fast: Object.fromEntries(CHECK_KEYS.map((key) => [key, rigorSetting(key).presets!.fast])) as CheckPolicy,
}), {} as Record<'careful' | 'fast', CheckPolicy>);
export const DEFAULT_RIGOR: RigorPolicy = lazy(() => Object.fromEntries(RIGOR_KEYS.map((key) => [key, rigorSetting(key).presets?.careful ?? rigorSetting(key).default])) as RigorPolicy, {} as RigorPolicy);

/** The preset a policy's checks match, or `custom`. */
export function rigorPreset(policy: RigorPolicy): 'careful' | 'fast' | 'custom' {
  for (const name of ['careful', 'fast'] as const) if (CHECK_KEYS.every((key) => RIGOR_PRESETS[name][key] === policy[key])) return name;
  return 'custom';
}

/** How `status` tells the agent the researcher's rigor choices, in settings order. */
export function describeRigor(policy: RigorPolicy): string[] {
  return rigorSettings().filter((entry) => entry.describe).map((entry) => entry.describe!(String(policy[entry.key as RigorKey])));
}

/**
 * How involved the researcher is: one choice in the Settings view over the two switches the
 * settings file stores. `routine` is auto-approval by the rules; `alone` is autonomous mode.
 */
export type Involvement = 'review' | 'routine' | 'alone';
type InvolvementSwitches = Pick<LoopSettings, 'autoApprove' | 'autonomy'>;

export function involvement(settings: InvolvementSwitches): Involvement {
  return settings.autonomy.enabled ? 'alone' : settings.autoApprove.enabled ? 'routine' : 'review';
}

/** The switches for a level; the rule checkboxes are kept, so returning to `routine` restores them. */
export function withInvolvement<T extends InvolvementSwitches>(settings: T, level: Involvement): T {
  const enabled = level === 'review' ? false : level === 'routine' ? true : settings.autoApprove.enabled;
  return { ...settings, autoApprove: { ...settings.autoApprove, enabled }, autonomy: { enabled: level === 'alone' } };
}

/** Every "How careful" setting, in display order, with the words for each choice. */
export const RIGOR_FIELDS: Readonly<Record<RigorKey, RigorField>> = lazy(() => Object.fromEntries([...rigorSettings()].sort((x, y) => x.display - y.display).map((entry) => {
  const hint = hintFor('rigor', entry.key);
  return [entry.key, hint ? { ...entry.field, hint } : entry.field];
})) as Record<RigorKey, RigorField>, {} as Record<RigorKey, RigorField>);

/** Where a numeric loop setting appears in the Settings view. */
export type LoopFieldGroup = string;
export const LOOP_FIELD_GROUPS: Readonly<Record<LoopFieldGroup, string>> = lazy(() => {
  const groups = new Map<string, { order: number; label: string }>();
  // A workflow may relabel a group the kernel names (the parallel group also holds its routes, say).
  for (const entry of settingsOrder('groups')) groups.set(entry.key, groups.has(entry.key) ? { ...groups.get(entry.key)!, label: entry.label } : { order: entry.order, label: entry.label });
  return Object.fromEntries([...groups].sort((x, y) => x[1].order - y[1].order).map(([key, value]) => [key, value.label]));
}, {} as Record<string, string>);

/**
 * Every numeric loop setting, in order. Defaults, clamping, patch validation, and the Settings
 * view all read this table, so a setting listed here is adjustable in the panel.
 */
export const LOOP_NUMBER_FIELDS: Readonly<Record<LoopNumberKey, LoopNumberField>> = lazy(() => Object.fromEntries(settingsOrder('numbers').map((entry) => {
  const hint = hintFor('numbers', entry.key);
  return [entry.key, hint ? { ...entry.field, hint } : entry.field];
})) as Record<LoopNumberKey, LoopNumberField>, {} as Record<LoopNumberKey, LoopNumberField>);

export const DEFAULT_LOOP_SETTINGS: LoopSettings = lazy(() => ({ version: 1, autoApprove: DEFAULT_AUTO_APPROVE, rigor: DEFAULT_RIGOR, autonomy: DEFAULT_AUTONOMY, ...Object.fromEntries(LOOP_NUMBER_KEYS.map((key) => [key, LOOP_NUMBER_FIELDS[key].defaultValue])) }) as LoopSettings, {} as LoopSettings);

export const LIMITS = {
  contextBudget: [500, 200_000],
} as const satisfies Record<string, readonly [number, number]>;

const clampInt = (value: unknown, [min, max]: readonly [number, number], fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

/**
 * Read the loop policy leniently, but fail closed: a malformed autoApprove or
 * autonomy block means auto mode or autonomous mode is off. A missing block takes
 * the default (autonomous mode on).
 */
export function normalizeLoopSettings(raw: unknown): { settings: LoopSettings; problems: string[] } {
  const problems: string[] = [];
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  if (raw !== undefined && input !== raw) problems.push('Loop settings are not a JSON object; using defaults.');
  const auto = input.autoApprove;
  let autoApprove: AutoApprovePolicy = { ...DEFAULT_AUTO_APPROVE };
  if (auto !== undefined) {
    const valid = auto && typeof auto === 'object' && !Array.isArray(auto)
      && ['enabled', ...AUTO_APPROVE_RULES].every((key) => (auto as Record<string, unknown>)[key] === undefined || typeof (auto as Record<string, unknown>)[key] === 'boolean');
    if (valid) autoApprove = { ...DEFAULT_AUTO_APPROVE, ...(auto as Partial<AutoApprovePolicy>) };
    else problems.push('autoApprove is malformed; auto mode is off.');
  }
  const autonomyInput = input.autonomy;
  let autonomy: AutonomyPolicy = { ...DEFAULT_AUTONOMY };
  if (autonomyInput !== undefined) {
    const block = autonomyInput && typeof autonomyInput === 'object' && !Array.isArray(autonomyInput) ? autonomyInput as Record<string, unknown> : undefined;
    if (typeof block?.enabled === 'boolean') autonomy = { enabled: block.enabled };
    else if (!block || block.enabled !== undefined) { autonomy = { enabled: false }; problems.push('autonomy is malformed; autonomous mode is off.'); }
  }
  const rigorInput = input.rigor && typeof input.rigor === 'object' && !Array.isArray(input.rigor) ? input.rigor as Record<string, unknown> : {};
  if (input.rigor !== undefined && rigorInput !== input.rigor) problems.push('rigor is malformed; using the careful defaults.');
  // A check added later is missing from older settings: it follows the preset the other checks still match (Fast stays Fast).
  const later = new Set(rigorSettings().filter((entry) => entry.addedLater).map((entry) => entry.key));
  const fastBefore = CHECK_KEYS.every((key) => rigorInput[key] === undefined ? later.has(key) : rigorInput[key] === RIGOR_PRESETS.fast[key]);
  const fallback = (key: RigorKey) => (later.has(key) && fastBefore ? RIGOR_PRESETS.fast[key]! : DEFAULT_RIGOR[key]);
  const rigor = Object.fromEntries(RIGOR_KEYS.map((key) => {
    const value = rigorInput[key];
    if (value === undefined) return [key, fallback(key)];
    if ((RIGOR_OPTIONS[key] as readonly unknown[]).includes(value)) return [key, value];
    problems.push(`rigor.${key} is not one of ${RIGOR_OPTIONS[key].join(', ')}; using ${DEFAULT_RIGOR[key]}.`);
    return [key, DEFAULT_RIGOR[key]];
  })) as RigorPolicy;
  return {
    settings: {
      version: 1,
      autoApprove,
      rigor,
      autonomy,
      ...Object.fromEntries(LOOP_NUMBER_KEYS.map((key) => [key, clampInt(input[key], LOOP_NUMBER_FIELDS[key].range, LOOP_NUMBER_FIELDS[key].defaultValue)])) as Record<LoopNumberKey, number>,
    },
    problems,
  };
}

/** Parse the settings file text; unreadable JSON falls back to defaults (auto mode off). */
export function parseLoopSettings(text: string | undefined): { settings: LoopSettings; problems: string[] } {
  if (!text?.trim()) return normalizeLoopSettings(undefined);
  try { return normalizeLoopSettings(JSON.parse(text)); } catch {
    const fallback = normalizeLoopSettings(undefined).settings;
    return { settings: { ...fallback, autoApprove: { ...fallback.autoApprove, enabled: false }, autonomy: { enabled: false } }, problems: ['Loop settings file is not valid JSON; using defaults with auto mode and autonomous mode off.'] };
  }
}

export function applyLoopPatch(settings: LoopSettings, patch: SettingsPatch['loop']): LoopSettings {
  if (!patch) return settings;
  return normalizeLoopSettings({ ...settings, ...patch, autoApprove: { ...settings.autoApprove, ...patch.autoApprove }, rigor: { ...settings.rigor, ...patch.rigor }, autonomy: { ...settings.autonomy, ...patch.autonomy } }).settings;
}

/** Check a patch before anything is written; the webview runs the same check for inline errors. */
export function validateSettingsPatch(patch: SettingsPatch, budgetStages: readonly string[]): SettingsErrors {
  const errors: SettingsErrors = {};
  const intIn = (key: string, value: unknown, [min, max]: readonly [number, number]) => {
    if (value === undefined) return;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) errors[key] = `Enter a whole number from ${min} to ${max}.`;
  };
  const oneOf = (key: string, value: unknown, allowed: readonly string[]) => {
    if (value !== undefined && !allowed.includes(value as string)) errors[key] = `Choose one of: ${allowed.join(', ')}.`;
  };
  const bool = (key: string, value: unknown) => { if (value !== undefined && typeof value !== 'boolean') errors[key] = 'Expected on or off.'; };

  if (patch.agent) {
    oneOf('agent.provider', patch.agent.provider, [...PROVIDER_SETTINGS]);
    bool('agent.useDefaultOnStart', patch.agent.useDefaultOnStart);
  }
  if (patch.loop) {
    for (const key of ['enabled', ...AUTO_APPROVE_RULES] as const) bool(`loop.autoApprove.${key}`, patch.loop.autoApprove?.[key]);
    bool('loop.autonomy.enabled', patch.loop.autonomy?.enabled);
    for (const key of LOOP_NUMBER_KEYS) intIn(`loop.${key}`, patch.loop[key], LOOP_NUMBER_FIELDS[key].range);
    for (const key of RIGOR_KEYS) oneOf(`loop.rigor.${key}`, patch.loop.rigor?.[key], RIGOR_OPTIONS[key]);
  }
  if (patch.contextBudgets) {
    for (const [stage, value] of Object.entries(patch.contextBudgets)) {
      if (!budgetStages.includes(stage)) { errors[`contextBudgets.${stage}`] = 'Unknown stage.'; continue; }
      if (value !== null) intIn(`contextBudgets.${stage}`, value, LIMITS.contextBudget);
    }
  }
  return errors;
}
