// Signing in to ChatLens.
//
// CHATLENS_AUTH picks who checks that a visitor is the owner:
//   builtin  ChatLens's own password page (the default when hosted). The owner's password is
//            set once on a setup page that needs a one-time code printed in the server log
//            (or comes from CHATLENS_ADMIN_PASSWORD on first start). Sessions are long-lived
//            cookies, so phones and the Android app stay signed in.
//   proxy    a login proxy in front (Authelia, oauth2-proxy, Cloudflare Access...) already did it;
//            ChatLens lets every request through, as it always has behind such a proxy.
//   none     no sign-in at all: only for a ChatLens bound to 127.0.0.1 on your own PC (the default there).
//
// Always open, whatever the mode: /agent/* (PCs use their own tokens), the Android app's
// /.well-known/assetlinks.json, what installing the app needs (manifest, icons, service worker),
// signed 24-hour APK links (/downloads/link/*, checked by server.mjs), and the sign-in pages themselves.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const COOKIE = 'chatlens_session';
const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 864e5;
const SLIDE_MS = 3600e3;                 // a session's expiry moves forward at most hourly
const MAX_SESSIONS = 200;
const FAIL_WINDOW = 15 * 60e3;           // wrong passwords are counted over 15 minutes:
const FAIL_PER_IP = 5;                   //   5 per address,
const FAIL_TOTAL = 30;                   //   30 from everyone together
const MIN_PASSWORD = 8;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };
// Always reachable without signing in.
const OPEN = new Set(['/manifest.webmanifest', '/sw.js', '/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/badge-96.png', '/.well-known/assetlinks.json', '/healthz']);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const scrypt = (pw, salt, keylen = 64) => new Promise((ok, fail) => crypto.scrypt(pw, salt, keylen, SCRYPT, (e, k) => (e ? fail(e) : ok(k))));
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

/** The sign-in mode from the environment: builtin, proxy or none. */
export function authMode({ hosted, host }) {
  const m = String(process.env.CHATLENS_AUTH || '').trim().toLowerCase();
  if (m === 'builtin' || m === 'proxy' || m === 'none') return m;
  if (m) console.warn(`CHATLENS_AUTH="${m}" is not builtin, proxy or none; using builtin.`);
  if (m || hosted) return 'builtin';
  return loopback(host) ? 'none' : 'builtin';
}
const loopback = (h) => /^(127\.\d+\.\d+\.\d+|::1|localhost)$/i.test(String(h || ''));

