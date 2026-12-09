import { request, ProviderError, sleep } from './http.js';

const API = (c) => c.baseUrl || 'https://open.tiktokapis.com';
const bearer = (c) => ({ authorization: `Bearer ${c.accessToken}` });
const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });
const tt = (r) => { if (r?.error?.code && r.error.code !== 'ok') throw new ProviderError(`TikTok: ${r.error.message || r.error.code}`); return r.data || {}; };

function tokenCreds(t, client, base, prev = {}) {
  if (!t.access_token) throw new ProviderError(`TikTok did not return an access token${t.error_description ? `: ${t.error_description}` : ''}`);
  return { ...prev, oauth2: true, accessToken: t.access_token, refreshToken: t.refresh_token || prev.refreshToken || null, openId: t.open_id || prev.openId,
    expiresAt: new Date(Date.now() + (t.expires_in || 86400) * 1000).toISOString(), clientKey: client.clientId, clientSecret: client.clientSecret, ...(base ? { baseUrl: base } : {}) };
}

export default {
  id: 'tiktok', name: 'TikTok', color: '#111111',
  limit: 2200, countText: (s) => [...s].length,
  media: { max: 1, types: ['video/mp4'], maxBytes: 64_000_000, required: true },
  metricsSupported: true, video: true,
  costNote: 'Until TikTok audits your app, every post is private (only you can see it). After the audit, set TIKTOK_AUDITED=1.',
  fields: [],
  oauth: {
    env: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
    scopes: ['user.info.basic', 'user.info.profile', 'user.info.stats', 'video.publish', 'video.list'],
    authorizeUrl: (base) => (base ? `${base}/v2/auth/authorize/` : 'https://www.tiktok.com/v2/auth/authorize/'),
    pkce: false,
    // TikTok calls the client id "client_key" and wants comma-separated scopes.
    mapParams: (p) => { const { client_id, ...rest } = p; return { ...rest, client_key: client_id, scope: p.scope.split(' ').join(',') }; },
    async exchange({ code, redirectUri, client, base }) {
      const t = await request(`${API({ baseUrl: base })}/v2/oauth/token/`, form({ client_key: client.clientId, client_secret: client.clientSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri }));
      return tokenCreds(t, client, base);
    },
  },
  async refresh(creds) {
    if (!creds.refreshToken || (creds.expiresAt && Date.parse(creds.expiresAt) - Date.now() > 10 * 60e3)) return null;
    const t = await request(`${API(creds)}/v2/oauth/token/`, form({ client_key: creds.clientKey, client_secret: creds.clientSecret, grant_type: 'refresh_token', refresh_token: creds.refreshToken }))
      .catch((e) => { throw new ProviderError(`TikTok session expired, log in again (${e.message})`, { status: 401 }); });
    return tokenCreds(t, { clientId: creds.clientKey, clientSecret: creds.clientSecret }, creds.baseUrl, creds);
  },
  async connect(creds) {
    const u = tt(await request(`${API(creds)}/v2/user/info/?fields=open_id,avatar_url,display_name,username,follower_count`, { headers: bearer(creds) })).user || {};
    return { handle: u.username ? `@${u.username}` : u.display_name, display_name: u.display_name || u.username, avatar: u.avatar_url || null,
      external_id: u.open_id || creds.openId, followers: u.follower_count ?? null, credentials: { ...creds, username: u.username || null } };
  },
  async publish({ creds, text, media }) {
    const v = media[0];
    if (!v || v.mime !== 'video/mp4') throw new ProviderError('TikTok needs one MP4 video');
    const info = tt(await request(`${API(creds)}/v2/post/publish/creator_info/query/`, { method: 'POST', headers: bearer(creds), json: {} }));
    const opts = info.privacy_level_options || ['SELF_ONLY'];
    const privacy = process.env.TIKTOK_AUDITED === '1' && opts.includes('PUBLIC_TO_EVERYONE') ? 'PUBLIC_TO_EVERYONE' : 'SELF_ONLY';
    const size = v.bytes.length;
    const init = tt(await request(`${API(creds)}/v2/post/publish/video/init/`, { method: 'POST', headers: bearer(creds), json: {
      post_info: { title: text, privacy_level: privacy, disable_comment: false, disable_duet: false, disable_stitch: false },
      source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: size, total_chunk_count: 1 } } }));
    if (!init.upload_url || !init.publish_id) throw new ProviderError('TikTok did not return an upload URL', { retryable: true });
    await request(init.upload_url, { method: 'PUT', headers: { 'content-type': v.mime, 'content-range': `bytes 0-${size - 1}/${size}` }, body: v.bytes, timeoutMs: 15 * 60e3 });
    for (let i = 0; i < 40; i++) {
      const s = tt(await request(`${API(creds)}/v2/post/publish/status/fetch/`, { method: 'POST', headers: bearer(creds), json: { publish_id: init.publish_id } }));
      if (s.status === 'FAILED') throw new ProviderError(`TikTok rejected the video: ${s.fail_reason || 'unknown reason'}`);
      if (s.status === 'PUBLISH_COMPLETE') {
        const id = s.publicaly_available_post_id?.[0] || s.publicly_available_post_id?.[0];
        return { remote_id: id ? String(id) : init.publish_id, remote_url: id && creds.username ? `https://www.tiktok.com/@${creds.username}/video/${id}` : null };
      }
      await sleep(i < 5 ? 1000 : 3000);
    }
    // Still processing: TikTok finishes it on its side. Keep the publish id.
    return { remote_id: init.publish_id, remote_url: null };
  },
  async metrics({ creds, remoteIds }) {
    const posts = {};
    const ids = remoteIds.filter((id) => /^\d+$/.test(id));
    for (let i = 0; i < ids.length; i += 20) {
      const d = tt(await request(`${API(creds)}/v2/video/query/?fields=id,like_count,comment_count,share_count,view_count`, { method: 'POST', headers: bearer(creds), json: { filters: { video_ids: ids.slice(i, i + 20) } } }));
      for (const v of d.videos || []) posts[v.id] = { likes: v.like_count ?? 0, reposts: v.share_count ?? 0, replies: v.comment_count ?? 0, views: v.view_count ?? null };
    }
    const u = tt(await request(`${API(creds)}/v2/user/info/?fields=follower_count`, { headers: bearer(creds) })).user || {};
    return { posts, followers: u.follower_count ?? null };
  },
};
