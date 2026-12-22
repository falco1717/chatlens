// PC agent self-update, re-pairing in place, and signed download links: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentUpdater, installedAgent, versionOf, sha256, hashFiles } from '../lib/agentupdate.mjs';
import { PcRegistry, installScript } from '../lib/pcs.mjs';
import { DownloadLinks } from '../lib/downloads.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `chatlens-${p}-`));
const AGENT_OK = "if (process.argv.includes('--selftest')) { console.log('chatlens-agent-ok'); process.exit(0); }\n";

// A tiny server with /agent/release and /agent/files/* (files can be changed or corrupted per test).
async function fakeServer(files, { corrupt = null } = {}) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const hashes = Object.fromEntries(Object.entries(files).map(([n, c]) => [n, sha256(Buffer.from(c))]));
    if (u.pathname === '/agent/release') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, version: versionOf(hashes), files: hashes })); }
    const n = u.pathname.slice('/agent/files/'.length);
    if (!(n in files)) { res.writeHead(404); return res.end(); }
    res.writeHead(200); res.end(n === corrupt ? files[n] + '// changed in transit\n' : files[n]);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const hashes = Object.fromEntries(Object.entries(files).map(([n, c]) => [n, sha256(Buffer.from(c))]));
  return { url: `http://127.0.0.1:${server.address().port}`, version: versionOf(hashes), close: () => server.close() };
}
function installAt(dir, files) {
  for (const [n, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), c); }
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ server: 'http://x', pcId: 'abc', token: 't' }));
}

const OLD = { 'sync/chatlens-sync.mjs': AGENT_OK + '// v1\n', 'lib/a.mjs': 'export const v = 1;\n' };
const NEW = { 'sync/chatlens-sync.mjs': AGENT_OK + '// v2\n', 'lib/a.mjs': 'export const v = 2;\n', 'lib/b.mjs': 'export const added = true;\n' };

test('only an installed agent (config.json beside it, not a checkout) updates itself', () => {
  const dir = tmp('inst');
  const cfg = { server: 'http://x', token: 't' };
  assert.equal(installedAgent(dir, { cfg, env: {} }), false); // no config.json beside it
  installAt(dir, OLD);
  assert.equal(installedAgent(dir, { cfg, env: {} }), true);
  assert.equal(installedAgent(dir, { cfg: { host: 'me@server' }, env: {} }), false); // SSH mode
  assert.equal(installedAgent(dir, { cfg, env: { CHATLENS_SYNC_CONFIG: 'elsewhere.json' } }), false);
  assert.equal(installedAgent(dir, { cfg, env: { CHATLENS_AUTO_UPDATE: '0' } }), false);
  fs.mkdirSync(path.join(dir, '.git'));
  assert.equal(installedAgent(dir, { cfg, env: {} }), false); // a git working copy
  fs.rmSync(dir, { recursive: true, force: true });
});

