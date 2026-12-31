// Small jobs ChatLens runs on the PC for you: plan usage, side questions (/btw),
// memory files (/memory), undoing a file restore, and the file list for @-mentions. Used by both the local
// runner (lib/pcrun.mjs) and the sync agent on paired PCs.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile, execFileSync } from 'node:child_process';

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const UNDO_DIR = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'ChatLens', 'undo')
  : path.join(HOME, '.chatlens', 'undo');

// ---- which Claude Code runs ChatLens's turns ----
// The newest copy on this PC: the standalone CLI, or the one the desktop app keeps up to date
// (%APPDATA%\Claude\claude-code\<version>\<build>\claude.exe), so new models show up without updating the CLI by hand.
export const STANDALONE_CLAUDE = path.join(HOME, '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
const DESKTOP_CLAUDE_DIR = process.platform === 'win32'
  ? path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Claude', 'claude-code') : null;
const semver = (s) => /(\d+)\.(\d+)\.(\d+)/.exec(String(s || ''))?.slice(1).map(Number) || null;
const newerThan = (a, b) => { if (!b) return !!a; if (!a) return false; for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
// `claude --version` of the standalone CLI, asked again after an hour or when the file changes.
let cliVer = null; // { mtime, at, version, busy }
function standaloneVersion() {
  let st; try { st = fs.statSync(STANDALONE_CLAUDE); } catch { return null; }
  const c = cliVer;
  if (c && c.mtime === st.mtimeMs) {
    if (Date.now() - c.at > 3600e3 && !c.busy) { // refresh in the background; keep the last answer meanwhile
      c.busy = true;
      execFile(STANDALONE_CLAUDE, ['--version'], { timeout: 20e3, windowsHide: true, env: turnEnv() }, (e, out) => {
        cliVer = { mtime: st.mtimeMs, at: Date.now(), version: (!e && semver(out)?.join('.')) || c.version };
      });
    }
    return c.version;
  }
  let version = null;
  try { version = semver(execFileSync(STANDALONE_CLAUDE, ['--version'], { timeout: 20e3, windowsHide: true, encoding: 'utf8', env: turnEnv(), stdio: ['ignore', 'pipe', 'ignore'] }))?.join('.') || null; } catch { /* broken install */ }
  cliVer = { mtime: st.mtimeMs, at: Date.now(), version };
  return version;
}
// The desktop app's copies: <version>\<build>\claude.exe. A copy still being written has no .verified marker yet.
function desktopCopies() {
  const out = [];
  if (!DESKTOP_CLAUDE_DIR) return out;
  let versions = [];
  try { versions = fs.readdirSync(DESKTOP_CLAUDE_DIR).filter((n) => /^\d+\.\d+\.\d+$/.test(n)); } catch { return out; }
  for (const v of versions) {
    let builds = [];
    try { builds = fs.readdirSync(path.join(DESKTOP_CLAUDE_DIR, v)); } catch { continue; }
    for (const b of builds) {
      const dir = path.join(DESKTOP_CLAUDE_DIR, v, b), exe = path.join(dir, 'claude.exe');
      let st; try { st = fs.statSync(exe); } catch { continue; }
      if (!st.isFile() || !st.size) continue;
      const verified = fs.existsSync(path.join(dir, '.verified'));
      if (!verified && (fs.existsSync(path.join(dir, '.payload')) || Date.now() - st.mtimeMs < 120e3)) continue;
      out.push({ path: exe, version: v, source: 'desktop' });
    }
  }
  return out;
}
let pick = null, pickAt = 0, lastPicked = null;
let noteChoice = (t) => console.log(t);
/** Where to report which Claude Code is used (once per change). */
export function onClaudeChoice(fn) { noteChoice = fn; }
/** The newest Claude Code here: { path, version, source }. Looked up again after a minute. */
export function newestClaude() {
  if (pick && Date.now() - pickAt < 60e3) return pick;
  const list = [];
  if (fs.existsSync(STANDALONE_CLAUDE)) list.push({ path: STANDALONE_CLAUDE, version: standaloneVersion(), source: 'cli' });
  list.push(...desktopCopies());
  let best = list[0] || { path: 'claude', version: null, source: 'path' };
  for (const c of list.slice(1)) if (newerThan(semver(c.version), semver(best.version))) best = c;
  pick = best; pickAt = Date.now();
  if (best.path !== lastPicked) { lastPicked = best.path; noteChoice(`Claude Code ${best.version || '(version unknown)'} from ${best.source === 'desktop' ? "the desktop app's copy" : best.source === 'cli' ? 'the standalone CLI' : 'PATH'}: ${best.path}`); }
  return best;
}
/** The newest Claude Code here when it is newer than `version` (e.g. the SDK's own copy), else null. */
export function claudeNewerThan(version) {
  const n = newestClaude();
  return n.source !== 'path' && newerThan(semver(n.version), semver(version)) ? n.path : null;
}
/** The Claude Code to run: a path the user set on purpose, else the newest on this PC. */
export function claudeExe(preferred) {
  if (preferred && fs.existsSync(preferred)) return preferred;
  return newestClaude().path;
}

// The environment for a Claude turn ChatLens starts. Variables a Claude session sets for its own children
// (CLAUDECODE, CLAUDE_CODE_ENTRYPOINT=claude-desktop, CLAUDE_EFFORT, ...) are left out, so a ChatLens started from inside
// one doesn't make its chats look like desktop chats. A sign-in token set on purpose stays.
const KEEP_ENV = new Set(['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING']);
export function turnEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (KEEP_ENV.has(k.toUpperCase()) || !/^(CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK_|CLAUDE_PID$|CLAUDE_EFFORT$)/i.test(k)) env[k] = v;
  return { ...env, ...extra };
}

// Run claude -p with text on stdin and --output-format json; resolves { ok, text } or { ok:false, detail }.
function runJson(exe, args, input, { cwd = HOME, timeoutMs = 180e3, env = turnEnv() } = {}) {
  return new Promise((resolve) => {
    const p = spawn(exe, ['-p', ...args, '--output-format', 'json'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
    let out = '', err = '';
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, detail: e.message }); });
    p.on('close', () => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        // Whether Fast mode could run here (only known when the run asked for it).
        const fast = j.fast_mode_state ? { state: j.fast_mode_state, reason: j.fast_mode_disabled_reason || null } : undefined;
        resolve(j.is_error ? { ok: false, detail: String(j.result || 'Claude Code reported an error.') } : { ok: true, text: String(j.result || ''), fast });
      }
      catch { resolve({ ok: false, detail: (err || out).trim().slice(-400) || 'No answer from Claude Code.' }); }
    });
    p.stdin.end(input);
  });
}

