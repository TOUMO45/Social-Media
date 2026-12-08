import { request, ProviderError, sleep, assertSafeBaseUrl } from './http.js';

const auth = (c) => ({ authorization: `Bearer ${c.accessToken}` });

export default {
  id: 'mastodon', name: 'Mastodon', color: '#6364ff',
  limit: 500, countText: (s) => [...s].length,
  media: { max: 4, types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4'], maxBytes: 16_000_000, required: false },
  metricsSupported: true,
  fields: [
    { key: 'instance', label: 'Instance URL', placeholder: 'https://mastodon.social' },
    { key: 'accessToken', label: 'Access token', secret: true, help: 'Preferences → Development → New application (scopes: read, write:statuses, write:media).' },
  ],
  async connect(creds) {
    if (!creds.instance || !creds.accessToken) throw new ProviderError('Instance URL and access token are required');
    const instance = await assertSafeBaseUrl(creds.instance.startsWith('http') ? creds.instance : `https://${creds.instance}`);
    const c = { ...creds, instance };
    const me = await request(`${instance}/api/v1/accounts/verify_credentials`, { headers: auth(c) });
    let limit = 500;
    try { const inst = await request(`${instance}/api/v2/instance`); limit = inst?.configuration?.statuses?.max_characters || 500; } catch { /* optional */ }
    const host = new URL(instance).host;
    return { handle: `@${me.acct.includes('@') ? me.acct : `${me.acct}@${host}`}`, display_name: me.display_name || me.username, avatar: me.avatar || null,
      external_id: me.id, followers: me.followers_count ?? null, credentials: { ...c, limit } };
  },
  async publish({ creds, text, media, idempotencyKey }) {
    const base = creds.instance;
    const media_ids = [];
    for (const m of media) {
      const fd = new FormData();
      fd.append('file', new Blob([m.bytes], { type: m.mime }), m.filename);
      if (m.alt) fd.append('description', m.alt);
      let att = await request(`${base}/api/v2/media`, { method: 'POST', headers: auth(creds), body: fd, timeoutMs: 120000 });
      for (let i = 0; !att.url && i < 20; i++) { await sleep(1500); att = await request(`${base}/api/v1/media/${att.id}`, { headers: auth(creds) }); }
      media_ids.push(att.id);
    }
    const st = await request(`${base}/api/v1/statuses`, {
      method: 'POST', headers: { ...auth(creds), 'idempotency-key': idempotencyKey },
      json: { status: text, media_ids, visibility: 'public' },
    });
    return { remote_id: st.id, remote_url: st.url };
  },
  async metrics({ creds, remoteIds }) {
    const posts = {};
    for (const id of remoteIds) {
      try {
        const s = await request(`${creds.instance}/api/v1/statuses/${encodeURIComponent(id)}`, { headers: auth(creds) });
        posts[id] = { likes: s.favourites_count, reposts: s.reblogs_count, replies: s.replies_count, views: null };
      } catch (e) { if (e.status !== 404) throw e; }
    }
    const me = await request(`${creds.instance}/api/v1/accounts/verify_credentials`, { headers: auth(creds) });
    return { posts, followers: me.followers_count ?? null };
  },
};
