import type { SettingsContribution } from '@seek/kernel/protocol/kernelSettings';

/**
 * The loop settings of the proof workflow (kernel protocol/settings.ts reads them through the
 * protocols slot): its auto-approve rules, its rigor policies, and the numbers of its searches and
 * routes, each at the place the Settings view and the settings file list it.
 */

declare module '@seek/kernel/protocol/settings' {
  /**
   * `conjectures` agrees on a conjecture's statement (so it may be stated in the paper);
   * `conjectureIdeas` is not an approval but a permission: when nothing else is actionable, the agent
   * turns conjecture ideas into conjectures and searches them for counterexamples on its own.
   */
  interface AutoApproveRules { proofs: true; conjectures: true; conjectureIdeas: true; counterexamples: true; specifications: true; routes: true }
  interface LoopNumbers {
    refuteWidth: number; refuteRounds: number;
    constructWidth: number; constructRounds: number; constructMaxCandidates: number; specialDirectionsFromRound: number;
    candidatesPerWorker: number; boardObstructions: number; boardNearMisses: number; requestedSearchRounds: number;
    autonomyConjectures: number;
    routeWidth: number; maxLiveRoutes: number; routeRounds: number;
  }
  interface RigorOptions {
    /** Counterexample search before a proof: every result, main results only, or none. */
    refuteSearch: 'all' | 'main' | 'off';
    /** A proof the loop wrote: an independent agent verifies it before approval, the researcher verifies every one (never approved automatically), or neither. */
    verifyProofs: 'agent' | 'researcher' | 'off';
    /** Results and definitions just extracted from a manuscript, paper, or notes: an independent agent checks them right away (research-loop check), or nobody does before the researcher. */
    verifyExtracted: 'agent' | 'off';
    /** A main result's route map (its parallel routes, after merging): the researcher reviews it before the routes are worked on, or not. */
    reviewRoutes: 'main' | 'off';
    /** A lemma inside a route that is stuck: ask the researcher (as before), or first try a round of routes for it. */
    lemmaRoutes: 'off' | 'on';
  }
}

