// Continue a chat on the PC, inside its real Claude Code session (same
// session id, so the desktop app shows the new turns as part of that chat).
//
// Hosted (container on a server): a job file goes into the bridge folder; the
// sync agent on the PC picks it up over its SSH channel, runs
// `claude -p --resume <id> --output-format stream-json` there, and streams the
// output lines back into bridge/events/<job>.jsonl, which we tail here.
// Local (server running on the PC): we run that same CLI command directly.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { relayToDesktop } from './relay.mjs';
import { refreshDesktopApp, addToDesktopApp } from './desktop.mjs';
import { attachmentNote } from './uploads.mjs';
import { readUsage, askBtw, readMemory, saveMemory, snapshotTracked, finishSnapshot, undoFiles, listFiles, renameChat, seedFork } from './pcjobs.mjs';
import { promptArgs, promptSession, answerPrompt, askingAllowed, isReadOnly, userLine } from './prompts.mjs';

const HOSTED = process.env.CHATLENS_HOSTED === '1';
export const BRIDGE = process.env.CHATLENS_BRIDGE_DIR || null;
const LIVE_FILE = process.env.CHATLENS_LIVE_FILE || null;
const SESSIONS_DIR = path.join(os.homedir(), '.claude', 'sessions');

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Claude sessions running on the PC right now: [{sessionId, name, status, updatedAt, entrypoint, alive}] */
export async function liveSessions() {
  if (HOSTED) {
    try {
      const j = JSON.parse(await fsp.readFile(LIVE_FILE, 'utf8'));
      // The PC agent rewrites this every few seconds; a stale file means the PC is off.
      const age = Date.now() - new Date(j.at).getTime();
      return { at: j.at, stale: age > 60000, sessions: age > 600000 ? [] : j.sessions };
    } catch { return { at: null, stale: true, sessions: [] }; }
  }
  return { at: new Date().toISOString(), stale: false, sessions: await readRegistry() };
}

