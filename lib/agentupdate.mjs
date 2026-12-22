// Keeping a paired PC's agent up to date.
//
// The server announces a version: a hash of the agent's files (lib/pcs.mjs AGENT_FILES). An agent
// that was put on the PC by the installer (Settings > PCs > Add a PC) compares it with its own files
// and, while it has nothing to do, downloads the new ones into a folder beside itself, checks every
// hash against what the server announced, makes sure the new agent loads, swaps the files in
// (all of them or none) and restarts. A failed try waits longer before the next one. An agent run
// from a git working copy (the SSH setup) never updates itself.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The version both sides compare: a hash over every file's name and hash. */
export function versionOf(hashes) {
  const names = Object.keys(hashes).sort();
  return sha256(names.map((n) => `${n} ${hashes[n]}\n`).join('')).slice(0, 16);
}

/** { name: sha256 } for files under root (null for a missing file). */
export function hashFiles(root, names) {
  const out = {};
  for (const n of names) { try { out[n] = sha256(fs.readFileSync(path.join(root, n))); } catch { out[n] = null; } }
  return out;
}

/**
 * Is this agent one the installer put in place? Its config.json sits beside it (not given with
 * CHATLENS_SYNC_CONFIG), it talks HTTPS to a server, and its folder is not a ChatLens checkout.
 */
export function installedAgent(appDir, { cfg = {}, env = process.env } = {}) {
  if (/^(0|false|no|off)$/i.test(env.CHATLENS_AUTO_UPDATE || '') || cfg.autoUpdate === false) return false;
  if (env.CHATLENS_SYNC_CONFIG) return false;
  if (!cfg.server || !cfg.token) return false;
  if (!fs.existsSync(path.join(appDir, 'config.json'))) return false;
  for (const marker of ['.git', 'server.mjs', 'package-lock.json', 'public']) if (fs.existsSync(path.join(appDir, marker))) return false;
  return true;
}

const STAGE = '.update';       // new files while they are checked
const PREVIOUS = '.previous';  // the files they replaced, until the new agent has connected once
const RETRY_MIN = 10 * 60e3, RETRY_MAX = 12 * 3600e3;

export class AgentUpdater {
  constructor({ appDir, stateDir, server, token, enabled, log = () => {}, fetchImpl = fetch }) {
    Object.assign(this, { appDir, stateDir, server, token, enabled: !!enabled, log, fetch: fetchImpl });
    this.file = path.join(stateDir, 'update-state.json');
    try { this.s = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.s = {}; }
    this.mineFor = null; // { names, version }
    this.idleSince = 0;
  }
  _save() { try { fs.writeFileSync(this.file, JSON.stringify(this.s, null, 1)); } catch { /* read-only folder: no memory of tries */ } }

  /** This agent's own version, over the files the server lists. */
  mine(names) {
    const key = names.slice().sort().join('|');
    if (this.mineFor?.key !== key) this.mineFor = { key, version: versionOf(hashFiles(this.appDir, names)) };
    return this.mineFor.version;
  }

  /**
   * At start: finish or undo an update the last run left half done, and give up on a new version
   * that keeps crashing before it reaches the server. True = files were put back; restart.
   */
  onStart() {
    if (!this.enabled || !this.s.pending) return false;
    const p = this.s.pending;
    if (p.swapping) { this.log(`update to ${p.version} was interrupted; putting the previous files back`); return this._rollback(p, 'interrupted'); }
    p.starts = (p.starts || 0) + 1;
    this._save();
    if (p.starts > 3) { this.log(`version ${p.version} did not reach the server in ${p.starts - 1} starts; going back to ${p.from}`); return this._rollback(p, 'crashed'); }
    return false;
  }
  /** The server answered: an update that brought us here worked. */
  connected() {
    if (!this.enabled || !this.s.pending) return;
    const p = this.s.pending;
    if (versionOf(hashFiles(this.appDir, p.names || [])) === p.version) this.log(`now running agent version ${p.version}`);
    delete this.s.pending; this.s.fails = 0; delete this.s.nextTry;
    this._save();
    fs.rmSync(path.join(this.appDir, PREVIOUS), { recursive: true, force: true });
  }
  _rollback(p, why) {
    const prev = path.join(this.appDir, PREVIOUS);
    for (const n of p.names || []) {
      const back = path.join(prev, n), cur = path.join(this.appDir, n);
      try {
        if (fs.existsSync(back)) { fs.rmSync(cur, { force: true }); fs.renameSync(back, cur); }
        else if (p.added?.includes(n)) fs.rmSync(cur, { force: true });
      } catch (e) { this.log(`could not put back ${n}: ${e.message}`); }
    }
    fs.rmSync(prev, { recursive: true, force: true });
    delete this.s.pending;
    this.s.bad = { version: p.version, why, until: Date.now() + 24 * 3600e3 };
    this._save();
    return true;
  }

  /** Should this agent move to the version the server announced? (not counting whether it is idle) */
  wants(version) {
    if (!this.enabled || !version || this.s.pending) return false;
    if (this.s.bad?.version === version && this.s.bad.until > Date.now()) return false;
    if (this.s.nextTry && this.s.nextTry > Date.now()) return false;
    return this.mineFor ? this.mineFor.version !== version : true;
  }

