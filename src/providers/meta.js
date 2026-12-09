import { request, ProviderError, sleep } from './http.js';
import { config } from '../config.js';

const graph = (c) => `${c.baseUrl || 'https://graph.facebook.com'}/${process.env.META_GRAPH_VERSION || 'v23.0'}`;
const q = (o) => new URLSearchParams(o).toString();

export const facebook = {
  id: 'facebook', name: 'Facebook Page', color: '#0866ff',
  limit: 63206, countText: (s) => [...s].length,
  media: { max: 10, types: ['image/jpeg', 'image/png', 'image/gif'], maxBytes: 10_000_000, required: false },
  metricsSupported: true,
  fields: [
    { key: 'pageId', label: 'Page ID' },
    { key: 'accessToken', label: 'Page access token', secret: true, help: 'Graph API Explorer → pages_manage_posts, pages_read_engagement, pages_show_list → get Page token (long-lived).' },
  ],
  async connect(creds) {
    if (!creds.pageId || !creds.accessToken) throw new ProviderError('Page ID and Page access token are required');
    const p = await request(`${graph(creds)}/${encodeURIComponent(creds.pageId)}?${q({ fields: 'name,username,followers_count,picture{url}', access_token: creds.accessToken })}`);
    return { handle: p.username ? `@${p.username}` : p.name, display_name: p.name, avatar: p.picture?.data?.url || null, external_id: p.id, followers: p.followers_count ?? null, credentials: creds };
  },
  async publish({ creds, text, media }) {
    const base = `${graph(creds)}/${encodeURIComponent(creds.pageId)}`;
    const photo = async (m, published) => {
      const fd = new FormData();
      fd.append('access_token', creds.accessToken); fd.append('published', String(published));
      if (published) fd.append('message', text);
      fd.append('source', new Blob([m.bytes], { type: m.mime }), m.filename);
      return request(`${base}/photos`, { method: 'POST', body: fd, timeoutMs: 120000 });
    };
    let id;
    if (!media.length) id = (await request(`${base}/feed`, { method: 'POST', json: { message: text, access_token: creds.accessToken } })).id;
    else if (media.length === 1) { const r = await photo(media[0], true); id = r.post_id || r.id; }
    else {
      const ids = []; for (const m of media) ids.push((await photo(m, false)).id);
      id = (await request(`${base}/feed`, { method: 'POST', json: { message: text, attached_media: ids.map((x) => ({ media_fbid: x })), access_token: creds.accessToken } })).id;
    }
    return { remote_id: id, remote_url: `https://www.facebook.com/${id}` };
  },
  inboxSupported: true,
  /** Comments on the Page's recent posts (needs pages_read_user_content + pages_manage_engagement). */
  async inbox({ creds }) {
    const r = await request(`${graph(creds)}/${encodeURIComponent(creds.pageId)}/feed?${q({ fields: 'id,permalink_url,comments.order(reverse_chronological).limit(25){id,from{id,name},message,created_time,permalink_url}', limit: '10', access_token: creds.accessToken })}`);
    const out = [];
    for (const p of r.data || []) for (const c of p.comments?.data || []) {
      if (c.from?.id === creds.pageId) continue;
      out.push({ remote_id: c.id, kind: 'comment', author_handle: null, author_name: c.from?.name || 'Facebook user', author_avatar: null, text: c.message || '',
        url: c.permalink_url || p.permalink_url || null, created_at: c.created_time ? new Date(c.created_time).toISOString() : new Date().toISOString(), meta: { post: p.id } });
    }
    return out;
  },
  async reply({ creds, item, text }) {
    const r = await request(`${graph(creds)}/${encodeURIComponent(item.remote_id)}/comments`, { method: 'POST', body: new URLSearchParams({ message: text, access_token: creds.accessToken }) });
    return { remote_id: r.id, remote_url: null };
  },
  async metrics({ creds, remoteIds }) {
    const posts = {};
    for (const id of remoteIds) {
      try {
        const r = await request(`${graph(creds)}/${encodeURIComponent(id)}?${q({ fields: 'reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares', access_token: creds.accessToken })}`);
        posts[id] = { likes: r.reactions?.summary?.total_count ?? 0, replies: r.comments?.summary?.total_count ?? 0, reposts: r.shares?.count ?? 0, views: null };
      } catch (e) { if (e.status !== 404 && e.status !== 400) throw e; }
    }
    const p = await request(`${graph(creds)}/${encodeURIComponent(creds.pageId)}?${q({ fields: 'followers_count', access_token: creds.accessToken })}`);
    return { posts, followers: p.followers_count ?? null };
  },
};