// Shared with the sync agent: reads ~/.claude/sessions/<pid>.json.
export async function readRegistry(dir = SESSIONS_DIR) {
  const out = [];
  let names = [];
  try { names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.json')); } catch { return out; }
  for (const n of names) {
    try {
      const j = JSON.parse(await fsp.readFile(path.join(dir, n), 'utf8'));
      if (!j.sessionId || !pidAlive(j.pid)) continue;
      out.push({ sessionId: j.sessionId, name: j.name || null, status: j.status || null, updatedAt: j.updatedAt || null,
        statusUpdatedAt: j.statusUpdatedAt || null, waitingFor: j.waitingFor || null, entrypoint: j.entrypoint || null, kind: j.kind || null, hostSessionId: j.hostSessionId || null });
    } catch { /* mid-write */ }
  }
  return out;
}

// Pictures go into the message itself (as in the desktop app), so the chat shows
// them; other files are saved to disk and Claude is told where.
const IMG_TYPES = /^image\/(png|jpeg|gif|webp)$/;
const IMG_MAX = 3.75 * 1024 * 1024; // the API's 5 MB limit, after base64
const isImage = (f) => IMG_TYPES.test(f.type || '') && f.size <= IMG_MAX;
function stdinFor(prompt, images) {
  if (!images.length) return prompt;
  const content = images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } }));
  content.push({ type: 'text', text: prompt || 'See the attached image' + (images.length > 1 ? 's.' : '.') });
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}
export function cliArgs({ sessionId, newSession, fork, resumeAt, model, effort, fullTools, permission, ultracode, fast, allowRules }, extraDirs = [], streamIn = false) {
  // fork: an edited message. Continue the original chat from just before it, as this new session.
  // fork.copy: from before a compaction, the new chat's transcript was written first (seedFork); resume it.
  const start = newSession && fork?.copy ? ['--resume', sessionId]
    : newSession && fork?.from && fork?.at ? ['--resume', fork.from, '--fork-session', '--session-id', sessionId, '--resume-session-at', fork.at]
    : newSession ? ['--session-id', sessionId]
    // edit / rewind / retry: continue this same chat from an earlier point
    : resumeAt ? ['--resume', sessionId, '--resume-session-at', resumeAt] : ['--resume', sessionId];
  const a = ['-p', ...start, '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  if (model) a.push('--model', model);
  if (effort) a.push('--effort', effort);
  // default = Manual (Claude Code's own mode), dontAsk = Don't ask; no mode = the old read-only setting.
  if (/^(acceptEdits|plan|auto|default|dontAsk)$/.test(permission || '')) a.push('--permission-mode', permission === 'default' ? 'manual' : permission); // the CLI calls Manual 'manual'
  else if (fullTools || permission === 'bypassPermissions') a.push('--dangerously-skip-permissions');
  // Read only: nothing beyond reading is allowed; ChatLens refuses other tools without asking (see lib/prompts.mjs).
  else a.push('--permission-mode', 'manual', '--allowedTools', 'Read Glob Grep WebSearch WebFetch');
  if (streamIn) a.push('--input-format', 'stream-json');
  // Ultracode is a setting; the "ultracode" word in a -p prompt does not switch it on.
  const settings = {};
  if (ultracode) settings.ultracode = true;
  // So is Fast mode: a -p run only uses it when the settings passed in turn it on.
  if (fast) settings.fastMode = true;
  // "Always allow" rules ChatLens keeps for this chat (not in Read only or Bypass).
  if (allowRules?.length && !isReadOnly({ permission })) settings.permissions = { allow: allowRules };
  if (Object.keys(settings).length) a.push('--settings', JSON.stringify(settings));
  for (const d of extraDirs) a.push('--add-dir', d); // so Claude may read attached files
  return a;
}

/**
 * Run one continuation turn. Calls onLine(obj) for each stream-json message
 * and onStatus(text) for progress; resolves {code, stderr} when the CLI exits.
 */
export async function runOnPc(job, { onLine, onStatus, signal }) {
  return HOSTED ? runViaBridge(job, { onLine, onStatus, signal }) : runLocally(job, { onLine, onStatus, signal });
}


// Is this chat stopped on an unanswered AskUserQuestion? (Then answering it may
// take the chat over even though its process isn't idle: it's waiting for you.)
async function pendingQuestion(sessionId, projectsDir) {
  let file = null;
  for (const d of await fsp.readdir(projectsDir).catch(() => [])) {
    const f = path.join(projectsDir, d, sessionId + '.jsonl');
    if (fs.existsSync(f)) { file = f; break; }
  }
  if (!file) return false;
  const st = await fsp.stat(file);
  const len = Math.min(st.size, 2 * 1024 * 1024);
  const fh = await fsp.open(file, 'r');
  const buf = Buffer.alloc(len);
  try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
  let ask = null; const answered = new Set();
  for (const line of buf.toString('utf8').split('\n')) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    for (const b of (Array.isArray(o.message?.content) ? o.message.content : [])) {
      if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'AskUserQuestion') ask = b.id;
      if (o.type === 'user' && b.type === 'tool_result') answered.add(b.tool_use_id);
    }
  }
  return !!ask && !answered.has(ask);
}

