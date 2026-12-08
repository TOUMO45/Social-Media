import { request, ProviderError } from './http.js';

const DEFAULT = 'https://api.linkedin.com';
const VERSION = () => process.env.LINKEDIN_VERSION || '202511';

// "little text" format used by the Posts API: reserved characters must be escaped.
export const escapeLittleText = (s) => s.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => '\\' + c);

export default {
  id: 'linkedin', name: 'LinkedIn', color: '#0a66c2',
  limit: 3000, countText: (s) => [...s].length,
  media: { max: 0, types: [], maxBytes: 0, required: false },
  metricsSupported: false,
  fields: [
    { key: 'accessToken', label: 'Access token', secret: true, help: 'LinkedIn developer portal → OAuth token generator, scopes: openid profile w_member_social. Valid 60 days.' },
  ],
  async connect(creds) {
    if (!creds.accessToken) throw new ProviderError('Access token is required');
    const me = await request(`${creds.baseUrl || DEFAULT}/v2/userinfo`, { headers: { authorization: `Bearer ${creds.accessToken}` } });
    return { handle: me.name, display_name: me.name, avatar: me.picture || null, external_id: me.sub, followers: null,
      credentials: { ...creds, author: `urn:li:person:${me.sub}` } };
  },
  async publish({ creds, text }) {
    const r = await request(`${creds.baseUrl || DEFAULT}/rest/posts`, {
      method: 'POST', raw: true,
      headers: { authorization: `Bearer ${creds.accessToken}`, 'linkedin-version': VERSION(), 'x-restli-protocol-version': '2.0.0' },
      json: { author: creds.author, commentary: escapeLittleText(text), visibility: 'PUBLIC',
        distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false },
    });
    const urn = r.headers.get('x-restli-id') || r.data?.id;
    if (!urn) throw new ProviderError('LinkedIn did not return a post id');
    return { remote_id: urn, remote_url: `https://www.linkedin.com/feed/update/${urn}/` };
  },
  async metrics() { return { posts: {}, followers: null }; }, // needs Community Management API (review)
};
