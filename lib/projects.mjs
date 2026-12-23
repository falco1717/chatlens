// Projects, the server's side: which folders are projects (data/projects.json), which chats belong to
// each, and the /api/projects routes. The git work happens on the project's PC (lib/pcprojects.mjs).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normFolder, folderKey, within, cloneUrlProblem } from './pcprojects.mjs';

const ID = /^[0-9a-f]{12}$/;
const SID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneLine = (s, n) => String(s ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
export const folderName = (f) => String(f || '').split(/[\\/]/).filter(Boolean).pop() || String(f || '');
/** An outside link kept with a project (a claude.ai project, an issue board): https, with no sign-in in it. '' = none, null = not one. */
export function cleanLink(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  try { const u = new URL(s); return u.protocol === 'https:' && !u.username && !u.password && u.href.length <= 500 ? u.href : null; } catch { return null; }
}

// ---------- the store ----------
// { id, name, pc, folder, link?, chats: [added by hand], removed: ["not part of this project"], created, handoff? }
// The project's instructions are not here: they are the folder's CLAUDE.md, so every tool reads the same ones.
export class ProjectStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'projects.json');
    let j; try { j = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { j = null; }
    this.items = (Array.isArray(j) ? j : []).filter((p) => p && ID.test(p.id) && normFolder(p.folder)).map((p) => ({ ...p, chats: Array.isArray(p.chats) ? p.chats : [], removed: Array.isArray(p.removed) ? p.removed : [] }));
  }
  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.items, null, 1));
    fs.renameSync(this.file + '.tmp', this.file);
  }
  get(id) { return this.items.find((p) => p.id === id) || null; }
  at(pc, folder) { const k = folderKey(folder); return this.items.find((p) => p.pc === pc && folderKey(p.folder) === k) || null; }
  add({ name, pc, folder, link }) {
    const p = { id: crypto.randomBytes(6).toString('hex'), name: oneLine(name, 80) || folderName(folder), pc, folder: normFolder(folder), link: cleanLink(link) || undefined, chats: [], removed: [], created: new Date().toISOString() };
    this.items.push(p); this.save();
    return p;
  }
  remove(id) { const n = this.items.length; this.items = this.items.filter((p) => p.id !== id); if (this.items.length !== n) this.save(); return this.items.length !== n; }
  /** "Move to project" / "Not part of this project". Moving takes a chat out of a project it was added to by hand.
   *  own: chats that belong anyway (they run or edited files there), which needn't be kept as added. */
  setChats(id, ids, on, own = new Set()) {
    const p = this.get(id);
    for (const sid of ids) {
      for (const q of on ? this.items : [p]) q.chats = q.chats.filter((x) => x !== sid);
      p.removed = p.removed.filter((x) => x !== sid);
      if (!on) p.removed.push(sid); else if (!own.has(sid)) p.chats.push(sid);
    }
    this.save();
  }
}

