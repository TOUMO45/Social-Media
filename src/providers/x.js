import { createHmac, randomBytes } from 'node:crypto';
import { request, refreshError, ProviderError } from './http.js';

const DEFAULT = 'https://api.x.com';
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** OAuth 1.0a HMAC-SHA1 header (user context). JSON and multipart bodies are not part of the signature. */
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

// Two ways to authenticate: OAuth 2.0 user token ("Log in with X", creds.oauth2) or OAuth 1.0a keys (pasted).
const authFor = (creds, method, url) => (creds.oauth2 ? `Bearer ${creds.accessToken}` : oauthHeader(method, url, creds));
const call = (creds, method, path, opts = {}) => {
  const url = `${creds.baseUrl || DEFAULT}${path}`;
  return request(url, { method, ...opts, headers: { ...(opts.headers || {}), authorization: authFor(creds, method, url) } });
};

const clientAuth = (o) => 'Basic ' + Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64');

export default {
  id: 'x', name: 'X (Twitter)', color: '#111111',
  // X counts URLs as 23 chars and some scripts double; this is an approximation of twitter-text.
  limit: 280, countText: (s) => [...s.replace(/https?:\/\/\S+/g, 'x'.repeat(23))].reduce((n, ch) => n + (ch.codePointAt(0) > 0x10ff ? 2 : 1), 0),
  media: { max: 4, types: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'], maxBytes: 5_000_000, required: false },
  metricsSupported: true,
  costNote: 'X bills pay-per-use for each post and each read. Metrics refresh at most every 6 hours.',
  fields: [
    { key: 'apiKey', label: 'API key (consumer key)', secret: true },
    { key: 'apiSecret', label: 'API key secret', secret: true },
    { key: 'accessToken', label: 'Access token', secret: true },
    { key: 'accessSecret', label: 'Access token secret', secret: true, help: 'App must be set to Read and write before you generate the access token.' },
  ],
  oauth: {
    env: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
    scopes: ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access'],
    authorizeUrl: (base) => (base ? `${base}/i/oauth2/authorize` : 'https://x.com/i/oauth2/authorize'),
    tokenUrl: (base) => `${base || DEFAULT}/2/oauth2/token`,
    pkce: true,
    async exchange({ code, verifier, redirectUri, client, base }) {
      const t = await request(this.tokenUrl(base), {
        method: 'POST', headers: { authorization: clientAuth(client), 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, client_id: client.clientId }).toString(),
      });
      return tokenCreds(t, client, base);
    },
  },
  /** Refresh a 2-hour OAuth 2.0 token. X rotates refresh tokens, so the caller must save the result. */
  async refresh(creds) {
    if (!creds.oauth2 || !creds.refreshToken) return null;
    if (creds.expiresAt && Date.parse(creds.expiresAt) - Date.now() > 5 * 60e3) return null;
    const client = { clientId: creds.clientId, clientSecret: creds.clientSecret };
    const t = await request(this.oauth.tokenUrl(creds.baseUrl), {
      method: 'POST', headers: { authorization: clientAuth(client), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: creds.refreshToken, client_id: client.clientId }).toString(),
    }).catch((e) => { throw refreshError('X', e); });
    return { ...creds, ...tokenCreds(t, client, creds.baseUrl) };
  },
  async connect(creds) {
    if (!creds.oauth2) for (const k of ['apiKey', 'apiSecret', 'accessToken', 'accessSecret']) if (!creds[k]) throw new ProviderError('All four X keys are required');
    const r = await call(creds, 'GET', '/2/users/me?user.fields=public_metrics,profile_image_url');
    const u = r.data;
    return { handle: `@${u.username}`, display_name: u.name, avatar: u.profile_image_url || null, external_id: u.id,
      followers: u.public_metrics?.followers_count ?? null, credentials: { ...creds, username: u.username } };
  },
  async publish({ creds, text, media }) {
    const media_ids = [];
    for (const m of media) {
      const fd = new FormData();
      fd.append('media', new Blob([m.bytes], { type: m.mime }), m.filename);
      fd.append('media_category', m.mime === 'image/gif' ? 'tweet_gif' : 'tweet_image');
      const up = await call(creds, 'POST', '/2/media/upload', { body: fd, timeoutMs: 120000 });
      const id = up.data?.id || up.media_id_string;
      if (!id) throw new ProviderError('X did not return a media id');
      if (m.alt) await call(creds, 'POST', '/2/media/metadata', { json: { id, metadata: { alt_text: { text: m.alt.slice(0, 1000) } } } }).catch(() => {});
      media_ids.push(id);
    }
    const body = { text };
    if (media_ids.length) body.media = { media_ids };
    const r = await call(creds, 'POST', '/2/tweets', { json: body });
    return { remote_id: r.data.id, remote_url: `https://x.com/${creds.username}/status/${r.data.id}` };
  },
  inboxSupported: true,
  /** Mentions of the account (X bills reads: callers pass sinceId to fetch only new ones). */
  async inbox({ creds, account, sinceId }) {
    const qs = new URLSearchParams({ max_results: '50', expansions: 'author_id', 'user.fields': 'username,name,profile_image_url', 'tweet.fields': 'created_at,conversation_id,in_reply_to_user_id' });
    if (sinceId) qs.set('since_id', sinceId);
    const r = { data: [], includes: { users: [] } };
    for (let page = 0; page < 5; page++) { // follow next_token so nothing between syncs is skipped
      const pg = await call(creds, 'GET', `/2/users/${encodeURIComponent(account.external_id)}/mentions?${qs}`);
      r.data.push(...(pg.data || [])); r.includes.users.push(...(pg.includes?.users || []));
      if (!pg.meta?.next_token || !sinceId) break;
      qs.set('pagination_token', pg.meta.next_token);
    }
    const users = new Map((r.includes?.users || []).map((u) => [u.id, u]));
    return (r.data || []).filter((t) => t.author_id !== account.external_id).map((t) => {
      const u = users.get(t.author_id) || {};
      return { remote_id: t.id, kind: t.in_reply_to_user_id === account.external_id ? 'reply' : 'mention', author_handle: u.username ? `@${u.username}` : null,
        author_name: u.name || u.username || null, author_avatar: u.profile_image_url || null, text: t.text || '',
        url: u.username ? `https://x.com/${u.username}/status/${t.id}` : null, created_at: t.created_at || new Date().toISOString(), meta: {} };
    });
  },
  async reply({ creds, item, text }) {
    const r = await call(creds, 'POST', '/2/tweets', { json: { text, reply: { in_reply_to_tweet_id: item.remote_id } } });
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

function tokenCreds(t, client, base) {
  if (!t.access_token) throw new ProviderError('X did not return an access token');
  return {
    oauth2: true, accessToken: t.access_token, refreshToken: t.refresh_token || null,
    expiresAt: t.expires_in ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null,
    clientId: client.clientId, clientSecret: client.clientSecret, ...(base ? { baseUrl: base } : {}),
  };
}
