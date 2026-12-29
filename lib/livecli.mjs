// One Claude Code process per chat that can outlive a reply, like the desktop app's
// session process. Used by both PC runners (lib/pcrun.mjs and the sync agent).
//
// - Your message goes in as a stream-json line; stdin stays open after Claude's reply.
// - Background work Claude started (Bash/agents with run_in_background) keeps running
//   after the reply; the process stays until that work ends (Claude then answers the
//   task's notification on its own), or BG_CAP_MS after the reply.
// - The next message for the chat goes into the same process when its settings allow,
//   so that work isn't stopped. A message sent while Claude works goes into the running
//   reply (Claude reads it at its next step), as Enter does in the desktop app.
// - In Bypass permissions a tool that still asks is allowed at once, without a card; only
//   questions and plans reach you (Claude Code reports its mode, which a plan can change).
// - Stop interrupts the reply but keeps the process (and its background work).
import { execFileSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { userLine, promptKind } from './prompts.mjs';

export const BG_CAP_MS = Number(process.env.CHATLENS_BG_CAP_MS) || 2 * 3600e3;
const NOTIFY_GRACE_MS = 20000; // after background work ends, time for Claude's own reply to it to start

// Claude Code's result for a reply. A resumed chat can first print a zero-turn result
// (for a background command that was stopped), which is not the reply.
export const isReplyResult = (o) => o?.type === 'result' && !(o.num_turns === 0 && !o.duration_api_ms);

export function killTree(pid) {
  // Note: a Git Bash background job (`cmd &`) loses its Windows parent link, so it can outlive this.
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(pid);
  } catch { /* already gone */ }
}

const sessions = new Map(); // session id -> LiveCli

