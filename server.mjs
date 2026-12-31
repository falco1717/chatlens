// ChatLens: local web UI over every Claude chat on this computer, with a Claude
// agent that can search and read them. Binds to 127.0.0.1 unless hosted (see lib/auth.mjs for sign-in).
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ChatIndex, renderForModel, deadBranches, editedPrompts, resumable } from './lib/indexer.mjs';
import { buildChatTools, runTurn, forkChat, messageHandler, testClaudeLogin, suggestReply, onRateLimit, MODELS } from './lib/agent.mjs';
import { runOnPc, answerOnPc, steerOnPc, liveSessions as localLive, cleanBridge } from './lib/pcrun.mjs';
import { DESKTOP_WORK } from './lib/livecli.mjs';
import { pickLive, liveOf, desktopBehind } from './lib/live.mjs';
import { PcRegistry } from './lib/pcs.mjs';
import { sessionRules } from './lib/prompts.mjs';
import { Uploads, attachmentNote, MAX_FILE, MAX_PART, MAX_JOB } from './lib/uploads.mjs';
import { withStills } from './lib/video.mjs';
import { Pictures, mayHavePictures } from './lib/pics.mjs';
import { SidebarState, decorateRows, handleSidebar, retryTitles } from './lib/sidebar.mjs';
import { PushService, handlePush } from './lib/push.mjs';
import { Auth, authMode, unknownHostPage } from './lib/auth.mjs';
import { DownloadLinks } from './lib/downloads.mjs';
import { ProjectStore, handleProjects } from './lib/projects.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.CHATLENS_PORT || 4477);
// Locally: loopback only. In the container: 0.0.0.0, with its own sign-in or behind a login proxy.
const HOST = process.env.CHATLENS_HOST || '127.0.0.1';
const HOSTED = process.env.CHATLENS_HOSTED === '1';
// Shown in messages; the PC's own name comes from its sync agent.
const SERVER_NAME = process.env.CHATLENS_SERVER_NAME || (HOSTED ? 'the server' : os.hostname());
// The public address (https://chatlens.example.com) and/or a list of host names this server answers to.
const PUBLIC_URL = (process.env.CHATLENS_PUBLIC_URL || '').trim();
let publicHost = '';
try { if (PUBLIC_URL) publicHost = new URL(PUBLIC_URL).host.toLowerCase(); } catch { console.warn(`CHATLENS_PUBLIC_URL "${PUBLIC_URL}" is not a full URL like https://chatlens.example.com`); }
// Docker publishes the port on the host as CHATLENS_HOST_PORT: http://127.0.0.1:<that port> works too.
const HOST_PORT = Number(process.env.CHATLENS_HOST_PORT) || null;
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, publicHost,
  ...(HOST_PORT ? [`127.0.0.1:${HOST_PORT}`, `localhost:${HOST_PORT}`] : []),
  ...(process.env.CHATLENS_ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)].filter(Boolean));
// The address to give out in commands and links: CHATLENS_PUBLIC_URL when set, else the one this request came to.
function originOf(req) {
  if (publicHost) return PUBLIC_URL.replace(/\/+$/, '');
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim().toLowerCase();
  return `${proto === 'https' ? 'https' : 'http'}://${req.headers.host}`;
}
const WORKSPACE = process.env.CHATLENS_WORKSPACE || path.join(ROOT, 'workspace');
const DATA = process.env.CHATLENS_DATA_DIR || path.join(ROOT, 'data');
const CONV_FILE = path.join(DATA, 'conversations.json');
const pictures = new Pictures(path.join(DATA, 'pictures'), (job) => pcJob(job)); // pictures Claude made on a PC
const uploads = new Uploads(path.join(DATA, 'uploads'), { keepVideos: !HOSTED });
const downloadLinks = new DownloadLinks(DATA);
// The data folders are made on first start; a bind-mounted folder must belong to the container's user.
try {
  for (const d of [WORKSPACE, DATA, ...(HOSTED ? [os.homedir()] : [])]) fs.mkdirSync(d, { recursive: true });
  fs.accessSync(DATA, fs.constants.W_OK);
} catch (e) {
  const uid = process.getuid?.() ?? '';
  console.error(`ChatLens cannot write its data folder (${e.code || e.message}: ${e.path || DATA}).`);
  if (HOSTED && uid !== '') console.error(`The folder mounted at /data must belong to uid ${uid}. On the Docker host run:  sudo chown -R ${uid}:${process.getgid?.()} ./chatlens-data   (or set CHATLENS_UID/CHATLENS_GID in .env to your own ids)`);
  process.exit(1);
}
const AUTH = authMode({ hosted: HOSTED, host: HOST });
const auth = new Auth({ dataDir: DATA, mode: AUTH, publicUrl: PUBLIC_URL || null });
if (AUTH === 'none' && !/^(127\.|::1$|localhost$)/.test(HOST)) console.warn(`WARNING: CHATLENS_AUTH=none while listening on ${HOST}: anyone who can reach port ${PORT} can read every chat. Use builtin or proxy.`);

// Claude Code stores a cwd's sessions under the path with every non-alphanumeric char -> '-'.
const encodeProject = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
// Hosted: one data folder per attached PC (the SSH-synced one plus any paired over HTTPS).
const pcs = HOSTED ? new PcRegistry({ dataDir: DATA, legacySyncDir: path.dirname(process.env.CHATLENS_PROJECTS_DIR || '/data/sync/projects'), bridgeDir: process.env.CHATLENS_BRIDGE_DIR || path.join(DATA, 'bridge') }) : null;
const liveSessions = () => (pcs ? pcs.live() : localLive());
const pcNameOf = (id) => (pcs ? pcs.pcName(id) : os.hostname());
const index = new ChatIndex({ excludeProjectDirs: [encodeProject(WORKSPACE)], roots: pcs ? () => pcs.roots() : null });
// A PC sent a chat the server didn't have yet (a new chat, or a newly added PC): list it within a second.
if (pcs) pcs.onNewChat = () => index.changed();
const mcp = buildChatTools(index);
index.ensureFresh(true).then(() => { const n = index.sessions().length; console.log(`indexed ${n} chat${n === 1 ? '' : 's'}`); });

// ---------- ChatLens's own reply settings, per chat ----------
// Model, effort and permissions chosen in ChatLens's reply box. Kept apart from the
// desktop app's: a chat's mode there (auto, ask, ...) never sets ChatLens's, and a mode
// picked here is passed to that one turn only. New chats here start in Bypass permissions.
const PREFS_FILE = path.join(DATA, 'chat-settings.json');
// The desktop app's modes: default = Manual, dontAsk = Don't ask.
const PERMS = /^(bypassPermissions|auto|acceptEdits|plan|default|dontAsk)$/;
const EFFORTS = /^(low|medium|high|xhigh|max|ultracode)$/;
let chatPrefs = {};
try { chatPrefs = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')) || {}; } catch { chatPrefs = {}; }
// ChatLens's old Read only setting was saved as "default": it opens as Manual now.

// ---------- context window per model (Claude Code reports it at the end of each turn) ----------
const WINDOWS_FILE = path.join(DATA, 'model-windows.json');
let modelWindows = {};
try { modelWindows = JSON.parse(fs.readFileSync(WINDOWS_FILE, 'utf8')) || {}; } catch { modelWindows = {}; }
function noteWindows(modelUsage) {
  let changed = false;
  for (const [id, u] of Object.entries(modelUsage || {})) {
    const w = Number(u?.contextWindow);
    for (const k of [id, u?.canonicalModel]) if (k && w > 0 && modelWindows[k] !== w) { modelWindows[k] = w; changed = true; }
  }
  if (changed) fs.writeFile(WINDOWS_FILE, JSON.stringify(modelWindows), () => {});
}
// Until a turn reports it: older models have 200k, current ones 1M.
const windowFor = (model) => modelWindows[model] || modelWindows[String(model).replace(/\[.*\]$/, '')]
  || (/\[1m\]$/.test(model || '') ? 1e6 : /(haiku-4-5|opus-4-1|opus-4-0|sonnet-4-5|sonnet-4-0|claude-3)/.test(model || '') ? 2e5 : 1e6);
// How full the chat's context is: the latest reply's input (with cache) against the model's window.
function contextInfo(s) {
  const c = s?.ctx;
  if (!c) return null;
  const window = windowFor(c.model);
  return { used: c.used, base: s.ctx0 && s.ctx0 <= c.used ? s.ctx0 : null, model: c.model, window, compact_at: Math.max(0, window - 33000), compacted: c.compacted || undefined, at: c.ts || null };
}
function savePrefs() {
  const tmp = PREFS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(chatPrefs, null, 1));
  fs.renameSync(tmp, PREFS_FILE);
}

// ---------- chapters you pinned, renamed or hid, per chat ----------
// The desktop app keeps these in its own browser storage, not in the transcript; ChatLens keeps
// them here so every device sees the same chapters. { pins: [{ uuid, title }], renames: { id: title }, hidden: [id] }
const CHAPTERS_FILE = path.join(DATA, 'chapters.json');
let chapterEdits = {};
try { chapterEdits = JSON.parse(fs.readFileSync(CHAPTERS_FILE, 'utf8')) || {}; } catch { chapterEdits = {}; }
const chapterTitle = (t) => String(t || '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim().slice(0, 200);
function cleanChapterEdits(b) {
  const id = (x) => typeof x === 'string' && /^[\w-]{1,80}$/.test(x);
  const pins = (Array.isArray(b?.pins) ? b.pins : []).filter((x) => UUID.test(x?.uuid || '')).slice(0, 500).map((x) => ({ uuid: x.uuid, title: chapterTitle(x.title) || 'Chapter' }));
  const renames = {};
  for (const [k, v] of Object.entries(b?.renames || {}).slice(0, 1000)) if (id(k) && chapterTitle(v)) renames[k] = chapterTitle(v);
  const hidden = [...new Set((Array.isArray(b?.hidden) ? b.hidden : []).filter(id))].slice(0, 1000);
  return { pins, renames, hidden };
}
function saveChapterEdits() {
  const tmp = CHAPTERS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(chapterEdits));
  fs.renameSync(tmp, CHAPTERS_FILE);
}

