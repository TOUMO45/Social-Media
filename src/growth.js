// AI Growth Strategist: your own performance + live trend sources + your niche → ranked post ideas with drafts.
// Every number shown to the user comes from real data (your posts, or the named trend source). Sandbox data is labeled.
import { request } from './providers/http.js';
import { providers } from './providers/index.js';
import { config } from './config.js';
import { claude, trimTo } from './ai.js';
import { localParts } from './time.js';

const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DEFAULT_PROFILE = { niche: '', audience: '', goals: 'Grow followers and engagement organically', tone: 'Helpful, confident, human', keywords: [], geo: 'US', language: 'English', sandboxTrends: false };

export function readProfile(brand) {
  let p = {}; try { p = JSON.parse(brand.profile_json || '{}'); } catch { /* default */ }
  return { ...DEFAULT_PROFILE, ...p };
}
export function cleanProfile(input) {
  const str = (v, n) => String(v ?? '').slice(0, n).trim();
  const kws = (Array.isArray(input.keywords) ? input.keywords : String(input.keywords || '').split(','))
    .map((k) => str(k, 40).toLowerCase()).filter(Boolean).slice(0, 15);
  return { niche: str(input.niche, 200), audience: str(input.audience, 300), goals: str(input.goals, 300), tone: str(input.tone, 120),
    keywords: kws, geo: /^[A-Z]{2}$/.test(input.geo || '') ? input.geo : 'US', language: str(input.language, 40) || 'English', sandboxTrends: !!input.sandboxTrends };
}

