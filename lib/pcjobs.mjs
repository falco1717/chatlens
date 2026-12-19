// Small jobs ChatLens runs on the PC for you: plan usage, side questions (/btw),
// memory files (/memory), and undoing a file restore. Used by both the local
// runner (lib/pcrun.mjs) and the sync agent on paired PCs.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const UNDO_DIR = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'ChatLens', 'undo')
  : path.join(HOME, '.chatlens', 'undo');

export function claudeExe(preferred) {
  if (preferred && fs.existsSync(preferred)) return preferred;
  const exe = path.join(HOME, '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return fs.existsSync(exe) ? exe : 'claude';
}

// Run claude -p with text on stdin and --output-format json; resolves { ok, text } or { ok:false, detail }.
function runJson(exe, args, input, { cwd = HOME, timeoutMs = 180e3, env } = {}) {
  return new Promise((resolve) => {
    const p = spawn(exe, ['-p', ...args, '--output-format', 'json'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
    let out = '', err = '';
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, detail: e.message }); });
    p.on('close', () => {
      clearTimeout(timer);
      try { const j = JSON.parse(out); resolve(j.is_error ? { ok: false, detail: String(j.result || 'Claude Code reported an error.') } : { ok: true, text: String(j.result || '') }); }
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
export async function readUsage(exe) {
  const r = await runJson(claudeExe(exe), ['--no-session-persistence'], '/usage', { timeoutMs: 60e3 });
  return { ...r, plan: planName() };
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
  return { ok: true, files };
}
export async function saveMemory(cwd, file, text) {
  // Only the files /memory lists for this folder can be written.
  if (!memoryCandidates(cwd).some((c) => c.path === file)) return { ok: false, detail: 'That file is not one of this chat\'s memory files.' };
  if (typeof text !== 'string' || text.length > 400e3) return { ok: false, detail: 'Too much text.' };
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, text, 'utf8');
  return { ok: true, detail: `Saved ${file}` };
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
