// Parses Claude Code transcripts (~/.claude/projects/*/*.jsonl) plus the Claude
// desktop app's session metadata into an in-memory, searchable index.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { desktopSidebar, desktopEnvironments } from './desktop.mjs';

const HOME = os.homedir();
// Locally these are the live Claude folders. On the server they point at the
// copy that the sync agent pushes from the PC.
export const PROJECTS_DIR = process.env.CHATLENS_PROJECTS_DIR || path.join(HOME, '.claude', 'projects');
const DESKTOP_DIR = process.env.CHATLENS_DESKTOP_DIR || path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions');
// Server: a single desktop.json (cliSessionId -> metadata) written by the sync agent.
const DESKTOP_FILE = process.env.CHATLENS_DESKTOP_FILE || null;

const TOOL_RESULT_CAP = 8000;   // chars kept per tool result
const TOOL_INPUT_CAP = 3000;    // chars kept per tool_use input
const REFRESH_MS = 15000;

// Lines we never need; checked by prefix so we never JSON.parse multi-MB blobs.
const SKIP_PREFIXES = [
  '{"type":"api-request', '{"type":"file-history', '{"type":"atis-latch',
  '{"type":"queue-operation', '{"type":"relocated', '{"type":"tools-used',
  '{"type":"last-prompt', '{"type":"attachment"',
];

export class ChatIndex {
  // roots: () => [{ pc, name, projectsDir, desktopFile?, desktopDir? }] — one per PC.
  // Default: this machine's own Claude folders (or the env-configured mirror).
  constructor({ excludeProjectDirs = [], roots = null } = {}) {
    this.roots = roots || (() => [{ pc: 'local', name: null, projectsDir: PROJECTS_DIR, desktopFile: DESKTOP_FILE, desktopDir: DESKTOP_FILE ? null : DESKTOP_DIR }]);
    this.exclude = new Set(excludeProjectDirs.map((d) => d.toLowerCase()));
    this.files = new Map();      // filePath -> { mtimeMs, size, session }
    this.desktop = new Map();    // cliSessionId -> desktop metadata
    this.lastRefresh = 0;
    this.refreshing = null;
    this.soon = null;    // a re-read asked for by changed()
    this.again = false;  // changed() while a refresh ran: one more pass after it
    this.progress = { done: 0, total: 0, ready: false };
  }

  // One parser per file at a time: incremental parses must not overlap.
  _locked(p, fn) {
    this.locks ||= new Map();
    const prev = this.locks.get(p) || Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(p, next.catch(() => {}));
    return next;
  }

  /** Pick up new lines of one chat right away (used to follow a live chat). */
  async refreshSession(id) {
    for (const [p, f] of this.files) {
      if (f.session?.id !== id) continue;
      return this._locked(p, async () => {
        const cur = this.files.get(p);
        let st;
        try { st = await fsp.stat(p); } catch { return; }
        if (st.size === cur.size) return;
        const prev = st.size > cur.size ? cur.session._state : null;
        const s = await parseSession(p, cur.project, prev);
        s.subagents = cur.session.subagents;
        s.pc = cur.session.pc;
        applyDesktop(s, this.desktop.get(s.id));
        this.files.set(p, { ...cur, size: st.size, mtimeMs: st.mtimeMs, session: s });
      });
    }
  }

