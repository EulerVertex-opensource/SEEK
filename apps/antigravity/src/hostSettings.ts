/**
 * Settings the Antigravity host fixes: in its App, Antigravity's own agent is the only one, so the
 * loop always uses it and never asks which agent's chat will drive it.
 */
export const HOST_OVERRIDES: Record<string, unknown> = {
  'researchAssistant.loop.provider': 'antigravity',
  'researchAssistant.loop.useDefaultAgentOnStart': true,
};