// ---------- which chats belong ----------
// Folders a chat edited files in, from what the index already holds. Worked out again only when the chat grew.
const editedCache = new WeakMap(); // session -> { key, dirs: Map(folder key -> { dir, ts, n }) }
export function editedFolders(s) {
  const key = `${s.messages.length}|${s.updated}|${(s.subagents || []).reduce((n, a) => n + a.messages.length, 0)}`;
  const hit = editedCache.get(s);
  if (hit?.key === key) return hit.dirs;
  const dirs = new Map(), files = new Map();
  for (const list of [s.messages, ...(s.subagents || []).map((a) => a.messages)]) {
    for (const m of list) {
      if (m.role !== 'assistant' || !m.tools?.length) continue;
      for (const t of m.tools) {
        const f = t.stat?.file;
        if (!f) continue;
        let d = files.get(f);
        if (d === undefined) {
          const n = normFolder(f);
          const cut = n ? Math.max(n.lastIndexOf('\\'), n.lastIndexOf('/')) : -1;
          d = cut > 0 ? normFolder(n.slice(0, cut + 1)) : null;
          files.set(f, d);
        }
        if (!d) continue;
        const k = folderKey(d), e = dirs.get(k) || { dir: d, ts: '', n: 0 };
        e.n++; if ((m.ts || '') > e.ts) e.ts = m.ts;
        dirs.set(k, e);
      }
    }
  }
  editedCache.set(s, { key, dirs });
  return dirs;
}
/** The project's chats: [{ id, why }], why = added (by hand) | folder (runs there) | edited (changed files there). */
export function chatsOf(project, sessions) {
  const removed = new Set(project.removed), added = new Set(project.chats);
  const base = folderKey(project.folder), sep = base?.includes('\\') ? '\\' : '/';
  const below = base?.endsWith(sep) ? base : base + sep;
  const out = [];
  for (const s of sessions) {
    if (s.pc !== project.pc || removed.has(s.id)) continue;
    if (added.has(s.id)) { out.push({ id: s.id, why: 'added' }); continue; }
    if (within(project.folder, s.cwd) || (s.desktop?.folder && within(project.folder, s.desktop.folder))) { out.push({ id: s.id, why: 'folder' }); continue; }
    for (const k of editedFolders(s).keys()) if (k === base || k.startsWith(below)) { out.push({ id: s.id, why: 'edited' }); break; }
  }
  return out;
}

// ---------- folders to offer ----------
// Where chats ran and where they changed files, newest first (not hidden, temporary or app-data folders); the PC then says which exist and which are repositories.
const NOT_OFFERED = /[\\/](?:\.[^\\/]+|node_modules|scratch-workspaces|AppData)(?:[\\/]|$)|^\/(?:tmp|private\/tmp|var\/folders)(?:\/|$)/i;
export function knownFolders(sessions, pc) {
  const m = new Map();
  const add = (dir, ts, s, ran) => {
    const d = normFolder(dir);
    if (!d || NOT_OFFERED.test(d) || /^(?:[A-Za-z]:\\|\/)$/.test(d)) return;
    const k = folderKey(d), e = m.get(k) || { dir: d, ts: '', chats: new Set(), ran: false, under: null };
    if ((ts || '') > e.ts) e.ts = ts || '';
    if (ran) e.ran = true; else if (within(s.cwd, d)) e.under = normFolder(s.cwd);
    e.chats.add(s.id); m.set(k, e);
  };
  for (const s of sessions) {
    if (s.pc !== pc) continue;
    add(s.desktop?.folder || s.cwd, s.updated, s, true);
    for (const e of editedFolders(s).values()) add(e.dir, e.ts, s, false);
  }
  return [...m.values()].sort((a, b) => b.ts.localeCompare(a.ts));
}
/** known + what the PC said about each -> one row per repository, then other folders. */
export function offerFolders(known, checked) {
  const says = new Map(checked.map((c) => [folderKey(c.dir), c]));
  const rows = new Map();
  for (const k of known) {
    const c = says.get(folderKey(k.dir));
    if (!c || c.gone) continue;
    let dir = c.root || k.dir;
    // Not a repository: the folder just below where the chat ran, not every subfolder it touched.
    if (!c.root && !k.ran && k.under && !within(k.dir, k.under)) {
      const sep = k.under.includes('\\') ? '\\' : '/', from = k.under.endsWith(sep) ? k.under : k.under + sep;
      dir = from + k.dir.slice(from.length).split(sep)[0];
    }
    const key = folderKey(dir), r = rows.get(key) || { folder: dir, name: folderName(dir), repo: !!c.root, worktree: c.worktree || undefined, chats: new Set(), last: '' };
    k.chats.forEach((x) => r.chats.add(x)); if (k.ts > r.last) r.last = k.ts;
    rows.set(key, r);
  }
  return [...rows.values()].map((r) => ({ ...r, chats: r.chats.size })).sort((a, b) => (b.repo - a.repo) || (!!a.worktree - !!b.worktree) || b.last.localeCompare(a.last)).slice(0, 60);
}