  /**
   * A PC just synced a chat that wasn't there before (a new chat, or a newly paired PC's
   * first pass): re-read within a second instead of at the next 15-second refresh. A refresh
   * already under way runs once more when it ends, so files that landed meanwhile show too.
   */
  changed() {
    if (this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = null;
      if (this.refreshing) this.again = true;
      else this.ensureFresh(true);
    }, 500);
  }

  /** A PC was removed: its chats go now, not at the next refresh. */
  dropPc(pc) {
    for (const [p, f] of this.files) if (f.session?.pc === pc) this.files.delete(p);
    this.changed();
  }

  // ---------- public API ----------
  async ensureFresh(force = false) {
    if (!this.refreshing && (force || Date.now() - this.lastRefresh >= REFRESH_MS)) {
      this.refreshing = this._refresh().catch((e) => console.error('index refresh failed:', e.message))
        .finally(() => {
          this.refreshing = null; this.lastRefresh = Date.now();
          if (this.again) { this.again = false; this.changed(); }
        });
    }
    // Once the first full index exists, readers get it straight away and the
    // re-read of changed transcripts finishes in the background. Waiting on it
    // left the chat list blank for minutes when the host was busy.
    if (this.progress.ready && !force) return;
    return this.refreshing;
  }

  sessions() {
    return [...this.files.values()].map((f) => f.session).filter(Boolean);
  }

  /**
   * The earlier transcripts a desktop chat continued from (after compaction or a
   * rewind), oldest first, each cut at the point the next one picked up. Skips any
   * whose messages the newer transcript already carries.
   */
  earlierParts(id) {
    const d = this.desktop.get(id);
    if (!d?.edges?.length) return [];
    const parts = [];
    let cur = id;
    for (let guard = 0; guard < 20; guard++) {
      const edge = d.edges.find((e) => e.to === cur);
      if (!edge) break;
      const prev = this.get(edge.from), next = this.get(cur);
      if (!prev) break;
      const nextIds = new Set((next?.messages || []).slice(0, 400).map((m) => m.uuid));
      const shared = prev.messages.length && nextIds.has(prev.messages[0].uuid);
      if (!shared) {
        let end = prev.messages.length;
        if (edge.at) { const k = prev.messages.findIndex((m) => m.uuid === edge.at); if (k >= 0) end = k + 1; }
        parts.unshift({ session_id: prev.id, end, updated: prev.updated });
      }
      cur = edge.from;
    }
    return parts;
  }

  get(id) {
    for (const f of this.files.values()) if (f.session?.id === id) return f.session;
    return null;
  }

  projects(pc) {
    const m = new Map();
    for (const s of this.sessions()) {
      if (pc && s.pc !== pc) continue;
      const p = m.get(s.project) || { project: s.project, cwd: s.cwd, count: 0 };
      p.count++; m.set(s.project, p);
    }
    return [...m.values()].sort((a, b) => b.count - a.count);
  }

  list({ query, project, pc, since, until, includeArchived = true, limit = 100, offset = 0 } = {}) {
    let out = this.sessions();
    if (pc) out = out.filter((s) => s.pc === pc);
    if (project) out = out.filter((s) => s.project === project);
    if (!includeArchived) out = out.filter((s) => !s.archived);
    if (since) out = out.filter((s) => s.updated >= since);
    if (until) out = out.filter((s) => s.created <= until);
    if (query) {
      const q = query.toLowerCase();
      out = out.filter((s) => (s.title + ' ' + s.firstPrompt + ' ' + s.id).toLowerCase().includes(q));
    }
    out.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
    // Transcripts a desktop chat continued from belong to that chat, not the list.
    const priorOf = new Map();
    for (const d of this.desktop.values()) for (const id of [...(d.prior || []), ...(d.edges || []).map((e) => e.from)]) if (id) priorOf.set(id, d.desktopId);
    return { total: out.length, items: out.slice(offset, offset + limit).map((s) => ({ ...summary(s), ...(priorOf.has(s.id) ? { prior_of: priorOf.get(s.id) } : {}) })) };
  }

  search({ query, regex = false, sessionId, project, pc, roles, since, until, limit = 40, includeTools = true }) {
    if (!query) return { total: 0, hits: [] };
    let re;
    try {
      re = regex ? new RegExp(query, 'i') : null;
    } catch (e) { throw new Error('Bad regex: ' + e.message); }
    const terms = regex ? [] : query.toLowerCase().split(/\s+/).filter(Boolean);
    const sessionsHit = [];
    for (const s of this.sessions()) {
      if (sessionId && s.id !== sessionId) continue;
      if (project && s.project !== project) continue;
      if (pc && s.pc !== pc) continue;
      if (since && s.updated < since) continue;
      if (until && s.created > until) continue;
      const hits = [];
      const pools = [[null, s.messages], ...(s.subagents || []).map((a) => [a.agentId, a.messages])];
      for (const [subagent, messages] of pools) for (const m of messages) {
        if (roles?.length && !roles.includes(m.role)) continue;
        if (!includeTools && m.role === 'tool') continue;
        const hay = m.search;
        let idx = -1;
        if (re) { const r = re.exec(hay); if (r) idx = r.index; }
        else {
          const lc = hay.toLowerCase();
          if (terms.every((t) => lc.includes(t))) idx = lc.indexOf(terms[0]);
        }
        if (idx >= 0) hits.push({ index: m.i, role: m.role, ts: m.ts, ...(subagent ? { subagent_id: subagent } : {}), snippet: snippet(hay, idx) });
      }
      if (hits.length) sessionsHit.push({ s, hits });
    }
    // rank: sessions with more matching messages first, then recency
    sessionsHit.sort((a, b) => b.hits.length - a.hits.length || (b.s.updated || '').localeCompare(a.s.updated || ''));
    const out = [];
    let totalHits = 0;
    for (const { s, hits } of sessionsHit) {
      totalHits += hits.length;
      out.push({ session_id: s.id, title: s.title, project: s.project, updated: s.updated, match_count: hits.length, hits: sessionId ? hits.slice(0, 200) : hits.slice(0, 5) });
    }
    return { total_sessions: out.length, total_hits: totalHits, results: out.slice(0, limit) };
  }

  // ---------- internals ----------
  async _refresh() {
    await this._loadDesktop();
    const files = await this._listFiles();
    const seen = new Set();
    const todo = [];
    for (const f of files) {
      seen.add(f.path);
      const cur = this.files.get(f.path);
      if (!cur || cur.mtimeMs !== f.mtimeMs || cur.size !== f.size || cur.subSig !== f.subSig) todo.push(f);
    }
    for (const p of [...this.files.keys()]) if (!seen.has(p)) this.files.delete(p);
    this.progress.total = files.length;
    this.progress.done = files.length - todo.length;
    // smallest first so the list fills quickly
    todo.sort((a, b) => a.size - b.size);
    const CONC = 4;
    let next = 0;
    await Promise.all(Array.from({ length: CONC }, async () => {
      while (next < todo.length) {
        const f = todo[next++];
        try {
          await this._locked(f.path, async () => {
            const cur = this.files.get(f.path);
            if (cur && cur.size === f.size && cur.subSig === f.subSig) return; // refreshed meanwhile
            // Transcripts only grow: parse just the new bytes when we can.
            const prev = cur?.session?._state && f.size >= cur.size ? cur.session._state : null;
            const session = await parseSession(f.path, f.project, prev);
            session.subagents = cur && cur.subSig === f.subSig && cur.session ? cur.session.subagents : await parseSubagents(f.path);
            session.pc = f.pc;
            this.files.set(f.path, { mtimeMs: f.mtimeMs, size: f.size, subSig: f.subSig, session });
          });
        } catch (e) {
          console.error('parse failed', f.path, e.message);
        }
        this.progress.done++;
      }
    }));
    // apply desktop metadata every refresh (titles change)
    for (const { session } of this.files.values()) if (session) applyDesktop(session, this.desktop.get(session.id));
    this.progress.ready = true;
  }

  async _listFiles() {
    const out = [];
    for (const root of this.roots()) {
    let dirs = [];
    try { dirs = await fsp.readdir(root.projectsDir, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      if (this.exclude.has(d.name.toLowerCase())) continue;
      const dir = path.join(root.projectsDir, d.name);
      let entries = [];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
        const p = path.join(dir, e.name);
        try {
          const st = await fsp.stat(p);
          out.push({ path: p, project: d.name, pc: root.pc, mtimeMs: st.mtimeMs, size: st.size, subSig: await subagentSig(p) });
        } catch { /* vanished */ }
      }
    }
    }
    return out;
  }

  async _loadDesktop() {
    // Rebuilt each pass so deleted desktop chats drop out; built aside and
    // swapped in whole, since requests read it while a refresh runs.
    const map = new Map();
    for (const root of this.roots()) {
      if (root.desktopFile) {
        try {
          const j = JSON.parse(await fsp.readFile(root.desktopFile, 'utf8'));
          for (const [k, v] of Object.entries(j)) map.set(k, { ...v, root: root.desktopFile });
        } catch { for (const [k, v] of this.desktop) if (v.root === root.desktopFile) map.set(k, v); } // mid-sync: keep the last copy
      }
      if (root.desktopDir) await this._walkDesktop(root.desktopDir, map);
    }
    this.desktop = map;
  }

  async _walkDesktop(top, map) {
    const walk = async (dir, depth) => {
      let entries = [];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && depth < 4 && !e.name.startsWith('deleted_')) await walk(p, depth + 1);
        else if (e.isFile() && /^local_.*\.json$/.test(e.name)) {
          try {
            const j = JSON.parse(await fsp.readFile(p, 'utf8'));
            if (j.cliSessionId) map.set(j.cliSessionId, deskMeta(j));
          } catch { /* partial write */ }
        }
      }
    };
    await walk(top, 0);
    const place = desktopSidebar(path.dirname(top));
    const envs = desktopEnvironments(path.dirname(top));
    for (const m of map.values()) {
      if (m.desktopId) Object.assign(m, place(m.desktopId));
      if (m.envId && envs.has(m.envId)) m.envName = envs.get(m.envId);
    }
  }
}

