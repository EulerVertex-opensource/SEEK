import { PRODUCT_NAME } from '@seek/kernel/protocol/vocabulary';
import type { DashboardServer } from './DashboardServer';
import type { DashboardHost } from './host';

/**
 * The dashboard's commands, the same in every product: VS Code lists them in its command palette
 * (its package.json repeats the titles, and a test keeps the two in step), the Antigravity App in
 * the page's command menu.
 */
export const DASHBOARD_COMMANDS = [
  { id: 'research-assistant.openDashboard', title: 'Open Dashboard' },
  { id: 'research-assistant.openOverview', title: 'Show Loop Status (Overview)' },
  { id: 'research-assistant.refreshAgentSetup', title: 'Refresh Project Setup' },
  { id: 'research-assistant.showOutput', title: 'Show Output' },
  { id: 'research-assistant.importPackage', title: 'Import Research Package…' },
  { id: 'research-assistant.exportPackage', title: 'Export This Project as a Research Package…' },
  { id: 'research-assistant.updatePackage', title: 'Update Imported Research Package…' },
  { id: 'research-assistant.approvePackage', title: 'Accept Imported Research Package…' },
  { id: 'research-assistant.loop.start', title: 'Start Research Loop' },
  { id: 'research-assistant.loop.extend', title: 'Extend Research Project (Add a Goal)' },
  { id: 'research-assistant.loop.pause', title: 'Pause Research Loop' },
  { id: 'research-assistant.loop.resume', title: 'Resume Research Loop' },
  { id: 'research-assistant.loop.stop', title: 'Stop Research Loop' },
  { id: 'research-assistant.loop.answerQuestion', title: 'Answer Pending Loop Question' },
  { id: 'research-assistant.loop.approve', title: 'Review Pending Approvals' },
  { id: 'research-assistant.loop.captureIdea', title: 'Capture Research Idea' },
  { id: 'research-assistant.loop.syncStatus', title: 'Git Sync Status' },
  { id: 'research-assistant.loop.syncPull', title: "Pull Collaborators' Research (Git)" },
  { id: 'research-assistant.loop.syncPrepare', title: 'Check Research Before Sharing (Git)' },
  { id: 'research-assistant.loop.syncPublish', title: 'Publish Research to Collaborators (Git)' },
  { id: 'research-assistant.loop.syncNow', title: 'Sync Research (Pull and Publish)' },
  { id: 'research-assistant.loop.openChat', title: 'Open Agent Chat' },
  { id: 'research-assistant.loop.teach', title: 'Study Verified Results (Teaching Chat)' },
  { id: 'research-assistant.loop.refreshIntegration', title: 'Refresh Agent Hooks and MCP Setup' },
] as const;

export type DashboardCommandId = typeof DASHBOARD_COMMANDS[number]['id'];

/** The product's own settings and their defaults (VS Code's package.json declares the same). */
export const SETTING_DEFAULTS: Readonly<Record<string, unknown>> = {
  'researchAssistant.loop.questionTimeoutSeconds': 240,
  'researchAssistant.loop.iterationCap': 10,
  'researchAssistant.loop.provider': 'auto',
  'researchAssistant.loop.useDefaultAgentOnStart': false,
  'researchAssistant.sync.autoPull': 'pull',
  'researchAssistant.sync.autoPullIntervalMinutes': 5,
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What each dashboard command does, for the product to run under its id. */
export function commandHandlers(server: DashboardServer, host: DashboardHost): Record<DashboardCommandId, () => Promise<unknown>> {
  const log = host.log;
  const loop = (name: string, action: () => Promise<unknown>) => async () => {
    try {
      await server.start();
      await action();
    } catch (error: unknown) {
      log.appendLine(`[loop:${name}] ${message(error)}`);
      void host.showMessage('error', `Research loop: ${message(error)}`);
    }
  };
  const loopHost = () => server.loopHost;
  return {
    'research-assistant.openDashboard': () => server.open(),
    'research-assistant.openOverview': () => server.openOverview(),
    'research-assistant.refreshAgentSetup': async () => {
      try {
        await server.refreshProject(true);
      } catch (error: unknown) {
        log.appendLine(`[refresh] FAILED: ${message(error)}`);
        if (error instanceof Error && error.stack) log.appendLine(error.stack);
        log.show(true);
        void host.showMessage('error', `${PRODUCT_NAME} refresh failed: ${message(error)}`);
      }
    },
    'research-assistant.showOutput': async () => log.show(true),
    'research-assistant.importPackage': () => server.openPackageModal({ kind: 'import' }),
    'research-assistant.exportPackage': () => server.openPackageModal({ kind: 'export' }),
    'research-assistant.updatePackage': () => server.packageCommand('update'),
    'research-assistant.approvePackage': () => server.packageCommand('approve'),
    'research-assistant.loop.start': loop('start', () => loopHost().startCommand()),
    'research-assistant.loop.extend': loop('extend', () => loopHost().extendCommand()),
    'research-assistant.loop.pause': loop('pause', () => loopHost().pauseCommand()),
    'research-assistant.loop.resume': loop('resume', () => loopHost().resumeCommand()),
    'research-assistant.loop.stop': loop('stop', () => loopHost().stopCommand()),
    'research-assistant.loop.answerQuestion': loop('answerQuestion', () => loopHost().answerQuestionCommand()),
    'research-assistant.loop.approve': loop('approve', () => loopHost().approveCommand()),
    'research-assistant.loop.captureIdea': loop('captureIdea', () => loopHost().captureIdeaCommand()),
    'research-assistant.loop.syncStatus': loop('syncStatus', () => loopHost().syncStatusCommand()),
    'research-assistant.loop.syncPull': loop('syncPull', () => loopHost().syncPullCommand()),
    'research-assistant.loop.syncPrepare': loop('syncPrepare', () => loopHost().syncPrepareCommand()),
    'research-assistant.loop.syncPublish': loop('syncPublish', () => loopHost().syncPublishCommand()),
    'research-assistant.loop.syncNow': loop('syncNow', () => loopHost().syncNowCommand()),
    'research-assistant.loop.openChat': loop('openChat', () => loopHost().openChat()),
    'research-assistant.loop.teach': loop('teach', () => loopHost().teachCommand()),
    'research-assistant.loop.refreshIntegration': loop('refreshIntegration', () => server.refreshProject(true)),
  };
}