// The visitor's address. Behind a proxy on a private network (Caddy, Traefik, a Docker network)
// it is the last X-Forwarded-For entry, the one that proxy added itself.
function clientIp(req) {
  const peer = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  const xff = req.headers['x-forwarded-for'];
  if (xff && /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:)/i.test(peer)) {
    const last = String(xff).split(',').map((s) => s.trim()).filter(Boolean).pop();
    if (last) return last.replace(/^::ffff:/, '');
  }
  return peer || 'unknown';
}
const isHttps = (req) => !!req.socket?.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
// A short code that is easy to read out of a log and type: 12 letters/digits without look-alikes.
function makeCode() {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(12)) s += abc[b % abc.length];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export class Auth {
  constructor({ dataDir, mode, publicUrl }) {
    this.mode = mode;
    this.file = path.join(dataDir, 'auth.json');
    this.sessFile = path.join(dataDir, 'sessions.json');
    this.publicUrl = publicUrl || null;
    this.fails = new Map(); // ip -> [ms...]
    this.allFails = [];
    this.setupCode = null;
    this.saveTimer = null;
    try { this.account = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.account = null; }
    if (!this.account?.hash) this.account = null;
    try { this.sessions = JSON.parse(fs.readFileSync(this.sessFile, 'utf8')) || {}; } catch { this.sessions = {}; }
  }

  /** First start: take the password from CHATLENS_ADMIN_PASSWORD, or print a setup code. */
  async init() {
    if (this.mode !== 'builtin') {
      if (this.mode === 'proxy') console.log('Sign-in: CHATLENS_AUTH=proxy, trusting the login proxy in front of ChatLens.');
      return;
    }
    const seed = process.env.CHATLENS_ADMIN_PASSWORD || '';
    if (!this.account && seed) {
      if (seed.length < MIN_PASSWORD) console.warn(`CHATLENS_ADMIN_PASSWORD is shorter than ${MIN_PASSWORD} characters and was not used.`);
      else { await this._setPassword(seed); console.log('Sign-in: the owner password was set from CHATLENS_ADMIN_PASSWORD. You can remove it from your settings now.'); }
    } else if (this.account && seed) {
      console.log('Sign-in: CHATLENS_ADMIN_PASSWORD is ignored because an owner password already exists (change it in Settings > Account).');
    }
    if (!this.account) {
      this.setupCode = makeCode();
      const where = this.publicUrl ? `${this.publicUrl.replace(/\/$/, '')}/setup` : 'ChatLens in your browser';
      console.log([
        '',
        '================================================================',
        '  ChatLens first-time setup',
        `  Open ${where} and enter this one-time setup code:`,
        '',
        `      ${this.setupCode}`,
        '',
        '  (A new code is printed each time ChatLens starts until the owner password is set.)',
        '================================================================',
        '',
      ].join('\n'));
    } else console.log('Sign-in: built-in (owner password set).');
  }

  async _setPassword(pw) {
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(pw, salt);
    this.account = { algo: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString('base64'), hash: hash.toString('base64'), changed: new Date().toISOString() };
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.account), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }
  async _checkPassword(pw) {
    const a = this.account;
    if (!a || typeof pw !== 'string' || !pw || pw.length > 1000) return false;
    const want = Buffer.from(a.hash, 'base64');
    const got = await new Promise((ok, fail) => crypto.scrypt(pw, Buffer.from(a.salt, 'base64'), want.length, { N: a.N, r: a.r, p: a.p, maxmem: SCRYPT.maxmem }, (e, k) => (e ? fail(e) : ok(k))));
    return sameHash(got, want);
  }

  // ---- sessions ----
  _saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.writeFileSync(this.sessFile + '.tmp', JSON.stringify(this.sessions), { mode: 0o600 });
        fs.renameSync(this.sessFile + '.tmp', this.sessFile);
      } catch (e) { console.error('saving sessions:', e.message); }
    }, 2000);
    this.saveTimer.unref?.();
  }
  _cookie(req, value, maxAge) {
    return `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}`;
  }
  _newSession(req, res) {
    const now = Date.now();
    for (const [k, s] of Object.entries(this.sessions)) if (s.expires < now) delete this.sessions[k];
    const ids = Object.keys(this.sessions);
    if (ids.length >= MAX_SESSIONS) ids.sort((a, b) => this.sessions[a].seen - this.sessions[b].seen).slice(0, ids.length - MAX_SESSIONS + 1).forEach((k) => delete this.sessions[k]);
    const token = crypto.randomBytes(32).toString('base64url');
    const id = sha(token);
    this.sessions[id] = { created: now, seen: now, expires: now + SESSION_MS, agent: String(req.headers['user-agent'] || '').slice(0, 160) };
    this._saveSoon();
    res.setHeader('Set-Cookie', this._cookie(req, token, SESSION_DAYS * 86400));
    return id;
  }
  /** The signed-in session for this request (extending it as it is used), or null. */
  session(req, res) {
    const token = readCookie(req, COOKIE);
    if (!token || !/^[\w-]{20,100}$/.test(token)) return null;
    const id = sha(token);
    const s = this.sessions[id];
    const now = Date.now();
    if (!s) return null;
    if (s.expires < now) { delete this.sessions[id]; this._saveSoon(); return null; }
    if (now - s.seen > SLIDE_MS) {
      s.seen = now; s.expires = now + SESSION_MS;
      this._saveSoon();
      if (!res.headersSent) res.setHeader('Set-Cookie', this._cookie(req, token, SESSION_DAYS * 86400));
    }
    return { id, ...s };
  }

  // ---- wrong-password throttling ----
  _blocked(ip) {
    const now = Date.now();
    this.allFails = this.allFails.filter((t) => now - t < FAIL_WINDOW);
    const mine = (this.fails.get(ip) || []).filter((t) => now - t < FAIL_WINDOW);
    if (mine.length) this.fails.set(ip, mine); else this.fails.delete(ip);
    if (mine.length >= FAIL_PER_IP) return mine[0] + FAIL_WINDOW - now;
    if (this.allFails.length >= FAIL_TOTAL) return this.allFails[0] + FAIL_WINDOW - now;
    return 0;
  }
  _failed(ip) {
    const now = Date.now();
    this.fails.set(ip, [...(this.fails.get(ip) || []), now]);
    this.allFails.push(now);
    if (this.fails.size > 10000) this.fails.delete(this.fails.keys().next().value);
  }
  _tooMany(res, ms, json) {
    const min = Math.max(1, Math.ceil(ms / 60e3));
    res.setHeader('Retry-After', String(Math.ceil(ms / 1000)));
    return json(res, 429, { error: `Too many wrong attempts. Try again in ${min} minute${min === 1 ? '' : 's'}.` });
  }

  /**
   * Builtin mode's gate, run before every route. Returns true when it answered the request itself
   * (a sign-in page, a sign-in call, or a refusal); false lets the request through.
   */
  async gate(req, res, url, { json, readBody }) {
    if (this.mode !== 'builtin') return false;
    const p = url.pathname;
    // /downloads/link/*: an install link from Settings; the route itself checks its signature and expiry
    if (OPEN.has(p) || p.startsWith('/agent/') || p.startsWith('/downloads/link/')) return false;
    if (p === '/login' || p === '/setup') {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return true; }
      const want = this.account ? '/login' : '/setup';
      if (this.account && this.session(req, res)) { redirect(res, '/'); return true; }
      if (p !== want) { redirect(res, want); return true; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
      res.end(p === '/setup' ? setupPage() : loginPage());
      return true;
    }
    if (p.startsWith('/auth/')) { await this._authCall(req, res, p, { json, readBody }); return true; }
    const s = this.session(req, res);
    if (s) { req.chatlensSession = s; return false; }
    // Signed out.
    if (p.startsWith('/api/')) { json(res, 401, { error: 'Sign in to ChatLens first.', signin: true }); return true; }
    if (req.method === 'GET' && (p === '/' || /text\/html/.test(req.headers.accept || ''))) { redirect(res, this.account ? '/login' : '/setup'); return true; }
    res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Sign in to ChatLens first.');
    return true;
  }

  // POST /auth/login, /auth/setup, /auth/logout
  async _authCall(req, res, p, { json, readBody }) {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    // Same CSRF guard as the API: a custom header forces a CORS preflight, which is never granted.
    if (req.headers['x-chatlens'] !== '1') return json(res, 403, { error: 'missing X-ChatLens header' });
    if (p === '/auth/logout') {
      const token = readCookie(req, COOKIE);
      if (token) { delete this.sessions[sha(token)]; this._saveSoon(); }
      res.setHeader('Set-Cookie', this._cookie(req, '', 0));
      return json(res, 200, { ok: true });
    }
    const ip = clientIp(req);
    const wait = this._blocked(ip);
    if (wait) return this._tooMany(res, wait, json);
    let b;
    try { b = await readBody(req); } catch { return json(res, 400, { error: 'bad request' }); }
    if (p === '/auth/setup') {
      if (this.account) return json(res, 409, { error: 'The owner password is already set. Sign in instead.', signin: true });
      const code = normCode(b.code);
      if (!code || !sameHash(Buffer.from(sha(code)), Buffer.from(sha(normCode(this.setupCode))))) {
        this._failed(ip);
        return json(res, 403, { error: 'That setup code is not right. It is in the server log (docker compose logs chatlens).' });
      }
      const pw = typeof b.password === 'string' ? b.password : '';
      if (pw.length < MIN_PASSWORD) return json(res, 400, { error: `Use at least ${MIN_PASSWORD} characters.` });
      if (pw.length > 200) return json(res, 400, { error: 'That password is too long.' });
      await this._setPassword(pw);
      this.setupCode = null;
      this.fails.delete(ip);
      console.log('Sign-in: the owner password was set on the setup page.');
      this._newSession(req, res);
      return json(res, 200, { ok: true });
    }
    if (p === '/auth/login') {
      if (!this.account) return json(res, 409, { error: 'No owner password yet.', setup: true });
      if (!(await this._checkPassword(b.password))) {
        this._failed(ip);
        const left = this._blocked(ip);
        return left ? this._tooMany(res, left, json) : json(res, 403, { error: 'Wrong password.' });
      }
      this.fails.delete(ip);
      this._newSession(req, res);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'not found' });
  }

  /** /api/auth (any mode): GET says how sign-in works; POST /api/auth/password changes the password. */
  async handleApi(req, res, p, { json, readBody }) {
    if (p === '/api/auth' && req.method === 'GET') {
      const s = req.chatlensSession;
      return json(res, 200, { mode: this.mode, signed_in_since: s ? new Date(s.created).toISOString() : null, days: SESSION_DAYS });
    }
    if (this.mode !== 'builtin') return json(res, 404, { error: 'ChatLens is not using its own sign-in.' });
    if (p === '/api/auth/password' && req.method === 'POST') {
      const ip = clientIp(req);
      const wait = this._blocked(ip);
      if (wait) return this._tooMany(res, wait, json);
      const b = await readBody(req);
      if (!(await this._checkPassword(b.current))) {
        this._failed(ip);
        return json(res, 403, { error: 'The current password is not right.' });
      }
      const pw = typeof b.password === 'string' ? b.password : '';
      if (pw.length < MIN_PASSWORD) return json(res, 400, { error: `Use at least ${MIN_PASSWORD} characters.` });
      if (pw.length > 200) return json(res, 400, { error: 'That password is too long.' });
      await this._setPassword(pw);
      // Every other device has to sign in again with the new password.
      const keep = req.chatlensSession?.id;
      for (const k of Object.keys(this.sessions)) if (k !== keep) delete this.sessions[k];
      this._saveSoon();
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'not found' });
  }
}