// Desktop-app metadata ChatLens uses to mirror the app's sidebar: folder,
// parent chat, and the earlier transcripts a chat continued from. Kept small:
// the raw files carry large MCP configs and change on every focus.
export function deskMeta(j) {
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

// For the side panel: the session's MCP servers (connected, waiting for sign-in, failed) and its /goal.
function attachmentFacts(s, a) {
  if (a?.type === 'goal_status' && a.condition) s.goal = { text: String(a.condition).slice(0, 600), met: !!a.met };
  if (a?.type !== 'deferred_tools_delta') return;
  const m = s.mcp || (s.mcp = { on: [], auth: [], failed: [] });
  const on = new Set(m.on);
  for (const n of a.addedNames || []) { const x = /^mcp__(.+?)__/.exec(n)?.[1]; if (x) on.add(x); }
  if (Array.isArray(a.needsAuthMcpServers)) m.auth = a.needsAuthMcpServers.map(String).slice(0, 60);
  if (Array.isArray(a.failedMcpServers)) m.failed = a.failedMcpServers.map(String).slice(0, 60);
  m.on = [...on].slice(0, 80);
}

function applyDesktop(s, d) {
  s.desktop = d || null;
  s.archived = !!d?.archived;
  s.title = d?.title || s.customTitle || s.agentName || s.firstPrompt.slice(0, 80) || '(untitled)';
}

function summary(s) {
  return {
    session_id: s.id, title: s.title, project: s.project, cwd: s.cwd,
    created: s.created, updated: s.updated, archived: s.archived,
    messages: s.counts.user + s.counts.assistant, tool_calls: s.counts.tool,
    first_prompt: s.firstPrompt.slice(0, 240), model: s.model, cost_usd: s.costUSD,
    desktop_id: s.desktop?.desktopId || null, fork_of: s.forkOf || null, pc: s.pc || null,
    folder: s.desktop?.folder || null, parent_desktop_id: s.desktop?.parent || null,
    group: s.desktop?.group || undefined, group_order: s.desktop?.group ? s.desktop.groupOrder : undefined, sessions_order: s.desktop?.group ? s.desktop.sessionsOrder : undefined, pinned: s.desktop?.pinned || undefined, prs: s.desktop?.prs?.length ? s.desktop.prs : undefined,
    last_user_at: s.desktop?.lastUserAt ? new Date(s.desktop.lastUserAt).toISOString() : null,
    subagents: (s.subagents || []).length,
  };
}

function snippet(text, idx, radius = 140) {
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + radius);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');
}

