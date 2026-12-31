// ChatLens sync agent: runs on the PC that has the Claude chats and mirrors
// them to the ChatLens server over one long-lived SSH connection
// (sync/receiver.py on the far end). It also relays/continues chats there.
//
//   node sync/chatlens-sync.mjs           run forever (started hidden at logon)
//   node sync/chatlens-sync.mjs --once    one pass, then exit (for testing)
//
// Installed by Settings > PCs > Add a PC, it updates itself when the server's agent
// files change (lib/agentupdate.mjs); a git working copy never does.
//
// Settings (environment variables win over the file):
//   %LOCALAPPDATA%ChatLensconfig.json  {"host": "user@server", "remoteRoot": ..., "receiver": ..., "bridge": ...}
//   CHATLENS_SYNC_HOST      SSH destination (required), e.g. me@my-server
//   CHATLENS_SYNC_ROOT      mirror folder on the server   (default /opt/chatlens/sync)
//   CHATLENS_SYNC_RECEIVER  receiver.py on the server     (default /opt/chatlens/receiver.py)
//   CHATLENS_SYNC_BRIDGE    job folder on the server      (default /opt/chatlens/bridge)
//
// Transcripts (*.jsonl) only grow, so after the first copy only new bytes are
// sent. Everything is one-way: nothing on the PC is ever changed.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { relayToDesktop } from '../lib/relay.mjs';
import { refreshDesktopApp, desktopSidebar, desktopEnvironments, addToDesktopApp } from '../lib/desktop.mjs';
import { claudeExe, onClaudeChoice, STANDALONE_CLAUDE, readModels, readUsage, askBtw, readMemory, saveMemory, snapshotTracked, finishSnapshot, undoFiles, listFiles, renameChat, gitInfo, pictureJob, seedFork, turnEnv } from '../lib/pcjobs.mjs';
import { projectJob } from '../lib/pcprojects.mjs';
import { promptArgs, promptSession, answerPrompt, isReadOnly } from '../lib/prompts.mjs';
import { LiveCli, liveCli, reusable, steerJob, sweepForDesktop, backgroundFor, desktopBackground, DESKTOP_WORK, killTree, anyLiveCli, stopAllCli } from '../lib/livecli.mjs';
import { AgentUpdater, installedAgent, restartPlan, spawnReplacement, waitForPredecessor } from '../lib/agentupdate.mjs';

// An update checks that a new agent loads before it swaps it in: it runs it with --selftest.
if (process.argv.includes('--selftest')) { process.stdout.write('chatlens-agent-ok\n'); process.exit(0); }