// ---------------- performance analysis (real data only) ----------------
export function analyze(db, brand, days = 90) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const rows = db.prepare(`SELECT t.*, a.network, a.handle, a.followers, p.body, p.media_ids FROM post_targets t JOIN accounts a ON a.id=t.account_id JOIN posts p ON p.id=t.post_id
    WHERE a.brand_id=? AND t.status='published' AND t.published_at>=?`).all(brand.id, since);
  const posts = rows.map((t) => {
    const text = t.body_override || t.body || '';
    const eng = (t.likes || 0) + (t.reposts || 0) + (t.replies || 0);
    return { network: t.network, handle: t.handle, text, url: t.remote_url, published_at: t.published_at, likes: t.likes, reposts: t.reposts, replies: t.replies, views: t.views, eng, measured: !!t.metrics_at,
      rate: t.followers ? eng / t.followers : null,
      f: { media: JSON.parse(t.media_ids || '[]').length > 0, link: /https?:\/\//.test(text), hashtag: /(^|\s)#\w/.test(text), question: /\?/.test(text), short: [...text].length < 120, long: [...text].length > 400, list: /(^|\n)\s*([-•*]|\d+[.)])\s/.test(text) } };
  });
  const measured = posts.filter((p) => p.measured);
  const avg = (arr) => (arr.length ? arr.reduce((s, p) => s + p.eng, 0) / arr.length : 0);
  const base = avg(measured);
  const LABEL = { media: 'posts with images', link: 'posts with a link', hashtag: 'posts with hashtags', question: 'posts that ask a question', short: 'short posts (<120 chars)', long: 'long posts (>400 chars)', list: 'list-style posts' };
  const insights = [];
  if (measured.length >= 4 && base > 0) {
    for (const k of Object.keys(LABEL)) {
      const yes = measured.filter((p) => p.f[k]); const no = measured.filter((p) => !p.f[k]);
      if (yes.length < 2 || no.length < 2) continue;
      const lift = avg(yes) / Math.max(avg(no), 0.01);
      if (lift >= 1.25 || lift <= 0.8) insights.push({ kind: 'format', feature: k, title: `${LABEL[k][0].toUpperCase() + LABEL[k].slice(1)} get ${lift >= 1 ? `${lift.toFixed(1)}× more` : `${Math.round((1 - lift) * 100)}% less`} engagement`, evidence: `${avg(yes).toFixed(1)} vs ${avg(no).toFixed(1)} average engagements (${yes.length} vs ${no.length} posts)`, lift: +lift.toFixed(2), n: yes.length + no.length });
    }
    const byNet = {};
    for (const p of measured) (byNet[p.network] ||= []).push(p);
    const nets = Object.entries(byNet).map(([n, arr]) => ({ network: n, avg: avg(arr), posts: arr.length })).sort((a, b) => b.avg - a.avg);
    if (nets.length > 1) insights.push({ kind: 'network', title: `${providers[nets[0].network]?.name} is your strongest network`, evidence: `${nets[0].avg.toFixed(1)} avg engagements per post vs ${nets[nets.length - 1].avg.toFixed(1)} on ${providers[nets[nets.length - 1].network]?.name}`, n: measured.length });
    const slot = {};
    for (const p of measured) { const lp = localParts(new Date(p.published_at), brand.tz); const k = `${lp.wd}-${lp.h}`; (slot[k] ||= []).push(p); }
    const best = Object.entries(slot).filter(([, a]) => a.length >= 2).map(([k, a]) => ({ k, avg: avg(a), n: a.length })).sort((a, b) => b.avg - a.avg)[0];
    if (best) { const [wd, h] = best.k.split('-').map(Number); insights.push({ kind: 'time', title: `Your best slot: ${WD[wd]} around ${String(h).padStart(2, '0')}:00 (${brand.tz})`, evidence: `${best.avg.toFixed(1)} avg engagements over ${best.n} posts`, weekday: wd, hour: h, n: best.n }); }
  }
  const weeks = Math.max(1, days / 7);
  const perWeek = posts.length / weeks;
  insights.push({ kind: 'cadence', title: perWeek < 3 ? `You post ${perWeek.toFixed(1)} times a week: consistency is your biggest growth lever` : `You post ${perWeek.toFixed(1)} times a week`, evidence: `${posts.length} posts published in the last ${days} days`, n: posts.length });
  const top = [...measured].sort((a, b) => b.eng - a.eng).slice(0, 5);
  return {
    days, posts: posts.length, measured: measured.length, avgEngagement: +base.toFixed(2),
    confidence: measured.length >= 20 ? 'good' : measured.length >= 6 ? 'early' : 'not enough data',
    insights, top: top.map(({ f, ...p }) => p),
  };
}

// ---------------- trend sources ----------------
const cache = new Map();
const stripHtml = (s) => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
const xmlTag = (block, tag) => (block.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`)) || [])[1]?.trim() || '';

function sourceBases(sandbox) {
  const m = config.mockUrl;
  return sandbox && m ? { google: `${m}/trends/google`, mastodon: `${m}/mastodon`, bluesky: `${m}/bluesky`, hn: `${m}/hn` }
    : { google: 'https://trends.google.com', mastodon: 'https://mastodon.social', bluesky: 'https://public.api.bsky.app', hn: 'https://hn.algolia.com' };
}

const SOURCES = {
  async google(b, prof) {
    const xml = await request(`${b.google}/trending/rss?geo=${prof.geo}`, { timeoutMs: 8000 });
    return String(xml).split('<item>').slice(1).slice(0, 25).map((it) => ({ title: stripHtml(xmlTag(it, 'title')), url: xmlTag(it, 'ht:news_item_url') || `https://trends.google.com/trends/explore?q=${encodeURIComponent(stripHtml(xmlTag(it, 'title')))}&geo=${prof.geo}`,
      context: stripHtml(xmlTag(it, 'ht:news_item_title')), metric: xmlTag(it, 'ht:approx_traffic'), metricLabel: 'searches', kind: 'search trend' }));
  },
  async mastodon(b) {
    const [tags, statuses] = await Promise.all([request(`${b.mastodon}/api/v1/trends/tags?limit=20`, { timeoutMs: 8000 }), request(`${b.mastodon}/api/v1/trends/statuses?limit=20`, { timeoutMs: 8000 })]);
    return [
      ...tags.map((t) => ({ title: `#${t.name}`, url: t.url, metric: (t.history || []).slice(0, 2).reduce((s, h) => s + Number(h.uses || 0), 0), metricLabel: 'uses in 2 days', kind: 'hashtag' })),
      ...statuses.map((s) => ({ title: stripHtml(s.content).slice(0, 220), url: s.url, metric: (s.favourites_count || 0) + (s.reblogs_count || 0), metricLabel: 'likes + boosts', kind: 'trending post', author: s.account?.acct })),
    ];
  },
  async bluesky(b) {
    const r = await request(`${b.bluesky}/xrpc/app.bsky.unspecced.getTrendingTopics?limit=25`, { timeoutMs: 8000 });
    return [...(r.topics || []), ...(r.suggested || [])].map((t) => ({ title: t.displayName || t.topic, url: t.link?.startsWith('http') ? t.link : `https://bsky.app${t.link || `/search?q=${encodeURIComponent(t.topic)}`}`, context: t.description || '', metric: null, metricLabel: '', kind: 'topic' }));
  },
  async hn(b, prof) {
    const kws = prof.keywords.slice(0, 3);
    if (!kws.length) return [];
    const since = Math.floor(Date.now() / 1000) - 7 * 86400;
    const res = await Promise.all(kws.map((k) => request(`${b.hn}/api/v1/search?query=${encodeURIComponent(k)}&tags=story&numericFilters=created_at_i>${since}&hitsPerPage=10`, { timeoutMs: 8000 })));
    const seen = new Set();
    return res.flatMap((r) => r.hits || []).filter((h) => !seen.has(h.objectID) && seen.add(h.objectID)).map((h) => ({ title: h.title, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, metric: h.points, metricLabel: 'points', kind: 'story', context: `${h.num_comments || 0} comments on Hacker News` }));
  },
};
const SOURCE_NAMES = { google: 'Google Trends', mastodon: 'Mastodon (mastodon.social)', bluesky: 'Bluesky', hn: 'Hacker News' };