export const DECISION_TOOLS = new Set(['AskUserQuestion', 'mcp__ccd_turn__wrap_up']);

const SYS_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

function blockText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => {
    if (b.type === 'text') return b.text;
    if (b.type === 'image') return '[image]';
    if (b.type === 'document') return '[document]';
    return '';
  }).join('\n');
}

function stripEcho(t) {
  if (!t.startsWith('> **You (via ChatLens):**')) return t;
  const lines = t.split('\n');
  let i = 0;
  while (i < lines.length && lines[i].startsWith('>')) i++;
  return lines.slice(i).join('\n').replace(/^\s+/, '');
}

// Lines added and removed by a file edit, for the app-style "Edited 3 files +12 −4" card.
// A plain line count (not a real diff): lines only in the new text are added, only in the old removed.
const lineList = (s) => (typeof s === 'string' && s.length ? s.replace(/\n$/, '').split('\n') : []);
function lineDelta(oldS, newS) {
  const left = new Map();
  for (const l of lineList(oldS)) left.set(l, (left.get(l) || 0) + 1);
  let add = 0;
  for (const l of lineList(newS)) { const n = left.get(l); if (n) left.set(l, n - 1); else add++; }
  let del = 0;
  for (const n of left.values()) del += n;
  return { add, del };
}
export function editStat(name, input) {
  if (!input || typeof input !== 'object') return null;
  const file = input.file_path || input.notebook_path;
  if (!file) return null;
  let d;
  if (name === 'Edit') d = lineDelta(input.old_string, input.new_string);
  else if (name === 'MultiEdit') d = (input.edits || []).reduce((a, x) => { const y = lineDelta(x.old_string, x.new_string); return { add: a.add + y.add, del: a.del + y.del }; }, { add: 0, del: 0 });
  else if (name === 'Write') d = { add: lineList(input.content).length, del: 0, write: true };
  else if (name === 'NotebookEdit') d = { add: lineList(input.new_source).length, del: 0 };
  else return null;
  return { file, ...d };
}

function cap(s, n) {
  return s.length > n ? s.slice(0, n) + `\n…[truncated ${s.length - n} chars]` : s;
}