// The plan's name the way the desktop app shows it ("Team", "Max", ...). Reads only the plan fields.
export function planName() {
  try {
    const acct = JSON.parse(fs.readFileSync(path.join(HOME, '.claude.json'), 'utf8')).oauthAccount || {};
    const t = String(acct.organizationType || '').replace(/^claude_/, '');
    const names = { team: 'Team', enterprise: 'Enterprise', max: 'Max', pro: 'Pro', free: 'Free' };
    if (names[t]) return names[t];
  } catch { /* not signed in this way */ }
  try {
    const t = JSON.parse(fs.readFileSync(path.join(CLAUDE_DIR, '.credentials.json'), 'utf8')).claudeAiOauth?.subscriptionType;
    if (t) return t[0].toUpperCase() + t.slice(1);
  } catch { /* none */ }
  return null;
}

// Claude Code's /usage: the plan's live limits. Makes no model call and costs nothing.
// It also asks for Fast mode, so the answer says whether Fast mode is available on this login.
export async function readUsage(exe) {
  const r = await runJson(claudeExe(exe), ['--no-session-persistence', '--settings', JSON.stringify({ fastMode: true })], '/usage', { timeoutMs: 60e3 });
  return { ...r, plan: planName() };
}

// The models this Claude Code offers (its model picker), with each one's effort levels and Fast mode.
// Asked through its control protocol: no model call, nothing saved; the process is stopped after the answer.
export function readModels(exe) {
  const bin = claudeExe(exe);
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config'],
        { cwd: HOME, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: turnEnv() });
    } catch (e) { return resolve({ ok: false, detail: e.message }); }
    let buf = '', err = '', done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { p.kill(); } catch { /* gone */ } resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, detail: 'Claude Code did not list its models in time.' }), 45e3);
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 1);
        let o; try { o = JSON.parse(l); } catch { continue; }
        if (o.type !== 'control_response') continue;
        const r = o.response?.response || {};
        if (o.response?.subtype === 'error' || !Array.isArray(r.models)) return finish({ ok: false, detail: String(o.response?.error || 'Claude Code sent no model list.') });
        return finish({ ok: true, models: r.models, claude_code_version: r.claude_code_version || newestClaude().version || null });
      }
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => finish({ ok: false, detail: e.message }));
    p.on('close', () => finish({ ok: false, detail: err.trim().slice(-400) || 'Claude Code stopped before listing its models.' }));
    p.stdin.on('error', () => {});
    p.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'chatlens-models', request: { subtype: 'initialize' } }) + '\n');
  });
}

