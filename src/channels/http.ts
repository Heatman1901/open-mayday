/** Error text never includes the URL or headers, because both can hold secrets. */
export class HttpError extends Error {
  constructor(readonly status: number, service: string) { super(`${service} answered with HTTP ${status}`); }
}

export async function http(service: string, url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) return await res.text();
  } catch {
    throw new Error(`Could not reach ${service}`);
  }
  throw new HttpError(res.status, service);
}

export const postJson = (service: string, url: string, body: unknown, headers: Record<string, string> = {}) =>
  http(service, url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** Tries again on network errors, 429 and 5xx. Any other answer will not change, so it stops. */
export async function retry<T>(fn: () => Promise<T>, waits = [1000, 4000]): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const final = e instanceof HttpError && e.status !== 429 && e.status < 500;
      if (final || i >= waits.length) throw e;
      await new Promise(r => setTimeout(r, waits[i]));
    }
  }
}
