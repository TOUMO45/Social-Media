import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { config } from '../config.js';

export class ProviderError extends Error {
  constructor(message, { status = 0, retryable = false, body } = {}) {
    super(message); this.status = status; this.retryable = retryable; this.body = body;
  }
}

function isPrivate(ip) {
  if (ip.includes(':')) return ip === '::1' || ip === '::' || /^64:ff9b:/i.test(ip) || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || ip.startsWith('::ffff:') && isPrivate(ip.slice(7));
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** SSRF guard for user-supplied base URLs (Mastodon instance, sandbox). */
export async function assertSafeBaseUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new ProviderError('Invalid URL'); }
  let mockOrigin = null; try { mockOrigin = config.mockUrl ? new URL(config.mockUrl).origin : null; } catch { /* no mock */ }
  const allowPrivate = process.env.ALLOW_PRIVATE_HOSTS === '1' || (mockOrigin && u.origin === mockOrigin && !u.username && !u.password);
  if (allowPrivate) return u.origin + u.pathname.replace(/\/$/, '');
  if (u.protocol !== 'https:') throw new ProviderError('URL must use https');
  if (u.username || u.password) throw new ProviderError('URLs with credentials are not allowed');
  const host = u.hostname;
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new ProviderError(`Cannot resolve ${host}`);
  if (addrs.some((a) => isPrivate(a.address))) throw new ProviderError('Private network addresses are not allowed');
  return u.origin + u.pathname.replace(/\/$/, '');
}

/** fetch with timeout, JSON parsing and error classification. */
export async function request(url, { method = 'GET', headers = {}, json, body, timeoutMs = 30000, raw = false, redirect = 'error' } = {}) {
  const h = { 'user-agent': 'Metricook/0.1 (+self-hosted scheduler)', ...headers };
  let payload = body;
  if (json !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(json); }
  let res;
  try {
    res = await fetch(url, { method, headers: h, body: payload, signal: AbortSignal.timeout(timeoutMs), redirect });
  } catch (e) {
    throw new ProviderError(`Network error: ${e.cause?.code || e.name || e.message}`, { retryable: true });
  }
  const text = await res.text();
  let data = text;
  try { data = text ? JSON.parse(text) : {}; } catch { /* non-JSON */ }
  if (!res.ok && !(redirect === 'manual' && res.status >= 300 && res.status < 400)) {
    const msg = typeof data === 'object' ? (data.error?.message || data.error_description || data.detail || data.message || data.description || data.error || data.title || JSON.stringify(data).slice(0, 300)) : String(text).slice(0, 300);
    throw new ProviderError(`HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`, {
      status: res.status, retryable: res.status === 429 || res.status >= 500, body: data,
    });
  }
  return raw ? { data, headers: res.headers, status: res.status } : data;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function graphemeLength(s) {
  let n = 0; for (const _ of new Intl.Segmenter().segment(s)) n++; return n;
}

/** Refresh-token failures: only a rejected grant means "log in again"; network errors and 5xx are retried. */
export function refreshError(name, e) {
  const rejected = e.status === 400 || e.status === 401;
  return new ProviderError(rejected ? `${name} session expired, log in again (${e.message})` : `${name} token refresh failed, will retry (${e.message})`,
    { status: rejected ? 401 : (e.status || 0), retryable: !rejected });
}
