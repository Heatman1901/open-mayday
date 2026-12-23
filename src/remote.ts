import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Server } from 'node:http';
import { InvalidClientMetadataError, InvalidGrantError, InvalidTargetError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { STYLE } from './local-page.js';
import { createServer } from './server.js';
import * as store from './store.js';

const MINUTE = 60_000;
const ACCESS_SECONDS = 3600;
const secret = () => randomBytes(32).toString('base64url');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Memory only, short-lived and limited in size, so strangers cannot fill it up. */
class Short<T> {
  private items = new Map<string, { value: T; until: number }>();
  constructor(private ms: number, private max = 500) {}
  set(key: string, value: T) {
    this.items.set(key, { value, until: Date.now() + this.ms });
    if (this.items.size > this.max) this.items.delete(this.items.keys().next().value!);
  }
  get(key: string) {
    const x = this.items.get(key);
    return x && x.until > Date.now() ? x.value : undefined;
  }
  delete(key: string) { this.items.delete(key); }
}

/** Makes a new sign-in code and signs every agent out. Only a hash is saved, so the code is shown once. */
export function newCode() {
  const code = randomBytes(24).toString('base64url');
  store.saveRemote({ codeHash: hash(code), clients: [], grants: [] });
  return code;
}

const isLocal = (u: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
const safeRedirect = (s: string) => {
  try { const u = new URL(s); return !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && isLocal(u))); } catch { return false; }
};
const trimmed = (u: URL) => u.href.replace(/\/$/, '');

type Pending = { client: OAuthClientInformationFull; params: AuthorizationParams };

/** Sign-in for one owner. An agent gets in only after the owner types the code on this server's own page. */
export class OwnerLogin implements OAuthServerProvider {
  private strangers = new Short<OAuthClientInformationFull>(30 * MINUTE);
  private pending = new Short<Pending>(10 * MINUTE);
  private codes = new Short<Pending & { codeHash: string }>(5 * MINUTE);
  private access = new Short<{ grantId: string; clientId: string; expiresAt: number }>(ACCESS_SECONDS * 1000);
  constructor(private mcpUrl: URL) {}

