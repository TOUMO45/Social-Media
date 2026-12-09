import { request, ProviderError, graphemeLength } from './http.js';

const DEFAULT = 'https://bsky.social';

// createSession is rate limited (about 30 per 5 min, 300 per day per account): reuse the access token.
const sessions = new Map();
async function session(creds) {
  const base = creds.baseUrl || DEFAULT;
  const key = `${base}|${creds.identifier}|${creds.appPassword}`;
  const hit = sessions.get(key);
  if (hit && Date.now() - hit.at < 60 * 60e3) return hit.s;
  const s = await request(`${base}/xrpc/com.atproto.server.createSession`, {
    method: 'POST', json: { identifier: creds.identifier, password: creds.appPassword },
  });
  const out = { base, jwt: s.accessJwt, did: s.did, handle: s.handle };
  sessions.set(key, { s: out, at: Date.now() });
  return out;
}

// Rich-text facets: links and hashtags need UTF-8 byte offsets.
export function buildFacets(text) {
  const enc = new TextEncoder();
  const byteIdx = (i) => enc.encode(text.slice(0, i)).length;
  const facets = [];
  for (const m of text.matchAll(/https?:\/\/[^\s)\]]+/g)) {
    const uri = m[0].replace(/[.,;:!?]+$/, '');
    facets.push({ index: { byteStart: byteIdx(m.index), byteEnd: byteIdx(m.index + uri.length) },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri }] });
  }
  for (const m of text.matchAll(/(^|\s)#([\p{L}\p{N}_]{1,64})/gu)) {
    const start = m.index + m[1].length;
    facets.push({ index: { byteStart: byteIdx(start), byteEnd: byteIdx(start + 1 + m[2].length) },
      features: [{ $type: 'app.bsky.richtext.facet#tag', tag: m[2] }] });
  }
  return facets;
}

export default {
  id: 'bluesky', name: 'Bluesky', color: '#1185fe',
  limit: 300, countText: graphemeLength,
  media: { max: 4, types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], maxBytes: 1_000_000, required: false },
  metricsSupported: true,
  fields: [
    { key: 'identifier', label: 'Handle or email', placeholder: 'you.bsky.social' },
    { key: 'appPassword', label: 'App password', secret: true, help: 'Settings → Privacy and security → App passwords. Never your main password.' },
  ],
  async connect(creds) {
    if (!creds.identifier || !creds.appPassword) throw new ProviderError('Handle and app password are required');
    const s = await session(creds);
    const p = await request(`${s.base}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(s.did)}`, { headers: { authorization: `Bearer ${s.jwt}` } });
    return { handle: s.handle, display_name: p.displayName || s.handle, avatar: p.avatar || null, external_id: s.did, followers: p.followersCount ?? null, credentials: creds };
  },
  async publish({ creds, text, media }) {
    const s = await session(creds);
    const auth = { authorization: `Bearer ${s.jwt}` };
    const record = { $type: 'app.bsky.feed.post', text, createdAt: new Date().toISOString(), langs: ['en'] };
    const facets = buildFacets(text);
    if (facets.length) record.facets = facets;
    if (media.length) {
      const images = [];
      for (const m of media) {
        const up = await request(`${s.base}/xrpc/com.atproto.repo.uploadBlob`, { method: 'POST', headers: { ...auth, 'content-type': m.mime }, body: m.bytes });
        images.push({ alt: m.alt || '', image: up.blob });
      }
      record.embed = { $type: 'app.bsky.embed.images', images };
    }
    const r = await request(`${s.base}/xrpc/com.atproto.repo.createRecord`, { method: 'POST', headers: auth, json: { repo: s.did, collection: 'app.bsky.feed.post', record } });
    const rkey = r.uri.split('/').pop();
    return { remote_id: r.uri, remote_url: `https://bsky.app/profile/${s.handle}/post/${rkey}` };
  },
  inboxSupported: true,
  async inbox({ creds }) {
    const s = await session(creds);
    const r = await request(`${s.base}/xrpc/app.bsky.notification.listNotifications?limit=50`, { headers: { authorization: `Bearer ${s.jwt}` } });
    return (r.notifications || []).filter((n) => ['mention', 'reply', 'quote'].includes(n.reason) && n.author?.did !== s.did).map((n) => ({
      remote_id: n.uri, kind: n.reason, author_handle: `@${n.author.handle}`, author_name: n.author.displayName || n.author.handle,
      author_avatar: n.author.avatar || null, text: n.record?.text || '', url: `https://bsky.app/profile/${n.author.handle}/post/${n.uri.split('/').pop()}`,
      created_at: n.record?.createdAt || n.indexedAt, meta: { cid: n.cid, root: n.record?.reply?.root || null } }));
  },
  async reply({ creds, item, text }) {
    const s = await session(creds);
    const meta = JSON.parse(item.meta_json || '{}');
    if (!meta.cid) throw new ProviderError('This Bluesky item cannot be replied to (missing cid)');
    const parent = { uri: item.remote_id, cid: meta.cid };
    const record = { $type: 'app.bsky.feed.post', text, createdAt: new Date().toISOString(), langs: ['en'], reply: { root: meta.root || parent, parent } };
    const facets = buildFacets(text); if (facets.length) record.facets = facets;
    const r = await request(`${s.base}/xrpc/com.atproto.repo.createRecord`, { method: 'POST', headers: { authorization: `Bearer ${s.jwt}` }, json: { repo: s.did, collection: 'app.bsky.feed.post', record } });
    return { remote_id: r.uri, remote_url: `https://bsky.app/profile/${s.handle}/post/${r.uri.split('/').pop()}` };
  },
  async metrics({ creds, remoteIds }) {
    const s = await session(creds);
    const out = {};
    for (let i = 0; i < remoteIds.length; i += 25) {
      const qs = remoteIds.slice(i, i + 25).map((u) => `uris=${encodeURIComponent(u)}`).join('&');
      const r = await request(`${s.base}/xrpc/app.bsky.feed.getPosts?${qs}`, { headers: { authorization: `Bearer ${s.jwt}` } });
      for (const p of r.posts || []) out[p.uri] = { likes: p.likeCount ?? 0, reposts: (p.repostCount ?? 0) + (p.quoteCount ?? 0), replies: p.replyCount ?? 0, views: null };
    }
    const prof = await request(`${s.base}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(s.did)}`, { headers: { authorization: `Bearer ${s.jwt}` } });
    return { posts: out, followers: prof.followersCount ?? null };
  },
};
