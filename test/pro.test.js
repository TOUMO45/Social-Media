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
  delete process.env.ALLOW_SIGNUP;
  const { createApp } = await import('../src/app.js');
  app = createApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  owner = client();
  await owner.api('POST', '/api/auth/signup', { email: 'owner@example.com', name: 'Owner', password: 'owner password 123' });
  brandId = (await owner.api('GET', '/api/me')).brands[0].id;
});
after(() => { app.server.close(); mock.server.close(); });
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(2000, 7)]);
const DEMO = async () => (await fetch(process.env.MOCK_URL + '/__mock/demo')).json();

test('Log in with YouTube and TikTok, upload a video to both, metrics come back', async () => {
  const yt = await owner.oauth(brandId, 'youtube');
  assert.match(yt.location, /connected=YouTube/);
  const tt = await owner.oauth(brandId, 'tiktok');
  assert.match(tt.location, /connected=TikTok/);
  const accts = await owner.api('GET', `/api/brands/${brandId}/accounts`);
  const ya = accts.find((a) => a.network === 'youtube'); const ta = accts.find((a) => a.network === 'tiktok');
  assert.equal(ya.handle, '@demochannel'); assert.equal(ta.handle, '@demo_tt');
  // A text-only post is refused: both networks need a video.
  const bad = await owner.api('POST', `/api/brands/${brandId}/posts`, { body: 'no video', media_ids: [], action: 'now', targets: [{ account_id: ya.id }, { account_id: ta.id }] }, { raw: true });
  assert.equal(bad.status, 422); assert.match(JSON.stringify(bad.data), /YouTube: needs at least one/);
  const v = await owner.api('POST', `/api/brands/${brandId}/media`, MP4, { headers: { 'content-type': 'application/octet-stream', 'x-filename': 'clip.mp4' } });
  assert.equal(v.mime, 'video/mp4');
  const p = await owner.api('POST', `/api/brands/${brandId}/posts`, { body: 'My first <short> video\nFull description here #shorts', media_ids: [v.id], action: 'now', targets: [{ account_id: ya.id }, { account_id: ta.id }] });
  await app.scheduler.tick();
  const done = await waitFor(async () => { const x = await owner.api('GET', `/api/posts/${p.id}`); return ['published', 'failed', 'partial'].includes(x.status) && x; });
  assert.equal(done.status, 'published', JSON.stringify(done.targets?.map((t) => t.error)));
  const f = await feed();
  const ytPost = f.find((x) => x.network === 'youtube'); const ttPost = f.find((x) => x.network === 'tiktok');
  assert.match(ytPost.text, /^My first short video\n/); // angle brackets stripped from the title
  assert.equal(ttPost.privacy, 'SELF_ONLY'); // unaudited app: private
  assert.ok(done.targets.find((t) => t.remote_url?.startsWith('https://www.youtube.com/watch?v=')));
  assert.ok(done.targets.find((t) => t.remote_url?.startsWith('https://www.tiktok.com/@demo_tt/video/')));
  const m = await owner.api('POST', `/api/brands/${brandId}/metrics/refresh`);
  for (const r of m.results.filter((x) => [ya.id, ta.id].includes(x.account))) assert.ok(r.ok, r.error);
});

