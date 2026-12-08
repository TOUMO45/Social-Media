import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oauthHeader } from '../src/providers/x.js';
import { buildFacets } from '../src/providers/bluesky.js';
import { escapeLittleText } from '../src/providers/linkedin.js';
import { zonedToUtc, nextQueueSlot } from '../src/time.js';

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
