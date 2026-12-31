// The sidebar's per-chat status (like the desktop app's: awaiting, running, unread,
// error, PR, archived) and ChatLens's own sidebar state: pins, archive, unread,
// "completed", hidden chats, sections, nesting and renames. Kept on the server
// (data/sidebar.json) so it follows you from the PC to the phone.
import fs from 'node:fs';
import path from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ms = (x) => (typeof x === 'number' ? x : Date.parse(x || '') || 0);
const oneLine = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

export class SidebarState {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'sidebar.json');
    let j = {};
    try { j = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; } catch { j = {}; }
    // since: chats that finished before ChatLens started tracking are not "unread".
    this.s = { since: new Date().toISOString(), pins: {}, archived: {}, unread: {}, seen: {}, completed: {}, hidden: {}, titles: {}, sections: [], assign: {}, nest: {}, ...j };
    this.s.nest ||= {};
    if (!j.since) this.save();
  }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.s));
      fs.renameSync(tmp, this.file);
    }, 200);
  }
}

// What the end of a transcript says: a question or plan waiting, the last turn's error,
// a next-step box still asking, the last thing you typed.
function tailFacts(s) {
  const msgs = s.messages || [];
  const answered = new Set();
  const out = { ask: null, error: null, lastUser: null, lastAssistant: null, endsOnReply: false, uuids: new Set() };
  for (let k = msgs.length - 1, n = 0; k >= 0 && n < 400; k--, n++) {
    const m = msgs[k];
    if (m.sidechain) continue;
    if (m.uuid && m.role !== 'user') out.uuids.add(m.uuid);
    if (m.role === 'tool') { if (m.toolUseId) answered.add(m.toolUseId); continue; }
    if (m.role === 'summary' || (m.role === 'user' && m.meta)) continue;
    if (m.role === 'user') { out.lastUser = m; break; }
    if (m.role !== 'assistant') continue;
    if (!out.lastAssistant) {
      out.lastAssistant = m;
      out.endsOnReply = !!m.text && !m.tools.some((t) => !answered.has(t.id));
      if (m.error) out.error = oneLine(m.text, 300) || 'Something went wrong';
    }
    for (const t of m.tools || []) {
      if (out.ask) break;
      if (t.name === 'AskUserQuestion' && !answered.has(t.id)) out.ask = { kind: 'question', text: oneLine(t.full?.questions?.[0]?.question) || 'Asked a question' };
      else if (t.name === 'ExitPlanMode' && !answered.has(t.id)) out.ask = { kind: 'plan', text: 'Plan ready for review' };
      else if (t.name === 'mcp__ccd_turn__wrap_up' && (t.full?.ask || t.full?.next_ask)) out.ask = { kind: 'standing', text: oneLine(t.full.ask || t.full.next_ask), at: m.ts };
    }
  }
  return out;
}

/**
 * Adds `row` (status for the sidebar) to each chat list item and applies ChatLens's own
 * pins, archive, sections, hidden flag and renames.
 * facts(sid) -> { running, prompts: [{kind, tool}], error, errorAt } from replies run here.
 */
