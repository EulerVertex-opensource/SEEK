import * as vscode from 'vscode';
import { AGENT_PROVIDERS, AgentProvider, PROVIDER_IDS } from '@seek/kernel/executors/AgentProviders';

/**
 * Whether an agent's chat is available in this editor: its extension is installed, or (Antigravity's
 * own editor, where the agent is built in) the command that opens its chat exists.
 */
export async function agentAvailable(id: AgentProvider, commands?: readonly string[]): Promise<boolean> {
  const spec = AGENT_PROVIDERS[id];
  if (vscode.extensions.getExtension(spec.extensionId)) return true;
  const known = commands ?? await vscode.commands.getCommands(true);
  return known.includes(spec.openChatCommand);
}

/** Which agents are available, each by id. */
export async function availableAgents(): Promise<Record<AgentProvider, boolean>> {
  const commands = await vscode.commands.getCommands(true);
  const entries = await Promise.all(PROVIDER_IDS.map(async (id) => [id, await agentAvailable(id, commands)] as const));
  return Object.fromEntries(entries) as Record<AgentProvider, boolean>;
}
