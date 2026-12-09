// RSS/Atom import: new items in a feed become drafts, so a blog or newsletter feeds the calendar.
import { request, assertSafeBaseUrl } from './providers/http.js';
import { newId } from './crypto.js';
import { nowIso } from './db.js';

const NAMED = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', amp: '&' };
const entities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return NAMED[e.toLowerCase()] ?? m;
});
// Text outside CDATA is XML-escaped markup; text inside CDATA is raw HTML. Both end up as plain text.
const decode = (s = '') => s.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/).map((part) => (part.startsWith('<![CDATA[')
  ? entities(part.slice(9, -3).replace(/<\/?[a-zA-Z][^>]*>/g, ''))
  : entities(entities(part.replace(/<\/?[a-zA-Z][^>]*>/g, '')).replace(/<\/?[a-zA-Z][^>]*>/g, '')))).join('').replace(/\s+/g, ' ').trim();
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')); return m ? decode(m[1]) : ''; };

export function parseFeed(xml) {
  const s = String(xml || '');
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(s)) throw new Error('This URL is not an RSS or Atom feed');
  const blocks = [...s.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  const head = s.split(/<(?:item|entry)[\s>]/i)[0];
  const items = blocks.map((b) => {
    let link = tag(b, 'link');
    if (!/^https?:\/\//i.test(link)) {
      const links = [...b.matchAll(/<link\b([^>]*)\/?>/gi)].map((m) => m[1]);
      const pick = links.find((l) => /rel=["']alternate["']/i.test(l)) || links.find((l) => !/rel=/i.test(l)) || links[0] || '';
      link = (pick.match(/href=["']([^"']+)["']/i) || [])[1] || '';
    }
    link = decode(link);
    const title = tag(b, 'title') || '(untitled)';
    const id = tag(b, 'guid') || tag(b, 'id') || link || title;
    const date = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
    return { id: id.slice(0, 500), title: title.slice(0, 300), link: /^https?:\/\//i.test(link) ? link : '', published: Number.isNaN(Date.parse(date)) ? null : new Date(date).toISOString() };
  });
  return { title: tag(head, 'title').slice(0, 200) || null, items };
}

const MAX_FEED_BYTES = 5 * 1024 * 1024;
/** Fetch a feed, following up to 5 redirects and re-checking every hop against private addresses. */
export async function fetchFeed(url) {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    await assertSafeBaseUrl(current);
    const r = await request(current, { headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' }, timeoutMs: 15000, raw: true, redirect: 'manual' });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      if (!loc) throw new Error(`Redirect (${r.status}) without a location`);
      current = new URL(loc, current).href; continue;
    }
    const text = typeof r.data === 'string' ? r.data : '';
    if (Buffer.byteLength(text) > MAX_FEED_BYTES) throw new Error('Feed is larger than 5 MB');
    return parseFeed(text);
  }
  throw new Error('Too many redirects');
}

const busy = new Set(); // feeds being checked right now (no duplicate drafts from overlapping checks)

/** Poll feeds; new items become drafts. A new feed imports its 3 newest items, then only new ones. */
export async function pollFeeds(db, { feedIds } = {}) {
  const q = (s) => db.prepare(s);
  const feeds = feedIds ? feedIds.map((id) => q('SELECT * FROM feeds WHERE id=?').get(id)).filter(Boolean) : q('SELECT * FROM feeds').all();
  const results = [];
  for (const f of feeds) {
    if (busy.has(f.id)) { results.push({ feed: f.id, ok: true, created: 0, skipped: 'already checking' }); continue; }
    busy.add(f.id);
    try {
      const parsed = await fetchFeed(f.url);
      const seen = new Set(JSON.parse(f.seen_json || '[]'));
      const first = !f.last_checked_at;
      let fresh = parsed.items.filter((i) => !seen.has(i.id));
      if (first) fresh = fresh.slice(0, 3);
      let created = 0;
      for (const it of fresh.slice(0, 10).reverse()) {
        const body = f.template.replaceAll('{title}', () => it.title).replaceAll('{link}', () => it.link).trim().slice(0, 5000);
        q(`INSERT INTO posts(id,brand_id,body,media_ids,status,created_by) VALUES(?,?,?,?,?,?)`).run(newId(), f.brand_id, body, '[]', 'draft', f.created_by);
        created++;
      }
      const all = [...parsed.items.map((i) => i.id), ...seen].slice(0, 300);
      q('UPDATE feeds SET seen_json=?, last_checked_at=?, last_error=NULL, title=COALESCE(title, ?) WHERE id=?').run(JSON.stringify([...new Set(all)]), nowIso(), parsed.title, f.id);
      if (created) q(`INSERT INTO activity(brand_id, kind, detail) VALUES(?,?,?)`).run(f.brand_id, 'rss', `${created} draft(s) from ${parsed.title || f.url}`);
      results.push({ feed: f.id, ok: true, created });
    } catch (e) {
      q('UPDATE feeds SET last_checked_at=?, last_error=? WHERE id=?').run(nowIso(), String(e.message).slice(0, 300), f.id);
      results.push({ feed: f.id, ok: false, error: e.message });
    } finally { busy.delete(f.id); }
  }
  return results;
}
