import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock, DEMO } from '../mock/server.js';

let mock, app, base, cookie = '', brandId, fakeClaude, claudeCalls = [];
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
async function api(method, path, body, { raw, headers = {} } = {}) {
  const h = { cookie, 'x-metricook': '1', ...headers };
  let payload = body;
  if (body !== undefined && !Buffer.isBuffer(body)) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + path, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  if (raw) return { status: res.status, data };
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return data;
}
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timeout'); };

before(async () => {
  mock = await startMock(0);
  // A fake Anthropic API: returns a plan that deliberately breaks the rules, to prove the server checks it.
  let mode = 'rules';
  fakeClaude = createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const body = JSON.parse(b); claudeCalls.push(body);
    const input = JSON.parse(body.messages[0].content);
    const realUrl = input.trends[0]?.url;
    const plan = { summary: 'Focus on AI for small businesses.', positioning: 'Practical AI marketing voice', pillars: [{ name: 'AI how-tos', why: 'Top posts' }], insights: [{ title: 'Images win', evidence: 'from input' }],
      ideas: [
        { title: 'Ride the AI agents trend', network: 'x', format: 'text', why_now: 'trending', trend_url: realUrl, hook: 'h', draft: 'AI agents are changing small business. Here is how.', hashtags: ['ai'], best_time: 'Tue 9:00', score: 91 },
        { title: 'Too long for X', network: 'x', format: 'text', why_now: '', trend_url: null, hook: '', draft: 'word '.repeat(120), hashtags: [], best_time: '', score: 80 },
        { title: 'Invented trend', network: 'linkedin', format: 'text', why_now: '', trend_url: 'https://made-up.example/fake', hook: '', draft: 'ok', hashtags: [], best_time: '', score: 70 },
        { title: 'Unknown network', network: 'myspace', format: 'text', why_now: '', trend_url: null, hook: '', draft: 'hello', hashtags: [], best_time: '', score: 60 },
      ], next_7_days: [{ day: 'Monday', network: 'x', idea: 0 }, { day: 'Tuesday', network: 'x', idea: 99 }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ content: [{ type: 'text', text: 'Here is the plan:\n' + JSON.stringify(plan) }] }));
  });
  await new Promise((r) => fakeClaude.listen(0, '127.0.0.1', r));
  process.env.MOCK_URL = `http://127.0.0.1:${mock.server.address().port}`;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'mc-'));
  process.env.ANTHROPIC_API_KEY = 'test-key';
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fakeClaude.address().port}`;
  const { createApp } = await import('../src/app.js');
  app = createApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  await api('POST', '/api/auth/signup', { email: 'g@example.com', password: 'growth password 1' });
  brandId = (await api('GET', '/api/me')).brands[0].id;
  for (const n of ['x', 'linkedin', 'bluesky']) await api('POST', `/api/brands/${brandId}/accounts`, { network: n, sandbox: true, credentials: DEMO[n] });
  const accts = await api('GET', `/api/brands/${brandId}/accounts`);
  const img = await api('POST', `/api/brands/${brandId}/media`, PNG, { headers: { 'content-type': 'application/octet-stream' } });
  const bodies = ['How I use AI agents to save 5 hours a week', 'What is your favourite marketing tool?', 'Short one', 'Long thread on AI marketing ' + 'detail '.repeat(70), 'Image post about growth', 'Another question for you?'];
  for (const [i, body] of bodies.entries()) {
    const p = await api('POST', `/api/brands/${brandId}/posts`, { body, media_ids: i % 2 ? [img.id] : [], action: 'now', targets: accts.filter((a) => a.network === 'linkedin' || body.length < 250).map((a) => ({ account_id: a.id })) });
    await waitFor(async () => (await api('GET', `/api/posts/${p.id}`)).status === 'published');
  }
  await api('POST', `/api/brands/${brandId}/metrics/refresh`, {});
});
after(() => { app.server.close(); mock.server.close(); fakeClaude.close(); });

test('growth profile is saved and cleaned', async () => {
  const p = await api('PUT', `/api/brands/${brandId}/growth/profile`, { niche: 'AI marketing for small businesses', audience: 'founders', keywords: 'AI, Marketing ,  ,agents', geo: 'us', sandboxTrends: true });
  assert.deepEqual(p.keywords, ['ai', 'marketing', 'agents']);
  assert.equal(p.geo, 'US', 'invalid geo falls back to US');
});

test('trends: all four sources parsed, ranked by relevance to the niche, labeled sandbox', async () => {
  const t = await api('GET', `/api/brands/${brandId}/growth/trends`);
  assert.ok(t.sandbox);
  assert.deepEqual(t.sources.map((s) => [s.id, s.ok]), [['google', true], ['mastodon', true], ['bluesky', true], ['hn', true]]);
  assert.ok(t.sources.every((s) => s.count > 0));
  assert.ok(t.relevant.length >= 3);
  assert.ok(!t.relevant.some((i) => /football|world cup/i.test(i.title)), 'off-niche trends are not highlighted');
  assert.match(t.relevant[0].title, /ai|marketing|agents/i);
  assert.ok(t.items.every((i) => /^https?:\/\//.test(i.url) && i.sandbox === true));
});

test('analysis uses my real post data', async () => {
  const a = await api('GET', `/api/brands/${brandId}/growth/analysis`);
  assert.ok(a.posts >= 13); assert.ok(a.measured >= 8 && a.measured < a.posts, 'LinkedIn posts have no metrics without review, so they are not counted as measured');
  assert.ok(a.top.length > 0 && a.top[0].eng > 0);
  assert.ok(a.insights.some((i) => i.kind === 'cadence'));
});

test('AI strategy: output is verified (limits, invented trends, unknown networks, bad plan refs)', async () => {
  const s = await api('POST', `/api/brands/${brandId}/growth/strategy`, {});
  assert.equal(s.source, 'claude');
  const sent = JSON.parse(claudeCalls.at(-1).messages[0].content);
  assert.ok(sent.performance.top_posts.length > 0 && sent.trends.length > 0, 'model receives real performance data and trends');
  assert.equal(claudeCalls.at(-1).model, 'claude-sonnet-5-5');
  const byTitle = Object.fromEntries(s.ideas.map((i) => [i.title, i]));
  assert.ok(byTitle['Ride the AI agents trend'].trend?.url, 'real trend link kept');
  assert.ok(byTitle['Too long for X'].trimmed && [...byTitle['Too long for X'].draft].length <= 280, 'over-limit draft trimmed to X limit');
  assert.equal(byTitle['Invented trend'].trend, null); assert.ok(byTitle['Invented trend'].invented_trend_removed);
  assert.ok(['x', 'linkedin', 'bluesky'].includes(byTitle['Unknown network'].network));
  assert.equal(s.next_7_days.length, 1, 'plan entries pointing at missing ideas are dropped');
  assert.equal(s.ideas[0].score, 91, 'sorted by score');
  const latest = await api('GET', `/api/brands/${brandId}/growth/strategy/latest`);
  assert.equal(latest.generatedAt, s.generatedAt);
});

test('home dashboard summarises setup, stats and attention items', async () => {
  const h = await api('GET', `/api/brands/${brandId}/home`);
  assert.equal(h.accounts.length, 3); assert.ok(h.stats.publishedWeek >= 13); assert.ok(h.stats.engagementWeek > 0);
  assert.equal(h.profileSet, true);
});
