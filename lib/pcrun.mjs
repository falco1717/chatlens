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
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { relayToDesktop } from './relay.mjs';
import { refreshDesktopApp, addToDesktopApp } from './desktop.mjs';
import { attachmentNote } from './uploads.mjs';
import { claudeExe, readModels, readUsage, askBtw, readMemory, saveMemory, snapshotTracked, finishSnapshot, undoFiles, listFiles, renameChat, gitInfo, pictureJob, seedFork, turnEnv } from './pcjobs.mjs';
import { projectJob } from './pcprojects.mjs';
import { promptArgs, promptSession, answerPrompt, isReadOnly } from './prompts.mjs';
import { LiveCli, liveCli, reusable, steerJob, sweepForDesktop, backgroundFor, desktopBackground, DESKTOP_WORK, killTree, isReplyResult } from './livecli.mjs';

const HOSTED = process.env.CHATLENS_HOSTED === '1';
// Hosted without CHATLENS_BRIDGE_DIR: next to ChatLens's state (the same default as server.mjs).
export const BRIDGE = process.env.CHATLENS_BRIDGE_DIR || (HOSTED ? path.join(process.env.CHATLENS_DATA_DIR || path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'data'), 'bridge') : null);
const SESSIONS_DIR = path.join(os.homedir(), '.claude', 'sessions');
const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Claude sessions running on this PC right now: [{sessionId, name, status, updatedAt, entrypoint, alive}]
 *  (a hosted server reads each attached PC's live.json instead: PcRegistry.live in pcs.mjs) */
export async function liveSessions() {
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
      const bg = await backgroundFor(j, PROJECTS_DIR); // background work running in that process
      out.push({ sessionId: j.sessionId, name: j.name || null, status: j.status || null, updatedAt: j.updatedAt || null,
        statusUpdatedAt: j.statusUpdatedAt || null, waitingFor: j.waitingFor || null, entrypoint: j.entrypoint || null, kind: j.kind || null, hostSessionId: j.hostSessionId || null, ...(bg ? { bg } : {}) });
    } catch { /* mid-write */ }
  }
  return out;
}

