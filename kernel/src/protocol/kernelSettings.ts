import { WORDS } from './vocabulary';

/**
 * The kernel's own loop settings, and the shape a workflow's settings contribution takes
 * (WorkflowProtocol.settings). Every entry has an `order`: the kernel's and the workflows'
 * settings are listed together by it, in the Settings view and in the settings file.
 */

export interface RigorField { label: string; hint: string; options: Record<string, string> }
/** Where a rigor policy appears in the Settings view: under "How thorough", "When you don't respond", or "Parallel work". */
export type RigorGroup = 'checks' | 'away' | 'parallel';

export interface RigorSetting {
  key: string;
  /** Its place in the settings file; `display` its place in the Settings view. */
  order: number;
  display: number;
  options: readonly string[];
  group: RigorGroup;
  field: RigorField;
  /** The default; a check (group `checks`) takes the Careful preset's value instead. */
  default?: string;
  /** A check's value under each preset. */
  presets?: { careful: string; fast: string };
  /** A check added after settings files existed: one missing follows the preset the other checks match. */
  addedLater?: boolean;
  /** How `status` tells the agent the researcher's choice, e.g. "counterexample search for every result". */
  describe?(value: string): string;
}

export interface LoopNumberField { defaultValue: number; range: readonly [number, number]; label: string; hint: string; unit?: string; group: string }
export interface NumberSetting { key: string; order: number; field: LoopNumberField }

export interface SettingsContribution {
  /** Auto-approve rules, with whether each is on by default. */
  autoApprove?: Array<{ key: string; order: number; default: boolean }>;
  rigor?: RigorSetting[];
  numbers?: NumberSetting[];
  /** Groups of numeric settings in the Settings view; a group the kernel names may be relabeled. */
  groups?: Array<{ key: string; order: number; label: string }>;
  /** Better words for a kernel setting, where the workflow gives it more to mean (the stuck policy covers its searches, say). */
  hints?: { numbers?: Record<string, string>; rigor?: Record<string, string> };
}

const establish = WORDS.establishing;
const evidence = WORDS.evidence;
const capitalize = (text: string) => (text ? text[0].toUpperCase() + text.slice(1) : text);

export const KERNEL_SETTINGS: SettingsContribution = {
  autoApprove: [
    { key: 'supporting', order: 20, default: true },
    { key: 'citations', order: 30, default: true },
    { key: 'definitions', order: 40, default: true },
    { key: 'project', order: 100, default: false },
  ],
  rigor: [
    { key: 'agreeDefinitions', order: 30, display: 30, options: ['main', 'off'], group: 'checks', presets: { careful: 'main', fast: 'off' },
      field: { label: `Agree on definitions before ${establish}`, hint: 'The definitions a main result’s statement uses decide what the goal means.', options: { main: 'Main results’ definitions first', off: 'Check them at the end' } },
      describe: (value) => `definitions ${value === 'main' ? `used by main results are agreed before ${establish}` : 'checked at the end'}` },
    { key: 'onDependencyChange', order: 40, display: 50, options: ['revert', 'flag'], group: 'checks', presets: { careful: 'revert', fast: 'flag' },
      field: { label: 'When something a result rests on changes', hint: `A changed definition or statement can make the ${evidence}s built on it be about something else.`, options: { revert: 'Everything downstream back to review', flag: 'Mark it for re-check' } } },
    { key: 'missingDefinitions', order: 60, display: 60, options: ['wait', 'continue'], group: 'away', default: 'wait',
      field: { label: 'When a definition is used but missing', hint: 'The agent drafts it in either case; it never accepts it for you.', options: { wait: 'Draft it, then wait for me', continue: 'Draft it and go on' } } },
    { key: 'whenStuck', order: 70, display: 70, options: ['park', 'retry'], group: 'away', default: 'park',
      field: { label: 'When a result is stuck and you give no direction', hint: 'After the failed-attempt limit.', options: { park: 'Set it aside', retry: 'Agent tries one new approach itself' } },
      describe: (value) => `when stuck without a direction, ${value === 'retry' ? 'try one new approach of your own' : 'the result is set aside'}` },
    { key: 'unansweredQuestions', order: 80, display: 100, options: ['wait', 'default'], group: 'away', default: 'wait',
      field: { label: 'When a question goes unanswered', hint: 'After the question timeout.', options: { wait: 'The loop waits for me', default: 'The agent goes on with its default' } },
      describe: (value) => `unanswered questions ${value === 'wait' ? 'wait for the researcher' : 'proceed with your stated default'}` },
  ],
  numbers: [
    { key: 'maxFailedPlans', order: 10, field: { defaultValue: 5, range: [1, 10], group: 'general', label: `${capitalize(evidence)} attempts per asset`, hint: 'Failed plans before the loop asks you for a new direction.' } },
    { key: 'iterationCap', order: 20, field: { defaultValue: 10, range: [1, 100], group: 'general', label: 'Continuations per chat', hint: 'Times the Stop hook sends the agent on in one chat session; applies to the running loop too. When it works on its own, its budget applies instead.' } },
    { key: 'questionTimeoutSeconds', order: 30, field: { defaultValue: 240, range: [10, 600], group: 'away', unit: 'seconds', label: 'Question timeout', hint: 'How long a question waits before “When a question goes unanswered” applies. Reviews never time out; they wait in Needs you.' } },
    { key: 'autonomyBudget', order: 140, field: { defaultValue: 50, range: [1, 1000], group: 'autonomy', unit: 'attempts', label: 'Budget', hint: 'Attempts the agent may spend on its own before it hands the loop back to you.' } },
    { key: 'autonomyHours', order: 150, field: { defaultValue: 6, range: [0, 168], group: 'autonomy', unit: 'hours', label: 'Time limit', hint: 'Hands the loop back after this long even with budget left; you can then give it more time. 0 means no time limit.' } },
    { key: 'autonomyRevisions', order: 160, field: { defaultValue: 3, range: [0, 10], group: 'autonomy', label: 'Goal reassessments', hint: `Times the agent may judge what the goals still need when only set-aside results remain: it brings back a set-aside result that something new gets past, or adds a weaker or alternative goal of its own. Each one after the first needs something ${WORDS.established} or set aside since the last. It never drops your goals; you decide about them at hand-back.` } },
    { key: 'studyAhead', order: 180, field: { defaultValue: 0, range: [0, 50], group: 'teaching', unit: 'results', label: 'How far the loop may get ahead of you', hint: `Verified results you have not studied yet (with the teach skill, or marked in Results) before the loop waits for you instead of starting new ${evidence}s. 0 means it never waits; working on its own ignores this.` } },
    { key: 'parallelWorkers', order: 220, field: { defaultValue: 1, range: [1, 6], group: 'parallel', label: 'Results worked on at once', hint: 'Workers on different results at the same time, each with its own subagent. Faster, at a burst of tokens; 1 works on one result at a time, as before.' } },
  ],
  groups: [
    { key: 'general', order: 10, label: 'Search & effort' },
    { key: 'away', order: 20, label: 'When you don’t respond' },
    { key: 'parallel', order: 30, label: 'Parallel workers' },
    { key: 'autonomy', order: 70, label: 'Working on its own' },
    { key: 'teaching', order: 80, label: `Keeping up with the ${evidence}s` },
  ],
};