function processName(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
    return (/^"([^"]+)"/.exec(out.trim()) || [])[1]?.toLowerCase() || null;
  } catch { return null; }
}
// Same rule as the sync agent: stop the idle background process of a chat that
// is open in the desktop app, never a busy one. Returns a reason when blocked.
export async function takeOver(sessionId, { answering = false } = {}) {
  let names = [];
  try { names = (await fsp.readdir(SESSIONS_DIR)).filter((n) => n.endsWith('.json')); } catch { return null; }
  for (const n of names) {
    let j; try { j = JSON.parse(await fsp.readFile(path.join(SESSIONS_DIR, n), 'utf8')); } catch { continue; }
    if (j.sessionId !== sessionId || !pidAlive(j.pid)) continue;
    const waitingForYou = answering && await pendingQuestion(sessionId, path.join(os.homedir(), '.claude', 'projects'));
    if (j.status !== 'idle' && !waitingForYou) return `Claude is working in that chat right now (${j.status || 'busy'}). Reply again once it finishes.`;
    if (!waitingForYou && Date.now() - (j.statusUpdatedAt || 0) < 5000) return 'That chat was just used. Try again in a few seconds.';
    const name = processName(j.pid);
    if (!name || !name.startsWith('claude')) return `Could not confirm the process holding that chat (pid ${j.pid}), so it was left alone.`;
    try { process.kill(j.pid); } catch (e) { return `Could not stop the idle process for that chat: ${e.message}`; }
    for (let i = 0; i < 50 && pidAlive(j.pid); i++) await new Promise((r) => setTimeout(r, 100));
    if (pidAlive(j.pid)) return 'The idle process for that chat did not stop in time.';
  }
  return null;
}

