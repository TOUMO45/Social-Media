import { decrypt, encrypt } from './crypto.js';
import { providers } from './providers/index.js';

const locks = new Map();

/** Decrypt an account's credentials, refreshing OAuth tokens first when the network needs it.
 *  Refreshes are serialized per account because X refresh tokens are single-use. */
export async function freshCreds(db, accountId) {
  const prev = locks.get(accountId) || Promise.resolve();
  let release; const mine = new Promise((r) => { release = r; });
  const chain = prev.then(() => mine);
  locks.set(accountId, chain);
  await prev;
  try {
    const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(accountId);
    if (!a) throw new Error('Account no longer exists');
    const creds = decrypt(a.credentials_enc);
    const p = providers[a.network];
    if (!p?.refresh) return creds;
    const next = await p.refresh(creds);
    if (!next) return creds;
    db.prepare('UPDATE accounts SET credentials_enc=?, token_expires_at=? WHERE id=?').run(encrypt(next), next.expiresAt || null, a.id);
    return next;
  } finally {
    release();
    if (locks.get(accountId) === chain) locks.delete(accountId);
  }
}