const HOME = os.homedir();
const APP_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// A paired install keeps its config, lock and log next to itself
// (%LOCALAPPDATA%ChatLensagent); a repo checkout uses %LOCALAPPDATA%ChatLens.
const STATE_DIR = fs.existsSync(path.join(APP_DIR, 'config.json')) ? APP_DIR : path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'ChatLens');
let FILE_CFG = {};
// (Windows PowerShell 5 writes UTF-8 with a BOM; JSON.parse does not accept one.)
try { FILE_CFG = JSON.parse(fs.readFileSync(process.env.CHATLENS_SYNC_CONFIG || path.join(STATE_DIR, 'config.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { /* none */ }
// The standalone CLI's usual place counts as "not set": the newest copy is picked then.
function customClaude(p) {
  if (typeof p !== 'string' || !p.trim()) return null;
  return path.resolve(p).toLowerCase() === path.resolve(STANDALONE_CLAUDE).toLowerCase() ? null : p;
}
const CFG = {
  // HTTPS (paired from ChatLens Settings) ...
  server: process.env.CHATLENS_SERVER || FILE_CFG.server,
  token: process.env.CHATLENS_TOKEN || FILE_CFG.token,
  // ... or SSH (the original setup)
  host: process.env.CHATLENS_SYNC_HOST || FILE_CFG.host,
  remoteRoot: process.env.CHATLENS_SYNC_ROOT || FILE_CFG.remoteRoot || '/opt/chatlens/sync',
  receiver: process.env.CHATLENS_SYNC_RECEIVER || FILE_CFG.receiver || '/opt/chatlens/receiver.py',
  bridge: process.env.CHATLENS_SYNC_BRIDGE || FILE_CFG.bridge || '/opt/chatlens/bridge',
  // Claude Code: a path set on purpose ("claude" in the config file, or CHATLENS_CLAUDE); otherwise the newest on this PC.
  claude: customClaude(process.env.CHATLENS_CLAUDE || FILE_CFG.claude),
  // This PC's name in ChatLens: the installer prints the same one (CHATLENS_AGENT_NAME, kept as "name", is for testing).
  name: String(process.env.CHATLENS_AGENT_NAME || FILE_CFG.name || os.hostname()).slice(0, 64),
  sessions: path.join(HOME, '.claude', 'sessions'),
  projects: path.join(HOME, '.claude', 'projects'),
  desktop: path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions'),
  // The local ChatLens's own agent sessions are not chats worth mirroring.
  exclude: new Set([path.join(APP_DIR, 'workspace').replace(/[^A-Za-z0-9]/g, '-').toLowerCase()]),
  intervalMs: 1500,      // a pass: transcripts + live sessions + job pickup
  busyIntervalMs: 800,   // while a session is busy or a job runs, so the web view keeps up
  chunk: 4 * 1024 * 1024,
  maxSideFile: 20 * 1024 * 1024, // offloaded tool output larger than this is skipped
};
const LOG = path.join(STATE_DIR, 'sync.log');
const LOCK = path.join(STATE_DIR, 'sync.lock');
// The installer asks a running agent to stop (before re-pairing) by creating this file.
const STOP = path.join(STATE_DIR, 'stop');
const EXIT_RESTART = 5, EXIT_STOPPED = 6; // start-sync-hidden.vbs: 5 = start again now, 6 = stay stopped
const ONCE = process.argv.includes('--once');
fs.mkdirSync(STATE_DIR, { recursive: true });

function log(...a) {
  const line = `${new Date().toISOString()} ${a.join(' ')}\n`;
  if (ONCE || process.stdout.isTTY) process.stdout.write(line);
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 5e6) fs.renameSync(LOG, LOG + '.1');
    fs.appendFileSync(LOG, line);
  } catch { /* ignore */ }
}
onClaudeChoice((t) => log(t));
// Only an agent the installer put in place updates itself (never a git working copy).
const updater = new AgentUpdater({ appDir: APP_DIR, stateDir: STATE_DIR, server: CFG.server, token: CFG.token, enabled: installedAgent(APP_DIR, { cfg: FILE_CFG }), log });

// ---- single instance ----
function takeLock() {
  try {
    const pid = Number(fs.readFileSync(LOCK, 'utf8'));
    if (pid && pid !== process.pid) { try { process.kill(pid, 0); return false; } catch { /* stale */ } }
  } catch { /* none */ }
  fs.writeFileSync(LOCK, String(process.pid));
  return true;
}

// ---- local scan ----
// Returns Map rel -> { full, size, mtimeMs, kind: 'log' | 'file' }.
async function scan() {
  const out = new Map();
  const add = async (full, rel, kind) => {
    try {
      const st = await fsp.stat(full);
      if (kind === 'file' && st.size > CFG.maxSideFile) return;
      out.set(rel, { full, size: st.size, mtimeMs: st.mtimeMs, kind });
    } catch { /* vanished */ }
  };
  const ls = async (d) => { try { return await fsp.readdir(d, { withFileTypes: true }); } catch { return []; } };
  for (const proj of await ls(CFG.projects)) {
    if (!proj.isDirectory() || CFG.exclude.has(proj.name.toLowerCase())) continue;
    const pdir = path.join(CFG.projects, proj.name);
    const prel = `projects/${proj.name}`;
    for (const e of await ls(pdir)) {
      const full = path.join(pdir, e.name);
      if (e.isFile() && e.name.endsWith('.jsonl')) await add(full, `${prel}/${e.name}`, 'log');
      else if (e.isDirectory() && e.name === 'memory') {
        for (const m of await ls(full)) if (m.isFile() && m.name.endsWith('.md')) await add(path.join(full, m.name), `${prel}/memory/${m.name}`, 'file');
      } else if (e.isDirectory()) {
        // <session-id>/subagents/* and <session-id>/tool-results/*
        for (const sub of ['subagents', 'tool-results']) {
          for (const f of await ls(path.join(full, sub))) {
            if (!f.isFile()) continue;
            const kind = f.name.endsWith('.jsonl') ? 'log' : 'file';
            if (sub === 'subagents' && kind === 'file' && !f.name.endsWith('.meta.json')) continue;
            await add(path.join(full, sub, f.name), `${prel}/${e.name}/${sub}/${f.name}`, kind);
          }
        }
      }
    }
  }
  return out;
}

// Desktop-app metadata ChatLens uses to mirror the app's sidebar: folder,
// parent chat, and the earlier transcripts a chat continued from. Kept small:
// the raw files carry large MCP configs and change on every focus.
function deskMeta(j) {
  return {
    desktopId: j.sessionId, title: j.title, archived: !!j.isArchived,
    createdAt: j.createdAt, lastActivityAt: j.lastActivityAt, lastUserAt: j.latestUserFrameAt || null,
    model: j.model, effort: j.effort, perm: j.permissionMode || null,
    connectors: (Array.isArray(j.remoteMcpServersConfig) ? j.remoteMcpServersConfig : []).map((c) => ({ id: c.uuid, name: c.name })).filter((c) => c.name),
    branches: Array.isArray(j.workedBranches) ? j.workedBranches : [],
    folder: j.folderPlace?.cwd || j.originCwd || j.cwd || null,
    // the saved environment it started from, and the other folders it works in
    envId: j.startedFromEnvironmentId || null, dirs: Array.isArray(j.shellFolders) ? j.shellFolders.filter((x) => typeof x === 'string').slice(0, 20) : [],
    parent: j.spawnedFrom?.sessionId || j.forkedFromSessionId || null,
    prior: j.priorCliSessionIds || [],
    edges: (j.rewindEdges || []).map((e) => ({ from: e.parent, to: e.child, at: e.forkPoint || null })),
    prs: (Array.isArray(j.prs) ? j.prs : []).map((p) => ({ n: p.prNumber, repo: p.repo, url: p.url, state: p.state, branch: p.branch || null })),
    // Sidebar status: starred, last turn's summary, a question still standing, when it was renamed and last viewed.
    starred: j.isStarred === true || undefined, titleAt: j.titleSetAtMs || null, focusedAt: j.lastFocusedAt || null,
    pts: j.postTurnSummary ? { cat: j.postTurnSummary.status_category || null, detail: j.postTurnSummary.status_detail || '', needs: j.postTurnSummary.needs_action || '', asks: !!j.postTurnSummary.asks_user, of: j.postTurnSummary.summarizes_uuid || null } : null,
    ask: j.standingAsk?.at ? { at: j.standingAsk.at, id: j.standingAsk.id || null } : null,
  };
}
async function desktopIndex() {
  const map = {};
  const walk = async (dir, depth) => {
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4 && !e.name.startsWith('deleted_')) await walk(p, depth + 1);
      else if (e.isFile() && /^local_.*\.json$/.test(e.name)) {
        try {
          const j = JSON.parse(await fsp.readFile(p, 'utf8'));
          if (j.cliSessionId) map[j.cliSessionId] = deskMeta(j);
        } catch { /* mid-write */ }
      }
    }
  };
  await walk(CFG.desktop, 0);
  // the app's own sidebar folders (e.g. "Work") and starred chats
  const place = desktopSidebar(path.dirname(CFG.desktop));
  const envs = desktopEnvironments(path.dirname(CFG.desktop));
  for (const m of Object.values(map)) {
    Object.assign(m, place(m.desktopId));
    if (m.envId && envs.has(m.envId)) m.envName = envs.get(m.envId);
  }
  return Buffer.from(JSON.stringify(map));
}

