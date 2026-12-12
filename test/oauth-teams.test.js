import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock } from '../mock/server.js';

let mock, app, base;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

/** Minimal browser-like client: keeps its own cookie. */
function client() {
  const c = { cookie: '' };
  c.api = async (method, path, body, { raw, headers = {} } = {}) => {
    const h = { cookie: c.cookie, 'x-metricook': '1', ...headers };
    let payload = body;
    if (body !== undefined && !Buffer.isBuffer(body)) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' });
    const sc = res.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    if (raw) return { status: res.status, data, location: res.headers.get('location') };
    if (!res.ok) throw Object.assign(new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data)}`), { status: res.status });
    return data;
  };
  /** Follow the OAuth dance like a browser: our start URL → mock consent → our callback. */
  c.oauth = async (brandId, network) => {
    const { url } = await c.api('GET', `/api/brands/${brandId}/oauth/${network}/start?sandbox=1`);
    const consent = await fetch(url, { redirect: 'manual' });
    assert.equal(consent.status, 302, `consent page should redirect back: ${await consent.text()}`);
    const cb = new URL(consent.headers.get('location'));
    const back = await c.api('GET', cb.pathname + cb.search, undefined, { raw: true });
    return { location: decodeURIComponent(back.location), callbackPath: cb.pathname + cb.search };
  };
  return c;
}
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timeout'); };
const feed = async () => (await fetch(process.env.MOCK_URL + '/__mock/feed')).json();

let owner, brandId;
before(async () => {
  mock = await startMock(0);
  process.env.MOCK_URL = `http://127.0.0.1:${mock.server.address().port}`;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'mc-'));
  delete process.env.ALLOW_SIGNUP; // closed: only the first user and invitees
  const { createApp } = await import('../src/app.js');
  app = createApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  process.env.PUBLIC_URL = base; // not read after import; redirect_uri uses config.publicUrl default localhost:3000
  owner = client();
  await owner.api('POST', '/api/auth/signup', { email: 'owner@example.com', name: 'Owner', password: 'owner password 123' });
  brandId = (await owner.api('GET', '/api/me')).brands[0].id;
});
after(() => { app.server.close(); mock.server.close(); });

