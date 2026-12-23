import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export type Route = (body: unknown) => Promise<unknown> | unknown;
export type LocalPage = { url: string; close(): void };

/**
 * A page only this computer can open. The address holds a random key, and requests with another
 * Host or Origin are refused, so websites in the same browser cannot reach it.
 */
export async function servePage(html: (nonce: string) => string, routes: Record<string, Route>, idleMs = 0): Promise<LocalPage> {
  const key = randomBytes(24).toString('base64url');
  let origin = '';
  let idle: NodeJS.Timeout | undefined;
  const touch = () => { if (idleMs) { clearTimeout(idle); idle = setTimeout(() => close(), idleMs).unref(); } };
  const server = http.createServer((req, res) => {
    const reply = (code: number, body: string, type = 'application/json', extra: Record<string, string> = {}) => {
      res.writeHead(code, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', ...extra });
      res.end(body);
    };
    const badOrigin = req.headers.origin !== undefined && req.headers.origin !== origin;
    if (`http://${req.headers.host}` !== origin || badOrigin || !req.url?.startsWith(`/${key}/`)) return reply(404, '{}');
    touch();
    const path = req.url.slice(key.length + 2);
    if (req.method === 'GET' && path === '') {
      const nonce = randomBytes(16).toString('base64');
      return reply(200, html(nonce), 'text/html', { 'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
    }
    const route = Object.hasOwn(routes, path) ? routes[path] : undefined;
    if (!route || req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return reply(404, '{}');
    let text = '';
    req.setEncoding('utf8');
    req.on('data', d => { text += d; if (text.length > 200_000) req.destroy(); });
    req.on('end', async () => {
      try { reply(200, JSON.stringify(await route(JSON.parse(text || '{}')) ?? {})); }
      catch (e) { reply(400, JSON.stringify({ error: e instanceof Error ? e.message : 'Something went wrong' })); }
    });
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.unref();
  const close = () => { clearTimeout(idle); server.close(); server.closeIdleConnections(); setTimeout(() => server.closeAllConnections(), 1500).unref(); };
  touch();
  return { url: `${origin}/${key}/`, close };
}

export const STYLE = `
:root{color-scheme:light dark;--bg:#f6f5f2;--card:#fff;--ink:#1c1b19;--dim:#5f5b54;--line:#d9d5cc;--go:#1d6b45;--stop:#b3261e;--on:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#161513;--card:#201f1c;--ink:#f0ede6;--dim:#aaa59b;--line:#3b3934;--go:#6fcf9a;--stop:#ff8a80;--on:#161513}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:680px;margin:0 auto;padding:32px 20px 80px}h1{font-size:28px;line-height:1.2;margin:0 0 8px}h2{font-size:18px;margin:0 0 4px}p{margin:0 0 12px}.dim{color:var(--dim)}
section,details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px;margin:16px 0}summary{font-size:18px;font-weight:600;cursor:pointer}
label{display:block;margin:12px 0 0;font-size:14px;font-weight:600}label.check{display:flex;gap:10px;align-items:flex-start;font-weight:400}label.check input{width:auto;margin-top:4px}
input,select{display:block;width:100%;margin-top:4px;padding:10px;font:inherit;font-weight:400;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:6px}
button{font:inherit;font-weight:600;padding:10px 16px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
button.go{background:var(--go);border-color:var(--go);color:var(--on)}button.stop{background:var(--stop);border-color:var(--stop);color:var(--on)}button:disabled{opacity:.6;cursor:default}
:focus-visible{outline:3px solid #4c8dff;outline-offset:2px}.row{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}.item{border-top:1px solid var(--line);margin-top:16px;padding-top:4px}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px}.error{color:var(--stop)}.ok{color:var(--go)}code{overflow-wrap:anywhere}[hidden]{display:none!important}
[aria-invalid]{border-color:var(--stop)}.fielderror{display:block;font-weight:400;margin-top:4px}
@media(max-width:520px){.row{grid-template-columns:1fr}}`;