// ---- SSH channel ----
class Channel {
  constructor() {
    const ssh = process.env.CHATLENS_SSH || (fs.existsSync('C:\\Windows\\System32\\OpenSSH\\ssh.exe') ? 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' : 'ssh');
    this.proc = spawn(ssh, ['-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=15',
      CFG.host, 'python3', '-u', CFG.receiver, CFG.remoteRoot, CFG.bridge], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.buf = '';
    this.waiters = [];
    this.closed = false;
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        const w = this.waiters.shift();
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch { log('ignored non-JSON line from the server:', line.slice(0, 200)); continue; }
        if (w) w.resolve(msg);
      }
    });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (d) => log('ssh:', d.trim()));
    const fail = (why) => {
      if (this.closed) return;
      this.closed = true;
      for (const w of this.waiters.splice(0)) w.reject(new Error(why));
    };
    this.proc.on('exit', (code) => fail(`ssh exited (${code})`));
    this.proc.on('error', (e) => fail(`ssh failed: ${e.message}`));
    this.proc.stdin.on('error', () => fail('ssh stdin closed'));
  }
  request(header, payload) {
    if (this.closed) return Promise.reject(new Error('channel closed'));
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      const h = { ...header, ...(payload ? { len: payload.length } : {}) };
      this.proc.stdin.write(JSON.stringify(h) + '\n');
      if (payload?.length) this.proc.stdin.write(payload);
    });
  }
  close() { try { this.proc.stdin.end(); } catch { /* */ } }
}

// ---- live sessions: ~/.claude/sessions/<pid>.json for processes still running ----
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function liveSessions() {
  const out = [];
  let names = [];
  try { names = (await fsp.readdir(CFG.sessions)).filter((n) => n.endsWith('.json')); } catch { return out; }
  for (const n of names) {
    try {
      const j = JSON.parse(await fsp.readFile(path.join(CFG.sessions, n), 'utf8'));
      if (!j.sessionId || !pidAlive(j.pid)) continue;
      const bg = await backgroundFor(j, CFG.projects);
      out.push({ sessionId: j.sessionId, name: j.name || null, status: j.status || null, updatedAt: j.updatedAt || null,
        statusUpdatedAt: j.statusUpdatedAt || null, waitingFor: j.waitingFor || null, entrypoint: j.entrypoint || null, kind: j.kind || null,
        ...(bg ? { bg } : {}) }); // background work running in that process
    } catch { /* mid-write */ }
  }
  out.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  return out;
}

