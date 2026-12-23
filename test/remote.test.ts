import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { GUIDANCE } from '../src/guidance.js';
import { cancel } from '../src/relay.js';
import { newCode, remoteApp, serveRemote } from '../src/remote.js';
import * as store from '../src/store.js';
import { config, mockServer, report, tempHome, until } from './helpers.js';

const BACK = 'https://agent.example/callback';
const closers: (() => void)[] = [];
after(() => closers.forEach(c => c()));

async function serve() {
  const { app } = remoteApp('https://mayday.example.com');
  const server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  closers.push(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const form = (o: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o), redirect: 'manual' as const });
const register = (at: string, o: object = {}) => fetch(`${at}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Test agent', redirect_uris: [BACK], token_endpoint_auth_method: 'none', ...o }) });
type Tokens = { access_token: string; refresh_token: string };

async function openSignIn(at: string, extra: Record<string, string> = {}, name = 'Test agent') {
  const client = (await (await register(at, { client_name: name })).json() as { client_id: string }).client_id;
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ client_id: client, redirect_uri: BACK, response_type: 'code', state: 's1', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), ...extra });
  const page = await fetch(`${at}/authorize?${q}`, { redirect: 'manual' });
  const html = await page.text();
  return { client, verifier, page, html, id: /name="id" value="([^"]+)"/.exec(html)?.[1] ?? '' };
}
async function connect(at: string, code: string) {
  const s = await openSignIn(at);
  const r = await fetch(`${at}/signin`, form({ id: s.id, code }));
  assert.equal(r.status, 302);
  const to = new URL(r.headers.get('location')!);
  assert.equal(to.origin + to.pathname, BACK);
  assert.equal(to.searchParams.get('state'), 's1');
  const grant = { grant_type: 'authorization_code', client_id: s.client, redirect_uri: BACK, code: to.searchParams.get('code')!, code_verifier: s.verifier };
  return { ...s, grant };
}
const token = async (at: string, o: Record<string, string>) => {
  const r = await fetch(`${at}/token`, form(o));
  return { status: r.status, body: await r.json() as Tokens };
};
const refresh = (at: string, client_id: string, refresh_token: string) => token(at, { grant_type: 'refresh_token', client_id, refresh_token });
const mcp = (at: string, bearer?: string) => fetch(`${at}/mcp`, {
  method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(bearer && { authorization: `Bearer ${bearer}` }) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
});

test('nobody gets in without a token, and the answer says where to sign in', async () => {
  tempHome(); newCode();
  const at = await serve();
  for (const bearer of [undefined, 'made-up']) {
    const r = await mcp(at, bearer);
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate')!, /https:\/\/mayday\.example\.com\/\.well-known\/oauth-protected-resource\/mcp/);
  }
  const meta = await (await fetch(`${at}/.well-known/oauth-protected-resource/mcp`)).json() as { resource: string };
  assert.equal(meta.resource, 'https://mayday.example.com/mcp');
  assert.equal((await fetch(`${at}/mcp`)).status, 405);
  assert.equal((await fetch(`${at}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' })).status, 400);
  // Another website that points its own name at this server is refused.
  const status = await new Promise(r => http.get(`${at}/.well-known/oauth-authorization-server`, { headers: { host: 'evil.example' } }, x => { x.resume(); r(x.statusCode); }));
  assert.equal(status, 403);
});

test('only the owner can let an agent in', async () => {
  tempHome(); const code = newCode();
  const at = await serve();
  for (const uri of ['http://evil.example/cb', 'javascript:alert(1)', 'myapp://cb']) assert.equal((await register(at, { redirect_uris: [uri] })).status, 400, uri);

  const s = await openSignIn(at, {}, '<script>alert(1)</script>');
  assert.equal(s.page.status, 200);
  assert.ok(!s.html.includes('<script>'));
  assert.match(s.html, /agent\.example/);
  assert.match(s.page.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  const wrong = await fetch(`${at}/signin`, form({ id: s.id, code: 'wrong' }));
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get('location'), null);
  assert.equal((await fetch(`${at}/signin`, form({ id: 'made-up', code }))).status, 400);
  // Strangers leave nothing behind on disk, and the code itself is never saved.
  const saved = fs.readFileSync(path.join(store.home(), 'remote.json'), 'utf8');
  assert.deepEqual([JSON.parse(saved).clients.length, saved.includes(code)], [0, false]);

  const other = await openSignIn(at, { resource: 'https://other.example/mcp' });
  assert.match(other.page.headers.get('location')!, /error=invalid_target/);
});