export class LiveCli {
  constructor({ sessionId, proc, key, model, dirs = [], log = () => {} }) {
    Object.assign(this, { sessionId, proc, key, model: model || null, dirs: new Set(dirs), log });
    this.tasks = new Map(); // background task id -> { taskId, toolUseId, description }
    this.written = []; // your messages written in that Claude hasn't taken yet
    this.sink = null; // the job watching: { jobId, onLine, onReplyDone, onExit, asks }
    this.turn = false; this.ended = false; this.exited = false; this.stderr = '';
    this.mode = null; // Claude Code's permission mode right now
    this.timers = {};
    const old = sessions.get(sessionId);
    if (old && old !== this && !old.exited) old.kill('a new process took the chat');
    sessions.set(sessionId, this);
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!l) continue;
        let o; try { o = JSON.parse(l); } catch { continue; }
        this.line(o);
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    proc.stdin.on('error', () => {}); // it exited
    proc.on('error', (e) => { this.stderr += `\nspawn failed: ${e.message}`; });
    proc.on('close', (code) => {
      this.exited = true;
      for (const t of Object.values(this.timers)) clearTimeout(t);
      if (sessions.get(sessionId) === this) sessions.delete(sessionId);
      const s = this.sink; this.sink = null;
      s?.asks?.end();
      s?.onExit?.(code, this.stderr);
    });
  }
  get open() { return !this.exited && !this.ended && this.proc.stdin.writable; }
  write(x) { if (this.open) this.proc.stdin.write(typeof x === 'string' ? x : JSON.stringify(x) + '\n'); }
  /** A job watches the process until Claude has answered every message written for it. */
  attach(sink) {
    for (const k of ['cap', 'grace']) { clearTimeout(this.timers[k]); delete this.timers[k]; }
    this.sink = sink;
  }
  send(prompt, images = []) { this.written.push(prompt); this.write(userLine(prompt, images)); }
  /** A message for the reply running now (Claude reads it at its next step). False if that reply is over. */
  steer(jobId, prompt) {
    if (!this.open || this.sink?.jobId !== jobId) return false;
    this.send(prompt);
    return true;
  }
  control(request) { this.write({ type: 'control_request', request_id: 'cl-' + Math.random().toString(36).slice(2, 10), request }); }
  setModel(model) {
    if (!model || model === this.model) return;
    this.control({ subtype: 'set_model', model });
    this.model = model;
  }
  /** Stop the reply, not the process: background work keeps running. */
  interrupt() {
    const s = this.sink;
    if (!this.open) return this.kill('stop requested');
    this.written = []; // messages not taken yet are dropped with the reply
    this.control({ subtype: 'interrupt' });
    clearTimeout(this.timers.int);
    this.timers.int = setTimeout(() => { if (s && this.sink === s) { this.kill('the reply did not stop when asked'); } }, 8000);
  }
  close(why) {
    if (this.ended || this.exited) return;
    this.ended = true;
    this.log(`closing Claude for ${this.sessionId} (${why})`);
    try { this.proc.stdin.end(); } catch { /* gone */ }
  }
  kill(why) {
    if (this.exited) return;
    if (why) this.log(`stopping Claude for ${this.sessionId} (${why})`);
    killTree(this.proc.pid);
  }
  /** Make way for a new process: one that is already closing (no background work) gets a moment to finish. */
  async retire(why) {
    if (this.ended && !this.tasks.size) for (let i = 0; i < 50 && !this.exited; i++) await new Promise((r) => setTimeout(r, 100));
    return this.stop(why);
  }
  async stop(why) {
    // Ask Claude Code to stop its background tasks first, so the chat records them as stopped.
    if (this.open && this.tasks.size) {
      for (const id of this.tasks.keys()) this.control({ subtype: 'stop_task', task_id: id });
      for (let i = 0; i < 30 && this.tasks.size && !this.exited; i++) await new Promise((r) => setTimeout(r, 100));
    }
    this.kill(why);
    for (let i = 0; i < 50 && !this.exited; i++) await new Promise((r) => setTimeout(r, 100));
  }
  running() { return [...this.tasks.values()]; }
  /** Between replies, but not done: background work, or Claude's own answer to it (or the wait for that). */
  get working() { return !this.ended && (this.tasks.size > 0 || this.turn || !!this.timers.grace); }

  line(o) {
    if (o.type === 'control_request' && this.mode === 'bypassPermissions' && o.request?.subtype === 'can_use_tool' && promptKind(o.request.tool_name) === 'permission') {
      this.write({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { behavior: 'allow', updatedInput: o.request.input ?? {} } } });
      return;
    }
    if (o.type === 'control_request' || o.type === 'control_cancel_request') {
      if (this.sink?.asks?.handle(o)) return;
      // Nobody is watching (a reply Claude started on its own, e.g. after background work ended).
      if (o.type === 'control_request') {
        this.write({ type: 'control_response', response: o.request?.subtype === 'can_use_tool'
          ? { subtype: 'success', request_id: o.request_id, response: { behavior: 'deny', message: 'Nobody is watching this chat in ChatLens right now, so this was not allowed.', interrupt: false } }
          : { subtype: 'error', request_id: o.request_id, error: `ChatLens does not handle ${o.request?.subtype}` } });
      }
      return;
    }
    if (o.type === 'control_response') return; // answers to our own requests
    if (o.type === 'system') {
      if (typeof o.permissionMode === 'string' && (o.subtype === 'init' || o.subtype === 'status')) this.mode = o.permissionMode;
      if (o.subtype === 'init') this.turn = true;
      else if (o.subtype === 'task_started' && o.is_backgrounded) this.tasks.set(o.task_id, { taskId: o.task_id, toolUseId: o.tool_use_id || null, description: o.description || '' });
      else if (o.subtype === 'background_tasks_changed' && Array.isArray(o.tasks)) {
        const now = new Set(o.tasks.map((t) => t.task_id));
        for (const id of this.tasks.keys()) if (!now.has(id)) this.tasks.delete(id);
        for (const t of o.tasks) if (!this.tasks.has(t.task_id)) this.tasks.set(t.task_id, { taskId: t.task_id, toolUseId: null, description: t.description || '' });
        if (!this.tasks.size) { clearTimeout(this.timers.grace); this.timers.grace = setTimeout(() => { delete this.timers.grace; this.settle(); }, NOTIFY_GRACE_MS); }
      }
    }
    if (o.type === 'user' && o.isReplay) {
      // Claude took one of your messages (into the running reply, or as a new one).
      if (Array.isArray(o.message?.content) && this.written.length) {
        this.written.shift();
        this.sink?.onLine({ type: 'chatlens_taken' });
      }
      return;
    }
    // A command Claude Code runs itself (/compact, /context…) ends with a result of no turns, and the
    // message may never be echoed back: it counts as taken and answered when that result comes.
    const command = o.type === 'result' && /^\//.test(this.written[0] || '');
    const localDone = command && !isReplyResult(o);
    if (command) { this.written.shift(); this.sink?.onLine({ type: 'chatlens_taken' }); }
    this.sink?.onLine(o);
    if (isReplyResult(o) || localDone) {
      this.turn = false;
      clearTimeout(this.timers.int);
      const s = this.sink;
      if (s && !this.written.length) { this.sink = null; s.asks?.end(); s.onReplyDone(); }
      this.settle();
    }
  }
  // Between replies: keep the process only while background work runs.
  settle() {
    if (this.sink || this.turn || this.written.length || this.exited || this.ended) return;
    if (!this.tasks.size) return this.close('no background work left');
    if (!this.timers.cap) this.timers.cap = setTimeout(() => this.stop(`background work still running ${Math.round(BG_CAP_MS / 60e3)} minutes after the reply`), BG_CAP_MS);
  }
}

