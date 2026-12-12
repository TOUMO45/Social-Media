import { request, refreshError, ProviderError } from './http.js';

const API = (c) => c.baseUrl || 'https://www.googleapis.com';
const TOKEN = (base) => (base ? `${base}/token` : 'https://oauth2.googleapis.com/token');
const bearer = (c) => ({ authorization: `Bearer ${c.accessToken}` });
const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

function tokenCreds(t, client, base, prev = {}) {
  if (!t.access_token) throw new ProviderError('Google did not return an access token');
  return { ...prev, oauth2: true, accessToken: t.access_token, refreshToken: t.refresh_token || prev.refreshToken || null,
    expiresAt: new Date(Date.now() + (t.expires_in || 3600) * 1000).toISOString(),
    clientId: client.clientId, clientSecret: client.clientSecret, ...(base ? { baseUrl: base } : {}) };
}

/** Title = first line (max 100 chars, no angle brackets, which YouTube rejects); description = whole text. */
export function splitVideoText(text) {
  const first = (text.split('\n').find((l) => l.trim()) || 'New video').replace(/[<>]/g, '').trim();
  const title = [...first].length > 100 ? [...first].slice(0, 99).join('') + '…' : first;
  return { title, description: text.replace(/[<>]/g, '') };
}

export default {
  id: 'youtube', name: 'YouTube', color: '#ff0000',
  limit: 5000, countText: (s) => Buffer.byteLength(s, 'utf8'), // YouTube counts description bytes
  media: { max: 1, types: ['video/mp4'], maxBytes: 256_000_000, required: true },
  metricsSupported: true, inboxSupported: true, video: true,
  costNote: 'Uploads cost 1,600 of the 10,000 free daily API units (about 6 videos/day). Until Google audits your API project, uploads are private.',
  fields: [],
  oauth: {
    env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    scopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube.force-ssl'],
    authorizeUrl: (base) => (base ? `${base}/o/oauth2/v2/auth` : 'https://accounts.google.com/o/oauth2/v2/auth'),
    extraParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
    pkce: true,
    async exchange({ code, verifier, redirectUri, client, base }) {
      const t = await request(TOKEN(base), form({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: client.clientId, client_secret: client.clientSecret }));
      return tokenCreds(t, client, base);
    },
  },
  async refresh(creds) {
    if (!creds.refreshToken || (creds.expiresAt && Date.parse(creds.expiresAt) - Date.now() > 5 * 60e3)) return null;
    const t = await request(TOKEN(creds.baseUrl), form({ grant_type: 'refresh_token', refresh_token: creds.refreshToken, client_id: creds.clientId, client_secret: creds.clientSecret }))
      .catch((e) => { throw refreshError('YouTube', e); });
    return tokenCreds(t, { clientId: creds.clientId, clientSecret: creds.clientSecret }, creds.baseUrl, creds);
  },
  async connect(creds) {
    const r = await request(`${API(creds)}/youtube/v3/channels?part=snippet,statistics&mine=true`, { headers: bearer(creds) });
    const ch = r.items?.[0];
    if (!ch) throw new ProviderError('This Google account has no YouTube channel yet. Create one on youtube.com first.');
    return { handle: ch.snippet.customUrl || ch.snippet.title, display_name: ch.snippet.title, avatar: ch.snippet.thumbnails?.default?.url || null,
      external_id: ch.id, followers: ch.statistics?.hiddenSubscriberCount ? null : Number(ch.statistics?.subscriberCount ?? 0), credentials: { ...creds, channelId: ch.id, channelTitle: ch.snippet.title } };
  },
  async publish({ creds, text, media }) {
    const v = media[0];
    if (!v || v.mime !== 'video/mp4') throw new ProviderError('YouTube needs one MP4 video');
    const { title, description } = splitVideoText(text);
    const init = await request(`${API(creds)}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST', raw: true,
      headers: { ...bearer(creds), 'x-upload-content-type': v.mime, 'x-upload-content-length': String(v.bytes.length) },
      json: { snippet: { title, description, categoryId: '22' }, status: { privacyStatus: creds.privacy || 'public', selfDeclaredMadeForKids: false } },
    });
    const loc = init.headers.get('location');
    if (!loc) throw new ProviderError('YouTube did not return an upload URL', { retryable: true });
    const done = await request(loc, { method: 'PUT', headers: { ...bearer(creds), 'content-type': v.mime }, body: v.bytes, timeoutMs: 15 * 60e3 });
    if (!done.id) throw new ProviderError('YouTube upload finished without a video id');
    return { remote_id: done.id, remote_url: `https://www.youtube.com/watch?v=${done.id}` };
  },
  async metrics({ creds, remoteIds }) {
    const posts = {};
    for (let i = 0; i < remoteIds.length; i += 50) {
      const r = await request(`${API(creds)}/youtube/v3/videos?part=statistics&id=${remoteIds.slice(i, i + 50).map(encodeURIComponent).join(',')}`, { headers: bearer(creds) });
      for (const it of r.items || []) posts[it.id] = { likes: Number(it.statistics.likeCount || 0), reposts: 0, replies: Number(it.statistics.commentCount || 0), views: Number(it.statistics.viewCount || 0) };
    }
    const ch = await request(`${API(creds)}/youtube/v3/channels?part=statistics&mine=true`, { headers: bearer(creds) });
    const s = ch.items?.[0]?.statistics;
    return { posts, followers: s && !s.hiddenSubscriberCount ? Number(s.subscriberCount) : null };
  },
  async inbox({ creds }) {
    const r = await request(`${API(creds)}/youtube/v3/commentThreads?part=snippet&maxResults=50&order=time&allThreadsRelatedToChannelId=${encodeURIComponent(creds.channelId)}`, { headers: bearer(creds) });
    return (r.items || []).map((t) => { const c = t.snippet.topLevelComment.snippet; return {
      remote_id: t.id, kind: 'comment', author_handle: c.authorDisplayName?.startsWith('@') ? c.authorDisplayName : null, author_name: c.authorDisplayName || 'YouTube user',
      author_avatar: c.authorProfileImageUrl || null, text: c.textOriginal || '', url: `https://www.youtube.com/watch?v=${t.snippet.videoId}&lc=${t.id}`,
      created_at: c.publishedAt, meta: { video: t.snippet.videoId }, own: c.authorChannelId?.value === creds.channelId }; }).filter((i) => !i.own).map(({ own, ...i }) => i);
  },
  async reply({ creds, item, text }) {
    const r = await request(`${API(creds)}/youtube/v3/comments?part=snippet`, { method: 'POST', headers: bearer(creds), json: { snippet: { parentId: item.remote_id, textOriginal: text } } });
    return { remote_id: r.id, remote_url: null };
  },
};