// ---------- plan usage (5-hour and weekly limits) ----------
// The latest numbers Claude Code reported, from replies run on the PC or ChatLens's own Claude calls.
const USAGE_FILE = path.join(DATA, 'usage.json');
let usage = null;
try { usage = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')); } catch { usage = null; }
function noteUsage(info) {
  const w = info?.unifiedWindows;
  if (!w || (!w.five_hour && !w.seven_day)) return;
  const pick = (x) => (x ? { utilization: Number(x.utilization) || 0, resetsAt: Number(x.resetsAt) || null, status: x.status || null } : null);
  usage = { five_hour: pick(w.five_hour), seven_day: pick(w.seven_day), extra: usage?.extra || [], status: info.status || null, fast: usage?.fast, at: new Date().toISOString() };
  fs.writeFile(USAGE_FILE, JSON.stringify(usage), () => {});
}
onRateLimit(noteUsage);
// Whether Fast mode can run on the PC's Claude login, from the last run that asked for it.
function noteFast(o) {
  if (!o?.fast_mode_state) return;
  usage = { ...(usage || {}), fast: { state: o.fast_mode_state, reason: o.fast_mode_disabled_reason || null, at: new Date().toISOString() } };
  fs.writeFile(USAGE_FILE, JSON.stringify(usage), () => {});
}
// Live numbers straight from Claude Code's /usage on the PC (what the desktop app shows).
function parseUsageText(text) {
  const row = (re) => { const m = re.exec(text); return m ? { utilization: Number(m[1]) / 100, resetsLabel: m[2].trim() } : null; };
  const five = row(/^Current session: (\d+)% used · resets (.+?)(?: \([^)]*\))?\s*$/m);
  const week = row(/^Current week \(all models\): (\d+)% used · resets (.+?)(?: \([^)]*\))?\s*$/m);
  const extra = [...text.matchAll(/^Current week \(([^)]+)\): (\d+)% used · resets (.+?)(?: \([^)]*\))?\s*$/gm)]
    .filter((m) => m[1] !== 'all models').map((m) => ({ name: m[1], utilization: Number(m[2]) / 100, resetsLabel: m[3].trim() }));
  return five || week ? { five_hour: five, seven_day: week, extra, at: new Date().toISOString(), live: true } : null;
}
// The PC asked about things that aren't one chat's (Claude Code's model list, plan usage): the SSH-synced
// PC, or else the PC that synced last (a server with only PCs added from Settings has no 'default').
function mainPc() {
  if (!pcs) return 'default';
  const list = pcs.list();
  const synced = list.filter((p) => p.lastSync).sort((a, b) => b.lastSync.localeCompare(a.lastSync));
  return list.some((p) => p.id === 'default') ? 'default' : synced[0]?.id || list[0]?.id || 'default';
}
// A small job on the PC (usage, /btw, /memory, undo); resolves with its result line.
async function pcJob(job) {
  let got = null;
  await runOnPc({ id: crypto.randomUUID(), ...job }, { onLine: (o) => { if (o.type === 'chatlens_job_result') got = o; }, onStatus: () => {} });
  return got || { ok: false, detail: 'The PC did not answer.' };
}
// ---------- the models Claude Code offers (its own list, so new models show up without a ChatLens update) ----------
const CATALOG_FILE = path.join(DATA, 'models.json');
let catalog = null; // { models: [...], version, at }
try { catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8')); } catch { catalog = null; }
const MODEL_ID = /^[\w.\-[\]]{1,80}$/;
// Only the fields the model menu uses, checked (the list may come from a paired PC).
function cleanModel(m) {
  if (!m || !MODEL_ID.test(m.value || '') || !MODEL_ID.test(m.resolvedModel || m.value)) return null;
  const str = (v) => (typeof v === 'string' ? v.slice(0, 200) : undefined);
  return { value: m.value, resolvedModel: m.resolvedModel || m.value, displayName: str(m.displayName) || m.value, description: str(m.description),
    supportsEffort: m.supportsEffort === true, supportedEffortLevels: Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((x) => /^[a-z]{1,12}$/.test(x)) : [],
    supportsFastMode: m.supportsFastMode === true, supportsAutoMode: m.supportsAutoMode === true };
}
let catalogFetch = null, catalogTried = 0;
function refreshCatalog() {
  if (catalogFetch) return catalogFetch;
  catalogTried = Date.now();
  catalogFetch = pcJob({ kind: 'models', pcId: mainPc() })
    .then((r) => {
      const models = r?.ok && Array.isArray(r.models) ? r.models.map(cleanModel).filter(Boolean) : [];
      if (!models.length) return console.log('Model list from Claude Code not available:', r?.detail || 'empty');
      catalog = { models, version: typeof r.claude_code_version === 'string' ? r.claude_code_version.slice(0, 40) : null, at: new Date().toISOString() };
      fs.writeFile(CATALOG_FILE, JSON.stringify(catalog), () => {});
    }, () => {})
    .finally(() => { catalogFetch = null; });
  return catalogFetch;
}
setTimeout(refreshCatalog, 3000).unref();
setInterval(refreshCatalog, 6 * 3600e3).unref();
// A reply started by a different Claude Code version than the list came from: ask again (at most every 10 minutes).
function noteClaudeVersion(v) {
  if (typeof v === 'string' && v && catalog?.version && v !== catalog.version && Date.now() - catalogTried > 600e3) refreshCatalog();
}
// The main models (Claude Code's aliases: opus, fable, sonnet, haiku...) for the assistant's picker; the built-in list until known.
function mainModels() {
  const seen = new Set(), out = [];
  for (const m of catalog?.models || []) if (m.value !== 'default' && !m.value.startsWith('claude-') && !seen.has(m.resolvedModel)) { seen.add(m.resolvedModel); out.push({ id: m.resolvedModel, label: m.displayName }); }
  return out.length ? out : MODELS;
}
const knownModel = (id) => typeof id === 'string' && MODEL_ID.test(id) && (MODELS.some((x) => x.id === id) || !!catalog?.models.some((m) => m.value === id || m.resolvedModel === id));
const gitCache = new Map(); // pc|folder|what -> { at, p } so the header and pane don't run git on every look
let usageFetch = null, usageFetchedAt = 0;
function refreshLiveUsage() {
  if (usageFetch || Date.now() - usageFetchedAt < 60e3) return;
  usageFetchedAt = Date.now();
  let got = null;
  usageFetch = pcJob({ kind: 'usage', pcId: mainPc() })
    .then((got) => {
      const u = got?.ok && parseUsageText(got.text || '');
      if (u) { usage = { ...u, plan: got.plan || null, fast: got.fast ? { ...got.fast, at: new Date().toISOString() } : usage?.fast }; fs.writeFile(USAGE_FILE, JSON.stringify(usage), () => {}); }
    }, () => {})
    .finally(() => { usageFetch = null; });
}

// ---------- conversation store ----------
let conversations = [];
try { conversations = JSON.parse(fs.readFileSync(CONV_FILE, 'utf8')); } catch { conversations = []; }
// Messages still queued from before a restart go in once the server is up.
setTimeout(() => { for (const c of conversations) if (c.queue?.length) startQueued(c); }, 15000);
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = CONV_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(conversations, null, 1));
    fs.renameSync(tmp, CONV_FILE);
  }, 300);
}
// ---------- Claude login (Settings → Claude account) ----------
// A token pasted in Settings is kept here (owner-only) and never sent back to a browser.
const AUTH_FILE = path.join(DATA, 'claude-auth.json');
function savedAuth() { try { return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch { return null; } }
const savedToken = () => savedAuth()?.token || null;
let loginCheck = null; // { ok, error, at } from the last test
function loginSource() {
  if (savedToken()) return 'saved';
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY) return 'env';
  const home = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || process.env.USERPROFILE || '', '.claude');
  if (fs.existsSync(path.join(home, '.credentials.json')) || !HOSTED) return 'local';
  return 'none';
}
// Claude Code's own advice for a missing login ("Not logged in · Please run /login") means nothing in a browser.
const isLoginError = (msg) => /Not logged in|run \/login|authentication_failed|invalid.*token|OAuth/i.test(String(msg || ''));
const LOGIN_HINT = 'Run "claude setup-token" on any computer with Claude Code and paste the token in Settings → Account → Claude account.';
const loginText = (msg) => (isLoginError(msg) ? `No working Claude login on ${SERVER_NAME}. ${LOGIN_HINT}` : msg);
// Background Claude calls (reply suggestions) are skipped while there is no login, and for 10 minutes after
// one fails for lack of one (or until a token is saved), so the log isn't filled with the same error.
let noLoginAt = 0;
function claudeReady() {
  if (loginSource() === 'none') return false;
  if (noLoginAt && Date.now() - noLoginAt < 600e3) return false;
  noLoginAt = 0;
  return true;
}

const forkIds = () => new Set(conversations.filter((c) => c.mode === 'fork').map((c) => c.sdkSessionId));
// Chats started from ChatLens's "New chat" (new Claude Code sessions on a PC).
const startedIds = () => new Set(conversations.filter((c) => c.mode === 'pc' && c.startedHere).map((c) => c.sessionId));
let lastFastRefresh = 0;

// Predicted replies for the reply box, one per chat ending (keyed by its last entry), made with Haiku.
const suggestions = new Map(); // key -> Promise<string|null>
function suggestionFor(s) {
  const msgs = s.messages;
  let k = msgs.length - 1;
  while (k >= 0 && (msgs[k].role === 'tool' || (msgs[k].role === 'user' && msgs[k].meta))) k--;
  const last = msgs[k];
  if (!last || last.role !== 'assistant' || !last.text || !claudeReady()) return Promise.resolve(null);
  const key = s.id + ':' + last.i;
  if (!suggestions.has(key)) {
    const transcript = renderForModel(s, { start: Math.max(0, k - 30), count: 31, includeTools: false, maxChars: 2500 }).slice(-9000);
    suggestions.set(key, suggestReply({ transcript, authToken: savedToken(), workspace: WORKSPACE })
      .catch((e) => {
        suggestions.delete(key);
        if (isLoginError(e.message)) {
          if (!noLoginAt) console.log(`Reply suggestions are off until ChatLens has a working Claude login (Settings → Account → Claude account).`);
          noLoginAt = Date.now();
        } else console.error('suggestion failed:', e.message);
        return null;
      }));
    if (suggestions.size > 300) suggestions.delete(suggestions.keys().next().value);
  }
  return suggestions.get(key);
}

// Restarting the desktop app on a PC so its open chats re-read their transcripts
// (it doesn't notice turns ChatLens added). One at a time per PC; the page polls the state.
const refreshes = new Map(); // pcId -> { state: waiting|done|failed, detail, at }
const refreshAborts = new Map(); // pcId -> AbortController of the waiting one
function refreshDesktop(pcId, why, stopWork = false) {
  const cur = refreshes.get(pcId);
  if (cur?.state === 'waiting') {
    if (!stopWork) return cur;
    refreshAborts.get(pcId)?.abort(); // it was waiting for background work: start over, without that wait
  }
  const st = { state: 'waiting', detail: 'Asking the PC…', at: new Date().toISOString(), why };
  refreshes.set(pcId, st);
  const ac = new AbortController();
  refreshAborts.set(pcId, ac);
  runOnPc({ id: crypto.randomUUID(), kind: 'refresh-desktop', pcId, stopWork: stopWork || undefined }, {
    signal: ac.signal,
    onLine: (o) => { if (o.type === 'chatlens_refresh') Object.assign(st, { state: o.state, detail: o.detail, work: !!o.work, at: new Date().toISOString() }); },
    onStatus: (text) => { if (st.state === 'waiting') st.detail = text; },
  }).then(() => { if (st.state === 'waiting') Object.assign(st, { state: 'failed', detail: 'The PC did not say whether it worked.' }); },
    (e) => Object.assign(st, { state: 'failed', detail: ac.signal.aborted ? 'Cancelled.' : String(e.message || e), at: new Date().toISOString() }))
    .finally(() => { if (refreshAborts.get(pcId) === ac) refreshAborts.delete(pcId); });
  return st;
}

// ---------- turns ----------
// Every Claude turn runs independently of any HTTP connection and keeps an
// event log. Browsers attach to it (and re-attach after a dropped connection,
// a locked phone screen, a reload) and get every event from where they left off.
const turns = new Map(); // conversation id -> { events, done, subs, abort, doneAt }
const isRunning = (id) => { const t = turns.get(id); return !!t && !t.done; };
const starting = new Set(); // conversations whose next queued message is being started
let turnSeq = 0;
function pushEvent(t, event, data) {
  const e = { seq: t.events.length, event, data };
  t.events.push(e);
  for (const fn of t.subs) fn(e);
  if (event === 'end') { t.done = true; t.doneAt = Date.now(); }
}
setInterval(() => { // forget finished turns after 15 minutes
  for (const [id, t] of turns) if (t.done && Date.now() - t.doneAt > 15 * 60e3) turns.delete(id);
  cleanBridge().catch(() => {});
  uploads.clean().catch(() => {});
}, 60e3).unref();

// ---------- sidebar state (pins, archive, unread, sections, renames) ----------
const sidebar = new SidebarState(DATA);
// What replies run from here say about a chat: running, waiting on a permission card, failed.
function turnFacts() {
  const out = new Map();
  for (const c of conversations) {
    if (c.mode !== 'pc' || !c.sessionId) continue;
    const t = turns.get(c.id);
    const f = out.get(c.sessionId) || {};
    if (t && !t.done) { f.running = true; if (t.prompts?.size) f.prompts = [...t.prompts.values()]; }
    const last = c.messages?.at(-1);
    if (last?.role === 'assistant' && last.error && last.error !== 'Stopped.' && !(t && !t.done)) { f.error = last.error; f.errorAt = c.updated; }
    out.set(c.sessionId, f);
  }
  return out;
}
const sidebarCtx = {
  state: sidebar, index, json, readBody, pcJob, liveSessions: () => liveSessions(),
  // A name given here, until the desktop app names the chat again after it.
  titleOf: (s) => { const t = sidebar.s.titles[s.id], d = s.desktop; return t?.title && (!d?.title || !d.titleAt || Date.parse(t.at) >= d.titleAt) ? t.title : s.title; },
};

// ---------- projects: folders on a PC, with their chats and git repository ----------
const projectsCtx = {
  store: new ProjectStore(DATA), index, json, readBody, pcJob,
  // A PC that hasn't synced for two minutes is off or disconnected: say so at once instead of waiting for it.
  pcs: () => (pcs ? pcs.list().map((x) => ({ id: x.id, name: x.name, online: !!x.lastSync && Date.now() - new Date(x.lastSync).getTime() < 150000 })) : [{ id: 'local', name: os.hostname(), online: true }]),
  running: () => new Set([...turnFacts()].filter(([, f]) => f.running).map(([id]) => id)),
};

