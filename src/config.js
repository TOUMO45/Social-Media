import { randomBytes } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function loadDotEnv() {
  const p = join(ROOT, '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadDotEnv();

const DATA_DIR = process.env.DATA_DIR || join(ROOT, 'data');
mkdirSync(join(DATA_DIR, 'media'), { recursive: true });

// APP_SECRET encrypts stored platform tokens. If unset we generate one and persist it
// so restarts keep working; in production set it explicitly and back it up.
function appSecret() {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  const f = join(DATA_DIR, '.app_secret');
  if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(f, 'utf8').trim();
}

export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, ''),
  dataDir: DATA_DIR,
  dbFile: process.env.DB_FILE || join(DATA_DIR, 'metricook.db'),
  mediaDir: join(DATA_DIR, 'media'),
  secret: appSecret(),
  anthropicKey: process.env.ANTHROPIC_API_KEY || '',
  anthropicBaseUrl: (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
  // MOCK_URL: when set, accounts can be created against the bundled mock platform server.
  mockUrl: process.env.MOCK_URL || '',
  // Sign-up: the first user can always register; more users only when ALLOW_SIGNUP=1.
  allowSignup: process.env.ALLOW_SIGNUP === '1',
  trustProxy: process.env.TRUST_PROXY === '1',
  schedulerIntervalMs: Number(process.env.SCHEDULER_INTERVAL_MS || 15000),
  metricsIntervalMs: Number(process.env.METRICS_INTERVAL_MS || 30 * 60 * 1000),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES || 256 * 1024 * 1024),
};