// Pictures go into the message itself (as in the desktop app), so the chat shows
// them; other files are saved to disk and Claude is told where.
const IMG_TYPES = /^image\/(png|jpeg|gif|webp)$/;
const IMG_MAX = 3.75 * 1024 * 1024; // the API's 5 MB limit, after base64
const isImage = (f) => IMG_TYPES.test(f.type || '') && f.size <= IMG_MAX;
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
export async function runOnPc(job, { onLine, onStatus, signal, waitMore }) {
  return HOSTED ? runViaBridge(job, { onLine, onStatus, signal, waitMore }) : runLocally(job, { onLine, onStatus, signal });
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
export async function takeOver(sessionId, { answering = false, stopWork = false } = {}) {
  let names = [];
  try { names = (await fsp.readdir(SESSIONS_DIR)).filter((n) => n.endsWith('.json')); } catch { return null; }
  for (const n of names) {
    let j; try { j = JSON.parse(await fsp.readFile(path.join(SESSIONS_DIR, n), 'utf8')); } catch { continue; }
    if (j.sessionId !== sessionId || !pidAlive(j.pid)) continue;
    const waitingForYou = answering && await pendingQuestion(sessionId, PROJECTS_DIR);
    if (j.status !== 'idle' && !waitingForYou) return `Claude is working in that chat right now (${j.status || 'busy'}). Reply again once it finishes.`;
    if (!waitingForYou && Date.now() - (j.statusUpdatedAt || 0) < 5000) return 'That chat was just used. Try again in a few seconds.';
    const name = processName(j.pid);
    if (!name || !name.startsWith('claude')) return `Could not confirm the process holding that chat (pid ${j.pid}), so it was left alone.`;
    const work = (await desktopBackground(j, PROJECTS_DIR))?.length || 0;
    if (work && !stopWork) return DESKTOP_WORK;
    try { if (work) killTree(j.pid); else process.kill(j.pid); } catch (e) { return `Could not stop the idle process for that chat: ${e.message}`; }
    for (let i = 0; i < 50 && pidAlive(j.pid); i++) await new Promise((r) => setTimeout(r, 100));
    if (pidAlive(j.pid)) return 'The idle process for that chat did not stop in time.';
  }
  return null;
}

export { isReplyResult };
// File checkpoints (so a later edit can put files back) are off for scripted runs unless asked for.
const CHECKPOINT_ENV = turnEnv({ CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1' });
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
async function runLocally(job, { onLine, onStatus, signal }) {
  if (job.kind === 'usage' || job.kind === 'models' || job.kind === 'btw' || job.kind === 'memory' || job.kind === 'memory-save' || job.kind === 'undo-files' || job.kind === 'list-files' || job.kind === 'rename' || job.kind === 'git' || job.kind === 'project' || job.kind === 'picture') {
    const exe = claudeExe();
    let r;
    try {
      r = job.kind === 'usage' ? await readUsage(exe)
        : job.kind === 'models' ? await readModels(exe)
        : job.kind === 'btw' ? await askBtw(exe, job)
        : job.kind === 'memory' ? await readMemory(job.cwd)
        : job.kind === 'memory-save' ? await saveMemory(job.cwd, job.path, job.text)
        : job.kind === 'list-files' ? await listFiles(job.cwd, job.query, job.limit)
        : job.kind === 'rename' ? await renameChat(job)
        : job.kind === 'git' ? await gitInfo(job)
        : job.kind === 'project' ? await projectJob(job)
        : job.kind === 'picture' ? await pictureJob(job)
        : await undoFiles(job.token);
    } catch (e) { r = { ok: false, detail: String(e.message || e) }; }
    onLine({ type: 'chatlens_job_result', kind: job.kind, ...r });
    return { code: 0 };
  }
  if (job.kind === 'rewind-files') {
    const exe0 = claudeExe();
    const r = await restoreFilesAt(exe0, job.sessionId, job.user, job.cwd);
    onLine({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
    return { code: 0 };
  }
  if (job.kind === 'refresh-desktop') {
    const r = await refreshDesktopApp({ live: readRegistry, signal, stopWork: job.stopWork === true, onStatus: (detail, work) => onLine({ type: 'chatlens_refresh', state: 'waiting', detail, work: !!work }) });
    onLine({ type: 'chatlens_refresh', state: r.ok ? 'done' : 'failed', detail: r.detail, work: !!r.work });
    return { code: 0 };
  }
  // A job kind this code doesn't have must not run as a reply.
  if (job.kind) throw new Error(`This PC's ChatLens agent doesn't know '${job.kind}' — update it.`);
  const exe = claudeExe();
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
  // The process of the last reply may still be up (background work): it takes this message when it can.
  const key = cliKey(job);
  let cli = !job.newSession && !job.resumeAt && !job.restoreAt ? reusable(job.sessionId, key, extraDirs) : null;
  const old = !cli && liveCli(job.sessionId);
  if (old) {
    // An edit, a rewind or other settings need a fresh process; its background work stops with it.
    const n = old.running().length;
    await old.retire(n ? 'a new message needs a fresh process' : 'replaced');
    if (n) onLine({ type: 'chatlens_bg_stopped', count: n, why: job.resumeAt || job.restoreAt ? 'rewind' : 'settings' });
  }
  if (cli) return runOn(cli, job, images, true, { onLine, onStatus, signal });
  if (!job.newSession) {
    const blocked = await takeOver(job.sessionId, { answering: !!job.answering, stopWork: job.stopWork === true });
    if (blocked) throw new Error(blocked);
  }
  if (!job.newSession && job.restoreAt) {
    onStatus?.('Putting files back…');
    const r = await restoreFilesAt(exe, job.sessionId, job.restoreAt, job.cwd);
    onLine({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
  }
  if (job.newSession && job.fork?.restoreFiles) {
    onStatus?.('Putting files back…');
    const r = await restoreFilesAt(exe, job.fork.from, job.fork.user, job.cwd);
    onLine({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
  }
  if (job.newSession && job.fork?.copy) {
    const r = await seedFork({ from: job.fork.from, at: job.fork.at, sessionId: job.sessionId });
    if (!r.ok) throw new Error(`Could not copy the history for the new chat: ${r.detail}`);
  }
  onStatus?.('Running on this PC…');
  // Your message and your answers to cards go in on stdin, which stays open after the reply
  // while background work runs (see lib/livecli.mjs).
  const proc = spawn(exe, [...cliArgs(job, extraDirs, true), '--replay-user-messages', ...promptArgs(job)], { cwd: job.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: CHECKPOINT_ENV });
  cli = new LiveCli({ sessionId: job.sessionId, proc, key, model: job.model, dirs: extraDirs, log: (t) => console.log(t) });
  const r = await runOn(cli, job, images, false, { onLine, onStatus, signal });
  if (job.newSession && job.addToDesktop && r.code === 0) await addToDesktopApp(job.sessionId);
  return r;
}

// What a process was started with, apart from the chat's start point and the model (which can switch).
function cliKey(job) {
  return JSON.stringify([...cliArgs({ ...job, newSession: false, fork: undefined, resumeAt: undefined, model: undefined }, [], true), ...promptArgs(job)]);
}
// Write one message into a chat's process and follow it until Claude's reply to it is finished.
// Anything that needs your OK (a tool, a question, a plan) comes back as a card on the page.
function runOn(cli, job, images, reused, { onLine, signal }) {
  const asks = promptSession(job, { emit: onLine, write: (t) => cli.write(t) });
  const stop = () => cli.interrupt();
  signal?.addEventListener('abort', stop);
  return new Promise((resolve) => {
    const done = (r) => { signal?.removeEventListener('abort', stop); resolve(r); };
    cli.attach({ jobId: job.id, asks, onLine, onReplyDone: () => done({ code: 0, stderr: '' }), onExit: (code, stderr) => done({ code, stderr }) });
    if (reused) cli.setModel(job.model);
    cli.send(job.prompt, images);
  });
}
/** A message for a reply that is running now. False when it can't go in (the caller queues it). */
export function steerOnPc(job, prompt) {
  if (!HOSTED) return steerJob(job.id, prompt);
  const f = path.join(BRIDGE, 'jobs', `${job.id}.${crypto.randomBytes(6).toString('hex')}.answer`);
  fs.writeFileSync(f + '.tmp', JSON.stringify({ steer: { prompt } }));
  fs.renameSync(f + '.tmp', f);
  return true;
}
// The desktop app opening a chat stops ChatLens's idle process for it (one writer per transcript).
if (!HOSTED) setInterval(() => readRegistry().then(sweepForDesktop).catch(() => {}), 15000).unref();

/** Your answer to a card: straight to the running CLI here, or a file the PC's agent picks up. */
export async function answerOnPc(job, reqId, decision) {
  if (!HOSTED) return answerPrompt(job.id, reqId, decision);
  const f = path.join(BRIDGE, 'jobs', `${job.id}.${reqId}.answer`);
  await fsp.writeFile(f + '.tmp', JSON.stringify(decision));
  await fsp.rename(f + '.tmp', f);
  return true;
}

async function runViaBridge(job, { onLine, onStatus, signal, waitMore }) {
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
            // Claude finished the reply (unless a message you sent into it is still to be answered).
            // Its process may stay up for background work; the PC looks after that.
            if (isReplyResult(o) && !waitMore?.()) { exit = { code: 0, stderr: '', afterResult: true }; break; }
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