// ---------- phone and app notifications (Web Push) ----------
// When Claude last replied in a chat (null: not yet); undefined for a session that isn't a chat ChatLens has.
function replyAt(sid) {
  const s = index.get(sid);
  if (!s) return undefined;
  for (let k = s.messages.length - 1; k >= 0; k--) { const m = s.messages[k]; if (m.role === 'assistant' && !m.sidechain && m.text) return m.ts || null; }
  return null;
}
// A notification names the chat as the sidebar does, and its folder for permission requests.
const push = new PushService({ dataDir: DATA, subject: process.env.CHATLENS_PUSH_SUBJECT, replyAt, describe: (sid) => {
  const s = index.get(sid);
  const f = String(s?.desktop?.folder || s?.cwd || '');
  const c = s ? null : conversations.find((x) => x.mode === 'pc' && x.sessionId === sid);
  return { title: s ? sidebarCtx.titleOf(s) : c?.title?.replace(/^⇢ /, '') || null, project: f && !/scratch-workspaces/i.test(f) ? f.split(/[\\/]/).filter(Boolean).pop() : null };
} });
// Watch the PC's live status so a reply finishing or Claude waiting is noticed with no page open.
let pushLooking = false;
setInterval(async () => {
  if (!push.devices.length) { push.prev = null; return; }
  if (pushLooking) return;
  pushLooking = true;
  try {
    const live = await liveSessions();
    if (live.stale) return;
    if (live.sessions.some((l) => !index.get(l.sessionId)) || [...push.stopped.keys()].some((sid) => !index.get(sid))) await index.ensureFresh(); // perhaps a chat that just started
    for (const sid of new Set([...live.sessions.filter((l) => l.status && l.status !== 'idle').map((l) => l.sessionId), ...push.stopped.keys()])) await index.refreshSession(sid).catch(() => {});
    push.tick(new Map([...pickLive(live.sessions).values()].map((l) => [l.sessionId, liveInfo(l)])));
  } catch (e) { console.error('push watch:', e.message); } finally { pushLooking = false; }
}, 4000).unref();

function attach(req, res, t, from) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (e) => { if (!res.writableEnded) res.write(`id: ${e.seq}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`); };
  for (const e of t.events.slice(from)) send(e);
  if (t.done) return res.end();
  const sub = (e) => { send(e); if (e.event === 'end') { cleanup(); res.end(); } };
  const keepalive = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 10000);
  const cleanup = () => { clearInterval(keepalive); t.subs.delete(sub); };
  t.subs.add(sub);
  req.on('close', cleanup);
}

// ---------- helpers ----------
// Pages compare this with the build they loaded and reload themselves after a deploy.
const BUILD = crypto.createHash('sha1').update(['index.html', 'app.js', 'composer.js', 'panes.js', 'settings.js', 'projects.js', 'style.css', 'sw.js'].map((f) => { try { return fs.readFileSync(path.join(ROOT, 'public', f)); } catch { return ''; } }).join('|')).digest('hex').slice(0, 12);
const MIME = { '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const STATIC = {
  '/': path.join(ROOT, 'public', 'index.html'),
  '/app.js': path.join(ROOT, 'public', 'app.js'),
  '/composer.js': path.join(ROOT, 'public', 'composer.js'),
  '/panes.js': path.join(ROOT, 'public', 'panes.js'),
  '/settings.js': path.join(ROOT, 'public', 'settings.js'),
  '/projects.js': path.join(ROOT, 'public', 'projects.js'),
  '/style.css': path.join(ROOT, 'public', 'style.css'),
  '/icon.svg': path.join(ROOT, 'public', 'icon.svg'),
  '/manifest.webmanifest': path.join(ROOT, 'public', 'manifest.webmanifest'),
  // The service worker (phone notifications); no-cache like the rest, so a deploy's new one is seen at once.
  '/sw.js': path.join(ROOT, 'public', 'sw.js'),
  '/icon-192.png': path.join(ROOT, 'public', 'icon-192.png'),
  '/icon-512.png': path.join(ROOT, 'public', 'icon-512.png'),
  '/icon-maskable-512.png': path.join(ROOT, 'public', 'icon-maskable-512.png'),
  '/badge-96.png': path.join(ROOT, 'public', 'badge-96.png'),
  '/vendor/marked.js': path.join(ROOT, 'node_modules', 'marked', 'lib', 'marked.umd.js'),
};

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function readRaw(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('file too large'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 2e6) throw new Error('body too large'); chunks.push(c); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}
// Task-list updates and chapter marks stay whole: the viewer replays them to draw
// the current plan and the chapter list.
const GIT_PUSH = /\bgit\b(?:\s+-{1,2}[\w.=-]+(?:\s+[^\s-][^\s]*)?)*\s+push\b/;
const PLAN_TOOLS = /^(mcp__ccd_turn__update_plan|TodoWrite|mcp__ccd_session__mark_chapter|MarkChapter)$/;
const clip = (s, n) => (s && s.length > n ? s.slice(0, n) : s);

// The viewer gets every entry, but long tool payloads are clipped; the full
// text is fetched per entry on demand.
function viewEntry(m) {
  const e = { i: m.i, role: m.role, ts: m.ts, sidechain: m.sidechain || undefined };
  if (viewEntry.dead?.has(m.uuid)) e.dead = true;
  if (m.role === 'assistant') {
    e.text = m.text; e.error = m.error || undefined;
    if (mayHavePictures(m.text)) e.pics = true; // the page asks which are there when it comes into view
    // Thinking: how long it took and its first line; the rest is fetched when opened.
    if (m.thought) e.think = { ms: m.thinkMs || 0, head: (m.thinking || '').trim().split('\n')[0].slice(0, 160), len: (m.thinking || '').length };
    if (m.tools.length) e.tools = m.tools.map((t, _k, _a, whole = PLAN_TOOLS.test(t.name)) => ({ id: t.id, name: t.name, input: whole ? t.input : clip(t.input, 400), more: (!whole && t.input.length > 400) || undefined, q: t.full || undefined, stat: t.stat, failed: t.failed || undefined, push: (/^(Bash|PowerShell)$/.test(t.name) && GIT_PUSH.test(t.input.replace(/\\n/g, '\n'))) || undefined }));
  } else if (m.role === 'tool') {
    e.text = clip(m.text, 400); e.more = m.text.length > 400 || undefined; e.isError = m.isError || undefined; e.toolUseId = m.toolUseId || undefined;
  } else if (m.role === 'user') {
    e.text = m.meta ? clip(m.text, 2000) : m.search; e.meta = m.meta || undefined; e.from = m.from || undefined;
    if (!m.meta && m.uuid) { e.uuid = m.uuid; e.parent = m.parent || undefined; }
    if (viewEntry.edited?.has(m.uuid)) e.edited = true;
    // From before a compaction: Claude Code can't rewind there, so Edit/Rewind/Fork copy the history instead.
    if (e.parent && viewEntry.reach && !viewEntry.reach.has(e.parent)) e.precompact = true;
    if (m.img) e.imgs = m.img.types.length;
  } else { e.text = m.text; if (m.compact) e.compact = m.compact; }
  return e;
}

// A picture attached to a message, read straight from the transcript line that holds it.
async function sendImage(res, sid, i, k) {
  const s = index.get(sid);
  const e = s?.messages[i];
  if (!e?.img || !s.file) { res.writeHead(404); return res.end(); }
  try {
    const fh = await fsp.open(s.file, 'r');
    const buf = Buffer.alloc(e.img.len);
    try { await fh.read(buf, 0, e.img.len, e.img.at); } finally { await fh.close(); }
    const o = JSON.parse(buf.toString('utf8'));
    const b = (Array.isArray(o.message?.content) ? o.message.content : []).filter((x) => x.type === 'image')[k];
    if (!b?.source?.data) throw new Error('no image');
    const type = /^image\/(png|jpeg|gif|webp)$/.test(b.source.media_type) ? b.source.media_type : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=604800, immutable', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' });
    return res.end(Buffer.from(b.source.data, 'base64'));
  } catch { res.writeHead(404); return res.end(); }
}

// What the desktop app's side panel shows for a chat: environment, background
// tasks, files it changed, connectors and pull requests.
const INTERNAL_MCP = /^(ccd_|chats$|visualize$|claude-artifacts$|claude-in-chrome$|mcp-registry$|scheduled-tasks$|terminal$|Claude_Browser$|Claude_Preview$|computer-use$|remote-devices$)/;
function chatDetails(s, live) {
  const d = s.desktop || {};
  const results = new Map();
  for (const m of s.messages) if (m.role === 'tool') results.set(m.toolUseId, m);
  const bg = [], files = new Map(), used = new Set();
  const recent = Date.now() - Date.parse(s.updated || 0) < 6 * 3600e3;
  // ChatLens's own process for the chat says exactly what still runs; with no process at all, nothing does.
  const liveBg = live === null ? [] : live?.bg || null;
  for (const m of s.messages) {
    if (m.role !== 'assistant') continue;
    m.tools.forEach((t, k) => {
      const mm = /^mcp__(.+?)__/.exec(t.name);
      if (mm && !INTERNAL_MCP.test(mm[1])) used.add(mm[1]);
      if (t.bg) {
        const r = results.get(t.id);
        bg.push({ id: t.id, kind: /^(Agent|Task)$/.test(t.name) ? 'agent' : 'command', label: t.desc || t.name, ts: m.ts, i: m.i,
          status: s.bgDone?.[t.id] || (r?.isError ? 'failed' : liveBg ? (liveBg.includes(t.id) ? 'running' : 'ended') : recent ? 'running' : 'ended') });
      }
      if (t.stat && !/[\\/]\.claude[\\/]/.test(t.stat.file)) {
        const f = files.get(t.stat.file) || { file: t.stat.file, add: 0, del: 0, refs: [], ts: null };
        f.add += t.stat.add || 0; f.del += t.stat.del || 0; f.ts = m.ts;
        f.refs.push({ sid: s.id, i: m.i, k, name: t.name });
        if (f.refs.length > 30) f.refs.shift();
        files.set(t.stat.file, f);
      }
    });
  }
  // Connectors: the chat's own MCP servers, the desktop app's connectors first; ones waiting for sign-in say so.
  const mcp = s.mcp || { on: [], auth: [], failed: [] };
  const conn = new Map((d.connectors || []).filter((c) => !INTERNAL_MCP.test(c.name)).map((c) => [c.id, { name: c.name, used: false, state: 'connected', remote: true }]));
  const nice = (u) => { const n = String(u).replace(/^claude_ai_/, '').replace(/^plugin:(?:[^:]+:)?/, '').replace(/[_]+/g, ' '); return n.charAt(0).toUpperCase() + n.slice(1); };
  const add = (u, state) => {
    if (INTERNAL_MCP.test(u) || /^[0-9a-f]{8}-/.test(u) || /^claude\.ai /.test(u)) return;
    const key = nice(u).toLowerCase();
    const c = [...conn.values()].find((x) => x.name.toLowerCase() === key);
    if (c) { if (state !== 'connected') c.state = state; return; }
    conn.set(u, { name: nice(u), used: false, state, remote: false });
  };
  for (const u of mcp.on) add(u, 'connected');
  for (const u of mcp.auth) add(u, 'auth');
  for (const u of mcp.failed) add(u, 'failed');
  for (const u of used) {
    const c = conn.get(u) || [...conn.values()].find((x) => x.name.toLowerCase() === nice(u).toLowerCase());
    if (c) c.used = true;
    else if (!INTERNAL_MCP.test(u) && !/^[0-9a-f]{8}-/.test(u)) conn.set(u, { name: nice(u), used: true, state: 'connected', remote: false });
  }
  const changed = chatChanges(s);
  // Servers: background commands still running that look like a dev or preview server.
  const servers = bg.filter((b) => b.kind === 'command' && b.status === 'running' && /\b(server|serve|dev|preview|vite|next|http\.server|uvicorn|flask|webpack|watch)\b/i.test(b.label));
  return {
    env: {
      pc: pcNameOf(s.pc || 'default'), folder: d.folder || s.cwd, cwd: s.cwd, name: d.envName || null,
      dirs: (d.dirs || []).filter((x) => x && x.toLowerCase() !== String(d.folder || s.cwd || '').toLowerCase()),
      branch: s.gitBranch && s.gitBranch !== 'HEAD' ? s.gitBranch : null, branches: d.branches || [],
      version: s.version || null, model: d.model || s.model || null, effort: d.effort || null, perm: d.perm || s.permissionMode || null,
      cost: s.costUSD ?? null, created: s.created, updated: s.updated, desktop: !!d.desktopId,
    },
    background: bg.reverse().slice(0, 40),
    outputs: [...files.values()].sort((a, b) => (b.ts || '').localeCompare(a.ts || '')).slice(0, 150),
    connectors: [...conn.values()].sort((a, b) => (a.remote - b.remote) || (a.remote ? 0 : a.name.localeCompare(b.name))),
    changes: { add: changed.add, del: changed.del, files: changed.files.length },
    servers, goal: s.goal || null,
    prs: d.prs || [],
    subagents: (s.subagents || []).map((a) => ({ id: a.agentId, description: a.description, type: a.agentType, entries: a.messages.length, created: a.created })).reverse(),
  };
}