test('a code works once, for the agent that asked for it', async () => {
  tempHome(); const code = newCode();
  const at = await serve();
  const a = await connect(at, code), b = await openSignIn(at);
  assert.equal((await token(at, { ...a.grant, code_verifier: 'x'.repeat(43) })).status, 400);
  assert.equal((await token(at, { ...a.grant, client_id: b.client })).status, 400);
  const ok = await token(at, a.grant);
  assert.equal(ok.status, 200);
  assert.equal((await token(at, a.grant)).status, 400);
  assert.equal((await mcp(at, ok.body.access_token)).status, 200);
  const saved = fs.readFileSync(path.join(store.home(), 'remote.json'), 'utf8');
  assert.ok(!saved.includes(ok.body.access_token) && !saved.includes(ok.body.refresh_token));
});

test('an agent stays signed in after a lost answer or a restart, until the owner makes a new code', async () => {
  tempHome(); const code = newCode();
  const at = await serve();
  const a = await connect(at, code);
  const first = (await token(at, a.grant)).body;
  await refresh(at, a.client, first.refresh_token); // the agent never sees this answer
  const second = (await refresh(at, a.client, first.refresh_token)).body;
  const again = await serve(); // a restarted server knows only what is on disk
  assert.equal((await mcp(again, second.access_token)).status, 401);
  const third = await refresh(again, a.client, second.refresh_token);
  assert.equal(third.status, 200);
  assert.equal((await mcp(again, third.body.access_token)).status, 200);
  assert.equal((await refresh(again, a.client, first.refresh_token)).status, 400, 'an old token stops once a newer one was used');

  const late = await connect(again, code);
  newCode();
  assert.equal((await mcp(again, third.body.access_token)).status, 401);
  assert.notEqual((await refresh(again, a.client, third.body.refresh_token)).status, 200);
  assert.notEqual((await token(again, late.grant)).status, 200);
});

test('an agent can sign itself out', async () => {
  tempHome(); const code = newCode();
  const at = await serve();
  const a = await connect(at, code);
  const t = (await token(at, a.grant)).body;
  assert.equal((await fetch(`${at}/revoke`, form({ client_id: a.client, token: t.refresh_token }))).status, 200);
  assert.equal((await mcp(at, t.access_token)).status, 401);
});

test('a cloud agent raises an alert on a rented server: contacts are told, with no alarm and no dispatch', async () => {
  tempHome(); const code = newCode();
  const ntfy = await mockServer(() => ({ body: '' }));
  closers.push(ntfy.close);
  // Alarm and live dispatch are on in the file, as they would be in one copied from a home computer.
  store.saveConfig(config({ contacts: [{ id: 'ann', name: 'Ann', channel: { type: 'ntfy', server: ntfy.url, topic: 'abcdefghijklmnop' } }], alarm: { enabled: true, volume: 0 }, timing: { endAfter: 60 } }));
  process.env.OPEN_MAYDAY_CONTACTS_ONLY = '1';
  try {
    const at = await serve();
    const t = (await token(at, (await connect(at, code)).grant)).body;
    const client = new Client({ name: 'cloud', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at}/mcp`), { requestInit: { headers: { authorization: `Bearer ${t.access_token}` } } }));
    assert.equal(client.getInstructions(), GUIDANCE);
    assert.deepEqual((await client.listTools()).tools.map(x => x.name).sort(), ['cancel_emergency', 'emergency_status', 'raise_emergency', 'run_drill']);
    const out = await client.callTool({ name: 'raise_emergency', arguments: { ...report({ severity: 'life_threatening' }) } });
    const r = JSON.parse((out.content as { text: string }[])[0]!.text);
    await client.close();
    assert.equal(r.status, 'active');
    assert.match(r.gaps.join(' '), /runs on a server.*No monitoring service/);
    await until(() => ntfy.calls.some(c => c.body.includes('MAYDAY: Sam may need help')), 15_000);
    const s = store.readState(r.incident_id)!;
    assert.deepEqual([s.alarm, s.dispatch.mode], ['off', 'off']);
    assert.equal((await cancel(r.incident_id, 'person', 'Test over')).status, 'cancelled');
  } finally { delete process.env.OPEN_MAYDAY_CONTACTS_ONLY; }
});

test('it refuses an address without https, and starting without a sign-in code', () => {
  tempHome();
  assert.throws(() => remoteApp('http://mayday.example.com'), /https/);
  assert.throws(() => serveRemote('https://mayday.example.com', 0), /new-code/);
});

test('the rules fit in 2,000 characters, because OpenClaw cuts off the rest', () => assert.ok(GUIDANCE.length <= 2000));
