import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { openBrowser } from './alarm.js';
import { GUIDANCE } from './guidance.js';
import type { LocalPage } from './local-page.js';
import { cancel, raise, status } from './relay.js';
import { settingsPage } from './settings-page.js';
import { Report, type Kind } from './types.js';

export const VERSION = (createRequire(import.meta.url)('../../package.json') as { version: string }).version;
const answer = (o: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(o, null, 2) }] });

/** What the tools do. The model tests in evals/ pass in a stand-in that cannot contact anyone. */
export type Backend = {
  raise(kind: Kind, report: Report): Promise<unknown>;
  cancel(id: string, by: 'agent', reason: string): Promise<unknown>;
  status(): unknown;
  openSettings(): Promise<void>;
};
function realBackend(): Backend {
  let page: LocalPage | undefined;
  return {
    raise, cancel, status,
    async openSettings() {
      page?.close();
      page = await settingsPage();
      openBrowser(page.url);
    },
  };
}

/** remote: the agent runs somewhere else, so it gets no tool that opens a window here. */
export function createServer(backend = realBackend(), { remote = false } = {}) {
  const server = new McpServer({ name: 'open-mayday', version: VERSION }, { instructions: GUIDANCE });
  const local = { openWorldHint: false, readOnlyHint: false, destructiveHint: false };

  server.registerTool('raise_emergency', {
    title: 'Raise an emergency alert',
    description: 'Get human help for a person who may be in real danger. Sounds an alarm on their computer, tells their saved contacts, and can alert a monitoring service if they connected one. Call it again to add news or raise the severity. The address always comes from the person\'s own settings.',
    inputSchema: Report.shape,
    annotations: { ...local, openWorldHint: true },
  }, async args => answer(await backend.raise('real', Report.parse(args))));

  server.registerTool('cancel_emergency', {
    title: 'Cancel an emergency alert',
    description: 'Stand down an alert, only after the person themselves has told you they are safe. Contacts are told it was cancelled and asked to check anyway. Once a monitoring service has been contacted, you cannot cancel. Only the person can, with their PIN on the alert page.',
    inputSchema: { incident_id: z.string(), reason: z.string().trim().min(1).max(300).describe('What the person said that shows they are safe.') },
    annotations: local,
  }, async a => answer(await backend.cancel(a.incident_id, 'agent', a.reason)));

  server.registerTool('emergency_status', {
    title: 'Emergency alert status',
    description: 'Shows who has been reached in the running alert, and what is set up: contacts, saved places and the monitoring service. Safe to call at any time.',
    annotations: { openWorldHint: false, readOnlyHint: true },
  }, async () => answer(backend.status()));

  if (!remote) server.registerTool('open_settings', {
    title: 'Open the settings page',
    description: 'Opens a private page in the person\'s browser where they add contacts, addresses and services, or run a drill. Use it when they ask to set up or change Open Mayday. Never ask for passwords, tokens or a PIN in chat.',
    annotations: local,
  }, async () => {
    await backend.openSettings();
    return answer({ opened: true, note: 'The settings page is open in the browser. It closes after 30 minutes without use, or when this app closes.' });
  });

  server.registerTool('run_drill', {
    title: 'Run a drill',
    description: 'Tests the whole setup. Sounds the alarm for a few seconds and messages the contacts, marked as a drill. Never reaches a live monitoring service. Only run it when the person asks.',
    annotations: { ...local, openWorldHint: true },
  }, async () => answer(await backend.raise('drill', DRILL)));

  return server;
}

export const DRILL: Report = {
  what_happened: 'This is a drill.', evidence: 'The person asked to test Open Mayday.', severity: 'life_threatening',
  category: 'other', person_responsive: 'yes', silent: false,
};

export const serveStdio = () => createServer().connect(new StdioServerTransport());
