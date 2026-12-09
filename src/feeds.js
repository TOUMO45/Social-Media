// RSS/Atom import: new items in a feed become drafts, so a blog or newsletter feeds the calendar.
import { request, assertSafeBaseUrl } from './providers/http.js';
import { newId } from './crypto.js';
import { nowIso } from './db.js';

const decode = (s = '') => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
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

export async function fetchFeed(url) {
  await assertSafeBaseUrl(url);
  const r = await request(url, { headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' }, timeoutMs: 15000 });
  return parseFeed(typeof r === 'string' ? r : '');
}

/** Poll feeds; new items become drafts. A new feed imports its 3 newest items, then only new ones. */
export async function pollFeeds(db, { feedIds } = {}) {
  const q = (s) => db.prepare(s);
  const feeds = feedIds ? feedIds.map((id) => q('SELECT * FROM feeds WHERE id=?').get(id)).filter(Boolean) : q('SELECT * FROM feeds').all();
  const results = [];
  for (const f of feeds) {
    try {
      const parsed = await fetchFeed(f.url);
      const seen = new Set(JSON.parse(f.seen_json || '[]'));
      const first = !f.last_checked_at;
      let fresh = parsed.items.filter((i) => !seen.has(i.id));
      if (first) fresh = fresh.slice(0, 3);
      let created = 0;
      for (const it of fresh.slice(0, 10).reverse()) {
        const body = f.template.replaceAll('{title}', it.title).replaceAll('{link}', it.link).trim().slice(0, 5000);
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
    }
  }
  return results;
}