function redirect(res, to) {
  res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' });
  res.end();
}

// ---------- the sign-in pages (self-contained: nothing else is reachable before signing in) ----------
const PAGE_CSS = `
:root { --bg:#f7f6f2; --panel:#fff; --text:#1f1e1c; --muted:#6f6b63; --border:#e5e2da; --accent:#c96442; --err:#b3261e; }
@media (prefers-color-scheme: dark) { :root { --bg:#1b1a18; --panel:#22211f; --text:#ecebe7; --muted:#a29d93; --border:#383632; --accent:#e07a58; --err:#ff8a80; } }
* { box-sizing: border-box; }
html, body { margin:0; min-height:100%; background:var(--bg); color:var(--text); font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; }
body { display:flex; align-items:center; justify-content:center; min-height:100vh; min-height:100dvh; padding:24px; }
main { width:100%; max-width:380px; background:var(--panel); border:1px solid var(--border); border-radius:18px; padding:28px 26px 24px; box-shadow:0 10px 30px rgba(0,0,0,.12); }
.brand { display:flex; align-items:center; gap:10px; margin-bottom:18px; }
.brand img { width:36px; height:36px; }
.brand b { font-size:20px; letter-spacing:-.01em; }
h1 { font-size:17px; margin:0 0 6px; }
p { margin:0 0 14px; color:var(--muted); font-size:13.5px; }
label { display:block; font-size:13px; font-weight:600; margin:12px 0 5px; }
input { width:100%; font:inherit; color:inherit; background:var(--bg); border:1px solid var(--border); border-radius:12px; padding:10px 12px; outline:none; }
input:focus { border-color:var(--accent); }
button { width:100%; margin-top:18px; font:inherit; font-weight:600; color:#fff; background:var(--accent); border:1px solid var(--accent); border-radius:12px; padding:10px 18px; cursor:pointer; }
button:disabled { opacity:.5; cursor:default; }
.msg { min-height:20px; margin-top:12px; font-size:13.5px; color:var(--err); }
code { font-size:12.5px; }`;