export function decorateRows(items, { state, sessions, live, facts, titleOf }) {
  const st = state.s;
  const since = ms(st.since);
  const liveBy = new Map((live || []).map((x) => [x.sessionId, x]));
  for (const x of items) {
    const s = sessions.get(x.session_id);
    const d = s?.desktop || {};
    const id = x.session_id;
    const f = facts(id) || {};
    const l = liveBy.get(id);
    const tf = s ? tailFacts(s) : { uuids: new Set() };
    // Renamed here: shown until a newer name comes from the desktop app.
    if (s && titleOf) x.title = titleOf(s);
    x.pinned = id in st.pins ? !!st.pins[id] || undefined : (x.pinned || d.starred) || undefined;
    x.archived = id in st.archived ? !!st.archived[id] : !!x.archived;
    if (st.hidden[id]) x.hidden = true;
    // Nest under another chat (or '' = taken out from under the desktop app's parent).
    if (id in st.nest) { if (st.nest[id]) x.nest_parent = st.nest[id]; else x.nest_detached = true; }
    if (id in st.assign) { if (st.assign[id]) { x.group = st.assign[id]; x.section = st.assign[id]; } else { delete x.group; x.section = null; } }

    // Awaiting: a permission card from a reply run here, a question or plan at the end, a next-step box asking.
    let ask = null;
    const prompt = (f.prompts || [])[0];
    if (prompt) ask = { kind: prompt.kind === 'question' ? 'question' : prompt.kind === 'plan' ? 'plan' : 'permission', text: prompt.kind === 'question' ? 'Waiting for your answer' : prompt.kind === 'plan' ? 'Plan ready for review' : `Needs approval · ${prompt.tool || 'a tool'}` };
    else if (l?.status === 'waiting') ask = { kind: 'permission', text: 'Needs approval' };
    else if (tf.ask) ask = tf.ask;
    else if (d.ask?.at && (!tf.lastUser || ms(tf.lastUser.ts) < d.ask.at)) ask = { kind: 'standing', text: d.pts?.needs || 'Waiting for your answer', at: d.ask.at };
    else if (d.pts?.cat === 'blocked' && d.pts.needs && ptsCurrent(d, tf, s)) ask = { kind: 'standing', text: oneLine(d.pts.needs), at: ms(s?.updated) || d.lastActivityAt }; // (the app's own time moves whenever the chat is opened there)
    // "Mark as completed" puts a standing ask away.
    if (ask?.kind === 'standing' && ms(st.completed[id]) >= ms(ask.at)) ask = null;

    const running = !!f.running || l?.status === 'busy';
    const error = !running && !ask ? (f.error && ms(f.errorAt) >= ms(s?.updated) - 5000 ? f.error : tf.error) : null;
    const read = Math.max(since, ms(st.seen[id]), d.focusedAt || 0);
    const unread = !running && !ask && (!!st.unread[id] || (!error && tf.endsOnReply && ms(s?.updated) > read));
    const state_ = ask ? 'awaiting' : running ? 'running' : unread ? 'unread' : error ? 'error' : 'idle';
    // The optional second line: status word, summary, (folder is added by the page).
    let word = null, text = '';
    if (state_ === 'awaiting') { word = 'Waiting'; text = ask.text; }
    else if (state_ === 'running') word = 'Working';
    else {
      if (state_ === 'error') word = 'Error';
      text = (d.pts?.detail && ptsCurrent(d, tf, s) ? oneLine(d.pts.detail) : '') || (state_ === 'error' ? oneLine(error) : '') || oneLine(tf.lastUser?.search || tf.lastUser?.text);
      if (state_ === 'unread' && !text) word = 'Done';
    }
    x.row = { state: state_, ask: ask?.kind || null, word, text, error: error || undefined, unread: unread || undefined, explicitUnread: !!st.unread[id] || undefined, completable: ask?.kind === 'standing' || undefined };
  }
  return items;
}
// The desktop app's summary is about the turn it names; a later turn (from ChatLens) makes it stale.
function ptsCurrent(d, tf, s) {
  const pts = d.pts;
  // You wrote after the app last touched the chat. (The message it names can't always be found here:
  // the parts of one reply are read as one message, under the first part's id.)
  if (d.lastActivityAt && ms(tf.lastUser?.ts) > d.lastActivityAt) return false;
  if (!pts.of || tf.uuids.has(pts.of)) return true;
  return !(s?.messages || []).some((m) => m.uuid === pts.of); // before your last message: a newer turn exists
}