export const PROOF_SETTINGS: SettingsContribution = {
  autoApprove: [
    { key: 'proofs', order: 10, default: true },
    { key: 'conjectures', order: 50, default: true },
    { key: 'conjectureIdeas', order: 60, default: true },
    { key: 'counterexamples', order: 70, default: false },
    { key: 'specifications', order: 80, default: false },
    { key: 'routes', order: 90, default: false },
  ],
  rigor: [
    { key: 'refuteSearch', order: 10, display: 10, options: ['all', 'main', 'off'], group: 'checks', presets: { careful: 'all', fast: 'main' }, field: { label: 'Look for counterexamples before proving', hint: 'A search for a counterexample before each proof catches false statements early, at a cost in tokens.', options: { all: 'Every result', main: 'Main results only', off: 'Never' } },
      describe: (value) => `counterexample search ${value === 'all' ? 'for every result' : value === 'main' ? 'for main results only' : 'off'}` },
    { key: 'verifyProofs', order: 20, display: 20, options: ['agent', 'researcher', 'off'], group: 'checks', presets: { careful: 'agent', fast: 'off' }, field: { label: 'Check each proof', hint: 'The agent that planned a proof also writes it. An independent check catches gaps before the proof is approved. If you check them yourself, proofs are never approved automatically, whatever the level above allows.', options: { agent: 'An independent agent verifies it', researcher: 'I verify every proof myself', off: 'No separate check' } },
      describe: (value) => `each proof ${value === 'agent' ? 'is verified independently before approval' : value === 'researcher' ? 'is verified by the researcher (never approved automatically)' : 'goes to approval without a separate check'}` },
    { key: 'verifyExtracted', order: 50, display: 40, options: ['agent', 'off'], group: 'checks', presets: { careful: 'agent', fast: 'off' }, addedLater: true, field: { label: 'Check what is extracted', hint: 'After results and definitions are extracted from a manuscript, paper, or notes, an independent agent checks each one right away (a proof step by step, a cited result against its source, a definition for what its users need) and then looks for anything the extraction missed. You review with its verdicts; with automatic approval, what passes is approved. One check per result, so it costs tokens.', options: { agent: 'An independent agent checks them right away', off: 'No separate check' } } },
    { key: 'reviewRoutes', order: 90, display: 80, options: ['main', 'off'], group: 'parallel', default: 'main', field: { label: 'Review route maps', hint: 'Before the routes to a main result are worked on, you see them side by side, with the lemmas they share, and approve, drop, or add routes. Off: the loop starts on them at once.', options: { main: 'Before working on them', off: 'Don’t ask me' } } },
    { key: 'lemmaRoutes', order: 100, display: 90, options: ['off', 'on'], group: 'parallel', default: 'off', field: { label: 'When a lemma in a route is stuck', hint: 'A lemma normally gets one proof attempt after another. On: once its attempts run out, the loop first plans several routes to it before asking you.', options: { off: 'Ask me', on: 'Try several routes first' } } },
  ],
  numbers: [
    { key: 'refuteWidth', order: 40, field: { defaultValue: 1, range: [1, 8], group: 'refute', label: 'Workers per round', hint: 'Parallel subagents searching for a counterexample, each in its own direction.' } },
    { key: 'refuteRounds', order: 50, field: { defaultValue: 1, range: [1, 10], group: 'refute', label: 'Rounds', hint: 'Rounds without a counterexample before the loop moves on to planning a proof.' } },
    { key: 'constructWidth', order: 60, field: { defaultValue: 3, range: [1, 8], group: 'construct', label: 'Workers per round', hint: 'Parallel subagents proposing constructions, each in its own direction.' } },
    { key: 'constructRounds', order: 70, field: { defaultValue: 4, range: [1, 20], group: 'construct', label: 'Rounds', hint: 'Rounds since your last direction before the loop asks you.' } },
    { key: 'constructMaxCandidates', order: 80, field: { defaultValue: 40, range: [1, 500], group: 'construct', label: 'Candidate limit', hint: 'Candidates since your last direction before the loop asks you.' } },
    { key: 'specialDirectionsFromRound', order: 90, field: { defaultValue: 2, range: [1, 20], group: 'construct', label: 'Repair and impossibility from round', hint: 'First round that also repairs the best near-miss and tries to prove no construction exists.' } },
    { key: 'candidatesPerWorker', order: 100, field: { defaultValue: 3, range: [1, 10], group: 'search', label: 'Candidates per worker', hint: 'Candidates one worker may write in a round.' } },
    { key: 'boardObstructions', order: 110, field: { defaultValue: 12, range: [1, 50], group: 'search', label: 'Obstructions shown', hint: 'Latest obstructions on the search board every worker reads.' } },
    { key: 'boardNearMisses', order: 120, field: { defaultValue: 3, range: [0, 10], group: 'search', label: 'Near-misses shown', hint: 'Best failed candidates on the search board, with their checks.' } },
    { key: 'requestedSearchRounds', order: 130, field: { defaultValue: 2, range: [1, 10], group: 'search', label: 'Rounds for a requested search', hint: 'Default rounds when you ask for a deeper counterexample search.' } },
    { key: 'autonomyConjectures', order: 170, field: { defaultValue: 0, range: [0, 20], group: 'autonomy', label: 'Conjectures to explore', hint: 'Conjectures the agent may take up as goals of its own, best first, once your goals are proved or nothing else is left that it can do. 0 means it never explores; it still recommends them at hand-back. Taking up a conjecture that gets past a set-aside result counts as a goal reassessment instead.' } },
    { key: 'routeWidth', order: 190, field: { defaultValue: 3, range: [0, 8], group: 'parallel', label: 'Routes per round', hint: 'Routes planned side by side for a main result, each in its own direction (yours first, when you have some). 0: one proof attempt after another, as before.' } },
    { key: 'maxLiveRoutes', order: 200, field: { defaultValue: 3, range: [1, 8], group: 'parallel', label: 'Routes worked on at once', hint: 'Routes to one result kept going together; the most promising ones go first, the rest wait until one fails.' } },
    { key: 'routeRounds', order: 210, field: { defaultValue: 2, range: [1, 10], group: 'parallel', label: 'Rounds of routes', hint: 'Rounds of new routes for one result, once every route so far failed, before the loop asks you for a direction.' } },
  ],
  groups: [
    { key: 'parallel', order: 30, label: 'Parallel routes and workers' },
    { key: 'refute', order: 40, label: 'Object search: refute (falsify)' },
    { key: 'construct', order: 50, label: 'Object search: construct' },
    { key: 'search', order: 60, label: 'Object search: workers and board' },
  ],
  hints: {
    numbers: { autonomyBudget: 'Proof attempts and search rounds the agent may spend on its own before it hands the loop back to you.', parallelWorkers: 'Workers proving, reducing, or checking different results at the same time, each with its own subagent. Faster, at a burst of tokens; 1 works on one result at a time, as before.' },
    rigor: { whenStuck: 'After the failed-attempt limit, or when a construction search runs out.' },
  },
};
