// Live check against the REAL networks, using the accounts you connected in Metricook.
//   npm run live-check                 read-only: checks each login and each trend source
//   npm run live-check -- --post "Hi"  also publishes that text to every connected (non-sandbox) account
//   npm run live-check -- --post "Hi" --only x,linkedin
import { openDb } from '../src/db.js';
import { freshCreds } from '../src/creds.js';
import { providers } from '../src/providers/index.js';
import { trends, DEFAULT_PROFILE } from '../src/growth.js';

const args = process.argv.slice(2);
const postText = args.includes('--post') ? args[args.indexOf('--post') + 1] : null;
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const db = openDb();
const rows = [];
const mark = (ok) => (ok ? 'PASS' : 'FAIL');

const accounts = db.prepare(`SELECT * FROM accounts WHERE sandbox=0`).all().filter((a) => !only || only.includes(a.network));
if (!accounts.length) console.log('No real (non-sandbox) accounts found. Connect them in Metricook → Accounts first.');
for (const a of accounts) {
  const p = providers[a.network];
  if (postText && p.video) { rows.push([p.name, a.handle, 'post', 'SKIP', 'needs a video: post one from the composer']); }
  try {
    const creds = await freshCreds(db, a.id);
    const info = await p.connect(creds);
    rows.push([p.name, a.handle, 'login', 'PASS', `${info.handle} · ${info.followers ?? '?'} followers`]);
    if (p.inboxSupported) {
      try { const items = await p.inbox({ creds, account: a }); rows.push([p.name, a.handle, 'inbox', 'PASS', `${items.length} mention(s)/comment(s) readable`]); }
      catch (e) { rows.push([p.name, a.handle, 'inbox', 'FAIL', e.message]); }
    }
    if (postText && !p.video) {
      const r = await p.publish({ creds, text: postText, media: [], idempotencyKey: `live-check-${Date.now()}` });
      rows.push([p.name, a.handle, 'post', 'PASS', r.remote_url || r.remote_id]);
    }
  } catch (e) {
    rows.push([p.name, a.handle, postText ? 'login/post' : 'login', 'FAIL', e.message]);
  }
}
const t = await trends({ ...DEFAULT_PROFILE, keywords: ['ai'], sandboxTrends: false });
for (const s of t.sources) rows.push(['Trends', s.name, 'fetch', mark(s.ok && s.count > 0), s.ok ? `${s.count} items` : s.error]);

console.log('\nMetricook live check ' + new Date().toISOString());
for (const r of rows) console.log(`${r[3]}  ${r[0].padEnd(14)} ${String(r[1]).padEnd(28)} ${r[2].padEnd(10)} ${r[4]}`);
const failed = rows.filter((r) => r[3] === 'FAIL').length;
console.log(`\n${rows.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
