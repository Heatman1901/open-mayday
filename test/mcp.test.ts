import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cancel } from '../src/relay.js';
import * as store from '../src/store.js';
import { config, mockServer, report, tempHome, until } from './helpers.js';

test('a real agent session: the alert carries on after the agent is gone', async () => {
  tempHome();
  const ntfy = await mockServer(() => ({ body: '' }));
  store.saveConfig(config({
    contacts: [{ id: 'ann', name: 'Ann', channel: { type: 'ntfy', server: ntfy.url, topic: 'abcdefghijklmnop' } }],
    dispatch: { mode: 'off' }, alarm: { enabled: false }, timing: { urgentCancel: 3, endAfter: 60 },
  }));
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/src/cli.js', 'mcp'], env: { ...process.env, OPEN_MAYDAY_HOME: store.home() } as Record<string, string> }));
  const call = async (name: string, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]!.text;
    return r.isError ? { error: text } : JSON.parse(text);
  };
  assert.match(client.getInstructions()!, /raise_emergency/);
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['cancel_emergency', 'emergency_status', 'open_settings', 'raise_emergency', 'run_drill']);

  assert.ok((await call('raise_emergency', { ...report(), severity: 'huge' })).error);
  const r = await call('raise_emergency', { ...report(), silent: true });
  assert.equal(r.status, 'active');
  assert.match(r.next[0], /911/);
  assert.match(r.gaps.join(), /No monitoring service/);
  assert.equal((await call('raise_emergency', { ...report(), silent: true })).joined_running_incident, true);
  assert.equal((await call('emergency_status')).active_incident.incident_id, r.incident_id);
  assert.equal(ntfy.calls.length, 0);

  await client.close();
  await until(() => ntfy.calls.some(c => c.body.includes('MAYDAY: Sam may need help')), 15_000);
  const end = await cancel(r.incident_id, 'person', 'Test over');
  assert.equal(end.status, 'cancelled');
  assert.ok(ntfy.calls.some(c => c.body.includes('was cancelled')));
  ntfy.close();
});