function page(title, body, script) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f7f6f2" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#1b1a18" media="(prefers-color-scheme: dark)">
<title>${title} · ChatLens</title><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.svg">
<style>${PAGE_CSS}</style></head><body><main>
<div class="brand"><img src="/icon.svg" alt=""><b>ChatLens</b></div>
${body}
</main><script>
const msg = document.getElementById('msg');
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), j);
  return j;
}
// Back to where you were going (the address keeps the chat after the #).
const home = () => location.replace('/' + location.hash);
${script}
</script></body></html>`;
}

function loginPage() {
  return page('Sign in', `
<h1>Sign in</h1>
<p>Enter the ChatLens owner password. This device stays signed in for ${SESSION_DAYS} days after your last visit.</p>
<form id="f">
  <input type="text" name="username" autocomplete="username" value="ChatLens owner" hidden>
  <label for="pw">Password</label>
  <input id="pw" type="password" autocomplete="current-password" required autofocus>
  <button id="go" type="submit">Sign in</button>
  <div id="msg" class="msg" role="alert"></div>
</form>`, `
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const go = document.getElementById('go'); go.disabled = true; msg.textContent = '';
  try { await post('/auth/login', { password: document.getElementById('pw').value }); home(); }
  catch (err) { if (err.setup) location.replace('/setup' + location.hash); msg.textContent = err.message; document.getElementById('pw').select(); }
  finally { go.disabled = false; }
});`);
}

function setupPage() {
  return page('Set up', `