// ---------- routes: /api/projects… ----------
// ctx: { store, index, json, readBody, pcJob, pcs: () => [{ id, name, online }], running: () => Set(session ids with a reply running from here) }
const statusCache = new Map(); // project|kind -> { at, p }
const working = new Map();     // project id -> what a pull, switch or fetch is doing
const clones = new Map();      // clone id -> { state, detail, project, at }
const BRANCH = /^(?!-)[^\s~^:?*[\\\x00-\x1f\x7f]{1,240}$/;
const forget = (id) => { for (const k of statusCache.keys()) if (k.startsWith(id + '|')) statusCache.delete(k); };

export async function handleProjects(req, res, p, url, ctx) {
  const { store, index, json, readBody } = ctx;
  const pcs = ctx.pcs();
  const pcOf = (id) => pcs.find((x) => x.id === id) || null;
  const view = (x, sessions) => {
    const chats = chatsOf(x, sessions), byId = new Map(sessions.map((s) => [s.id, s]));
    const last = chats.reduce((m, c) => { const u = byId.get(c.id)?.updated || ''; return u > m ? u : m; }, '');
    return { id: x.id, name: x.name, pc: x.pc, pc_name: pcOf(x.pc)?.name || null, online: !!pcOf(x.pc)?.online, folder: x.folder, link: x.link || null, created: x.created, handoff: x.handoff || null, chats, last: last || null };
  };
  // One git job on the project's PC. Never throws: what went wrong comes back as { ok: false, code, detail }.
  const onPc = async (pcId, job) => {
    const pc = pcOf(pcId);
    if (!pc) return { ok: false, code: 'nopc', detail: 'The PC this project is on was removed from ChatLens.' };
    if (!pc.online) return { ok: false, code: 'offline', detail: `${pc.name} isn't connected to ChatLens right now.` };
    let r;
    try { r = await ctx.pcJob({ kind: 'project', ...job, pcId }); } catch (e) { r = { ok: false, detail: String(e.message || e) }; }
    if (r.code === 'old-agent' || /doesn't know '/.test(r.detail || '')) return { ok: false, code: 'old-agent', detail: `Update the ChatLens agent on ${pc.name}: it is from before Projects. An installed agent updates itself once nothing is running there; if this stays, run the command from Settings → PCs → Add a PC on it again. An agent run from a git checkout needs the checkout updated and a restart.` };
    if (/did not pick this up/.test(r.detail || '')) return { ok: false, code: 'offline', detail: `${pc.name} didn't answer. Is it on and signed in?` };
    const { type, kind, ...out } = r;
    return out;
  };
  const statusOf = (x, { brief, fresh }) => {
    const key = `${x.id}|${brief ? 'brief' : 'full'}`, hit = statusCache.get(key);
    if (hit && Date.now() - hit.at < (fresh ? 1000 : brief ? 15e3 : 6e3)) return hit.p;
    const job = onPc(x.pc, { what: 'status', folder: x.folder, brief, handoff: brief ? undefined : x.handoff });
    statusCache.set(key, { at: Date.now(), p: job });
    job.then((r) => { if (!r.ok) statusCache.delete(key); });
    return job;
  };
  // A folder on a PC becomes a project once the PC says it is there.
  const addFolder = async ({ name, pc, folder, link }) => {
    const f = normFolder(folder);
    if (!f) return { error: 'Type the full path of the folder on the PC, like C:\\Projects\\my-app.' };
    if (cleanLink(link) === null) return { error: 'The link must be an https:// address.' };
    const had = store.at(pc, f);
    if (had) return { had };
    const st = await onPc(pc, { what: 'status', folder: f, brief: true });
    if (!st.ok) return { error: st.detail };
    if (!st.exists) return { error: `${f} doesn't exist on ${pcOf(pc).name}.` };
    return store.at(pc, f) ? { had: store.at(pc, f) } : { project: store.add({ name, pc, folder: f, link }) };
  };
  const pickPc = (id) => (id ? pcOf(String(id)) : pcs.length === 1 ? pcs[0] : null);

  if (p === '/api/projects' && req.method === 'GET') {
    await index.ensureFresh();
    const sessions = index.sessions();
    return json(res, 200, { projects: store.items.map((x) => view(x, sessions)) });
  }
  if (p === '/api/projects' && req.method === 'POST') {
    const b = await readBody(req), pc = pickPc(b.pc);
    if (!pc) return json(res, 400, { error: 'Pick the PC the folder is on.' });
    const r = await addFolder({ name: b.name, pc: pc.id, folder: b.folder, link: b.link });
    if (r.error) return json(res, 400, { error: r.error });
    return json(res, 200, { project: view(r.project || r.had, index.sessions()), existed: !!r.had });
  }
  // Folders ChatLens knows from your chats, for "Add a project".
  if (p === '/api/projects/suggest' && req.method === 'GET') {
    const pc = pickPc(url.searchParams.get('pc'));
    if (!pc) return json(res, 400, { error: 'Pick a PC.' });
    await index.ensureFresh();
    const known = knownFolders(index.sessions(), pc.id).slice(0, 600);
    const r = await onPc(pc.id, { what: 'folders', dirs: known.map((k) => k.dir) });
    if (!r.ok) return json(res, 409, { error: r.detail });
    return json(res, 200, { folders: offerFolders(known, r.folders || []).map((f) => ({ ...f, project: store.at(pc.id, f.folder)?.id })) });
  }
  // Cloning can take minutes: it runs on its own and the page asks how it is going.
  if (p === '/api/projects/clone' && req.method === 'POST') {
    const b = await readBody(req), pc = pickPc(b.pc);
    if (!pc) return json(res, 400, { error: 'Pick the PC to clone to.' });
    const repo = String(b.url || '').trim(), folder = normFolder(b.folder);
    const bad = cloneUrlProblem(repo) || (folder ? null : 'Type the full path of a new folder on the PC, like C:\\Projects\\my-repo.');
    if (bad) return json(res, 400, { error: bad });
    if ([...clones.values()].some((c) => c.state === 'running' && c.key === `${pc.id}|${folderKey(folder)}`)) return json(res, 409, { error: 'That folder is being cloned into already.' });
    const id = crypto.randomUUID(), c = { state: 'running', key: `${pc.id}|${folderKey(folder)}`, at: Date.now() };
    clones.set(id, c);
    for (const [k, v] of clones) if (v.state !== 'running' && Date.now() - v.at > 3600e3) clones.delete(k);
    onPc(pc.id, { what: 'clone', url: repo, folder }).then(async (r) => {
      if (!r.ok) return Object.assign(c, { state: 'failed', detail: r.detail, code: r.code, at: Date.now() });
      const a = await addFolder({ name: b.name, pc: pc.id, folder });
      Object.assign(c, a.error ? { state: 'failed', detail: `Cloned, but not added as a project: ${a.error}` } : { state: 'done', project: (a.project || a.had).id }, { at: Date.now() });
    }).catch((e) => Object.assign(c, { state: 'failed', detail: String(e.message || e), at: Date.now() }));
    return json(res, 200, { clone: id });
  }
  let m = p.match(/^\/api\/projects\/clone\/([\w-]{36})$/);
  if (m && req.method === 'GET') { const c = clones.get(m[1]); return c ? json(res, 200, { state: c.state, detail: c.detail, code: c.code, project: c.project }) : json(res, 404, { error: 'not found' }); }

  m = p.match(/^\/api\/projects\/([0-9a-f]{12})(?:\/([a-z]+))?$/);
  const x = m && store.get(m[1]);
  if (!x) return json(res, 404, { error: 'That project isn\'t in ChatLens any more.' });
  const what = m[2] || '';
  if (!what) {
    if (req.method === 'GET') { await index.ensureFresh(); return json(res, 200, view(x, index.sessions())); }
    // Only the entry in ChatLens goes; the folder, its repository and its chats stay as they are.
    if (req.method === 'DELETE') { store.remove(x.id); forget(x.id); return json(res, 200, { ok: true }); }
    if (req.method === 'PUT') {
      const b = await readBody(req);
      if (b.name !== undefined) { const n = oneLine(b.name, 80); if (!n) return json(res, 400, { error: 'Type a name.' }); x.name = n; }
      if (b.link !== undefined) { const l = cleanLink(b.link); if (l === null) return json(res, 400, { error: 'The link must be an https:// address.' }); x.link = l || undefined; }
      store.save();
      return json(res, 200, view(x, index.sessions()));
    }
  }
  if (what === 'status' && req.method === 'GET') return json(res, 200, await statusOf(x, { brief: url.searchParams.has('brief'), fresh: url.searchParams.has('fresh') }));
  if (what === 'chats' && req.method === 'POST') {
    const b = await readBody(req), ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter((id) => SID.test(id));
    if (!ids.length) return json(res, 400, { error: 'No chat given.' });
    if (b.on !== false && ids.some((id) => { const s = index.get(id); return s && s.pc !== x.pc; })) return json(res, 400, { error: `That chat is on another PC than ${x.name}.` });
    store.setChats(x.id, ids, b.on !== false, new Set(chatsOf({ ...x, chats: [], removed: [] }, index.sessions()).map((c) => c.id)));
    return json(res, 200, view(x, index.sessions()));
  }
  // What was handed off last, so the page can say whether it went out and offer the message to send.
  if (what === 'handoff' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.clear === true) delete x.handoff;
    else {
      if (!BRANCH.test(b.branch || '')) return json(res, 400, { error: 'That isn\'t a branch name.' });
      x.handoff = { branch: b.branch, session: SID.test(b.session || '') ? b.session : null, at: new Date().toISOString() };
    }
    store.save(); forget(x.id);
    return json(res, 200, { ok: true });
  }
  // The folder's CLAUDE.md and the other instruction files Claude Code loads there (the /memory editor).
  if (what === 'memory' && (req.method === 'GET' || req.method === 'PUT')) {
    const st = await statusOf(x, { brief: true });
    if (!st.ok || !st.exists) return json(res, 409, { error: st.detail || 'The project\'s folder isn\'t on the PC any more.' });
    try {
      if (req.method === 'PUT') {
        const b = await readBody(req);
        const r = await ctx.pcJob({ kind: 'memory-save', cwd: x.folder, path: String(b.path || ''), text: String(b.text ?? ''), pcId: x.pc });
        forget(x.id);
        return json(res, r.ok ? 200 : 409, r.ok ? { ok: true, detail: r.detail } : { error: r.detail });
      }
      const r = await ctx.pcJob({ kind: 'memory', cwd: x.folder, pcId: x.pc });
      return json(res, r.ok ? 200 : 409, r.ok ? { files: r.files } : { error: r.detail });
    } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
  }
  // fetch: ask the remote what is new, then say what picking up would do. preview: the same without asking.
  // take: pull fast-forward, or switch to a pushed branch. The PC checks again and refuses when it isn't safe.
  if ((what === 'fetch' || what === 'take') && req.method === 'POST' || (what === 'preview' && req.method === 'GET')) {
    const b = req.method === 'POST' ? await readBody(req) : { branch: url.searchParams.get('branch') || undefined };
    if (b.branch !== undefined && !BRANCH.test(String(b.branch))) return json(res, 400, { error: 'That isn\'t a branch name.' });
    const ids = chatsOf(x, index.sessions()).map((c) => c.id);
    if (what === 'take') {
      const run = ctx.running(), here = ids.find((id) => run.has(id));
      if (here) return json(res, 409, { error: 'Claude is working in one of this project\'s chats right now. Try again once it finishes.', code: 'busy' });
    }
    if (what !== 'preview' && working.has(x.id)) return json(res, 409, { error: `ChatLens is already ${working.get(x.id)} for this project.`, code: 'busy' });
    if (what !== 'preview') working.set(x.id, what === 'fetch' ? 'checking for new work' : 'pulling');
    try {
      const r = await onPc(x.pc, { what, folder: x.folder, branch: b.branch, ids, preview: what === 'fetch' || undefined });
      if (what !== 'preview') forget(x.id);
      return json(res, r.ok ? 200 : 409, r.ok ? r : { error: r.detail, code: r.code });
    } finally { if (what !== 'preview') working.delete(x.id); }
  }
  return json(res, 405, { error: 'unknown request' });
}
