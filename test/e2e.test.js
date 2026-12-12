import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, DEMO } from '../mock/server.js';

let mock, app, base, cookie = '', brandId;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);

async function api(method, path, body, { raw, headers = {}, csrf = true } = {}) {
  const h = { cookie, ...headers };
  if (csrf) h['x-metricook'] = '1';
  let payload = body;
  if (body !== undefined && !Buffer.isBuffer(body)) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + path, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return raw ? { status: res.status, data, headers: res.headers } : (res.ok ? data : Promise.reject(Object.assign(new Error(`${res.status} ${JSON.stringify(data)}`), { status: res.status, data })));
}
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timeout'); };

before(async () => {
  mock = await startMock(0);
  process.env.MOCK_URL = `http://127.0.0.1:${mock.server.address().port}`;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'mc-'));
  process.env.PUBLIC_URL = 'https://metricook.example';
  process.env.ALLOW_SIGNUP = '1';
  const { createApp } = await import('../src/app.js');
  app = createApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => { app.server.close(); mock.server.close(); });

test('auth: signup, me, CSRF and auth required', async () => {
  assert.equal((await api('GET', '/api/me', undefined, { raw: true })).status, 401);
  const bad = await api('POST', '/api/auth/signup', { email: 'a@b.co', password: 'x' }, { raw: true });
  assert.equal(bad.status, 400);
  const noCsrf = await api('POST', '/api/auth/signup', { email: 'lolo@example.com', password: 'correct horse battery' }, { raw: true, csrf: false });
  assert.equal(noCsrf.status, 403);
  await api('POST', '/api/auth/signup', { email: 'lolo@example.com', name: 'Lolo', password: 'correct horse battery' });
  const me = await api('GET', '/api/me');
  assert.equal(me.user.email, 'lolo@example.com');
  brandId = me.brands[0].id;
  assert.ok(me.features.sandbox);
});

test('connect all 7 networks against the sandbox; wrong credentials are rejected', async () => {
  const bad = await api('POST', `/api/brands/${brandId}/accounts`, { network: 'bluesky', sandbox: true, credentials: { identifier: 'x', appPassword: 'my-real-password' } }, { raw: true });
  assert.equal(bad.status, 400);
  const badX = await api('POST', `/api/brands/${brandId}/accounts`, { network: 'x', sandbox: true, credentials: { ...DEMO.x, apiSecret: 'wrong' } }, { raw: true });
  assert.equal(badX.status, 400, 'OAuth1 signature with wrong secret must fail');
  for (const n of Object.keys(DEMO)) {
    const a = await api('POST', `/api/brands/${brandId}/accounts`, { network: n, sandbox: true, credentials: DEMO[n] });
    assert.equal(a.network, n); assert.equal(a.status, 'active'); assert.ok(a.handle);
  }
  const list = await api('GET', `/api/brands/${brandId}/accounts`);
  assert.equal(list.length, 7);
  assert.ok(!JSON.stringify(list).includes('demo-secret'), 'credentials must never be returned');
});

test('validation: per-network limits and media rules', async () => {
  const accts = await api('GET', `/api/brands/${brandId}/accounts`);
  const id = (n) => accts.find((a) => a.network === n).id;
  const long = 'a'.repeat(400);
  const v = await api('POST', `/api/brands/${brandId}/validate`, { body: long, targets: [{ account_id: id('bluesky') }, { account_id: id('mastodon') }, { account_id: id('instagram') }] });
  const msgs = v.errors.map((e) => e.message).join(' | ');
  assert.match(msgs, /Bluesky: 400\/300/); assert.match(msgs, /Instagram: needs at least one image/);
  assert.doesNotMatch(msgs, /Mastodon/);
  const r = await api('POST', `/api/brands/${brandId}/posts`, { body: long, action: 'now', targets: [{ account_id: id('bluesky') }] }, { raw: true });
  assert.equal(r.status, 422);
});