test('Unified inbox: sync mentions/comments from 6 networks, reply, assign, AI suggestions; viewers cannot reply', async () => {
  const demo = await DEMO();
  for (const n of ['bluesky', 'mastodon', 'x', 'facebook', 'instagram']) await owner.api('POST', `/api/brands/${brandId}/accounts`, { network: n, credentials: demo[n], sandbox: true });
  const s = await owner.api('POST', `/api/brands/${brandId}/inbox/sync`);
  for (const r of s.results) assert.ok(r.ok, `${r.network}: ${r.error}`);
  let inbox = await owner.api('GET', `/api/brands/${brandId}/inbox`);
  const nets = new Set(inbox.items.map((i) => i.network));
  for (const n of ['bluesky', 'mastodon', 'x', 'facebook', 'instagram', 'youtube']) assert.ok(nets.has(n), `missing ${n}`);
  assert.ok(!inbox.items.some((i) => /Our own reply|^self$/.test(i.text)), 'own comments are filtered out');
  assert.ok(!inbox.items.some((i) => i.kind === 'like'), 'likes are not messages');
  const masto = inbox.items.find((i) => i.network === 'mastodon');
  assert.equal(masto.text, '@demo Loved this & shared it with my team!\nAny template?'); // HTML stripped, entities decoded
  // Syncing again adds nothing (dedupe by remote id).
  const again = await owner.api('POST', `/api/brands/${brandId}/inbox/sync`);
  assert.equal(again.results.reduce((s2, r) => s2 + r.added, 0), 0);
  // Reply on each network that supports it.
  for (const n of ['bluesky', 'mastodon', 'x', 'facebook', 'instagram', 'youtube']) {
    const it = inbox.items.find((i) => i.network === n);
    const r = await owner.api('POST', `/api/inbox/${it.id}/reply`, { text: `Thanks for the note (${n})!` });
    assert.ok(r.ok);
  }
  const f = await feed();
  assert.ok(f.find((x) => x.network === 'mastodon' && x.text.startsWith('@sam@fosstodon.org Thanks')), 'Mastodon reply mentions the author');
  assert.ok(f.find((x) => x.network === 'facebook' && x.replyTo === '5001_c1'));
  assert.ok(f.find((x) => x.network === 'youtube' && x.replyTo === 'UgzThread1'));
  inbox = await owner.api('GET', `/api/brands/${brandId}/inbox?status=done`);
  assert.equal(inbox.items.length, 6);
  // Assign + mark read; reject assigning to a non-member.
  const open = (await owner.api('GET', `/api/brands/${brandId}/inbox`)).items[0];
  const me = await owner.api('GET', '/api/me');
  await owner.api('PATCH', `/api/inbox/${open.id}`, { assigned_to: me.user?.id || me.id, is_read: true });
  assert.equal((await owner.api('PATCH', `/api/inbox/${open.id}`, { assigned_to: 'nobody' }, { raw: true })).status, 400);
  const sug = await owner.api('POST', `/api/inbox/${open.id}/suggest`);
  assert.equal(sug.suggestions.length, 3);
  // A viewer sees the inbox but cannot reply.
  const inv = await owner.api('POST', `/api/brands/${brandId}/invites`, { role: 'viewer' });
  const viewer = client();
  await viewer.api('POST', '/api/auth/signup', { email: 'v@example.com', name: 'V', password: 'viewer password 123', invite: inv.link.split('/').pop() });
  assert.equal((await viewer.api('GET', `/api/brands/${brandId}/inbox`)).items.length > 0, true);
  assert.equal((await viewer.api('POST', `/api/inbox/${open.id}/reply`, { text: 'hi' }, { raw: true })).status, 403);
  // Another user's brand cannot see this item at all.
  assert.equal((await client().api('PATCH', `/api/inbox/${open.id}`, { status: 'done' }, { raw: true })).status, 401);
});

