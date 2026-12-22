// Built-in sign-in checks: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Auth, authMode } from '../lib/auth.mjs';

const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
async function readBody(req) { const c = []; for await (const x of req) c.push(x); return c.length ? JSON.parse(Buffer.concat(c).toString()) : {}; }

// A tiny server with the same order as server.mjs: the gate first, then the routes.
async function start(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatlens-auth-'));
  Object.assign(process.env, env);
  const log = console.log; console.log = () => {};
  const auth = new Auth({ dataDir: dir, mode: 'builtin' });
  await auth.init();
  console.log = log;
  for (const k of Object.keys(env)) delete process.env[k];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (await auth.gate(req, res, url, { json, readBody })) return;
    if (url.pathname.startsWith('/api/auth')) return auth.handleApi(req, res, url.pathname, { json, readBody });
    json(res, 200, { ok: true, path: url.pathname });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (p, { method = 'GET', body, cookie, headers = {} } = {}) => fetch(base + p, {
    method, redirect: 'manual',
    headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { auth, dir, call, close: () => { server.close(); clearTimeout(auth.saveTimer); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const cookieOf = (r) => (r.headers.get('set-cookie') || '').split(';')[0];

test('mode: explicit setting wins; hosted defaults to builtin; loopback-only defaults to none', () => {
  const was = process.env.CHATLENS_AUTH;
  delete process.env.CHATLENS_AUTH;
  assert.equal(authMode({ hosted: true, host: '0.0.0.0' }), 'builtin');
  assert.equal(authMode({ hosted: false, host: '127.0.0.1' }), 'none');
  assert.equal(authMode({ hosted: false, host: '0.0.0.0' }), 'builtin');
  process.env.CHATLENS_AUTH = 'proxy';
  assert.equal(authMode({ hosted: true, host: '0.0.0.0' }), 'proxy');
  process.env.CHATLENS_AUTH = 'none';
  assert.equal(authMode({ hosted: true, host: '0.0.0.0' }), 'none');
  if (was === undefined) delete process.env.CHATLENS_AUTH; else process.env.CHATLENS_AUTH = was;
});

test('setup needs the code from the log, then the session cookie opens everything', async () => {
  const s = await start();
  try {
    assert.equal((await s.call('/')).headers.get('location'), '/setup');
    assert.equal((await s.call('/api/chats')).status, 401);
    for (const p of ['/agent/hello', '/sw.js', '/manifest.webmanifest', '/.well-known/assetlinks.json', '/icon-192.png']) assert.equal((await s.call(p)).status, 200, p);
    assert.equal((await s.call('/auth/setup', { method: 'POST', body: { code: 'AAAA-BBBB-CCCC', password: 'long enough' } })).status, 403);
    const r = await s.call('/auth/setup', { method: 'POST', body: { code: s.auth.setupCode.toLowerCase(), password: 'long enough' } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    assert.doesNotMatch(r.headers.get('set-cookie'), /Secure/);
    const cookie = cookieOf(r);
    assert.equal((await s.call('/api/chats', { cookie })).status, 200);
    assert.equal((await s.call('/auth/setup', { method: 'POST', body: { code: 'x', password: 'another one' } })).status, 409);
    // Behind an https proxy the cookie is Secure.
    const r2 = await s.call('/auth/login', { method: 'POST', body: { password: 'long enough' }, headers: { 'X-Forwarded-Proto': 'https' } });
    assert.match(r2.headers.get('set-cookie'), /; Secure/);
    // Logging out ends that session only.
    assert.equal((await s.call('/auth/logout', { method: 'POST', cookie: cookieOf(r2) })).status, 200);
    assert.equal((await s.call('/api/chats', { cookie: cookieOf(r2) })).status, 401);
    assert.equal((await s.call('/api/chats', { cookie })).status, 200);
  } finally { s.close(); }
});

test('sign-in calls need the X-ChatLens header', async () => {
  const s = await start({ CHATLENS_ADMIN_PASSWORD: 'from the env' });
  try {
    assert.equal((await s.call('/auth/login', { method: 'POST', body: { password: 'from the env' }, headers: { 'X-ChatLens': '' } })).status, 403);
    assert.equal((await s.call('/auth/login', { method: 'POST', body: { password: 'from the env' } })).status, 200);
  } finally { s.close(); }
});

test('wrong passwords are throttled per address; a password change signs out other devices', async () => {
  const s = await start({ CHATLENS_ADMIN_PASSWORD: 'right password' });
  try {
    const from = (ip) => ({ 'X-Forwarded-For': `9.9.9.9, ${ip}` }); // the last entry is the one our proxy added
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await s.call('/auth/login', { method: 'POST', body: { password: 'nope' }, headers: from('203.0.113.5') })).status);
    assert.deepEqual(codes, [403, 403, 403, 403, 429, 429]);
    const blocked = await s.call('/auth/login', { method: 'POST', body: { password: 'right password' }, headers: from('203.0.113.5') });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    const a = cookieOf(await s.call('/auth/login', { method: 'POST', body: { password: 'right password' }, headers: from('203.0.113.6') }));
    const b = cookieOf(await s.call('/auth/login', { method: 'POST', body: { password: 'right password' }, headers: from('203.0.113.6') }));
    assert.equal((await s.call('/api/auth/password', { method: 'POST', cookie: a, body: { current: 'right password', password: 'new password' }, headers: from('203.0.113.6') })).status, 200);
    assert.equal((await s.call('/api/chats', { cookie: a })).status, 200);
    assert.equal((await s.call('/api/chats', { cookie: b })).status, 401);
    assert.equal((await s.call('/auth/login', { method: 'POST', body: { password: 'new password' }, headers: from('203.0.113.6') })).status, 200);
  } finally { s.close(); }
});
