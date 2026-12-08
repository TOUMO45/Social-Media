import { createHmac, randomBytes } from 'node:crypto';
import { request, ProviderError } from './http.js';

const DEFAULT = 'https://api.x.com';
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** OAuth 1.0a HMAC-SHA1 header (user context). JSON bodies are not part of the signature. */
export function oauthHeader(method, url, creds, nonce = randomBytes(16).toString('hex'), ts = Math.floor(Date.now() / 1000)) {
  const u = new URL(url);
  const oauth = {
    oauth_consumer_key: creds.apiKey, oauth_nonce: nonce, oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(ts), oauth_token: creds.accessToken, oauth_version: '1.0',
  };
  const params = [...Object.entries(oauth), ...u.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  const base = [method.toUpperCase(), enc(u.origin + u.pathname), enc(params.map(([k, v]) => `${k}=${v}`).join('&'))].join('&');
  const sig = createHmac('sha1', `${enc(creds.apiSecret)}&${enc(creds.accessSecret)}`).update(base).digest('base64');
  return 'OAuth ' + Object.entries({ ...oauth, oauth_signature: sig }).map(([k, v]) => `${enc(k)}="${enc(v)}"`).join(', ');
}

const call = (creds, method, path, opts = {}) => {
  const url = `${creds.baseUrl || DEFAULT}${path}`;
  return request(url, { method, ...opts, headers: { ...(opts.headers || {}), authorization: oauthHeader(method, url, creds) } });
};

export default {
  id: 'x', name: 'X (Twitter)', color: '#111111',
  // X counts URLs as 23 chars and some scripts double; this is an approximation of twitter-text.
  limit: 280, countText: (s) => [...s.replace(/https?:\/\/\S+/g, 'x'.repeat(23))].reduce((n, ch) => n + (ch.codePointAt(0) > 0x10ff ? 2 : 1), 0),
  media: { max: 0, types: [], maxBytes: 0, required: false },
  metricsSupported: true,
  costNote: 'X bills pay-per-use for each post and each read. Metrics refresh at most every 6 hours.',
  fields: [
    { key: 'apiKey', label: 'API key (consumer key)', secret: true },
    { key: 'apiSecret', label: 'API key secret', secret: true },
    { key: 'accessToken', label: 'Access token', secret: true },
    { key: 'accessSecret', label: 'Access token secret', secret: true, help: 'App must be set to Read and write before you generate the access token.' },
  ],
  async connect(creds) {
    for (const k of ['apiKey', 'apiSecret', 'accessToken', 'accessSecret']) if (!creds[k]) throw new ProviderError('All four X keys are required');
    const r = await call(creds, 'GET', '/2/users/me?user.fields=public_metrics,profile_image_url');
    const u = r.data;
    return { handle: `@${u.username}`, display_name: u.name, avatar: u.profile_image_url || null, external_id: u.id,
      followers: u.public_metrics?.followers_count ?? null, credentials: { ...creds, username: u.username } };
  },
  async publish({ creds, text }) {
    const r = await call(creds, 'POST', '/2/tweets', { json: { text } });
    return { remote_id: r.data.id, remote_url: `https://x.com/${creds.username}/status/${r.data.id}` };
  },
  async metrics({ creds, remoteIds }) {
    const posts = {};
    for (let i = 0; i < remoteIds.length; i += 100) {
      const r = await call(creds, 'GET', `/2/tweets?ids=${remoteIds.slice(i, i + 100).join(',')}&tweet.fields=public_metrics`);
      for (const t of r.data || []) posts[t.id] = { likes: t.public_metrics.like_count, reposts: t.public_metrics.retweet_count + (t.public_metrics.quote_count || 0), replies: t.public_metrics.reply_count, views: t.public_metrics.impression_count ?? null };
    }
    const me = await call(creds, 'GET', '/2/users/me?user.fields=public_metrics');
    return { posts, followers: me.data?.public_metrics?.followers_count ?? null };
  },
};