export const instagram = {
  id: 'instagram', name: 'Instagram', color: '#e1306c',
  limit: 2200, countText: (s) => [...s].length,
  media: { max: 10, types: ['image/jpeg'], maxBytes: 8_000_000, required: true },
  metricsSupported: true,
  needsPublicUrl: true,
  fields: [
    { key: 'igUserId', label: 'Instagram business account ID' },
    { key: 'accessToken', label: 'Page access token', secret: true, help: 'Same Meta app; add instagram_basic and instagram_content_publish. Needs PUBLIC_URL so Instagram can fetch images.' },
  ],
  async connect(creds) {
    if (!creds.igUserId || !creds.accessToken) throw new ProviderError('Instagram account ID and token are required');
    const p = await request(`${graph(creds)}/${encodeURIComponent(creds.igUserId)}?${q({ fields: 'username,name,profile_picture_url,followers_count', access_token: creds.accessToken })}`);
    return { handle: `@${p.username}`, display_name: p.name || p.username, avatar: p.profile_picture_url || null, external_id: p.id || creds.igUserId, followers: p.followers_count ?? null, credentials: { ...creds, username: p.username } };
  },
  async publish({ creds, text, media }) {
    if (!media.length) throw new ProviderError('Instagram posts need at least one image');
    const base = `${graph(creds)}/${encodeURIComponent(creds.igUserId)}`;
    const tok = creds.accessToken;
    const waitReady = async (cid) => {
      for (let i = 0; i < 30; i++) {
        const s = await request(`${graph(creds)}/${cid}?${q({ fields: 'status_code', access_token: tok })}`);
        if (s.status_code === 'FINISHED') return;
        if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new ProviderError(`Instagram container ${s.status_code}`);
        await sleep(2000);
      }
      throw new ProviderError('Instagram container not ready in time', { retryable: true });
    };
    let creation;
    if (media.length === 1) {
      creation = (await request(`${base}/media`, { method: 'POST', json: { image_url: media[0].publicUrl, caption: text, access_token: tok } })).id;
    } else {
      const children = [];
      for (const m of media) children.push((await request(`${base}/media`, { method: 'POST', json: { image_url: m.publicUrl, is_carousel_item: true, access_token: tok } })).id);
      for (const c of children) await waitReady(c);
      creation = (await request(`${base}/media`, { method: 'POST', json: { media_type: 'CAROUSEL', children: children.join(','), caption: text, access_token: tok } })).id;
    }
    await waitReady(creation);
    const pub = await request(`${base}/media_publish`, { method: 'POST', json: { creation_id: creation, access_token: tok } });
    let url = null;
    try { url = (await request(`${graph(creds)}/${pub.id}?${q({ fields: 'permalink', access_token: tok })}`)).permalink; } catch { /* optional */ }
    return { remote_id: pub.id, remote_url: url };
  },
  inboxSupported: true,
  /** Comments on recent media (needs instagram_manage_comments). */
  async inbox({ creds }) {
    const r = await request(`${graph(creds)}/${encodeURIComponent(creds.igUserId)}/media?${q({ fields: 'id,permalink,comments.order(reverse_chronological).limit(25){id,username,text,timestamp}', limit: '10', access_token: creds.accessToken })}`);
    const out = [];
    for (const m of r.data || []) for (const c of m.comments?.data || []) {
      if (creds.username && c.username === creds.username) continue;
      out.push({ remote_id: c.id, kind: 'comment', author_handle: c.username ? `@${c.username}` : null, author_name: c.username || 'Instagram user', author_avatar: null,
        text: c.text || '', url: m.permalink || null, created_at: c.timestamp ? new Date(c.timestamp).toISOString() : new Date().toISOString(), meta: { media: m.id } });
    }
    return out;
  },
  async reply({ creds, item, text }) {
    const r = await request(`${graph(creds)}/${encodeURIComponent(item.remote_id)}/replies`, { method: 'POST', body: new URLSearchParams({ message: text, access_token: creds.accessToken }) });
    return { remote_id: r.id, remote_url: null };
  },
  async metrics({ creds, remoteIds }) {
    const posts = {};
    for (const id of remoteIds) {
      try {
        const r = await request(`${graph(creds)}/${encodeURIComponent(id)}?${q({ fields: 'like_count,comments_count', access_token: creds.accessToken })}`);
        posts[id] = { likes: r.like_count ?? 0, replies: r.comments_count ?? 0, reposts: 0, views: null };
      } catch (e) { if (e.status !== 404 && e.status !== 400) throw e; }
    }
    const p = await request(`${graph(creds)}/${encodeURIComponent(creds.igUserId)}?${q({ fields: 'followers_count', access_token: creds.accessToken })}`);
    return { posts, followers: p.followers_count ?? null };
  },
};
export const publicMediaUrl = (m) => `${config.publicUrl}/m/${m.id}`;
