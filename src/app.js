import { createServer } from 'node:http';
import { join } from 'node:path';
import { openDb } from './db.js';
import { createScheduler } from './scheduler.js';
import { createApi } from './api.js';
import { HttpError, send, serveStatic, securityHeaders } from './web.js';
import { renderBio } from './pro-api.js';
import { ROOT, config } from './config.js';

export function createApp({ dbFile } = {}) {
  const db = openDb(dbFile);
  const scheduler = createScheduler(db);
  const { router, userFrom } = createApi(db, scheduler);
  const publicDir = join(ROOT, 'public');

  const server = createServer(async (req, res) => {
    securityHeaders(res);
    const url = new URL(req.url, 'http://x');
    const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/m/');
    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
      const bio = url.pathname.match(/^\/bio\/([a-z0-9][a-z0-9-]{2,39})$/);
      if (bio) {
        const html = renderBio(db, bio[1]);
        res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' });
        return res.end(html || '<!doctype html><title>Not found</title><p>This page does not exist.</p>');
      }
      return serveStatic(publicDir, req, res);
    }
    const ctx = { req, res, headers: {}, params: {} };
    try {
      // CSRF: state-changing API calls must carry a custom header, which a cross-site form or
      // simple request cannot set without a CORS preflight (and we never answer preflights).
      if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-metricook'] !== '1') throw new HttpError(403, 'Missing CSRF header');
      const m = router.match(req.method, url.pathname);
      if (!m) throw new HttpError(404, 'Not found');
      ctx.params = m.params;
      ctx.user = userFrom(req);
      let out;
      for (const h of m.handlers) out = await h(ctx);
      for (const [k, v] of Object.entries(ctx.headers)) res.setHeader(k, v);
      if (out !== undefined && !res.headersSent) send(res, 200, out);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error('[api]', req.method, url.pathname, e);
      send(res, status, { error: status === 500 ? 'Internal error' : e.message, ...(e.extra || {}) });
    }
  });
  return { server, db, scheduler, config };
}
