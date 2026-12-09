// Routes for the pro features: unified inbox, saved snippets (hashtag sets), RSS import, link-in-bio.
import { HttpError, readJson } from './web.js';
import { newId } from './crypto.js';
import { nowIso } from './db.js';
import { providers } from './providers/index.js';
import { syncInbox, replyTo } from './inbox.js';
import { fetchFeed, pollFeeds } from './feeds.js';
import { config } from './config.js';
import { claude, trimTo } from './ai.js';

const ROLE_RANK = ['viewer', 'contributor', 'editor', 'admin', 'owner'];
const str = (v, max, name) => { const s = typeof v === 'string' ? v.trim() : ''; if (s.length > max) throw new HttpError(400, `${name} is too long (max ${max})`); return s; };
const httpUrl = (u) => { try { const x = new URL(u); return ['http:', 'https:'].includes(x.protocol) ? x.href : null; } catch { return null; } };

export function registerPro({ r, q, db, auth, brand, log, aiBudget }) {
  function inboxItem(ctx, id, min) {
    const it = q('SELECT i.* FROM inbox_items i JOIN brand_members m ON m.brand_id=i.brand_id WHERE i.id=? AND m.user_id=?').get(id, ctx.user.id);
    if (!it) throw new HttpError(404, 'Message not found');
    brand(ctx, it.brand_id, min);
    return it;
  }

  // ---------- inbox ----------
  r.get('/api/brands/:bid/inbox', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const sp = new URL(ctx.req.url, 'http://x').searchParams;
    const status = ['open', 'done', 'all'].includes(sp.get('status')) ? sp.get('status') : 'open';
    const net = sp.get('network');
    const args = [b.id]; let where = 'i.brand_id=?';
    if (status !== 'all') { where += ' AND i.status=?'; args.push(status); }
    if (net && providers[net]) { where += ' AND i.network=?'; args.push(net); }
    if (sp.get('mine') === '1') { where += ' AND i.assigned_to=?'; args.push(ctx.user.id); }
    const items = q(`SELECT i.id, i.network, i.kind, i.author_handle, i.author_name, i.author_avatar, i.text, i.url, i.created_at, i.status, i.is_read, i.assigned_to,
      i.replied_at, i.reply_url, a.handle account_handle, a.id account_id, u.name assignee_name FROM inbox_items i JOIN accounts a ON a.id=i.account_id
      LEFT JOIN users u ON u.id=i.assigned_to WHERE ${where} ORDER BY i.created_at DESC LIMIT 200`).all(...args);
    const counts = q(`SELECT status, COUNT(*) n, SUM(is_read=0) unread FROM inbox_items WHERE brand_id=? GROUP BY status`).all(b.id);
    const supported = q('SELECT id, network, handle, inbox_synced_at FROM accounts WHERE brand_id=?').all(b.id)
      .map((a) => ({ ...a, inbox: !!providers[a.network]?.inboxSupported }));
    return { items, counts, accounts: supported };
  });
  r.post('/api/brands/:bid/inbox/sync', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'contributor');
    const ids = q('SELECT id FROM accounts WHERE brand_id=?').all(b.id).map((a) => a.id);
    // X bills every read: only editors and above can skip the 30-minute X limit.
    return { results: await syncInbox(db, { accountIds: ids, force: ROLE_RANK.indexOf(b.role) >= ROLE_RANK.indexOf('editor') }) };
  });
  r.patch('/api/inbox/:id', async (ctx) => {
    auth(ctx); const it = inboxItem(ctx, ctx.params.id, 'contributor');
    const body = await readJson(ctx.req);
    if (body.status !== undefined) { if (!['open', 'done'].includes(body.status)) throw new HttpError(400, 'Bad status'); q('UPDATE inbox_items SET status=? WHERE id=?').run(body.status, it.id); }
    if (body.is_read !== undefined) q('UPDATE inbox_items SET is_read=? WHERE id=?').run(body.is_read ? 1 : 0, it.id);
    if (body.assigned_to !== undefined) {
      if (body.assigned_to && !q('SELECT 1 FROM brand_members WHERE brand_id=? AND user_id=?').get(it.brand_id, body.assigned_to)) throw new HttpError(400, 'Not a team member');
      q('UPDATE inbox_items SET assigned_to=? WHERE id=?').run(body.assigned_to || null, it.id);
    }
    return { ok: true };
  });
  r.post('/api/inbox/:id/reply', async (ctx) => {
    auth(ctx); const it = inboxItem(ctx, ctx.params.id, 'editor');
    const { text } = await readJson(ctx.req);
    const t = str(text, 5000, 'Reply');
    if (!t) throw new HttpError(400, 'Write a reply first');
    const a = q('SELECT network FROM accounts WHERE id=?').get(it.account_id);
    const p = providers[a.network];
    if (p.countText(t) > p.limit) throw new HttpError(400, `${p.name} allows ${p.limit} characters`);
    try {
      const out = await replyTo(db, it, t);
      log(it.brand_id, ctx.user, 'reply', `Replied to ${it.author_handle || it.author_name} on ${p.name}`);
      return { ok: true, url: out.remote_url };
    } catch (e) { throw new HttpError(e.status && e.status < 500 ? 400 : 502, `${p.name}: ${e.message}`); }
  });
  r.post('/api/inbox/:id/suggest', async (ctx) => {
    auth(ctx); const it = inboxItem(ctx, ctx.params.id, 'contributor');
    const a = q('SELECT network FROM accounts WHERE id=?').get(it.account_id);
    const p = providers[a.network];
    const b = q('SELECT name, profile_json FROM brands WHERE id=?').get(it.brand_id);
    const limit = Math.min(p.limit, 280);
    if (!config.anthropicKey) {
      const name = it.author_name ? it.author_name.split(' ')[0] : 'there';
      return { source: 'rules', suggestions: [`Thanks ${name}! Really appreciate you taking the time to reply.`, `Great point, ${name}. Thanks for adding this!`, `Thanks for the question! I'll follow up with more details soon.`] };
    }
    aiBudget(ctx.user.id);
    const system = `You write short, warm, human replies for the social media account "${b.name}". Output JSON only: {"suggestions":["...","...","..."]}. Three different replies, each at most ${limit} characters, no hashtags, never invent facts, prices or promises. Match the language of the message. Profile: ${b.profile_json || '{}'}`;
    const raw = await claude(system, `Network: ${p.name}\nMessage from ${it.author_name || it.author_handle}:\n${it.text}`, 800, 45000).catch(() => '');
    let s = [];
    try { s = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)).suggestions; } catch { /* fall through */ }
    s = (Array.isArray(s) ? s : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => (p.countText(x) > limit ? trimTo(x, { ...p, limit }) : x)).slice(0, 3);
    if (!s.length) throw new HttpError(502, 'The AI did not return a usable reply. Try again.');
    return { source: 'claude', suggestions: s };
  });

  // ---------- snippets (hashtag sets, signatures, CTAs) ----------
  r.get('/api/brands/:bid/snippets', async (ctx) => { auth(ctx); const b = brand(ctx, ctx.params.bid); return q('SELECT id, name, body FROM snippets WHERE brand_id=? ORDER BY name').all(b.id); });
  r.post('/api/brands/:bid/snippets', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'contributor');
    const body = await readJson(ctx.req);
    const name = str(body.name, 60, 'Name'); const text = str(body.body, 2000, 'Text');
    if (!name || !text) throw new HttpError(400, 'Name and text are required');
    if (q('SELECT COUNT(*) n FROM snippets WHERE brand_id=?').get(b.id).n >= 200) throw new HttpError(400, 'Snippet limit reached (200)');
    const id = newId(); q('INSERT INTO snippets(id,brand_id,name,body) VALUES(?,?,?,?)').run(id, b.id, name, text);
    return { id, name, body: text };
  });
  r.delete('/api/snippets/:id', async (ctx) => {
    auth(ctx);
    const s = q('SELECT s.* FROM snippets s JOIN brand_members m ON m.brand_id=s.brand_id WHERE s.id=? AND m.user_id=?').get(ctx.params.id, ctx.user.id);
    if (!s) throw new HttpError(404, 'Snippet not found');
    brand(ctx, s.brand_id, 'contributor'); q('DELETE FROM snippets WHERE id=?').run(s.id); return { ok: true };
  });

  // ---------- RSS feeds ----------
  r.get('/api/brands/:bid/feeds', async (ctx) => { auth(ctx); const b = brand(ctx, ctx.params.bid); return q('SELECT id, url, title, template, last_checked_at, last_error FROM feeds WHERE brand_id=? ORDER BY created_at').all(b.id); });
  r.post('/api/brands/:bid/feeds', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'editor');
    const body = await readJson(ctx.req);
    const url = httpUrl(str(body.url, 1000, 'URL'));
    if (!url) throw new HttpError(400, 'Enter a full feed URL (https://…)');
    const template = str(body.template, 1000, 'Template') || '{title}\n\n{link}';
    if (q('SELECT COUNT(*) n FROM feeds WHERE brand_id=?').get(b.id).n >= 20) throw new HttpError(400, 'Feed limit reached (20)');
    let parsed;
    try { parsed = await fetchFeed(url); } catch (e) { throw new HttpError(400, `Could not read that feed: ${e.message}`); }
    const id = newId();
    try { q('INSERT INTO feeds(id,brand_id,url,title,template,created_by) VALUES(?,?,?,?,?,?)').run(id, b.id, url, parsed.title, template, ctx.user.id); }
    catch { throw new HttpError(409, 'That feed is already added'); }
    const [res] = await pollFeeds(db, { feedIds: [id] });
    log(b.id, ctx.user, 'rss', `Added feed ${parsed.title || url}`);
    return { id, title: parsed.title, created: res?.created || 0 };
  });
  r.post('/api/feeds/:id/check', async (ctx) => {
    auth(ctx); const f = q('SELECT * FROM feeds WHERE id=?').get(ctx.params.id);
    if (!f) throw new HttpError(404, 'Feed not found');
    brand(ctx, f.brand_id, 'editor');
    const [res] = await pollFeeds(db, { feedIds: [f.id] }); return res;
  });
  r.delete('/api/feeds/:id', async (ctx) => {
    auth(ctx); const f = q('SELECT * FROM feeds WHERE id=?').get(ctx.params.id);
    if (!f) throw new HttpError(404, 'Feed not found');
    brand(ctx, f.brand_id, 'editor'); q('DELETE FROM feeds WHERE id=?').run(f.id); return { ok: true };
  });

  // ---------- link in bio ----------
  r.get('/api/brands/:bid/bio', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid);
    const bio = b.bio_json ? JSON.parse(b.bio_json) : null;
    return { bio, url: bio?.slug ? `${config.publicUrl}/bio/${bio.slug}` : null };
  });
  r.put('/api/brands/:bid/bio', async (ctx) => {
    auth(ctx); const b = brand(ctx, ctx.params.bid, 'admin');
    const body = await readJson(ctx.req);
    const slug = str(body.slug, 40, 'Address').toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(slug)) throw new HttpError(400, 'Address: 3-40 letters, numbers or dashes');
    const links = (Array.isArray(body.links) ? body.links : []).slice(0, 20).map((l) => ({ label: str(l?.label, 80, 'Link label'), url: httpUrl(str(l?.url, 1000, 'Link')) }));
    if (links.some((l) => !l.label || !l.url)) throw new HttpError(400, 'Every link needs a label and a full https:// address');
    const bio = { slug, title: str(body.title, 80, 'Title') || b.name, bio: str(body.bio, 300, 'Bio'), links, showPosts: !!body.showPosts, theme: body.theme === 'light' ? 'light' : 'dark', enabled: body.enabled !== false };
    const clash = q(`SELECT id FROM brands WHERE json_extract(bio_json,'$.slug')=? AND id<>?`).get(slug, b.id);
    if (clash) throw new HttpError(409, 'That address is taken');
    q('UPDATE brands SET bio_json=? WHERE id=?').run(JSON.stringify(bio), b.id);
    log(b.id, ctx.user, 'bio', 'Updated link-in-bio page');
    return { bio, url: `${config.publicUrl}/bio/${slug}` };
  });
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Public link-in-bio page. Everything user-supplied is escaped; links are http(s) only. */
export function renderBio(db, slug) {
  const b = db.prepare(`SELECT id, name, color, bio_json FROM brands WHERE json_extract(bio_json,'$.slug')=?`).get(slug);
  const bio = b && JSON.parse(b.bio_json);
  if (!bio || bio.enabled === false) return null;
  const posts = bio.showPosts ? db.prepare(`SELECT COALESCE(t.body_override,p.body) body, t.remote_url, a.network FROM post_targets t JOIN posts p ON p.id=t.post_id JOIN accounts a ON a.id=t.account_id
    WHERE p.brand_id=? AND t.status='published' AND t.remote_url LIKE 'http%' ORDER BY t.published_at DESC LIMIT 6`).all(b.id) : [];
  const color = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#6d5efc';
  return `<!doctype html><html lang="en" data-theme="${bio.theme === 'light' ? 'light' : 'dark'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(bio.title)}</title><meta name="description" content="${esc(bio.bio)}"><link rel="stylesheet" href="/bio.css"></head>
<body style="--accent:${color}"><main class="bio"><div class="av">${esc((bio.title || '?')[0].toUpperCase())}</div><h1>${esc(bio.title)}</h1>${bio.bio ? `<p class="lead">${esc(bio.bio)}</p>` : ''}
<nav>${bio.links.map((l) => `<a class="link" href="${esc(l.url)}" rel="noopener nofollow" target="_blank">${esc(l.label)}</a>`).join('')}</nav>
${posts.length ? `<h2>Latest posts</h2><div class="posts">${posts.map((p) => `<a class="post" href="${esc(p.remote_url)}" rel="noopener nofollow" target="_blank"><span>${esc(p.network)}</span>${esc(p.body.slice(0, 140))}${p.body.length > 140 ? '…' : ''}</a>`).join('')}</div>` : ''}
<footer>Made with Metricook</footer></main></body></html>`;
}
