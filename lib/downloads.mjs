// Short-lived download links that work without signing in (to send the Android app to a phone).
// A link is /downloads/link/<expiry>.<signature>/<file name>; the signature is an HMAC with a key
// kept in the data folder, so links can't be made up and stop working when they expire.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const LINK_TTL_MS = 24 * 3600e3;

export class DownloadLinks {
  constructor(dataDir) { this.file = path.join(dataDir, 'download-link.key'); this.key = null; }
  _key() {
    if (this.key) return this.key;
    try { this.key = Buffer.from(fs.readFileSync(this.file, 'utf8').trim(), 'base64url'); } catch { /* none yet */ }
    if (!this.key || this.key.length < 32) {
      this.key = crypto.randomBytes(32);
      fs.writeFileSync(this.file, this.key.toString('base64url'), { mode: 0o600 });
    }
    return this.key;
  }
  _sig(name, exp) { return crypto.createHmac('sha256', this._key()).update(`${name}\n${exp}`).digest('base64url'); }
  /** A token for one file, valid for ttl ms: { token, expires } */
  make(name, ttl = LINK_TTL_MS, now = Date.now()) {
    const exp = Math.floor((now + ttl) / 1000);
    return { token: `${exp}.${this._sig(name, exp)}`, expires: new Date(exp * 1000).toISOString() };
  }
  /** Is this token a valid, unexpired link for that file? */
  check(name, token, now = Date.now()) {
    const m = /^(\d{9,12})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ''));
    if (!m || Number(m[1]) * 1000 < now) return false;
    const want = Buffer.from(this._sig(name, Number(m[1]))), got = Buffer.from(m[2]);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
}