// Every file edit in a chat and its subagents, oldest first, for the Changes view.
// Edits on a branch that a rewind or in-place edit left behind don't count.
const editKey = (f) => (/^[a-z]:/i.test(f) ? f.replace(/\//g, '\\').toLowerCase() : f);
function chatEdits(s) {
  const dead = deadBranches(s);
  const out = [];
  for (const a of [null, ...(s.subagents || [])]) {
    for (const m of a ? a.messages : s.messages) {
      if (m.role !== 'assistant' || (!a && dead?.has(m.uuid))) continue;
      m.tools.forEach((t, k) => { if (t.stat && !/[\\/]\.claude[\\/]/.test(t.stat.file)) out.push({ a, m, t, k }); });
    }
  }
  return out.sort((x, y) => (x.m.ts || '').localeCompare(y.m.ts || ''));
}
function chatChanges(s) {
  const files = new Map();
  for (const { t, m } of chatEdits(s)) {
    const key = editKey(t.stat.file);
    const f = files.get(key) || { key, file: t.stat.file, add: 0, del: 0, edits: 0, ts: m.ts };
    f.add += t.stat.add || 0; f.del += t.stat.del || 0; f.edits++; f.ts = m.ts;
    files.set(key, f);
  }
  const list = [...files.values()].sort((a, b) => a.key.localeCompare(b.key));
  return { cwd: s.cwd, files: list, add: list.reduce((n, f) => n + f.add, 0), del: list.reduce((n, f) => n + f.del, 0) };
}
// Long inputs are clipped in the index; read the whole ones back from the transcript.
async function fullToolInputs(file, ids) {
  const found = new Map();
  if (!file || !ids.size) return found;
  let rest = '';
  try {
    for await (const chunk of fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        if (!line.includes('"tool_use"') || ![...line.matchAll(/"id":"([^"]+)"/g)].some((x) => ids.has(x[1]))) continue;
        try {
          for (const b of JSON.parse(line).message?.content || []) if (b.type === 'tool_use' && ids.has(b.id)) found.set(b.id, JSON.stringify(b.input));
        } catch { /* half-written line */ }
      }
      if (found.size === ids.size) break;
    }
  } catch { /* transcript moved: keep the clipped inputs */ }
  return found;
}
// One pass over the transcripts per chat (not per file) for all the clipped edit inputs.
const fullInputCache = new WeakMap();
function fullEditInputs(s, edits) {
  let c = fullInputCache.get(s);
  if (c?.n === edits.length) return c.p;
  const clipped = new Map(); // transcript file -> tool ids
  for (const { a, t } of edits) {
    if (!/…\[truncated \d+ chars\]$/.test(t.input)) continue;
    const f = a ? path.join(s.file.slice(0, -'.jsonl'.length), 'subagents', `agent-${a.agentId}.jsonl`) : s.file;
    if (!clipped.has(f)) clipped.set(f, new Set());
    clipped.get(f).add(t.id);
  }
  c = { n: edits.length, p: (async () => {
    const full = new Map();
    for (const [f, ids] of clipped) for (const [id, inp] of await fullToolInputs(f, ids)) full.set(id, inp);
    return full;
  })() };
  fullInputCache.set(s, c);
  return c.p;
}
async function fileEdits(s, key) {
  const all = chatEdits(s);
  const full = await fullEditInputs(s, all);
  const edits = all.filter((x) => editKey(x.t.stat.file) === key);
  return {
    file: edits[0]?.t.stat.file || key,
    edits: edits.map(({ a, m, t, k }) => ({ i: m.i, k, name: t.name, ts: m.ts, sub: a?.agentId, sub_description: a?.description, add: t.stat.add || 0, del: t.stat.del || 0, input: full.get(t.id) || t.input })),
  };
}

// viewEntry marks entries an in-place edit or rewind replaced.
function withDead(s, fn) { viewEntry.dead = s ? deadBranches(s) : null; viewEntry.edited = s ? editedPrompts(s) : null; viewEntry.reach = s ? resumable(s) : null; try { return fn(); } finally { viewEntry.dead = viewEntry.edited = viewEntry.reach = null; } }
// "Forked from …" in a fork, and "Forked here" where other chats branched off this one.
function forkInfo(s) {
  let byUuid = null;
  const at = (x) => {
    if (!x.forkAt) return null;
    byUuid ||= new Map(s.messages.map((m) => [m.uuid, m.i]));
    for (let u = x.forkAt, guard = 0; u && guard < 1e5; u = s.links?.get(u), guard++) if (byUuid.has(u)) return byUuid.get(u);
    return null;
  };
  const parent = s.forkOf ? index.get(s.forkOf) : null;
  return {
    fork: s.forkOf ? { of: s.forkOf, title: parent?.title || null, start: s.forkStart ?? null } : null,
    forks: index.sessions().filter((x) => x.forkOf === s.id && x.id !== s.id).map((x) => ({ session_id: x.id, title: x.title, at: at(x) })).filter((x) => x.at != null),
  };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Commands Claude Code offers (from the start of each reply on the PC), for the reply box's / menu.
const COMMANDS_FILE = path.join(DATA, 'commands.json');
let commands = null;
try { commands = JSON.parse(fs.readFileSync(COMMANDS_FILE, 'utf8')); } catch { commands = null; }
// Interactive-only in Claude Code, or they don't run in a reply sent from here.
const NO_COMMANDS = new Set(['help', 'memory', 'status', 'btw', 'todos', 'config', 'mcp', 'agents', 'auto-mode-setup', 'color', 'heapdump', 'import', 'design-consent', 'design-revoke', 'list-agents', 'team-onboarding', 'output-style', 'login', 'logout', 'vim', 'terminal-setup', 'ide', 'permissions', 'hooks', 'resume', 'exit', 'theme', 'rewind', 'fast', 'focus', 'workflow-launch-exec']);
function noteCommands(init) {
  if (!Array.isArray(init?.slash_commands)) return;
  const list = init.slash_commands.filter((c) => typeof c === 'string' && !c.startsWith('__') && !NO_COMMANDS.has(c));
  if (JSON.stringify(list) === JSON.stringify(commands?.list)) return;
  commands = { list, at: new Date().toISOString() };
  fs.writeFile(COMMANDS_FILE, JSON.stringify(commands), () => {});
}

// A running chat as the page sees it: busy / idle / waiting (Claude Code shows a prompt and
// says what for, e.g. "approve Bash: npm test"), and a question Claude asked that has no answer yet.
function liveInfo(l) {
  const chat = l.status === 'idle' && !l.desktopIdle ? null : index.get(l.sessionId), s = l.status === 'idle' ? null : chat;
  return { desktop_work: l.desktopWork ? workLabels(index.get(l.sessionId), l.desktopWork) : undefined, desktop_behind: (chat && desktopBehind(l, lastMessageAt(chat))) || undefined, status: l.status, since: l.statusUpdatedAt, desktop: l.entrypoint === 'claude-desktop', waiting_for: l.status === 'waiting' ? l.waitingFor || null : undefined, asking: (s && openQuestion(s)) || undefined };
}
// What the background work with these tool calls is, as Claude described it.
function workLabels(s, ids) {
  const want = new Set(ids), out = [];
  for (let k = (s?.messages.length || 0) - 1; k >= 0 && want.size; k--) for (const t of s.messages[k].tools || []) if (want.delete(t.id)) out.push(t.desc || t.name);
  return [...out, ...[...want].map(() => 'Background work')];
}
const lastMessageAt = (s) => s?.messages.findLast((m) => m.ts && !m.sidechain)?.ts || null;
function openQuestion(s) {
  const answered = new Set();
  for (let k = s.messages.length - 1, n = 0; k >= 0 && n < 60; k--, n++) {
    const m = s.messages[k];
    if (m.role === 'tool') answered.add(m.toolUseId);
    else if (m.role === 'user' && !m.meta) return null; // you've written since
    else if (m.role === 'assistant') {
      const t = (m.tools || []).find((x) => x.name === 'AskUserQuestion' && !answered.has(x.id));
      if (t) return { id: t.id, text: String(t.full?.questions?.[0]?.question || '').slice(0, 300) };
    }
  }
  return null;
}

// ---------- routes ----------
const unknownHosts = new Set();
async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  // For Docker's healthcheck and proxies: says nothing but that the server is up.
  if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end('ok'); }
  // DNS-rebinding guard: only answer to our own host names.
  const host = (req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    if (!unknownHosts.has(host) && unknownHosts.size < 50) { unknownHosts.add(host); console.warn(`Refused a request for host "${host.slice(0, 100)}". If that is ChatLens's address, set CHATLENS_PUBLIC_URL (or CHATLENS_ALLOWED_HOSTS) and restart.`); }
    res.writeHead(421, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(unknownHostPage(host));
  }
  // Built-in sign-in: the login pages, and a refusal for anything else while signed out.
  if (await auth.gate(req, res, url, { json, readBody })) return;

  if (req.method === 'GET' && STATIC[p]) {
    const f = STATIC[p];
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'text/plain', 'Cache-Control': 'no-cache' });
    return fs.createReadStream(f).pipe(res);
  }
  // PC agents (paired from Settings): token-authenticated, open past the sign-in (or the login proxy).
  if (p.startsWith('/agent/')) {
    if (!pcs) return json(res, 404, { error: 'not a hosted ChatLens' });
    return pcs.handleAgent(req, res, url, { publicUrl: originOf(req) });
  }
  // Digital Asset Links for the Android app (its signing key's fingerprint), when the file is in the data folder.
  if (req.method === 'GET' && p === '/.well-known/assetlinks.json') {
    let links = null;
    try { links = JSON.parse(await fsp.readFile(path.join(DATA, 'assetlinks.json'), 'utf8')); } catch { /* none */ }
    if (!Array.isArray(links)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(links));
  }
  // The Android app's APK, when one has been built into the data folder: signed in, or with an
  // install link from Settings (open to anyone who has it, for 24 hours).
  let dl;
  if (req.method === 'GET' && (p === '/downloads/chatlens.apk' || (dl = p.match(/^\/downloads\/link\/([^/]+)\/ChatLens\.apk$/)))) {
    if (dl && !downloadLinks.check('chatlens.apk', dl[1])) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('This install link has expired. Make a new one in ChatLens: Settings > Notifications > Android app > Copy install link.'); }
    const f = path.join(DATA, 'downloads', 'chatlens.apk');
    let st = null;
    try { st = await fsp.stat(f); } catch { /* not built */ }
    if (!st?.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('The Android app has not been built yet.'); }
    res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': st.size, 'Content-Disposition': 'attachment; filename="ChatLens.apk"', 'Cache-Control': dl ? 'no-store' : 'no-cache', 'Referrer-Policy': 'no-referrer' });
    return fs.createReadStream(f).pipe(res);
  }
  let im;
  if (req.method === 'GET' && (im = p.match(/^\/img\/([\w-]+)\/(\d+)\/(\d+)$/))) {
    if (req.headers['sec-fetch-site'] && !/^(same-origin|none)$/.test(req.headers['sec-fetch-site'])) { res.writeHead(403); return res.end(); }
    return sendImage(res, im[1], Number(im[2]), Number(im[3]));
  }
  // A picture Claude made on the PC (one found for a reply of this chat; see /api/pictures below).
  if (req.method === 'GET' && (im = p.match(/^\/picture\/([\w-]+)\/([0-9a-f]{24})$/))) {
    if (req.headers['sec-fetch-site'] && !/^(same-origin|none)$/.test(req.headers['sec-fetch-site'])) { res.writeHead(403); return res.end(); }
    const s = index.get(im[1]);
    if (!s) { res.writeHead(404); return res.end(); }
    try {
      const { file, type } = await pictures.open(s, im[2], url.searchParams.has('small'));
      const body = await fsp.readFile(file);
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'private, max-age=604800, immutable', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' });
      return res.end(body);
    } catch (e) { res.writeHead(e.status || 500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(e.status ? e.message : 'The picture could not be read.'); }
  }
  if (!p.startsWith('/api/')) { res.writeHead(404); return res.end('Not found'); }
  // CSRF guard: a custom header forces a CORS preflight, which we never grant.
  if (req.headers['x-chatlens'] !== '1') return json(res, 403, { error: 'missing X-ChatLens header' });

  if (p === '/api/status') {
    // No model list yet (no PC was attached when the server started): ask again once one may be.
    if (!catalog && Date.now() - catalogTried > 120e3) refreshCatalog();
    let sync = null;
    if (HOSTED) { try { sync = JSON.parse(await fsp.readFile(path.join(path.dirname(process.env.CHATLENS_PROJECTS_DIR), 'last-sync.json'), 'utf8')); } catch { /* none yet */ } }
    const pcList = pcs ? pcs.list().map(({ id, name, kind, lastSync }) => ({ id, name, kind, lastSync })) : [{ id: 'local', name: os.hostname(), kind: 'local' }];
    const newest = pcList.filter((x) => x.lastSync).sort((a, b) => b.lastSync.localeCompare(a.lastSync))[0];
    if (pcs && newest) sync = { at: newest.lastSync, from: newest.name };
    return json(res, 200, { progress: index.progress, chats: index.sessions().length, models: mainModels(), catalog: catalog?.models || null, claude_code_version: catalog?.version || null, hosted: HOSTED, auth: AUTH, sync, build: BUILD, pc_name: pcList[0]?.name || null, pcs: pcList, usage, commands: commands?.list || null });
  }
  if (p === '/api/auth' || p.startsWith('/api/auth/')) return auth.handleApi(req, res, p, { json, readBody });
  // Claude Code's model list (POST asks the PC again now).
  if (p === '/api/models') {
    if (req.method === 'POST') await refreshCatalog();
    return json(res, 200, { models: catalog?.models || null, main: mainModels(), claude_code_version: catalog?.version || null, at: catalog?.at || null });
  }
  // A 24-hour link to the APK that works without signing in (Settings > Notifications > Android app).
  if (p === '/api/downloads/apk-link' && req.method === 'POST') {
    if (!fs.existsSync(path.join(DATA, 'downloads', 'chatlens.apk'))) return json(res, 404, { error: 'The Android app has not been built yet (see docs/ANDROID.md).' });
    const { token, expires } = downloadLinks.make('chatlens.apk');
    return json(res, 200, { url: `${originOf(req)}/downloads/link/${token}/ChatLens.apk`, expires });
  }
  if (p === '/api/usage') {
    refreshLiveUsage();
    if (url.searchParams.has('wait') && usageFetch) await usageFetch;
    return json(res, 200, usage || {});
  }
  if (p === '/api/chats') {
    await index.ensureFresh();
    const r = index.list({ query: url.searchParams.get('q') || undefined, project: url.searchParams.get('project') || undefined, pc: url.searchParams.get('pc') || undefined, limit: 5000 });
    const forks = forkIds(), started = startedIds();
    const live = await liveSessions();
    const liveBy = pickLive(live.sessions);
    r.items.forEach((x) => {
      if (forks.has(x.session_id)) x.chatlens_fork = true;
      if (started.has(x.session_id)) x.started_here = true;
      if (pcs) x.pc_name = pcNameOf(x.pc);
      const l = liveBy.get(x.session_id);
      if (l) x.live = liveInfo(l);
    });
    r.live_at = live.at; r.live_stale = live.stale;
    const facts = turnFacts();
    decorateRows(r.items, { state: sidebar, sessions: new Map(index.sessions().map((s) => [s.id, s])), live: [...liveBy.values()], facts: (id) => facts.get(id), titleOf: sidebarCtx.titleOf });
    r.sections = sidebar.s.sections;
    retryTitles(sidebarCtx, live.sessions);
    return json(res, 200, r);
  }
  if (p === '/api/sidebar' || p.startsWith('/api/sidebar/')) return handleSidebar(req, res, p, sidebarCtx);
  if (p.startsWith('/api/push/')) return handlePush(req, res, p, { push, json, readBody });
  // Folders with transcripts, for the sidebar's filter.
  if (p === '/api/transcript-folders') return json(res, 200, index.projects(url.searchParams.get('pc') || undefined));
  if (p === '/api/projects' || p.startsWith('/api/projects/')) return handleProjects(req, res, p, url, projectsCtx);
  if (p === '/api/uploads' && req.method === 'POST') {
    // Small files in one go; larger ones in parts: ?size= announces the file, then ?part=<id>&offset=.
    const q = url.searchParams;
    try {
      if (q.has('size')) return json(res, 200, await uploads.begin(q.get('name'), req.headers['content-type'], Number(q.get('size'))));
      if (q.has('part')) return json(res, 200, await uploads.add(q.get('part'), Number(q.get('offset')), await readRaw(req, MAX_PART)));
      const data = await readRaw(req, MAX_FILE);
      if (!data.length) return json(res, 400, { error: 'empty file' });
      return json(res, 200, await uploads.save(q.get('name'), req.headers['content-type'], data));
    } catch (e) { return json(res, e.status || 400, { error: e.message === 'file too large' ? `Files can be up to ${MAX_FILE / 1048576} MB.` : e.message }); }
  }
  if (p === '/api/pcs' || p.startsWith('/api/pcs/')) {
    if (!pcs) return json(res, 200, { hosted: false, pcs: [] });
    if (p === '/api/pcs/pair' && req.method === 'POST') {
      const { code, expires } = pcs.createPairing();
      return json(res, 200, { code, expires, address: originOf(req), publicUrl: !!publicHost, command: `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm '${originOf(req)}/agent/install.ps1?code=${code}' | iex"` });
    }
    const del = p.match(/^\/api\/pcs\/([a-f0-9]{12})$/);
    if (del && req.method === 'DELETE') {
      if (!pcs.remove(del[1])) return json(res, 404, { error: 'not found' });
      index.dropPc(del[1]);
      return json(res, 200, { ok: true });
    }
    await index.ensureFresh();
    const counts = {};
    for (const s of index.sessions()) counts[s.pc] = (counts[s.pc] || 0) + 1;
    const live = await liveSessions();
    return json(res, 200, { hosted: true, pcs: pcs.list().map((x) => ({ ...x, chats: counts[x.id] || 0, live: live.sessions.filter((l) => l.pc === x.id).length, online: !!x.lastSync && Date.now() - new Date(x.lastSync).getTime() < 120000 })) });
  }
  if (p === '/api/account') {
    if (req.method === 'POST') {
      const { token } = await readBody(req);
      const t = String(token || '').replace(/\s/g, '');
      if (!/^sk-ant-(oat|api)\d+-[A-Za-z0-9_-]{40,}$/.test(t)) return json(res, 400, { error: 'That does not look like a Claude token. Run "claude setup-token" and paste the sk-ant-oat01-… value it prints.' });
      const r = await testClaudeLogin({ authToken: t, workspace: WORKSPACE });
      if (!r.ok) return json(res, 400, { error: `Claude did not accept that token: ${isLoginError(r.error) ? 'it is not a valid login. Run "claude setup-token" again and paste the new token.' : r.error}` });
      fs.writeFileSync(AUTH_FILE, JSON.stringify({ token: t, savedAt: new Date().toISOString() }), { mode: 0o600 });
      loginCheck = { ok: true, at: new Date().toISOString() };
      noLoginAt = 0;
      return json(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      fs.rmSync(AUTH_FILE, { force: true });
      loginCheck = null;
      noLoginAt = 0;
      return json(res, 200, { ok: true, source: loginSource() });
    }
    // GET (?check=1 runs a tiny request with the current login, at most every 20 s)
    if (url.searchParams.get('check') === '1' && (!loginCheck || Date.now() - new Date(loginCheck.at).getTime() > 20000)) {
      // no login at all: nothing to test (Claude Code would only say "Please run /login")
      const r = loginSource() === 'none' ? { ok: false, error: LOGIN_HINT } : await testClaudeLogin({ authToken: savedToken(), workspace: WORKSPACE });
      loginCheck = { ...r, error: r.ok ? undefined : loginText(r.error), at: new Date().toISOString() };
      if (r.ok) noLoginAt = 0;
    }
    return json(res, 200, { source: loginSource(), saved_at: savedAuth()?.savedAt || null, hosted: HOSTED, check: loginCheck });
  }
  if (p === '/api/search') {
    await index.ensureFresh();
    try {
      return json(res, 200, index.search({
        query: url.searchParams.get('q') || '', regex: url.searchParams.get('regex') === '1',
        project: url.searchParams.get('project') || undefined, pc: url.searchParams.get('pc') || undefined, sessionId: url.searchParams.get('session') || undefined,
        limit: 200,
      }));
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  let m;
  if ((m = p.match(/^\/api\/chat\/([\w-]+)$/))) {
    await index.ensureFresh();
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'not found' });
    const sub = url.searchParams.get('sub');
    const target = sub ? s.subagents?.find((a) => a.agentId === sub) : s;
    if (!target) return json(res, 404, { error: 'subagent not found' });
    return json(res, 200, {
      session_id: s.id, title: sidebarCtx.titleOf(s), project: s.project, cwd: s.cwd, pc: s.pc || null, created: s.created, updated: s.updated,
      model: s.model, cost_usd: s.costUSD, archived: s.archived, desktop_id: s.desktop?.desktopId, git_branch: s.gitBranch,
      // ChatLens's own choice for this chat; model and effort start from the desktop app's, permissions never do.
      settings: { model: chatPrefs[s.id]?.model || s.desktop?.model || s.model || null, effort: chatPrefs[s.id]?.effort || s.desktop?.effort || null, perm: chatPrefs[s.id]?.perm || 'bypassPermissions', fast: chatPrefs[s.id]?.fast === true },
      context: sub ? null : contextInfo(s),
      subagents: (s.subagents || []).map((a) => ({ id: a.agentId, description: a.description, type: a.agentType, entries: a.messages.length, created: a.created })),
      subagent: sub || null, subagent_description: sub ? target.description : null,
      earlier: sub ? [] : index.earlierParts(s.id),
      ...(sub ? {} : forkInfo(s)),
      entries: withDead(sub ? null : s, () => (url.searchParams.has('end') ? target.messages.slice(0, Number(url.searchParams.get('end')) || 0) : target.messages).map(viewEntry)),
    });
  }
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/settings$/)) && req.method === 'PUT') {
    const b = await readBody(req);
    const cur = { ...(chatPrefs[m[1]] || {}) };
    if (typeof b.model === 'string' && /^[\w.\-[\]]{1,80}$/.test(b.model)) cur.model = b.model;
    if (EFFORTS.test(b.effort || '')) cur.effort = b.effort;
    if (PERMS.test(b.perm || '')) cur.perm = b.perm;
    if (typeof b.fast === 'boolean') cur.fast = b.fast;
    chatPrefs[m[1]] = cur;
    savePrefs();
    return json(res, 200, cur);
  }
  // Your own chapter changes for a chat: messages you pinned as chapters, renamed and hidden chapters.
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/chapters$/))) {
    if (req.method === 'PUT') {
      const b = await readBody(req);
      chapterEdits[m[1]] = cleanChapterEdits(b);
      if (!chapterEdits[m[1]].pins.length && !Object.keys(chapterEdits[m[1]].renames).length && !chapterEdits[m[1]].hidden.length) delete chapterEdits[m[1]];
      saveChapterEdits();
    }
    return json(res, 200, chapterEdits[m[1]] || { pins: [], renames: {}, hidden: [] });
  }
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/suggest$/))) {
    await index.refreshSession(m[1]);
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'not found' });
    const live = liveOf((await liveSessions()).sessions, s.id);
    if (live?.status === 'busy') return json(res, 200, { suggestion: null, busy: true });
    return json(res, 200, { suggestion: await suggestionFor(s) });
  }
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/details$/))) {
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'not found' });
    const ls = await liveSessions();
    return json(res, 200, chatDetails(s, ls.stale ? undefined : liveOf(ls.sessions, s.id) || null));
  }
  // Changes: every file the chat changed; ?file=<key> gives that file's edits with full inputs.
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/changes$/))) {
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'not found' });
    const key = url.searchParams.get('file');
    return json(res, 200, key ? await fileEdits(s, key) : chatChanges(s));
  }
  // Git in the chat's folder, asked on its PC: ?what=status (cached briefly) | diff | commits | commit&sha=
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/git$/))) {
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'not found' });
    if (!s.cwd || !/^([A-Za-z]:[\\/]|\/)/.test(s.cwd)) return json(res, 200, { ok: true, repo: false });
    const what = ['status', 'diff', 'commits', 'commit'].includes(url.searchParams.get('what')) ? url.searchParams.get('what') : 'status';
    const sha = String(url.searchParams.get('sha') || '');
    const key = `${s.pc || 'default'}|${s.cwd.toLowerCase()}|${what}|${sha}`;
    const hit = gitCache.get(key);
    if (hit && Date.now() - hit.at < (what === 'commit' ? 300e3 : url.searchParams.has('fresh') ? 1500 : 8e3)) return json(res, 200, await hit.p);
    const job = pcJob({ kind: 'git', cwd: s.cwd, what, sha, pcId: s.pc || 'default' }).catch((e) => ({ ok: false, detail: String(e.message || e) }));
    gitCache.set(key, { at: Date.now(), p: job });
    for (const [k, v] of gitCache) if (Date.now() - v.at > 600e3) gitCache.delete(k);
    const r = await job;
    if (!r.ok) gitCache.delete(key);
    const { type, kind, ...out } = r;
    return json(res, 200, out);
  }
  // The plan Claude proposed last (ExitPlanMode), whole, for the Plan pane.
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/plan$/))) {
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'not found' });
    const dead = deadBranches(s);
    let found = null;
    for (let k = s.messages.length - 1; k >= 0 && !found; k--) {
      const e = s.messages[k];
      if (e.role !== 'assistant' || e.sidechain || dead?.has(e.uuid)) continue;
      const t = [...e.tools].reverse().find((x) => x.name === 'ExitPlanMode');
      if (t) found = { e, t };
    }
    if (!found) return json(res, 200, { plan: null });
    let input = found.t.input;
    if (/…\[truncated \d+ chars\]$/.test(input)) input = (await fullToolInputs(s.file, new Set([found.t.id]))).get(found.t.id) || input;
    let plan = '';
    try { plan = String(JSON.parse(input).plan || ''); } catch { plan = input.replace(/^\{"plan":"/, ''); }
    const answer = s.messages.find((x) => x.role === 'tool' && x.toolUseId === found.t.id);
    return json(res, 200, { plan, i: found.e.i, ts: found.e.ts, state: !answer ? 'waiting' : answer.isError ? 'rejected' : 'accepted' });
  }
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/entry\/(\d+)$/))) {
    const s = index.get(m[1]);
    const sub = url.searchParams.get('sub');
    const target = s && (sub ? s.subagents?.find((a) => a.agentId === sub) : s);
    const e = target?.messages[Number(m[2])];
    if (!e) return json(res, 404, { error: 'not found' });
    return json(res, 200, { text: e.text, tools: e.tools, thinking: e.thinking });
  }

  // conversations with the ChatLens agent
  if (p === '/api/conversations' && req.method === 'GET') {
    return json(res, 200, conversations.map(({ messages, ...c }) => ({ ...c, count: messages.length, running: isRunning(c.id) })).sort((a, b) => b.updated.localeCompare(a.updated)));
  }
  if ((m = p.match(/^\/api\/conversations\/([\w-]+)\/queue\/(\d+)$/)) && req.method === 'DELETE') {
    const c = conversations.find((x) => x.id === m[1]);
    if (!c?.queue?.[Number(m[2])]) return json(res, 404, { error: 'not queued' });
    c.queue.splice(Number(m[2]), 1);
    save();
    return json(res, 200, { queue: c.queue.length });
  }
  // Drag to reorder a queued message.
  if ((m = p.match(/^\/api\/conversations\/([\w-]+)\/queue\/move$/)) && req.method === 'POST') {
    const c = conversations.find((x) => x.id === m[1]);
    const { from, to } = await readBody(req);
    const n = c?.queue?.length || 0;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= n || to >= n) return json(res, 400, { error: 'bad position' });
    c.queue.splice(to, 0, c.queue.splice(from, 1)[0]);
    save();
    return json(res, 200, { queue: n });
  }
  // Send now: into the running reply (it keeps going), like the desktop app. When the reply can't
  // take it, the reply stops and this one goes in next.
  if ((m = p.match(/^\/api\/conversations\/([\w-]+)\/queue\/(\d+)\/now$/)) && req.method === 'POST') {
    const c = conversations.find((x) => x.id === m[1]);
    const i = Number(m[2]);
    if (!c?.queue?.[i]) return json(res, 404, { error: 'not queued' });
    if (isRunning(c.id) && steerInto(c, c.queue[i].body)) { c.queue.splice(i, 1); save(); return json(res, 200, { ok: true, steered: true }); }
    c.queue.unshift(c.queue.splice(i, 1)[0]);
    save();
    const running = isRunning(c.id);
    if (running) turns.get(c.id)?.abort.abort(); else startQueued(c);
    return json(res, 200, { ok: true, stopped: running });
  }
  if ((m = p.match(/^\/api\/conversations\/([\w-]+)$/))) {
    const c = conversations.find((x) => x.id === m[1]);
    if (!c) return json(res, 404, { error: 'not found' });
    if (req.method === 'DELETE') { turns.get(c.id)?.abort.abort(); conversations = conversations.filter((x) => x !== c); save(); return json(res, 200, { ok: true }); }
    return json(res, 200, { ...c, running: isRunning(c.id), turn: turns.get(c.id)?.n || null });
  }
  // Re-attach to a turn's event stream (after a dropped connection or a reload).
  if ((m = p.match(/^\/api\/stream\/([\w-]+)$/))) {
    const t = turns.get(m[1]);
    if (!t) return json(res, 404, { error: 'no turn' });
    return attach(req, res, t, Math.max(0, Number(url.searchParams.get('from')) || 0));
  }
  // Claude sessions running on the PC right now.
  if (p === '/api/live') {
    const live = await liveSessions();
    if (url.searchParams.has('brief')) {
      // What the page needs to notice replies finishing and Claude waiting for you (polled while the tab is hidden).
      await index.ensureFresh();
      return json(res, 200, { at: live.at, stale: live.stale, sessions: [...pickLive(live.sessions).values()].filter((l) => index.get(l.sessionId)).map((l) => ({ session_id: l.sessionId, ...liveInfo(l) })) });
    }
    return json(res, 200, live);
  }
  // @-mentions: files and folders in a chat's folder, listed on its PC. A new chat passes its folder and PC.
  // Which pictures named in a reply are on the chat's PC.
  if ((m = p.match(/^\/api\/pictures\/([\w-]+)\/(\d+)$/))) {
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'chat not found' });
    return json(res, 200, await pictures.find(s, Number(m[2]), url.searchParams.has('again')));
  }
  if (p === '/api/files') {
    const sid = url.searchParams.get('session');
    if (sid && !index.get(sid)) await index.ensureFresh();
    const s = sid ? index.get(sid) : null;
    if (sid && !s) return json(res, 404, { error: 'chat not found' });
    const cwd = s ? s.cwd : String(url.searchParams.get('cwd') || '');
    if (!cwd || !/^([A-Za-z]:[\\/]|\/)/.test(cwd) || cwd.length > 400) return json(res, 400, { error: 'This chat has no folder.' });
    const pcId = s ? (s.pc || 'default') : (pcs && url.searchParams.get('pc')) || 'default';
    try {
      const r = await pcJob({ kind: 'list-files', cwd, query: String(url.searchParams.get('q') || '').slice(0, 200), limit: 30, pcId });
      return json(res, r.ok ? 200 : 409, r.ok ? { files: r.files || [], total: r.total } : { error: r.detail });
    } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
  }
  // New entries of one chat since index `from` (the viewer polls this to follow a live chat).
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/tail$/))) {
    await index.refreshSession(m[1]);
    const s = index.get(m[1]);
    if (!s) {
      if (startedIds().has(m[1]) && Date.now() - lastFastRefresh > 3000) { lastFastRefresh = Date.now(); index.ensureFresh(true).catch(() => {}); }
      // A chat started here that isn't on disk yet (a fork's first reply): nothing to show so far.
      if (conversations.some((c) => c.mode === 'pc' && c.startedHere && c.sessionId === m[1] && (c.newSession || isRunning(c.id) || Date.now() - Date.parse(c.updated) < 120e3))) return json(res, 200, { total: 0, start: 0, entries: [], pending: true });
      return json(res, 404, { error: 'not found' });
    }
    const from = Math.max(0, Number(url.searchParams.get('from')) || 0);
    // Resend the last couple of entries: a streamed reply grows in place.
    const start = Math.max(0, Math.min(from, s.messages.length) - 2);
    return json(res, 200, { total: s.messages.length, start, updated: s.updated, context: contextInfo(s), entries: withDead(s, () => s.messages.slice(start).map(viewEntry)) });
  }
  // Continue a chat on the PC in its own session (same id: the desktop app shows the new turns).
  if (p === '/api/continue' && req.method === 'POST') {
    const { session_id } = await readBody(req);
    const s = index.get(session_id);
    if (!s) return json(res, 404, { error: 'chat not found' });
    // Idle in the desktop app is fine (the PC takes it over); busy is not.
    const live = liveOf((await liveSessions()).sessions, s.id);
    let c = conversations.find((x) => x.mode === 'pc' && x.sessionId === s.id);
    if (blocksReply(live, c)) return json(res, 409, { error: 'busy', status: live.status, message: openMessage(live) });
    if (!c) {
      const now = new Date().toISOString();
      c = { id: crypto.randomUUID(), title: `⇢ ${s.title}`, mode: 'pc', sessionId: s.id, sourceId: s.id, cwd: s.cwd, pc: s.pc || null, created: now, updated: now, messages: [] };
      conversations.push(c); save();
    }
    return json(res, 200, c);
  }
  if (p === '/api/refresh-desktop') {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const pc = String(body.pc || 'default');
      if (body.cancel === true) {
        refreshAborts.get(pc)?.abort();
        const st = refreshes.get(pc);
        if (st?.state === 'waiting') Object.assign(st, { state: 'failed', detail: 'Cancelled.' });
        return json(res, 200, st || { state: 'none' });
      }
      return json(res, 200, refreshDesktop(pc, 'button', body.stop_work === true));
    }
    return json(res, 200, refreshes.get(url.searchParams.get('pc') || 'default') || { state: 'none' });
  }
  // Edit a past message: a new branch chat that continues from just before it
  // (the original is left as it was), optionally putting files back first.
  if (p === '/api/edit' && req.method === 'POST') {
    const body = await readBody(req);
    const s = index.get(String(body.session_id || ''));
    if (!s) return json(res, 404, { error: 'chat not found' });
    const msg = s.messages.find((x) => x.uuid === body.message_uuid && x.role === 'user' && !x.meta);
    if (!msg) return json(res, 404, { error: 'message not found in that chat' });
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const fork = msg.parent ? { from: s.id, at: msg.parent, user: msg.uuid, restoreFiles: body.restore_files === true } : null;
    // Before a compaction Claude Code can't fork at the message: the PC copies the history up to it instead.
    const reach = resumable(s);
    if (fork && reach && !reach.has(msg.parent)) fork.copy = true;
    const c = { id: crypto.randomUUID(), title: '⇢ ' + (s.title || 'Edited chat').slice(0, 60) + ' (edited)', mode: 'pc', sessionId: id, sourceId: id, cwd: s.cwd, pc: s.pc || null,
      newSession: true, startedHere: true, editOf: { session: s.id, message: msg.uuid }, fork, created: now, updated: now, messages: [] };
    conversations.push(c); save();
    return json(res, 200, c);
  }
  // Fork the whole chat (sidebar menu): a new chat with everything so far; it starts with your first message.
  if (p === '/api/fork-session' && req.method === 'POST') {
    const body = await readBody(req);
    const s = index.get(String(body.session_id || ''));
    if (!s) return json(res, 404, { error: 'chat not found' });
    const last = [...s.messages].reverse().find((x) => x.uuid && !x.sidechain);
    if (!last) return json(res, 409, { error: 'That chat has nothing to fork yet.' });
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const c = { id: crypto.randomUUID(), title: '⇢ ' + (sidebarCtx.titleOf(s) || 'Chat').slice(0, 60) + ' (fork)', mode: 'pc', sessionId: id, sourceId: id, cwd: s.cwd, pc: s.pc || null,
      newSession: true, startedHere: true, fork: { from: s.id, at: last.uuid, user: null, restoreFiles: false }, created: now, updated: now, messages: [] };
    conversations.push(c); save();
    return json(res, 200, c);
  }
  // Put the files Claude changed back the way they were at one of your messages (Claude Code's rewind, code only).
  if (p === '/api/rewind-files' && req.method === 'POST') {
    const body = await readBody(req);
    const s = index.get(String(body.session_id || ''));
    if (!s) return json(res, 404, { error: 'chat not found' });
    if (!UUID.test(body.message_uuid || '')) return json(res, 400, { error: 'bad message id' });
    let result = null;
    try {
      await runOnPc({ id: crypto.randomUUID(), kind: 'rewind-files', sessionId: s.id, user: body.message_uuid, cwd: s.cwd, pcId: s.pc || 'default' },
        { onLine: (o) => { if (o.type === 'chatlens_files_restored') result = o; }, onStatus: () => {} });
    } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
    return json(res, result?.ok ? 200 : 409, result?.ok ? { ok: true, detail: result.detail, undo: result.undo || null } : { error: result?.detail || 'The PC did not say whether it worked.' });
  }
  // Undo "put files back": the PC kept a copy of the files from just before.
  if (p === '/api/undo-files' && req.method === 'POST') {
    const body = await readBody(req);
    const s = index.get(String(body.session_id || ''));
    if (!s) return json(res, 404, { error: 'chat not found' });
    if (!UUID.test(body.token || '')) return json(res, 400, { error: 'bad undo id' });
    try {
      const r = await pcJob({ kind: 'undo-files', token: body.token, pcId: s.pc || 'default' });
      return json(res, r.ok ? 200 : 409, r.ok ? { ok: true, detail: r.detail } : { error: r.detail });
    } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
  }
  // /btw: a side question about a chat; nothing is added to it.
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/btw$/)) && req.method === 'POST') {
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'chat not found' });
    const body = await readBody(req);
    const question = String(body.question || '').trim().slice(0, 20000);
    if (!question) return json(res, 400, { error: 'Ask a question after /btw.' });
    const model = knownModel(body.model) ? body.model : undefined;
    try {
      const r = await pcJob({ kind: 'btw', sessionId: s.id, cwd: s.cwd, question, model, pcId: s.pc || 'default' });
      return json(res, r.ok ? 200 : 409, r.ok ? { ok: true, text: r.text } : { error: r.detail });
    } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
  }
  // /memory: the CLAUDE.md and memory files Claude Code loads for this chat's folder.
  if ((m = p.match(/^\/api\/chat\/([\w-]+)\/memory$/))) {
    const s = index.get(m[1]);
    if (!s) return json(res, 404, { error: 'chat not found' });
    try {
      if (req.method === 'PUT') {
        const body = await readBody(req);
        const r = await pcJob({ kind: 'memory-save', cwd: s.cwd, path: String(body.path || ''), text: String(body.text ?? ''), pcId: s.pc || 'default' });
        return json(res, r.ok ? 200 : 409, r.ok ? { ok: true, detail: r.detail } : { error: r.detail });
      }
      const r = await pcJob({ kind: 'memory', cwd: s.cwd, pcId: s.pc || 'default' });
      return json(res, r.ok ? 200 : 409, r.ok ? { files: r.files, auto_memory: r.autoMemory } : { error: r.detail });
    } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
  }
  if (p === '/api/new-chat' && req.method === 'POST') {
    const body = await readBody(req);
    const cwd = String(body.cwd || '').trim();
    if (!/^([A-Za-z]:[\\/]|\/)/.test(cwd) || cwd.length > 400) return json(res, 400, { error: 'Pick a folder (a full path) for the new chat.' });
    const pc = body.pc && pcs ? String(body.pc) : null;
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const c = { id: crypto.randomUUID(), title: 'New chat', mode: 'pc', sessionId: id, sourceId: id, cwd, pc, newSession: true, startedHere: true, created: now, updated: now, messages: [] };
    conversations.push(c); save();
    return json(res, 200, c);
  }
  if (p === '/api/fork' && req.method === 'POST') {
    const { session_id } = await readBody(req);
    const s = index.get(session_id);
    if (!s) return json(res, 404, { error: 'chat not found' });
    try {
      let forkId;
      if (HOSTED) {
        // The synced transcript is not in this container's Claude store, and its
        // Windows cwd doesn't exist here: stage a copy under the workspace
        // project, fork it there, then drop the staging copy.
        const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || '/root', '.claude');
        const stageDir = path.join(configDir, 'projects', encodeProject(WORKSPACE));
        await fsp.mkdir(stageDir, { recursive: true });
        const staged = path.join(stageDir, `${s.id}.jsonl`);
        await fsp.copyFile(s.file, staged);
        try { forkId = await forkChat(s.id, `${s.title} (ChatLens)`, WORKSPACE); }
        finally { await fsp.rm(staged, { force: true }); }
      } else {
        forkId = await forkChat(s.id, `${s.title} (ChatLens)`);
      }
      const now = new Date().toISOString();
      const c = { id: crypto.randomUUID(), title: `↪ ${s.title}`, mode: 'fork', sdkSessionId: forkId, sourceId: s.id, cwd: HOSTED ? WORKSPACE : s.cwd, created: now, updated: now, messages: [] };
      conversations.push(c); save();
      return json(res, 200, c);
    } catch (e) { return json(res, 500, { error: 'fork failed: ' + e.message }); }
  }
  if (p === '/api/stop' && req.method === 'POST') {
    const { conversation_id } = await readBody(req);
    turns.get(conversation_id)?.abort.abort();
    return json(res, 200, { ok: true });
  }
  if (p === '/api/ask' && req.method === 'POST') return ask(req, res);
  // Enter while Claude works: into the running reply if it can take it, otherwise queued for after it.
  if (p === '/api/steer' && req.method === 'POST') {
    const body = await readBody(req);
    const c = conversations.find((x) => x.id === body.conversation_id);
    if (!c || c.mode !== 'pc') return json(res, 404, { error: 'not found' });
    if (steerInto(c, body)) return json(res, 200, { steered: true });
    if (!String(body.prompt || '').trim() && !body.attachments?.length) return json(res, 400, { error: 'empty prompt' });
    (c.queue ||= []).push({ body, at: new Date().toISOString() });
    save();
    if (!isRunning(c.id)) startQueued(c);
    return json(res, 200, { queued: true, position: c.queue.length });
  }
  // Your answer to a card in a running reply: a permission, Claude's questions, or a plan.
  if (p === '/api/prompt-answer' && req.method === 'POST') {
    const body = await readBody(req);
    const t = turns.get(String(body.conversation_id || ''));
    const q = t?.prompts?.get(String(body.id || ''));
    if (!t || t.done || !q) return json(res, 410, { error: 'This request is no longer open (it was answered, timed out, or the reply ended).' });
    const d = body.decision || {};
    const decision = { allow: d.allow === true, message: typeof d.message === 'string' ? d.message.slice(0, 4000) : undefined,
      mode: ['acceptEdits', 'default', 'auto', 'bypassPermissions'].includes(d.mode) ? d.mode : undefined, answers: d.answers && typeof d.answers === 'object' ? d.answers : undefined };
    decision.always = d.always === true && decision.allow && q.kind === 'permission' && !!q.suggestions?.length;
    if (decision.always && t.conv) {
      // "Always allow": Claude Code saves its rule where the rule says; one it keeps only for
      // this session, ChatLens remembers for the chat and passes to later replies.
      const c = t.conv, add = sessionRules(q.suggestions).filter((r) => !(c.allowRules ||= []).includes(r));
      if (add.length) { c.allowRules.push(...add); save(); }
    }
    if (!(await answerOnPc(t.job, q.id, decision))) return json(res, 410, { error: 'This request is no longer open.' });
    t.prompts.delete(q.id);
    pushEvent(t, 'prompt_closed', { id: q.id, reason: 'answered', allow: decision.allow || !!decision.answers, always: decision.always || undefined });
    if (t.conv?.sessionId) push.promptClosed(t.conv.sessionId);
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'unknown endpoint' });
}