// ---- jobs: continue a chat in its own session, on this PC ----
const jobsRunning = new Map(); // job id -> child process
const jobsActive = new Set();  // every job being handled, small ones too (an update waits for them)
// Each chat's Claude process can outlive a reply while background work it started runs
// (up to 2 hours); the next message goes into it when it can (see lib/livecli.mjs).

// Files attached in ChatLens: the note that tells Claude where they are.
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function attachmentNote(files) {
  if (!files.length) return '';
  return '\n\n[Attached files — open them with the Read tool]\n' + files.map((f) => `- ${f.path} (${f.type || 'file'}, ${kb(f.size)})`).join('\n');
}
// Pictures go into the message itself (as in the desktop app), so the chat shows
// them; other files are saved to disk and Claude is told where.
const IMG_TYPES = /^image\/(png|jpeg|gif|webp)$/;
const IMG_MAX = 3.75 * 1024 * 1024; // the API's 5 MB limit, after base64
const isImage = (f) => IMG_TYPES.test(f.type || '') && f.size <= IMG_MAX;
function cliArgs({ sessionId, newSession, fork, resumeAt, model, effort, fullTools, permission, ultracode, fast, allowRules }, extraDirs = [], streamIn = false) {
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

// File checkpoints (so a later edit can put files back) are off for scripted runs unless asked for.
const CHECKPOINT_ENV = turnEnv({ CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1' });
// Put files back the way they were at a message (Claude Code's own file checkpoints), then exit.
function restoreFilesAt(exe, sessionId, userMessageId, cwd) {
  return new Promise((resolve) => {
    const undoReady = snapshotTracked(sessionId, cwd, CFG.projects); // a copy of the files as they are now, for Undo
    const p = spawn(exe, ['-p', '--resume', sessionId, '--rewind-files', userMessageId], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: CHECKPOINT_ENV });
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => resolve({ ok: false, detail: e.message }));
    p.on('close', async (code) => resolve({ ok: code === 0, detail: out.trim().slice(-400), undo: code === 0 ? await finishSnapshot(await undoReady) : null }));
  });
}
// The image name of a running process (Windows), or null.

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
    const m = /^"([^"]+)"/.exec(out.trim());
    return m ? m[1].toLowerCase() : null;
  } catch { return null; }
}

// A chat open but idle in the desktop app has a Claude process waiting in the
// background. Stop that one process so the chat has a single writer; the desktop
// app reloads the chat from its transcript when you click back into it.
async function takeOver(sessionId, { answering = false, stopWork = false } = {}) {
  const entries = [];
  for (const n of await fsp.readdir(CFG.sessions).catch(() => [])) {
    if (!n.endsWith('.json')) continue;
    try { const j = JSON.parse(await fsp.readFile(path.join(CFG.sessions, n), 'utf8')); if (j.sessionId === sessionId && pidAlive(j.pid)) entries.push(j); } catch { /* */ }
  }
  for (const j of entries) {
    const waitingForYou = answering && await pendingQuestion(sessionId, CFG.projects);
    if (j.status !== 'idle' && !waitingForYou) return `Claude is working in that chat on this PC right now (${j.status || 'busy'}). Reply again once it finishes.`;
    if (!waitingForYou && Date.now() - (j.statusUpdatedAt || 0) < 5000) return 'That chat was just used on this PC. Try again in a few seconds.';
    const name = processName(j.pid);
    if (!name || !name.startsWith('claude')) return `Could not confirm the process holding that chat (pid ${j.pid} is ${name || 'unknown'}), so it was left alone.`;
    const work = (await desktopBackground(j, CFG.projects))?.length || 0;
    if (work && !stopWork) return DESKTOP_WORK;
    log('taking over session', sessionId, 'from idle pid', j.pid, `(${j.entrypoint || '?'})`, work ? `and stopping its background work (${work})` : '');
    try { if (work) killTree(j.pid); else process.kill(j.pid); } catch (e) { return `Could not stop the idle process for that chat: ${e.message}`; }
    for (let i = 0; i < 50 && pidAlive(j.pid); i++) await new Promise((r) => setTimeout(r, 100));
    if (pidAlive(j.pid)) return 'The idle process for that chat did not stop in time.';
  }
  return null;
}