  /**
   * Called on every pass with the announced version and whether the agent is idle. Updates after
   * 10 s of being idle. Resolves true when new files are in place and the agent should restart.
   */
  async tick(version, idle, { idleMs = 10000 } = {}) {
    if (!this.wants(version)) { this.idleSince = 0; return false; }
    if (!idle) { this.idleSince = 0; return false; }
    if (!this.idleSince) { this.idleSince = Date.now(); return false; }
    if (Date.now() - this.idleSince < idleMs) return false;
    this.idleSince = 0;
    try {
      return (await this.apply(version)) === 'updated';
    } catch (e) {
      this.s.fails = (this.s.fails || 0) + 1;
      const wait = Math.min(RETRY_MAX, RETRY_MIN * 2 ** (this.s.fails - 1));
      this.s.nextTry = Date.now() + wait;
      this._save();
      this.log(`update to ${version} failed (${e.message}); trying again in ${Math.round(wait / 60e3)} min`);
      fs.rmSync(path.join(this.appDir, STAGE), { recursive: true, force: true });
      return false;
    }
  }

  async _get(p, opts = {}) {
    const res = await this.fetch(`${this.server}${p}`, { ...opts, headers: { Authorization: `Bearer ${this.token}`, ...(opts.headers || {}) }, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
    return res;
  }

  /** Download, check, try and swap in the announced version. */
  async apply(version) {
    const rel = await (await this._get('/agent/release', { method: 'POST' })).json();
    if (!rel?.files || rel.version !== version) throw new Error('the server now offers a different version');
    if (versionOf(rel.files) !== rel.version) throw new Error('the server\'s file list does not match its version');
    const names = Object.keys(rel.files);
    if (names.some((n) => !/^(sync|lib)\/[A-Za-z0-9._-]+$/.test(n))) throw new Error('unexpected file name in the release');
    if (this.mine(names) === version) return 'same';
    this.log(`updating the agent from ${this.mineFor.version} to ${version}`);
    const stage = path.join(this.appDir, STAGE);
    fs.rmSync(stage, { recursive: true, force: true });
    for (const n of names) {
      const buf = Buffer.from(await (await this._get(`/agent/files/${n}`)).arrayBuffer());
      const h = sha256(buf);
      if (h !== rel.files[n]) throw new Error(`${n} did not match its announced hash`);
      fs.mkdirSync(path.dirname(path.join(stage, n)), { recursive: true });
      fs.writeFileSync(path.join(stage, n), buf);
    }
    const main = names.find((n) => n.endsWith('chatlens-sync.mjs'));
    if (!main) throw new Error('the release has no agent');
    await selfTest(path.join(stage, main));
    this._swap(stage, names, version);
    fs.rmSync(stage, { recursive: true, force: true });
    return 'updated';
  }

  // Each file is renamed into place (same folder, so each rename is atomic); if any rename fails,
  // the ones already done are undone. A crash in between is undone at the next start (onStart).
  _swap(stage, names, version) {
    const prev = path.join(this.appDir, PREVIOUS);
    fs.rmSync(prev, { recursive: true, force: true });
    const added = names.filter((n) => !fs.existsSync(path.join(this.appDir, n)));
    this.s.pending = { version, from: this.mineFor?.version || null, names, added, swapping: true, starts: 0, at: new Date().toISOString() };
    this._save();
    const done = [];
    try {
      for (const n of names) {
        const cur = path.join(this.appDir, n), back = path.join(prev, n);
        fs.mkdirSync(path.dirname(back), { recursive: true });
        fs.mkdirSync(path.dirname(cur), { recursive: true });
        if (fs.existsSync(cur)) fs.renameSync(cur, back);
        done.push(n);
        fs.renameSync(path.join(stage, n), cur);
      }
    } catch (e) {
      for (const n of done.reverse()) {
        const cur = path.join(this.appDir, n), back = path.join(prev, n);
        try { if (fs.existsSync(back)) { fs.rmSync(cur, { force: true }); fs.renameSync(back, cur); } else fs.rmSync(cur, { force: true }); } catch { /* best effort */ }
      }
      delete this.s.pending;
      this._save();
      throw new Error(`could not swap the files in: ${e.message}`);
    }
    this.s.pending.swapping = false;
    this._save();
  }
}

// The new agent must at least load (every import resolves, no syntax errors) before it replaces this one.
function selfTest(file) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [file, '--selftest'], { cwd: path.dirname(file), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    const t = setTimeout(() => { p.kill(); reject(new Error('the new agent did not start in time')); }, 30000);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 && /chatlens-agent-ok/.test(out) ? resolve() : reject(new Error(`the new agent does not start: ${out.trim().slice(-300) || `exit ${code}`}`)); });
  });
}

/** The image name of a process (Windows), or null. */
function processName(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
    return /^"([^"]+)"/.exec(out.trim())?.[1].toLowerCase() || null;
  } catch { return null; }
}

/**
 * How to restart after an update: under the Startup launcher (wscript running start-sync-hidden.vbs)
 * exiting is enough, it starts the agent again. Otherwise start a copy first, which waits for this one to exit.
 */
export function restartPlan() {
  if (process.platform === 'win32' && /^[wc]script\.exe$/.test(processName(process.ppid) || '')) return 'exit';
  return 'spawn';
}
export function spawnReplacement() {
  const child = spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, CHATLENS_WAIT_PID: String(process.pid) } });
  child.unref();
}
/** A replacement started by spawnReplacement: wait (up to 30 s) for the old agent to be gone. */
export async function waitForPredecessor() {
  const pid = Number(process.env.CHATLENS_WAIT_PID);
  if (!pid) return;
  delete process.env.CHATLENS_WAIT_PID;
  const alive = () => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  for (let i = 0; i < 300 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
}