test('Snippets, RSS import (RSS + Atom, dedupe, new items), link-in-bio page (escaped, unique)', async () => {
  const sn = await owner.api('POST', `/api/brands/${brandId}/snippets`, { name: 'AI tags', body: '#ai #buildinpublic' });
  assert.equal((await owner.api('GET', `/api/brands/${brandId}/snippets`)).length, 1);
  await owner.api('DELETE', `/api/snippets/${sn.id}`);
  const countDrafts = async () => { const r = await owner.api('GET', `/api/brands/${brandId}/posts`); return (Array.isArray(r) ? r : r.posts || []).filter((p) => p.status === 'draft' && p.body.includes('blog.mock')).length; };
  const f1 = await owner.api('POST', `/api/brands/${brandId}/feeds`, { url: `${process.env.MOCK_URL}/rss/blog.xml` });
  assert.equal(f1.title, 'Demo Blog & News'); assert.equal(f1.created, 3);
  assert.equal(await countDrafts(), 3);
  assert.equal((await owner.api('POST', `/api/brands/${brandId}/feeds`, { url: `${process.env.MOCK_URL}/rss/blog.xml` }, { raw: true })).status, 409);
  assert.equal((await owner.api('POST', `/api/feeds/${f1.id}/check`)).created, 0);
  await fetch(`${process.env.MOCK_URL}/__mock/rss/add`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Brand new', link: 'https://blog.mock/p/new' }) });
  assert.equal((await owner.api('POST', `/api/feeds/${f1.id}/check`)).created, 1);
  const f2 = await owner.api('POST', `/api/brands/${brandId}/feeds`, { url: `${process.env.MOCK_URL}/rss/atom.xml` });
  assert.equal(f2.created, 1);
  assert.equal((await owner.api('POST', `/api/brands/${brandId}/feeds`, { url: 'javascript:alert(1)' }, { raw: true })).status, 400);
  assert.equal((await owner.api('POST', `/api/brands/${brandId}/feeds`, { url: 'https://127.0.0.1/rss' }, { raw: true })).status, 400);
  // Link in bio
  const bio = await owner.api('PUT', `/api/brands/${brandId}/bio`, { slug: 'demo-brand', title: 'Demo <script>x</script>', bio: 'Hi "there"', links: [{ label: 'Site', url: 'https://example.com' }], showPosts: true });
  assert.match(bio.url, /\/bio\/demo-brand$/);
  const page = await fetch(`${base}/bio/demo-brand`); const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(html.includes('Demo &lt;script&gt;x&lt;/script&gt;') && !html.includes('<script>x'));
  assert.ok(html.includes('href="https://example.com/"'));
  assert.equal((await owner.api('PUT', `/api/brands/${brandId}/bio`, { slug: 'demo-brand', links: [{ label: 'Bad', url: 'javascript:alert(1)' }] }, { raw: true })).status, 400);
  assert.equal((await fetch(`${base}/bio/nope-nope`)).status, 404);
});

test('Analytics returns the previous period for comparison', async () => {
  const a = await owner.api('GET', `/api/brands/${brandId}/analytics?days=30`);
  assert.ok(a.previous && typeof a.previous.engagement === 'number');
  assert.ok(typeof a.totals.views === 'number');
});

test('Review fixes: feed redirects, SSRF via mock-URL userinfo, posts never stuck after an account is removed, refresh errors', async () => {
  const { assertSafeBaseUrl, refreshError } = await import('../src/providers/http.js');
  const port = new URL(process.env.MOCK_URL).port;
  await assert.rejects(assertSafeBaseUrl(`http://127.0.0.1:${port}@10.0.0.5:8080/x`));
  await assert.rejects(assertSafeBaseUrl('https://user:pw@example.com/'));
  // Feed behind a redirect works, and the redirect target is checked too.
  const f = await owner.api('POST', `/api/brands/${brandId}/feeds`, { url: `${process.env.MOCK_URL}/rss/moved` });
  assert.equal(f.title, 'Atom Demo');
  // Temporary refresh failures are retryable, rejected grants are not.
  assert.equal(refreshError('X', { status: 503, message: 'down' }).retryable, true);
  assert.equal(refreshError('X', { status: 400, message: 'invalid_grant' }).status, 401);
  // A scheduled post whose only account is disconnected ends as failed, not stuck in publishing.
  const demo = await DEMO();
  const acc = await owner.api('POST', `/api/brands/${brandId}/accounts`, { network: 'telegram', credentials: demo.telegram, sandbox: true });
  const p = await owner.api('POST', `/api/brands/${brandId}/posts`, { body: 'Soon', action: 'schedule', scheduled_at: new Date(Date.now() + 1500).toISOString(), targets: [{ account_id: acc.id }] });
  await owner.api('DELETE', `/api/accounts/${acc.id}`);
  await new Promise((r) => setTimeout(r, 1700));
  await app.scheduler.tick();
  assert.equal((await owner.api('GET', `/api/posts/${p.id}`)).status, 'failed');
  await owner.api('DELETE', `/api/posts/${p.id}`); // and it can be deleted
});
