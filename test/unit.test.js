import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oauthHeader } from '../src/providers/x.js';
import { buildFacets } from '../src/providers/bluesky.js';
import { escapeLittleText } from '../src/providers/linkedin.js';
import { zonedToUtc, nextQueueSlot } from '../src/time.js';
import { relevance, rulesStrategy } from '../src/growth.js';

test('X OAuth 1.0a signature matches the official documented example', () => {
  // https://developer.x.com/en/docs/authentication/oauth-1-0a/creating-a-signature
  const url = 'https://api.twitter.com/1.1/statuses/update.json?include_entities=true&status=' + encodeURIComponent('Hello Ladies + Gentlemen, a signed OAuth request!');
  const h = oauthHeader('POST', url, {
    apiKey: 'xvz1evFS4wEEPTGEFPHBog', apiSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
    accessToken: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', accessSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
  }, 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', 1318622958);
  assert.match(h, /oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"/);
});

test('Bluesky facets use UTF-8 byte offsets', () => {
  const text = 'héllo 🚀 #tag https://a.co/x.';
  const f = buildFacets(text);
  const bytes = Buffer.from(text);
  const link = f.find((x) => x.features[0].uri);
  assert.equal(bytes.subarray(link.index.byteStart, link.index.byteEnd).toString(), 'https://a.co/x');
  const tag = f.find((x) => x.features[0].tag);
  assert.equal(bytes.subarray(tag.index.byteStart, tag.index.byteEnd).toString(), '#tag');
});

test('LinkedIn little-text escaping', () => {
  assert.equal(escapeLittleText('Hi (all) #ai @x'), 'Hi \\(all\\) \\#ai \\@x');
});

test('timezone conversion and queue slots across DST', () => {
  assert.equal(zonedToUtc(2026, 6, 1, 9, 0, 'Europe/Paris').toISOString(), '2026-07-01T07:00:00.000Z');
  assert.equal(zonedToUtc(2026, 0, 15, 9, 0, 'Europe/Paris').toISOString(), '2026-01-15T08:00:00.000Z');
  assert.equal(zonedToUtc(2026, 0, 15, 9, 0, 'America/New_York').toISOString(), '2026-01-15T14:00:00.000Z');
  const from = new Date('2026-03-27T12:00:00Z'); // Friday; Paris switches to summer time Sunday 29th
  const slots = [{ weekday: 1, minute_of_day: 540 }];
  assert.equal(nextQueueSlot(slots, 'Europe/Paris', new Set(), from).toISOString(), '2026-03-30T07:00:00.000Z');
  const taken = new Set(['2026-03-30T07:00:00.000Z']);
  assert.equal(nextQueueSlot(slots, 'Europe/Paris', taken, from).toISOString(), '2026-04-06T07:00:00.000Z');
});

test('trend relevance matches whole words, not substrings ("ai" must not match "mountain")', () => {
  const prof = { keywords: ['ai', 'automation', 'marketing', 'social media'], niche: '' };
  const m = (title, context = '') => relevance({ title, context }, prof).matched.sort();
  assert.deepEqual(m('#MountainTVShows', '335 uses in 2 days'), []);
  assert.deepEqual(m('Transitioning from Maintenance Technician to Controls and Automation Engineer'), ['automation']);
  assert.deepEqual(m('"Marketing" Emails'), ['marketing']);
  assert.deepEqual(m('Is your son an open source AI hacker?'), ['ai']);
  assert.deepEqual(m('#AIMarketing tips'), ['ai', 'marketing']);
  assert.deepEqual(m('Automations that save time'), ['automation']);
  assert.deepEqual(m('Social media managers are burning out'), ['social media']);
  assert.deepEqual(m('Socially awkward media training'), []);
  // Brand-style words keep matching as a whole: camelCase splitting only adds words, it never hides one.
  const brands = { keywords: ['linkedin', 'youtube', 'saas'], niche: '' };
  assert.deepEqual(relevance({ title: 'LinkedIn growth tips for YouTube creators', context: '' }, brands).matched.sort(), ['linkedin', 'youtube']);
  assert.deepEqual(relevance({ title: 'SaaS pricing pages', context: '' }, { keywords: [], niche: 'SaaS founders' }).matched, ['saas']);
  assert.deepEqual(relevance({ title: 'Toolstack review', context: '' }, { keywords: [], niche: 'AI tools for small business' }).matched, []);
  assert.deepEqual(relevance({ title: 'Best tools for small teams', context: '' }, { keywords: [], niche: 'AI tools for small business' }).matched.sort(), ['small', 'tools']);
});

test('rules-based drafts do not double the quotes of a quoted trend title', () => {
  const t = { title: '"Marketing" Emails', url: 'https://news.ycombinator.com/item?id=1', sourceName: 'Hacker News', metric: 2, metricLabel: 'points', matched: ['marketing'], rank: 0.9 };
  const plan = rulesStrategy({ prof: { niche: 'marketing', audience: 'founders', keywords: ['marketing'] }, perf: { insights: [], top: [] }, trendPool: [t], nets: ['x'], brandTz: 'UTC' });
  assert.ok(!plan.ideas[0].draft.includes('""'), plan.ideas[0].draft);
});
