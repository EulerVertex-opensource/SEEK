import { WORDS } from '@seek/kernel/protocol/vocabulary';

/**
 * The skills a writing chat works with: the manuscript's own, and the domain's notation check.
 * A prompt that names one starts a writing chat beside the loop's (kernel roles/chatRoles.ts).
 */
export const MANUSCRIPT_SKILLS = ['plan-manuscript', 'draft-latex', 'revise-manuscript-prose', WORDS.notationSkill] as const;

/** A prompt that starts a writing chat: `/draft-latex` (Claude Code), `$draft-latex` (Codex), or one naming a manuscript skill. */
export const WRITE_PROMPT_PATTERN = new RegExp(`(?:^|\\s)[/$](?:${MANUSCRIPT_SKILLS.join('|')})\\b|\\b(?:${MANUSCRIPT_SKILLS.join('|')}) skill\\b`, 'i');