export const liveCli = (sessionId) => { const l = sessions.get(sessionId); return l && !l.exited ? l : null; };
/** Is any Claude process ChatLens started still running (a reply, or background work after one)? */
export const anyLiveCli = () => [...sessions.values()].some((l) => !l.exited);
/** Stop every Claude process ChatLens started (the agent is shutting down). */
export async function stopAllCli(why) { await Promise.all([...sessions.values()].map((l) => l.stop(why))); }
/** Tool call ids of the background work running in a chat's process, or null when ChatLens runs no process for it. */
export function backgroundOf(sessionId) {
  const l = liveCli(sessionId);
  return l ? l.running().map((t) => t.toolUseId).filter(Boolean) : null;
}
/** The process can take the next message: still reading, idle, same settings (the model can switch). */
export function reusable(sessionId, key, dirs = []) {
  const l = liveCli(sessionId);
  return l && l.open && !l.sink && l.key === key && dirs.every((d) => l.dirs.has(d)) ? l : null;
}
export function steerJob(jobId, prompt) {
  for (const l of sessions.values()) if (l.sink?.jobId === jobId) return l.steer(jobId, prompt);
  return false;
}
/** Stop a job's reply. False if no process is running it. */
export function interruptJob(jobId) {
  for (const l of sessions.values()) if (l.sink?.jobId === jobId) { l.interrupt(); return true; }
  return false;
}
// ---- background work in a chat open in the desktop app ----
// Its process says only "idle", but the transcript notes when a task starts (in the tool's result)
// and when it ends (a task notification, or a stop). Read once, then only what was added.
const scans = new Map(); // transcript -> { offset, tasks, ended, busy }
const TASK_LINE = /"backgroundTaskId"|"isAsync"|"async_launched"|"timeoutMs"|"task_type"|<task-notification>/;
function scanLine(st, line) {
  if (!TASK_LINE.test(line)) return;
  let o; try { o = JSON.parse(line); } catch { return; }
  if (!/^(user|queue-operation|attachment)$/.test(o.type)) return;
  const c = o.message?.content, res = o.toolUseResult;
  // Only the notes themselves: a tool's output may quote one.
  const text = [o.content, o.attachment?.prompt, c, ...(Array.isArray(c) ? c.map((b) => (b.type === 'text' ? b.text : '')) : [])].filter((t) => typeof t === 'string').join('\n');
  for (const m of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(m[1]);
    if (id && /<status>/.test(m[1])) st.ended.add(id[1]); // (one without a status is news from a task still running)
  }
  if (!res || typeof res !== 'object') return;
  if (res.task_id && res.task_type) return void st.ended.add(res.task_id); // stopped by Claude
  const watch = res.taskId && 'timeoutMs' in res;
  const id = res.backgroundTaskId || (watch ? res.taskId : res.isAsync || res.status === 'async_launched' ? res.agentId || res.taskId : null);
  if (!id) return;
  const at = Date.parse(o.timestamp) || 0;
  st.tasks.set(id, { at, until: watch && !res.persistent ? at + (Number(res.timeoutMs) || 0) : Infinity, // a watch can run out without a word
    toolUseId: (Array.isArray(c) && c.find((b) => b.type === 'tool_result')?.tool_use_id) || id });
}
async function scan(file, st) {
  const { size } = await fsp.stat(file);
  if (size < st.offset) Object.assign(st, { offset: 0, tasks: new Map(), ended: new Set() }); // rewritten
  if (size === st.offset) return;
  const fh = await fsp.open(file, 'r');
  try {
    let rest = Buffer.alloc(0), at = st.offset;
    while (at < size) {
      const buf = Buffer.alloc(Math.min(size - at, 4 << 20));
      const { bytesRead } = await fh.read(buf, 0, buf.length, at);
      if (!bytesRead) break;
      at += bytesRead;
      const all = Buffer.concat([rest, buf.subarray(0, bytesRead)]), end = all.lastIndexOf(10) + 1;
      for (const line of all.toString('utf8', 0, end).split('\n')) scanLine(st, line);
      rest = all.subarray(end);
      st.offset = at - rest.length; // a half-written last line is read again
    }
  } finally { await fh.close(); }
}
/** Tool call ids of the background work a chat's process (running since `since`) still has; null if its transcript can't be read. */
export async function transcriptBackground(file, since = 0, now = Date.now()) {
  let st = scans.get(file);
  if (!st) scans.set(file, st = { offset: 0, tasks: new Map(), ended: new Set(), busy: null });
  const run = (st.busy || Promise.resolve()).catch(() => {}).then(() => scan(file, st));
  st.busy = run;
  try { await run; } catch { return null; }
  // What an earlier process started ended with it.
  return [...st.tasks].filter(([id, t]) => t.at >= since && t.until > now && !st.ended.has(id)).map(([, t]) => t.toolUseId);
}
const files = new Map(); // session id -> transcript
/** The same for a session's registry entry (~/.claude/sessions/<pid>.json). */
export async function desktopBackground(entry, projectsDir) {
  if (entry.entrypoint !== 'claude-desktop') return null;
  let file = files.get(entry.sessionId);
  if (!file) {
    for (const d of await fsp.readdir(projectsDir).catch(() => [])) {
      const f = path.join(projectsDir, d, entry.sessionId + '.jsonl');
      if (await fsp.stat(f).catch(() => null)) { files.set(entry.sessionId, file = f); break; }
    }
    if (!file) return null;
  }
  return transcriptBackground(file, Number(entry.startedAt) || 0);
}
/** A registry entry's background work: ours says it itself, the desktop app's is read from the transcript. */
export const backgroundFor = async (entry, projectsDir) => (entry.entrypoint === 'claude-desktop' ? desktopBackground(entry, projectsDir) : backgroundOf(entry.sessionId));
export const DESKTOP_WORK = 'Claude left background work running in this chat in the desktop app. Sending this from here would stop it.';

const DESK_BUSY_MS = 10000;
/**
 * The desktop app opened a chat whose process here sits between replies: stop ours (one writer per
 * transcript). Not while its background work runs, which would end with it: that process closes by
 * itself once the work is done. Unless you go on with the chat over there: then ours makes way.
 */
export function sweepForDesktop(live, now = Date.now()) {
  for (const l of sessions.values()) {
    if (l.exited || l.sink) continue;
    const desk = live.find((s) => s.sessionId === l.sessionId && s.entrypoint === 'claude-desktop');
    if (!desk) { l.deskBusy = 0; l.keptOpen = false; continue; }
    if (!l.working) { l.stop('the desktop app opened the chat'); continue; }
    if (!l.keptOpen) { l.keptOpen = true; l.log(`the desktop app opened ${l.sessionId}; keeping Claude here until its background work is done`); }
    if (!desk.status || desk.status === 'idle') { l.deskBusy = 0; continue; }
    l.deskBusy ||= now; // opening a chat can look busy for a moment
    if (now - l.deskBusy >= DESK_BUSY_MS) l.stop('the chat went on in the desktop app');
  }
}
