// Mock platform server. Implements the subset of each real API that Metricook calls, with the same
// paths, auth schemes and response shapes, so connectors can be tested without real accounts.
// Failure injection: include "#fail500", "#fail429" or "#fail401" in a post's text.
import { createServer } from 'node:http';
import { createHmac, randomBytes, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const DEMO = {
  bluesky: { identifier: 'demo.bsky.social', appPassword: 'abcd-efgh-ijkl-mnop' },
  mastodon: { accessToken: 'demo-mastodon-token' },
  telegram: { botToken: '123456:demo-telegram-bot-token', chatId: '@metricook_demo' },
  x: { apiKey: 'demo-key', apiSecret: 'demo-secret', accessToken: 'demo-token', accessSecret: 'demo-token-secret' },
  linkedin: { accessToken: 'demo-linkedin-token' },
  facebook: { pageId: '1000001', accessToken: 'demo-page-token' },
  instagram: { igUserId: '1784000001', accessToken: 'demo-page-token' },
};

export function createMock() {
  const feed = []; // every post "published" on any mock network
  const blobs = new Map(); const sessions = new Map(); const ig = new Map(); const fbPhotos = new Map();
  let seq = 1000;
  const metricsCalls = new Map();
  // OAuth 2.0 state: authorization codes, live access tokens, single-use refresh tokens.
  const codes = new Map(); const xTokens = new Set(); const xRefresh = new Set(); const liTokens = new Set([DEMO.linkedin.accessToken]);
  const xMedia = new Set(); const liImages = new Map();
  const rssItems = [1, 2, 3, 4, 5].map((n) => ({ title: `Post number ${n} <b>&amp; tips</b>`, link: `https://blog.mock/p/${n}`, date: new Date(Date.UTC(2026, 10, n)).toUTCString() }));
  const ytTokens = new Set(); const ytUploads = new Map(); const ttTokens = new Set(); const ttUploads = new Map();
  const SANDBOX_CLIENT = { id: 'demo-client', secret: 'demo-client-secret' };
  const redirectWithCode = (res, url, extra) => {
    const q = url.searchParams;
    if (q.get('client_id') !== SANDBOX_CLIENT.id) return json(res, 400, { error: 'invalid_client' });
    const code = randomBytes(10).toString('hex');
    codes.set(code, { redirect: q.get('redirect_uri'), challenge: q.get('code_challenge'), scope: q.get('scope'), ...extra });
    const to = new URL(q.get('redirect_uri')); to.searchParams.set('code', code); to.searchParams.set('state', q.get('state'));
    res.writeHead(302, { location: to.toString() }); return res.end();
  };
  const nextId = () => String(++seq);

  const json = (res, status, data, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(data)); };
  const read = async (req) => { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c); };
  const form = (req, buf) => new Request('http://m/', { method: 'POST', headers: req.headers, body: buf }).formData();
  const inject = (text) => (text || '').match(/#fail(500|429|401)/)?.[1];
  const growth = (id) => { const n = (metricsCalls.get(id) || 0) + 1; metricsCalls.set(id, n); const h = [...id].reduce((s, c) => s + c.charCodeAt(0), 0); return { likes: (h % 17) + n * 3, reposts: (h % 5) + n, replies: (h % 4) + Math.floor(n / 2), views: (h % 300) + n * 120 }; };
  const record = (network, text, extra = {}) => { const p = { network, id: nextId(), text, at: new Date().toISOString(), ...extra }; feed.push(p); return p; };

  const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  function verifyOAuth1(req, fullUrl) {
    const h = req.headers.authorization || '';
    if (!h.startsWith('OAuth ')) return false;
    const p = Object.fromEntries([...h.slice(6).matchAll(/(\w+)="([^"]*)"/g)].map((m) => [decodeURIComponent(m[1]), decodeURIComponent(m[2])]));
    if (p.oauth_consumer_key !== DEMO.x.apiKey || p.oauth_token !== DEMO.x.accessToken) return false;
    const u = new URL(fullUrl);
    const params = [...Object.entries(p).filter(([k]) => k !== 'oauth_signature'), ...u.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
    const base = [req.method, enc(u.origin + u.pathname), enc(params.map(([k, v]) => `${k}=${v}`).join('&'))].join('&');
    const sig = createHmac('sha1', `${enc(DEMO.x.apiSecret)}&${enc(DEMO.x.accessSecret)}`).update(base).digest('base64');
    return sig === p.oauth_signature;
  }

  async function handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname; const m = req.method;
    const body = ['POST', 'PUT', 'PATCH'].includes(m) ? await read(req) : Buffer.alloc(0);
    const ct = req.headers['content-type'] || '';
    const bodyJson = ct.includes('json') && body.length ? JSON.parse(body.toString()) : {};
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');

    if (path === '/rss/blog.xml') { res.writeHead(200, { 'content-type': 'application/rss+xml' }); return res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>Demo Blog &amp; News</title>
${rssItems.map((i) => `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><guid>${i.link}</guid><pubDate>${i.date}</pubDate></item>`).join('')}</channel></rss>`); }
    if (path === '/rss/moved') { res.writeHead(301, { location: '/rss/atom.xml' }); return res.end(); }
    if (path === '/rss/atom.xml') { res.writeHead(200, { 'content-type': 'application/atom+xml' }); return res.end(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Demo</title><entry><title>Atom post</title><link rel="alternate" href="https://blog.mock/atom-1"/><id>urn:1</id><updated>2026-12-01T10:00:00Z</updated></entry></feed>`); }
    if (path === '/__mock/rss/add' && m === 'POST') { rssItems.unshift({ title: bodyJson.title, link: bodyJson.link, date: new Date().toUTCString() }); return json(res, 200, { ok: true }); }
    // ---- Inbox: mentions, replies and comments (same shapes as the real APIs) ----
    const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
    if (path === '/bluesky/xrpc/app.bsky.notification.listNotifications') {
      if (!sessions.has(bearer)) return json(res, 401, { error: 'InvalidToken', message: 'Bad token' });
      return json(res, 200, { notifications: [
        { uri: 'at://did:plc:fan1/app.bsky.feed.post/3kreply1', cid: 'bafyreply1', reason: 'reply', indexedAt: ago(12), author: { did: 'did:plc:fan1', handle: 'maya.bsky.social', displayName: 'Maya Chen' },
          record: { text: 'This thread on posting cadence is gold. Do you batch-write on Sundays?', createdAt: ago(12), reply: { root: { uri: 'at://did:plc:demo123/app.bsky.feed.post/3kroot', cid: 'bafyroot' }, parent: { uri: 'at://did:plc:demo123/app.bsky.feed.post/3kroot', cid: 'bafyroot' } } } },
        { uri: 'at://did:plc:fan2/app.bsky.feed.post/3kment1', cid: 'bafyment1', reason: 'mention', indexedAt: ago(95), author: { did: 'did:plc:fan2', handle: 'devon.bsky.social', displayName: 'Devon' },
          record: { text: '@demo.bsky.social what tool do you use to schedule across networks?', createdAt: ago(95) } },
        { uri: 'at://did:plc:fan3/app.bsky.feed.like/3klike', cid: 'bafylike', reason: 'like', indexedAt: ago(5), author: { did: 'did:plc:fan3', handle: 'x.bsky.social' }, record: {} },
      ] });
    }
    if (path === '/mastodon/api/v1/notifications') {
      if (bearer !== DEMO.mastodon.accessToken) return json(res, 401, { error: 'The access token is invalid' });
      return json(res, 200, [{ id: '9001', type: 'mention', created_at: ago(30), account: { acct: 'sam@fosstodon.org', username: 'sam', display_name: 'Sam & Co', avatar: 'https://mock.social/a.png' },
        status: { id: '77001', in_reply_to_id: '1001', visibility: 'public', url: 'https://fosstodon.org/@sam/77001', created_at: ago(30), content: '<p><span class="h-card">@demo</span> Loved this &amp; shared it with my team!<br>Any template?</p>' } }]);
    }
    if (path === '/x/2/users/42/mentions') {
      const full = `http://${req.headers.host}${req.url}`;
      if (!xTokens.has(bearer) && !verifyOAuth1(req, full)) return json(res, 401, { title: 'Unauthorized', detail: 'Unauthorized', status: 401 });
      const all = [{ id: '1890000000000000101', text: '@demo_x how did you grow from 0 to 1k? 🔥', author_id: '7', created_at: ago(40), in_reply_to_user_id: '42' },
        { id: '1890000000000000202', text: '@demo_x can I use this for my agency clients?', author_id: '8', created_at: ago(8) }];
      const since = url.searchParams.get('since_id');
      const data = since ? all.filter((t) => BigInt(t.id) > BigInt(since)) : all;
      return json(res, 200, { data, includes: { users: [{ id: '7', username: 'nora_builds', name: 'Nora' }, { id: '8', username: 'agencyjoe', name: 'Joe | Agency' }] }, meta: { result_count: data.length } });
    }
    const gIn = path.match(/^\/graph\/v\d+\.\d+\/([^/]+)\/(feed|media|comments|replies)$/);
    if (gIn && ((m === 'GET' && ['feed', 'media'].includes(gIn[2])) || (m === 'POST' && ['comments', 'replies'].includes(gIn[2])))) {
      const params = { ...Object.fromEntries(url.searchParams), ...Object.fromEntries(new URLSearchParams(ct.includes('urlencoded') ? body.toString() : '')) };
      if (params.access_token !== DEMO.facebook.accessToken) return json(res, 400, { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190 } });
      const [, node, edge] = gIn;
      if (edge === 'feed' && node === DEMO.facebook.pageId) return json(res, 200, { data: [{ id: `${node}_5001`, permalink_url: 'https://facebook.com/demopage/posts/5001', comments: { data: [
        { id: '5001_c1', from: { id: '333', name: 'Lina Park' }, message: 'Is the workshop recorded?', created_time: ago(50).replace('Z', '+0000'), permalink_url: 'https://facebook.com/5001?comment_id=c1' },
        { id: '5001_c2', from: { id: DEMO.facebook.pageId, name: 'Demo Page' }, message: 'Our own reply', created_time: ago(45) }] } }] });
      if (edge === 'media' && node === DEMO.instagram.igUserId) return json(res, 200, { data: [{ id: '6001', permalink: 'https://www.instagram.com/p/MOCK6001/', comments: { data: [
        { id: '6001_c1', username: 'tom.designs', text: 'Colors on this are 🔥 which preset?', timestamp: ago(70) }, { id: '6001_c2', username: 'demo_ig', text: 'self', timestamp: ago(60) }] } }] });
      if (['comments', 'replies'].includes(edge) && /^\d+_c\d+$/.test(node)) {
        if (!params.message) return json(res, 400, { error: { message: 'message is required' } });
        const t = record(node.startsWith('6001') ? 'instagram' : 'facebook', params.message, { replyTo: node }); return json(res, 200, { id: `${node}_r${t.id}` });
      }
      return json(res, 400, { error: { message: 'Unsupported request', code: 100 } });
    }

    // ---- Google OAuth + YouTube Data API v3 ----
    if (path === '/youtube/o/oauth2/v2/auth') {
      if (url.searchParams.get('access_type') !== 'offline') return json(res, 400, { error: 'access_type=offline required for a refresh token' });
      if (url.searchParams.get('code_challenge_method') !== 'S256') return json(res, 400, { error: 'PKCE S256 required' });
      return redirectWithCode(res, url);
    }
    if (path === '/youtube/token' && m === 'POST') {
      const f = new URLSearchParams(body.toString());
      if (f.get('client_id') !== SANDBOX_CLIENT.id || f.get('client_secret') !== SANDBOX_CLIENT.secret) return json(res, 401, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        const c = codes.get(f.get('code')); codes.delete(f.get('code'));
        if (!c || c.redirect !== f.get('redirect_uri') || createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== c.challenge) return json(res, 400, { error: 'invalid_grant' });
        const at = 'ya29.' + randomBytes(10).toString('hex'); ytTokens.add(at); return json(res, 200, { access_token: at, expires_in: 3599, refresh_token: '1//yt-refresh', token_type: 'Bearer' });
      }
      if (f.get('grant_type') === 'refresh_token' && f.get('refresh_token') === '1//yt-refresh') { const at = 'ya29.' + randomBytes(10).toString('hex'); ytTokens.add(at); return json(res, 200, { access_token: at, expires_in: 3599, token_type: 'Bearer' }); }
      return json(res, 400, { error: 'invalid_grant' });
    }
    if (path.startsWith('/youtube/')) {
      const p = path.slice('/youtube'.length);
      if (p.startsWith('/resumable/') && m === 'PUT') {
        const up = ytUploads.get(p.split('/').pop()); if (!up) return json(res, 404, { error: { message: 'upload session not found' } });
        if (body.length !== up.size) return json(res, 400, { error: { message: `expected ${up.size} bytes, got ${body.length}` } });
        if (body.subarray(4, 8).toString() !== 'ftyp') return json(res, 400, { error: { message: 'uploadInvalidFile' } });
        const t = record('youtube', `${up.snippet.title}\n${up.snippet.description}`, { videos: 1, privacy: up.status.privacyStatus });
        return json(res, 200, { kind: 'youtube#video', id: `yt${t.id}`, snippet: up.snippet, status: up.status });
      }
      if (!ytTokens.has(bearer)) return json(res, 401, { error: { code: 401, message: 'Request had invalid authentication credentials.' } });
      if (p === '/youtube/v3/channels') return json(res, 200, { items: [{ id: 'UCdemo', snippet: { title: 'Demo Channel', customUrl: '@demochannel', thumbnails: { default: { url: 'https://yt3.mock/a.jpg' } } }, statistics: { subscriberCount: '4200', hiddenSubscriberCount: false } }] });
      if (p === '/upload/youtube/v3/videos' && m === 'POST') {
        if (url.searchParams.get('uploadType') !== 'resumable') return json(res, 400, { error: { message: 'uploadType=resumable expected' } });
        const sn = bodyJson.snippet || {};
        if (!sn.title || sn.title.length > 100 || /[<>]/.test(sn.title)) return json(res, 400, { error: { message: 'invalidTitle' } });
        const f = inject(sn.description); if (f) return json(res, Number(f), { error: { message: `Injected ${f}` } });
        const sid = randomBytes(6).toString('hex'); ytUploads.set(sid, { size: Number(req.headers['x-upload-content-length']), snippet: sn, status: bodyJson.status || {} });
        res.writeHead(200, { location: `http://${req.headers.host}/youtube/resumable/${sid}` }); return res.end();
      }
      if (p === '/youtube/v3/videos') return json(res, 200, { items: (url.searchParams.get('id') || '').split(',').filter(Boolean).map((id) => { const g = growth(id); return { id, statistics: { viewCount: String(g.likes * 40), likeCount: String(g.likes), commentCount: String(g.replies) } }; }) });
      if (p === '/youtube/v3/commentThreads') return json(res, 200, { items: [{ id: 'UgzThread1', snippet: { videoId: 'yt1001', topLevelComment: { snippet: { authorDisplayName: '@rachel_makes', authorProfileImageUrl: 'https://yt3.mock/r.jpg', textOriginal: 'Can you do a part 2 on analytics?', publishedAt: ago(200) } } } }] });
      if (p === '/youtube/v3/comments' && m === 'POST') { if (!bodyJson.snippet?.parentId || !bodyJson.snippet?.textOriginal) return json(res, 400, { error: { message: 'parentId and textOriginal required' } }); const t = record('youtube', bodyJson.snippet.textOriginal, { replyTo: bodyJson.snippet.parentId }); return json(res, 200, { id: `Ugr${t.id}` }); }
    }

    // ---- TikTok Login Kit + Content Posting API ----
    if (path === '/tiktok/v2/auth/authorize/') {
      const qy = url.searchParams;
      if (qy.get('client_key') !== SANDBOX_CLIENT.id) return json(res, 400, { error: 'invalid_client_key' });
      if (!(qy.get('scope') || '').split(',').includes('video.publish')) return json(res, 400, { error: 'scope must be comma-separated and include video.publish' });
      const code = randomBytes(10).toString('hex'); codes.set(code, { redirect: qy.get('redirect_uri') });
      const to = new URL(qy.get('redirect_uri')); to.searchParams.set('code', code); to.searchParams.set('state', qy.get('state'));
      res.writeHead(302, { location: to.toString() }); return res.end();
    }
    if (path.startsWith('/tiktok/')) {
      const p = path.slice('/tiktok'.length);
      const ok = (data) => json(res, 200, { data, error: { code: 'ok', message: '', log_id: 'mock' } });
      if (p === '/v2/oauth/token/' && m === 'POST') {
        const f = new URLSearchParams(body.toString());
        if (f.get('client_key') !== SANDBOX_CLIENT.id || f.get('client_secret') !== SANDBOX_CLIENT.secret) return json(res, 401, { error: 'invalid_client' });
        if (f.get('grant_type') === 'authorization_code') { const c = codes.get(f.get('code')); codes.delete(f.get('code')); if (!c || c.redirect !== f.get('redirect_uri')) return json(res, 400, { error: 'invalid_grant' }); }
        else if (!(f.get('grant_type') === 'refresh_token' && f.get('refresh_token') === 'tt-refresh')) return json(res, 400, { error: 'invalid_grant' });
        const at = 'act.' + randomBytes(10).toString('hex'); ttTokens.add(at);
        return json(res, 200, { access_token: at, expires_in: 86400, open_id: 'tt-open-1', refresh_token: 'tt-refresh', refresh_expires_in: 31536000, scope: 'user.info.basic,video.publish', token_type: 'Bearer' });
      }
      if (p.startsWith('/upload/') && m === 'PUT') {
        const up = ttUploads.get(p.split('/').pop()); if (!up) return json(res, 404, { error: 'not found' });
        if (req.headers['content-range'] !== `bytes 0-${up.size - 1}/${up.size}` || body.length !== up.size) return json(res, 416, { error: 'bad content-range' });
        up.uploaded = true; res.writeHead(201); return res.end();
      }
      if (!ttTokens.has(bearer)) return json(res, 401, { data: {}, error: { code: 'access_token_invalid', message: 'The access token is invalid or not found in the request.' } });
      if (p === '/v2/user/info/') return ok({ user: { open_id: 'tt-open-1', display_name: 'Demo TikTok', username: 'demo_tt', avatar_url: 'https://tt.mock/a.jpg', follower_count: 15800 } });
      if (p === '/v2/post/publish/creator_info/query/' && m === 'POST') return ok({ creator_username: 'demo_tt', privacy_level_options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'], max_video_post_duration_sec: 600 });
      if (p === '/v2/post/publish/video/init/' && m === 'POST') {
        const si = bodyJson.source_info || {}; const pi = bodyJson.post_info || {};
        if (si.source !== 'FILE_UPLOAD' || !si.video_size || si.total_chunk_count !== 1) return json(res, 400, { data: {}, error: { code: 'invalid_params', message: 'bad source_info' } });
        if (!['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY', 'FOLLOWER_OF_CREATOR'].includes(pi.privacy_level)) return json(res, 400, { data: {}, error: { code: 'invalid_params', message: 'privacy_level required' } });
        const f = inject(pi.title); if (f) return json(res, Number(f), { data: {}, error: { code: 'internal_error', message: `Injected ${f}` } });
        const id = randomBytes(6).toString('hex'); ttUploads.set(id, { size: si.video_size, title: pi.title, privacy: pi.privacy_level, polls: 0 });
        return ok({ publish_id: `v_pub_file~v2.${id}`, upload_url: `http://${req.headers.host}/tiktok/upload/${id}` });
      }
      if (p === '/v2/post/publish/status/fetch/' && m === 'POST') {
        const up = ttUploads.get(String(bodyJson.publish_id || '').split('.').pop()); if (!up) return json(res, 400, { data: {}, error: { code: 'invalid_publish_id', message: 'unknown publish_id' } });
        if (!up.uploaded) return ok({ status: 'PROCESSING_UPLOAD' });
        if (++up.polls < 2) return ok({ status: 'PROCESSING_DOWNLOAD' });
        if (!up.post) up.post = record('tiktok', up.title, { videos: 1, privacy: up.privacy });
        return ok({ status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [Number('7400000000' + up.post.id)] });
      }
      if (p === '/v2/video/query/' && m === 'POST') return ok({ videos: (bodyJson.filters?.video_ids || []).map((id) => { const g = growth('t' + id); return { id, like_count: g.likes, comment_count: g.replies, share_count: g.reposts, view_count: g.likes * 55 }; }) });
    }

    // ---- inspection endpoints ----
    if (path === '/__mock/feed') return json(res, 200, feed);
    if (path === '/__mock/reset' && m === 'POST') { feed.length = 0; metricsCalls.clear(); return json(res, 200, { ok: true }); }
    if (path === '/__mock/demo') return json(res, 200, DEMO);
    if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<h1>Metricook mock platforms</h1><p>${feed.length} posts received.</p><pre>${feed.slice(-50).reverse().map((p) => `${p.at} [${p.network}] ${String(p.text).replace(/</g, '&lt;')}`).join('\n')}</pre>`); }

    // ---- Public trend sources (sandbox copies; real ones need no login) ----
    const T = [
      ['AI agents for small business', '50K+', 'How small teams use AI agents to save hours'],
      ['LinkedIn algorithm update', '20K+', 'LinkedIn changes how posts are ranked'],
      ['Creator economy 2027', '10K+', 'Creators shift to owned audiences'],
      ['World Cup qualifiers', '500K+', 'Match results'],
      ['Remote work policy', '20K+', 'Companies rethink office mandates'],
      ['Vibe coding', '10K+', 'Non-developers build apps with AI'],
    ];
    if (path === '/trends/google/trending/rss') {
      res.writeHead(200, { 'content-type': 'application/rss+xml' });
      return res.end(`<?xml version="1.0"?><rss xmlns:ht="https://trends.google.com/trending/rss"><channel>${T.map(([t, v, n], i) => `<item><title>${t}</title><ht:approx_traffic>${v}</ht:approx_traffic><ht:news_item><ht:news_item_title>${n}</ht:news_item_title><ht:news_item_url>https://news.example.com/${i}</ht:news_item_url></ht:news_item></item>`).join('')}</channel></rss>`);
    }
    if (path === '/mastodon/api/v1/trends/tags') return json(res, 200, ['ai', 'buildinpublic', 'marketing', 'football'].map((n, i) => ({ name: n, url: `https://mastodon.social/tags/${n}`, history: [{ day: '1', uses: String(400 - i * 80), accounts: '100' }, { day: '2', uses: String(300 - i * 50), accounts: '90' }] })));
    if (path === '/mastodon/api/v1/trends/statuses') return json(res, 200, [
      { url: 'https://mastodon.social/@a/1', content: '<p>The best AI marketing tools are the boring ones that save you an hour a day.</p>', favourites_count: 812, reblogs_count: 240, account: { acct: 'a' } },
      { url: 'https://mastodon.social/@b/2', content: '<p>Posting consistently for 90 days grew my audience more than any viral post.</p>', favourites_count: 530, reblogs_count: 120, account: { acct: 'b' } }]);
    if (path === '/bluesky/xrpc/app.bsky.unspecced.getTrendingTopics') return json(res, 200, { topics: [{ topic: 'AI agents', link: '/search?q=AI%20agents' }, { topic: 'Social media marketing', link: '/search?q=social%20media%20marketing' }, { topic: 'Football', link: '/search?q=football' }], suggested: [{ topic: 'Startups', link: '/search?q=startups' }] });
    if (path === '/hn/api/v1/search') { const qy = url.searchParams.get('query') || ''; return json(res, 200, { hits: [{ objectID: `1${qy.length}`, title: `Show HN: An open-source ${qy} toolkit`, url: `https://github.com/example/${encodeURIComponent(qy)}`, points: 312, num_comments: 98 }, { objectID: `2${qy.length}`, title: `What I learned growing a ${qy} newsletter to 10k`, url: null, points: 140, num_comments: 61 }] }); }

    // ---- Bluesky (AT Protocol XRPC) ----
    if (path.startsWith('/bluesky/xrpc/')) {
      const method = path.slice('/bluesky/xrpc/'.length);
      if (method === 'com.atproto.server.createSession') {
        if (!/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/.test(bodyJson.password || '')) return json(res, 401, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' });
        const jwt = randomBytes(12).toString('hex'); sessions.set(jwt, 1);
        return json(res, 200, { accessJwt: jwt, refreshJwt: 'r' + jwt, did: 'did:plc:demo123', handle: bodyJson.identifier.includes('@') ? 'demo.bsky.social' : bodyJson.identifier });
      }
      if (!sessions.has(bearer)) return json(res, 401, { error: 'InvalidToken', message: 'Bad token' });
      if (method === 'app.bsky.actor.getProfile') return json(res, 200, { did: 'did:plc:demo123', handle: 'demo.bsky.social', displayName: 'Demo Bluesky', followersCount: 1200 + feed.filter((p) => p.network === 'bluesky').length * 7 });
      if (method === 'com.atproto.repo.uploadBlob') {
        if (body.length > 1_000_000) return json(res, 400, { error: 'BlobTooLarge', message: 'max 1MB' });
        const cid = 'bafk' + randomBytes(8).toString('hex'); blobs.set(cid, body.length);
        return json(res, 200, { blob: { $type: 'blob', ref: { $link: cid }, mimeType: ct, size: body.length } });
      }
      if (method === 'com.atproto.repo.createRecord') {
        const rec = bodyJson.record || {};
        if (bodyJson.collection !== 'app.bsky.feed.post' || rec.$type !== 'app.bsky.feed.post' || typeof rec.text !== 'string' || !rec.createdAt) return json(res, 400, { error: 'InvalidRequest', message: 'Invalid record' });
        if ([...new Intl.Segmenter().segment(rec.text)].length > 300) return json(res, 400, { error: 'InvalidRequest', message: 'Record/text must not be longer than 300 graphemes' });
        for (const img of rec.embed?.images || []) if (!blobs.has(img.image?.ref?.$link)) return json(res, 400, { error: 'InvalidRequest', message: 'Unknown blob' });
        const f = inject(rec.text); if (f) return json(res, Number(f), { error: 'Injected', message: `Injected ${f}` });
        const p = record('bluesky', rec.text, { images: rec.embed?.images?.length || 0, facets: rec.facets?.length || 0 });
        return json(res, 200, { uri: `at://did:plc:demo123/app.bsky.feed.post/3k${p.id}`, cid: 'bafyrei' + p.id });
      }
      if (method === 'app.bsky.feed.getPosts') {
        return json(res, 200, { posts: url.searchParams.getAll('uris').map((uri) => { const g = growth(uri); return { uri, likeCount: g.likes, repostCount: g.reposts, replyCount: g.replies, quoteCount: 0 }; }) });
      }
    }

    // ---- Mastodon ----
    if (path.startsWith('/mastodon/api/')) {
      const p = path.slice('/mastodon'.length);
      if (p === '/api/v2/instance') return json(res, 200, { domain: 'mock.social', configuration: { statuses: { max_characters: 500 } } });
      if (bearer !== DEMO.mastodon.accessToken) return json(res, 401, { error: 'The access token is invalid' });
      if (p === '/api/v1/accounts/verify_credentials') return json(res, 200, { id: '109', username: 'demo', acct: 'demo', display_name: 'Demo Mastodon', followers_count: 340 });
      if (p === '/api/v2/media' && m === 'POST') { const fd = await form(req, body); const file = fd.get('file'); if (!file) return json(res, 422, { error: 'file missing' }); const id = nextId(); return json(res, 200, { id, type: 'image', url: `https://mock.social/m/${id}`, description: fd.get('description') }); }
      if (p === '/api/v1/statuses' && m === 'POST') {
        const key = req.headers['idempotency-key'];
        const dup = key && feed.find((x) => x.network === 'mastodon' && x.key === key);
        if (dup) return json(res, 200, { id: dup.id, url: `https://mock.social/@demo/${dup.id}` });
        if (!bodyJson.status && !bodyJson.media_ids?.length) return json(res, 422, { error: 'Validation failed: Text can\'t be blank' });
        if ([...(bodyJson.status || '')].length > 500) return json(res, 422, { error: 'Validation failed: Text character limit of 500 exceeded' });
        const f = inject(bodyJson.status); if (f) return json(res, Number(f), { error: `Injected ${f}` });
        const s = record('mastodon', bodyJson.status, { key, images: bodyJson.media_ids?.length || 0 });
        return json(res, 200, { id: s.id, url: `https://mock.social/@demo/${s.id}`, content: s.text });
      }
      const sm = p.match(/^\/api\/v1\/statuses\/(\w+)$/);
      if (sm) { if (!feed.find((x) => x.id === sm[1])) return json(res, 404, { error: 'Record not found' }); const g = growth('m' + sm[1]); return json(res, 200, { id: sm[1], favourites_count: g.likes, reblogs_count: g.reposts, replies_count: g.replies }); }
    }

    // ---- Telegram Bot API ----
    const tg = path.match(/^\/telegram\/bot([^/]+)\/(\w+)$/);
    if (tg) {
      if (tg[1] !== DEMO.telegram.botToken) return json(res, 401, { ok: false, error_code: 401, description: 'Unauthorized' });
      const params = ct.includes('multipart') ? Object.fromEntries((await form(req, body)).entries()) : { ...Object.fromEntries(url.searchParams), ...bodyJson };
      if (params.chat_id && params.chat_id !== DEMO.telegram.chatId) return json(res, 400, { ok: false, error_code: 400, description: 'Bad Request: chat not found' });
      const t = tg[2];
      if (t === 'getMe') return json(res, 200, { ok: true, result: { id: 123456, is_bot: true, username: 'metricook_demo_bot' } });
      if (t === 'getChat') return json(res, 200, { ok: true, result: { id: -1001234567890, type: 'channel', title: 'Metricook Demo', username: 'metricook_demo' } });
      if (t === 'getChatMemberCount') return json(res, 200, { ok: true, result: 85 + feed.filter((p) => p.network === 'telegram').length });
      const text = params.text ?? params.caption ?? (params.media ? JSON.parse(params.media)[0]?.caption : '');
      const f = inject(text); if (f) return json(res, Number(f), { ok: false, error_code: Number(f), description: `Injected ${f}` });
      if (t === 'sendMessage') { if ([...(text || '')].length > 4096) return json(res, 400, { ok: false, error_code: 400, description: 'Bad Request: message is too long' }); const p = record('telegram', text); return json(res, 200, { ok: true, result: { message_id: Number(p.id), text } }); }
      if (t === 'sendPhoto') { if (!(params.photo instanceof Blob)) return json(res, 400, { ok: false, description: 'photo missing' }); const p = record('telegram', text, { images: 1 }); return json(res, 200, { ok: true, result: { message_id: Number(p.id) } }); }
      if (t === 'sendMediaGroup') { const items = JSON.parse(params.media); for (const it of items) if (!(params[it.media.replace('attach://', '')] instanceof Blob)) return json(res, 400, { ok: false, description: 'attachment missing' }); const p = record('telegram', text, { images: items.length }); return json(res, 200, { ok: true, result: items.map((_, i) => ({ message_id: Number(p.id) + i })) }); }
    }

    // ---- X OAuth 2.0 (authorization code + PKCE, rotating refresh tokens) ----
    if (path === '/x/i/oauth2/authorize') {
      if (url.searchParams.get('code_challenge_method') !== 'S256') return json(res, 400, { error: 'PKCE S256 required' });
      for (const sc of ['tweet.write', 'media.write', 'offline.access']) if (!(url.searchParams.get('scope') || '').split(' ').includes(sc)) return json(res, 400, { error: `missing scope ${sc}` });
      return redirectWithCode(res, url);
    }
    if (path === '/x/2/oauth2/token' && m === 'POST') {
      const basic = Buffer.from((req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
      if (basic !== `${SANDBOX_CLIENT.id}:${SANDBOX_CLIENT.secret}`) return json(res, 401, { error: 'unauthorized_client' });
      const f = new URLSearchParams(body.toString());
      if (f.get('grant_type') === 'authorization_code') {
        const c = codes.get(f.get('code')); codes.delete(f.get('code'));
        if (!c || c.redirect !== f.get('redirect_uri')) return json(res, 400, { error: 'invalid_grant' });
        if (createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== c.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
      } else if (f.get('grant_type') === 'refresh_token') {
        if (!xRefresh.delete(f.get('refresh_token'))) return json(res, 400, { error: 'invalid_request', error_description: 'Value passed for the token was invalid.' });
      } else return json(res, 400, { error: 'unsupported_grant_type' });
      const at = 'x2-' + randomBytes(12).toString('hex'); const rt = 'xr-' + randomBytes(12).toString('hex');
      xTokens.add(at); xRefresh.add(rt);
      // Short expiry on purpose so tests exercise refresh + rotation on every call.
      return json(res, 200, { token_type: 'bearer', expires_in: 60, access_token: at, refresh_token: rt, scope: 'tweet.read tweet.write users.read media.write offline.access' });
    }

    // ---- X API v2 (OAuth 1.0a user context or OAuth 2.0 user token) ----
    if (path.startsWith('/x/2/')) {
      const full = `http://${req.headers.host}${req.url}`;
      if (!xTokens.has(bearer) && !verifyOAuth1(req, full)) return json(res, 401, { title: 'Unauthorized', detail: 'Unauthorized', status: 401 });
      const p = path.slice(2);
      if (p === '/2/media/upload' && m === 'POST') {
        const fd = await form(req, body);
        const file = fd.get('media');
        if (!(file instanceof Blob)) return json(res, 400, { title: 'Invalid Request', detail: 'media is required' });
        if (!['tweet_image', 'tweet_gif'].includes(fd.get('media_category'))) return json(res, 400, { title: 'Invalid Request', detail: 'media_category is required' });
        if (file.size > 5_000_000) return json(res, 400, { title: 'Invalid Request', detail: 'image too large' });
        const id = String(1900000000000000000n + BigInt(++seq)); xMedia.add(id);
        return json(res, 200, { data: { id, media_key: `3_${id}`, size: file.size, expires_after_secs: 86400 } });
      }
      if (p === '/2/media/metadata' && m === 'POST') return xMedia.has(bodyJson.id) ? json(res, 200, { data: { associated_metadata: true } }) : json(res, 400, { title: 'bad media id' });
      if (p === '/2/users/me') return json(res, 200, { data: { id: '42', name: 'Demo X', username: 'demo_x', public_metrics: { followers_count: 980 } } });
      if (p === '/2/tweets' && m === 'POST') {
        const text = bodyJson.text || '';
        if (!text) return json(res, 400, { title: 'Invalid Request', detail: 'text required' });
        const f = inject(text); if (f) return json(res, Number(f), { title: 'Injected', detail: `Injected ${f}` });
        const ids = bodyJson.media?.media_ids || [];
        if (ids.length > 4 || ids.some((i) => !xMedia.has(i))) return json(res, 400, { title: 'Invalid Request', detail: 'Your media IDs are invalid.' });
        const t = record('x', text, { images: ids.length });
        return json(res, 201, { data: { id: t.id, text } });
      }
      if (p === '/2/tweets' && m === 'GET') return json(res, 200, { data: (url.searchParams.get('ids') || '').split(',').filter(Boolean).map((id) => { const g = growth('x' + id); return { id, public_metrics: { like_count: g.likes, retweet_count: g.reposts, reply_count: g.replies, quote_count: 0, impression_count: g.views } }; }) });
    }

    // ---- LinkedIn OAuth 2.0 (3-legged, no PKCE, 60-day tokens) ----
    if (path === '/linkedin/oauth/v2/authorization') {
      if (!(url.searchParams.get('scope') || '').split(' ').includes('w_member_social')) return json(res, 400, { error: 'missing w_member_social' });
      return redirectWithCode(res, url);
    }
    if (path === '/linkedin/oauth/v2/accessToken' && m === 'POST') {
      const f = new URLSearchParams(body.toString());
      const c = codes.get(f.get('code')); codes.delete(f.get('code'));
      if (f.get('client_secret') !== SANDBOX_CLIENT.secret || !c || c.redirect !== f.get('redirect_uri')) return json(res, 400, { error: 'invalid_request', error_description: 'Unable to retrieve access token' });
      const at = 'li-' + randomBytes(12).toString('hex'); liTokens.add(at);
      return json(res, 200, { access_token: at, expires_in: 5184000, scope: 'openid,profile,w_member_social', token_type: 'Bearer' });
    }
    // ---- LinkedIn ----
    if (path.startsWith('/linkedin/')) {
      if (!liTokens.has(bearer)) return json(res, 401, { status: 401, message: 'Invalid access token' });
      const p = path.slice('/linkedin'.length);
      const restOk = /^\d{6}$/.test(req.headers['linkedin-version'] || '') && req.headers['x-restli-protocol-version'] === '2.0.0';
      if (p === '/rest/images' && url.searchParams.get('action') === 'initializeUpload' && m === 'POST') {
        if (!restOk) return json(res, 426, { status: 426, message: 'LinkedIn-Version header required' });
        if (bodyJson.initializeUploadRequest?.owner !== 'urn:li:person:abc123') return json(res, 403, { status: 403, message: 'Not enough permissions for owner' });
        const id = 'C4E' + randomBytes(6).toString('hex'); liImages.set(`urn:li:image:${id}`, false);
        return json(res, 200, { value: { uploadUrlExpiresAt: Date.now() + 3600e3, uploadUrl: `http://${req.headers.host}/linkedin/dms-uploads/${id}`, image: `urn:li:image:${id}` } });
      }
      const up = p.match(/^\/dms-uploads\/(\w+)$/);
      if (up && m === 'PUT') { if (!body.length) return json(res, 400, { message: 'empty' }); liImages.set(`urn:li:image:${up[1]}`, true); res.writeHead(201); return res.end(); }
      const im = p.match(/^\/rest\/images\/(.+)$/);
      if (im && m === 'GET') { const urn = decodeURIComponent(im[1]); if (!liImages.has(urn)) return json(res, 404, { message: 'not found' }); return json(res, 200, { id: urn, status: liImages.get(urn) ? 'AVAILABLE' : 'WAITING_UPLOAD' }); }
      if (p === '/v2/userinfo') return json(res, 200, { sub: 'abc123', name: 'Demo LinkedIn', picture: null });
      if (p === '/rest/posts' && m === 'POST') {
        if (!/^\d{6}$/.test(req.headers['linkedin-version'] || '')) return json(res, 426, { status: 426, message: 'LinkedIn-Version header required' });
        if (req.headers['x-restli-protocol-version'] !== '2.0.0') return json(res, 400, { status: 400, message: 'X-Restli-Protocol-Version required' });
        if (bodyJson.author !== 'urn:li:person:abc123' || bodyJson.lifecycleState !== 'PUBLISHED' || !bodyJson.distribution) return json(res, 422, { status: 422, message: 'Invalid post body' });
        const imgs = bodyJson.content?.media ? [bodyJson.content.media] : bodyJson.content?.multiImage?.images || [];
        if (bodyJson.content?.multiImage && (imgs.length < 2 || imgs.length > 20)) return json(res, 422, { status: 422, message: 'multiImage needs 2 to 20 images' });
        if (imgs.some((i) => liImages.get(i.id) !== true)) return json(res, 422, { status: 422, message: 'Image not uploaded' });
        const f = inject(bodyJson.commentary.replace(/\\/g, '')); if (f) return json(res, Number(f), { status: Number(f), message: `Injected ${f}` });
        const t = record('linkedin', bodyJson.commentary, { images: imgs.length });
        res.writeHead(201, { 'x-restli-id': `urn:li:share:${t.id}` }); return res.end();
      }
    }

    // ---- Meta Graph (Facebook Pages + Instagram) ----
    const gm = path.match(/^\/graph\/v\d+\.\d+\/([^/]+)(?:\/(\w+))?$/);
    if (gm) {
      const params = ct.includes('multipart') ? Object.fromEntries((await form(req, body)).entries()) : { ...Object.fromEntries(url.searchParams), ...bodyJson };
      if (params.access_token !== DEMO.facebook.accessToken) return json(res, 400, { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190 } });
      const [, node, edge] = gm;
      if (node === DEMO.facebook.pageId && !edge && m === 'GET') return json(res, 200, { id: node, name: 'Demo Page', username: 'demopage', followers_count: 5100 });
      if (node === DEMO.instagram.igUserId && !edge && m === 'GET') return json(res, 200, { id: node, username: 'demo_ig', name: 'Demo IG', followers_count: 2300 });
      if (node === DEMO.facebook.pageId && edge === 'feed' && m === 'POST') {
        const f = inject(params.message); if (f) return json(res, Number(f), { error: { message: `Injected ${f}`, code: Number(f) } });
        for (const a of params.attached_media || []) if (!fbPhotos.has(a.media_fbid)) return json(res, 400, { error: { message: 'Invalid media_fbid' } });
        const t = record('facebook', params.message, { images: (params.attached_media || []).length });
        return json(res, 200, { id: `${node}_${t.id}` });
      }
      if (node === DEMO.facebook.pageId && edge === 'photos' && m === 'POST') {
        if (!(params.source instanceof Blob) && !params.url) return json(res, 400, { error: { message: 'source or url required' } });
        const id = nextId(); fbPhotos.set(id, 1);
        if (params.published === 'false') return json(res, 200, { id });
        const f = inject(params.message); if (f) return json(res, Number(f), { error: { message: `Injected ${f}` } });
        const t = record('facebook', params.message, { images: 1 });
        return json(res, 200, { id, post_id: `${node}_${t.id}` });
      }
      if (node === DEMO.instagram.igUserId && edge === 'media' && m === 'POST') {
        if (params.media_type === 'CAROUSEL') { for (const c of String(params.children).split(',')) if (!ig.has(c)) return json(res, 400, { error: { message: 'bad child' } }); }
        else if (!/^https?:\/\//.test(params.image_url || '')) return json(res, 400, { error: { message: 'image_url must be a public URL' } });
        const id = nextId(); ig.set(id, { caption: params.caption, polls: 0, children: params.children });
        return json(res, 200, { id });
      }
      if (node === DEMO.instagram.igUserId && edge === 'media_publish' && m === 'POST') {
        const c = ig.get(params.creation_id); if (!c) return json(res, 400, { error: { message: 'Invalid creation_id' } });
        const f = inject(c.caption); if (f) return json(res, Number(f), { error: { message: `Injected ${f}` } });
        const t = record('instagram', c.caption, { images: c.children ? c.children.split(',').length : 1 });
        return json(res, 200, { id: t.id });
      }
      if (ig.has(node) && url.searchParams.get('fields') === 'status_code') { const c = ig.get(node); c.polls++; return json(res, 200, { status_code: c.polls >= 2 ? 'FINISHED' : 'IN_PROGRESS', id: node }); }
      if (m === 'GET') {
        const fields = url.searchParams.get('fields') || '';
        const post = feed.find((x) => x.id === node || `${DEMO.facebook.pageId}_${x.id}` === node);
        if (!post) return json(res, 404, { error: { message: 'Unsupported get request', code: 100 } });
        const g = growth('g' + node);
        if (fields === 'permalink') return json(res, 200, { permalink: `https://www.instagram.com/p/MOCK${node}/` });
        if (fields.includes('like_count')) return json(res, 200, { like_count: g.likes, comments_count: g.replies });
        return json(res, 200, { reactions: { summary: { total_count: g.likes } }, comments: { summary: { total_count: g.replies } }, shares: { count: g.reposts } });
      }
    }
    return json(res, 404, { error: 'mock: no such endpoint', path });
  }

  return { feed, server: createServer((req, res) => handle(req, res).catch((e) => json(res, 500, { error: String(e) }))) };
}

export function startMock(port = 4010) {
  const mock = createMock();
  return new Promise((resolve) => mock.server.listen(port, '127.0.0.1', () => { console.log(`Mock platforms on http://127.0.0.1:${mock.server.address().port}`); resolve(mock); }));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) startMock(Number(process.env.MOCK_PORT || 4010));
