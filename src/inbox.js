// Unified inbox: pulls mentions, replies and comments from every network that exposes them,
// and sends replies back through the same connector.
import { providers } from './providers/index.js';
import { freshCreds } from './creds.js';
import { newId } from './crypto.js';
import { nowIso } from './db.js';

const X_MIN_GAP_MS = 30 * 60e3; // X bills every read: sync it at most every 30 min unless forced.

export async function syncInbox(db, { accountIds, force = false } = {}) {
  const q = (s) => db.prepare(s);
  const accounts = accountIds ? accountIds.map((id) => q('SELECT * FROM accounts WHERE id=?').get(id)).filter(Boolean)
    : q(`SELECT * FROM accounts WHERE status='active'`).all();
  const results = [];
  for (const a of accounts) {
    const p = providers[a.network];
    if (!p?.inboxSupported || a.status !== 'active') continue;
    if (a.network === 'x' && !force && a.inbox_synced_at && Date.now() - Date.parse(a.inbox_synced_at) < X_MIN_GAP_MS) continue;
    try {
      let sinceId = null;
      if (a.network === 'x') sinceId = q('SELECT remote_id FROM inbox_items WHERE account_id=? ORDER BY length(remote_id) DESC, remote_id DESC LIMIT 1').get(a.id)?.remote_id || null;
      const items = await p.inbox({ creds: await freshCreds(db, a.id), account: a, sinceId });
      const ins = q(`INSERT OR IGNORE INTO inbox_items(id,brand_id,account_id,network,remote_id,kind,author_handle,author_name,author_avatar,text,url,meta_json,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      let added = 0;
      for (const it of items) {
        if (!it.remote_id) continue;
        const url = /^https?:\/\//i.test(it.url || '') ? it.url : null;
        const avatar = /^https:\/\//i.test(it.author_avatar || '') ? it.author_avatar : null;
        const created = Number.isNaN(Date.parse(it.created_at)) ? nowIso() : new Date(it.created_at).toISOString();
        added += Number(ins.run(newId(), a.brand_id, a.id, a.network, String(it.remote_id), it.kind || 'mention', it.author_handle || null, it.author_name || null, avatar,
          String(it.text || '').slice(0, 5000), url, JSON.stringify(it.meta || {}), created).changes);
      }
      q('UPDATE accounts SET inbox_synced_at=? WHERE id=?').run(nowIso(), a.id);
      results.push({ account: a.id, network: a.network, ok: true, fetched: items.length, added });
    } catch (e) {
      results.push({ account: a.id, network: a.network, ok: false, error: e.message });
      if (e.status === 401) q(`UPDATE accounts SET status='error', last_error=? WHERE id=?`).run(String(e.message).slice(0, 300), a.id);
    }
  }
  return results;
}

export async function replyTo(db, item, text) {
  const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(item.account_id);
  const p = providers[a?.network];
  if (!p?.reply) throw Object.assign(new Error('Replies are not supported for this network'), { status: 400 });
  const r = await p.reply({ creds: await freshCreds(db, a.id), item, text, idempotencyKey: `reply-${item.id}-${Date.now()}` });
  const url = /^https?:\/\//i.test(r.remote_url || '') ? r.remote_url : null;
  db.prepare(`UPDATE inbox_items SET replied_at=?, reply_url=?, status='done', is_read=1 WHERE id=?`).run(nowIso(), url, item.id);
  return { ...r, remote_url: url };
}