test('downloads, verifies and swaps in the announced version; keeps the old files until it connects', async () => {
  const dir = tmp('upd'); installAt(dir, OLD);
  const srv = await fakeServer(NEW);
  const u = new AgentUpdater({ appDir: dir, stateDir: dir, server: srv.url, token: 't', enabled: true });
  u.mine(Object.keys(OLD));
  assert.equal(u.wants(srv.version), true);
  assert.equal(await u.tick(srv.version, false), false); // busy: nothing happens
  assert.equal(await u.tick(srv.version, true, { idleMs: 0 }), false); // first idle pass only starts the clock
  assert.equal(await u.tick(srv.version, true, { idleMs: 0 }), true);  // still idle: updated, restart
  assert.deepEqual(hashFiles(dir, Object.keys(NEW)), Object.fromEntries(Object.entries(NEW).map(([n, c]) => [n, sha256(Buffer.from(c))])));
  assert.equal(fs.readFileSync(path.join(dir, '.previous', 'lib/a.mjs'), 'utf8'), OLD['lib/a.mjs']);
  assert.ok(!fs.existsSync(path.join(dir, '.update')));
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'update-state.json'), 'utf8'));
  assert.equal(st.pending.version, srv.version);
  // the restarted agent reaches the server: the update is final
  const again = new AgentUpdater({ appDir: dir, stateDir: dir, server: srv.url, token: 't', enabled: true });
  assert.equal(again.onStart(), false);
  again.connected();
  assert.ok(!fs.existsSync(path.join(dir, '.previous')));
  again.mine(Object.keys(NEW));
  assert.equal(again.wants(srv.version), false);
  srv.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('a file that does not match its hash fails the update, changes nothing, and backs off', async () => {
  const dir = tmp('bad'); installAt(dir, OLD);
  const srv = await fakeServer(NEW, { corrupt: 'lib/a.mjs' });
  const logs = [];
  const u = new AgentUpdater({ appDir: dir, stateDir: dir, server: srv.url, token: 't', enabled: true, log: (t) => logs.push(t) });
  u.mine(Object.keys(OLD));
  await u.tick(srv.version, true, { idleMs: 0 });
  assert.equal(await u.tick(srv.version, true, { idleMs: 0 }), false);
  assert.match(logs.join('\n'), /did not match its announced hash/);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8'), OLD['lib/a.mjs']);
  assert.ok(!fs.existsSync(path.join(dir, 'lib/b.mjs')));
  assert.equal(u.wants(srv.version), false); // waiting before the next try
  assert.ok(u.s.nextTry > Date.now() + 9 * 60e3);
  srv.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('a new agent that does not load is never swapped in', async () => {
  const dir = tmp('broken'); installAt(dir, OLD);
  const srv = await fakeServer({ ...NEW, 'sync/chatlens-sync.mjs': 'this is not javascript (\n' });
  const logs = [];
  const u = new AgentUpdater({ appDir: dir, stateDir: dir, server: srv.url, token: 't', enabled: true, log: (t) => logs.push(t) });
  u.mine(Object.keys(OLD));
  await u.tick(srv.version, true, { idleMs: 0 });
  assert.equal(await u.tick(srv.version, true, { idleMs: 0 }), false);
  assert.match(logs.join('\n'), /does not start/);
  assert.equal(fs.readFileSync(path.join(dir, 'sync/chatlens-sync.mjs'), 'utf8'), OLD['sync/chatlens-sync.mjs']);
  srv.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('an update interrupted mid-swap, or one that keeps crashing, is put back at the next start', async () => {
  const dir = tmp('roll'); installAt(dir, OLD);
  const srv = await fakeServer(NEW);
  const u = new AgentUpdater({ appDir: dir, stateDir: dir, server: srv.url, token: 't', enabled: true });
  u.mine(Object.keys(OLD));
  assert.equal(await u.apply(srv.version), 'updated');
  // the new version crashes before it reaches the server, start after start
  for (let i = 0; i < 3; i++) assert.equal(new AgentUpdater({ appDir: dir, stateDir: dir, enabled: true }).onStart(), false);
  const last = new AgentUpdater({ appDir: dir, stateDir: dir, enabled: true });
  assert.equal(last.onStart(), true); // 4th start: back to the old files
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8'), OLD['lib/a.mjs']);
  assert.ok(!fs.existsSync(path.join(dir, 'lib/b.mjs')));
  assert.equal(last.s.bad.version, srv.version);
  last.mine(Object.keys(OLD));
  assert.equal(last.wants(srv.version), false); // not tried again for a day
  // interrupted while swapping
  const v = new AgentUpdater({ appDir: dir, stateDir: dir, server: srv.url, token: 't', enabled: true });
  v.s = {}; v.mine(Object.keys(OLD));
  await v.apply(srv.version);
  v.s.pending.swapping = true; v._save();
  assert.equal(new AgentUpdater({ appDir: dir, stateDir: dir, enabled: true }).onStart(), true);
  assert.equal(fs.readFileSync(path.join(dir, 'lib/a.mjs'), 'utf8'), OLD['lib/a.mjs']);
  srv.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('re-pairing with a valid key keeps the PC entry and rotates its key; a stale key adds a new PC', () => {
  const root = tmp('pcs'); const dataDir = path.join(root, 'state'); fs.mkdirSync(dataDir);
  const reg = new PcRegistry({ dataDir, legacySyncDir: null, bridgeDir: path.join(root, 'bridge') });
  const first = reg.claim(reg.createPairing().code, 'PC-A');
  const again = reg.claim(reg.createPairing().code, 'PC-A', { pcId: first.id, token: first.token });
  assert.equal(again.id, first.id);
  assert.equal(again.replaced, true);
  assert.notEqual(again.token, first.token);
  assert.equal(reg.pcs.length, 1);
  assert.equal(reg.authenticate({ headers: { authorization: `Bearer ${first.token}` } }), null); // the old key stops working
  assert.equal(reg.authenticate({ headers: { authorization: `Bearer ${again.token}` } })?.id, first.id);
  const other = reg.claim(reg.createPairing().code, 'PC-A', { pcId: first.id, token: 'not-the-key' });
  assert.notEqual(other.id, first.id);
  assert.equal(reg.pcs.length, 2);
  assert.equal(reg.claim('expired-code', 'x', null), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the installer has a test override for its folder and stops only its own agent', () => {
  const s = installScript('https://chatlens.example.com', 'CODE123');
  assert.match(s, /\$env:CHATLENS_AGENT_DIR/);
  assert.match(s, /CHATLENS_AGENT_STARTUP -ne '0'/);
  assert.match(s, /replace = @\{ pcId/);
  assert.match(s, /'lib\/agentupdate\.mjs'/);
  assert.match(s, /CommandLine\.ToLower\(\)\.Contains\(\$mine\)/);
});

test('download links: valid for their file until they expire, and cannot be forged', () => {
  const dir = tmp('dl');
  const links = new DownloadLinks(dir);
  const { token, expires } = links.make('chatlens.apk');
  assert.ok(new Date(expires) - Date.now() > 23.9 * 3600e3);
  assert.equal(links.check('chatlens.apk', token), true);
  assert.equal(links.check('other.apk', token), false);
  assert.equal(links.check('chatlens.apk', token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))), false);
  assert.equal(links.check('chatlens.apk', token, Date.now() + 25 * 3600e3), false); // expired
  const [exp, sig] = token.split('.');
  assert.equal(links.check('chatlens.apk', `${Number(exp) + 86400}.${sig}`), false); // a later expiry needs a new signature
  assert.equal(new DownloadLinks(dir).check('chatlens.apk', token), true); // the key survives a restart
  fs.rmSync(dir, { recursive: true, force: true });
});
