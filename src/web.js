// Tiny HTTP layer: router, JSON/body parsing, cookies, static files, security headers.
import { createReadStream, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';

export class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

export function securityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
}

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed cookie */ } }
  }
  return out;
}

export async function readBody(req, limit) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'Payload too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 1_000_000) {
  if (!String(req.headers['content-type'] || '').includes('application/json')) throw new HttpError(415, 'Expected application/json');
  const buf = await readBody(req, limit);
  try { return buf.length ? JSON.parse(buf.toString('utf8')) : {}; } catch { throw new HttpError(400, 'Invalid JSON'); }
}

export function send(res, status, data, headers = {}) {
  if (res.headersSent) return;
  const isBuf = Buffer.isBuffer(data) || typeof data === 'string';
  res.writeHead(status, { 'content-type': isBuf ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(isBuf ? data : JSON.stringify(data));
}

export function serveStatic(root, req, res) {
  const url = new URL(req.url, 'http://x');
  let p;
  try { p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, ''); } catch { res.writeHead(400); res.end('Bad request'); return true; }
  let file = join(root, p);
  if (!file.startsWith(root)) return false;
  let st; try { st = statSync(file); } catch { st = null; }
  if (!st || st.isDirectory()) { file = join(root, 'index.html'); st = statSync(file); }
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'content-length': st.size, 'cache-control': extname(file) === '.html' ? 'no-cache' : 'public, max-age=300' });
  createReadStream(file).pipe(res);
  return true;
}

export function router() {
  const routes = [];
  const add = (method) => (path, ...handlers) => {
    const keys = []; const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, handlers });
  };
  return {
    get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'),
    match(method, pathname) {
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = pathname.match(r.re);
        if (m) return { handlers: r.handlers, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
      }
      return null;
    },
  };
}