async function ask(req, res) {
  const body = await readBody(req);
  const files = await uploads.resolve(body.attachments);
  const prompt = String(body.prompt || '').trim() || (files.length ? 'Please look at the attached file' + (files.length > 1 ? 's.' : '.') : '');
  if (!prompt) return json(res, 400, { error: 'empty prompt' });
  const now = new Date().toISOString();
  let c = body.conversation_id && conversations.find((x) => x.id === body.conversation_id);
  if (!c) {
    c = { id: crypto.randomUUID(), title: prompt.slice(0, 70), mode: 'lens', sdkSessionId: null, focusId: body.focus_id || null, created: now, updated: now, messages: [] };
    conversations.push(c);
  }
  if (isRunning(c.id) || starting.has(c.id) || c.queue?.length) {
    // A reply is still running in this chat (or messages are already waiting): the message
    // waits its turn behind them and goes in when they are done (even if the page is closed by then).
    if (c.mode !== 'pc') return json(res, 409, { error: 'this conversation is already running' });
    (c.queue ||= []).push({ body, at: now });
    save();
    if (!isRunning(c.id)) startQueued(c);
    return json(res, 200, { queued: true, position: c.queue.length });
  }
  if (c.mode === 'pc') {
    const live = liveOf((await liveSessions()).sessions, c.sessionId);
    if (blocksReply(live, c)) return json(res, 409, { error: openMessage(live) });
    if (stopsDesktopWork(live, c, body)) return json(res, 409, { error: DESKTOP_WORK, desktop_work: workLabels(index.get(c.sessionId), live.desktopWork) });
    // Edit / rewind / retry from before a compaction: Claude Code can't go back that far in this chat.
    const reach = !c.newSession && UUID.test(body.rewind_at || '') ? resumable(index.get(c.sessionId) || {}) : null;
    if (reach && !reach.has(body.rewind_at)) return json(res, 409, { error: 'Nothing was rewound. The conversation can’t be rewound this far back, because the session was compacted after this message.', precompact: true });
  }
  return startAsk(c, body, files, prompt, now, { req, res });
}