<h1>Set up ChatLens</h1>
<p>Choose the owner password for this ChatLens. To prove the server is yours, enter the one-time setup code from its log: <code>docker compose logs chatlens</code>.</p>
<form id="f">
  <label for="code">Setup code</label>
  <input id="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" required autofocus>
  <input type="text" name="username" autocomplete="username" value="ChatLens owner" hidden>
  <label for="pw">New password</label>
  <input id="pw" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>
  <label for="pw2">Type it again</label>
  <input id="pw2" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>
  <button id="go" type="submit">Create password and sign in</button>
  <div id="msg" class="msg" role="alert"></div>
</form>`, `
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = document.getElementById('pw').value;
  if (pw !== document.getElementById('pw2').value) { msg.textContent = 'The two passwords are different.'; return; }
  const go = document.getElementById('go'); go.disabled = true; msg.textContent = '';
  try { await post('/auth/setup', { code: document.getElementById('code').value, password: pw }); home(); }
  catch (err) { if (err.signin) location.replace('/login' + location.hash); msg.textContent = err.message; }
  finally { go.disabled = false; }
});`);
}

/** The page for a request that arrived under a host name ChatLens wasn't told about. */
export function unknownHostPage(host) {
  const h = String(host || '').replace(/[^\w.:\-\[\]]/g, '').slice(0, 200) || 'this address';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Unknown address · ChatLens</title><style>${PAGE_CSS} main { max-width:560px; } pre { background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:10px 12px; overflow-x:auto; font-size:13px; }</style></head>
<body><main><div class="brand"><b>ChatLens</b></div>
<h1>ChatLens doesn't answer to “${h}” yet</h1>
<p>To protect against DNS rebinding, ChatLens only answers requests for the host names it was given. If this is the address you use for ChatLens, set it in the server's <code>.env</code> file and restart (<code>docker compose up -d</code>):</p>
<pre>CHATLENS_PUBLIC_URL=https://${h}</pre>
<p>For more than one name, list them (comma separated) in <code>CHATLENS_ALLOWED_HOSTS</code> instead, for example <code>CHATLENS_ALLOWED_HOSTS=${h},chatlens.lan:4477</code>.</p>
</main></body></html>`;
}