// Claude Code's result for the reply itself. A resumed chat can first print a zero-turn
// result (for a background command that was stopped), which is not the reply.
export const isReplyResult = (o) => o?.type === 'result' && !(o.num_turns === 0 && !o.duration_api_ms);
// File checkpoints (so a later edit can put files back) are off for scripted runs unless asked for.
const CHECKPOINT_ENV = { ...process.env, CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1' };
// Put files back the way they were at a message (Claude Code's own file checkpoints), then exit.
function restoreFilesAt(exe, sessionId, userMessageId, cwd) {
  return new Promise((resolve) => {
    const undoReady = snapshotTracked(sessionId, cwd); // a copy of the files as they are now, for Undo
    const p = spawn(exe, ['-p', '--resume', sessionId, '--rewind-files', userMessageId], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: CHECKPOINT_ENV });
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => resolve({ ok: false, detail: e.message }));
    p.on('close', async (code) => resolve({ ok: code === 0, detail: out.trim().slice(-400), undo: code === 0 ? await finishSnapshot(await undoReady) : null }));
  });
}
const localLeftovers = new Map(); // session id -> the last reply's process (may linger for background work)
async function runLocally(job, { onLine, onStatus, signal }) {
  if (job.kind === 'usage' || job.kind === 'btw' || job.kind === 'memory' || job.kind === 'memory-save' || job.kind === 'undo-files' || job.kind === 'list-files' || job.kind === 'rename') {
    const exe = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
    let r;
    try {
      r = job.kind === 'usage' ? await readUsage(exe)
        : job.kind === 'btw' ? await askBtw(exe, job)
        : job.kind === 'memory' ? await readMemory(job.cwd)
        : job.kind === 'memory-save' ? await saveMemory(job.cwd, job.path, job.text)
        : job.kind === 'list-files' ? await listFiles(job.cwd, job.query, job.limit)
        : job.kind === 'rename' ? await renameChat(job)
        : await undoFiles(job.token);
    } catch (e) { r = { ok: false, detail: String(e.message || e) }; }
    onLine({ type: 'chatlens_job_result', kind: job.kind, ...r });
    return { code: 0 };
  }
  if (job.kind === 'rewind-files') {
    const exe0 = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
    const r = await restoreFilesAt(fs.existsSync(exe0) ? exe0 : 'claude', job.sessionId, job.user, job.cwd);
    onLine({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
    return { code: 0 };
  }
  if (job.kind === 'refresh-desktop') {
    const r = await refreshDesktopApp({ live: readRegistry, signal, onStatus: (detail) => onLine({ type: 'chatlens_refresh', state: 'waiting', detail }) });
    onLine({ type: 'chatlens_refresh', state: r.ok ? 'done' : 'failed', detail: r.detail });
    return { code: 0 };
  }
  // A job kind this code doesn't have must not run as a reply.
  if (job.kind) throw new Error(`This PC's ChatLens agent doesn't know '${job.kind}' — update it.`);
  const exe = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  // Open in the desktop app: relay into that live window (same as the sync agent does).
  const live = await readRegistry();
  const desk = !job.newSession && live.find((s) => s.sessionId === job.sessionId && s.entrypoint === 'claude-desktop');
  const relaying = !!desk && !job.asMe;
  // Attached files are already on this disk (the server's uploads folder); pictures go into the message.
  const all = job.attachmentPaths || [];
  const imgFiles = relaying ? [] : all.filter(isImage);
  const images = imgFiles.map((f) => ({ type: f.type, data: fs.readFileSync(f.path).toString('base64') }));
  const files = all.filter((f) => !imgFiles.includes(f));
  if (files.length) job = { ...job, prompt: job.prompt + attachmentNote(files) };
  const extraDirs = [...new Set(files.map((f) => path.dirname(f.path)))];
  if (relaying) {
    onStatus?.('Relaying to the desktop app…');
    const r = await relayToDesktop({ entry: desk, others: live, text: job.prompt, claudeExe: exe });
    onLine({ type: 'chatlens_relay', ok: r.ok, detail: r.detail, exact: r.exact, name: desk.name, status: desk.status });
    return { code: 0, relayed: true };
  }
  if (!fs.existsSync(job.cwd || '')) throw new Error(job.newSession ? `That folder doesn't exist: ${job.cwd}` : `The chat's folder no longer exists: ${job.cwd}`);
  // Background work a previous reply in this chat left running goes first.
  const left = localLeftovers.get(job.sessionId);
  if (left && left.exitCode === null) { try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(left.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); else left.kill(); } catch { /* gone */ } }
  if (!job.newSession) {
    const blocked = await takeOver(job.sessionId, { answering: !!job.answering });
    if (blocked) throw new Error(blocked);
  }
  if (!job.newSession && job.restoreAt) {
    onStatus?.('Putting files back…');
    const r = await restoreFilesAt(fs.existsSync(exe) ? exe : 'claude', job.sessionId, job.restoreAt, job.cwd);
    onLine({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
  }
  if (job.newSession && job.fork?.restoreFiles) {
    onStatus?.('Putting files back…');
    const r = await restoreFilesAt(fs.existsSync(exe) ? exe : 'claude', job.fork.from, job.fork.user, job.cwd);
    onLine({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
  }
  if (job.newSession && job.fork?.copy) {
    const r = await seedFork({ from: job.fork.from, at: job.fork.at, sessionId: job.sessionId });
    if (!r.ok) throw new Error(`Could not copy the history for the new chat: ${r.detail}`);
  }
  onStatus?.('Running on this PC…');
  // Anything that needs your OK (a tool, a question, a plan) comes back as a card on the page.
  // Its stdin stays open for your answers until the reply is finished.
  const asking = askingAllowed(job);
  const proc = spawn(fs.existsSync(exe) ? exe : 'claude', [...cliArgs(job, extraDirs, asking || images.length > 0), ...promptArgs(job)], { cwd: job.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: CHECKPOINT_ENV });
  proc.stdin.on('error', () => {}); // it exited
  const asks = asking ? promptSession(job, { emit: onLine, write: (t) => { if (proc.stdin.writable) proc.stdin.write(t); } }) : null;
  if (asking) proc.stdin.write(userLine(job.prompt, images)); else proc.stdin.end(stdinFor(job.prompt, images));
  let buf = '', stderr = '', onResult = null;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!l) continue;
      let o; try { o = JSON.parse(l); } catch { continue; }
      if (asks?.handle(o)) continue;
      onLine(o);
      if (isReplyResult(o)) { proc.stdin.end(); onResult?.(); } // the reply is finished, even if background work keeps the process up
    }
  });
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  const kill = () => proc.kill();
  signal?.addEventListener('abort', kill);
  localLeftovers.set(job.sessionId, proc);
  const code = await new Promise((r) => { proc.on('close', r); onResult = () => r(0); });
  signal?.removeEventListener('abort', kill);
  asks?.end();
  if (proc.exitCode === null) proc.stdin.end();
  if (job.newSession && job.addToDesktop && code === 0) await addToDesktopApp(job.sessionId);
  return { code, stderr };
}

/** Your answer to a card: straight to the running CLI here, or a file the PC's agent picks up. */
export async function answerOnPc(job, reqId, decision) {
  if (!HOSTED) return answerPrompt(job.id, reqId, decision);
  const f = path.join(BRIDGE, 'jobs', `${job.id}.${reqId}.answer`);
  await fsp.writeFile(f + '.tmp', JSON.stringify(decision));
  await fsp.rename(f + '.tmp', f);
  return true;
}

async function runViaBridge(job, { onLine, onStatus, signal }) {
  const jobs = path.join(BRIDGE, 'jobs'), events = path.join(BRIDGE, 'events');
  await fsp.mkdir(jobs, { recursive: true }); await fsp.mkdir(events, { recursive: true });
  const jobFile = path.join(jobs, `${job.id}.json`);
  const evFile = path.join(events, `${job.id}.jsonl`);
  await fsp.writeFile(jobFile + '.tmp', JSON.stringify(job));
  await fsp.rename(jobFile + '.tmp', jobFile);
  onStatus?.('Waiting for the PC…');
  const stop = () => fsp.writeFile(path.join(jobs, `${job.id}.stop`), '').catch(() => {});
  signal?.addEventListener('abort', stop);

  const started = Date.now();
  let offset = 0, carry = '', taken = false, exit = null;
  try {
    while (!exit) {
      if (!taken && fs.existsSync(path.join(jobs, `${job.id}.taken`))) { taken = true; onStatus?.('Running on the PC…'); }
      if (!taken && Date.now() - started > 25000) {
        await fsp.rm(jobFile, { force: true });
        throw new Error('The PC did not pick this up. Its sync agent is not connected (is the PC on and signed in?).');
      }
      let st = null;
      try { st = await fsp.stat(evFile); } catch { /* not yet */ }
      if (st && st.size > offset) {
        const fh = await fsp.open(evFile, 'r');
        try {
          const b = Buffer.alloc(st.size - offset);
          await fh.read(b, 0, b.length, offset);
          offset = st.size;
          carry += b.toString('utf8');
        } finally { await fh.close(); }
        let i;
        while ((i = carry.indexOf('\n')) >= 0) {
          const l = carry.slice(0, i).trim(); carry = carry.slice(i + 1);
          if (!l) continue;
          let o; try { o = JSON.parse(l); } catch { continue; }
          if (o.type === 'chatlens_exit') exit = { code: o.code, stderr: o.stderr || '', error: o.error, relayed: !!o.relayed };
          else {
            onLine(o);
            // Claude finished the reply. Its process may stay up for background commands; the PC cleans those up.
            if (isReplyResult(o)) { exit = { code: 0, stderr: '', afterResult: true }; break; }
          }
        }
      }
      if (!exit) await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    signal?.removeEventListener('abort', stop);
  }
  if (exit.error) throw new Error(exit.error);
  return exit;
}

// Old bridge files are only useful while a turn is being watched.
export async function cleanBridge(maxAgeMs = 24 * 3600e3) {
  if (!BRIDGE) return;
  for (const sub of ['jobs', 'events']) {
    const dir = path.join(BRIDGE, sub);
    let names = [];
    try { names = await fsp.readdir(dir); } catch { continue; }
    for (const n of names) {
      const p = path.join(dir, n);
      try { if (Date.now() - (await fsp.stat(p)).mtimeMs > maxAgeMs) await fsp.rm(p, { force: true }); } catch { /* */ }
    }
  }
}