// Lowercase words of a text. camelCase splitting turns hashtags into words ("#AIMarketing" → ai, marketing).
const words = (s, splitCamel = false) => (splitCamel ? String(s || '').replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2') : String(s || ''))
  .toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const plurals = (w) => [w, `${w}s`, `${w}es`, ...(w.endsWith('y') ? [`${w.slice(0, -1)}ies`] : [])];

/** A keyword matches whole words only (a plain plural is fine), so "ai" does not match "mountain" or "emails".
 *  The text is checked as written and with camelCase split, so both "LinkedIn" and "#AIMarketing" match. */
export function relevance(item, prof) {
  const text = `${item.title} ${item.context || ''}`;
  const hays = [words(text), words(text, true)];
  const terms = [...prof.keywords, ...words(prof.niche).filter((w) => w.length > 3)];
  const hits = [...new Set(terms)].filter((term) => {
    const k = words(term);
    if (!k.length) return false;
    const last = new Set(plurals(k[k.length - 1]));
    return hays.some((hay) => {
      for (let i = 0; i + k.length <= hay.length; i++) {
        if (k.slice(0, -1).every((w, j) => hay[i + j] === w) && last.has(hay[i + k.length - 1])) return true;
      }
      return false;
    });
  });
  return { score: Math.min(1, hits.length / 2), matched: hits };
}

export async function trends(prof) {
  const sandbox = !!(prof.sandboxTrends && config.mockUrl);
  const key = JSON.stringify([prof.geo, prof.keywords, prof.niche, sandbox]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.data;
  const b = sourceBases(sandbox);
  const results = await Promise.all(Object.entries(SOURCES).map(async ([id, fn]) => {
    try { return { id, name: SOURCE_NAMES[id], ok: true, items: await fn(b, prof) }; }
    catch (e) { return { id, name: SOURCE_NAMES[id], ok: false, error: e.message, items: [] }; }
  }));
  const items = results.flatMap((r) => r.items.map((it) => ({ ...it, source: r.id, sourceName: r.name, sandbox, ...relevance(it, prof) })))
    .filter((it) => it.title && /^https?:\/\//.test(it.url || ''));
  // Momentum: rank within source so different metrics are comparable.
  for (const src of Object.keys(SOURCES)) {
    const arr = items.filter((i) => i.source === src);
    arr.forEach((it, idx) => { it.momentum = arr.length > 1 ? +(1 - idx / (arr.length - 1)).toFixed(2) : 1; });
  }
  items.forEach((it) => { it.rank = +(it.score * 0.7 + it.momentum * 0.3).toFixed(3); });
  items.sort((a, b2) => b2.rank - a.rank);
  const data = { fetchedAt: new Date().toISOString(), sandbox, sources: results.map(({ items: i, ...r }) => ({ ...r, count: i.length })), items: items.slice(0, 80), relevant: items.filter((i) => i.score > 0).slice(0, 20) };
  cache.set(key, { at: Date.now(), data });
  return data;
}

// ---------------- strategist ----------------
export async function strategy({ prof, perf, trend, networks, brandTz }) {
  const nets = [...new Set(networks)].filter((n) => providers[n]);
  const trendPool = (trend.relevant.length ? trend.relevant : trend.items).slice(0, 15);
  if (!config.anthropicKey) return rulesStrategy({ prof, perf, trendPool, nets, brandTz });
  const system = `You are a senior social media growth strategist. You get a brand's niche profile, an analysis of its own published posts (real numbers), and trending items from named public sources. Produce a practical organic growth plan.
Rules:
- Only use facts present in the input. Never invent statistics, follower counts, quotes or events. If performance data is thin, say so.
- Every idea that rides a trend must set "trend_url" to the exact url of one provided trend item; otherwise null.
- Drafts must be ready to post, in ${prof.language}, in the brand tone, and within each network's character limit: ${nets.map((n) => `${n}=${providers[n].limit}`).join(', ')}.
- Only use these networks: ${nets.join(', ') || 'none connected; still suggest for x and linkedin'}.
Return JSON only, with this shape:
{"summary":"3-4 sentences","positioning":"one sentence","pillars":[{"name":"","why":""}],"insights":[{"title":"","evidence":""}],"ideas":[{"title":"","network":"","format":"text|image|thread|poll-style question|carousel","why_now":"","trend_url":null,"hook":"","draft":"","hashtags":[""],"best_time":"","score":0}],"next_7_days":[{"day":"Monday","network":"","idea":0}]}
Give 6 to 8 ideas, scored 1-100 by expected organic reach for this brand.`;
  const input = { profile: prof, connected_networks: nets, timezone: brandTz,
    performance: { posts: perf.posts, measured: perf.measured, confidence: perf.confidence, avg_engagement: perf.avgEngagement, insights: perf.insights, top_posts: perf.top.map((p) => ({ network: p.network, text: p.text.slice(0, 400), likes: p.likes, reposts: p.reposts, replies: p.replies })) },
    trends: trendPool.map((t) => ({ title: t.title, context: t.context, source: t.sourceName, metric: t.metric ? `${t.metric} ${t.metricLabel}` : null, url: t.url, matched_keywords: t.matched })) };
  const raw = await claude(system, JSON.stringify(input), 6000, 150000);
  let out;
  try { out = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { throw new Error('The AI answer was not valid JSON. Try again.'); }
  return { source: 'claude', ...verify(out, nets, trendPool) };
}

/** Never trust model output blindly: fix networks, enforce limits, drop invented trend links. */
export function verify(out, nets, trendPool) {
  const urls = new Set(trendPool.map((t) => t.url));
  const allowed = nets.length ? nets : ['x', 'linkedin'];
  const ideas = (Array.isArray(out.ideas) ? out.ideas : []).slice(0, 10).map((i) => {
    const network = allowed.includes(i.network) ? i.network : allowed[0];
    const p = providers[network];
    let draft = String(i.draft || '').trim(); let trimmed = false;
    if (p.countText(draft) > p.limit) { draft = trimTo(draft, p); trimmed = true; }
    const trend = urls.has(i.trend_url) ? trendPool.find((t) => t.url === i.trend_url) : null;
    return { title: String(i.title || '').slice(0, 140), network, format: String(i.format || 'text').slice(0, 40), why_now: String(i.why_now || '').slice(0, 400), hook: String(i.hook || '').slice(0, 300),
      draft, trimmed, hashtags: (Array.isArray(i.hashtags) ? i.hashtags : []).map((h) => String(h).replace(/^#?/, '#').slice(0, 40)).slice(0, 6), best_time: String(i.best_time || '').slice(0, 60),
      score: Math.max(1, Math.min(100, Number(i.score) || 50)), trend: trend ? { title: trend.title, url: trend.url, source: trend.sourceName, sandbox: trend.sandbox } : null, invented_trend_removed: !!i.trend_url && !trend };
  }).sort((a, b) => b.score - a.score);
  return { summary: String(out.summary || ''), positioning: String(out.positioning || ''), pillars: (out.pillars || []).slice(0, 5), insights: (out.insights || []).slice(0, 6),
    ideas, next_7_days: (out.next_7_days || []).slice(0, 7).filter((d) => Number.isInteger(d.idea) && ideas[d.idea]) };
}

export function rulesStrategy({ prof, perf, trendPool, nets, brandTz }) {
  const allowed = nets.length ? nets : ['x', 'linkedin'];
  const bestTime = perf.insights.find((i) => i.kind === 'time');
  const when = bestTime ? `${WD[bestTime.weekday]} ${String(bestTime.hour).padStart(2, '0')}:00 (${brandTz})` : 'Weekdays 09:00–11:00 (default until you have data)';
  const winning = perf.insights.filter((i) => i.kind === 'format' && i.lift > 1).map((i) => i.feature);
  const topic = prof.niche || 'your niche';
  const tags = prof.keywords.slice(0, 2).map((k) => `#${k.replace(/\s+/g, '')}`);
  const ideas = [];
  trendPool.slice(0, 4).forEach((t, i) => {
    const network = allowed[i % allowed.length];
    const draft = i % 2 === 0
      ? `Everyone is talking about “${t.title}”.\n\nHere's what it means for ${prof.audience || 'people in ' + topic}:\n\n1. \n2. \n3. \n\nWhat's your take?`
      : `${t.title}: my honest take as someone working in ${topic}.\n\n[Your point of view in 2–3 lines]\n\nAgree or disagree?`;
    ideas.push({ title: `React to: ${t.title.slice(0, 80)}`, network, format: winning.includes('list') ? 'list' : 'text', why_now: `Trending on ${t.sourceName}${t.metric ? ` (${t.metric} ${t.metricLabel})` : ''}${t.matched?.length ? `; matches your keywords: ${t.matched.join(', ')}` : ''}.`, hook: draft.split('\n')[0], draft: trimTo(`${draft}\n\n${tags.join(' ')}`.trim(), providers[network]), trimmed: false, hashtags: tags, best_time: when, score: Math.round(60 + t.rank * 35), trend: { title: t.title, url: t.url, source: t.sourceName, sandbox: t.sandbox } });
  });
  if (perf.top[0]) ideas.push({ title: 'Remix your best post', network: perf.top[0].network, format: 'text', why_now: `Your top post got ${perf.top[0].eng} engagements. A new angle on a proven topic is the safest bet.`, hook: '', draft: trimTo(`A follow-up to my most popular post:\n\n“${perf.top[0].text.slice(0, 120)}”\n\nWhat I've learned since: `, providers[perf.top[0].network]), trimmed: false, hashtags: tags, best_time: when, score: 70, trend: null });
  ideas.push({ title: 'Ask your audience a question', network: allowed[0], format: 'poll-style question', why_now: winning.includes('question') ? 'Question posts beat your average engagement.' : 'Questions invite replies, which most networks rank highly.', hook: '', draft: trimTo(`Quick question for ${prof.audience || 'everyone in ' + topic}:\n\nWhat's the one thing about ${topic} you wish someone had told you earlier?`, providers[allowed[0]]), trimmed: false, hashtags: [], best_time: when, score: 62, trend: null });
  return { source: 'rules', summary: `Rules-based plan (no ANTHROPIC_API_KEY set). Built from ${perf.posts} of your posts and ${trendPool.length} trending items that best match your niche. Add an Anthropic API key for a full AI strategy with tailored drafts.`,
    positioning: prof.niche ? `The go-to voice on ${prof.niche}${prof.audience ? ` for ${prof.audience}` : ''}.` : 'Fill in your niche to get positioning advice.',
    pillars: [], insights: perf.insights.map((i) => ({ title: i.title, evidence: i.evidence })), ideas: ideas.sort((a, b) => b.score - a.score), next_7_days: [] };
}
