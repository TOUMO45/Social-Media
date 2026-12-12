import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export function openDb(file = config.dbFile) {
  const db = new DatabaseSync(file);
  db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    pw_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS brands (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#6d5efc', tz TEXT NOT NULL DEFAULT 'UTC',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    network TEXT NOT NULL, handle TEXT NOT NULL, display_name TEXT, avatar TEXT,
    external_id TEXT, credentials_enc TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
    last_error TEXT, followers INTEGER, sandbox INTEGER NOT NULL DEFAULT 0, limit_json TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, alt TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '', media_ids TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'draft', scheduled_at TEXT, published_at TEXT,
    created_by TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE INDEX IF NOT EXISTS posts_due ON posts(status, scheduled_at);
  CREATE TABLE IF NOT EXISTS post_targets (
    id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    body_override TEXT, status TEXT NOT NULL DEFAULT 'pending',
    remote_id TEXT, remote_url TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT, claimed_at TEXT, published_at TEXT,
    likes INTEGER, reposts INTEGER, replies INTEGER, views INTEGER, metrics_at TEXT);
  CREATE TABLE IF NOT EXISTS follower_history (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    day TEXT NOT NULL, followers INTEGER NOT NULL, PRIMARY KEY(account_id, day));
  CREATE TABLE IF NOT EXISTS queue_slots (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    weekday INTEGER NOT NULL, minute_of_day INTEGER NOT NULL, UNIQUE(brand_id, weekday, minute_of_day));
  CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT, brand_id TEXT, user_id TEXT, kind TEXT NOT NULL,
    detail TEXT, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE IF NOT EXISTS brand_members (
    brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (brand_id, user_id));
  CREATE TABLE IF NOT EXISTS invites (
    id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    role TEXT NOT NULL, email TEXT, created_by TEXT, expires_at TEXT NOT NULL, accepted_by TEXT, accepted_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE IF NOT EXISTS oauth_states (
    state_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, brand_id TEXT NOT NULL, network TEXT NOT NULL,
    verifier TEXT NOT NULL, sandbox INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL);
  `);
  // Additive migrations for databases created by v0.1.
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const addCol = (t, def) => { if (!cols(t).includes(def.split(' ')[0])) db.exec(`ALTER TABLE ${t} ADD COLUMN ${def}`); };
  addCol('posts', 'requested_action TEXT');
  addCol('posts', 'review_note TEXT');
  addCol('posts', 'reviewed_by TEXT');
  addCol('accounts', 'token_expires_at TEXT');
  addCol('accounts', 'auth_type TEXT');
  addCol('activity', 'user_name TEXT');
  addCol('brands', 'profile_json TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS strategy_runs (id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE, created_by TEXT, source TEXT NOT NULL, output_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
  addCol('accounts', 'inbox_synced_at TEXT');
  addCol('brands', 'bio_json TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS inbox_items (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, network TEXT NOT NULL,
    remote_id TEXT NOT NULL, kind TEXT NOT NULL, author_handle TEXT, author_name TEXT, author_avatar TEXT,
    text TEXT NOT NULL DEFAULT '', url TEXT, meta_json TEXT, created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', is_read INTEGER NOT NULL DEFAULT 0, assigned_to TEXT,
    replied_at TEXT, reply_url TEXT, fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE(account_id, remote_id));
  CREATE INDEX IF NOT EXISTS inbox_brand ON inbox_items(brand_id, status, created_at);
  CREATE TABLE IF NOT EXISTS snippets (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    name TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE IF NOT EXISTS feeds (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    url TEXT NOT NULL, title TEXT, seen_json TEXT NOT NULL DEFAULT '[]', template TEXT NOT NULL DEFAULT '{title}\n\n{link}',
    last_checked_at TEXT, last_error TEXT, created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), UNIQUE(brand_id, url));`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS brands_bio_slug ON brands(json_extract(bio_json, '$.slug')) WHERE bio_json IS NOT NULL`);
  // Every brand owner becomes an 'owner' member.
  db.exec(`INSERT OR IGNORE INTO brand_members(brand_id, user_id, role) SELECT id, user_id, 'owner' FROM brands`);
  return db;
}

export const nowIso = () => new Date().toISOString();
