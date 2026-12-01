/**
 * Chats beside the loop's own: a writing chat works on the manuscript. The hooks tell it from the
 * chat that drives the loop by the skill its prompt names (the manuscript capability lists them),
 * so it never takes the loop's lock or is sent on to drive the loop.
 */

/** Ends every manuscript prompt the dashboard copies: the chat it is pasted into should be a new one. */
export const MANUSCRIPT_CHAT_NOTE = 'This chat is only for the manuscript; the loop runs in its own chat.';