test('Log in with X (OAuth 2.0 + PKCE), then post with images; token refresh rotates safely', async () => {
  const r = await owner.oauth(brandId, 'x');
  assert.match(r.location, /connected=X \(Twitter\) @demo_x/);
  const acct = (await owner.api('GET', `/api/brands/${brandId}/accounts`)).find((a) => a.network === 'x');
  assert.equal(acct.auth_type, 'oauth'); assert.ok(acct.token_expires_at);
  // Replaying the same callback must fail (state is single-use).
  const replay = await owner.api('GET', r.callbackPath, undefined, { raw: true });
  assert.match(decodeURIComponent(replay.location), /error=.*expired or was not started by you/);
  const m1 = await owner.api('POST', `/api/brands/${brandId}/media`, PNG, { headers: { 'content-type': 'application/octet-stream', 'x-filename': 'a.png' } });
  const m2 = await owner.api('POST', `/api/brands/${brandId}/media`, PNG, { headers: { 'content-type': 'application/octet-stream', 'x-filename': 'b.png' } });
  await owner.api('PATCH', `/api/media/${m1.id}`, { alt: 'A chart' });
  // Two posts published at the same time: both refresh the 60-second token; rotation must not break either.
  const posts = await Promise.all([1, 2].map((i) => owner.api('POST', `/api/brands/${brandId}/posts`, { body: `X with images ${i}`, media_ids: [m1.id, m2.id], action: 'now', targets: [{ account_id: acct.id }] })));
  for (const p of posts) {
    const done = await waitFor(async () => { const x = await owner.api('GET', `/api/posts/${p.id}`); return ['published', 'failed'].includes(x.status) ? x : null; });
    assert.equal(done.status, 'published', done.targets[0].error);
    assert.match(done.targets[0].remote_url, /^https:\/\/x\.com\/demo_x\/status\//);
  }
  const xs = (await feed()).filter((f) => f.network === 'x');
  assert.equal(xs.length, 2); assert.ok(xs.every((f) => f.images === 2));
  const m = await owner.api('POST', `/api/brands/${brandId}/metrics/refresh`, {});
  assert.ok(m.results.every((x) => x.ok), JSON.stringify(m.results));
});

test('Log in with LinkedIn, then post with 1 image and with 3 images', async () => {
  const r = await owner.oauth(brandId, 'linkedin');
  assert.match(r.location, /connected=LinkedIn Demo LinkedIn/);
  const acct = (await owner.api('GET', `/api/brands/${brandId}/accounts`)).find((a) => a.network === 'linkedin');
  assert.equal(acct.auth_type, 'oauth');
  assert.ok(Date.parse(acct.token_expires_at) > Date.now() + 59 * 864e5, '60-day token expiry recorded');
  const ms = [];
  for (let i = 0; i < 3; i++) ms.push((await owner.api('POST', `/api/brands/${brandId}/media`, PNG, { headers: { 'content-type': 'application/octet-stream' } })).id);
  for (const ids of [[ms[0]], ms]) {
    const p = await owner.api('POST', `/api/brands/${brandId}/posts`, { body: `LinkedIn (${ids.length} images) #ai`, media_ids: ids, action: 'now', targets: [{ account_id: acct.id }] });
    const done = await waitFor(async () => { const x = await owner.api('GET', `/api/posts/${p.id}`); return ['published', 'failed'].includes(x.status) ? x : null; });
    assert.equal(done.status, 'published', done.targets[0].error);
  }
  assert.deepEqual((await feed()).filter((f) => f.network === 'linkedin').map((f) => f.images), [1, 3]);
});

test('OAuth callback is refused without the session that started it; closed sign-up blocks strangers', async () => {
  const { url } = await owner.api('GET', `/api/brands/${brandId}/oauth/x/start?sandbox=1`);
  const consent = await fetch(url, { redirect: 'manual' });
  const cb = new URL(consent.headers.get('location'));
  const stranger = client();
  // Sign-up is closed, so the stranger can't even create an account without an invite…
  const s = await stranger.api('POST', '/api/auth/signup', { email: 'stranger@example.com', password: 'stranger password' }, { raw: true });
  assert.equal(s.status, 403);
  // …and an unauthenticated callback is refused.
  const back = await stranger.api('GET', cb.pathname + cb.search, undefined, { raw: true });
  assert.match(decodeURIComponent(back.location), /error=.*Sign in/);
});

test('team roles: invites, viewer, contributor approval flow, editor, admin limits', async () => {
  const invite = async (role, as = owner) => (await as.api('POST', `/api/brands/${brandId}/invites`, { role })).link.split('/#/invite/')[1];
  const join = async (role, email) => { const c = client(); const token = await invite(role); assert.equal((await c.api('GET', `/api/invites/${token}`)).role, role); await c.api('POST', '/api/auth/signup', { email, name: role, password: 'long enough password', invite: token }); return c; };
  const viewer = await join('viewer', 'viewer@example.com');
  const contributor = await join('contributor', 'contrib@example.com');
  const editor = await join('editor', 'editor@example.com');
  const admin = await join('admin', 'admin@example.com');
  const me = await viewer.api('GET', '/api/me');
  assert.equal(me.brands.length, 1, 'invitees join the team brand, no extra brand created');
  assert.equal(me.brands[0].role, 'viewer');
  const accts = await owner.api('GET', `/api/brands/${brandId}/accounts`);
  const x = accts.find((a) => a.network === 'x').id;

  // viewer: read-only
  assert.ok(Array.isArray(await viewer.api('GET', `/api/brands/${brandId}/posts`)));
  assert.equal((await viewer.api('POST', `/api/brands/${brandId}/posts`, { body: 'hi', action: 'draft', targets: [] }, { raw: true })).status, 403);

  // contributor: "publish now" becomes a request for approval; nothing is posted
  const before = (await feed()).length;
  const p = await contributor.api('POST', `/api/brands/${brandId}/posts`, { body: 'Contributor idea', action: 'now', targets: [{ account_id: x }] });
  assert.equal(p.status, 'pending_approval');
  await app.scheduler.tick();
  assert.equal((await feed()).length, before, 'nothing published before approval');
  assert.equal((await contributor.api('POST', `/api/posts/${p.id}/approve`, {}, { raw: true })).status, 403, 'contributor cannot approve');
  assert.equal((await contributor.api('POST', `/api/brands/${brandId}/accounts`, { network: 'x' }, { raw: true })).status, 403, 'contributor cannot connect accounts');
  // editor approves → published
  const ap = await editor.api('POST', `/api/posts/${p.id}/approve`, {});
  assert.notEqual(ap.status, 'pending_approval');
  const done = await waitFor(async () => { const r = await owner.api('GET', `/api/posts/${p.id}`); return r.status === 'published' ? r : null; });
  assert.equal(done.status, 'published');
  // editor rejects another one with a note
  const p2 = await contributor.api('POST', `/api/brands/${brandId}/posts`, { body: 'Second idea', action: 'queue', targets: [{ account_id: x }] });
  const rej = await editor.api('POST', `/api/posts/${p2.id}/reject`, { note: 'Add a link' });
  assert.equal(rej.status, 'draft'); assert.equal(rej.review_note, 'Add a link');
  // contributor cannot edit someone else's post; editor cannot invite; admin cannot invite admins
  const ownerPost = await owner.api('POST', `/api/brands/${brandId}/posts`, { body: 'owner draft', action: 'draft', targets: [] });
  assert.equal((await contributor.api('PUT', `/api/posts/${ownerPost.id}`, { body: 'hijack', action: 'draft', targets: [] }, { raw: true })).status, 403);
  assert.equal((await editor.api('POST', `/api/brands/${brandId}/invites`, { role: 'viewer' }, { raw: true })).status, 403);
  assert.equal((await admin.api('POST', `/api/brands/${brandId}/invites`, { role: 'admin' }, { raw: true })).status, 403);
  assert.ok((await admin.api('POST', `/api/brands/${brandId}/invites`, { role: 'editor' })).link);
  // roles: admin can't promote to admin; owner can; last owner can't be demoted
  const members = (await owner.api('GET', `/api/brands/${brandId}/members`)).members;
  const id = (email) => members.find((m) => m.email === email).id;
  assert.equal((await admin.api('PATCH', `/api/brands/${brandId}/members/${id('editor@example.com')}`, { role: 'admin' }, { raw: true })).status, 403);
  await owner.api('PATCH', `/api/brands/${brandId}/members/${id('viewer@example.com')}`, { role: 'editor' });
  assert.equal((await admin.api('PATCH', `/api/brands/${brandId}/members/${id('owner@example.com')}`, { role: 'viewer' }, { raw: true })).status, 403);
  assert.equal((await owner.api('DELETE', `/api/brands/${brandId}/members/${id('owner@example.com')}`, undefined, { raw: true })).status, 400, 'last owner cannot leave');
  // used invite link can't be reused
  const t = await invite('viewer');
  const a1 = client(); await a1.api('POST', '/api/auth/signup', { email: 'one@example.com', password: 'long enough password', invite: t });
  const a2 = client();
  assert.equal((await a2.api('POST', '/api/auth/signup', { email: 'two@example.com', password: 'long enough password', invite: t }, { raw: true })).status, 400);
  // activity names who did what
  const act = await owner.api('GET', `/api/brands/${brandId}/activity`);
  assert.ok(act.some((a) => a.kind === 'approval' && a.user_name === 'contributor'));
});