  clientsStore = {
    getClient: (id: string) => this.strangers.get(id) ?? store.loadRemote()?.clients.find(c => c.client_id === id),
    registerClient: (c: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>) => {
      if (!c.redirect_uris.length || !c.redirect_uris.every(safeRedirect)) throw new InvalidClientMetadataError('Every redirect address must use https');
      const client = c as OAuthClientInformationFull; // the library has already added the id
      this.strangers.set(client.client_id, client);
      return client;
    },
  };

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
    if (params.resource && ![trimmed(this.mcpUrl), this.mcpUrl.origin].includes(trimmed(params.resource))) throw new InvalidTargetError('This server only gives access to itself');
    const id = secret();
    this.pending.set(id, { client, params });
    signInPage(res, id, { client, params });
  }

  signIn(id: string, code: string, res: Response) {
    const p = this.pending.get(id);
    if (!p) { res.status(400).type('text').send('This sign-in page is too old. Go back to your agent and connect again.'); return; }
    const saved = store.loadRemote();
    if (!saved || !same(hash(code.trim()), saved.codeHash)) return signInPage(res, id, p, 'That code is not right.');
    this.pending.delete(id);
    const authCode = secret();
    this.codes.set(hash(authCode), { ...p, codeHash: saved.codeHash });
    const to = new URL(p.params.redirectUri);
    to.searchParams.set('code', authCode);
    if (p.params.state !== undefined) to.searchParams.set('state', p.params.state);
    res.set('cache-control', 'no-store').redirect(302, to.href);
  }

  private codeFor(client: OAuthClientInformationFull, code: string) {
    const p = this.codes.get(hash(code));
    if (!p || p.client.client_id !== client.client_id) throw new InvalidGrantError('Unknown or expired code');
    return p;
  }
  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string) { return this.codeFor(client, code).params.codeChallenge; }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string) {
    const p = this.codeFor(client, code);
    this.codes.delete(hash(code));
    if (redirectUri !== undefined && redirectUri !== p.params.redirectUri) throw new InvalidGrantError('The redirect address does not match');
    const saved = store.loadRemote();
    // A new sign-in code may have been made in the meantime, which signs everyone out.
    if (saved?.codeHash !== p.codeHash) throw new InvalidGrantError('Signed out');
    const refresh = secret(), id = secret();
    saved.grants.push({ id, clientId: client.client_id, refresh: [hash(refresh)] });
    // Only agents the owner has let in are saved, and only while they are signed in.
    saved.clients = [...saved.clients.filter(c => c.client_id !== client.client_id && saved.grants.some(g => g.clientId === c.client_id)), client];
    store.saveRemote(saved);
    return this.tokens(id, client.client_id, refresh);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, token: string) {
    const saved = store.loadRemote(), h = hash(token);
    const grant = saved?.grants.find(g => g.clientId === client.client_id && g.refresh.includes(h));
    if (!saved || !grant) throw new InvalidGrantError('Unknown refresh token');
    // The old token works until a newer one has been used. If an answer gets lost, the agent
    // must not end up signed out without anyone noticing.
    const refresh = secret();
    grant.refresh = [h, ...grant.refresh.slice(grant.refresh.indexOf(h) + 1).slice(-4), hash(refresh)];
    store.saveRemote(saved);
    return this.tokens(grant.id, client.client_id, refresh);
  }

  private tokens(grantId: string, clientId: string, refresh: string): OAuthTokens {
    const token = secret();
    this.access.set(hash(token), { grantId, clientId, expiresAt: Math.floor(Date.now() / 1000) + ACCESS_SECONDS });
    return { access_token: token, token_type: 'bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh };
  }

  async verifyAccessToken(token: string) {
    const a = this.access.get(hash(token));
    if (!a || !store.loadRemote()?.grants.some(g => g.id === a.grantId)) throw new InvalidTokenError('Unknown or expired token');
    return { token, clientId: a.clientId, scopes: [], expiresAt: a.expiresAt, resource: this.mcpUrl };
  }

  async revokeToken(client: OAuthClientInformationFull, { token }: { token: string }) {
    const saved = store.loadRemote(), h = hash(token), grantId = this.access.get(h)?.grantId;
    if (!saved) return;
    saved.grants = saved.grants.filter(g => g.clientId !== client.client_id || (g.id !== grantId && !g.refresh.includes(h)));
    store.saveRemote(saved);
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
function signInPage(res: Response, id: string, { client, params }: Pending, error = '') {
  const nonce = randomBytes(16).toString('base64'), to = new URL(params.redirectUri);
  res.status(error ? 401 : 200).set({
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
    // Browsers also apply form-action to the redirect that follows, so the agent's address has to be in it.
    'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self' ${to.origin}; base-uri 'none'; frame-ancestors 'none'`,
  }).type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect an agent to Open Mayday</title><style nonce="${nonce}">${STYLE}</style>
<main><h1>Connect an agent to Open Mayday</h1>
<p>An app that calls itself <strong>${esc((client.client_name ?? 'unknown').slice(0, 80))}</strong> wants to raise and cancel alerts for you. You will be sent to <strong>${esc(to.host)}</strong> next.</p>
<p>Only go on if you started this yourself just now and you know that address.</p>
<form method="post" action="/signin"><input type="hidden" name="id" value="${esc(id)}">
<label>Your sign-in code<input name="code" type="password" autocomplete="off" required autofocus></label>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}<div class="actions"><button class="go">Connect</button></div></form></main></html>`);
}

/** The relay over the network, for agents that run somewhere else. HTTPS is left to a proxy or tunnel on the same machine. */
export function remoteApp(url: string) {
  const base = new URL(url);
  if (base.protocol !== 'https:' && !isLocal(base)) throw new Error('The address must start with https://');
  if (base.pathname !== '/' || base.search || base.hash) throw new Error('Give only the address, for example https://mayday.example.com');
  const mcpUrl = new URL('/mcp', base);
  const login = new OwnerLogin(mcpUrl);
  const app = createMcpExpressApp({ allowedHosts: [base.hostname, '127.0.0.1', 'localhost'] });
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.use(mcpAuthRouter({
    provider: login, issuerUrl: base, resourceServerUrl: mcpUrl, resourceName: 'Open Mayday',
    // By default an agent would be signed out after 30 days, and nobody would notice until it mattered.
    clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
  }));
  app.post('/signin', rateLimit({ windowMs: 15 * MINUTE, limit: 20, legacyHeaders: false }), express.urlencoded({ extended: false, limit: '5kb' }), (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    login.signIn(String(b.id ?? ''), String(b.code ?? ''), res);
  });
  // Only refused requests count, so this can never hold up a real alert from a signed-in agent.
  app.post('/mcp', rateLimit({ windowMs: 15 * MINUTE, limit: 300, legacyHeaders: false, skipSuccessfulRequests: true }),
    requireBearerAuth({ verifier: login, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) }), async (req, res) => {
      const server = createServer(undefined, { remote: true });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });
  app.all('/mcp', (_req, res) => { res.status(405).set('allow', 'POST').json({ error: 'Use POST' }); });
  app.use((e: { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(e);
    const bad = e.status !== undefined && e.status >= 400 && e.status < 500;
    res.status(bad ? e.status! : 500).json({ error: bad ? 'That request could not be read' : 'Something went wrong' });
  });
  return { app, mcpUrl };
}

export function serveRemote(url: string, port: number) {
  if (!store.loadRemote()) throw new Error('Make a sign-in code first: open-mayday new-code');
  const { app, mcpUrl } = remoteApp(url);
  return new Promise<{ server: Server; mcpUrl: URL }>((ok, fail) => {
    const server = app.listen(port, '127.0.0.1', (e?: Error) => (e ? fail(e) : ok({ server, mcpUrl })));
  });
}