// ---- the API: POST /api/sidebar/<action> ----
// ctx: { state, index, pcJob, liveSessions, readBody, json, sessions() }
const SECTION = (v) => typeof v === 'string' && v.trim() && v.trim().length <= 60;
export async function handleSidebar(req, res, p, ctx) {
  const { state, json } = ctx;
  const st = state.s;
  if (p === '/api/sidebar' && req.method === 'GET') return json(res, 200, { sections: st.sections });
  const m = p.match(/^\/api\/sidebar\/export\/([\w-]+)$/);
  if (m) {
    const s = ctx.index.get(m[1]);
    if (!s) return json(res, 404, { error: 'not found' });
    const body = exportMarkdown(s, ctx.titleOf(s));
    const name = (ctx.titleOf(s) || s.id).replace(/[^\w .-]+/g, '').trim().slice(0, 80) || s.id;
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${name}.md"` });
    return res.end(body);
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
  const b = await ctx.readBody(req);
  const ids = (Array.isArray(b.ids) ? b.ids : [b.session_id]).filter((x) => UUID.test(String(x || '')));
  const action = p.slice('/api/sidebar/'.length);
  const now = new Date().toISOString();
  const set = (map, v) => { for (const id of ids) { if (v === undefined) delete map[id]; else map[id] = v; } };
  switch (action) {
    // on: null goes back to the desktop app's own pin / archive.
    case 'pin': set(st.pins, b.on === null ? undefined : b.on !== false); break;
    case 'archive': set(st.archived, b.on === null ? undefined : b.on === false ? false : now); break;
    case 'unread': if (b.on === false) { set(st.unread, undefined); set(st.seen, b.updated || now); } else set(st.unread, true); break;
    case 'seen': set(st.unread, undefined); for (const id of ids) if (ms(b.updated) > ms(st.seen[id])) st.seen[id] = b.updated; break;
    case 'completed': set(st.completed, b.on === false ? undefined : now); break;
    case 'hide': set(st.hidden, b.on === false ? undefined : now); break;
    case 'section': {
      if (b.name != null && !SECTION(b.name)) return json(res, 400, { error: 'Section names can be 1 to 60 characters.' });
      const name = b.name == null ? null : b.name.trim();
      if (name && !st.sections.some((x) => x.name === name)) st.sections.push({ name, at: now });
      set(st.assign, name);
      break;
    }
    case 'new-section': {
      if (!SECTION(b.name)) return json(res, 400, { error: 'Section names can be 1 to 60 characters.' });
      if (!st.sections.some((x) => x.name === b.name.trim())) st.sections.push({ name: b.name.trim(), at: now });
      break;
    }
    case 'nest': {
      // parent: a chat id to nest under, '' to detach to the top level, null to go back to the desktop app's own nesting.
      if (b.parent != null && b.parent !== '' && (!UUID.test(String(b.parent)) || ids.includes(b.parent))) return json(res, 400, { error: 'Pick another chat to nest under.' });
      set(st.nest, b.parent == null ? undefined : b.parent);
      break;
    }
    case 'rename': return rename(res, ids[0], b, ctx);
    default: return json(res, 404, { error: 'unknown action' });
  }
  state.save();
  return json(res, 200, { ok: true });
}

// Rename: the title shows in ChatLens right away; on the PC, custom-title.json is written,
// and the transcript line is added once no Claude process holds the chat (retried later).
async function rename(res, id, b, ctx) {
  const { state, json } = ctx;
  const s = id && ctx.index.get(id);
  if (!s) return json(res, 404, { error: 'chat not found' });
  const title = String(b.title || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!title) return json(res, 400, { error: 'Type a name.' });
  const at = new Date().toISOString();
  state.s.titles[id] = { title, at, appended: false, pc: s.pc || 'default' };
  state.save();
  const r = await writeTitle(id, ctx).catch((e) => ({ ok: false, detail: String(e.message || e) }));
  if (!r.ok) return json(res, 200, { ok: true, title, pc: false, detail: r.detail });
  return json(res, 200, { ok: true, title, pc: true, appended: !!r.appended, held: r.held || null });
}
async function writeTitle(id, ctx) {
  const t = ctx.state.s.titles[id];
  if (!t) return { ok: false };
  const live = (await ctx.liveSessions()).sessions.find((x) => x.sessionId === id);
  t.tried = Date.now();
  const r = await ctx.pcJob({ kind: 'rename', sessionId: id, title: t.title, at: t.at, append: !live, pcId: t.pc || 'default' });
  if (r.ok && r.appended && ctx.state.s.titles[id] === t) { t.appended = true; ctx.state.save(); }
  return r;
}
// Called with the list: renames still waiting for their transcript line go in once the chat is free.
export function retryTitles(ctx, live) {
  const busy = new Set((live || []).map((x) => x.sessionId));
  for (const [id, t] of Object.entries(ctx.state.s.titles)) {
    if (t.appended || busy.has(id) || Date.now() - (t.tried || 0) < 60e3) continue;
    if (Date.now() - ms(t.at) > 7 * 86400e3) continue; // gave up after a week
    writeTitle(id, ctx).catch(() => {});
  }
}

// The whole conversation as Markdown, for "Export".
export function exportMarkdown(s, title) {
  const lines = [`# ${title || s.title || 'Untitled'}`, '', `- Session: ${s.id}`, s.cwd ? `- Folder: ${s.cwd}` : null, `- Started: ${s.created || ''}`, `- Updated: ${s.updated || ''}`, ''].filter((x) => x !== null);
  for (const m of s.messages) {
    if (m.sidechain || (m.role === 'user' && m.meta)) continue;
    if (m.role === 'user') lines.push('## You', '', m.from ? `_(from ${m.from})_\n` : '', m.search || m.text || '', '');
    else if (m.role === 'assistant') {
      if (m.text) lines.push('## Claude', '', m.text, '');
      for (const t of m.tools || []) lines.push(`> Tool: ${t.name}`, '');
    } else if (m.role === 'summary') lines.push('## Compacted summary', '', m.text, '');
  }
  return lines.join('\n');
}