// The desktop app's process still runs background work, and this message would replace that process.
function stopsDesktopWork(live, c, body) {
  if (c.newSession || body.stop_work === true || !live?.desktopWork) return false;
  return body.as_me === true || !!desktopBehind(live, lastMessageAt(index.get(c.sessionId)));
}
// Is Claude busy in this chat on the PC in a way that must wait? Not when the busy
// process is ChatLens's own one for the chat (kept for background work, or replying to
// a task that finished): the next message goes into it, or replaces it.
function blocksReply(live, c) {
  if (!live || live.status === 'idle' || live.entrypoint === 'claude-desktop') return false;
  const ours = c && c.mode === 'pc' && c.messages?.length && !isRunning(c.id) && live.entrypoint === 'sdk-cli';
  return !ours;
}

// Why background work stopped when a message needed a fresh Claude process.
function bgStoppedText(o) {
  const what = o.count === 1 ? 'A background task' : `${o.count} background tasks`;
  return `${what} from the last reply ${o.count === 1 ? 'was' : 'were'} stopped: ${o.why === 'rewind' ? 'an edit or rewind' : 'a change of effort, permissions, attachments or other settings'} needs a fresh Claude process.`;
}

// A message sent into the reply that is running now: Claude reads it at its next step, as Enter
// does in the desktop app. Returns false when it can't go in (no running PC reply that can take it).
function steerInto(c, body) {
  const t = turns.get(c.id);
  const prompt = String(body.prompt || '').trim();
  if (!t || t.done || !t.job || !prompt || body.attachments?.length || t.conv !== c) return false;
  if (!steerOnPc(t.job, prompt)) return false;
  t.steered.push({ body: { ...body, prompt }, at: new Date().toISOString() });
  c.messages.push({ role: 'user', text: prompt, ts: new Date().toISOString(), steered: true });
  save();
  pushEvent(t, 'steer', { text: prompt });
  return true;
}

