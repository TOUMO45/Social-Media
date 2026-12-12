import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { providers } from './providers/index.js';
import { publicMediaUrl } from './providers/meta.js';
import { freshCreds } from './creds.js';
import { config } from './config.js';
import { nowIso } from './db.js';
import { syncInbox } from './inbox.js';
import { pollFeeds } from './feeds.js';

const BACKOFF_MIN = [1, 5, 15, 60];
const MAX_ATTEMPTS = 5;
const STUCK_MS = 10 * 60 * 1000;

export function createScheduler(db, log = console) {
  let busy = false; let again = false; let timer; let mtimer; let itimer; let ftimer;
  const q = (sql) => db.prepare(sql);

  function loadMedia(ids) {
    if (!ids.length) return [];
    const rows = q(`SELECT * FROM media WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    return ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean).map((m) => ({
      ...m, bytes: readFileSync(join(config.mediaDir, m.id)), publicUrl: publicMediaUrl(m),
    }));
  }

  function refreshPostStatus(postId) {
    const ts = q('SELECT status FROM post_targets WHERE post_id=?').all(postId).map((r) => r.status);
    let status;
    if (!ts.length) status = 'failed'; // every target's account was removed
    else if (ts.some((s) => ['pending', 'retry', 'sending'].includes(s))) status = 'publishing';
    else if (ts.every((s) => s === 'published')) status = 'published';
    else if (ts.some((s) => s === 'published')) status = 'partial';
    else status = 'failed';
    q(`UPDATE posts SET status=?, published_at=CASE WHEN ? IN ('published','partial') THEN COALESCE(published_at, ?) ELSE published_at END, updated_at=? WHERE id=?`)
      .run(status, status, nowIso(), nowIso(), postId);
  }

  async function publishTarget(t) {
    const now = nowIso();
    const claim = q(`UPDATE post_targets SET status='sending', claimed_at=?, attempts=attempts+1
      WHERE id=? AND status IN ('pending','retry') AND (next_attempt_at IS NULL OR next_attempt_at<=?)`).run(now, t.id, now);
    if (claim.changes !== 1) return; // someone else took it
    const acct = q('SELECT * FROM accounts WHERE id=?').get(t.account_id);
    const post = q('SELECT * FROM posts WHERE id=?').get(t.post_id);
    const p = providers[acct?.network];
    if (!post) return; // deleted meanwhile
    try {
      if (!acct || !p) throw Object.assign(new Error('Account or network no longer available'), { retryable: false });
      const creds = await freshCreds(db, acct.id);
      const media = loadMedia(JSON.parse(post.media_ids));
      const text = t.body_override ?? post.body;
      const r = await p.publish({ creds, text, media, idempotencyKey: t.id });
      if (r.remote_url && !/^https?:\/\//i.test(r.remote_url)) r.remote_url = null; // never store javascript: or other schemes
      q(`UPDATE post_targets SET status='published', remote_id=?, remote_url=?, error=NULL, published_at=? WHERE id=?`).run(r.remote_id, r.remote_url, nowIso(), t.id);
      q(`INSERT INTO activity(brand_id, kind, detail) VALUES(?,?,?)`).run(post.brand_id, 'published', `${p.name} ${acct.handle}: ${r.remote_url || r.remote_id}`);
      if (acct.status !== 'active') q(`UPDATE accounts SET status='active', last_error=NULL WHERE id=?`).run(acct.id);
    } catch (e) {
      const attempts = t.attempts + 1;
      const retry = e.retryable && attempts < MAX_ATTEMPTS;
      const next = retry ? new Date(Date.now() + BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] * 60000).toISOString() : null;
      q(`UPDATE post_targets SET status=?, error=?, next_attempt_at=? WHERE id=?`).run(retry ? 'retry' : 'failed', String(e.message).slice(0, 500), next, t.id);
      if (e.status === 401 || e.status === 403) q(`UPDATE accounts SET status='error', last_error=? WHERE id=?`).run(String(e.message).slice(0, 300), t.account_id);
      q(`INSERT INTO activity(brand_id, kind, detail) VALUES(?,?,?)`).run(post.brand_id, retry ? 'retry' : 'failed', `${p?.name || acct?.network}: ${e.message}`);
      log.warn?.(`[publish] target ${t.id} ${retry ? 'will retry' : 'failed'}: ${e.message}`);
    }
    refreshPostStatus(t.post_id);
  }

  async function tick() {
    if (busy) { again = true; return; } busy = true; again = false;
    try {
      const now = nowIso();
      // 1. Move due scheduled posts into publishing.
      for (const p of q(`SELECT id FROM posts WHERE status='scheduled' AND scheduled_at<=?`).all(now)) {
        q(`UPDATE posts SET status='publishing', updated_at=? WHERE id=? AND status='scheduled'`).run(now, p.id);
      }
      // 2. Crash recovery: never blindly re-send something that may already be live.
      const stuckBefore = new Date(Date.now() - STUCK_MS).toISOString();
      for (const t of q(`SELECT id, post_id FROM post_targets WHERE status='sending' AND claimed_at<?`).all(stuckBefore)) {
        q(`UPDATE post_targets SET status='failed', error='Interrupted while sending. Check the network before retrying to avoid a duplicate.' WHERE id=?`).run(t.id);
        refreshPostStatus(t.post_id);
      }
      // 3. Posts left with nothing to send (e.g. their accounts were disconnected) get a final status.
      for (const p of q(`SELECT p.id FROM posts p WHERE p.status='publishing' AND NOT EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id=p.id AND t.status IN ('pending','retry','sending'))`).all()) refreshPostStatus(p.id);
      // 4. Send due targets.
      const due = q(`SELECT t.* FROM post_targets t JOIN posts p ON p.id=t.post_id
        WHERE p.status='publishing' AND t.status IN ('pending','retry') AND (t.next_attempt_at IS NULL OR t.next_attempt_at<=?)
        ORDER BY p.scheduled_at LIMIT 50`).all(now);
      await Promise.all(due.map(publishTarget));
    } catch (e) { log.error?.('[scheduler]', e); } finally { busy = false; }
    if (again) return tick();
  }

  async function refreshMetrics({ accountIds, force = false } = {}) {
    const accounts = accountIds ? accountIds.map((id) => q('SELECT * FROM accounts WHERE id=?').get(id)).filter(Boolean)
      : q(`SELECT * FROM accounts WHERE status='active'`).all();
    const since = new Date(Date.now() - 30 * 864e5).toISOString();
    const results = [];
    for (const a of accounts) {
      const p = providers[a.network];
      if (!p) continue;
      const targets = q(`SELECT id, remote_id, metrics_at FROM post_targets WHERE account_id=? AND status='published' AND remote_id IS NOT NULL AND published_at>=?`).all(a.id, since);
      const minAgeMs = a.network === 'x' && !force ? 6 * 3600e3 : 0; // X reads cost money
      const stale = targets.filter((t) => !t.metrics_at || Date.now() - Date.parse(t.metrics_at) >= minAgeMs);
      if (a.network === 'x' && !stale.length && !force) continue;
      try {
        const r = await p.metrics({ creds: await freshCreds(db, a.id), remoteIds: stale.map((t) => t.remote_id) });
        const at = nowIso();
        for (const t of stale) {
          const m = r.posts[t.remote_id];
          if (m) q(`UPDATE post_targets SET likes=?, reposts=?, replies=?, views=?, metrics_at=? WHERE id=?`).run(m.likes ?? 0, m.reposts ?? 0, m.replies ?? 0, m.views ?? null, at, t.id);
        }
        if (r.followers != null) {
          q(`UPDATE accounts SET followers=? WHERE id=?`).run(r.followers, a.id);
          q(`INSERT INTO follower_history(account_id, day, followers) VALUES(?,?,?) ON CONFLICT(account_id, day) DO UPDATE SET followers=excluded.followers`).run(a.id, at.slice(0, 10), r.followers);
        }
        results.push({ account: a.id, ok: true, posts: Object.keys(r.posts).length });
      } catch (e) {
        results.push({ account: a.id, ok: false, error: e.message });
        if (e.status === 401 || e.status === 403) q(`UPDATE accounts SET status='error', last_error=? WHERE id=?`).run(String(e.message).slice(0, 300), a.id);
      }
    }
    return results;
  }

  return {
    tick, refreshMetrics, refreshPostStatus,
    syncInbox: (o) => syncInbox(db, o), pollFeeds: (o) => pollFeeds(db, o),
    start() {
      itimer = setInterval(() => syncInbox(db).catch(() => {}), Number(process.env.INBOX_INTERVAL_MS || 10 * 60e3)); itimer.unref?.();
      ftimer = setInterval(() => pollFeeds(db).catch(() => {}), Number(process.env.FEEDS_INTERVAL_MS || 30 * 60e3)); ftimer.unref?.();
      timer = setInterval(tick, config.schedulerIntervalMs); timer.unref?.();
      mtimer = setInterval(() => refreshMetrics().catch(() => {}), config.metricsIntervalMs); mtimer.unref?.();
      tick();
    },
    stop() { clearInterval(timer); clearInterval(mtimer); clearInterval(itimer); clearInterval(ftimer); },
  };
}
