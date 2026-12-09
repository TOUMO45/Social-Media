import { request, ProviderError, sleep } from './http.js';

const DEFAULT = 'https://api.linkedin.com';
const VERSION = () => process.env.LINKEDIN_VERSION || '202611';

// "little text" format used by the Posts API: reserved characters must be escaped.
export const escapeLittleText = (s) => s.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => '\\' + c);
const restHeaders = (c) => ({ authorization: `Bearer ${c.accessToken}`, 'linkedin-version': VERSION(), 'x-restli-protocol-version': '2.0.0' });

export default {
  id: 'linkedin', name: 'LinkedIn', color: '#0a66c2',
  limit: 3000, countText: (s) => [...s].length,
  media: { max: 20, types: ['image/jpeg', 'image/png', 'image/gif'], maxBytes: 10_000_000, required: false },
  metricsSupported: false,
  fields: [
    { key: 'accessToken', label: 'Access token', secret: true, help: 'LinkedIn developer portal → OAuth token generator, scopes: openid profile w_member_social. Valid 60 days.' },
  ],
  oauth: {
    env: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
    scopes: ['openid', 'profile', 'w_member_social'],
    authorizeUrl: (base) => (base ? `${base}/oauth/v2/authorization` : 'https://www.linkedin.com/oauth/v2/authorization'),
    tokenUrl: (base) => (base ? `${base}/oauth/v2/accessToken` : 'https://www.linkedin.com/oauth/v2/accessToken'),
    pkce: false,
    async exchange({ code, redirectUri, client, base }) {
      const t = await request(this.tokenUrl(base), {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: client.clientId, client_secret: client.clientSecret }).toString(),
      });
      if (!t.access_token) throw new ProviderError('LinkedIn did not return an access token');
      // Standard apps get 60-day tokens and no refresh token: the user logs in again when it expires.
      return { oauth2: true, accessToken: t.access_token, refreshToken: t.refresh_token || null,
        expiresAt: t.expires_in ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null, ...(base ? { baseUrl: base } : {}) };
    },
  },
  async connect(creds) {
    if (!creds.accessToken) throw new ProviderError('Access token is required');
    const me = await request(`${creds.baseUrl || DEFAULT}/v2/userinfo`, { headers: { authorization: `Bearer ${creds.accessToken}` } });
    return { handle: me.name, display_name: me.name, avatar: me.picture || null, external_id: me.sub, followers: null,
      credentials: { ...creds, author: `urn:li:person:${me.sub}` } };
  },
  async publish({ creds, text, media }) {
    if (creds.expiresAt && Date.parse(creds.expiresAt) < Date.now()) throw new ProviderError('LinkedIn login expired (60 days). Log in with LinkedIn again.', { status: 401 });
    const base = creds.baseUrl || DEFAULT;
    const images = [];
    for (const m of media) {
      const init = await request(`${base}/rest/images?action=initializeUpload`, { method: 'POST', headers: restHeaders(creds), json: { initializeUploadRequest: { owner: creds.author } } });
      const { uploadUrl, image } = init.value || {};
      if (!uploadUrl || !image) throw new ProviderError('LinkedIn did not return an upload URL');
      await request(uploadUrl, { method: 'PUT', headers: { authorization: `Bearer ${creds.accessToken}`, 'content-type': 'application/octet-stream' }, body: m.bytes, timeoutMs: 120000 });
      // Wait until LinkedIn has processed the image (usually instant).
      for (let i = 0; i < 10; i++) {
        const st = await request(`${base}/rest/images/${encodeURIComponent(image)}`, { headers: restHeaders(creds) }).catch(() => null);
        if (!st || st.status === 'AVAILABLE') break;
        if (st.status === 'PROCESSING_FAILED') throw new ProviderError('LinkedIn could not process the image');
        await sleep(1000);
      }
      images.push({ id: image, altText: (m.alt || '').slice(0, 4086) });
    }
    const body = { author: creds.author, commentary: escapeLittleText(text), visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false };
    if (images.length === 1) body.content = { media: images[0] };
    if (images.length > 1) body.content = { multiImage: { images } };
    const r = await request(`${base}/rest/posts`, { method: 'POST', raw: true, headers: restHeaders(creds), json: body });
    const urn = r.headers.get('x-restli-id') || r.data?.id;
    if (!urn) throw new ProviderError('LinkedIn did not return a post id');
    return { remote_id: urn, remote_url: `https://www.linkedin.com/feed/update/${urn}/` };
  },
  async metrics() { return { posts: {}, followers: null }; }, // needs Community Management API (review)
};