// Read complete lines from `start`; returns the offset just past the last full
// line, so a half-written (or half-synced) final line is picked up next time.
async function readLinesFrom(file, start, onLine) {
  const fh = await fsp.open(file, 'r');
  try {
    const CHUNK = 8 * 1024 * 1024;
    let pos = start, carry = null;
    for (;;) {
      const buf = Buffer.allocUnsafe(CHUNK);
      const { bytesRead } = await fh.read(buf, 0, CHUNK, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      let data = buf.subarray(0, bytesRead);
      if (carry) { data = Buffer.concat([carry, data]); carry = null; }
      const last = data.lastIndexOf(0x0a);
      if (last < 0) { carry = data; continue; }
      // Byte offset of each line too, so an image in a message can be read back later.
      const base = pos - data.length;
      let at = 0;
      while (at <= last) {
        const nl = data.indexOf(0x0a, at);
        const end = nl > at && data[nl - 1] === 0x0d ? nl - 1 : nl;
        onLine(data.toString('utf8', at, end), base + at, end - at);
        at = nl + 1;
      }
      if (last + 1 < data.length) carry = data.subarray(last + 1);
    }
    return pos - (carry ? carry.length : 0);
  } finally { await fh.close(); }
}

export async function parseSession(file, project, prev = null) {
  const id = path.basename(file, '.jsonl');
  const s = prev?.s || {
    id, file, project, cwd: null, gitBranch: null, model: null,
    created: null, updated: null, customTitle: null, agentName: null, firstPrompt: '',
    messages: [], counts: { user: 0, assistant: 0, tool: 0 }, costUSD: null, forkOf: null,
    title: '', archived: false, desktop: null,
  };
  const byMsgId = prev?.byMsgId || new Map(); // merge streamed assistant chunks sharing message.id (and 'tool:<id>': edits awaiting their result)
  const firstNew = s.messages.length;
  const offset = await readLinesFrom(file, prev?.offset || 0, (line, at, len) => parseLine(s, byMsgId, id, line, at, len));
  for (let k = firstNew; k < s.messages.length; k++) s.messages[k].search ??= s.messages[k].text || '';
  Object.defineProperty(s, '_state', { value: { s, byMsgId, offset }, enumerable: false, configurable: true, writable: true });
  return s;
}

function parseLine(s, byMsgId, id, line, at, len) {
  {
    if (!line || SKIP_PREFIXES.some((p) => line.startsWith(p))) return;
    // A background command or agent finished: note how, keyed by the tool call that started it.
    if (line.includes('<task-notification>')) {
      for (const m of line.matchAll(/<tool-use-id>([\w-]+)<\/tool-use-id>[\s\S]*?<status>(\w+)<\/status>/g)) (s.bgDone ||= {})[m[1]] = m[2];
    }
    let o;
    try { o = JSON.parse(line); } catch { return; }
    // Chain links of the main conversation (every line with a uuid), for edits and rewinds
    // that continue from an earlier point in the same file.
    if (o.uuid && !o.isSidechain) {
      if (!s.links) Object.defineProperty(s, 'links', { value: new Map(), enumerable: false, writable: true });
      s.links.set(o.uuid, o.parentUuid ?? o.logicalParentUuid ?? null);
      s.leaf = o.uuid;
      // A compaction starts a new chain: Claude Code can't resume at a line before it.
      if (!o.parentUuid && o.logicalParentUuid) {
        if (!s.cuts) Object.defineProperty(s, 'cuts', { value: new Set(), enumerable: false, writable: true });
        s.cuts.add(o.uuid);
      }
      const c = o.message?.content;
      if (o.type === 'user' && !o.isMeta && !o.isCompactSummary && (typeof c === 'string' || (Array.isArray(c) && !c.some((b) => b.type === 'tool_result')))) {
        if (!s.prompts) Object.defineProperty(s, 'prompts', { value: new Set(), enumerable: false, writable: true });
        s.prompts.add(o.uuid);
      }
    }
    const t = o.type;
    if (t === 'attachment') attachmentFacts(s, o.attachment);
    // When the previous line was written, so a thinking block's line tells how long Claude thought.
    const prevTs = s._prevTs;
    if (o.timestamp) s._prevTs = o.timestamp;
    // after a compaction the context size is known again at the next reply
    if (t === 'system' && o.subtype === 'compact_boundary' && s.ctx) s.ctx = { ...s.ctx, used: 0, compacted: true, ts: o.timestamp || null };
    if (t === 'system') { systemLine(s, o); return; }
    if (t === 'custom-title') { s.customTitle = o.customTitle; return; }
    if (t === 'agent-name') { s.agentName = o.agentName; return; }
    if (t === 'cost-state') { s.costUSD = o.totalCostUSD; return; }
    if (t === 'summary' && o.summary) { s.customTitle ||= o.summary; return; }
    // A message you sent while Claude was working, which Claude read in the middle of its reply.
    if (t === 'attachment' && o.attachment?.type === 'queued_command' && (o.attachment.commandMode || 'prompt') === 'prompt') {
      const pr = o.attachment.prompt;
      const text = (typeof pr === 'string' ? pr : blockText(pr)).trim();
      if (!text || /^<(task-notification|command-|local-command|bash-)/.test(text)) return;
      if (o.timestamp) s.updated = o.timestamp;
      push(s, { uuid: o.uuid, parent: o.parentUuid || null, ts: o.timestamp, sidechain: !!o.isSidechain, role: 'user', meta: false, midTurn: true, text, search: text });
      s.counts.user++;
      return;
    }
    if (t !== 'user' && t !== 'assistant') return;
    if (o.forkedFrom?.sessionId) s.forkOf ||= o.forkedFrom.sessionId;
    if (o.sessionId && o.sessionId !== id && !s.forkOf) s.forkOf = o.sessionId;
    // A fork's own lines start after the copied history: where it branched off, for "Forked from …".
    if (s.forkOf && s.forkStart == null && o.sessionId === id) { s.forkStart = s.messages.length; s.forkAt = o.parentUuid || null; }
    s.cwd ||= o.cwd;
    if (o.gitBranch) s.gitBranch = o.gitBranch;
    if (o.version) s.version = o.version;
    if (t === 'user' && o.permissionMode) s.permissionMode = o.permissionMode;
    if (o.timestamp) { s.created ||= o.timestamp; s.updated = o.timestamp; }
    const m = o.message || {};
    const base = { uuid: o.uuid, parent: o.parentUuid || null, ts: o.timestamp, sidechain: !!o.isSidechain };

    if (t === 'assistant') {
      if (m.model && m.model !== '<synthetic>') s.model = m.model;
      // How full the context is: the newest main-thread reply's input, cache included.
      const u = m.usage;
      if (u && !o.isSidechain && m.model && m.model !== '<synthetic>') {
        const used = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        if (used > 0) {
          // the first reply of a fresh chat is about what the system prompt, tools and memory take
          if (s.ctx0 === undefined) s.ctx0 = s.counts.user <= 1 ? used : null;
          s.ctx = { used, model: m.model, ts: o.timestamp || null };
        }
      }
      const blocks = Array.isArray(m.content) ? m.content : [];
      let entry = m.id && byMsgId.get(m.id);
      if (!entry) {
        entry = { ...base, role: 'assistant', text: '', tools: [], error: !!o.isApiErrorMessage };
        if (m.id) byMsgId.set(m.id, entry);
        push(s, entry);
        s.counts.assistant++;
      }
      for (const b of blocks) {
        // Replies to relayed messages open with a quote of them for the desktop window; ChatLens already shows the message.
        if (b.type === 'text' && b.text) entry.text += (entry.text ? '\n\n' : '') + (entry.text ? b.text : stripEcho(b.text));
        else if (b.type === 'thinking' || b.type === 'redacted_thinking') {
          // Most thinking is saved without its words; the line's time still says how long it took.
          entry.thought = true;
          if (b.thinking) entry.thinking = (entry.thinking || '') + (entry.thinking ? '\n\n' : '') + b.thinking;
          const ms = prevTs && o.timestamp ? new Date(o.timestamp) - new Date(prevTs) : 0;
          if (ms > 0 && ms < 6 * 3600e3) entry.thinkMs = (entry.thinkMs || 0) + ms;
        }
        else if (b.type === 'tool_use') {
          let input = '';
          try { input = JSON.stringify(b.input); } catch { input = String(b.input); }
          const t = { id: b.id, name: b.name, input: cap(input, TOOL_INPUT_CAP) };
          // Claude's questions and next-step buttons: keep them whole so ChatLens can draw them.
          if (DECISION_TOOLS.has(b.name) && b.input && typeof b.input === 'object') t.full = b.input;
          if (b.input?.run_in_background) { t.bg = true; t.desc = String(b.input.description || b.input.command || b.input.prompt || '').slice(0, 160); }
          const st = editStat(b.name, b.input);
          if (st) { t.stat = st; byMsgId.set('tool:' + b.id, t); } // (so a failed result can take the change back)
          entry.tools.push(t);
          s.counts.tool++;
        }
      }
      entry.search = entry.text + (entry.tools.length ? '\n' + entry.tools.map((x) => x.name + ' ' + x.input).join('\n') : '');
      return;
    }

    // user record: either a human prompt, meta/system content, or tool results
    const content = m.content;
    if (Array.isArray(content) && content.some((b) => b.type === 'tool_result')) {
      for (const b of content) {
        if (b.type !== 'tool_result') return;
        const txt = cap(blockText(b.content), TOOL_RESULT_CAP);
        // A denied or failed edit changed nothing: it isn't one of the chat's outputs or changes.
        const edit = byMsgId.get('tool:' + b.tool_use_id);
        if (edit && b.is_error) { delete edit.stat; edit.failed = true; }
        if (edit) byMsgId.delete('tool:' + b.tool_use_id);
        push(s, { ...base, role: 'tool', toolUseId: b.tool_use_id, isError: !!b.is_error, text: txt, search: txt });
      }
      return;
    }
    // A message relayed from another session (e.g. ChatLens on the phone): show its own words.
    if (o.origin?.kind === 'peer' && typeof o.origin.body === 'string') {
      const body = o.origin.body;
      const clean = body.replace(/^\[(?:Sent by the user from ChatLens|From ChatLens)[\s\S]*?\]\s*\n/, '').trim();
      push(s, { ...base, role: 'user', meta: false, from: o.origin.name || 'another session', text: clean, search: clean });
      s.counts.user++;
      if (!s.firstPrompt) s.firstPrompt = clean.slice(0, 2000);
      return;
    }
    // Pictures attached to the message: remember where the line is so the server can send them.
    const imgs = Array.isArray(content) ? content.filter((b) => b.type === 'image').map((b) => b.source?.media_type || 'image/png') : [];
    let raw = blockText(content);
    if (imgs.length) raw = raw.split('\n').filter((l) => l !== '[image]' && !/^\[Image: source: .*\]$/.test(l.trim())).join('\n');
    if (o.isCompactSummary) {
      // The summary that follows a compaction boundary belongs to that boundary's row.
      const c = s._compactEntry;
      if (c && !c.text && s.messages.length - c.i < 60) { c.text = raw; c.search = raw; return; }
      push(s, { ...base, role: 'summary', text: raw, search: raw });
      return;
    }
    const clean = raw.replace(SYS_REMINDER, '').trim();
    const meta = !!o.isMeta || (!clean && !imgs.length) || /^<(command-|local-command|bash-|task-notification|side-sessions-event|ci-monitor-event)/.test(clean);
    const entry = { ...base, role: 'user', meta, text: raw, search: clean };
    if (imgs.length && at != null) entry.img = { at, len, types: imgs };
    push(s, entry);
    if (!meta) {
      s.counts.user++;
      if (!s.firstPrompt) s.firstPrompt = clean.slice(0, 2000);
    }
  }
}

// Status lines Claude Code writes into the transcript. A compaction becomes its own row
// ("Compacted session · saved 120k tokens"); its summary is filled in when it follows.
function systemLine(s, o) {
  if (o.subtype === 'compact_boundary') {
    const m = o.compactMetadata || {};
    const entry = { uuid: o.uuid, parent: null, ts: o.timestamp, sidechain: !!o.isSidechain, role: 'summary', text: '', search: '',
      compact: { pre: m.preTokens || null, post: m.postTokens || null, trigger: m.trigger || null } };
    push(s, entry);
    s._compactEntry = entry;
  } else if (o.subtype === 'informational' && o.tag === 'compacted_while_away' && s._compactEntry) {
    s._compactEntry.compact.away = true;
  }
}

// Messages you edited: an edit continues from before the old message, so the new one
// has the old one as a sibling on a branch that was left behind. Returns a Set of uuids.
export function editedPrompts(s) {
  const dead = deadBranches(s);
  if (!dead?.size) return null;
  if (s._editedFor === s.links.size) return s._edited;
  const parents = new Set();
  for (const u of dead) if (s.prompts.has(u) && s.links.get(u)) parents.add(s.links.get(u));
  const out = new Set();
  for (const [c, p] of s.links) if (parents.has(p) && !dead.has(c) && s.prompts.has(c)) out.add(c);
  Object.defineProperty(s, '_edited', { value: out, enumerable: false, writable: true, configurable: true });
  Object.defineProperty(s, '_editedFor', { value: s.links.size, enumerable: false, writable: true, configurable: true });
  return out;
}

function subagentDir(file) {
  return path.join(file.slice(0, -'.jsonl'.length), 'subagents');
}

async function subagentSig(file) {
  try {
    const names = (await fsp.readdir(subagentDir(file))).filter((n) => n.endsWith('.jsonl'));
    let sig = names.length + ':';
    for (const n of names) { const st = await fsp.stat(path.join(subagentDir(file), n)); sig += st.size + ','; }
    return sig;
  } catch { return ''; }
}

async function parseSubagents(file) {
  const dir = subagentDir(file);
  let names = [];
  try { names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.jsonl')); } catch { return []; }
  const out = [];
  for (const n of names) {
    const agentId = n.replace(/^agent-/, '').replace(/\.jsonl$/, '');
    let meta = {};
    try { meta = JSON.parse(await fsp.readFile(path.join(dir, n.replace(/\.jsonl$/, '.meta.json')), 'utf8')); } catch { /* none */ }
    try {
      const sub = await parseSession(path.join(dir, n), null);
      out.push({ agentId, description: meta.description || sub.firstPrompt.slice(0, 80), agentType: meta.agentType || null,
        created: sub.created, updated: sub.updated, counts: sub.counts, messages: sub.messages });
    } catch { /* skip */ }
  }
  out.sort((a, b) => (a.created || '').localeCompare(b.created || ''));
  return out;
}

function push(s, entry) {
  entry.i = s.messages.length;
  s.messages.push(entry);
}

// Render a slice of a session as plain text for the model.
export function renderForModel(s, { start = 0, count = 40, includeTools = true, maxChars = 3000, includeMeta = false } = {}) {
  const msgs = s.messages.slice(start, start + count);
  const lines = [];
  for (const m of msgs) {
    if (m.role === 'user' && m.meta && !includeMeta) continue;
    if (m.role === 'tool' && !includeTools) continue;
    const ts = m.ts ? m.ts.replace('T', ' ').slice(0, 19) : '';
    const tag = m.sidechain ? ' (subagent)' : '';
    if (m.role === 'user') lines.push(`[#${m.i} USER ${ts}${tag}]\n${cap(includeMeta ? m.text : m.search, maxChars)}`);
    else if (m.role === 'summary') lines.push(`[#${m.i} COMPACTION SUMMARY ${ts}]\n${cap(m.text, maxChars)}`);
    else if (m.role === 'assistant') {
      let body = m.text ? cap(m.text, maxChars) : '';
      if (includeTools && m.tools.length) body += (body ? '\n' : '') + m.tools.map((x) => `→ ${x.name} ${cap(x.input, Math.min(maxChars, 800))}`).join('\n');
      if (body) lines.push(`[#${m.i} CLAUDE ${ts}${tag}]\n${body}`);
    } else if (m.role === 'tool') lines.push(`[#${m.i} TOOL RESULT${m.isError ? ' (error)' : ''}]\n${cap(m.text, Math.min(maxChars, 1500))}`);
  }
  return lines.join('\n\n');
}

// Lines Claude Code can still resume at (--resume-session-at): the chain from the newest
// line back to the latest compaction. Earlier lines are only in the file. Returns a Set, or
// null when the chat was never compacted (everything is reachable).
export function resumable(s) {
  if (!s.links || !s.leaf || !s.cuts?.size) return null;
  if (s._reachFor === s.links.size) return s._reach;
  const out = new Set();
  for (let u = s.leaf, guard = 0; u && guard < 1e6; u = s.links.get(u), guard++) { out.add(u); if (s.cuts.has(u)) break; }
  Object.defineProperty(s, '_reach', { value: out, enumerable: false, writable: true, configurable: true });
  Object.defineProperty(s, '_reachFor', { value: s.links.size, enumerable: false, writable: true, configurable: true });
  return out;
}

// Entries an edit or rewind replaced: when the conversation continued from an earlier
// point of the same file, the turns of the branch it left behind. A branch point is a
// line with two or more children where one is a message you typed; the branch kept is
// the one leading to the newest line. Returns a Set of dead uuids, or null.
export function deadBranches(s) {
  if (!s.links || !s.prompts?.size || !s.leaf) return null;
  if (s._deadFor === s.links.size) return s._dead;
  const kids = new Map();
  for (const [u, p] of s.links) { if (p) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(u); } }
  const live = new Set();
  for (let u = s.leaf, guard = 0; u && guard < 1e6; u = s.links.get(u), guard++) live.add(u);
  let dead = null;
  for (const [p, cs] of kids) {
    if (cs.length < 2 || !live.has(p) || !cs.some((c) => s.prompts.has(c))) continue;
    for (const c of cs) {
      if (live.has(c)) continue;
      dead ||= new Set();
      const stack = [c];
      while (stack.length) { const u = stack.pop(); if (dead.has(u)) continue; dead.add(u); for (const k of kids.get(u) || []) stack.push(k); }
    }
  }
  Object.defineProperty(s, '_dead', { value: dead, enumerable: false, writable: true, configurable: true });
  Object.defineProperty(s, '_deadFor', { value: s.links.size, enumerable: false, writable: true, configurable: true });
  return dead;
}