// ---- @-mentions: files and folders in a chat's folder ----
// Same folders the desktop app leaves out of its file list.
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', '.next', '.nuxt', '.cache', '__pycache__', '.tox', '.venv', 'venv', 'env', '.env', 'coverage', '.nyc_output', '.turbo', '.parcel-cache', 'target', 'vendor', '.terraform', '.gradle', '.m2', '.mvn', '.idea', '.vscode', '.history', '.yarn', '.pnpm-store', '.npm', '.vite', 'AppData', '$RECYCLE.BIN', '$Recycle.Bin', 'System Volume Information']);
const MAX_LISTED = 50000;
const fileLists = new Map(); // folder -> { at, files: Promise<string[]> } (kept briefly, so typing doesn't re-list)
// git ls-files: tracked files plus new ones that aren't ignored. Resolves null when the folder isn't in a repo.
function gitFiles(cwd) {
  return new Promise((resolve) => {
    const p = spawn('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const out = new Set();
    let buf = '', stopped = false;
    const timer = setTimeout(() => { stopped = true; try { p.kill(); } catch { /* gone */ } }, 10e3);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d;
      const parts = buf.split('\0'); buf = parts.pop();
      for (const f of parts) if (f && out.size < MAX_LISTED) out.add(f);
      if (out.size >= MAX_LISTED && !stopped) { stopped = true; try { p.kill(); } catch { /* gone */ } }
    });
    p.on('error', () => { clearTimeout(timer); resolve(null); });
    p.on('close', (code) => { clearTimeout(timer); resolve(code === 0 || stopped ? [...out] : null); });
  });
}
// Not a repo: walk the folder (breadth first, bounded), skipping build and package folders.
async function walkFiles(cwd) {
  const out = [], queue = [''], until = Date.now() + 4000;
  while (queue.length && out.length < 20000 && Date.now() < until) {
    const rel = queue.shift();
    let ents = [];
    try { ents = await fsp.readdir(path.join(cwd, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && r.split('/').length < 12) queue.push(r); }
      else if (e.isFile()) out.push(r);
    }
  }
  return out;
}
function listedFiles(cwd) {
  const key = path.resolve(cwd).toLowerCase();
  const hit = fileLists.get(key);
  if (hit && Date.now() - hit.at < 30e3) return hit.files;
  // Folders are suggested too: every folder that holds a listed file.
  const files = gitFiles(cwd).then((g) => g || walkFiles(cwd)).then((list) => {
    const dirs = new Set();
    for (const f of list) { let i = f.indexOf('/'); while (i > 0) { dirs.add(f.slice(0, i + 1)); i = f.indexOf('/', i + 1); } }
    return { count: list.length, all: [...dirs, ...list] };
  });
  fileLists.set(key, { at: Date.now(), files });
  for (const [k, v] of fileLists) if (Date.now() - v.at > 120e3) fileLists.delete(k);
  return files;
}
// How well a path matches what was typed after @ (higher is better; 0 = no match). The file name counts most.
function matchScore(p, q) {
  if (!q) return 1000 - p.replace(/\/$/, '').split('/').length * 100 - p.length; // nothing typed yet: the top of the folder first
  const lp = p.toLowerCase(), name = lp.replace(/\/$/, '').split('/').pop();
  if (name === q) return 5000;
  if (name.startsWith(q)) return 4000 - name.length;
  let i = name.indexOf(q);
  if (i >= 0) return 3000 - i * 10 - name.length;
  i = lp.indexOf(q);
  if (i >= 0) return 2000 - i - lp.length / 10;
  // letters in order (e.g. "apjs" finds app.js), tighter is better
  let at = -1, gaps = 0;
  for (const ch of q) { const n = lp.indexOf(ch, at + 1); if (n < 0) return 0; if (at >= 0) gaps += n - at - 1; at = n; }
  return Math.max(1, 1000 - gaps * 5 - lp.length / 10);
}
/** Files and folders under cwd matching query, best first: [{ path, dir }] with '/' separators, relative to cwd. */
export async function listFiles(cwd, query = '', limit = 30) {
  if (!cwd || !path.isAbsolute(cwd) || !fs.existsSync(cwd)) return { ok: false, detail: "The chat's folder isn't on this PC." };
  const { all, count } = await listedFiles(cwd);
  const q = String(query || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase().slice(0, 200);
  const scored = [];
  for (const p of all) { const s = p.toLowerCase() === q ? 0 : matchScore(p, q); if (s > 0) scored.push([s, p]); } // "@lib/" lists what's in lib/
  scored.sort((a, b) => b[0] - a[0] || a[1].length - b[1].length || a[1].localeCompare(b[1]));
  return { ok: true, files: scored.slice(0, Math.min(Number(limit) || 30, 100)).map(([, p]) => ({ path: p, dir: p.endsWith('/') })), total: count };
}

// /btw: a quick side question about a chat. The chat is forked and nothing is saved, so it stays as it was.
export function askBtw(exe, { sessionId, cwd, question, model }) {
  const args = ['--resume', sessionId, '--fork-session', '--no-session-persistence', '--tools', '',
    '--append-system-prompt', 'This is a quick side question (/btw) asked while looking at this conversation. Answer briefly from what is already in the conversation. You have no tools, and this exchange is not saved to the chat.'];
  if (model) args.push('--model', model);
  return runJson(claudeExe(exe), args, question, { cwd: fs.existsSync(cwd || '') ? cwd : HOME });
}

// ---- /memory: the instruction and memory files Claude Code loads for a folder ----
const encodeProject = (dir) => dir.replace(/[^a-zA-Z0-9]/g, '-');
export function memoryCandidates(cwd) {
  const list = [{ path: path.join(CLAUDE_DIR, 'CLAUDE.md'), label: 'Your instructions (all projects)' }];
  if (cwd && path.isAbsolute(cwd)) {
    const dirs = [];
    for (let d = path.resolve(cwd); ; d = path.dirname(d)) { dirs.push(d); if (path.dirname(d) === d) break; }
    dirs.reverse().forEach((d) => {
      const here = d === path.resolve(cwd);
      list.push({ path: path.join(d, 'CLAUDE.md'), label: here ? 'Project instructions' : 'Instructions from a parent folder', creatable: here });
      list.push({ path: path.join(d, '.claude', 'CLAUDE.md'), label: here ? 'Project instructions (.claude)' : 'Instructions from a parent folder' });
      list.push({ path: path.join(d, 'CLAUDE.local.md'), label: here ? 'Your private project instructions' : 'Private instructions from a parent folder' });
    });
    list.push({ path: path.join(CLAUDE_DIR, 'projects', encodeProject(path.resolve(cwd)), 'memory', 'MEMORY.md'), label: "Claude's memory for this project" });
  }
  const seen = new Set(); // a parent folder's .claude/CLAUDE.md can be your own one
  return list.filter((c) => { const k = path.resolve(c.path).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}
export async function readMemory(cwd) {
  const files = [];
  for (const c of memoryCandidates(cwd)) {
    let text = null;
    try { const st = await fsp.stat(c.path); if (st.isFile()) text = st.size > 400e3 ? null : await fsp.readFile(c.path, 'utf8'); } catch { /* missing */ }
    if (text !== null || c.creatable) files.push({ path: c.path, label: c.label, exists: text !== null, text: text ?? '' });
  }
  return { ok: true, files, autoMemory: await autoMemoryOn() };
}
// Claude Code's "Auto memory" switch (autoMemoryEnabled in ~/.claude/settings.json, on unless set
// to false or turned off by CLAUDE_CODE_DISABLE_AUTO_MEMORY). Read only; ChatLens never changes it.
async function autoMemoryOn() {
  if (/^(1|true)$/i.test(process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY || '')) return false;
  try { return JSON.parse(await fsp.readFile(path.join(CLAUDE_DIR, 'settings.json'), 'utf8')).autoMemoryEnabled !== false; }
  catch { return true; }
}
export async function saveMemory(cwd, file, text) {
  // Only the files /memory lists for this folder can be written.
  if (!memoryCandidates(cwd).some((c) => c.path === file)) return { ok: false, detail: 'That file is not one of this chat\'s memory files.' };
  if (typeof text !== 'string' || text.length > 400e3) return { ok: false, detail: 'Too much text.' };
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, text, 'utf8');
  return { ok: true, detail: `Saved ${file}` };
}

// ---- pictures Claude made on this PC, for ChatLens to show under the reply that names them ----
const PICTURE = /\.(png|jpe?g|gif|webp)$/i, MAX_PICTURE = 40 * 1024 * 1024;
// "\\server\share" would make this PC sign in to another machine, so network paths are left alone.
const localPath = (p) => typeof p === 'string' && p.length < 1000 && !/^[\\/]{2}/.test(p) && !p.includes('\0');
function pcPath(p) {
  if (p === '~' || /^~[\\/]/.test(p)) p = path.join(HOME, p.slice(1));
  if (process.platform === 'win32') {
    // Git Bash's way of writing paths: /c/work, /tmp
    p = p.replace(/^\/([A-Za-z])(?=\/|$)/, (_, d) => `${d.toUpperCase()}:/`).replace(/^\/tmp(?=\/|$)/, () => os.tmpdir());
    if (p.startsWith('/')) return null;
  }
  return path.isAbsolute(p) && localPath(p) ? path.normalize(p) : null;
}
async function pictureAt(p) {
  if (!p || !localPath(p) || !PICTURE.test(p)) return null;
  const st = await fsp.stat(p).catch(() => null);
  return st?.isFile() && st.size > 0 && st.size <= MAX_PICTURE ? { path: p, size: st.size, mtime: Math.round(st.mtimeMs) } : null;
}
/**
 * what 'find': which of `names` are on this PC: in a folder the reply names (dirs) or the chat's folder,
 * else the newest one in the folders used before it (near). A folder the reply names also brings the
 * pictures that turned up in it while Claude worked on that reply (since..until).
 * what 'read': `len` bytes of one picture from `at`, as base64.
 */
export async function pictureJob(job) {
  if (job.what === 'read') {
    const p = await pictureAt(pcPath(String(job.path || '')));
    if (!p) return { ok: false, detail: "The picture isn't on this PC any more." };
    const at = Math.max(0, Number(job.at) || 0), len = Math.min(Math.max(0, Number(job.len) || 0), 8 * 1024 * 1024, Math.max(0, p.size - at));
    const fh = await fsp.open(p.path, 'r'), b = Buffer.alloc(len);
    let n = 0;
    try {
      const head = Buffer.alloc(12); await fh.read(head, 0, 12, 0);
      if (!(head.readUInt32BE(0) === 0x89504e47 || head.readUIntBE(0, 3) === 0xffd8ff || /^(GIF8|RIFF.{4}WEBP)/s.test(head.toString('latin1')))) return { ok: false, detail: 'That file is not a picture.' };
      n = (await fh.read(b, 0, len, at)).bytesRead;
    } finally { await fh.close(); }
    return { ok: true, size: p.size, mtime: p.mtime, data: b.subarray(0, n).toString('base64') };
  }
  const list = (x, n) => (Array.isArray(x) ? x : []).filter((p) => typeof p === 'string').slice(0, n);
  const names = list(job.names, 24), cwd = pcPath(String(job.cwd || ''));
  const folders = (x, n) => [...new Set(list(x, n).flatMap((d) => { const p = pcPath(d); return p ? [p] : []; }))];
  const dirs = [...folders(job.dirs, 20), ...folders(names, 24).map((p) => path.dirname(p)), ...(cwd ? [cwd] : [])], near = folders(job.near, 60);
  const out = new Map(), put = (p) => { const k = process.platform === 'win32' ? p.path.toLowerCase() : p.path; if (!out.has(k)) out.set(k, p); };
  for (const name of names) {
    const abs = pcPath(name);
    if (abs) { const p = await pictureAt(abs); if (p) put(p); continue; }
    if (path.isAbsolute(name) || name.startsWith('~')) continue;
    let hit = null;
    for (const d of dirs) if ((hit = await pictureAt(path.join(d, name)))) break;
    if (!hit) for (const d of near) { const p = await pictureAt(path.join(d, name)); if (p && (!hit || p.mtime > hit.mtime)) hit = p; }
    if (hit) put(hit);
  }
  const named = out.size;
  if (job.since) {
    const from = new Date(job.since).getTime(), to = job.until ? new Date(job.until).getTime() + 60e3 : Infinity;
    for (const d of folders(job.dirs, 20)) {
      const files = (await fsp.readdir(d).catch(() => [])).filter((f) => PICTURE.test(f)).slice(0, 400);
      files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const f of files) { if (out.size >= 24) break; const p = await pictureAt(path.join(d, f)); if (p && p.mtime >= from && p.mtime <= to) put(p); }
    }
  }
  const pics = [...out.values()];
  // A whole set reads in its own order (1-, 2-, 3-…), not with the ones named first.
  if (out.size > named) pics.sort((a, b) => path.basename(a.path).localeCompare(path.basename(b.path), undefined, { numeric: true }));
  return { ok: true, pics };
}

// ---- Undo for "put files back" ----
async function findTranscript(sessionId, projectsDir = path.join(CLAUDE_DIR, 'projects')) {
  for (const d of await fsp.readdir(projectsDir).catch(() => [])) {
    const f = path.join(projectsDir, d, sessionId + '.jsonl');
    if (fs.existsSync(f)) return f;
  }
  return null;
}
async function trackedFiles(sessionId, cwd, projectsDir) {
  const f = await findTranscript(sessionId, projectsDir);
  if (!f) return [];
  const paths = new Set();
  const text = await fsp.readFile(f, 'utf8');
  const add = (key, b) => paths.add(b?.realParentDir ? path.join(b.realParentDir, path.basename(key)) : path.resolve(cwd || HOME, key));
  for (const line of text.split('\n')) {
    // older Claude Code: whole snapshots; newer: one "delta" line per file
    if (!line.includes('"file-history-')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'file-history-snapshot') for (const [key, b] of Object.entries(o.snapshot?.trackedFileBackups || {})) add(key, b);
    else if (o.type === 'file-history-delta' && o.trackingPath) add(o.trackingPath, o.backup);
  }
  return [...paths];
}
const readOrNull = (p) => fsp.readFile(p).catch(() => null);
// Before a restore: keep a copy of every file the chat has touched, as it is now.
export async function snapshotTracked(sessionId, cwd, projectsDir) {
  try {
    const files = await trackedFiles(sessionId, cwd, projectsDir);
    if (!files.length) return null;
    await pruneUndo();
    const token = crypto.randomUUID();
    const dir = path.join(UNDO_DIR, token);
    await fsp.mkdir(dir, { recursive: true });
    const manifest = [];
    for (const [k, p] of files.entries()) {
      const buf = await readOrNull(p);
      if (buf) await fsp.writeFile(path.join(dir, String(k)), buf);
      manifest.push({ k, path: p, existed: !!buf });
    }
    await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ sessionId, at: new Date().toISOString(), files: manifest }));
    return token;
  } catch { return null; }
}
// After the restore: keep only the files that actually changed. Returns the token, or null if nothing changed.
export async function finishSnapshot(token) {
  if (!token) return null;
  const dir = path.join(UNDO_DIR, token);
  try {
    const m = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    const changed = [];
    for (const f of m.files) {
      const before = f.existed ? await readOrNull(path.join(dir, String(f.k))) : null;
      const now = await readOrNull(f.path);
      if (!!before === !!now && (!before || before.equals(now))) { await fsp.rm(path.join(dir, String(f.k)), { force: true }); continue; }
      changed.push(f);
    }
    if (!changed.length) { await fsp.rm(dir, { recursive: true, force: true }); return null; }
    await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ ...m, files: changed }));
    return { token, count: changed.length };
  } catch { return null; }
}
// Put the files back the way they were before the restore.
export async function undoFiles(token) {
  if (!/^[0-9a-f-]{36}$/.test(String(token || ''))) return { ok: false, detail: 'Bad undo id.' };
  const dir = path.join(UNDO_DIR, token);
  let m;
  try { m = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8')); } catch { return { ok: false, detail: 'That undo is no longer available (undo copies are kept for a week).' }; }
  let n = 0;
  for (const f of m.files) {
    if (f.existed) {
      await fsp.mkdir(path.dirname(f.path), { recursive: true });
      await fsp.copyFile(path.join(dir, String(f.k)), f.path);
      n++;
    } else if (fs.existsSync(f.path)) {
      // The restore brought back a file that wasn't there before; move it aside (kept in the undo folder).
      await fsp.copyFile(f.path, path.join(dir, `restored-${f.k}`));
      await fsp.rm(f.path, { force: true });
      n++;
    }
  }
  await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ ...m, undone: new Date().toISOString(), files: [] }));
  return { ok: true, detail: n === 1 ? '1 file is back the way it was.' : `${n} files are back the way they were.` };
}
async function pruneUndo() {
  for (const d of await fsp.readdir(UNDO_DIR).catch(() => [])) {
    const p = path.join(UNDO_DIR, d);
    const st = await fsp.stat(p).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 7 * 86400e3) await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- Rename a chat the way the desktop app picks it up ----
// Writes <projects>/<enc-cwd>/<id>/custom-title.json ({customTitle, by:"user", at}) and,
// when no Claude process holds the chat, appends the same custom-title line Claude Code's
// /rename writes. The desktop app adopts a person's title only when both agree.
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function heldByProcess(sessionId) {
  const dir = path.join(CLAUDE_DIR, 'sessions');
  for (const n of await fsp.readdir(dir).catch(() => [])) {
    if (!n.endsWith('.json')) continue;
    try { const j = JSON.parse(await fsp.readFile(path.join(dir, n), 'utf8')); if (j.sessionId === sessionId && pidAlive(j.pid)) return j.status || 'open'; } catch { /* mid-write */ }
  }
  return null;
}
export async function renameChat({ sessionId, title, at, append = true }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(sessionId || ''))) return { ok: false, detail: 'Not a session id.' };
  const name = String(title || '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim().slice(0, 200);
  if (!name) return { ok: false, detail: 'Type a name.' };
  const file = await findTranscript(sessionId);
  if (!file) return { ok: false, detail: 'That chat\'s transcript is not on this PC.' };
  const when = !Number.isNaN(Date.parse(at || '')) ? new Date(at).toISOString() : new Date().toISOString();
  const markDir = file.slice(0, -'.jsonl'.length);
  await fsp.mkdir(markDir, { recursive: true });
  await fsp.writeFile(path.join(markDir, 'custom-title.json.tmp'), JSON.stringify({ customTitle: name, by: 'user', at: when }));
  await fsp.rename(path.join(markDir, 'custom-title.json.tmp'), path.join(markDir, 'custom-title.json'));
  let appended = false, held = null;
  if (append) {
    held = await heldByProcess(sessionId);
    if (!held) {
      // Start on a new line even if the last one was cut short.
      const st = await fsp.stat(file);
      let lead = '';
      if (st.size) { const fh = await fsp.open(file, 'r'); try { const b = Buffer.alloc(1); await fh.read(b, 0, 1, st.size - 1); if (b[0] !== 0x0a) lead = '\n'; } finally { await fh.close(); } }
      await fsp.appendFile(file, lead + JSON.stringify({ type: 'custom-title', customTitle: name, sessionId }) + '\n', 'utf8');
      appended = true;
    }
  }
  return { ok: true, appended, held, title: name, at: when };
}