// The next message queued in a chat, once its reply has ended.
// Strictly first in, first out: one start at a time, always the head of the queue.
async function startQueued(c, tries = 0) {
  if (!conversations.includes(c) || isRunning(c.id) || starting.has(c.id) || !c.queue?.length) return;
  starting.add(c.id); // held until the turn exists, so nothing can start in between
  let body, files, prompt, empty = false;
  try {
    if (c.mode === 'pc') {
      const live = liveOf((await liveSessions()).sessions, c.sessionId);
      if (blocksReply(live, c) || stopsDesktopWork(live, c, c.queue[0].body)) {
        if (tries < 120) setTimeout(() => startQueued(c, tries + 1), 5000); // its process is still winding down
        return;
      }
    }
    if (isRunning(c.id) || !c.queue?.length) return;
    ({ body } = c.queue.shift());
    save();
    files = await uploads.resolve(body.attachments);
    prompt = String(body.prompt || '').trim() || (files.length ? 'Please look at the attached file' + (files.length > 1 ? 's.' : '.') : '');
    if (prompt) startAsk(c, body, files, prompt, new Date().toISOString(), null).catch((e) => console.error('queued message failed:', e.message));
    else empty = true;
  } finally { starting.delete(c.id); }
  if (empty) startQueued(c); // nothing to send in that one: the next
}