test('publish now to all networks, with images where supported', async () => {
  const accts = await api('GET', `/api/brands/${brandId}/accounts`);
  const png = await api('POST', `/api/brands/${brandId}/media`, PNG, { headers: { 'content-type': 'application/octet-stream', 'x-filename': 'pic.png' } });
  const jpg = await api('POST', `/api/brands/${brandId}/media`, JPG, { headers: { 'content-type': 'application/octet-stream', 'x-filename': 'pic.jpg' } });
  const evil = await api('POST', `/api/brands/${brandId}/media`, Buffer.from('<script>alert(1)</script>'), { raw: true, headers: { 'content-type': 'application/octet-stream' } });
  assert.equal(evil.status, 415);
  const textOnly = ['x', 'linkedin'];
  const withImg = accts.filter((a) => !textOnly.includes(a.network) && a.network !== 'instagram');
  const p1 = await api('POST', `/api/brands/${brandId}/posts`, { body: 'Launch day 🚀 #metricook https://example.com', media_ids: [png.id], action: 'now', targets: withImg.map((a) => ({ account_id: a.id })) });
  const p2 = await api('POST', `/api/brands/${brandId}/posts`, { body: 'Text-only (escaped chars) #tags', action: 'now', targets: accts.filter((a) => textOnly.includes(a.network)).map((a) => ({ account_id: a.id })) });
  const p3 = await api('POST', `/api/brands/${brandId}/posts`, { body: 'Insta carousel', media_ids: [jpg.id, jpg.id], action: 'now', targets: [{ account_id: accts.find((a) => a.network === 'instagram').id }] });
  for (const p of [p1, p2, p3]) {
    const done = await waitFor(async () => { const x = await api('GET', `/api/posts/${p.id}`); return x.status === 'published' || x.status === 'failed' || x.status === 'partial' ? x : null; }, 15000);
    assert.equal(done.status, 'published', JSON.stringify(done.targets.map((t) => [t.network, t.error])));
    for (const t of done.targets) assert.ok(t.remote_url || t.network === 'telegram', `${t.network} should have url`);
  }
  const feed = await (await fetch(process.env.MOCK_URL + '/__mock/feed')).json();
  assert.deepEqual([...new Set(feed.map((f) => f.network))].sort(), ['bluesky', 'facebook', 'instagram', 'linkedin', 'mastodon', 'telegram', 'x']);
  const bsky = feed.find((f) => f.network === 'bluesky');
  assert.equal(bsky.images, 1); assert.equal(bsky.facets, 2, 'link + hashtag facets');
  assert.equal(feed.find((f) => f.network === 'instagram').images, 2);
  assert.match(feed.find((f) => f.network === 'linkedin').text, /\\\(escaped chars\\\) \\#tags/);
  // The activity log says what happened in plain words, not "scheduled for <ISO time>" for a post sent now.
  const act = await api('GET', `/api/brands/${brandId}/activity`);
  assert.ok(act.some((x) => x.detail === 'Created post (publish now)'), JSON.stringify(act.map((x) => x.detail)));
  assert.ok(!act.some((x) => /\d{2}:\d{2}:\d{2}\.\d{3}Z/.test(x.detail)), 'no raw ISO timestamps in activity');
});

test('retry with backoff on 500, permanent failure on 401, manual retry', async () => {
  const accts = await api('GET', `/api/brands/${brandId}/accounts`);
  const m = accts.find((a) => a.network === 'mastodon').id;
  const p = await api('POST', `/api/brands/${brandId}/posts`, { body: 'boom #fail500', action: 'now', targets: [{ account_id: m }] });
  const t = await waitFor(async () => { const x = await api('GET', `/api/posts/${p.id}`); return x.targets[0].status === 'retry' ? x.targets[0] : null; });
  assert.ok(Date.parse(t.next_attempt_at) > Date.now() + 30000, 'backoff scheduled about 1 minute out');
  assert.match(t.error, /500/);
  const p2 = await api('POST', `/api/brands/${brandId}/posts`, { body: 'nope #fail401', action: 'now', targets: [{ account_id: m }] });
  const t2 = await waitFor(async () => { const x = await api('GET', `/api/posts/${p2.id}`); return x.status === 'failed' ? x : null; });
  assert.equal(t2.targets[0].attempts, 1);
  const acct = (await api('GET', `/api/brands/${brandId}/accounts`)).find((a) => a.id === m);
  assert.equal(acct.status, 'error', 'account flagged for reconnect');
  // fix the text and retry via edit
  const fixed = await api('PUT', `/api/posts/${p2.id}`, { body: 'fixed now', action: 'now', targets: [{ account_id: m }] });
  const done = await waitFor(async () => { const x = await api('GET', `/api/posts/${fixed.id}`); return x.status === 'published' ? x : null; });
  assert.equal(done.status, 'published');
  assert.equal((await api('GET', `/api/brands/${brandId}/accounts`)).find((a) => a.id === m).status, 'active');
});

test('scheduling: future post waits, then publishes when due; queue picks a slot', async () => {
  const accts = await api('GET', `/api/brands/${brandId}/accounts`);
  const tg = accts.find((a) => a.network === 'telegram').id;
  const at = new Date(Date.now() + 2000).toISOString();
  const p = await api('POST', `/api/brands/${brandId}/posts`, { body: 'Scheduled hello', action: 'schedule', scheduled_at: at, targets: [{ account_id: tg }] });
  assert.equal(p.status, 'scheduled');
  await app.scheduler.tick();
  assert.equal((await api('GET', `/api/posts/${p.id}`)).status, 'scheduled', 'not before its time');
  await new Promise((r) => setTimeout(r, 2200));
  await app.scheduler.tick();
  assert.equal((await api('GET', `/api/posts/${p.id}`)).status, 'published');
  const past = await api('POST', `/api/brands/${brandId}/posts`, { body: 'x', action: 'schedule', scheduled_at: '2020-01-01T00:00:00Z', targets: [{ account_id: tg }] }, { raw: true });
  assert.equal(past.status, 400);
  const q1 = await api('POST', `/api/brands/${brandId}/posts`, { body: 'queued 1', action: 'queue', targets: [{ account_id: tg }] });
  const q2 = await api('POST', `/api/brands/${brandId}/posts`, { body: 'queued 2', action: 'queue', targets: [{ account_id: tg }] });
  assert.ok(q1.scheduled_at && q2.scheduled_at && q2.scheduled_at > q1.scheduled_at, 'queue fills consecutive slots');
  const moved = await api('PATCH', `/api/posts/${q2.id}/reschedule`, { scheduled_at: new Date(Date.now() + 864e5).toISOString() });
  assert.equal(moved.status, 'scheduled');
  const draft = await api('POST', `/api/brands/${brandId}/posts`, { body: 'idea', action: 'draft', targets: [] });
  assert.equal(draft.status, 'draft');
});

test('analytics: metrics refresh, followers, top posts, best times, CSV', async () => {
  // Before any metrics come back, nothing has engagement: there is no "best time" to claim yet.
  const pre = await api('GET', `/api/brands/${brandId}/analytics?days=30`);
  assert.ok(pre.totals.posts > 0); assert.equal(pre.totals.engagement, 0);
  assert.deepEqual(pre.bestTimes, [], 'slots with zero engagement are not best times');
  const r = await api('POST', `/api/brands/${brandId}/metrics/refresh`, {});
  assert.ok(r.results.every((x) => x.ok), JSON.stringify(r.results));
  const a = await api('GET', `/api/brands/${brandId}/analytics?days=30`);
  assert.ok(a.totals.posts >= 9); assert.ok(a.totals.engagement > 0); assert.ok(a.totals.followers > 0);
  assert.ok(a.top[0].likes > 0); assert.equal(a.heatmap.length, 7); assert.ok(a.bestTimes.length >= 1);
  const csv = await api('GET', `/api/brands/${brandId}/export.csv`);
  assert.match(csv, /^id,status,scheduled_at/);
  assert.match(csv, /Launch day/);
});

test('security: other users cannot see or touch my data', async () => {
  const mine = cookie;
  const posts = await api('GET', `/api/brands/${brandId}/posts`);
  cookie = '';
  await api('POST', '/api/auth/signup', { email: 'attacker@example.com', password: 'another long password' });
  for (const [m, p] of [['GET', `/api/brands/${brandId}/posts`], ['GET', `/api/posts/${posts[0].id}`], ['DELETE', `/api/posts/${posts[0].id}`], ['GET', `/api/brands/${brandId}/analytics`], ['POST', `/api/brands/${brandId}/accounts`]]) {
    const r = await api(m, p, m === 'POST' ? { network: 'x' } : undefined, { raw: true });
    assert.equal(r.status, 404, `${m} ${p}`);
  }
  const other = (await api('GET', '/api/me')).brands[0].id;
  const r = await api('POST', `/api/brands/${other}/posts`, { body: 'hi', action: 'now', targets: [{ account_id: (await (cookie = mine, api('GET', `/api/brands/${brandId}/accounts`)))[0].id }] }, { raw: true });
  // (request sent with my cookie to *my* account but other brand id) -> brand not mine
  assert.equal(r.status, 404);
  cookie = mine;
  const ssrf = await api('POST', `/api/brands/${brandId}/accounts`, { network: 'mastodon', credentials: { instance: 'http://169.254.169.254', accessToken: 'x' } }, { raw: true });
  assert.equal(ssrf.status, 400); assert.match(ssrf.data.error, /https|Private/);
  const logout = await api('POST', '/api/auth/logout', {});
  assert.ok(logout.ok);
  assert.equal((await api('GET', '/api/me', undefined, { raw: true })).status, 401);
});