// ---- git: what the header's branch row and the Changes pane show ----
// Read-only git calls in a chat's folder. GIT_OPTIONAL_LOCKS=0 keeps `git status` from
// refreshing the index, so nothing in the repo changes.
function git(cwd, args, { max = 2e6, timeoutMs = 10e3 } = {}) {
  return new Promise((resolve) => {
    const p = spawn('git', ['-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } });
    let out = '', err = '', cut = false;
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { if (out.length < max) out += d; else if (!cut) { cut = true; try { p.kill(); } catch { /* gone */ } } });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: '', err: e.message }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code: cut ? 0 : code, out: out.slice(0, max), err: err.trim(), cut }); });
  });
}
// Lines in a new (untracked) file, for +A; big or binary files count as 0.
async function lineCount(file) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile() || st.size > 2e6) return { add: 0, binary: st.size > 2e6 };
    const b = await fsp.readFile(file);
    if (b.includes(0)) return { add: 0, binary: true };
    const s = b.toString('utf8');
    return { add: s ? s.split('\n').length - (s.endsWith('\n') ? 1 : 0) : 0 };
  } catch { return { add: 0 }; }
}
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const SHA = /^[0-9a-f]{7,40}$/i;
// The branch PRs go into: the remote's HEAD, else a local main / master.
export async function baseBranch(cwd, remote) {
  if (remote) {
    const r = await git(cwd, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]);
    if (r.code === 0 && r.out.trim()) return { name: r.out.trim().slice(remote.length + 1), ref: r.out.trim() };
  }
  for (const n of ['main', 'master', 'trunk', 'develop']) {
    if ((await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${n}`])).code === 0) return { name: n, ref: n };
    if (remote && (await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${n}`])).code === 0) return { name: n, ref: `${remote}/${n}` };
  }
  return null;
}
async function gitStatus(cwd) {
  const top = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return { ok: true, repo: false };
  const root = top.out.trim();
  const hasHead = (await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
  const st = await git(cwd, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all']);
  if (st.code !== 0) return { ok: false, detail: st.err || 'git status failed' };
  const parts = st.out.split('\0');
  const head = parts[0].startsWith('## ') ? parts.shift().slice(3) : '';
  const files = new Map();
  for (let k = 0; k < parts.length; k++) {
    const x = parts[k];
    if (x.length < 4) continue;
    const code = x.slice(0, 2), file = x.slice(3);
    if (/[RC]/.test(code)) k++; // the old name follows a rename
    files.set(file, { path: file, status: code === '??' ? 'new' : /D/.test(code) ? 'deleted' : /A/.test(code) ? 'added' : /R/.test(code) ? 'renamed' : 'modified', add: 0, del: 0 });
  }
  // Lines added and removed against the last commit (staged and not).
  const ns = await git(cwd, ['diff', '--numstat', '-z', '--no-renames', hasHead ? 'HEAD' : EMPTY_TREE]);
  for (const row of ns.out.split('\0')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(row);
    if (!m) continue;
    const f = files.get(m[3]) || { path: m[3], status: 'modified', add: 0, del: 0 };
    if (m[1] === '-') f.binary = true; else { f.add = Number(m[1]); f.del = Number(m[2]); }
    files.set(m[3], f);
  }
  let n = 0;
  for (const f of files.values()) if (f.status === 'new' && n++ < 400) Object.assign(f, await lineCount(path.join(root, f.path)));
  // "## main...origin/main [ahead 2, behind 1]", "## No commits yet on main", "## HEAD (no branch)"
  const branchLine = head.replace(/^(No commits yet on |Initial commit on )/, '');
  const dots = branchLine.indexOf('...');
  const branch = head.startsWith('HEAD (no branch)') ? null : (dots >= 0 ? branchLine.slice(0, dots) : branchLine.split(' ')[0]) || null;
  const upstream = dots >= 0 ? branchLine.slice(dots + 3).split(' ')[0] : null;
  const ahead = Number(/ahead (\d+)/.exec(head)?.[1] || 0), behind = Number(/behind (\d+)/.exec(head)?.[1] || 0);
  const remotes = (await git(cwd, ['remote'])).out.split(/\r?\n/).filter(Boolean);
  const upRemote = upstream ? remotes.find((r) => upstream.startsWith(r + '/')) : null;
  const remote = upRemote || (remotes.includes('origin') ? 'origin' : remotes[0] || null);
  let github = null;
  if (remote) {
    const url = (await git(cwd, ['remote', 'get-url', remote])).out.trim();
    const gm = /github\.com[:/]+([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url);
    if (gm) github = gm[1];
  }
  const base = hasHead ? await baseBranch(cwd, remote) : null;
  let baseAhead = 0;
  if (base && branch && branch !== base.name) baseAhead = Number((await git(cwd, ['rev-list', '--count', `${base.ref}..HEAD`])).out.trim()) || 0;
  const list = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
  return {
    ok: true, repo: true, root, branch, upstream, ahead, behind, remote, github, hasHead,
    base: base?.name || null, baseRef: base?.ref || null, baseAhead, onBase: !!(base && branch === base.name),
    files: list.slice(0, 500), count: list.length,
    add: list.reduce((s, f) => s + f.add, 0), del: list.reduce((s, f) => s + f.del, 0),
  };
}
// Untracked files have no diff in git: show them as all added.
async function newFilePatch(root, rel) {
  const full = path.join(root, rel);
  const lc = await lineCount(full);
  if (lc.binary) return `diff --git a/${rel} b/${rel}\nnew file mode 100644\nBinary files /dev/null and b/${rel} differ\n`;
  let s = '';
  try { s = await fsp.readFile(full, 'utf8'); } catch { return ''; }
  if (!s) return `diff --git a/${rel} b/${rel}\nnew file mode 100644\n`;
  const lines = s.replace(/\n$/, '').split('\n');
  return `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => '+' + l).join('\n')}\n`;
}
/**
 * job: { cwd, what: 'status' | 'diff' | 'commits' | 'commit', sha? }
 * status: branch, upstream, ahead/behind, remote, base branch, changed files with +/- counts.
 * diff: the uncommitted patch (new files included). commits: recent commits on the branch. commit: one commit's patch.
 */
export async function gitInfo({ cwd, what = 'status', sha } = {}) {
  if (!cwd || !path.isAbsolute(cwd) || !fs.existsSync(cwd)) return { ok: false, detail: "The chat's folder isn't on this PC." };
  if (what === 'status') return gitStatus(cwd);
  const top = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return { ok: true, repo: false };
  const root = top.out.trim();
  if (what === 'diff') {
    const hasHead = (await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
    const d = await git(root, ['diff', '--no-ext-diff', '--no-renames', hasHead ? 'HEAD' : EMPTY_TREE], { max: 3e6 });
    let patch = d.out;
    const news = (await git(root, ['ls-files', '-z', '--others', '--exclude-standard'])).out.split('\0').filter(Boolean);
    for (const f of news.slice(0, 200)) { if (patch.length > 3e6) break; patch += await newFilePatch(root, f); }
    return { ok: true, repo: true, patch, cut: d.cut || patch.length > 3e6 || news.length > 200 };
  }
  if (what === 'commits') {
    const st = await gitStatus(cwd);
    if (!st.hasHead) return { ok: true, repo: true, commits: [] };
    // A feature branch: its own commits. Otherwise the latest ones.
    const own = st.baseRef && st.branch && !st.onBase && st.baseAhead > 0;
    const r = await git(root, ['log', '--no-color', '--format=%x1e%H%x1f%h%x1f%s%x1f%an%x1f%aI', '--shortstat', '-n', '30', own ? `${st.baseRef}..HEAD` : 'HEAD']);
    const commits = [];
    for (const block of r.out.split('\x1e')) {
      const [first, ...rest] = block.trim().split('\n');
      const [hash, short, subject, author, date] = (first || '').split('\x1f');
      if (!SHA.test(hash || '')) continue;
      const s = rest.join(' ');
      commits.push({ hash, short, subject, author, date, add: Number(/(\d+) insertion/.exec(s)?.[1] || 0), del: Number(/(\d+) deletion/.exec(s)?.[1] || 0), files: Number(/(\d+) files? changed/.exec(s)?.[1] || 0) });
    }
    return { ok: true, repo: true, commits, own, base: st.base, branch: st.branch };
  }
  if (what === 'commit') {
    if (!SHA.test(String(sha || ''))) return { ok: false, detail: 'Not a commit.' };
    const r = await git(root, ['show', '--no-color', '--no-ext-diff', '--no-renames', '--format=', '--patch', sha], { max: 3e6 });
    if (r.code !== 0) return { ok: false, detail: r.err || 'git show failed' };
    return { ok: true, repo: true, patch: r.out, cut: r.cut };
  }
  return { ok: false, detail: 'Unknown git request.' };
}

// Fork from before a compaction. Claude Code only resumes at lines after the latest compaction,
// so the new chat's transcript is written here instead: the lines leading up to the chosen point,
// copied as they are (like Claude Code's own forks, they keep the source's session id). The
// reply then resumes the new chat, continuing from that point with the full history before it.
export async function seedFork({ from, at, sessionId }) {
  const ok = (s) => /^[0-9a-f-]{36}$/i.test(String(s || ''));
  if (!ok(from) || !ok(at) || !ok(sessionId)) return { ok: false, detail: 'Not a session or message id.' };
  const file = await findTranscript(from);
  if (!file) return { ok: false, detail: 'That chat\'s transcript is not on this PC.' };
  const dest = path.join(path.dirname(file), sessionId + '.jsonl');
  if (fs.existsSync(dest)) return { ok: true, existed: true };
  const lines = (await fsp.readFile(file, 'utf8')).split('\n');
  const parent = new Map(), lineOf = new Map();
  lines.forEach((l, k) => {
    if (!l.includes('"uuid"')) return;
    let o; try { o = JSON.parse(l); } catch { return; }
    if (!o.uuid || o.isSidechain) return;
    parent.set(o.uuid, o.parentUuid || null); lineOf.set(o.uuid, k);
  });
  if (!parent.has(at)) return { ok: false, detail: 'That message is not in the chat\'s transcript.' };
  const keep = new Set();
  for (let u = at, guard = 0; u && guard < 1e6 && parent.has(u); u = parent.get(u), guard++) keep.add(lineOf.get(u));
  const out = lines.filter((_, k) => keep.has(k)).map((l) => l.replace(/\r$/, '')).join('\n') + '\n';
  await fsp.writeFile(dest + '.tmp', out, 'utf8');
  await fsp.rename(dest + '.tmp', dest);
  return { ok: true, lines: keep.size };
}
