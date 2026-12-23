#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { openBrowser } from './alarm.js';
import { Engine, realDeps } from './engine.js';
import { GUIDANCE } from './guidance.js';
import { incidentPage } from './incident-page.js';
import { cancel, raise, readConfig, status } from './relay.js';
import { DRILL, serveStdio, VERSION } from './server.js';
import { newCode, serveRemote } from './remote.js';
import { settingsPage } from './settings-page.js';
import { logEvent } from './store.js';
import { Report } from './types.js';

const HELP = `Open Mayday ${VERSION}

  open-mayday mcp                 Run the MCP server on stdio
  open-mayday setup               Open the settings page
  open-mayday drill               Test the alarm and contacts
  open-mayday status              Show what is set up and any running alert
  open-mayday raise < report.json Raise an alert from a JSON report on stdin
  open-mayday cancel <id> --reason "..." [--pin 1234]
  open-mayday guidance            Print the rules an agent must follow

For agents that run in the cloud, see docs/cloud-agents.md:
  open-mayday new-code            Make a sign-in code and sign every agent out
  open-mayday serve --url https://mayday.example.com [--port 8787] [--contacts-only]
`;
const print = (o: unknown) => console.log(JSON.stringify(o, null, 2));

async function stdin() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
}

async function main() {
  const { values, positionals: [command, id] } = parseArgs({
    allowPositionals: true,
    options: { reason: { type: 'string' }, pin: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
      url: { type: 'string' }, port: { type: 'string', default: '8787' }, 'contacts-only': { type: 'boolean' } },
  });
  if (values.version) return console.log(VERSION);
  if (values.help) return console.log(HELP);
  switch (command) {
    case 'mcp': return serveStdio();
    case 'setup': {
      const page = await settingsPage();
      openBrowser(page.url);
      console.log(`Settings are open at ${page.url}\nPress Ctrl+C when you are done.`);
      setInterval(() => {}, 60_000);
      return;
    }
    case 'drill': return print(await raise('drill', DRILL));
    case 'status': return print(status());
    case 'raise': return print(await raise('real', Report.parse(await stdin())));
    case 'cancel':
      if (!id || !values.reason) throw new Error('Give the incident id and --reason');
      return print(await cancel(id, values.pin ? 'person' : 'agent', values.reason, values.pin));
    case 'new-code': return console.log(`Your sign-in code, shown only once:\n\n  ${newCode()}\n\nKeep it in a password manager. Every agent has to sign in again.`);
    case 'serve': {
      if (!values.url) throw new Error('Give the public address, for example --url https://mayday.example.com');
      if (values['contacts-only']) process.env.OPEN_MAYDAY_CONTACTS_ONLY = '1';
      const { config, problem } = readConfig();
      if (!config?.contacts.length) throw new Error(`${problem ?? 'No contacts are saved.'} Run "open-mayday setup" first.`);
      const { mcpUrl } = await serveRemote(values.url, Number(values.port));
      return console.log(`Open Mayday is listening on 127.0.0.1:${values.port}. Send HTTPS traffic there.\nAdd this address to your agent: ${mcpUrl.href}`);
    }
    case 'guidance': return console.log(GUIDANCE);
    case '_worker': {
      // One broken part must not end an alert that is still running.
      const ignore = (e: unknown) => { try { logEvent(id ?? '', 'error', e instanceof Error ? e.message : String(e)); } catch { /* nothing more to do */ } };
      process.on('uncaughtException', ignore);
      process.on('unhandledRejection', ignore);
      await new Engine(id ?? '', readConfig().config, { ...realDeps, page: e => incidentPage(e) }).run();
      process.exit();
    }
    default:
      console.log(HELP);
      if (command) process.exitCode = 1;
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