async function startAsk(c, body, attached, prompt, now, viewer) {
  // steered: messages sent into this reply; taken: how many of the turn's messages Claude has read (its first is the prompt)
  const t = { events: [], done: false, subs: new Set(), abort: new AbortController(), doneAt: 0, n: ++turnSeq, steered: [], taken: 0 };
  turns.set(c.id, t);
  const emit = (event, data) => pushEvent(t, event, data);
  const abort = t.abort;
  // The turn runs on its own; the request that started it (if any) is just the first viewer.
  if (viewer) attach(viewer.req, viewer.res, t, 0);
  const fullTools = body.full_tools === true || body.permission === 'bypassPermissions';
  const permission = PERMS.test(body.permission || '') ? body.permission : undefined;
  if (c.newSession && c.title === 'New chat') c.title = '⇢ ' + prompt.slice(0, 70);
  c.messages.push({ role: 'user', text: prompt, ts: now, focusId: body.focus_id || undefined, fullTools: fullTools || undefined,
    attachments: attached.length ? attached.map(({ id, name, type, size }) => ({ id, name, type, size })) : undefined });
  // Attachments for the PC travel inside the job (hosted) or are already on this disk (local).
  // A video goes in as stills, which Claude can look at.
  const { files, note: videoNote } = withStills(attached, HOSTED && c.mode === 'pc' ? MAX_JOB : Infinity);
  let pcFiles;
  if (c.mode === 'pc' && files.length) {
    if (HOSTED) {
      if (files.reduce((n, f) => n + f.size, 0) > MAX_JOB) { pushEvent(t, 'error', { message: `Attachments for a PC can total up to ${MAX_JOB / 1048576} MB.` }); pushEvent(t, 'end', {}); return; }
      pcFiles = { attachments: await Promise.all(files.map(async (f) => ({ name: f.name, type: f.type, size: f.size, data: (await fsp.readFile(f.file)).toString('base64') }))) };
    } else pcFiles = { attachmentPaths: files.map((f) => ({ path: f.file, name: f.name, type: f.type, size: f.size })) };
  }
  const reply = { role: 'assistant', text: '', tools: [], ts: now };
  c.messages.push(reply);
  c.updated = now;
  save();
  emit('conversation', { id: c.id, title: c.title, mode: c.mode, turn: t.n });

  const record = (event, data) => {
    if (event === 'error' && HOSTED && /authentication_failed|Not logged in|invalid.*token|OAuth/i.test(data.message || '')) {
      data = { message: `ChatLens on ${SERVER_NAME} has no working Claude login. Open Settings (the gear in the assistant panel) → Account → Claude account and paste a token from "claude setup-token".`, login: true };
      if (reply.error) return;
    }
    if (event === 'delta') reply.text += data.text;
    else if (event === 'text_start' && reply.text && !reply.text.endsWith('\n\n')) { reply.text += '\n\n'; data.sep = true; }
    else if (event === 'tool') reply.tools.push({ id: data.id, name: data.name, input: data.input, at: reply.text.length });
    else if (event === 'tool_result') { const t = reply.tools.find((x) => x.id === data.id); if (t) Object.assign(t, { preview: data.preview, is_error: data.is_error, length: data.length }); }
    else if (event === 'session') c.sdkSessionId = data.session_id;
    else if (event === 'done') { reply.cost_usd = data.cost_usd; reply.duration_ms = data.duration_ms; if (data.error) reply.error = data.error; }
    else if (event === 'error') reply.error = data.message;
    emit(event, data);
  };

  // Persist the growing reply now and then, so a reload mid-turn shows progress.
  const autosave = setInterval(save, 3000);
  try {
    if (c.mode === 'pc') {
      // A resumed session reports its lifetime cost; show just this turn's.
      await index.refreshSession(c.sessionId);
      const prior = index.get(c.sessionId)?.costUSD;
      // Never into a desktop window that missed part of this chat: Claude would answer there without it.
      // The message runs here instead, which closes that old copy.
      const behind = !c.newSession && !!desktopBehind(liveOf((await liveSessions()).sessions, c.sessionId), lastMessageAt(index.get(c.sessionId)));
      const handle = messageHandler((event, data) => {
        if (event === 'done' && prior != null && data.cost_usd >= prior) data = { ...data, cost_usd: data.cost_usd - prior };
        record(event, data);
      }, c.sessionId);
      let relay = null;
      const job = { id: crypto.randomUUID(), allowRules: c.allowRules?.length ? c.allowRules : undefined, sessionId: c.sessionId, cwd: c.cwd, pcId: c.pc || index.get(c.sessionId)?.pc || 'default', asMe: body.as_me === true || behind, answering: body.answering === true, stopWork: body.stop_work === true || undefined, ...pcFiles, prompt: prompt + videoNote, model: body.model, effort: body.effort, fullTools, permission, newSession: c.newSession === true, fork: c.newSession === true ? c.fork || undefined : undefined,
          resumeAt: !c.newSession && UUID.test(body.rewind_at || '') ? body.rewind_at : undefined,
          restoreAt: !c.newSession && UUID.test(body.restore_files_at || '') ? body.restore_files_at : undefined, addToDesktop: c.newSession === true && body.add_to_desktop !== false, ultracode: body.ultracode === true || undefined, fast: body.fast === true || undefined };
      Object.assign(t, { job, conv: c, prompts: new Map() });
      // Cards for things that need your OK (kept here, so a page that comes back gets them again).
      const onPrompt = (o) => {
        const { type, ...q } = o;
        if (type === 'chatlens_permission_closed') { if (t.prompts.delete(q.id)) { emit('prompt_closed', q); push.promptClosed(c.sessionId); } return; }
        t.prompts.set(q.id, q);
        record('prompt', q);
        push.prompt(c.sessionId, q);
      };
      const waitMore = () => t.steered.length - (t.steerFailed || 0) > Math.max(0, t.taken - 1); // a message sent into the reply isn't answered yet
      const { code, stderr, relayed } = await runOnPc(job,
        { waitMore, onLine: (o) => { if (o.type === 'chatlens_taken') { if (++t.taken > 1) record('steer_taken', { n: t.taken - 1 }); } else if (o.type === 'chatlens_steer_failed') t.steerFailed = (t.steerFailed || 0) + 1; else if (o.type === 'chatlens_bg_stopped') record('notice', { text: bgStoppedText(o) }); else if (o.type === 'chatlens_permission_request' || o.type === 'chatlens_permission_closed') onPrompt(o); else if (o.type === 'system' && o.subtype === 'status' && o.permissionMode) record('mode', { mode: o.permissionMode }); else if (o.type === 'chatlens_relay') { relay = o; record('relay', o); } else if (o.type === 'chatlens_files_restored') record('status', { text: o.ok ? 'Files put back the way they were at that message.' : 'Could not put files back: ' + (o.detail || 'unknown error') }); else { if (o.type === 'rate_limit_event') noteUsage(o.rate_limit_info); if (o.type === 'result') noteWindows(o.modelUsage); if (o.type === 'system' && o.subtype === 'init') { noteCommands(o); noteClaudeVersion(o.claude_code_version); if (body.fast === true) { noteFast(o); record('fast', { state: o.fast_mode_state || null, reason: o.fast_mode_disabled_reason || null }); } } handle(o); } }, onStatus: (text) => record('status', { text }), signal: abort.signal },
      );
      if (relayed) {
        // Handed to the chat open in the desktop app; its reply arrives through the transcript.
        if (!relay?.ok) throw new Error(`Could not hand the message to the desktop app: ${relay?.detail || 'unknown error'}`);
        reply.relayed = { name: relay.name, status: relay.status };
        record('done', { relayed: true });
        return;
      }
      handle.finish();
      const pcId = c.pc || index.get(c.sessionId)?.pc || 'default';
      if (body.refresh_desktop === true && body.as_me === true && handle.hasResult() && !abort.signal.aborted && index.get(c.sessionId)?.desktop?.desktopId) {
        const st = refreshDesktop(pcId, 'auto');
        record('desktop_refresh', { state: st.state, detail: st.detail });
      }
      // Once the new session exists, later replies resume it.
      if (c.newSession && (handle.hasResult() || index.get(c.sessionId))) c.newSession = false;
      if (abort.signal.aborted) throw new Error('Stopped.');
      if (!handle.hasResult()) {
        const why = (stderr || '').trim().split('\n').slice(-3).join(' ').slice(0, 400);
        throw new Error(`Claude on ${pcNameOf(c.pc)} exited (code ${code})${why ? ': ' + why : ''}`);
      }
    } else {
      let lensPrompt = prompt + videoNote;
      if (files.length) {
        const placed = [];
        for (const f of files) {
          const dest = path.join(WORKSPACE, 'uploads', f.id, f.name);
          await fsp.mkdir(path.dirname(dest), { recursive: true });
          await fsp.copyFile(f.file, dest);
          placed.push({ path: dest, type: f.type, size: f.size });
        }
        lensPrompt += attachmentNote(placed);
      }
      await runTurn({
        index, mcp, prompt: lensPrompt, sessionId: c.sdkSessionId, mode: c.mode,
        focusId: c.mode === 'lens' ? (body.focus_id || null) : null,
        cwd: c.cwd, workspace: WORKSPACE, model: MODEL_ID.test(body.model || '') ? body.model : undefined, effort: body.effort, fullTools, authToken: savedToken(), abort, emit: record,
      });
    }
  } catch (e) {
    const raw = abort.signal.aborted ? 'Stopped.' : String(e.message || e);
    const msg = HOSTED ? loginText(raw) : raw;
    if (!(reply.error && isLoginError(raw))) {
      reply.error = msg;
      emit('error', { message: msg });
    }
  } finally {
    clearInterval(autosave);
    for (const id of t.prompts?.keys() || []) emit('prompt_closed', { id, reason: 'ended' });
    if (t.prompts?.size) push.promptClosed(c.sessionId);
    t.prompts?.clear();
    // Phones hear that a reply from here ended (one Claude asked a question in, as that question).
    if (c.mode === 'pc' && c.sessionId && !abort.signal.aborted && !reply.relayed && reply.error !== 'Stopped.') {
      push.turnEnded(c.sessionId, { error: reply.error, ask: reply.tools.find((x) => x.name === 'AskUserQuestion' && x.preview === undefined && x.is_error === undefined) });
    }
    // Messages sent into this reply that Claude never read go back to the head of the queue, in order.
    const back = t.steered.slice(Math.max(0, t.taken - 1));
    if (back.length) { (c.queue ||= []).unshift(...back.map((x) => ({ body: x.body, at: x.at }))); emit('steer_back', { texts: back.map((x) => x.body.prompt) }); }
    c.updated = new Date().toISOString();
    save();
    emit('end', {});
    // Messages sent while this reply ran go in now, one at a time.
    if (c.queue?.length) setTimeout(() => startQueued(c), 300);
  }
}

// Hosted: the PC's hostname as its sync agent reports it. Local: this machine.
async function pcName() {
  if (!HOSTED) return os.hostname();
  try { return JSON.parse(await fsp.readFile(path.join(path.dirname(process.env.CHATLENS_PROJECTS_DIR), 'last-sync.json'), 'utf8')).from || 'the PC'; } catch { return 'the PC'; }
}

function openMessage(live) {
  const name = live.name ? `“${live.name}”` : 'This chat';
  return `Claude is working in ${name} on the PC right now. Reply again once it finishes.`;
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) }); else res.end();
  });
});
// In Docker the listening port is the container's own; the address to use on the host is CHATLENS_HOST_PORT.
function listeningMessage() {
  if (HOST_PORT) return `ChatLens listening on port ${PORT} inside the container (internal); on the Docker host open http://127.0.0.1:${HOST_PORT}${PUBLIC_URL ? `; public address ${PUBLIC_URL}` : ''}`;
  return `ChatLens on http://${HOST}:${PORT}${PUBLIC_URL ? ` (public address ${PUBLIC_URL})` : ''}`;
}
if (/(^|\.)example\.(com|org|net)$/.test(publicHost)) console.warn(`WARNING: CHATLENS_PUBLIC_URL is still the placeholder ${PUBLIC_URL}. Set it to your own address in .env, or comment it out to try ChatLens at http://127.0.0.1:<port> first.`);
auth.init().then(() => server.listen(PORT, HOST, () => console.log(listeningMessage())));
