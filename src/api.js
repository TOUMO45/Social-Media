import { writeFileSync, createReadStream, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { router, HttpError, readJson, readBody, send, parseCookies } from './web.js';
import { hashPassword, verifyPassword, encrypt, newToken, sha256, newId } from './crypto.js';
import { providers, planned, publicInfo, validateFor } from './providers/index.js';
import { assertSafeBaseUrl } from './providers/http.js';
import { nowIso } from './db.js';
import { config } from './config.js';
import { nextQueueSlot, isValidTz, localParts } from './time.js';
import { rewrite } from './ai.js';
import { createHash } from 'node:crypto';
import { readProfile, cleanProfile, analyze, trends, strategy } from './growth.js';
import { registerPro } from './pro-api.js';

export const ROLES = ['viewer', 'contributor', 'editor', 'admin', 'owner'];
const rank = (r) => ROLES.indexOf(r);

const SESSION_DAYS = 30;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const DEFAULT_SLOTS = [[1, 540], [1, 1020], [2, 600], [3, 540], [3, 1020], [4, 600], [5, 540], [5, 960]];

export function createApi(db, scheduler) {
  const r = router();
  const q = (sql) => db.prepare(sql);
  const loginAttempts = new Map(); // ip -> {n, until}
  const aiUse = new Map(); // user -> timestamps (last hour); AI calls cost money
  function aiBudget(uid, max = Number(process.env.AI_CALLS_PER_HOUR || 40)) {
    const now = Date.now(); const arr = (aiUse.get(uid) || []).filter((t) => now - t < 3600e3);
    if (arr.length >= max) throw new HttpError(429, `AI limit reached (${max} per hour). Try again later.`);
    arr.push(now); aiUse.set(uid, arr);
  }
  setInterval(() => { const now = Date.now(); for (const [k, v] of loginAttempts) if (v.until < now) loginAttempts.delete(k); }, 10 * 60e3).unref();

  // ---------- helpers ----------
  const sessionCookie = (token, maxAge) => `mc_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.publicUrl.startsWith('https') ? '; Secure' : ''}`;
  function userFrom(req) {
    const tok = parseCookies(req).mc_session;
    if (!tok) return null;
    const s = q(`SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).get(sha256(tok), nowIso());
    return s || null;
  }
  const auth = (ctx) => { if (!ctx.user) throw new HttpError(401, 'Sign in required'); };
  /** Brand the user is a member of, with at least `min` role. Non-members get 404 (no existence leak). */
  function brand(ctx, id, min = 'viewer') {
    const b = q('SELECT b.*, m.role FROM brands b JOIN brand_members m ON m.brand_id=b.id WHERE b.id=? AND m.user_id=?').get(id, ctx.user.id);
    if (!b) throw new HttpError(404, 'Brand not found');
    if (rank(b.role) < rank(min)) throw new HttpError(403, `Your role (${b.role}) can't do this. It needs ${min} or higher.`);
    return b;
  }
  function ownedPost(ctx, id, min = 'viewer') {
    const p = q('SELECT p.* FROM posts p JOIN brand_members m ON m.brand_id=p.brand_id WHERE p.id=? AND m.user_id=?').get(id, ctx.user.id);
    if (!p) throw new HttpError(404, 'Post not found');
    p.brand = brand(ctx, p.brand_id, min);
    return p;
  }
  function memberAccount(ctx, id, min) {
    const a = q('SELECT a.* FROM accounts a JOIN brand_members m ON m.brand_id=a.brand_id WHERE a.id=? AND m.user_id=?').get(id, ctx.user.id);
    if (!a) throw new HttpError(404, 'Account not found');
    brand(ctx, a.brand_id, min);
    return a;
  }
  const accountView = (a) => ({ id: a.id, network: a.network, handle: a.handle, display_name: a.display_name, avatar: a.avatar, status: a.status, last_error: a.last_error, followers: a.followers, created_at: a.created_at, sandbox: !!a.sandbox, auth_type: a.auth_type || 'token', token_expires_at: a.token_expires_at });
  function postView(p) {
    const targets = q(`SELECT t.*, a.network, a.handle, a.avatar FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.post_id=?`).all(p.id);
    return { ...p, media_ids: JSON.parse(p.media_ids), media: mediaRows(JSON.parse(p.media_ids)), targets: targets.map((t) => ({
      id: t.id, account_id: t.account_id, network: t.network, handle: t.handle, avatar: t.avatar, body_override: t.body_override, status: t.status,
      remote_url: t.remote_url, error: t.error, attempts: t.attempts, next_attempt_at: t.next_attempt_at, published_at: t.published_at,
      likes: t.likes, reposts: t.reposts, replies: t.replies, views: t.views, metrics_at: t.metrics_at })) };
  }
  function mediaRows(ids) {
    if (!ids.length) return [];
    const rows = q(`SELECT id, filename, mime, size, alt FROM media WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    return ids.map((id) => rows.find((m) => m.id === id)).filter(Boolean);
  }
  const log = (b, u, kind, detail) => q('INSERT INTO activity(brand_id,user_id,user_name,kind,detail) VALUES(?,?,?,?,?)').run(b, u?.id || u || null, u?.name || null, kind, detail);

  function validateDraft(b, body) {
    const text = String(body.body ?? '');
    const mediaIds = Array.isArray(body.media_ids) ? body.media_ids.map(String).slice(0, 10) : [];
    const media = mediaIds.length ? q(`SELECT * FROM media WHERE brand_id=? AND id IN (${mediaIds.map(() => '?').join(',')})`).all(b.id, ...mediaIds) : [];
    if (media.length !== new Set(mediaIds).size) throw new HttpError(400, 'Unknown media');
    const mediaList = mediaIds.map((id) => media.find((m) => m.id === id));
    const targets = Array.isArray(body.targets) ? body.targets : [];
    const errors = []; const clean = [];
    for (const t of targets) {
      const a = q('SELECT * FROM accounts WHERE id=? AND brand_id=?').get(String(t.account_id), b.id);
      if (!a) throw new HttpError(400, 'Unknown account');
      const p = providers[a.network];
      const override = t.body_override != null && String(t.body_override).trim() !== '' ? String(t.body_override) : null;
      let limit; try { limit = JSON.parse(a.limit_json || 'null'); } catch { limit = null; }
      errors.push(...validateFor(p, override ?? text, mediaList, limit).map((m) => ({ account_id: a.id, message: m })));
      clean.push({ account_id: a.id, body_override: override });
    }
    if (text.length > 70000) throw new HttpError(400, 'Post too long');
    return { text, mediaIds, targets: clean, errors };
  }

  // ---------- auth ----------
  r.post('/api/auth/signup', async (ctx) => {
    const { email, name, password, invite } = await readJson(ctx.req);
    const inv = invite ? validInvite(String(invite)) : null;
    if (!config.allowSignup && !inv && q('SELECT COUNT(*) n FROM users').get().n > 0) throw new HttpError(403, 'Sign-up is closed on this server. Ask a team admin for an invite link.');
    if (!EMAIL_RE.test(String(email || ''))) throw new HttpError(400, 'Enter a valid email');
    if (String(password || '').length < 10) throw new HttpError(400, 'Password must be at least 10 characters');
    const em = String(email).toLowerCase().trim();
    if (q('SELECT 1 FROM users WHERE email=?').get(em)) throw new HttpError(409, 'An account with this email already exists');
    const uid = newId(); const bid = newId();
    q('INSERT INTO users(id,email,name,pw_hash) VALUES(?,?,?,?)').run(uid, em, String(name || em.split('@')[0]).slice(0, 80), hashPassword(String(password)));
    if (inv) acceptInvite(inv, uid);
    else {
      q('INSERT INTO brands(id,user_id,name,tz) VALUES(?,?,?,?)').run(bid, uid, 'My brand', 'UTC');
      q(`INSERT INTO brand_members(brand_id,user_id,role) VALUES(?,?,'owner')`).run(bid, uid);
      for (const [wd, m] of DEFAULT_SLOTS) q('INSERT INTO queue_slots(id,brand_id,weekday,minute_of_day) VALUES(?,?,?,?)').run(newId(), bid, wd, m);
    }
    return startSession(ctx, uid);
  });
  function startSession(ctx, uid) {
    const tok = newToken();
    q('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(sha256(tok), uid, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString());
    q('DELETE FROM sessions WHERE expires_at<?').run(nowIso());
    ctx.headers['set-cookie'] = sessionCookie(tok, SESSION_DAYS * 86400);
    return { ok: true };
  }
  r.post('/api/auth/login', async (ctx) => {
    const ip = (config.trustProxy && String(ctx.req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || ctx.req.socket.remoteAddress;
    const la = loginAttempts.get(ip);
    if (la && la.n >= 10 && la.until > Date.now()) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
    const { email, password } = await readJson(ctx.req);
    const u = q('SELECT * FROM users WHERE email=?').get(String(email || '').toLowerCase().trim());
    const ok = u ? verifyPassword(String(password || ''), u.pw_hash) : (hashPassword('x'), false); // constant-ish time
    if (!ok) {
      loginAttempts.set(ip, { n: (la && la.until > Date.now() ? la.n : 0) + 1, until: Date.now() + 15 * 60e3 });
      throw new HttpError(401, 'Wrong email or password');
    }
    loginAttempts.delete(ip);
    return startSession(ctx, u.id);
  });
  r.post('/api/auth/logout', async (ctx) => {
    const tok = parseCookies(ctx.req).mc_session;
    if (tok) q('DELETE FROM sessions WHERE token_hash=?').run(sha256(tok));
    ctx.headers['set-cookie'] = sessionCookie('', 0);
    return { ok: true };
  });
  r.get('/api/me', async (ctx) => {
    auth(ctx);
    return { user: ctx.user, brands: q('SELECT b.*, m.role FROM brands b JOIN brand_members m ON m.brand_id=b.id WHERE m.user_id=? ORDER BY b.created_at').all(ctx.user.id),
      features: { ai: !!config.anthropicKey, sandbox: !!config.mockUrl, publicUrl: config.publicUrl } };
  });
  r.get('/api/networks', async () => ({ networks: Object.values(providers).map((p) => ({ ...publicInfo(p),
    oauth: p.oauth ? { live: p.oauth.env.every((k) => process.env[k]), env: p.oauth.env, redirectUri: `${config.publicUrl}/api/oauth/${p.id}/callback`, scopes: p.oauth.scopes } : null })), planned, roles: ROLES }));

  // ---------- brands ----------
  r.post('/api/brands', async (ctx) => {
    auth(ctx);
    const { name, color, tz } = await readJson(ctx.req);
    if (!String(name || '').trim()) throw new HttpError(400, 'Name required');
    const id = newId();
    q('INSERT INTO brands(id,user_id,name,color,tz) VALUES(?,?,?,?,?)').run(id, ctx.user.id, String(name).slice(0, 60), /^#[0-9a-f]{6}$/i.test(color) ? color : '#6d5efc', isValidTz(tz) ? tz : 'UTC');
    q(`INSERT INTO brand_members(brand_id,user_id,role) VALUES(?,?,'owner')`).run(id, ctx.user.id);
    for (const [wd, m] of DEFAULT_SLOTS) q('INSERT INTO queue_slots(id,brand_id,weekday,minute_of_day) VALUES(?,?,?,?)').run(newId(), id, wd, m);
    return { ...q('SELECT * FROM brands WHERE id=?').get(id), role: 'owner' };
  });
  r.patch('/api/brands/:bid', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'admin');
    const { name, color, tz } = await readJson(ctx.req);
    q('UPDATE brands SET name=?, color=?, tz=? WHERE id=?').run(name ? String(name).slice(0, 60) : b.name, /^#[0-9a-f]{6}$/i.test(color || '') ? color : b.color, tz && isValidTz(tz) ? tz : b.tz, b.id);
    return { ...q('SELECT * FROM brands WHERE id=?').get(b.id), role: b.role };
  });
  r.delete('/api/brands/:bid', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'owner');
    if (q('SELECT COUNT(*) n FROM brand_members WHERE user_id=?').get(ctx.user.id).n <= 1) throw new HttpError(400, 'You need at least one brand');
    q('DELETE FROM brands WHERE id=?').run(b.id);
    return { ok: true };
  });

  // ---------- accounts ----------
  r.get('/api/brands/:bid/accounts', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    return q('SELECT * FROM accounts WHERE brand_id=? ORDER BY created_at').all(b.id).map(accountView);
  });
  r.post('/api/brands/:bid/accounts', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'admin');
    const { network, credentials = {}, sandbox } = await readJson(ctx.req);
    const p = providers[network];
    if (!p) throw new HttpError(400, 'Unsupported network');
    const creds = {};
    for (const f of p.fields) if (credentials[f.key] != null) creds[f.key] = String(credentials[f.key]).trim();
    if (sandbox) {
      if (!config.mockUrl) throw new HttpError(400, 'Sandbox is not enabled on this server');
      const base = await assertSafeBaseUrl(`${config.mockUrl}/${network === 'facebook' || network === 'instagram' ? 'graph' : network}`);
      if (network === 'mastodon') creds.instance = base; else creds.baseUrl = base;
    }
    let info;
    try { info = await p.connect(creds); } catch (e) { throw new HttpError(400, `Could not connect ${p.name}: ${e.message}`); }
    return saveAccount(ctx, b, p, info, !!sandbox, 'token');
  });
  function saveAccount(ctx, b, p, info, sandbox, authType) {
    const network = p.id;
    const existing = q('SELECT id FROM accounts WHERE brand_id=? AND network=? AND external_id=?').get(b.id, network, String(info.external_id));
    const id = existing?.id || newId();
    const limitJson = info.credentials.limit ? JSON.stringify(info.credentials.limit) : null;
    if (existing) {
      q(`UPDATE accounts SET handle=?, display_name=?, avatar=?, credentials_enc=?, status='active', last_error=NULL, followers=?, limit_json=?, auth_type=?, token_expires_at=? WHERE id=?`)
        .run(info.handle, info.display_name, info.avatar, encrypt(info.credentials), info.followers, limitJson, authType, info.credentials.expiresAt || null, id);
    } else {
      q(`INSERT INTO accounts(id,brand_id,network,handle,display_name,avatar,external_id,credentials_enc,followers,sandbox,limit_json,auth_type,token_expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, b.id, network, info.handle, info.display_name, info.avatar, String(info.external_id), encrypt(info.credentials), info.followers, sandbox ? 1 : 0, limitJson, authType, info.credentials.expiresAt || null);
    }
    if (info.followers != null) q(`INSERT INTO follower_history(account_id, day, followers) VALUES(?,?,?) ON CONFLICT(account_id,day) DO UPDATE SET followers=excluded.followers`).run(id, nowIso().slice(0, 10), info.followers);
    log(b.id, ctx.user, 'account', `Connected ${p.name} ${info.handle}${sandbox ? ' (sandbox)' : ''}`);
    return accountView(q('SELECT * FROM accounts WHERE id=?').get(id));
  }
  r.delete('/api/accounts/:id', async (ctx) => {
    auth(ctx);
    const a = memberAccount(ctx, ctx.params.id, 'admin');
    const affected = q(`SELECT DISTINCT post_id FROM post_targets WHERE account_id=?`).all(a.id).map((x) => x.post_id);
    q('DELETE FROM accounts WHERE id=?').run(a.id);
    for (const pid of affected) { const st = q('SELECT status FROM posts WHERE id=?').get(pid)?.status; if (['publishing', 'partial', 'failed', 'published'].includes(st)) scheduler.refreshPostStatus(pid); }
    log(a.brand_id, ctx.user, 'account', `Disconnected ${a.network} ${a.handle}`);
    return { ok: true };
  });

  // ---------- media ----------
  const SNIFF = [['image/jpeg', [0xff, 0xd8, 0xff]], ['image/png', [0x89, 0x50, 0x4e, 0x47]], ['image/gif', [0x47, 0x49, 0x46, 0x38]]];
  function sniff(buf) {
    for (const [mime, sig] of SNIFF) if (sig.every((b, i) => buf[i] === b)) return mime;
    if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
    if (buf.subarray(4, 8).toString() === 'ftyp' && /^(isom|iso[2-6]|mp41|mp42|avc1|M4V |mmp4|dash|MSNV)$/.test(buf.subarray(8, 12).toString('latin1'))) return 'video/mp4';
    return null;
  }
  r.post('/api/brands/:bid/media', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'contributor');
    const buf = await readBody(ctx.req, config.maxUploadBytes);
    const mime = sniff(buf);
    if (!mime) throw new HttpError(415, 'Only JPEG, PNG, GIF, WebP images and MP4 video are supported');
    const id = newToken(18);
    const filename = String(ctx.req.headers['x-filename'] || 'upload').replace(/[^\w.\- ]/g, '_').slice(0, 100);
    writeFileSync(join(config.mediaDir, id), buf);
    q('INSERT INTO media(id,brand_id,filename,mime,size) VALUES(?,?,?,?,?)').run(id, b.id, filename, mime, buf.length);
    return q('SELECT id, filename, mime, size, alt FROM media WHERE id=?').get(id);
  });
  r.get('/api/brands/:bid/media', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    return q('SELECT id, filename, mime, size, alt, created_at FROM media WHERE brand_id=? ORDER BY created_at DESC LIMIT 200').all(b.id);
  });
  r.patch('/api/media/:id', async (ctx) => {
    auth(ctx);
    const m = q('SELECT md.* FROM media md JOIN brand_members bm ON bm.brand_id=md.brand_id WHERE md.id=? AND bm.user_id=?').get(ctx.params.id, ctx.user.id);
    if (!m) throw new HttpError(404, 'Not found');
    brand(ctx, m.brand_id, 'contributor');
    const { alt } = await readJson(ctx.req);
    q('UPDATE media SET alt=? WHERE id=?').run(String(alt || '').slice(0, 1000), m.id);
    return { ok: true };
  });
  r.delete('/api/media/:id', async (ctx) => {
    auth(ctx);
    const m = q('SELECT md.* FROM media md JOIN brand_members bm ON bm.brand_id=md.brand_id WHERE md.id=? AND bm.user_id=?').get(ctx.params.id, ctx.user.id);
    if (!m) throw new HttpError(404, 'Not found');
    brand(ctx, m.brand_id, 'editor');
    const inUse = q(`SELECT COUNT(*) n FROM posts WHERE brand_id=? AND status IN ('scheduled','publishing','pending_approval','draft') AND media_ids LIKE ?`).get(m.brand_id, `%"${m.id}"%`).n;
    if (inUse) throw new HttpError(409, `This file is used by ${inUse} draft or upcoming post(s). Remove it from them first.`);
    q('DELETE FROM media WHERE id=?').run(m.id);
    try { unlinkSync(join(config.mediaDir, m.id)); } catch { /* gone */ }
    return { ok: true };
  });
  // Media bytes. /m/:id is public by unguessable id because Instagram must fetch images by URL.
  const streamMedia = (ctx, m) => {
    ctx.res.writeHead(200, { 'content-type': m.mime, 'content-length': m.size, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' });
    createReadStream(join(config.mediaDir, m.id)).pipe(ctx.res);
    return undefined;
  };
  r.get('/m/:id', async (ctx) => {
    const m = q('SELECT * FROM media WHERE id=?').get(ctx.params.id);
    if (!m) throw new HttpError(404, 'Not found');
    return streamMedia(ctx, m);
  });

  // ---------- posts ----------
  r.post('/api/brands/:bid/validate', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const { errors } = validateDraft(b, await readJson(ctx.req));
    return { errors };
  });
  function savePost(ctx, b, body, existing, opts = {}) {
    // Re-read synchronously: the publisher may have started this post while the request body was uploading.
    if (existing) {
      const cur = q('SELECT status FROM posts WHERE id=?').get(existing.id);
      if (!cur || cur.status !== existing.status) throw new HttpError(409, 'This post changed while you were editing (it may be publishing). Reload and try again.');
    }
    const { text, mediaIds, targets, errors } = validateDraft(b, body);
    let action = body.action || 'draft';
    if (!['draft', 'schedule', 'now', 'queue'].includes(action)) throw new HttpError(400, 'Unknown action');
    // Contributors can't publish: anything but a draft goes to an editor for approval.
    const needsApproval = rank(b.role) < rank('editor') && action !== 'draft' && !opts.approving;
    if (needsApproval && !targets.length) throw new HttpError(400, 'Pick at least one account');
    if (needsApproval && errors.length) throw new HttpError(422, 'Fix the highlighted problems first', { errors });
    let status = 'draft'; let at = null;
    if (needsApproval) {
      status = 'pending_approval';
      if (action === 'schedule') { const d = new Date(body.scheduled_at); if (isNaN(d)) throw new HttpError(400, 'Pick a date and time'); at = d.toISOString(); }
    } else if (action !== 'draft') {
      if (!targets.length) throw new HttpError(400, 'Pick at least one account');
      if (errors.length) throw new HttpError(422, 'Fix the highlighted problems first', { errors });
      if (action === 'now') at = nowIso();
      if (action === 'schedule') {
        const d = new Date(body.scheduled_at);
        if (isNaN(d)) throw new HttpError(400, 'Pick a date and time');
        if (d.getTime() < Date.now() - 60000) throw new HttpError(400, 'That time is in the past');
        at = d.toISOString();
      }
      if (action === 'queue') {
        const slots = q('SELECT weekday, minute_of_day FROM queue_slots WHERE brand_id=?').all(b.id);
        const taken = new Set(q(`SELECT scheduled_at FROM posts WHERE brand_id=? AND status IN ('scheduled') AND scheduled_at>?`).all(b.id, nowIso()).map((r) => r.scheduled_at));
        const t = nextQueueSlot(slots, b.tz, taken);
        if (!t) throw new HttpError(400, 'Your queue has no free time slots. Add slots in Settings.');
        at = t.toISOString();
      }
      status = 'scheduled';
    } else if (body.scheduled_at) {
      const d = new Date(body.scheduled_at); if (!isNaN(d)) at = d.toISOString();
    }
    const id = existing?.id || newId();
    db.exec('BEGIN');
    try {
      if (existing) {
        q('UPDATE posts SET body=?, media_ids=?, status=?, scheduled_at=?, updated_at=?, requested_action=?, reviewed_by=? WHERE id=?').run(text, JSON.stringify(mediaIds), status, at, nowIso(), needsApproval ? action : null, opts.approving ? ctx.user.id : null, id);
        q('DELETE FROM post_targets WHERE post_id=?').run(id);
      } else {
        q('INSERT INTO posts(id,brand_id,body,media_ids,status,scheduled_at,created_by,requested_action) VALUES(?,?,?,?,?,?,?,?)').run(id, b.id, text, JSON.stringify(mediaIds), status, at, ctx.user.id, needsApproval ? action : null);
      }
      for (const t of targets) q('INSERT INTO post_targets(id,post_id,account_id,body_override) VALUES(?,?,?,?)').run(newId(), id, t.account_id, t.body_override);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    log(b.id, ctx.user, needsApproval ? 'approval' : 'post', needsApproval ? `Submitted a post for approval (${action})` : `${opts.approving ? 'Approved' : existing ? 'Updated' : 'Created'} post (${action === 'now' ? 'publish now' : `${status}${at ? ` for ${at.slice(0, 16).replace('T', ' ')} UTC` : ''}`})`);
    if (action === 'now') setImmediate(() => scheduler.tick());
    return postView(q('SELECT * FROM posts WHERE id=?').get(id));
  }
  r.post('/api/brands/:bid/posts', async (ctx) => { auth(ctx); const b = brand(ctx, ctx.params.bid, 'contributor'); return savePost(ctx, b, await readJson(ctx.req)); });
  r.get('/api/brands/:bid/posts', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const u = new URL(ctx.req.url, 'http://x');
    const from = u.searchParams.get('from'); const to = u.searchParams.get('to'); const status = u.searchParams.get('status');
    let sql = 'SELECT * FROM posts WHERE brand_id=?'; const args = [b.id];
    if (from) { sql += ' AND COALESCE(scheduled_at, created_at)>=?'; args.push(from); }
    if (to) { sql += ' AND COALESCE(scheduled_at, created_at)<?'; args.push(to); }
    if (status) { sql += ` AND status IN (${status.split(',').map(() => '?').join(',')})`; args.push(...status.split(',')); }
    sql += ' ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 500';
    return q(sql).all(...args).map(postView);
  });
  r.get('/api/posts/:id', async (ctx) => { auth(ctx); return postView(ownedPost(ctx, ctx.params.id)); });
  r.put('/api/posts/:id', async (ctx) => {
    auth(ctx); const p = ownedPost(ctx, ctx.params.id, 'contributor');
    if (!['draft', 'scheduled', 'failed', 'pending_approval'].includes(p.status)) throw new HttpError(409, `A ${p.status} post can't be edited. Duplicate it instead.`);
    if (rank(p.brand.role) < rank('editor') && (p.created_by !== ctx.user.id || !['draft', 'pending_approval'].includes(p.status))) throw new HttpError(403, 'Contributors can only edit their own drafts and posts waiting for approval');
    return savePost(ctx, p.brand, await readJson(ctx.req), p);
  });
  r.post('/api/posts/:id/approve', async (ctx) => {
    auth(ctx); const p = ownedPost(ctx, ctx.params.id, 'editor');
    if (p.status !== 'pending_approval') throw new HttpError(409, 'This post is not waiting for approval');
    const targets = q('SELECT account_id, body_override FROM post_targets WHERE post_id=?').all(p.id);
    let action = p.requested_action || 'queue';
    if (action === 'schedule' && Date.parse(p.scheduled_at) < Date.now()) action = 'now'; // approved late: publish right away
    return savePost(ctx, p.brand, { body: p.body, media_ids: JSON.parse(p.media_ids), targets, action, scheduled_at: p.scheduled_at }, p, { approving: true });
  });
  r.post('/api/posts/:id/reject', async (ctx) => {
    auth(ctx); const p = ownedPost(ctx, ctx.params.id, 'editor');
    if (p.status !== 'pending_approval') throw new HttpError(409, 'This post is not waiting for approval');
    const { note } = await readJson(ctx.req);
    const n = q(`UPDATE posts SET status='draft', review_note=?, reviewed_by=?, updated_at=? WHERE id=? AND status='pending_approval'`).run(String(note || '').slice(0, 1000) || null, ctx.user.id, nowIso(), p.id).changes;
    if (!n) throw new HttpError(409, 'This post is no longer waiting for approval');
    log(p.brand_id, ctx.user, 'approval', `Sent a post back to draft${note ? `: ${String(note).slice(0, 200)}` : ''}`);
    return postView(q('SELECT * FROM posts WHERE id=?').get(p.id));
  });
  r.patch('/api/posts/:id/reschedule', async (ctx) => {
    auth(ctx); const p = ownedPost(ctx, ctx.params.id, 'editor');
    if (!['draft', 'scheduled'].includes(p.status)) throw new HttpError(409, 'Only drafts and scheduled posts can be moved');
    const d = new Date((await readJson(ctx.req)).scheduled_at);
    if (isNaN(d) || d.getTime() < Date.now() - 60000) throw new HttpError(400, 'Pick a future time');
    const n = q(`UPDATE posts SET scheduled_at=?, updated_at=? WHERE id=? AND status IN ('draft','scheduled')`).run(d.toISOString(), nowIso(), p.id).changes;
    if (!n) throw new HttpError(409, 'This post started publishing and can no longer be moved');
    return postView(q('SELECT * FROM posts WHERE id=?').get(p.id));
  });
  r.delete('/api/posts/:id', async (ctx) => {
    auth(ctx); const p = ownedPost(ctx, ctx.params.id, 'contributor');
    if (rank(p.brand.role) < rank('editor') && (p.created_by !== ctx.user.id || !['draft', 'pending_approval'].includes(p.status))) throw new HttpError(403, 'Contributors can only delete their own drafts');
    if (p.status === 'publishing') throw new HttpError(409, 'This post is being published right now');
    q('DELETE FROM posts WHERE id=?').run(p.id);
    return { ok: true, note: ['published', 'partial'].includes(p.status) ? 'Removed from Metricook only. Delete it on each network if needed.' : undefined };
  });
  r.post('/api/posts/:id/retry', async (ctx) => {
    auth(ctx); const p = ownedPost(ctx, ctx.params.id, 'editor');
    const n = q(`UPDATE post_targets SET status='pending', error=NULL, next_attempt_at=NULL, attempts=0 WHERE post_id=? AND status='failed'`).run(p.id).changes;
    if (!n) throw new HttpError(400, 'Nothing to retry');
    q(`UPDATE posts SET status='publishing', updated_at=? WHERE id=?`).run(nowIso(), p.id);
    setImmediate(() => scheduler.tick());
    return postView(q('SELECT * FROM posts WHERE id=?').get(p.id));
  });
  r.post('/api/posts/:id/duplicate', async (ctx) => {
    auth(ctx); const p = ownedPost(ctx, ctx.params.id, 'contributor');
    const id = newId();
    q('INSERT INTO posts(id,brand_id,body,media_ids,status,created_by) VALUES(?,?,?,?,?,?)').run(id, p.brand_id, p.body, p.media_ids, 'draft', ctx.user.id);
    for (const t of q('SELECT account_id, body_override FROM post_targets WHERE post_id=?').all(p.id)) q('INSERT INTO post_targets(id,post_id,account_id,body_override) VALUES(?,?,?,?)').run(newId(), id, t.account_id, t.body_override);
    return postView(q('SELECT * FROM posts WHERE id=?').get(id));
  });

  // ---------- queue ----------
  r.get('/api/brands/:bid/queue', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const slots = q('SELECT weekday, minute_of_day FROM queue_slots WHERE brand_id=? ORDER BY weekday, minute_of_day').all(b.id);
    const taken = new Set(q(`SELECT scheduled_at FROM posts WHERE brand_id=? AND status='scheduled' AND scheduled_at>?`).all(b.id, nowIso()).map((r) => r.scheduled_at));
    return { slots, tz: b.tz, next: nextQueueSlot(slots, b.tz, taken)?.toISOString() || null };
  });
  r.put('/api/brands/:bid/queue', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'admin');
    const { slots } = await readJson(ctx.req);
    if (!Array.isArray(slots) || slots.length > 200) throw new HttpError(400, 'Invalid slots');
    db.exec('BEGIN');
    q('DELETE FROM queue_slots WHERE brand_id=?').run(b.id);
    for (const s of slots) {
      const wd = Number(s.weekday); const m = Number(s.minute_of_day);
      if (Number.isInteger(wd) && wd >= 0 && wd <= 6 && Number.isInteger(m) && m >= 0 && m < 1440) q('INSERT OR IGNORE INTO queue_slots(id,brand_id,weekday,minute_of_day) VALUES(?,?,?,?)').run(newId(), b.id, wd, m);
    }
    db.exec('COMMIT');
    return { ok: true };
  });

  // ---------- analytics ----------
  r.get('/api/brands/:bid/analytics', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const days = Math.min(365, Math.max(1, Number(new URL(ctx.req.url, 'http://x').searchParams.get('days')) || 30));
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const rows = q(`SELECT t.*, a.network, a.handle, p.body, p.id post_id FROM post_targets t JOIN accounts a ON a.id=t.account_id JOIN posts p ON p.id=t.post_id
      WHERE a.brand_id=? AND t.status='published' AND t.published_at>=?`).all(b.id, since);
    const eng = (t) => (t.likes || 0) + (t.reposts || 0) + (t.replies || 0);
    const byNetwork = {};
    for (const t of rows) {
      const n = (byNetwork[t.network] ||= { network: t.network, posts: 0, likes: 0, reposts: 0, replies: 0, views: 0, engagement: 0 });
      n.posts++; n.likes += t.likes || 0; n.reposts += t.reposts || 0; n.replies += t.replies || 0; n.views += t.views || 0; n.engagement += eng(t);
    }
    // Best time to post: average engagement by local weekday x hour.
    const heat = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ n: 0, e: 0 })));
    for (const t of rows) { const lp = localParts(new Date(t.published_at), b.tz); const c = heat[lp.wd][lp.h]; c.n++; c.e += eng(t); }
    const heatmap = heat.map((row) => row.map((c) => (c.n ? +(c.e / c.n).toFixed(2) : null)));
    const best = [];
    // Only slots that earned engagement can be a "best time"; all-zero data has no best slot yet.
    heatmap.forEach((row, wd) => row.forEach((v, h) => { if (v > 0) best.push({ weekday: wd, hour: h, avg: v, posts: heat[wd][h].n }); }));
    best.sort((a, b2) => b2.avg - a.avg);
    const accounts = q('SELECT id, network, handle, followers FROM accounts WHERE brand_id=?').all(b.id).map((a) => ({
      ...a, history: q('SELECT day, followers FROM follower_history WHERE account_id=? AND day>=? ORDER BY day').all(a.id, since.slice(0, 10)),
    }));
    const daily = {};
    for (const t of rows) { const d = t.published_at.slice(0, 10); (daily[d] ||= { day: d, posts: 0, engagement: 0 }); daily[d].posts++; daily[d].engagement += eng(t); }
    return {
      days, tz: b.tz,
      totals: { posts: rows.length, engagement: rows.reduce((s, t) => s + eng(t), 0), likes: rows.reduce((s, t) => s + (t.likes || 0), 0), views: rows.reduce((s, t) => s + (t.views || 0), 0), followers: accounts.reduce((s, a) => s + (a.followers || 0), 0) },
      previous: (() => { const prev = q(`SELECT t.likes, t.reposts, t.replies, t.views FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE a.brand_id=? AND t.status='published' AND t.published_at>=? AND t.published_at<?`).all(b.id, new Date(Date.now() - 2 * days * 864e5).toISOString(), since);
        return { posts: prev.length, engagement: prev.reduce((s, t) => s + eng(t), 0), likes: prev.reduce((s, t) => s + (t.likes || 0), 0), views: prev.reduce((s, t) => s + (t.views || 0), 0) }; })(),
      brand: { name: b.name, color: b.color },
      byNetwork: Object.values(byNetwork), accounts, daily: Object.values(daily).sort((a, b2) => a.day.localeCompare(b2.day)),
      top: rows.sort((a, b2) => eng(b2) - eng(a)).slice(0, 10).map((t) => ({ post_id: t.post_id, network: t.network, handle: t.handle, body: t.body_override || t.body, likes: t.likes, reposts: t.reposts, replies: t.replies, views: t.views, url: t.remote_url, published_at: t.published_at })),
      heatmap, bestTimes: best.slice(0, 5),
    };
  });
  r.post('/api/brands/:bid/metrics/refresh', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'editor');
    const ids = q('SELECT id FROM accounts WHERE brand_id=?').all(b.id).map((a) => a.id);
    return { results: await scheduler.refreshMetrics({ accountIds: ids }) };
  });
  r.get('/api/brands/:bid/export.csv', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const rows = q(`SELECT p.id, p.status, p.scheduled_at, t.published_at, a.network, a.handle, COALESCE(t.body_override, p.body) body, t.status target_status, t.remote_url, t.likes, t.reposts, t.replies, t.views, t.error
      FROM posts p JOIN post_targets t ON t.post_id=p.id JOIN accounts a ON a.id=t.account_id WHERE p.brand_id=? ORDER BY COALESCE(p.scheduled_at,p.created_at) DESC`).all(b.id);
    const cols = ['id', 'status', 'scheduled_at', 'published_at', 'network', 'handle', 'body', 'target_status', 'remote_url', 'likes', 'reposts', 'replies', 'views', 'error'];
    // Prefix formula-like cells to prevent CSV injection in spreadsheet apps.
    const cell = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    const csv = [cols.join(','), ...rows.map((r2) => cols.map((c) => cell(r2[c])).join(','))].join('\r\n');
    send(ctx.res, 200, csv, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="metricook-${b.name.replace(/[^\w-]/g, '_')}.csv"` });
  });
  r.get('/api/brands/:bid/activity', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    return q('SELECT kind, detail, at, user_name FROM activity WHERE brand_id=? ORDER BY id DESC LIMIT 50').all(b.id);
  });

  // ---------- AI ----------
  r.post('/api/ai/rewrite', async (ctx) => {
    auth(ctx);
    if (!q(`SELECT 1 FROM brand_members WHERE user_id=? AND role!='viewer'`).get(ctx.user.id)) throw new HttpError(403, 'Viewers cannot use AI tools');
    aiBudget(ctx.user.id);
    const { text, network, tone } = await readJson(ctx.req);
    if (!String(text || '').trim()) throw new HttpError(400, 'Write something first');
    try { return await rewrite({ text: String(text).slice(0, 10000), network, tone: String(tone || '').slice(0, 100) || undefined }); }
    catch (e) { throw new HttpError(502, e.message); }
  });

  // ---------- AI growth strategist ----------
  r.get('/api/brands/:bid/growth/profile', async (ctx) => { auth(ctx); const b = brand(ctx, ctx.params.bid); return readProfile(b); });
  r.put('/api/brands/:bid/growth/profile', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'editor');
    const prof = cleanProfile(await readJson(ctx.req));
    q('UPDATE brands SET profile_json=? WHERE id=?').run(JSON.stringify(prof), b.id);
    return prof;
  });
  r.get('/api/brands/:bid/growth/analysis', async (ctx) => { auth(ctx); const b = brand(ctx, ctx.params.bid); return analyze(db, b); });
  r.get('/api/brands/:bid/growth/trends', async (ctx) => { auth(ctx); const b = brand(ctx, ctx.params.bid); return trends(readProfile(b)); });
  r.post('/api/brands/:bid/growth/strategy', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'contributor');
    aiBudget(ctx.user.id, Number(process.env.STRATEGY_RUNS_PER_HOUR || 6));
    const prof = readProfile(b);
    const nets = q(`SELECT DISTINCT network FROM accounts WHERE brand_id=? AND status='active'`).all(b.id).map((a) => a.network);
    const [perf, trend] = [analyze(db, b), await trends(prof)];
    let out;
    try { out = await strategy({ prof, perf, trend, networks: nets, brandTz: b.tz }); } catch (e) { throw new HttpError(502, e.message); }
    const run = { ...out, generatedAt: nowIso(), basedOn: { posts: perf.posts, measured: perf.measured, confidence: perf.confidence, trends: trend.items.length, relevantTrends: trend.relevant.length, sandboxTrends: trend.sandbox, sources: trend.sources } };
    q('INSERT INTO strategy_runs(id,brand_id,created_by,source,output_json) VALUES(?,?,?,?,?)').run(newId(), b.id, ctx.user.id, out.source, JSON.stringify(run));
    log(b.id, ctx.user, 'growth', `Generated a growth plan (${out.source}, ${out.ideas.length} ideas)`);
    return run;
  });
  r.get('/api/brands/:bid/growth/strategy/latest', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const row = q('SELECT output_json FROM strategy_runs WHERE brand_id=? ORDER BY created_at DESC LIMIT 1').get(b.id);
    return row ? JSON.parse(row.output_json) : null;
  });
  r.get('/api/brands/:bid/home', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const now = nowIso(); const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
    const accounts = q('SELECT * FROM accounts WHERE brand_id=?').all(b.id).map(accountView);
    const count = (sql, ...a) => q(sql).get(...a).n;
    return {
      accounts,
      upcoming: q(`SELECT * FROM posts WHERE brand_id=? AND status='scheduled' AND scheduled_at>=? ORDER BY scheduled_at LIMIT 5`).all(b.id, now).map(postView),
      stats: {
        scheduled: count(`SELECT COUNT(*) n FROM posts WHERE brand_id=? AND status='scheduled'`, b.id),
        publishedWeek: count(`SELECT COUNT(*) n FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE a.brand_id=? AND t.status='published' AND t.published_at>=?`, b.id, weekAgo),
        engagementWeek: q(`SELECT COALESCE(SUM(COALESCE(likes,0)+COALESCE(reposts,0)+COALESCE(replies,0)),0) n FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE a.brand_id=? AND t.status='published' AND t.published_at>=?`).get(b.id, weekAgo).n,
        followers: accounts.reduce((s, a) => s + (a.followers || 0), 0),
      },
      attention: {
        failed: count(`SELECT COUNT(*) n FROM posts WHERE brand_id=? AND status IN ('failed','partial') AND updated_at>=?`, b.id, weekAgo),
        approvals: count(`SELECT COUNT(*) n FROM posts WHERE brand_id=? AND status='pending_approval'`, b.id),
        accountErrors: accounts.filter((a) => a.status !== 'active').length,
        expiring: accounts.filter((a) => a.token_expires_at && !['x', 'youtube', 'tiktok'].includes(a.network) && Date.parse(a.token_expires_at) - Date.now() < 7 * 864e5).length,
      },
      profileSet: !!readProfile(b).niche,
    };
  });

  r.get('/api/sandbox-demo', async (ctx) => {
    auth(ctx);
    if (!config.mockUrl) throw new HttpError(404, 'Sandbox disabled');
    return (await fetch(`${config.mockUrl}/__mock/demo`)).json();
  });
  // ---------- team ----------
  const INVITE_DAYS = 7;
  function validInvite(token) {
    const inv = q('SELECT * FROM invites WHERE token_hash=?').get(sha256(token));
    if (!inv || inv.accepted_at || inv.expires_at < nowIso()) throw new HttpError(400, 'This invite link is invalid or has expired');
    return inv;
  }
  function acceptInvite(inv, uid) {
    const cur = q('SELECT role FROM brand_members WHERE brand_id=? AND user_id=?').get(inv.brand_id, uid);
    if (!cur) q('INSERT INTO brand_members(brand_id,user_id,role) VALUES(?,?,?)').run(inv.brand_id, uid, inv.role);
    else if (rank(inv.role) > rank(cur.role)) q('UPDATE brand_members SET role=? WHERE brand_id=? AND user_id=?').run(inv.role, inv.brand_id, uid);
    q('UPDATE invites SET accepted_by=?, accepted_at=? WHERE id=?').run(uid, nowIso(), inv.id);
    const u = q('SELECT id, name FROM users WHERE id=?').get(uid);
    log(inv.brand_id, u, 'team', `${u.name} joined as ${inv.role}`);
  }
  r.get('/api/brands/:bid/members', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const members = q('SELECT u.id, u.name, u.email, m.role, m.created_at FROM brand_members m JOIN users u ON u.id=m.user_id WHERE m.brand_id=? ORDER BY m.created_at').all(b.id);
    const invites = rank(b.role) >= rank('admin') ? q('SELECT id, role, email, expires_at, created_at FROM invites WHERE brand_id=? AND accepted_at IS NULL AND expires_at>? ORDER BY created_at DESC').all(b.id, nowIso()) : [];
    return { members, invites, myRole: b.role };
  });
  r.post('/api/brands/:bid/invites', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'admin');
    const { role, email } = await readJson(ctx.req);
    if (!ROLES.includes(role) || role === 'owner') throw new HttpError(400, 'Pick a role: admin, editor, contributor or viewer');
    if (role === 'admin' && b.role !== 'owner') throw new HttpError(403, 'Only the owner can invite admins');
    if (email && !EMAIL_RE.test(String(email))) throw new HttpError(400, 'Enter a valid email');
    const token = newToken(24);
    q('INSERT INTO invites(id,token_hash,brand_id,role,email,created_by,expires_at) VALUES(?,?,?,?,?,?,?)').run(newId(), sha256(token), b.id, role, email ? String(email).toLowerCase() : null, ctx.user.id, new Date(Date.now() + INVITE_DAYS * 864e5).toISOString());
    log(b.id, ctx.user, 'team', `Created an invite link for ${email || 'a new member'} as ${role}`);
    return { link: `${config.publicUrl}/#/invite/${token}`, role, expires_in_days: INVITE_DAYS };
  });
  r.delete('/api/brands/:bid/invites/:id', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'admin');
    q('DELETE FROM invites WHERE id=? AND brand_id=?').run(ctx.params.id, b.id);
    return { ok: true };
  });
  r.get('/api/invites/:token', async (ctx) => {
    const inv = validInvite(ctx.params.token);
    const b = q('SELECT name FROM brands WHERE id=?').get(inv.brand_id);
    return { brand: b.name, role: inv.role, email: inv.email };
  });
  r.post('/api/invites/:token/accept', async (ctx) => {
    auth(ctx);
    const inv = validInvite(ctx.params.token);
    acceptInvite(inv, ctx.user.id);
    return { ok: true, brand_id: inv.brand_id };
  });
  r.patch('/api/brands/:bid/members/:uid', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'admin');
    const { role } = await readJson(ctx.req);
    if (!ROLES.includes(role)) throw new HttpError(400, 'Unknown role');
    const target = q('SELECT role FROM brand_members WHERE brand_id=? AND user_id=?').get(b.id, ctx.params.uid);
    if (!target) throw new HttpError(404, 'Member not found');
    if (ctx.params.uid === ctx.user.id) throw new HttpError(400, "You can't change your own role");
    if (b.role !== 'owner' && (rank(target.role) >= rank('admin') || rank(role) >= rank('admin'))) throw new HttpError(403, 'Only the owner can change admins or make someone admin or owner');
    if (target.role === 'owner' && role !== 'owner' && q(`SELECT COUNT(*) n FROM brand_members WHERE brand_id=? AND role='owner'`).get(b.id).n <= 1) throw new HttpError(400, 'A brand needs at least one owner');
    q('UPDATE brand_members SET role=? WHERE brand_id=? AND user_id=?').run(role, b.id, ctx.params.uid);
    log(b.id, ctx.user, 'team', `Changed a member's role to ${role}`);
    return { ok: true };
  });
  r.delete('/api/brands/:bid/members/:uid', async (ctx) => {
    auth(ctx);
    const self = ctx.params.uid === ctx.user.id;
    const b = brand(ctx, ctx.params.bid, self ? 'viewer' : 'admin');
    const target = q('SELECT role FROM brand_members WHERE brand_id=? AND user_id=?').get(b.id, ctx.params.uid);
    if (!target) throw new HttpError(404, 'Member not found');
    if (!self && b.role !== 'owner' && rank(target.role) >= rank('admin')) throw new HttpError(403, 'Only the owner can remove admins');
    if (target.role === 'owner' && q(`SELECT COUNT(*) n FROM brand_members WHERE brand_id=? AND role='owner'`).get(b.id).n <= 1) throw new HttpError(400, 'A brand needs at least one owner');
    q('DELETE FROM brand_members WHERE brand_id=? AND user_id=?').run(b.id, ctx.params.uid);
    log(b.id, ctx.user, 'team', self ? 'Left the brand' : 'Removed a member');
    return { ok: true };
  });

  // ---------- OAuth "Log in with X / LinkedIn" ----------
  const SANDBOX_CLIENT = { clientId: 'demo-client', clientSecret: 'demo-client-secret' };
  const sandboxBase = (network) => `${config.mockUrl}/${network}`;
  const redirectUri = (network) => `${config.publicUrl}/api/oauth/${network}/callback`;
  r.get('/api/brands/:bid/oauth/:network/start', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'admin');
    const p = providers[ctx.params.network];
    if (!p?.oauth) throw new HttpError(400, 'This network has no login flow yet');
    const sandbox = new URL(ctx.req.url, 'http://x').searchParams.get('sandbox') === '1';
    if (sandbox && !config.mockUrl) throw new HttpError(400, 'Sandbox is not enabled on this server');
    if (!sandbox && !p.oauth.env.every((k) => process.env[k])) throw new HttpError(400, `Set ${p.oauth.env.join(' and ')} on the server first (see the setup guide).`);
    const client = sandbox ? SANDBOX_CLIENT : { clientId: process.env[p.oauth.env[0]] };
    const state = newToken(24); const verifier = newToken(48);
    q('DELETE FROM oauth_states WHERE expires_at<?').run(nowIso());
    q('INSERT INTO oauth_states(state_hash,user_id,brand_id,network,verifier,sandbox,expires_at) VALUES(?,?,?,?,?,?,?)').run(sha256(state), ctx.user.id, b.id, p.id, verifier, sandbox ? 1 : 0, new Date(Date.now() + 10 * 60e3).toISOString());
    const params = { response_type: 'code', client_id: client.clientId, redirect_uri: redirectUri(p.id), scope: p.oauth.scopes.join(' '), state };
    if (p.oauth.extraParams) Object.assign(params, p.oauth.extraParams);
    if (p.oauth.pkce) Object.assign(params, { code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    return { url: `${p.oauth.authorizeUrl(sandbox ? sandboxBase(p.id) : null)}?${new URLSearchParams(p.oauth.mapParams ? p.oauth.mapParams(params) : params)}` };
  });
  r.get('/api/oauth/:network/callback', async (ctx) => {
    const back = (msg, ok) => { ctx.res.writeHead(302, { location: `/#/accounts?${ok ? 'connected' : 'error'}=${encodeURIComponent(msg)}` }); ctx.res.end(); };
    const u = new URL(ctx.req.url, 'http://x');
    const p = providers[ctx.params.network];
    try {
      if (!p?.oauth) throw new Error('Unknown network');
      if (u.searchParams.get('error')) throw new Error(u.searchParams.get('error_description') || u.searchParams.get('error'));
      if (!ctx.user) throw new Error('Sign in to Metricook first, then try again');
      const st = q('SELECT * FROM oauth_states WHERE state_hash=?').get(sha256(u.searchParams.get('state') || ''));
      if (!st || st.expires_at < nowIso() || st.user_id !== ctx.user.id || st.network !== p.id) throw new Error('Login link expired or was not started by you. Try again.');
      q('DELETE FROM oauth_states WHERE state_hash=?').run(st.state_hash); // single use
      const b = brand(ctx, st.brand_id, 'admin');
      const base = st.sandbox ? sandboxBase(p.id) : null;
      const client = st.sandbox ? SANDBOX_CLIENT : { clientId: process.env[p.oauth.env[0]], clientSecret: process.env[p.oauth.env[1]] };
      const creds = await p.oauth.exchange({ code: u.searchParams.get('code'), verifier: st.verifier, redirectUri: redirectUri(p.id), client, base });
      const info = await p.connect(creds);
      const a = saveAccount(ctx, b, p, info, !!st.sandbox, 'oauth');
      back(`${p.name} ${a.handle}`, true);
    } catch (e) {
      back(`${p?.name || 'Login'}: ${e.message}`.slice(0, 300), false);
    }
    return undefined;
  });

  r.get('/api/health', async () => ({ ok: true, time: nowIso() }));

  registerPro({ r, q, db, auth, brand, log, aiBudget });
  return { router: r, userFrom };
}
