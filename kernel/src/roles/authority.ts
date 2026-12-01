/**
 * The actions no contributor role may take; each belongs to the researcher or to the controller.
 * A leaf module, so the workflows' roles can read it while roles/contracts.ts assembles them.
 */
export type AuthorityAction = 'accept' | 'issue-credential' | 'set-understanding' | 'change-target' | 'write-shared-record';

/** What no contributor role may do, whatever else it is denied. */
export const ALWAYS: readonly AuthorityAction[] = ['accept', 'issue-credential', 'set-understanding', 'write-shared-record'];