async function runJob(ch, job) {
  // One job's events go out one after another: over HTTPS each is its own request, and the
  // end-of-reply marker must not overtake the last output lines (the server would see no result).
  let posted = Promise.resolve();
  const post = (buf) => (posted = posted.then(() => ch.request({ op: 'event', job: job.id }, buf)).catch(() => {}));
  const send = (obj) => post(Buffer.from(JSON.stringify(obj) + '\n'));
  const fail = (error) => { log('job', job.id, 'refused:', error); return send({ type: 'chatlens_exit', code: -1, error }); };
  // Small jobs: plan usage (/usage), the model list, side questions (/btw), memory files (/memory), undoing a file restore, files for @-mentions, renaming a chat, git in a project's folder, pictures Claude made.
  if (job.kind === 'usage' || job.kind === 'models' || job.kind === 'btw' || job.kind === 'memory' || job.kind === 'memory-save' || job.kind === 'undo-files' || job.kind === 'list-files' || job.kind === 'rename' || job.kind === 'git' || job.kind === 'project' || job.kind === 'picture') {
    const exe = claudeExe(CFG.claude);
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
    await send({ type: 'chatlens_job_result', kind: job.kind, ...r });
    if ((job.kind !== 'list-files' && job.kind !== 'picture' && !/^(status|folders)$/.test(job.kind === 'project' ? job.what : '')) || !r.ok) log('job', job.id, job.kind === 'project' ? `project ${job.what}` : job.kind, r.ok ? 'done' : 'failed: ' + (r.detail || '')); // file lists come with each @ keystroke
    return send({ type: 'chatlens_exit', code: 0 });
  }
  // Put files back the way they were at one of your messages (code-only rewind).
  if (job.kind === 'rewind-files') {
    const r = await restoreFilesAt(claudeExe(CFG.claude), job.sessionId, job.user, job.cwd);
    log('job', job.id, r.ok ? 'put files back to message' : 'could not put files back:', job.user, r.ok ? '' : r.detail);
    await send({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
    return send({ type: 'chatlens_exit', code: 0 });
  }
  // Restart the desktop app so its open chats show what ChatLens added.
  if (job.kind === 'refresh-desktop') {
    log('job', job.id, 'refreshing the desktop app');
    const ac = new AbortController();
    jobsRunning.set(job.id, { kill: () => ac.abort() }); // so Cancel in ChatLens can stop the wait
    const r = await refreshDesktopApp({ live: liveSessions, signal: ac.signal, stopWork: job.stopWork === true, onStatus: (detail, work) => send({ type: 'chatlens_refresh', state: 'waiting', detail, work: !!work }) })
      .finally(() => jobsRunning.delete(job.id));
    log('job', job.id, r.ok ? 'desktop app refreshed' : 'desktop refresh failed:', r.ok ? '' : r.detail);
    await send({ type: 'chatlens_refresh', state: r.ok ? 'done' : 'failed', detail: r.detail, work: !!r.work });
    return send({ type: 'chatlens_exit', code: 0 });
  }
  // A job kind this agent doesn't have yet must not run as a reply.
  if (job.kind) return fail(`This PC's ChatLens agent doesn't know '${job.kind}' — update it.`);
  // Open in the desktop app: relay the message into that live window instead of running it here.
  const live = await liveSessions();
  const desk = !job.newSession && live.find((s) => s.sessionId === job.sessionId && s.entrypoint === 'claude-desktop');
  const relaying = !!desk && !job.asMe;
  // Pictures ride inside the message unless it's relayed; other files are saved here.
  const images = relaying ? [] : (job.attachments || []).filter(isImage);
  const toSave = (job.attachments || []).filter((f) => !images.includes(f));
  let extraDirs = [];
  if (toSave.length) {
    const dir = path.join(STATE_DIR, 'uploads', job.id);
    fs.mkdirSync(dir, { recursive: true });
    const saved = toSave.map((f) => {
      const name = path.basename(String(f.name || 'file')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'file';
      const full = path.join(dir, name);
      fs.writeFileSync(full, Buffer.from(f.data || '', 'base64'));
      return { path: full, type: f.type, size: f.size };
    });
    job = { ...job, prompt: job.prompt + attachmentNote(saved) };
    extraDirs = [dir];
    log('job', job.id, 'saved', saved.length, 'attached file(s) in', dir);
  }
  if (relaying) {
    log('job', job.id, 'relaying into desktop chat', JSON.stringify(desk.name), `(${desk.status})`);
    const r = await relayToDesktop({ entry: desk, others: live, text: job.prompt, claudeExe: CFG.claude });
    log('job', job.id, r.ok ? 'relayed' : 'relay failed:', r.ok ? '' : r.detail);
    await send({ type: 'chatlens_relay', ok: r.ok, detail: r.detail, exact: r.exact, name: desk.name, status: desk.status });
    return send({ type: 'chatlens_exit', code: 0, relayed: true });
  }
  if (!job.cwd || !fs.existsSync(job.cwd)) return fail(job.newSession ? `That folder doesn't exist on this PC: ${job.cwd}` : `The chat's folder no longer exists on this PC: ${job.cwd}`);
  // The process of the last reply may still be up (background work): it takes this message when it can.
  const key = JSON.stringify([...cliArgs({ ...job, newSession: false, fork: undefined, resumeAt: undefined, model: undefined }, [], true), ...promptArgs(job)]);
  let cli = !job.newSession && !job.resumeAt && !job.restoreAt ? reusable(job.sessionId, key, extraDirs) : null;
  const old = !cli && liveCli(job.sessionId);
  if (old) {
    // An edit, a rewind or other settings need a fresh process; its background work stops with it.
    const n = old.running().length;
    await old.retire(n ? 'a new message needs a fresh process' : 'replaced');
    if (n) await send({ type: 'chatlens_bg_stopped', count: n, why: job.resumeAt || job.restoreAt ? 'rewind' : 'settings' });
  }
  const reused = !!cli;
  if (!cli) {
    // One writer per transcript: take the chat over from the desktop app if it's idle there, never if busy.
    if (!job.newSession) {
      const blocked = await takeOver(job.sessionId, { answering: !!job.answering, stopWork: job.stopWork === true });
      if (blocked) return fail(blocked);
    }
    if (!job.newSession && job.restoreAt) {
      const r = await restoreFilesAt(claudeExe(CFG.claude), job.sessionId, job.restoreAt, job.cwd);
      log('job', job.id, r.ok ? 'put files back to message' : 'could not put files back:', job.restoreAt, r.ok ? '' : r.detail);
      await send({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
    }
    if (job.newSession && job.fork?.restoreFiles) {
      const r = await restoreFilesAt(claudeExe(CFG.claude), job.fork.from, job.fork.user, job.cwd);
      log('job', job.id, r.ok ? 'put files back to message' : 'could not put files back:', job.fork.user, r.ok ? '' : r.detail);
      await send({ type: 'chatlens_files_restored', ok: r.ok, detail: r.detail, undo: r.undo });
    }
    if (job.newSession && job.fork?.copy) {
      const r = await seedFork({ from: job.fork.from, at: job.fork.at, sessionId: job.sessionId });
      if (!r.ok) return fail(`Could not copy the history for the new chat: ${r.detail}`);
    }
    // Your message and your answers to cards go in on stdin, which stays open after the reply while background work runs.
    const proc = spawn(claudeExe(CFG.claude), [...cliArgs(job, extraDirs, true), '--replay-user-messages', ...promptArgs(job)], { cwd: job.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: CHECKPOINT_ENV });
    cli = new LiveCli({ sessionId: job.sessionId, proc, key, model: job.model, dirs: extraDirs, log: (t) => log(t) });
  }
  log('job', job.id, reused ? 'continuing in the running process of session' : job.newSession ? (job.fork ? `branching ${job.fork.from} at ${job.fork.at} as` : 'starting new session') : 'continuing session', job.sessionId, 'in', job.cwd, images.length ? `with ${images.length} picture(s)` : '');
  // Forward output in small batches of whole lines.
  let pending = '', timer = null;
  const flush = () => {
    timer = null;
    if (!pending) return;
    const chunk = pending; pending = '';
    post(Buffer.from(chunk));
  };
  // Anything that needs your OK (a tool, a question, a plan) goes to ChatLens as a card; the answer
  // comes back with the jobs poll and is written to Claude Code's stdin.
  // (output still in the batch goes first, so a card comes after the text before it)
  const asks = promptSession(job, { emit: (o) => { clearTimeout(timer); flush(); return send(o); }, write: (t) => cli.write(t) });
  jobsRunning.set(job.id, { kill: () => cli.interrupt() });
  const finish = (code, stderr) => {
    clearTimeout(timer); flush();
    jobsRunning.delete(job.id);
    log('job', job.id, 'finished, code', code);
    // A chat started from ChatLens: add it to the desktop app's sidebar too.
    const add = job.newSession && job.addToDesktop && code === 0 ? addToDesktopApp(job.sessionId).then((r) => log('job', job.id, r.ok ? 'added the new chat to the desktop app' : 'could not add it to the desktop app: ' + r.detail)) : Promise.resolve();
    add.finally(() => send({ type: 'chatlens_exit', code, stderr }));
  };
  cli.attach({ jobId: job.id, asks,
    onLine: (o) => { pending += JSON.stringify(o) + '\n'; if (!timer) timer = setTimeout(flush, 120); },
    onReplyDone: () => finish(0, ''), onExit: (code, stderr) => finish(code, stderr) });
  if (reused) cli.setModel(job.model);
  cli.send(job.prompt, images);
}

// ---- HTTPS channel: the same requests, as calls to ChatLens's /agent API ----
class HttpChannel {
  constructor() { this.closed = false; }
  async request(header, payload) {
    const q = new URLSearchParams();
    if (header.path != null) q.set('path', header.path);
    if (header.offset != null) q.set('offset', String(header.offset));
    if (header.job != null) q.set('job', header.job);
    const body = header.op === 'stamp' ? Buffer.from(JSON.stringify(header.data || {})) : (payload || Buffer.alloc(0));
    let res;
    try {
      res = await fetch(`${CFG.server}/agent/${header.op}?${q}`, {
        method: 'POST', headers: { Authorization: `Bearer ${CFG.token}`, 'Content-Type': 'application/octet-stream' }, body,
        signal: AbortSignal.timeout(header.op === 'append' || header.op === 'put' ? 120000 : 30000),
      });
    } catch (e) { throw new Error(`cannot reach ${CFG.server}: ${e.cause?.code || e.message}`); }
    if (res.status === 401) { const e = new Error('This PC was removed from ChatLens (its access key is no longer valid).'); e.fatal = true; throw e; }
    if (!res.ok) throw new Error(`${header.op}: HTTP ${res.status}`);
    return res.json();
  }
  close() { this.closed = true; }
}

async function readRange(full, start, end) {
  const fh = await fsp.open(full, 'r');
  try {
    const buf = Buffer.allocUnsafe(end - start);
    const { bytesRead } = await fh.read(buf, 0, end - start, start);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

// ---- one session of syncing over a live channel ----
async function runSession() {
  const ch = CFG.server ? new HttpChannel() : new Channel();
  const hello = await ch.request({ op: 'hello' });
  const remote = new Map(Object.entries(hello.files)); // rel -> size
  const sent = new Map(); // rel -> mtimeMs last pushed (side files)
  let desktopHash = '';
  // the agent version the server offers (over HTTPS): which files it is made of
  const offered = hello.agent?.files ? Object.keys(hello.agent.files) : null;
  log(`connected to ${CFG.server || CFG.host}; remote has ${remote.size} files${offered && updater.enabled ? `; agent version ${updater.mine(offered)}, server offers ${hello.agent.version}` : ''}`);
  updater.connected();
  let lastStamp = 0, lastLive = '', lastLiveAt = 0;

  for (;;) {
    if (fs.existsSync(STOP)) { ch.close(); return 'stop'; }
    const t0 = Date.now();
    const local = await scan();
    let bytes = 0, files = 0;

    for (const [rel, f] of local) {
      const rsize = remote.get(rel);
      if (f.kind === 'log') {
        if (rsize === f.size) continue;
        if (rsize !== undefined && rsize < f.size) {
          // append only the new bytes, in chunks
          let off = rsize;
          while (off < f.size) {
            const data = await readRange(f.full, off, Math.min(f.size, off + CFG.chunk));
            if (!data.length) break;
            const r = await ch.request({ op: 'append', path: rel, offset: off }, data);
            if (!r.ok) { log('append refused', rel, r.error || '', 'remote size', r.size); remote.set(rel, r.size ?? 0); off = -1; break; }
            off = r.size; bytes += data.length;
          }
          if (off >= 0) { remote.set(rel, off); files++; }
          continue;
        }
        // new on the server, or the local file shrank (rewritten): send it whole
      } else if (rsize === f.size && (sent.get(rel) ?? 0) >= f.mtimeMs) continue;
      else if (rsize === f.size && !sent.has(rel)) { sent.set(rel, f.mtimeMs); continue; } // first pass: same size = same file
      if (f.size > 64 * 1024 * 1024) {
        // big new transcript: stream it as appends from 0 instead of one put
        await ch.request({ op: 'put', path: rel }, Buffer.alloc(0));
        remote.set(rel, 0);
        let off = 0;
        while (off < f.size) {
          const data = await readRange(f.full, off, Math.min(f.size, off + CFG.chunk));
          if (!data.length) break;
          const r = await ch.request({ op: 'append', path: rel, offset: off }, data);
          if (!r.ok) throw new Error(`append failed for ${rel}: ${r.error}`);
          off = r.size; bytes += data.length;
        }
        remote.set(rel, off);
      } else {
        const data = await fsp.readFile(f.full);
        const r = await ch.request({ op: 'put', path: rel }, data);
        if (!r.ok) { log('put failed', rel, r.error); continue; }
        remote.set(rel, data.length); bytes += data.length;
      }
      sent.set(rel, f.mtimeMs); files++;
    }

    // mirror deletions (only inside projects/)
    for (const rel of [...remote.keys()]) {
      if (rel.startsWith('projects/') && !local.has(rel)) {
        // side files over the size cap are skipped, not deleted
        await ch.request({ op: 'delete', path: rel });
        remote.delete(rel); files++;
      }
    }

    const desk = await desktopIndex();
    const h = crypto.createHash('sha1').update(desk).digest('hex');
    if (h !== desktopHash) {
      const r = await ch.request({ op: 'put', path: 'desktop.json' }, desk);
      if (r.ok) { desktopHash = h; bytes += desk.length; files++; }
    }

    // Live sessions: resend when they change, and every 20 s so the server can tell the PC is up.
    const live = await liveSessions();
    sweepForDesktop(live);
    const liveKey = JSON.stringify(live);
    if (liveKey !== lastLive || Date.now() - lastLiveAt > 20000) {
      const r = await ch.request({ op: 'put', path: 'live.json' }, Buffer.from(JSON.stringify({ at: new Date().toISOString(), from: CFG.name, sessions: live })));
      if (r.ok) { lastLive = liveKey; lastLiveAt = Date.now(); }
    }

    // Jobs from the web UI: continue a chat here, in its own session.
    if (!ONCE) {
      const jr = await ch.request({ op: 'jobs' });
      for (const id of jr.stops || []) { const p = jobsRunning.get(id); if (p) { log('job', id, 'stop requested'); p.kill(); } }
      for (const a of jr.answers || []) {
        // a message sent into a running reply comes the same way as your answers to cards
        if (a.decision?.steer) {
          if (!steerJob(a.job, String(a.decision.steer.prompt || ''))) {
            log('job', a.job, 'reply already over; the message goes back to the queue');
            ch.request({ op: 'event', job: a.job }, Buffer.from(JSON.stringify({ type: 'chatlens_steer_failed' }) + '\n')).catch(() => {});
          }
          continue;
        }
        if (!answerPrompt(a.job, a.id, a.decision)) log('job', a.job, 'answer for a request that is no longer open:', a.id);
      }
      for (const job of jr.jobs || []) {
        jobsActive.add(job.id);
        runJob(ch, job).catch((e) => log('job', job.id, 'crashed:', e.message)).finally(() => jobsActive.delete(job.id));
      }
      // A newer agent on the server: take it once nothing has run here for a while (no job, no Claude process of ours).
      const idle = !jobsRunning.size && !jobsActive.size && !anyLiveCli();
      if (jr.agent && await updater.tick(jr.agent, idle)) { ch.close(); return 'restart'; }
    }

    if (files || Date.now() - lastStamp > 60000) {
      await ch.request({ op: 'stamp', data: { at: new Date().toISOString(), from: CFG.name, files: local.size, changed: files, bytes } });
      lastStamp = Date.now();
    }
    if (files > 1 || bytes > 1e6) log(`pushed ${files} files, ${(bytes / 1e6).toFixed(2)} MB in ${Date.now() - t0} ms`);
    if (ONCE) { ch.close(); return; }
    const busy = jobsRunning.size || live.some((s) => s.status === 'busy');
    await new Promise((r) => setTimeout(r, busy ? CFG.busyIntervalMs : CFG.intervalMs));
  }
}

async function main() {
  // attached files older than a week
  for (const d of await fsp.readdir(path.join(STATE_DIR, 'uploads')).catch(() => [])) {
    const full = path.join(STATE_DIR, 'uploads', d);
    try { if (Date.now() - fs.statSync(full).mtimeMs > 7 * 24 * 3600e3) fs.rmSync(full, { recursive: true, force: true }); } catch { /* */ }
  }
  if (!CFG.host && !(CFG.server && CFG.token)) { log('No server configured: pair this PC from ChatLens (Settings > PCs), or set "host" in', path.join(STATE_DIR, 'config.json')); process.exitCode = 2; return; }
  await waitForPredecessor(); // restarted after an update, without the launcher: let the old agent finish exiting
  if (!takeLock()) { log('another sync agent is running; exiting'); process.exitCode = 4; return; }
  fs.rmSync(STOP, { force: true }); // a stop request meant for an agent that is gone
  let restart = updater.onStart(); // an update the last run could not finish is undone here
  let backoff = 5000;
  while (!restart) {
    try {
      const r = await runSession();
      if (ONCE) break;
      if (r === 'restart') { restart = true; break; }
      if (r === 'stop') { await stopForInstaller(); break; }
    } catch (e) {
      log('sync error:', e.message);
      if (e.fatal) { process.exitCode = 3; break; } // removed in Settings: stop for good
      if (ONCE) process.exitCode = 1;
      if (ONCE) break;
      for (let t = 0; t < backoff && !fs.existsSync(STOP); t += 500) await new Promise((r) => setTimeout(r, 500));
      backoff = Math.min(backoff * 2, 300000);
      continue;
    }
    backoff = 5000;
  }
  try { if (Number(fs.readFileSync(LOCK, 'utf8')) === process.pid) fs.unlinkSync(LOCK); } catch { /* */ }
  if (restart) {
    // Under the Startup launcher, exiting is enough: it starts the new agent straight away.
    if (restartPlan() === 'spawn') spawnReplacement();
    log('restarting with the new agent');
    process.exitCode = EXIT_RESTART;
  }
}

// The installer is replacing this agent (re-pairing): stop what runs here and exit for good.
async function stopForInstaller() {
  log('stop requested (the agent is being reinstalled)');
  for (const [id, p] of jobsRunning) { log('job', id, 'stopped: the agent is being reinstalled'); try { p.kill(); } catch { /* */ } }
  await stopAllCli('the agent is being reinstalled');
  fs.rmSync(STOP, { force: true });
  process.exitCode = EXIT_STOPPED;
}

// Anything unexpected: write it to the log and exit; the launcher starts us again.
process.on('uncaughtException', (e) => { log('crashed:', e?.stack || e); process.exit(1); });
process.on('unhandledRejection', (e) => { log('crashed (unhandled promise):', e?.stack || e); process.exit(1); });
main().then(() => process.exit(process.exitCode || 0));
