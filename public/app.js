// ChatLens front end (no build step).
const $ = (s) => document.querySelector(s);
const api = async (path, opts = {}) => {
  const r = await fetch(path, { ...opts, headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && j.signin) location.replace('/login' + location.hash); // signed out (or the password changed elsewhere)
    throw new Error(j.error || r.statusText);
  }
  return r.json();
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

// Markdown: raw HTML in transcripts is shown as text, and only http(s)/mailto links are kept.
marked.use({
  gfm: true, breaks: false,
  renderer: {
    html({ text }) { return esc(text); },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      if (!/^(https?:|mailto:|#)/i.test(href || '')) return inner;
      return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ''}>${inner}</a>`;
    },
    image({ href, text }) { return `[image: ${esc(text || href)}]`; },
  },
});
const md = (s) => { try { return marked.parse(s || ''); } catch { return `<pre>${esc(s)}</pre>`; } };

const fmtDate = (iso) => iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const fmtShort = (iso) => {
  if (!iso) return '';
  const d = new Date(iso), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
};
const highlight = (text, q) => {
  const h = esc(text);
  if (!q) return h;
  const terms = q.split(/\s+/).filter(Boolean).map((t) => esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!terms.length) return h;
  try { return h.replace(new RegExp(`(${terms.join('|')})`, 'gi'), '<mark>$1</mark>'); } catch { return h; }
};

// ---------------- state ----------------
const state = {
  chats: [], byId: new Map(), searchResults: null,
  chat: null, entries: [], rendered: 0,
  conv: null, convs: [], streaming: null,
  focusId: null,
};
// ---------------- one running reply per chat ----------------
// state.pending is the open chat's reply from ChatLens; replies in other chats keep
// running (and streaming) in state.pendings while you read or write elsewhere.
state.pendings = new Map();
Object.defineProperty(state, 'pending', {
  get() { return state.pendings.get(state.chat?.session_id) || null; },
  set(v) { if (v) state.pendings.set(v.sessionId, v); else if (state.chat) state.pendings.delete(state.chat.session_id); },
});

// "1 chat", "2 chats", "1,204 messages"
const plural = (n, one, many = one + 's') => `${Number(n || 0).toLocaleString()} ${n === 1 ? one : many}`;
// The home page's totals, redrawn whenever the chat list changes (a PC's first chats arrive later).
function renderStats() {
  if (!state.chatsLoaded) return;
  const mine = state.chats.filter(onPc), total = mine.reduce((a, c) => a + (c.messages || 0), 0);
  $('#stats').textContent = `${plural(mine.length, 'chat')} · ${plural(total, 'message')} indexed${curPc() ? ` on ${curPcName()}` : ''}`;
}

// ---------------- the PC you're working with ----------------
// With several PCs attached, everything here is about one of them at a time: the chat list, search,
// the folders for a new chat, and Projects. The picker at the top of the sidebar changes it, and it is
// remembered in this browser. With one PC there is no picker and nothing is filtered.
function curPc() {
  if (!(state.pcs?.length > 1)) return '';
  const saved = ls.get('pcPick', '');
  if (state.pcs.some((p) => p.id === saved)) return saved;
  // Nothing picked yet (or that PC was removed): the one with the latest chat, and stay on it.
  if (!state.chatsLoaded) return state.pcs[0].id;
  const latest = state.chats.filter((c) => !c.hidden && state.pcs.some((p) => p.id === c.pc)).sort((a, b) => lastAt(b).localeCompare(lastAt(a)))[0];
  const id = latest?.pc || state.pcs[0].id;
  ls.set('pcPick', id);
  return id;
}
const curPcName = () => state.pcs?.find((p) => p.id === curPc())?.name || '';
const onPc = (c) => { const id = curPc(); return !id || c.pc === id; };
const pcOnline = (p) => p.kind === 'local' || (!!p.lastSync && Date.now() - new Date(p.lastSync) < 180e3);
// What waits on a PC: chats that need an answer, and unread replies.
function pcWaiting(id) {
  const rows = state.chats.filter((c) => c.pc === id && !c.archived && !c.hidden && !c.prior_of).map((c) => sbRowOf(c).state);
  return { need: rows.filter((s) => s === 'awaiting').length, unread: rows.filter((s) => s === 'unread').length };
}
function drawPcPick() {
  const id = curPc();
  $('#pcPickRow').classList.toggle('hidden', !id);
  if (!id) return;
  const p = state.pcs.find((x) => x.id === id), on = pcOnline(p);
  // Chats on the other PCs aren't in the list, so say here when one of them wants you.
  const other = state.pcs.filter((x) => x.id !== id).map((x) => pcWaiting(x.id));
  const need = other.reduce((a, w) => a + w.need, 0), unread = other.reduce((a, w) => a + w.unread, 0);
  const b = $('#pcPick');
  b.querySelector('.pcPickName').textContent = p.name;
  b.querySelector('.pcOff').classList.toggle('hidden', on);
  b.querySelector('.pcElse').innerHTML = need ? '<i class="sbDot need"></i>' : unread ? '<i class="sbDot unread"></i>' : '';
  b.title = `Showing ${p.name}${on ? '' : ' (offline)'}${need ? ` · ${plural(need, 'chat')} waiting for you on another PC` : unread ? ` · ${plural(unread, 'unread chat')} on another PC` : ''}`;
  b.setAttribute('aria-label', `PC: ${b.title}`);
}
function setPc(id) {
  if (!id || id === curPc() || !state.pcs?.some((p) => p.id === id)) return;
  ls.set('pcPick', id);
  $('#project').value = ''; // folders belong to a PC
  loadProjects().catch(() => {});
  renderList(); $('#chatList').scrollTop = 0;
  renderStats(); drawSync();
  if (state.searchResults) runSearch(state.searchResults.q, state.searchResults.regex);
}
$('#pcPick').addEventListener('click', () => {
  const b = $('#pcPick'), r = b.getBoundingClientRect();
  b.setAttribute('aria-expanded', 'true');
  sbOpenMenu(state.pcs.map((p) => {
    const w = pcWaiting(p.id);
    const note = [!pcOnline(p) && 'offline', w.need && `${w.need} waiting`, w.unread && `${w.unread} unread`].filter(Boolean).join(' · ');
    return { label: p.name, note, checked: p.id === curPc(), act: () => {
      setPc(p.id);
      // These two pages are about the PC as well.
      if (location.hash === '#/new') showNewChat(); else if (location.hash === '#/projects') drawProjCards(true);
    } };
  }), { x: r.left, y: r.bottom + 4 }, { label: 'PC', onClose: () => b.setAttribute('aria-expanded', 'false') });
});

// ---------------- sidebar ----------------
async function loadChats() {
  const r = await api('/api/chats');
  state.chats = r.items;
  state.chatsLoaded = true;
  state.byId = new Map(r.items.map((c) => [c.session_id, c]));
  state.sections = r.sections || [];
  noticeLive(new Map(r.items.filter((c) => c.live).map((c) => [c.session_id, c.live])));
  // Keep the list scroll position across refreshes.
  const list = $('#chatList'), top = list.scrollTop;
  renderList();
  list.scrollTop = top;
  renderStats(); drawSync();
  if (state.chat) { updateLivePill(); scheduleTail(); sbNoteViewed(); renderHeaderExtras(); }
  if (typeof projTick === 'function') projTick();
}

const liveDot = (l) => `<i class="ldot ${l.status === 'busy' ? 'busy' : ''}" title="${l.status === 'busy' ? 'Working now' : 'Open, idle'}"></i>`;
const liveLabel = (l) => (l.status === 'busy' ? 'Working now' : (l.desktop ? 'Open in desktop app' : 'Running')) ;

// Like the desktop app: Today, Yesterday, weekdays, months, Older.
function groupLabel(iso) { return sbDateBucket(iso).label; }

const lastAt = (c) => c.last_user_at || c.updated || '';
function folderLabel(c) {
  const f = c.folder || c.cwd || '';
  if (!f || /scratch-workspaces/i.test(f)) return 'No folder';
  return baseName(f.replace(/[\\/]+$/, ''));
}
function desktopListHTML(items, activeId, searching = false) {
  const byDesk = new Map(items.filter((c) => c.desktop_id).map((c) => [c.desktop_id, c]));
  const bySid = new Map(items.map((c) => [c.session_id, c]));
  const kids = new Map();
  const tops = [];
  const v = sbView();
  for (const c of items) {
    const parent = sbParentOf(c, bySid, byDesk);
    if (parent && !v.sideChats && !searching) continue; // Show → Side chats off
    if (parent && parent !== c) { if (!kids.has(parent.session_id)) kids.set(parent.session_id, []); kids.get(parent.session_id).push(c); }
    else tops.push(c);
  }
  // Like the app: pinned chats, then the sections (the app's own, e.g. "Work", in its
  // order, then ones made here), then everything else by working folder (or by date,
  // or in one run, as picked under Group and sort).
  const groups = new Map(), rank = new Map();
  const sessOrder = items.find((c) => c.sessions_order != null)?.sessions_order ?? 1e6;
  const mine = (state.sections || []).map((s) => s.name);
  const secRank = (g, c) => (c.group_order != null && c.section === undefined ? c.group_order : sessOrder - 1 + (mine.indexOf(g) + 1) / (mine.length + 2));
  for (const c of tops.sort(sbCompare(v))) {
    let g, r;
    if (c.pinned) { g = 'Pinned'; r = -1e9; }
    else if (c.group) { g = c.group; r = secRank(g, c); }
    else if (v.group === 'date') { const b = sbDateBucket(lastAt(c)); g = b.label; r = sessOrder + b.ord / 1e7; }
    else if (v.group === 'none') { g = ''; r = sessOrder; }
    else { g = folderLabel(c); r = sessOrder; }
    if (!groups.has(g)) { groups.set(g, []); rank.set(g, r); }
    groups.get(g).push(c);
  }
  // A section made here with nothing in it yet still shows (unless Show → Empty groups is off).
  if (v.emptyGroups) for (const name of mine) if (!groups.has(name) && !items.some((c) => c.group === name) && !state.chats.some((c) => c.group === name && !onPc(c))) { groups.set(name, []); rank.set(name, secRank(name, {})); }
  const ordered = [...groups.keys()].map((g, i) => [g, i]).sort((x, y) => (rank.get(x[0]) - rank.get(y[0])) || (x[1] - y[1])).map(([g]) => g);
  state.openKids ||= new Set();
  let n = 0;
  // Like the app's sidebar: title, a › to show forks, then its status, pull request and … menu.
  const row = (c, child) => {
    const ks = (kids.get(c.session_id) || []).sort(sbCompare(v));
    const open = state.openKids.has(c.session_id) || ks.some((k) => k.session_id === activeId);
    const key = child ? '' : (++n <= 9 ? n : '');
    const kidsBtn = ks.length ? `<button class="kids ${open ? 'open' : ''}" data-kids="${c.session_id}" aria-label="Show ${ks.length} fork${ks.length > 1 ? 's' : ''}"><svg><use href="#i-down"/></svg></button>` : '';
    return sbRowHTML(c, { child, key, kidsBtn, activeId }) + (open ? ks.map((k) => row(k, true)).join('') : '');
  };
  state.closedFolders ||= new Set(JSON.parse(localStorage.getItem('closedFolders') || '[]'));
  let html = '';
  for (const g of ordered) {
    const cs = groups.get(g);
    const closed = !searching && state.closedFolders.has(g) && !cs.some((c) => c.session_id === activeId);
    if ((searching || !v.emptyGroups) && !cs.length) continue;
    if (!searching && g && (v.hiddenSecs || []).includes(g)) continue; // Show → Sections: unticked
    // The heading: name and caret (collapse), then Group and sort and New session on hover, like the app.
    if (g) html += `<div class="group folder ${closed ? 'closed' : ''}" data-folder="${esc(g)}"><button type="button" class="gTog" aria-expanded="${!closed}"><span class="gl">${esc(g)}</span><svg><use href="#i-down"/></svg></button>${closed ? sbBadgesHTML(cs) : ''}<span class="gActs"><button type="button" class="gAct" data-g-sort title="Group and sort" aria-label="Group and sort"><svg><use href="#i-filter"/></svg></button><button type="button" class="gAct" data-g-new title="New session" aria-label="New session in ${esc(g)}"><svg><use href="#i-plus"/></svg></button></span></div>`;
    if (!closed || !g) html += cs.length ? cs.map((c) => row(c, false)).join('') : '<div class="sbNothing">Nothing here yet</div>';
  }
  return html;
}
// The chat a row sits under: one picked with "Nest under", else the desktop app's parent.
function sbParentOf(c, bySid, byDesk) {
  if (c.nest_detached) return null;
  const p = (c.nest_parent && bySid.get(c.nest_parent)) || (!c.nest_parent && c.parent_desktop_id && byDesk.get(c.parent_desktop_id));
  return p && p !== c ? p : null;
}
$('#chatList').addEventListener('click', (e) => {
  const act = e.target.closest('.gAct');
  if (act) {
    e.stopPropagation();
    const g = act.closest('.group').dataset.folder;
    if (act.dataset.gSort != null) { const r = act.getBoundingClientRect(); return sbOpenMenu(sbGroupSortMenu(), { x: r.left, y: r.bottom + 4 }, { label: 'Group and sort' }); }
    return sbNewInGroup(g);
  }
  const fb = e.target.closest('.group.folder .gTog');
  if (fb) {
    const g = fb.closest('.group').dataset.folder;
    if (state.closedFolders.has(g)) state.closedFolders.delete(g); else state.closedFolders.add(g);
    localStorage.setItem('closedFolders', JSON.stringify([...state.closedFolders]));
    return renderList();
  }
  const b = e.target.closest('button.kids');
  if (!b) return;
  e.stopPropagation();
  state.openKids ||= new Set();
  if (state.openKids.has(b.dataset.kids)) state.openKids.delete(b.dataset.kids); else state.openKids.add(b.dataset.kids);
  renderList();
}, true);

function renderList() {
  if (state.sbRenaming) return; // a name is being typed into a row
  const list = $('#chatList');
  const q = $('#q').value.trim().toLowerCase();
  const project = $('#project').value;
  const showArchived = $('#showArchived').checked, showForks = $('#showForks').checked;
  const activeId = state.chat?.session_id;
  drawPcPick(); drawSbChips();

  if (state.searchResults) {
    const r = state.searchResults;
    $('#searchBanner').classList.remove('hidden');
    $('#searchBanner').innerHTML = `<span>${plural(r.total_hits, 'match', 'matches')} in ${plural(r.total_sessions, 'chat')} for “${esc(r.q)}”</span><a href="#" id="clearSearch">clear</a>`;
    $('#clearSearch').onclick = (e) => { e.preventDefault(); $('#q').value = ''; state.searchResults = null; renderList(); closeSearch(); };
    list.innerHTML = r.results.map((x) => `
      <div class="item ${x.session_id === activeId ? 'active' : ''}" data-id="${x.session_id}" data-i="${x.hits[0]?.index ?? ''}" data-sub="${x.hits[0]?.subagent_id ?? ''}">
        <div class="t">${esc(x.title)}</div>
        <div class="s"><span>${fmtShort(x.updated)}</span><span>${x.match_count} hits</span></div>
        ${x.hits.slice(0, 2).map((h) => `<div class="snip" data-i="${h.index}" data-sub="${h.subagent_id || ''}">#${h.index} ${h.role}${h.subagent_id ? ' (subagent)' : ''}: ${highlight(h.snippet, r.regex ? '' : r.q)}</div>`).join('')}
      </div>`).join('') || '<div class="group">No matches</div>';
    return;
  }
  $('#searchBanner').classList.add('hidden');
  // Copies (forks) of other chats are hidden unless "forks" is ticked.
  // Chats deleted in ChatLens stay out unless every transcript is shown.
  let items = state.chats.filter((c) => (showArchived || !c.archived) && (showForks || !c.hidden) && (showForks || !(c.chatlens_fork || c.fork_of) || c.started_here) && (!project || c.project === project) && onPc(c));
  if (q) items = items.filter((c) => (c.title + ' ' + c.first_prompt + ' ' + c.session_id).toLowerCase().includes(q));
  const row = (c) => `<div class="item ${c.session_id === activeId ? 'active' : ''}" data-id="${c.session_id}" title="${esc(c.first_prompt)}">
      <div class="t"><span class="tt">${esc(c.title)}</span>${sbStatusHTML(c)}${sbTailHTML(c)}${sbMoreBtn(c)}</div>
      <div class="s"><span>${c.live ? liveLabel(c.live) : fmtShort(c.updated)}</span><span>${plural(c.messages, 'msg')}</span>${c.archived ? '<span class="badge">archived</span>' : ''}${c.hidden ? '<span class="badge">deleted in ChatLens</span>' : ''}${c.chatlens_fork || c.fork_of ? '<span class="badge">copy</span>' : ''}${c.subagents ? `<span class="badge">${c.subagents} agents</span>` : ''}</div>
    </div>`;
  // Default: the same chats as the desktop app's sidebar, by folder, newest message first.
  if (!showForks) {
    const desk = items.filter((c) => c.desktop_id && !c.prior_of);
    // A PC without the desktop app still shows its chats.
    const deskPcs = new Set(desk.map((c) => c.pc));
    const shown = desk.concat(items.filter((c) => !c.desktop_id && !c.prior_of && ((!(c.chatlens_fork || c.fork_of) && !deskPcs.has(c.pc)) || c.started_here || c.pinned || c.section)));
    list.innerHTML = desktopListHTML(shown, activeId, !!q) || sbEmptyHTML(sbEmptyKind());
    return;
  }
  let html = '', last = '';
  // Sessions running on the PC right now go first, busy ones on top.
  const live = q || project ? [] : items.filter((c) => c.live).sort((a, b) => (b.live.status === 'busy') - (a.live.status === 'busy') || (b.updated || '').localeCompare(a.updated || ''));
  if (live.length) html += `<div class="group live">Live on ${esc(curPcName() || PC())}</div>` + live.map(row).join('');
  for (const c of items) {
    if (live.includes(c)) continue;
    const g = groupLabel(c.updated);
    if (g !== last) { html += `<div class="group">${esc(g)}</div>`; last = g; }
    html += row(c);
  }
  list.innerHTML = html || sbEmptyHTML(sbEmptyKind());
}

$('#chatList').addEventListener('click', (e) => {
  const snip = e.target.closest('.snip');
  const item = e.target.closest('.item');
  if (!item) return;
  const i = (snip || item).dataset.i, sub = (snip || item).dataset.sub;
  if (mqPhone.matches) document.body.dataset.view = 'chat'; // same hash = no hashchange
  location.hash = `#/chat/${item.dataset.id}${sub ? '/sub/' + sub : ''}${i !== '' && i != null ? '@' + i : ''}`;
});
$('#q').addEventListener('input', () => { if (!state.searchResults) renderList(); });
// Jump to session, like the app: hold Ctrl to see 1–9 beside the first nine rows, press a digit
// to open that chat. Chromium browsers let a page keep Ctrl+1…9 (only Ctrl+T/W/N/Tab are theirs);
// Alt+1…9 does the same where a browser keeps Ctrl+digits for its tabs.
let keysTimer = 0;
const showKeys = (on) => { clearTimeout(keysTimer); document.body.classList.toggle('show-keys', on); };
document.addEventListener('keydown', (e) => {
  if (e.key === 'Control' || e.key === 'Alt') {
    // a short wait, so Ctrl+C and the like don't flash the numbers
    if (!e.repeat && !(e.ctrlKey && e.altKey)) { clearTimeout(keysTimer); keysTimer = setTimeout(() => showKeys(true), 150); }
    return;
  }
  const mod = (e.ctrlKey && !e.altKey) || (e.altKey && !e.ctrlKey && !e.shiftKey);
  if (!mod || e.metaKey) { showKeys(false); return; }
  if (/^Digit[1-9]$/.test(e.code)) {
    const item = document.querySelector(`#chatList .item[data-key="${e.code.slice(5)}"]`);
    if (item) { e.preventDefault(); item.click(); item.scrollIntoView({ block: 'nearest' }); }
  } else clearTimeout(keysTimer);
});
document.addEventListener('keyup', (e) => { if (e.key === 'Control' || e.key === 'Alt') showKeys(false); });
window.addEventListener('blur', () => showKeys(false));
async function runSearch(q, regex) {
  const pc = curPc();
  try {
    const r = await api(`/api/search?q=${encodeURIComponent(q)}&regex=${regex ? 1 : 0}&project=${encodeURIComponent($('#project').value)}&pc=${encodeURIComponent(pc)}`);
    if (pc !== curPc()) return; // another PC was picked meanwhile; its own search is on the way
    state.searchResults = { ...r, q, regex };
  } catch (err) { alert(err.message); }
  renderList();
}
$('#q').addEventListener('keydown', async (e) => {
  if (e.key === 'Enter') {
    const q = $('#q').value.trim();
    if (!q) { state.searchResults = null; return renderList(); }
    await runSearch(q, $('#regex').checked);
  } else if (e.key === 'Escape') { $('#q').value = ''; state.searchResults = null; renderList(); closeSearch(); $('#btnSearch').focus(); }
});
['#project', '#showArchived', '#showForks'].forEach((s) => $(s).addEventListener('change', renderList));
// "archived" and "all transcripts" (CLI-only chats too) stay ticked across reloads.
for (const id of ['showArchived', 'showForks']) { $('#' + id).checked = !!ls.get(id, false); $('#' + id).addEventListener('change', () => ls.set(id, $('#' + id).checked)); }

async function loadProjects() {
  const pc = curPc(), ps = await api('/api/transcript-folders?pc=' + encodeURIComponent(pc));
  if (pc !== curPc()) return;
  $('#project').innerHTML = '<option value="">All folders</option>' + ps.map((p) => `<option value="${esc(p.project)}">${esc(p.cwd || p.project)} (${p.count})</option>`).join('');
}

// ---------------- transcript viewer ----------------
const CHUNK = 150;

async function openChat(id, sub, index) {
  const key = id + '|' + (sub || '');
  if (state.newChat) leaveNewChat();
  if (state.editing && state.editing.sid !== id) cancelEdit();
  if (state.sbKeepUnread && state.sbKeepUnread !== id) state.sbKeepUnread = null;
  if (state.chat?._key !== key) {
    $('#transcript').innerHTML = '<div class="muted" style="text-align:center;padding:40px">Loading…</div>';
    try {
      const c = await api(`/api/chat/${id}${sub ? '?sub=' + encodeURIComponent(sub) : ''}`);
      c._key = key;
      state.chat = c;
    } catch (e) { $('#transcript').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
    // A chat on another PC (from a link or a notification) brings its PC along. Reloading the page doesn't.
    if (!(state.opened ||= 0) && performance.getEntriesByType('navigation')[0]?.type === 'reload') state.opened = 1;
    else { state.opened++; setPc(state.byId?.get(id)?.pc || state.chat.pc); }
    renderHeader();
    $('#transcript').innerHTML = '';
    // Open on the latest messages; a linked message opens around that message.
    const total = state.chat.entries.length;
    const start = index != null ? Math.max(0, index - 40) : Math.max(0, total - CHUNK);
    state.first = state.rendered = start;
    renderMore(index != null ? index + 40 : total);
    addLoadEarlier();
    renderList();
    loadChapterEdits(state.chat);
  }
  if (index != null) jumpTo(index);
  else scrollToBottom();
  sbNoteViewed();
}

function scrollToBottom() {
  const t = $('#transcript');
  t.scrollTop = t.scrollHeight;
  requestAnimationFrame(() => { t.scrollTop = t.scrollHeight; }); // after images/markdown settle
}

// Like the desktop app: your messages as bubbles, Claude's words as plain text,
// and its tool use folded into one "Read x, ran a command" line per stretch.
// An entry becomes up to two elements: e<i> (words, cards) and e<i>t (its tool calls).
const PLAN_TOOL = 'mcp__ccd_turn__update_plan';
const isPlanTool = (t) => t.name === PLAN_TOOL || t.name === 'TodoWrite';
// Claude's chapter marks: a heading in the transcript and a row in the chapter list.
const CHAPTER_TOOLS = new Set(['mcp__ccd_session__mark_chapter', 'MarkChapter']);
const isChapterTool = (t) => CHAPTER_TOOLS.has(t.name);
// Titles sometimes arrive HTML-escaped ("Packaging &amp; docs").
const unEntity = (s) => (typeof s === 'string' ? s.replace(/&(amp|lt|gt|quot|#39);/g, (_, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[k])).trim() : '');
// Your changes on top (kept by ChatLens per chat): messages you pinned, renamed and hidden chapters.
const NO_CH_EDITS = { pins: [], renames: {}, hidden: [] };
const chEdits = () => state.chat?._chapters || NO_CH_EDITS;
function chaptersOf(e) {
  if (!e || e.dead) return [];
  const ed = chEdits();
  if (e.role === 'user' && e.uuid) {
    const pin = ed.pins.find((p) => p.uuid === e.uuid);
    return pin ? [{ id: 'u-' + e.uuid, i: e.i, title: ed.renames['u-' + e.uuid] || pin.title, user: true }] : [];
  }
  if (e.role !== 'assistant') return [];
  return (e.tools || []).filter(isChapterTool).map((t) => {
    try { const x = JSON.parse(t.input); return { id: t.id, i: e.i, title: ed.renames[t.id] || unEntity(x.title), summary: unEntity(x.summary) }; } catch { return null; }
  }).filter((c) => c?.title && !ed.hidden.includes(c.id));
}
const chapterH3 = (c, prefix) => `<h3${prefix === 'e' ? ` id="ch-${esc(c.id)}"` : ''} data-ch-id="${esc(c.id)}" title="${esc(c.summary || c.title)}">${esc(c.title)}</h3>`;
const actTools = (e) => (e.tools || []).filter((t) => !t.q && !isPlanTool(t) && !isChapterTool(t) && !isCardTool(t));
function buildEntry(e, prefix = 'e', sid = '') {
  const frag = document.createDocumentFragment();
  if (!e || e.dead) return frag; // replaced by an edit or rewind
  const div = document.createElement('div');
  div.className = `entry ${e.role}${e.meta ? ' meta' : ''}${e.sidechain ? ' sidechain' : ''}${e.from ? ' relayed' : ''}`;
  div.id = prefix + e.i;
  if (e.ts) div.title = fmtDate(e.ts);
  if (e.role === 'summary') { div.classList.add('statusEntry'); div.dataset.kind = 'compact'; }
  if (isStopNote(e)) div.classList.add('statusEntry', 'stopNote');
  if (e.role === 'tool') {
    div.classList.add('act');
    if (e._plumb || plumbing(e)) div.classList.add('hidden');
  } else if (!visible(e)) div.classList.add('hidden');
  div.innerHTML = entryHTML(e, prefix, sid);
  const made = div.querySelector('.madePics');
  if (made) showMadePics(made);
  if (e.role === 'assistant') {
    const tools = actTools(e);
    // Only thinking in it: shown in the Thinking and Verbose views.
    if (!div.querySelector('.body > *, .decCard, .planCard, .err, .turnErr, .sessCard, .statusRow, .think')) div.classList.add('hidden');
    else if (!div.querySelector('.body > *, .decCard, .planCard, .err, .turnErr, .sessCard, .statusRow') && !showThinking()) div.classList.add('hidden');
    frag.append(div);
    // Chapter marks come after the words of their message, as headings of their own.
    const chs = chaptersOf(e);
    if (chs.length) {
      const ch = document.createElement('div');
      ch.className = 'chapter';
      ch.id = prefix + e.i + 'c';
      ch.innerHTML = chs.map((c) => chapterH3(c, prefix)).join('');
      frag.append(ch);
    }
    if (tools.length) {
      const act = document.createElement('div');
      act.className = 'entry act calls';
      act.id = prefix + e.i + 't';
      act.dataset.tools = JSON.stringify(tools.map((t) => [t.name, inputLabel(t.input), t.push ? 1 : 0, toolDesc(t), t.failed ? 1 : 0]));
      const stats = tools.filter((t) => t.stat).map((t) => ({ ...t.stat, name: t.name, i: e.i, k: e.tools.indexOf(t) }));
      if (stats.length) { act.dataset.stats = JSON.stringify(stats); act.dataset.sid = sid; }
      act.innerHTML = tools.map((t) => `<details class="tool"><summary><b>${esc(toolName(t.name))}</b> ${esc(inputLabel(t.input))}</summary><pre>${esc(prettyJSON(t.input))}</pre>${t.more ? `<button class="more" data-full="${e.i}">Load full input</button>` : ''}</details>`).join('');
      frag.append(act);
    }
    return frag;
  }
  // A message you pinned as a chapter: its heading comes just before it.
  const uch = e.role === 'user' && prefix === 'e' ? chaptersOf(e) : [];
  if (uch.length) {
    const ch = document.createElement('div');
    ch.className = 'chapter userCh';
    ch.id = prefix + e.i + 'c';
    ch.innerHTML = chapterH3(uch[0], prefix);
    frag.append(ch);
  }
  frag.append(div);
  return frag;
}
function replaceEntry(i) {
  const e = state.chat?.entries[i];
  const old = [document.getElementById('e' + i), document.getElementById('e' + i + 'c'), document.getElementById('e' + i + 't')].filter(Boolean);
  if (!e || !old.length) return;
  old[0].before(buildEntry(e));
  old.forEach((x) => x.remove());
  regroup();
}
function removeEntryEls(k, prefix = 'e') { for (const x of ['', 'c', 't']) document.getElementById(prefix + k + x)?.remove(); }
// The app's own bookkeeping: results of the question/next-step/plan tools.
function plumbing(e) {
  if (e.role !== 'tool' || !e.toolUseId || !state.chat) return false;
  const c = state.chat;
  if (!c._decIds || c._decIdsLen !== c.entries.length) {
    c._decIds = new Set(c.entries.flatMap((x) => (x.tools || []).filter((t) => t.q || isPlanTool(t) || isChapterTool(t) || isCardTool(t)).map((t) => t.id)));
    c._decIdsLen = c.entries.length;
  }
  return c._decIds.has(e.toolUseId);
}
const toolName = (n) => (n.startsWith('mcp__') ? n.split('__').slice(2).join(' ').replace(/_/g, ' ') : n);
const baseName = (s) => String(s || '').split(/[\\/]/).filter(Boolean).pop() || s;
// The desktop app's roll-up line: "Read 3 files, Edited a file, Ran 2 commands and 4 more actions".
// Phrases come in the order Claude first did them; at most 3, the rest are counted.
const ROLLUP = {
  read: ['Read a file', 'Read {n} files'], create: ['Created a file', 'Created {n} files'], edit: ['Edited a file', 'Edited {n} files'],
  glob: ['Looked for files'], grep: ['Searched files'], websearch: ['Searched the web'], page: ['Read a page', 'Read {n} pages'],
  code: ['Ran code', 'Ran code {n} times'], cmd: ['Ran a command', 'Ran {n} commands'], agent: ['Ran an agent', 'Ran {n} agents'],
  notebook: ['Edited a notebook', 'Edited {n} notebooks'], skill: ['Loaded a skill', 'Loaded {n} skills'], browser: ['Used the browser'],
  plan: ['Updated the plan'], tasks: ['Updated tasks'], stop: ['Stopped a command', 'Stopped {n} commands'], tools: ['Loaded tools'],
  chrome: ['Used Claude in Chrome', 'Used Claude in Chrome ({n} actions)'],
};
function rollupKind(name) {
  if (/^(Read|NotebookRead)$/.test(name)) return 'read';
  if (name === 'Write') return 'create';
  if (/^(Edit|MultiEdit)$/.test(name)) return 'edit';
  if (name === 'NotebookEdit') return 'notebook';
  if (/^(Glob|LS)$/.test(name)) return 'glob';
  if (name === 'Grep') return 'grep';
  if (name === 'WebSearch') return 'websearch';
  if (name === 'WebFetch') return 'page';
  if (/^(Bash|PowerShell|BashOutput|TaskOutput)$/.test(name)) return 'cmd';
  if (/^(KillShell|TaskStop)$/.test(name)) return 'stop';
  if (/^(Agent|Task)$/.test(name)) return 'agent';
  if (name === 'Skill') return 'skill';
  if (name === 'ToolSearch') return 'tools';
  if (/^(TodoWrite|mcp__ccd_turn__update_plan)$/.test(name)) return 'plan';
  if (/^Task(Create|Update|List|Get)$/.test(name)) return 'tasks';
  if (/^mcp__claude-in-chrome__/.test(name)) return 'chrome';
  if (/^mcp__(Claude_Browser|Claude_Preview|playwright)\w*__|__preview_\w+$/.test(name)) return 'browser';
  if (/__(code_execution|repl|run_code)$/.test(name)) return 'code';
  // Drawn on their own (cards, chapter headings), not counted here.
  if (name === 'EnterPlanMode') return 'planstart';
  if (/^(AskUserQuestion|ExitPlanMode)$/.test(name) || /^mcp__ccd_(turn|session)__/.test(name)) return 'skip';
  return 'other';
}
ROLLUP.planstart = ['Started planning'];
// The desktop app's "<verb>  <target>" for one call: the verb dim, the target (a file, a command) bright.
function verbTarget([name, label = '', , desc = '']) {
  const file = baseName(label);
  if (name === 'Write') return ['Writing', file];
  if (/^(Edit|MultiEdit|NotebookEdit)$/.test(name)) return ['Editing', file];
  if (/^(Read|NotebookRead)$/.test(name)) return ['Reading', file];
  if (/^(Bash|PowerShell)$/.test(name)) return desc ? [desc, ''] : ['Running', label]; // its description says it all
  if (name === 'WebFetch') { let h = label; try { h = new URL(label).hostname; } catch { /* not a URL */ } return ['Fetching', h]; }
  if (/^(Glob|Grep)$/.test(name)) return ['Searching for', label];
  if (name === 'WebSearch') return ['Searching the web for', label];
  if (/^(Agent|Task)$/.test(name) && desc) return ['Running agent', desc];
  if (name === 'Skill' && desc) return ['Running skill', desc];
  return [runningLabel([name, label, 0, desc]), ''];
}
const verbTargetHTML = (vt, tail = '') => `<span class="alVerb">${esc(vt[0])}</span>${vt[1] ? `<span class="alMeta">${esc(vt[1])}</span>` : ''}${tail ? `<span class="alVerb">${esc(tail)}</span>` : ''}`;
// A stretch's phrases read as one sentence: "Created plan.md, loaded tools, started planning".
const lowerFirst = (s) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
// calls: [name, label, push, description][]; resultEls: the tool-result elements of the stretch.
// Returns { text, html } (html adds the stopped call's bright target and the lines added, +N).
function activityLabel(calls, resultEls = [], stats = []) {
  const n = new Map(), others = new Map(), files = new Map();
  for (const c of calls) {
    const [name, label, , , failed] = c;
    const k = rollupKind(name);
    if (k === 'skip') continue;
    // A denied or failed edit made nothing: it counts as blocked or failed below, not as a file.
    if (failed && (k === 'create' || k === 'edit')) continue;
    if (k === 'other') others.set(name, (others.get(name) || 0) + 1);
    else n.set(k, (n.get(k) || 0) + 1);
    if (k === 'create' || k === 'edit') files.set(k, [...(files.get(k) || []), baseName(label)]);
  }
  // One file made (or edited) is named, as in the app: "Created plan.md".
  const phrase = (k, c) => {
    const fs = files.get(k);
    if (fs && new Set(fs).size === 1 && fs[0]) return `${k === 'create' ? 'Created' : 'Edited'} ${fs[0]}`;
    return c === 1 || !ROLLUP[k][1] ? ROLLUP[k][0] : ROLLUP[k][1].replace('{n}', c);
  };
  // In the app's order (files first, then the rest), not the order Claude did them.
  const order = Object.keys(ROLLUP);
  const phrases = [...n].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([k, c]) => phrase(k, c));
  const otherCount = [...others.values()].reduce((a, b) => a + b, 0);
  let more = [...n].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).slice(3).reduce((a, [, c]) => a + c, 0) + otherCount;
  let s = phrases.slice(0, 3).map((p, i) => (i ? lowerFirst(p) : p)).join(', ');
  if (!s && otherCount) { s = others.size === 1 ? `Used ${toolName([...others.keys()][0])}` : `Used ${otherCount} tools`; more = 0; }
  if (more) s += `${s ? ' and ' : ''}${more} more action${more === 1 ? '' : 's'}`;
  // (results are the stretch's result elements, or {text, err} for a reply that is still running)
  const why = (el) => (el.nodeType ? el.querySelector('pre')?.textContent || '' : el.text || '').trim();
  const isErr = (el) => (el.nodeType ? !!el.querySelector('details.err') : !!el.err);
  // Denied (Deny, Deny with a note, a rule, a hook, Read only, no answer in time) counts as blocked, not failed.
  const isBlocked = (el) => /^(Permission to use .* (has been|was) denied|The user doesn't want to proceed|User rejected |Not allowed: |Nobody answered this in ChatLens|.*blocked by (a )?hook)/i.test(why(el));
  const isStop = (el) => /^(\[Request interrupted by user|\[Tool call interrupted|Tool permission request aborted)/.test(why(el)); // stopped: neither
  const blocked = resultEls.filter(isBlocked).length;
  const failed = resultEls.filter((el) => isErr(el) && !isBlocked(el) && !isStop(el)).length;
  const outcomes = [failed > 0 && `${failed} failed`, blocked && `${blocked} blocked`].filter(Boolean).join(', ');
  // One call that was stopped: "Writing  test-file.txt  Stopped".
  const real = calls.filter((c) => rollupKind(c[0]) !== 'skip');
  if (real.length && new Set(real.map((c) => c[0] + '|' + c[1])).size === 1 && resultEls.length && resultEls.every(isStop)) {
    const vt = verbTarget(real[0]);
    return { text: [...vt, 'Stopped'].filter(Boolean).join(' '), html: verbTargetHTML(vt, 'Stopped') };
  }
  // Nothing worth a line: a chapter mark, or only a question / plan card's call (its own line says how it went).
  if ((!s && !outcomes) || !real.length) return null;
  const text = !s ? outcomes : outcomes ? `${s}, ${outcomes}` : s;
  // Lines the stretch's edits added (and took out), green and red, like the app's "+13".
  const add = stats.reduce((a, x) => a + (x.add || 0), 0), del = stats.reduce((a, x) => a + (x.del || 0), 0);
  const nums = (add ? `<span class="alAdd">+${add}</span>` : '') + (del ? `<span class="alDel">−${del}</span>` : '');
  return { text, html: `<span>${esc(text)}</span>${nums}` };
}
// Fold each stretch of tool calls and results into one summary line.
function regroup() {
  const t = $('#transcript');
  t.querySelectorAll(':scope > .actSum, :scope > .tMark').forEach((x) => x.remove());
  // Footers are kept when unchanged, so an open diff stays open across refreshes.
  const oldEnds = new Map([...t.querySelectorAll(':scope > .turnEnd')].map((x) => { x.remove(); return [x.dataset.sig, x]; }));
  const expandAll = viewMode() === 'verbose';
  applyFocusView(t);
  let run = [];
  const flush = () => {
    const shown = run.filter((el) => !el.classList.contains('hidden'));
    if (shown.length) {
      const calls = shown.flatMap((el) => (el.dataset.tools ? JSON.parse(el.dataset.tools) : []));
      const results = shown.filter((el) => el.classList.contains('tool'));
      const key = shown[0].id;
      const open = expandAll || state.openActs?.has(key);
      const stats = shown.flatMap((el) => (el.dataset.stats ? JSON.parse(el.dataset.stats).map((x) => ({ ...x, sid: el.dataset.sid || '' })) : [])).filter((x) => !editResult(x)?.isError);
      const label = runLabel(shown, calls, results, stats);
      if (label) {
        const b = document.createElement('button');
        b.className = 'actSum' + (open ? ' open' : '') + (label.live ? ' live' : '');
        b.dataset.key = key;
        b.innerHTML = `${label.html || `<span>${esc(label.text)}</span>`}<svg><use href="#i-down"/></svg>`;
        t.insertBefore(b, shown[0]);
      }
      for (const el of shown) el.classList.toggle('folded', label ? !open : !expandAll);
    }
    run = [];
  };
  for (const el of t.children) {
    if (el.classList.contains('act')) run.push(el);
    else if (el.classList.contains('hidden') || el.classList.contains('actSum')) continue;
    else flush();
  }
  flush();
  // Like the app, each turn ends with the files it edited and the question it asked.
  let edits = [], asks = [];
  const endTurn = (before) => {
    if (edits.length || asks.length) {
      // (redrawn once Claude Code's answers to the edits arrive: they tell new files apart)
      const sig = JSON.stringify([edits, edits.map((x) => (editResult(x) ? 1 : 0)), asks.map((a) => a.dataset.ask + a.dataset.recap)]);
      const el = oldEnds.get(sig) || turnEndEl(edits, asks);
      el.dataset.sig = sig;
      if (before) t.insertBefore(el, before); else t.appendChild(el);
    }
    edits = []; asks = [];
  };
  for (const el of [...t.children]) {
    if (el.matches('.entry.user:not(.meta):not(.hidden), .entry.summary:not(.hidden), .partDivider, #decDock, #livePlan, #pendingTurn, .loadMore:not(.loadEarlier)')) { endTurn(el.previousElementSibling?.classList.contains('userCh') ? el.previousElementSibling : el); continue; }
    // Edits that didn't happen (denied, failed) aren't the turn's changes.
    if (el.dataset.stats) edits.push(...JSON.parse(el.dataset.stats).filter((x) => !/[\\/]\.claude[\\/]/.test(x.file)).map((x) => ({ ...x, sid: el.dataset.sid || '' })).filter((x) => !editResult(x)?.isError));
    el.querySelectorAll('.askData[data-ask]').forEach((a) => asks.push(a));
  }
  endTurn(null);
  // Undo (ask Claude) is gone while Claude works, as in the app.
  const busy = ownTurnRunning() || isChatBusy();
  t.querySelectorAll('.fcUndo').forEach((b) => { b.hidden = busy; });
  placeTranscriptMarks(t);
  drawToc();
  requestAnimationFrame(syncScrollButtons);
}
// What Claude Code answered to one of this chat's edit calls (null: not known here).
function editResult(ref) {
  const c = state.chat, ents = !ref?.sid && c?.entries;
  const id = ents && ents[ref.i]?.tools?.[ref.k]?.id;
  if (!id) return null;
  if (c._resFor !== ents.at(-1) || c._resLen !== ents.length) {
    c._res = new Map(ents.filter((e) => e.role === 'tool' && e.toolUseId).map((e) => [e.toolUseId, e]));
    c._resFor = ents.at(-1); c._resLen = ents.length;
  }
  return c._res.get(id) || null;
}
// Was this file new in that turn? Its first change was a Write that Claude Code reported as a new file.
function isNewFile(ref) {
  if (ref?.name !== 'Write') return false;
  const r = editResult(ref);
  return r ? /^File created successfully/.test(r.text || '') : true;
}
// The desktop app's Undo on a turn's files: it asks Claude, in these words (it doesn't restore checkpoints).
function undoTurnPrompt(files) {
  const cwd = (state.chat?.cwd || '').replace(/[\\/]+$/, '');
  const rel = (f) => (cwd && f.toLowerCase().startsWith(cwd.toLowerCase()) && /[\\/]/.test(f.charAt(cwd.length)) ? f.slice(cwd.length + 1) : f);
  const ps = files.map((f) => `\`${rel(f)}\``);
  return ps.length === 1
    ? `Undo the changes you made to ${ps[0]} in your last turn and restore it to its previous state.`
    : [`Undo the changes you made to these ${ps.length} files in your last turn and restore them to their previous state:`, ...ps.map((p) => `- ${p}`)].join('\n');
}
$('#transcript').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-undo-turn]');
  if (!b || !state.chat) return;
  if (ownTurnRunning() || isChatBusy()) return replyNotice('Undo is unavailable while Claude is working.', true);
  let files = []; try { files = JSON.parse(b.dataset.undoTurn); } catch { return; }
  const draft = $('#reply').value;
  await continueInline(state.chat.session_id, undoTurnPrompt(files), { noFiles: true });
  if (draft && !$('#reply').value) { $('#reply').value = draft; autoGrow($('#reply')); updateSendButton(); }
});
function turnEndEl(edits, asks) {
  const el = document.createElement('div');
  el.className = 'turnEnd';
  const files = new Map();
  for (const x of edits) {
    const f = files.get(x.file) || { file: x.file, add: 0, del: 0, refs: [] };
    f.add += x.add || 0; f.del += x.del || 0; f.refs.push({ sid: x.sid, i: x.i, k: x.k, name: x.name });
    files.set(x.file, f);
  }
  const fs = [...files.values()];
  fs.forEach((f) => { f.created = isNewFile(f.refs[0]); });
  const A = fs.reduce((a, f) => a + f.add, 0), D = fs.reduce((a, f) => a + f.del, 0);
  const num = (a, d) => `<span class="add">+${a}</span><span class="del">−${d}</span>`;
  let html = '';
  if (fs.length) {
    // The desktop app's wording: Created (all new), Edited (none new) or Changed (some of each).
    const made = fs.filter((f) => f.created).length;
    const verb = made === fs.length ? 'Created' : made ? 'Changed' : 'Edited';
    const head = fs.length === 1 ? `${verb} a file` : `${verb} ${fs.length} files`;
    const local = !fs.some((f) => f.refs.some((r) => r.sid)) && !state.chat?.subagent;
    const undo = local ? `<button type="button" class="fcUndo" data-undo-turn="${esc(JSON.stringify(fs.map((f) => f.file)))}" title="Ask Claude to undo this turn’s file changes">Undo</button>` : '';
    // Like the app, the last row adds the files up; it opens the Changes pane where there is one.
    const canOpen = !state.chat?.subagent;
    html += `<div class="filesCard"><div class="fcHead"><span>${head}</span>${undo}</div>` +
      fs.map((f, n) => `<div class="fcFile ${n >= 3 ? 'extra' : ''}"><button class="fcRow" data-refs="${esc(JSON.stringify(f.refs))}" title="${esc(f.file)}"><span class="fcIcon">&lt;&gt;</span><span class="fcName">${esc(baseName(f.file))}</span>${f.created && made < fs.length ? '<span class="fcNew">New</span>' : ''}${num(f.add, f.del)}</button><div class="fcDiff hidden"></div></div>`).join('') +
      (fs.length > 3 ? `<button class="fcMore">Show ${fs.length - 3} more</button>` : '') +
      `<button class="fcAll"><span class="fcTotal">${canOpen ? 'View changes' : 'Total'}</span>${num(A, D)}</button></div>`;
  }
  for (const a of asks) {
    let acts = []; try { acts = JSON.parse(a.dataset.acts || '[]'); } catch { /* none */ }
    html += `<details class="askLine"><summary><span>${esc(a.dataset.ask)}</span><svg><use href="#i-down"/></svg></summary>${a.dataset.recap ? `<div class="decRecap">${esc(a.dataset.recap)}</div>` : ''}${acts.length ? `<div class="askActs">${acts.map((l) => `<span>${esc(l)}</span>`).join('')}</div>` : ''}</details>`;
  }
  el.innerHTML = html;
  return el;
}
// The edits behind a file row, drawn as a simple before/after diff.
const diffCache = new Map();
async function toolInput(ref) {
  const sid = ref.sid || state.chat.session_id;
  const sub = !ref.sid && state.chat.subagent;
  const key = sid + '|' + (sub || '') + '|' + ref.i;
  if (!diffCache.has(key)) diffCache.set(key, api(`/api/chat/${sid}/entry/${ref.i}${sub ? '?sub=' + encodeURIComponent(sub) : ''}`).catch((e) => { diffCache.delete(key); throw e; }));
  const r = await diffCache.get(key);
  return r.tools?.[ref.k]?.input || '';
}
// A real line diff of an edit, like the desktop app: unchanged lines stay as plain context
// (long unchanged stretches fold into "Show N unmodified lines"), removed lines red, added
// lines green, and the changed words inside a changed line marked.
const diffLines = (x) => (typeof x === 'string' && x.length ? x.replace(/\n$/, '').split('\n') : []);
function lineOps(a, b) {
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const A = a.slice(s, a.length - e), B = b.slice(s, b.length - e), n = A.length, m = B.length;
  const ops = a.slice(0, s).map((l) => ['=', l]);
  if (n * m > 4e6) { // too big to compare line by line: all out, all in
    A.forEach((l) => ops.push(['-', l])); B.forEach((l) => ops.push(['+', l]));
  } else {
    const W = m + 1, T = new Uint32Array((n + 1) * W); // longest common run from (i, j) on
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i * W + j] = A[i] === B[j] ? T[(i + 1) * W + j + 1] + 1 : Math.max(T[(i + 1) * W + j], T[i * W + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { ops.push(['=', A[i]]); i++; j++; } else if (T[(i + 1) * W + j] >= T[i * W + j + 1]) ops.push(['-', A[i++]]); else ops.push(['+', B[j++]]);
    }
    while (i < n) ops.push(['-', A[i++]]);
    while (j < m) ops.push(['+', B[j++]]);
  }
  a.slice(a.length - e).forEach((l) => ops.push(['=', l]));
  return ops;
}
// The changed middle of a line pair, marked (only when the lines are mostly alike).
function wordMarks(o, n) {
  let p = 0, q = 0;
  while (p < o.length && p < n.length && o[p] === n[p]) p++;
  while (q < o.length - p && q < n.length - p && o[o.length - 1 - q] === n[n.length - 1 - q]) q++;
  if (p + q < Math.max(o.length, n.length) * 0.4) return [esc(o), esc(n)];
  const mark = (x) => `${esc(x.slice(0, p))}<mark>${esc(x.slice(p, x.length - q))}</mark>${esc(x.slice(x.length - q))}`;
  return [mark(o), mark(n)];
}
const DIFF_CONTEXT = 3, DIFF_MAX_ROWS = 1500;
function diffBlockHTML(o, n, numbered, counts) {
  const ops = lineOps(diffLines(o), diffLines(n));
  for (const [t] of ops) { if (t === '-') counts.del++; else if (t === '+') counts.add++; }
  const html = ops.map(([, l]) => esc(l));
  // Changed words: pair each removed line with the added line in the same spot of a change.
  for (let k = 0; k < ops.length;) {
    if (ops[k][0] !== '-') { k++; continue; }
    let d = k; while (d < ops.length && ops[d][0] === '-') d++;
    let a = d; while (a < ops.length && ops[a][0] === '+') a++;
    for (let x = 0; x < Math.min(d - k, a - d); x++) [html[k + x], html[d + x]] = wordMarks(ops[k + x][1], ops[d + x][1]);
    k = a;
  }
  let oNo = 0, nNo = 0, rows = 0;
  const row = (t, k) => {
    if (t === '-') oNo++; else if (t === '+') nNo++; else { oNo++; nNo++; }
    rows++;
    return `<div class="dr ${t === '-' ? 'del' : t === '+' ? 'add' : 'ctx'}">${numbered ? `<span class="dn">${t === '-' ? '' : nNo}</span>` : ''}<span class="ds">${t === '=' ? ' ' : t === '-' ? '−' : '+'}</span><span class="dc">${html[k] || ' '}</span></div>`;
  };
  let out = '';
  for (let k = 0; k < ops.length;) {
    if (rows >= DIFF_MAX_ROWS) { out += `<div class="dMore">… ${ops.length - k} more lines</div>`; break; }
    if (ops[k][0] !== '=') { out += row(ops[k][0], k); k++; continue; }
    let z = k; while (z < ops.length && ops[z][0] === '=') z++;
    // Keep a few lines of context next to each change; fold the rest.
    const keepHead = k === 0 ? 0 : DIFF_CONTEXT, keepTail = z === ops.length ? 0 : DIFF_CONTEXT;
    const hide = z - k - keepHead - keepTail;
    if (hide < 4) { for (let x = k; x < z; x++) out += row('=', x); } else {
      for (let x = k; x < k + keepHead; x++) out += row('=', x);
      let hid = '';
      for (let x = k + keepHead; x < z - keepTail; x++) hid += row('=', x);
      out += `<button type="button" class="dFold">Show ${hide} unmodified line${hide > 1 ? 's' : ''}</button><div class="dHid hidden">${hid}</div>`;
      for (let x = z - keepTail; x < z; x++) out += row('=', x);
    }
    k = z;
  }
  return `<div class="diff${numbered ? ' numbered' : ''}"><div class="dRows">${out || '<div class="dr ctx"><span class="ds"> </span><span class="dc muted">(no change)</span></div>'}</div></div>`;
}
// counts (optional) gets the lines added and removed, as this diff counts them.
function diffHTML(name, raw, counts = { add: 0, del: 0 }) {
  let inp;
  try { inp = JSON.parse(raw); } catch { return `<div class="muted small diffNote">${name === 'Write' ? 'Wrote the whole file' : 'A large edit'}: too long to show here.</div>`; }
  const blocks = name === 'MultiEdit' ? (inp.edits || []).map((x) => [x.old_string, x.new_string])
    : name === 'Edit' ? [[inp.old_string, inp.new_string]]
    : [['', inp.content ?? inp.new_source ?? '']];
  // A whole file written has real line numbers; an edit's snippet doesn't.
  return blocks.map(([o, n]) => diffBlockHTML(o, n, name === 'Write', counts)).join('');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('.dFold');
  if (!b) return;
  b.nextElementSibling?.classList.remove('hidden');
  b.remove();
});
async function openFileDiff(row, show) {
  const box = row.nextElementSibling;
  const open = show ?? box.classList.contains('hidden');
  box.classList.toggle('hidden', !open);
  row.classList.toggle('open', open);
  if (!open || box.dataset.loaded) return;
  box.dataset.loaded = '1';
  box.innerHTML = '<div class="muted small">Loading…</div>';
  try {
    const refs = JSON.parse(row.dataset.refs);
    const parts = await Promise.all(refs.map(async (r) => diffHTML(r.name, await toolInput(r))));
    box.innerHTML = parts.join('');
  } catch (e) { box.dataset.loaded = ''; box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
for (const host of ['#transcript', '#details']) $(host).addEventListener('click', (ev) => {
  const row = ev.target.closest('.fcRow');
  if (row) return openFileDiff(row);
  const card = ev.target.closest('.filesCard');
  if (ev.target.closest('.fcMore')) { card.classList.add('showAll'); ev.target.closest('.fcMore').remove(); return; }
  if (ev.target.closest('.fcAll') && host === '#transcript' && !state.chat?.subagent) {
    return openChanges([...card.querySelectorAll('.fcRow')].map((r) => r.title));
  }
  if (ev.target.closest('.fcAll')) {
    card.classList.add('showAll'); card.querySelector('.fcMore')?.remove();
    const rows = [...card.querySelectorAll('.fcRow')];
    const anyClosed = rows.some((r) => !r.classList.contains('open'));
    rows.forEach((r) => openFileDiff(r, anyClosed));
  }
});
$('#transcript').addEventListener('click', (ev) => {
  const b = ev.target.closest('.actSum');
  if (!b) return;
  if (b.dataset.liveKey != null) {
    // a running reply's activity line: opens its list of calls
    const s = (state.openLiveActs ||= new Set()), k = b.dataset.liveKey;
    if (s.has(k)) s.delete(k); else s.add(k);
    return drawPending();
  }
  state.openActs ||= new Set();
  if (state.openActs.has(b.dataset.key)) state.openActs.delete(b.dataset.key); else state.openActs.add(b.dataset.key);
  regroup();
});
// A call opened in a running reply's list stays open while the reply redraws.
$('#transcript').addEventListener('toggle', (ev) => {
  const id = ev.target.dataset?.liveTool;
  if (!id) return;
  const s = (state.openLiveTools ||= new Set());
  if (ev.target.open) s.add(id); else s.delete(id);
}, true);

function addLoadEarlier() {
  const t = $('#transcript');
  t.querySelector('.loadEarlier')?.remove();
  const parts = (state.chat?.earlier?.length || 0) - (state.chat?._partsShown || 0);
  if (!state.first && parts <= 0) return;
  const b = document.createElement('button');
  b.className = 'loadMore loadEarlier';
  b.textContent = state.first ? `Load earlier messages (${state.first})` : 'Show earlier in this chat';
  b.onclick = () => (state.first ? renderEarlier(state.first - CHUNK) : loadEarlierPart());
  t.insertBefore(b, t.firstChild);
}

// Prepend older entries without moving what's on screen.
function renderEarlier(from) {
  from = Math.max(0, from);
  if (!state.chat || from >= state.first) return;
  const t = $('#transcript');
  const prevH = t.scrollHeight, prevTop = t.scrollTop;
  const frag = document.createDocumentFragment();
  for (let k = from; k < state.first; k++) frag.appendChild(buildEntry(state.chat.entries[k]));
  t.querySelector('.loadEarlier')?.remove();
  t.insertBefore(frag, t.firstChild);
  state.first = from;
  addLoadEarlier();
  regroup();
  t.scrollTop = prevTop + (t.scrollHeight - prevH);
}

// A desktop chat that was compacted or rewound continues in a new transcript;
// the app still scrolls back through the old one, so ChatLens does too.
async function loadEarlierPart() {
  const c = state.chat;
  const k = (c.earlier?.length || 0) - (c._partsShown || 0) - 1;
  if (k < 0) return;
  const part = c.earlier[k];
  const r = await api(`/api/chat/${part.session_id}?end=${part.end}`);
  if (state.chat !== c) return;
  const planIds = new Set(r.entries.flatMap((x) => (x.tools || []).filter((t) => isPlanTool(t) || isChapterTool(t)).map((t) => t.id)));
  const t = $('#transcript');
  const prevH = t.scrollHeight, prevTop = t.scrollTop;
  const frag = document.createDocumentFragment();
  for (const e of r.entries) {
    (e.tools || []).forEach((x) => { x.q = undefined; }); // old questions are long answered
    if (e.role === 'tool' && planIds.has(e.toolUseId)) e._plumb = true;
    frag.appendChild(buildEntry(e, `p${k}_`, part.session_id));
  }
  const div = document.createElement('div');
  div.className = 'partDivider';
  div.textContent = 'Continued in a new transcript';
  frag.appendChild(div);
  t.querySelector('.loadEarlier')?.remove();
  t.insertBefore(frag, t.firstChild);
  c._partsShown = (c._partsShown || 0) + 1;
  addLoadEarlier();
  regroup();
  t.scrollTop = prevTop + (t.scrollHeight - prevH);
}

function renderHeader() {
  const c = state.chat;
  panesChatChanged();
  $('#empty').classList.add('hidden');
  $('#chatHeader').classList.remove('hidden');
  $('#chatTitle').textContent = c.subagent ? `${c.title} › ${c.subagent_description || c.subagent}` : c.title;
  const li = state.byId.get(c.session_id);
  $('#chatMeta').innerHTML = [
    esc(li ? folderLabel(li) : (c.cwd || c.project)), esc(fmtShort(c.updated)), c.model && esc(c.model.replace(/^claude-/, '')),
    c.git_branch && c.git_branch !== 'HEAD' && `branch ${esc(c.git_branch)}`, c.archived && 'archived',
  ].filter(Boolean).join(' · ');
  $('#chatMeta').title = [c.cwd, `${fmtDate(c.created)} → ${fmtDate(c.updated)}`, `transcript ${c.session_id}`, c.desktop_id && `desktop ${c.desktop_id}`, c.cost_usd != null && `$${c.cost_usd.toFixed(2)}`].filter(Boolean).join('\n');
  const sel = $('#subagent');
  if (c.subagents.length) {
    sel.classList.remove('hidden');
    sel.innerHTML = `<option value="">Main chat (${c.subagent ? '' : c.entries.length + ' entries'})</option>` +
      c.subagents.map((a) => `<option value="${esc(a.id)}" ${a.id === c.subagent ? 'selected' : ''}>Subagent: ${esc(a.description)} (${a.entries})</option>`).join('');
  } else sel.classList.add('hidden');
  $('#findInChat').value = ''; $('#findCount').textContent = '';
  $('#replyBar').classList.remove('hidden');
  $('#tabChat').disabled = false;
  $('#replyNotice').classList.add('hidden'); $('#replyBar').dataset.notice = '';
  if (!$('#deskRefresh').innerHTML.includes('Refreshing the desktop app') || !c.desktop_id) $('#deskRefresh').classList.add('hidden');
  setReplyBusy(!!(state.pending && !state.pending.done && state.pending.sessionId === c.session_id));
  if (state.pending) drawPending(true);
  else resumeInline(c.session_id);
  updateLivePill();
  applyChatSettings();
  loadDetails();
  if (state.suggest?.sid !== c.session_id) state.suggest = null;
  setReplyPlaceholder();
  suggestSoon();
  focusAssistantOnChat();
  markSeen(c.session_id);
  scheduleTail(true);
  $('#chatHeader').classList.remove('tools-open');
  renderHeaderExtras();
}
// ---- following an open chat as it grows (live sessions on the PC) ----
function updateLivePill() {
  if (!state.chat) return;
  updateReplyState();
  const l = state.byId.get(state.chat.session_id)?.live;
  let pill = $('#livePill');
  updateDock(); regroup(); renderDetails();
  if (l?.status !== 'busy') suggestSoon();
  if (typeof panesRefreshSoon === 'function') panesRefreshSoon();
  // While it works (or a reply from here runs), the spinner beside the title says so (like the desktop app); no pill too.
  if (!l || l.status === 'busy' || (typeof replyBusy === 'function' && replyBusy())) { pill?.remove(); return; }
  if (!pill) { pill = document.createElement('span'); pill.id = 'livePill'; $('#chatTitle').prepend(pill); }
  pill.className = `livePill ${l.status === 'busy' ? '' : 'idle'}`;
  pill.innerHTML = `${liveDot(l)}${l.status === 'busy' ? 'Working' : (l.desktop ? 'Open in desktop' : 'Running')}`;
}
let tailTimer = null;
function scheduleTail(now) {
  clearTimeout(tailTimer);
  if (!state.chat || state.chat.subagent) return;
  const live = state.byId.get(state.chat.session_id)?.live;
  const recent = Date.now() - new Date(state.chat.updated || 0).getTime() < 10 * 60e3;
  const waiting = state.pending?.done && state.pending.sessionId === state.chat.session_id;
  const delay = document.visibilityState !== 'visible' ? 30000 : (waiting || live?.status === 'busy') ? 1000 : (live || recent) ? 3000 : 15000;
  tailTimer = setTimeout(tail, now ? 0 : delay);
}
async function tail() {
  const chat = state.chat;
  if (!chat || chat.subagent) return;
  try {
    // A chat just started here (a fork) shows a stand-in history until its own transcript exists.
    // After an edit or rewind sent from here, the entries it replaced are fetched again (they now show as replaced).
    const p0 = state.pending?.sessionId === chat.session_id ? state.pending : null;
    const from = chat._new ? 0 : p0?.rewoundAt != null ? Math.min(chat.entries.length, p0.rewoundAt + 2) : chat.entries.length;
    const r = await api(`/api/chat/${chat.session_id}/tail?from=${from}`);
    if (state.chat !== chat) return;
    if (chat._new) { if (r.total) adoptNewChat(chat, r); settlePending(); }
    else {
    const lastOld = JSON.stringify(chat.entries[r.total - 1] || null), lastNew = JSON.stringify(r.entries.at(-1) || null);
    if (r.total !== chat.entries.length || lastOld !== lastNew) {
      const t = $('#transcript');
      // (entries held back behind a reply running from here count as shown: its inline turn stands in for them)
      const held = state.pending?.sessionId === chat.session_id ? Math.min(state.pending.startTotal, chat.entries.length) : chat.entries.length;
      const allShown = state.rendered >= held;
      const stick = allShown && t.scrollTop + t.clientHeight > t.scrollHeight - 160;
      if (!stick && r.total > chat.entries.length) showNewMessagesPill();
      chat.entries.splice(r.start, Infinity, ...r.entries);
      chat.updated = r.updated;
      if (r.context !== undefined) { chat.context = r.context; renderUsage(); }
      const redrawFrom = Math.max(r.start, state.first || 0);
      if (state.rendered > redrawFrom) {
        // re-draw the changed tail in place
        for (let k = redrawFrom; k < state.rendered; k++) removeEntryEls(k);
        state.rendered = redrawFrom;
        renderMore(allShown ? chat.entries.length : redrawFrom);
      } else if (state.rendered < chat.entries.length) {
        const b = $('#transcript .loadMore:not(.loadEarlier)'); if (b) b.textContent = `Load more (${chat.entries.length - state.rendered} remaining)`;
      }
      if (stick) t.scrollTop = t.scrollHeight;
      refreshDecisionCards();
      detailsSoon();
      suggestSoon();
    }
    settlePending();
    }
  } catch (e) {
    if (/not found/i.test(e.message) && !chat._new) return; // the chat was deleted: stop following it
    /* offline: try again later */
  }
  scheduleTail(state.pending?.done && state.pending.sessionId === chat.session_id ? false : undefined);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { scheduleTail(true); loadChats().catch(() => {}); } });
// A new chat's own transcript is in: it replaces the stand-in history once your message shows in it.
function adoptNewChat(chat, r) {
  const p = state.pending?.sessionId === chat.session_id ? state.pending : null;
  let start = r.entries.length;
  if (p) {
    const first = ((p.history?.[0] || p).text || '').trim().slice(0, 200);
    start = r.entries.findLastIndex((e) => e.role === 'user' && !e.meta && (e.text || '').trim().startsWith(first));
    if (start < 0) return false; // your message hasn't reached it yet
    p.startTotal = start;
  }
  chat.entries = r.entries; chat.updated = r.updated || chat.updated; delete chat._new;
  renderHeaderExtras(); loadDetails(); sbNoteViewed(); // the header, Details and unread state of the real chat
  const t = $('#transcript');
  [...t.children].forEach((x) => { if (x.id !== 'pendingTurn' && x.id !== 'promptDock') x.remove(); });
  state.first = state.rendered = Math.max(0, start - CHUNK);
  renderMore(start);
  addLoadEarlier();
  loadChats().catch(() => {}); // the new chat's row in the sidebar
  return true;
}

$('#subagent').addEventListener('change', (e) => { location.hash = `#/chat/${state.chat.session_id}${e.target.value ? '/sub/' + e.target.value : ''}`; });

// Never shown, as in the desktop app: the note Claude Code adds before a command you ran yourself,
// and /compact with its output (the "Compacted session" row stands for them).
const HIDDEN_META = /^\s*(<local-command-caveat>|<command-name>\/compact<\/command-name>|<local-command-stdout>Compacted\b)/;
function visible(e) {
  if (e.role === 'user' && e.meta && (viewMode() !== 'verbose' || HIDDEN_META.test(e.text || ''))) return false;
  return true;
}

// Pictures attached to a message, drawn above its bubble like the desktop app does.
// What ChatLens adds under a message about its attachments (lib/uploads.mjs, lib/video.mjs).
const NOTES = /\n\n\[(Attached files|Video stills) — [^\]\n]*\]\n/;
function splitNotes(text) {
  const cut = text.search(NOTES), main = text.slice(0, cut), files = [], videos = [];
  for (const l of text.slice(cut).split('\n')) {
    const v = /^- (.+) \(([^(]*), \d+×\d+\): (\d+) stills: /.exec(l), f = !v && /^- (.+?) \(/.exec(l);
    if (v) videos.push({ name: v[1], len: v[2], stills: Number(v[3]) });
    else if (f) files.push({ name: f[1].split(/[\\/]/).pop() });
  }
  return { main, videos, files: files.filter((f) => !videos.some((v) => v.name === f.name || f.name.startsWith(`${v.name.replace(/\.[^.]+$/, '').slice(0, 60)} still `))) };
}
// A message's own words, to copy or write again: stills don't come along with those.
const ownText = (e) => (e.role === 'user' && /\n\n\[Video stills — /.test(e.text || '') ? splitNotes(e.text).main : e.text || '');
const userActionsHTML = (e, sid) => `${e.edited ? `<div class="editedMark" title="${esc(fmtDate(e.ts))}">(edited)</div>` : ''}${e.uuid && !sid && !state.chat?.subagent ? `<div class="uActions"><span class="msgWhen" title="${esc(fmtDate(e.ts))}">${esc(agoText(e.ts))}</span><button type="button" class="iconBtn editMsg" data-edit="${e.i}" title="Fork from here&#10;Starts a new session from this point. This one stays as it is." aria-label="Fork from here"><svg><use href="#i-fork"/></svg></button>${e.parent ? `<button type="button" class="iconBtn" data-msg-rewind="${e.i}" title="Rewind to here&#10;${e.precompact ? PRECOMPACT_TIP : 'Takes this message and everything after it out of the conversation.'}" aria-label="Rewind to here"><svg><use href="#i-undo"/></svg></button><button type="button" class="iconBtn" data-msg-edit="${e.i}" title="Edit message&#10;${e.precompact ? PRECOMPACT_TIP : 'Saving sends this as your latest message and restarts from here.'}" aria-label="Edit message"><svg><use href="#i-pencil"/></svg></button>` : ''}<button type="button" class="iconBtn" data-copy="${e.i}" title="Copy message" aria-label="Copy message"><svg><use href="#i-copy"/></svg></button></div>` : ''}`;
function imgsHTML(e, sid, from = 0, to = e.imgs) {
  if (!e.imgs || to <= from || (!sid && state.chat?.subagent)) return '';
  const id = sid || state.chat?.session_id;
  return `<div class="imgs">${Array.from({ length: to - from }, (_, k) => k + from).map((k) => `<button type="button" class="thumb" data-src="/img/${id}/${e.i}/${k}" aria-label="Open image ${k + 1}"><img loading="lazy" alt="" src="/img/${id}/${e.i}/${k}"></button>`).join('')}</div>`;
}
// Pictures Claude made on the PC and named in a reply: asked for when the reply comes into view, shown under it.
const madePics = new Map(); // "<chat>/<entry>" -> { pics, offline, at }
const madeSeen = new IntersectionObserver((xs) => xs.forEach((x) => { if (x.isIntersecting) { madeSeen.unobserve(x.target); loadMadePics(x.target); } }), { rootMargin: '300px' });
function showMadePics(el) {
  const got = madePics.get(`${el.dataset.chat}/${el.dataset.n}`);
  if (got) drawMadePics(el, got);
  if (!got || got.offline || Date.now() - got.at > 60e3) madeSeen.observe(el);
}
async function loadMadePics(el, again) {
  const key = `${el.dataset.chat}/${el.dataset.n}`;
  let r;
  try { r = await api(`/api/pictures/${key}${again ? '?again' : ''}`); } catch { return; }
  r.at = Date.now();
  madePics.set(key, r);
  if (!el.isConnected) return;
  const t = $('#transcript'), atEnd = t.scrollHeight - t.scrollTop - t.clientHeight < 160;
  drawMadePics(el, r);
  if (atEnd && t.contains(el)) t.scrollTop = t.scrollHeight;
}
function drawMadePics(el, { pics, offline }) {
  const sig = JSON.stringify([pics, !!offline]);
  if (el.dataset.sig === sig) return; // (a picture being loaded isn't started over)
  el.dataset.sig = sig;
  const at = (p) => `/picture/${el.dataset.chat}/${p.id}`;
  el.innerHTML = (pics.length ? `<div class="madeGrid${pics.length === 1 ? ' one' : ''}">${pics.map((p) => `<button type="button" class="thumb" data-src="${at(p)}" data-name="${esc(p.name)}" title="${esc(p.name)}" aria-label="Open ${esc(p.name)}"><img loading="lazy" alt="" src="${at(p)}?small"><span class="cap">${esc(p.name)}</span></button>`).join('')}</div>` : '')
    + (offline && !pics.length ? `<div class="madeOff">Pictures named here are on the PC, which isn’t answering. <button type="button" class="linkBtn" data-made-again title="${esc(offline)}">Try again</button></div>` : '');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-made-again]');
  if (!b) return;
  const el = b.closest('.madePics');
  b.disabled = true; b.textContent = 'Asking…'; delete el.dataset.sig;
  loadMadePics(el, true);
});
// A picture that didn't arrive (PC off, file gone): say so on its tile; a click tries again.
document.addEventListener('error', (e) => {
  const th = e.target.tagName === 'IMG' && e.target.closest?.('.madePics .thumb');
  if (th) { th.classList.add('gone'); th.querySelector('.cap').textContent = `${th.dataset.name} · couldn’t load, tap to try again`; }
}, true);
function entryHTML(e, prefix = 'e', sid = '') {
  // Only system notes and messages from elsewhere get a label; the rest reads like the app.
  let who = '';
  if (e.from) who = e.from === 'ChatLens' ? 'via ChatLens' : `from ${esc(e.from)}`;
  else if (e.meta) who = 'system';
  else if (e.sidechain) who = 'subagent';
  const head = who ? `<div class="who"><span>${who}</span></div>` : '';
  if (e.role === 'tool') {
    return `<details class="tool result ${e.isError ? 'err' : ''}"><summary>${e.isError ? 'Error: ' : ''}${esc((e.text || '').slice(0, 160)) || '(no output)'}</summary><pre>${esc(e.text)}</pre>${e.more ? `<button class="more" data-full="${e.i}">Load full output</button>` : ''}</details>`;
  }
  if (e.role === 'assistant') {
    if (e.error) return turnErrorHTML(e);
    if (isNoResponse(e)) return '<div class="statusRow stopRow">You stopped Claude’s response</div>'; // Claude Code's stand-in reply after a stop
    const cards = (e.tools || []).map((t) => decisionHTML(e, t)).filter(Boolean).join('') + planLinesHTML(e) + sessionCardsHTML(e, sid);
    return `${thinkHTML(e, sid)}<div class="body">${e.text ? md(e.text) : ''}</div>${e.pics && (sid || !state.chat?.subagent) ? `<div class="madePics" data-chat="${esc(sid || state.chat?.session_id || '')}" data-n="${e.i}"></div>` : ''}${cards}${e.text && !sid && !state.chat?.subagent ? `<div class="aActions"><button type="button" class="iconBtn" data-copy="${e.i}" title="Copy" aria-label="Copy"><svg><use href="#i-copy"/></svg></button><button type="button" class="iconBtn retryBtn" data-retry="${e.i}" title="Retry: send your last message again" aria-label="Retry"><svg><use href="#i-retry"/></svg></button></div>` : ''}`;
  }
  if (e.role === 'user' && !e.meta && NOTES.test(e.text || '')) {
    // Attachments sent from ChatLens: show them as chips, not as file paths; a video's stills fold up behind it.
    const { main, files, videos } = splitNotes(e.text), n = videos.reduce((k, v) => k + v.stills, 0);
    const inMsg = e.imgs >= n ? n : 0; // (relayed into the desktop app, the stills are files)
    const vids = videos.length ? `<details class="stills"><summary>🎬 ${esc(videos.map((v) => `${v.name} · ${v.len}`).join(', '))} · ${plural(n, 'still')}</summary>${inMsg ? imgsHTML(e, sid, e.imgs - n) : ''}</details>` : '';
    return `${inMsg ? imgsHTML(e, sid, 0, e.imgs - n) : imgsHTML(e, sid)}${vids}${main ? `<div class="body">${esc(main)}</div>` : ''}${filesLine(files)}${userActionsHTML(e, sid)}${head}`;
  }
  if (e.role === 'summary') return compactRowHTML(e);
  if (isStopNote(e)) return '<div class="statusRow stopRow">You stopped Claude’s response</div>';
  if (e.role === 'user' && !e.meta) return `${imgsHTML(e, sid)}${e.text ? `<div class="body">${esc(e.text)}</div>` : ''}${userActionsHTML(e, sid)}${head}`;
  return head + `<div class="body">${esc(e.text)}</div>`;
}
const PRECOMPACT_TIP = 'From before the session was compacted: this chat can’t be rewound that far, so sending starts a new chat from here.';
// Pick the most telling field of a tool input for the one-line header.
function inputLabel(s) {
  const m = /"(command|file_path|pattern|url|query|description|prompt|path|content)"\s*:\s*"((?:[^"\\]|\\.){0,200})/.exec(s);
  if (!m) return s.slice(0, 160);
  try { return JSON.parse('"' + m[2].replace(/\\$/, '') + '"'); } catch { return m[2]; }
}
const prettyJSON = (s) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } };

function renderMore(upTo) {
  const entries = state.chat.entries;
  // While a reply from ChatLens is in flight, its synced copy waits behind the inline view.
  const p = state.pending;
  const cap = p && p.sessionId === state.chat.session_id ? Math.min(p.startTotal, entries.length) : entries.length;
  const end = Math.min(cap, Math.max(upTo, state.rendered + CHUNK));
  if (end <= state.rendered) return;
  const frag = document.createDocumentFragment();
  for (let k = state.rendered; k < end; k++) frag.appendChild(buildEntry(entries[k]));
  $('#transcript').querySelector('.loadMore:not(.loadEarlier)')?.remove();
  const pend = $('#pendingTurn');
  if (pend) $('#transcript').insertBefore(frag, pend); else $('#transcript').appendChild(frag);
  state.rendered = end;
  updateDock();
  regroup();
  if (end < cap) {
    const b = document.createElement('button');
    b.className = 'loadMore';
    b.textContent = `Load more (${entries.length - end} remaining)`;
    b.onclick = () => renderMore(state.rendered + CHUNK);
    $('#transcript').appendChild(b);
  }
}
// infinite scroll, both ways
$('#transcript').addEventListener('scroll', () => {
  const t = $('#transcript');
  if (!state.chat) return;
  if (state.rendered < state.chat.entries.length && t.scrollTop + t.clientHeight > t.scrollHeight - 600) renderMore(state.rendered + CHUNK);
  if (state.first > 0 && t.scrollTop < 300) renderEarlier(state.first - CHUNK);
});

function jumpTo(i) {
  if (i < (state.first || 0)) renderEarlier(i - 20);
  if (i >= state.rendered) renderMore(i + 20);
  const el = document.getElementById('e' + i);
  if (!el) return;
  el.classList.remove('hidden');
  el.querySelectorAll('details').forEach((d) => (d.open = true));
  // Tall messages: show their start, not their middle.
  el.scrollIntoView({ block: el.offsetHeight > $('#transcript').clientHeight * 0.7 ? 'start' : 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

$('#transcript').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button.more');
  if (!b) return;
  const i = Number(b.dataset.full);
  const sub = state.chat.subagent;
  const r = await api(`/api/chat/${state.chat.session_id}/entry/${i}${sub ? '?sub=' + sub : ''}`);
  const e = state.chat.entries[i];
  if (e.role === 'tool') { e.text = r.text; e.more = false; }
  else if (r.tools) { e.tools = e.tools.map((t, k) => ({ ...t, input: r.tools[k]?.input ?? t.input, more: false })); }
  replaceEntry(i);
  [document.getElementById('e' + i), document.getElementById('e' + i + 't')].forEach((el) => el?.querySelectorAll('details').forEach((d) => (d.open = true)));
});

// Redraw what's on screen (after the transcript view changes).
// You stay where you were reading: at the end if you were there, otherwise the message at the
// top of the view (or the nearest one the new view still shows) stays at the same height.
function rerenderTranscript() {
  if (!state.chat) return;
  const t = $('#transcript');
  const atEnd = t.scrollHeight - t.scrollTop - t.clientHeight < 160 && state.rendered >= state.chat.entries.length;
  const anchor = atEnd ? null : topEntry(t);
  const from = state.first || 0, to = state.rendered;
  t.innerHTML = '';
  state.chat._partsShown = 0;
  state.first = state.rendered = from;
  state.openActs = new Set();
  renderMore(to);
  addLoadEarlier();
  if (state.pending) drawPending();
  if (atEnd) return scrollToBottom();
  if (!anchor) return;
  const shown = (k) => { const el = document.getElementById('e' + k); return el && el.offsetHeight ? el : null; };
  let el = null;
  for (let k = anchor.i; k < state.rendered && !el; k++) el = shown(k);
  for (let k = anchor.i - 1; k >= from && !el; k--) el = shown(k);
  if (el) t.scrollTop += el.getBoundingClientRect().top - t.getBoundingClientRect().top - anchor.off;
}
// The first message whose bottom is inside the view, and how far below the view's top it starts.
function topEntry(t) {
  const top = t.getBoundingClientRect().top;
  for (const el of t.children) {
    const m = /^e(\d+)$/.exec(el.id);
    if (!m || !el.offsetHeight) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom > top + 4) return { i: Number(m[1]), off: r.top - top };
  }
  return null;
}

// find in chat (uses the server search scoped to this chat, so it covers unrendered entries)
let findTimer;
$('#findInChat').addEventListener('input', () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(async () => {
    const q = $('#findInChat').value.trim();
    if (!q || !state.chat) { $('#findCount').textContent = ''; state.findHits = []; return; }
    const r = await api(`/api/search?q=${encodeURIComponent(q)}&session=${state.chat.session_id}`);
    const hits = (r.results[0]?.hits || []).filter((h) => (h.subagent_id || '') === (state.chat.subagent || ''));
    state.findHits = hits; state.findPos = 0;
    $('#findCount').textContent = hits.length ? `1 / ${hits.length}${hits.length >= 200 ? '+' : ''}` : 'no matches';
    if (hits.length) jumpTo(hits[0].index);
  }, 250);
});
$('#findInChat').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !state.findHits?.length) return;
  state.findPos = (state.findPos + (e.shiftKey ? -1 : 1) + state.findHits.length) % state.findHits.length;
  $('#findCount').textContent = `${state.findPos + 1} / ${state.findHits.length}`;
  jumpTo(state.findHits[state.findPos].index);
});

// Make sure entry i is drawn. Nearby: draw up to it. Far away (a long chat): draw a
// fresh stretch around it instead of thousands of entries in between.
function showEntry(i) {
  const c = state.chat;
  if (!c || i < 0 || i >= c.entries.length) return;
  const first = state.first || 0;
  if (i >= first && i < state.rendered) return;
  if (i < first && first - i <= 300) return renderEarlier(i - 20);
  if (i >= state.rendered && i - state.rendered <= 300) return renderMore(i + 40);
  const t = $('#transcript');
  [...t.children].forEach((x) => { if (x.id !== 'pendingTurn') x.remove(); });
  c._partsShown = 0;
  state.first = state.rendered = Math.max(0, i - 40);
  renderMore(i + CHUNK);
  addLoadEarlier();
}

// An entry's tool calls: unfold their summary line and bring them into view.
function jumpToTool(i) {
  showEntry(i);
  let el = document.getElementById('e' + i + 't');
  if (!el) return jumpTo(i);
  if (el.classList.contains('folded')) {
    let sum = el.previousElementSibling;
    while (sum && !sum.classList.contains('actSum')) sum = sum.previousElementSibling;
    if (sum) { (state.openActs ||= new Set()).add(sum.dataset.key); regroup(); }
    el = document.getElementById('e' + i + 't');
  }
  el.scrollIntoView({ block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// ---------------- chapters ----------------
// Like the desktop app: dashes in the transcript's left margin, one per chapter, the
// current one longer. Hover (or tap) shows the list; a click jumps there. The start of
// the chat is the first chapter. Chats without chapters show nothing.
function chapterList() {
  const c = state.chat;
  if (!c || state.newChat) return [];
  const chs = c.entries.flatMap(chaptersOf);
  return chs.length ? [{ id: 'session-start', i: 0, title: c.title || 'Start of the chat', start: true }, ...chs] : [];
}
function drawToc() {
  const nav = $('#toc');
  const chs = chapterList();
  state.chapters = chs;
  $('#btnChanges').classList.toggle('hidden', !state.chat || state.newChat || !(state.chat.subagents?.length || state.chat.entries.some((e) => e.tools?.some((t) => t.stat))));
  nav.classList.toggle('hidden', !chs.length);
  $('#viewer').classList.toggle('has-toc', !!chs.length);
  if (!chs.length) { nav.classList.remove('open'); return; }
  const sig = JSON.stringify(chs.map((c) => [c.id, c.title, c.summary]));
  if (nav.dataset.sig !== sig) {
    nav.dataset.sig = sig;
    nav.querySelector('.tocDashes').innerHTML = chs.map((c) => `<li data-ch="${esc(c.id)}"><span></span></li>`).join('');
    nav.querySelector('.tocList').innerHTML = chs.map((c) => `<li><button type="button" data-ch="${esc(c.id)}"><i></i><span class="tTitle">${esc(c.title)}</span>${c.summary ? `<span class="tSum">${esc(c.summary)}</span>` : ''}</button></li>`).join('');
    nav.dataset.active = '';
  }
  placeToc();
  markToc();
}
// Pinned to the transcript's box (it lives outside it so it doesn't scroll away).
function placeToc() {
  const nav = $('#toc'), t = $('#transcript');
  if (nav.classList.contains('hidden')) return;
  nav.style.top = t.offsetTop + 16 + 'px';
  nav.style.height = Math.max(60, t.clientHeight - 40) + 'px';
}
// The current chapter: the last one whose heading is above the top of the view.
function currentChapter() {
  const chs = state.chapters || [], t = $('#transcript');
  if (!chs.length) return null;
  const atEnd = state.rendered >= state.chat.entries.length && t.scrollHeight > t.clientHeight + 8 && t.scrollHeight - t.scrollTop - t.clientHeight <= 8;
  if (atEnd) return chs.at(-1).id;
  const line = t.getBoundingClientRect().top + 72;
  let cur = chs[0].id;
  for (const c of chs.slice(1)) {
    const el = document.getElementById('ch-' + c.id);
    if (el ? el.getBoundingClientRect().top <= line : c.i < (state.first || 0)) cur = c.id;
    else break;
  }
  return cur;
}
function markToc() {
  const nav = $('#toc');
  if (nav.classList.contains('hidden')) return;
  const cur = currentChapter();
  if (nav.dataset.active === cur) return;
  nav.dataset.active = cur;
  nav.querySelectorAll('[data-ch]').forEach((x) => {
    const on = x.dataset.ch === cur;
    x.classList.toggle('on', on);
    if (x.tagName === 'BUTTON') x.setAttribute('aria-current', on ? 'true' : 'false');
  });
}
function jumpToChapter(id) {
  const c = (state.chapters || []).find((x) => x.id === id);
  if (!c) return;
  const t = $('#transcript');
  const drawn = c.i >= (state.first || 0) && c.i < state.rendered;
  showEntry(c.i);
  const behavior = drawn ? 'smooth' : 'auto';
  if (c.start) t.scrollTo({ top: 0, behavior });
  else {
    const el = document.getElementById('ch-' + c.id);
    if (el) t.scrollTo({ top: t.scrollTop + el.getBoundingClientRect().top - t.getBoundingClientRect().top - 20, behavior });
  }
  closeToc();
}
function closeToc() {
  $('#toc').classList.remove('open'); $('#tocTip').classList.add('hidden');
  if ($('#toc').contains(document.activeElement)) document.activeElement.blur();
}
let tocFrame = 0;
$('#transcript').addEventListener('scroll', () => { if (!tocFrame) tocFrame = requestAnimationFrame(() => { tocFrame = 0; markToc(); }); }, { passive: true });
window.addEventListener('resize', placeToc);
$('#toc').addEventListener('click', (e) => {
  const b = e.target.closest('.tocList [data-ch]');
  if (b) return jumpToChapter(b.dataset.ch);
  // Touch screens have no hover: a tap on the dashes opens the list.
  if (e.target.closest('.tocDashes')) {
    const nav = $('#toc');
    nav.classList.toggle('open');
    if (nav.classList.contains('open')) nav.querySelector('.tocList [aria-current="true"]')?.scrollIntoView({ block: 'center' });
  }
});
document.addEventListener('pointerdown', (e) => { if ($('#toc').classList.contains('open') && !e.target.closest('#toc, #msgMenu')) closeToc(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeToc(); });
// The summary, beside the row under the pointer.
$('#toc').addEventListener('mouseover', (e) => {
  const tip = $('#tocTip'), b = e.target.closest('.tocList button');
  const sum = b?.querySelector('.tSum')?.textContent;
  if (!sum || !matchMedia('(hover: hover)').matches) return tip.classList.add('hidden');
  const r = b.getBoundingClientRect(), v = $('#viewer').getBoundingClientRect();
  tip.innerHTML = `<b>${esc(b.querySelector('.tTitle').textContent)}</b><span>${esc(sum)}</span>`;
  tip.classList.remove('hidden');
  const left = Math.min(r.right + 8 - v.left, v.width - tip.offsetWidth - 8);
  tip.style.left = Math.max(8, left) + 'px';
  tip.style.top = Math.min(r.top - v.top, v.height - tip.offsetHeight - 8) + 'px';
});
$('#toc').addEventListener('mouseleave', () => $('#tocTip').classList.add('hidden'));

// ---- your chapters: Pin as chapter, rename (double-click), Hide / Delete; kept by ChatLens per chat ----
async function loadChapterEdits(chat) {
  if (chat.subagent || chat._new) return;
  try {
    const r = await api(`/api/chat/${chat.session_id}/chapters`);
    if (state.chat !== chat || !(r.pins?.length || r.hidden?.length || Object.keys(r.renames || {}).length)) return;
    chat._chapters = r;
    const t = $('#transcript'), atEnd = t.scrollHeight - t.scrollTop - t.clientHeight < 160;
    redrawChapters(null);
    if (atEnd) t.scrollTop = t.scrollHeight;
  } catch { /* none */ }
}
// Redraw what a change touches: the entries holding those chapters (all of them when unknown), then the list.
function redrawChapters(entryIdx) {
  const c = state.chat;
  if (!c) return;
  const pins = new Set(chEdits().pins.map((p) => p.uuid));
  const idx = entryIdx != null ? [entryIdx] : c.entries.filter((e) => pins.has(e.uuid) || e.tools?.some(isChapterTool)).map((e) => e.i);
  for (const i of idx) {
    const old = ['', 'c', 't'].map((x) => document.getElementById('e' + i + x)).filter(Boolean);
    if (!old.length) continue;
    old[0].before(buildEntry(c.entries[i]));
    old.forEach((x) => x.remove());
  }
  regroup();
}
function saveChapterEdits(next, entryIdx) {
  const chat = state.chat;
  chat._chapters = next;
  redrawChapters(entryIdx);
  api(`/api/chat/${chat.session_id}/chapters`, { method: 'PUT', body: JSON.stringify(next) }).catch((e) => replyNotice(`Couldn't save the chapter change: ${esc(e.message)}`, true));
}
const copyEdits = () => { const ed = chEdits(); return { pins: [...ed.pins], renames: { ...ed.renames }, hidden: [...ed.hidden] }; };
function pinChapter(e, on) {
  const ed = copyEdits(), id = 'u-' + e.uuid;
  ed.pins = ed.pins.filter((p) => p.uuid !== e.uuid);
  delete ed.renames[id];
  // The default title is the message's first line, like the app.
  if (on) ed.pins.push({ uuid: e.uuid, title: (e.text || '').trim().split('\n')[0].slice(0, 120) || 'Chapter' });
  saveChapterEdits(ed, e.i);
}
function chapterById(id) { return (state.chapters || []).find((c) => c.id === id) || state.chat?.entries.flatMap(chaptersOf).find((c) => c.id === id); }
function renameChapter(id, title) {
  const c = chapterById(id);
  if (!c) return;
  const ed = copyEdits();
  title = title.trim().slice(0, 200);
  const pin = c.user && ed.pins.find((p) => 'u-' + p.uuid === id);
  if (pin) { pin.title = title || pin.title; delete ed.renames[id]; }
  else if (title) ed.renames[id] = title; else delete ed.renames[id];
  saveChapterEdits(ed, c.i);
}
function hideChapter(id) {
  const c = chapterById(id);
  if (!c) return;
  if (c.user) return pinChapter(state.chat.entries[c.i], false); // Delete: a chapter you pinned
  const ed = copyEdits();
  if (!ed.hidden.includes(id)) ed.hidden.push(id);
  saveChapterEdits(ed, c.i);
}
// Rename in place: a field over the title; Enter or leaving it saves, Esc cancels.
// el: the heading, or a row of the chapter list (the field goes beside its button, not in it).
function editChapterTitle(el, id) {
  const c = chapterById(id);
  if (!el || !c || el.parentElement?.querySelector('.chRename') || el.querySelector('.chRename')) return;
  const inp = document.createElement('input');
  inp.className = 'chRename'; inp.value = c.title; inp.setAttribute('aria-label', 'Chapter title');
  const row = el.tagName === 'BUTTON';
  const old = row ? '' : el.innerHTML;
  if (row) { el.hidden = true; el.after(inp); } else { el.innerHTML = ''; el.appendChild(inp); }
  inp.focus(); inp.select();
  let done = false;
  const finish = (save) => {
    if (done) return; done = true;
    if (row) { inp.remove(); el.hidden = false; } else el.innerHTML = old;
    if (save && inp.value.trim() && inp.value.trim() !== c.title) renameChapter(id, inp.value);
    $('#toc').classList.remove('open');
  };
  inp.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true));
  inp.addEventListener('click', (ev) => ev.stopPropagation());
}
$('#transcript').addEventListener('dblclick', (ev) => {
  const h = ev.target.closest('.chapter h3[data-ch-id]');
  if (h && h.id) { getSelection()?.removeAllRanges(); editChapterTitle(h, h.dataset.chId); }
});
$('#toc').addEventListener('dblclick', (ev) => {
  const b = ev.target.closest('.tocList button[data-ch]');
  if (!b || b.dataset.ch === 'session-start') return;
  ev.preventDefault();
  $('#toc').classList.add('open');
  editChapterTitle(b, b.dataset.ch);
});
// The message of yours nearest the top of the view (pinned from the chapter list's menu).
function messageInView() {
  const top = $('#transcript').getBoundingClientRect().top;
  const els = [...$('#transcript').querySelectorAll(':scope > .entry.user:not(.meta):not(.hidden)')].filter((el) => /^e\d+$/.test(el.id));
  const el = els.find((x) => x.getBoundingClientRect().bottom > top + 8) || els.at(-1);
  const e = el && state.chat?.entries[Number(el.id.slice(1))];
  return e?.uuid ? e : null;
}
// A row's menu: Rename, then Hide (Claude's chapters) or Delete (yours); and pin the message in view.
$('#toc').addEventListener('contextmenu', (ev) => {
  const b = ev.target.closest('.tocList button[data-ch]');
  if (!b) return;
  const start = b.dataset.ch === 'session-start';
  const c = start ? null : chapterById(b.dataset.ch);
  if (!start && !c) return;
  ev.preventDefault();
  closeMsgMenu();
  $('#toc').classList.add('open');
  const m = document.createElement('div');
  m.id = 'msgMenu'; m.className = 'ctxMenu'; m.setAttribute('role', 'menu');
  const inView = messageInView(), pinned = inView && chEdits().pins.some((p) => p.uuid === inView.uuid);
  const pinItem = inView && !state.chat.subagent ? `<button type="button" role="menuitem" data-act="pin"><span>${pinned ? 'Unpin the message in view' : 'Pin the message in view as a chapter'}</span></button>` : '';
  m.innerHTML = start ? pinItem : `<button type="button" role="menuitem" data-act="rename"><span>Rename</span></button><hr>` +
    (c.user ? '<button type="button" role="menuitem" data-act="hide" class="danger"><span>Delete</span></button>' : '<button type="button" role="menuitem" data-act="hide"><span>Hide</span></button>') + (pinItem ? '<hr>' + pinItem : '');
  if (!m.innerHTML) return;
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(6, Math.min(ev.clientX, innerWidth - r.width - 6))}px`;
  m.style.top = `${Math.max(6, Math.min(ev.clientY, innerHeight - r.height - 6))}px`;
  m.onclick = (ce) => {
    const a = ce.target.closest('[data-act]');
    if (!a) return;
    ce.stopPropagation();
    closeMsgMenu();
    if (a.dataset.act === 'pin') { $('#toc').classList.remove('open'); pinChapter(inView, !pinned); }
    else if (a.dataset.act === 'rename') { $('#toc').classList.add('open'); editChapterTitle(b, c.id); }
    else { $('#toc').classList.remove('open'); hideChapter(c.id); }
  };
});

// ---------------- Changes, Background tasks and Plan: panes beside the chat (public/panes.js) ----------------

// ---------------- navigation ----------------
// Phone: one screen at a time (body[data-view]) with a bottom tab bar.
// Tablet: Claude is a drawer. Desktop: everything visible.
const mqPhone = matchMedia('(max-width: 759px)');
const mqDesktop = matchMedia('(min-width: 1180px)');
const coarse = matchMedia('(pointer: coarse)').matches;
const claudeIsOpen = () => document.body.classList.contains('claude-open') || (mqPhone.matches && document.body.dataset.view === 'claude');
function setView(v) {
  if (v !== 'claude' && claudeIsOpen()) closeClaude();
  document.body.dataset.view = v;
}
function openClaude(tab = 'assistant') {
  setSideTab(tab);
  if (tab === 'assistant') $('#claudeDot').classList.add('hidden');
  if (mqDesktop.matches) return setSideHidden(false);
  if (mqPhone.matches) document.body.dataset.view = 'claude';
  else document.body.classList.add('claude-open');
  // Let the phone/browser back button close Claude.
  if (!history.state?.claude) history.pushState({ claude: 1 }, '');
  requestAnimationFrame(() => { const box = $('#messages'); box.scrollTop = box.scrollHeight; });
}
function closeClaude(fromPop) {
  document.body.classList.remove('claude-open');
  if (mqPhone.matches && document.body.dataset.view === 'claude') document.body.dataset.view = state.chat ? 'chat' : 'list';
  if (!fromPop && history.state?.claude) history.back();
}
window.addEventListener('popstate', (e) => { if (!e.state?.claude && claudeIsOpen()) closeClaude(true); });
document.querySelectorAll('.openClaude').forEach((b) => (b.onclick = () => (b.id === 'btnPanel' && mqDesktop.matches ? setSideHidden(!state.sideHidden) : openClaude(b.classList.contains('big') ? 'assistant' : state.sideTab))));
// On a wide screen the header's panel button hides or shows the side panel (remembered), like the app's.
state.sideHidden = ls.get('sideHidden', false);
function setSideHidden(on) {
  state.sideHidden = on;
  ls.set('sideHidden', on);
  document.body.classList.toggle('side-hidden', on);
  $('#btnPanel').setAttribute('aria-pressed', String(!on));
  $('#btnPanel').title = on ? 'Show the side panel' : 'Hide the side panel';
}
setSideHidden(state.sideHidden);
$('#btnCloseClaude').onclick = () => closeClaude();
$('#scrim').onclick = () => closeClaude();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('claude-open')) closeClaude(); });
$('#tabbar').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-go]');
  if (!b || b.disabled) return;
  if (b.dataset.go === 'claude') openClaude(state.sideTab); else setView(b.dataset.go);
});
$('#btnBack').onclick = () => setView('list');
// Phone: find, subagents and the transcript view sit behind the header's … menu.
const toggleTools = () => $('#chatHeader').classList.toggle('tools-open');

const fitPlaceholders = () => { $('#q').placeholder = 'Search sessions'; }; // the desktop app's wording; Enter still searches inside messages
mqPhone.addEventListener('change', fitPlaceholders); fitPlaceholders();

// Phone keyboard: track the visible viewport so composers stay above the keyboard.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const fit = () => { document.documentElement.style.setProperty('--vvh', `${vv.height}px`); if (mqPhone.matches) window.scrollTo(0, 0); };
  vv.addEventListener('resize', fit); fit();
}
document.addEventListener('focusin', (e) => { if (mqPhone.matches && e.target.matches('textarea, input[type=search]')) document.body.classList.add('kb'); });
document.addEventListener('focusout', () => setTimeout(() => { if (!document.activeElement?.matches?.('textarea, input[type=search]')) document.body.classList.remove('kb'); }, 50));

// Auto-growing composers.
function autoGrow(el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.38) + 'px'; }
['#prompt', '#reply'].forEach((s) => $(s).addEventListener('input', (e) => autoGrow(e.target)));

// Reply box under an open chat. Two modes:
//   ask      - ChatLens's Claude answers questions about this chat
//   continue - the chat itself carries on, on the PC, in its own session
// Typing into a chat continues it unless you pick "Ask about it".
state.replyMode = 'continue';
function setReplyMode(mode) {
  state.replyMode = mode;
  $('#replyBar').classList.toggle('mode-ask', mode === 'ask');
  document.querySelectorAll('.replyModes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  setReplyPlaceholder();
  $('#replyNotice').classList.add('hidden'); $('#replyBar').dataset.notice = '';
  updateReplyState();
}
// A chat open in the desktop app can't be continued from here: say so up front.
function updateReplyState() {
  if (!state.chat) return;
  const c = state.byId.get(state.chat.session_id);
  const live = c?.live;
  const ownTurn = !!(state.pending && !state.pending.done && state.pending.sessionId === state.chat.session_id);
  // Busy = Claude is mid-turn in it (in the desktop app or from here): wait.
  // Idle but open in the desktop app = fine; the PC takes the chat over.
  const blocked = state.replyMode === 'continue' && live?.status === 'busy' && !live.desktop && !ownTurn;
  $('#replyBar').classList.toggle('blocked', blocked);
  $('#reply').disabled = blocked;
  $('#replyBar .send').disabled = blocked;
  const shown = $('#replyBar').dataset.notice || '';
  let want = '';
  const behind = state.replyMode === 'continue' && live?.desktop_behind;
  if (behind) want = behind.work && !ownTurn ? 'behind-work' : blocked ? 'behind-blocked' : behind.busy || ownTurn ? 'behind-busy' : 'behind';
  else if (blocked) want = 'busy';
  else if (state.replyMode === 'continue' && live?.desktop && !ownTurn) want = !$('#asMe').checked ? 'idle' : live.desktop_work && live.status !== 'busy' ? 'idle-me-work:' + live.desktop_work.join('|') : 'idle-me'; // (redrawn when the work changes)
  else if (state.replyMode === 'continue' && c?.fork_of) want = 'copy';
  if (want !== shown) {
    if (want && want !== 'busy' && dismissed().has('notice-' + want)) $('#replyNotice').classList.add('hidden');
    else if (want === 'busy') {
      replyNotice(`<b>Claude is working in this chat on ${esc(PC())}.</b> You can reply as soon as it finishes; this box unlocks by itself. <button type="button" class="linkish" data-ask>Ask about it instead</button>`, true);
      $('#replyNotice [data-ask]').onclick = askAboutChat;
    } else if (want === 'behind-work') {
      replyNotice('<b>Claude still has background work running in this chat.</b> It is also open in the desktop app, which won’t show how the work ends. Don’t type in it there: that would stop the work. Messages you send here are fine.', true);
    } else if (want.startsWith('behind')) {
      const at = new Date(behind.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const day = new Date(behind.since).toDateString() === new Date().toDateString() ? '' : ` on ${new Date(behind.since).toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
      replyNotice(`<b>The desktop app’s copy of this chat is out of date.</b> It stopped at ${esc(at + day)} and doesn’t show what came after. ${want === 'behind'
        ? 'Don’t type in it there: Claude would answer without the newer messages. Continue here, or <button type="button" class="linkish" data-refresh-desktop>refresh the desktop app</button> (restarts it once its own chats are idle).'
        : `Claude is still working here, so leave that window alone until it finishes.${blocked ? ' This box unlocks by itself then.' : ''}`}`, true);
    } else if (want.startsWith('idle-me-work')) {
      replyNotice(`<b>Claude left background work running in this chat in the desktop app</b>${workNames(live.desktop_work)}. "Send as me" would stop that work, so ChatLens asks before sending.`, true);
    } else if (want === 'idle-me') {
      replyNotice(live.status === 'busy'
        ? `<b>Claude is busy in this chat in the desktop app.</b> "Send as me" can only go in once it finishes. Turn it off to relay your message into that window now; it waits its turn there, but a relayed message can't approve anything.`
        : `<b>Open in the desktop app.</b> Sent as you, so it counts as your own message. Claude answers here, and the desktop window shows it after it reloads.`, live.status === 'busy' ? true : 'notice-idle-me');
    } else if (want === 'idle') {
      replyNotice(`<b>Open in the desktop app.</b> Relayed: your reply goes straight into that window, and Claude answers there; you'll see it here as it writes. It can't approve anything.${live.status === 'busy' ? ' Claude is busy in it right now, so your message will wait its turn.' : ''}`, 'notice-idle');
    } else if (want === 'copy') {
      replyNotice(`This is a <b>copy</b> of <a href="#/chat/${c.fork_of}">another chat</a>. Replies continue the copy, not the original.`, 'notice-copy');
    } else $('#replyNotice').classList.add('hidden');
    $('#replyBar').dataset.notice = want;
  }
  $('#asMeWrap').classList.toggle('hidden', !(state.replyMode === 'continue' && live?.desktop && !behind)); // a copy that is behind gets no message
}
setReplyMode(state.replyMode);
const workNames = (w) => { const n = (w || []).filter((x) => x !== 'Background work'); return n.length ? ` (${esc(n.slice(0, 2).join(', ').slice(0, 120))}${n.length > 2 ? `, ${n.length - 2} more` : ''})` : ''; };
// key: a closed notice of that kind stays closed (remembered); true: closable for now only.
function replyNotice(html, key) {
  const n = $('#replyNotice');
  n.innerHTML = html + (key ? `<button type="button" class="noticeX" data-dismiss="${key === true ? '' : esc(key)}" aria-label="Close" title="Close"><svg><use href="#i-close"/></svg></button>` : '');
  n.classList.toggle('closable', !!key);
  n.classList.remove('hidden');
  n.dataset.kind = '';
}
const dismissed = () => new Set(ls.get('dismissedNotices', []));
document.addEventListener('click', (e) => {
  const x = e.target.closest('.noticeX');
  if (!x) return;
  const k = x.dataset.dismiss;
  if (k) ls.set('dismissedNotices', [...dismissed().add(k)].slice(-50));
  x.closest('.notice').classList.add('hidden');
});

$('#reply').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) { e.preventDefault(); sendFromKeys(); }
});
// From the keyboard an empty box sends nothing, and never stops Claude (the Stop button does that).
function sendFromKeys() {
  if (state.pending && !state.pending.done && !$('#reply').value.trim() && !readyFiles('reply').length && !state.quotes?.length) return;
  $('#replyBar').requestSubmit();
}
$('#replyBar').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (typeof foldQuotes === 'function') foldQuotes(); // messages attached as context go first, quoted
  const text = $('#reply').value.trim();
  if (state.chat && !state.newChat && !state.editing && localCommand(text)) return;
  if (state.pending && !state.pending.done) {
    if (!text && !readyFiles('reply').length) return stopPending(); // empty box: the button is Stop
    if (uploading('reply')) return replyNotice('Wait for the attachments to finish uploading.');
    return steerSend(state.pending, text); // Enter: into the running reply (Ctrl+Enter queues it)
  }
  if (state.newChat) return startNewChat(text);
  if (state.editing && state.editing.sid === state.chat?.session_id) return startEdit(text);
  if (!state.chat) return;
  if (uploading('reply')) return replyNotice('Wait for the attachments to finish uploading.');
  if (!text && !readyFiles('reply').length) return;
  const id = state.chat.session_id;
  if (state.replyMode === 'continue') {
    // "Send as me" takes the chat over, which can't happen while Claude is busy in it.
    const live = state.byId.get(id)?.live;
    if (live?.desktop && live.status === 'busy' && !$('#asMeWrap').classList.contains('hidden') && $('#asMe').checked) {
      replyNotice('<b>Claude is busy in this chat in the desktop app.</b> "Send as me" can only go in once it finishes, so your message is still in the box. <button type="button" class="linkish" data-relay-now>Relay it now instead</button> (it waits its turn there, but can\'t approve anything).');
      $('#replyNotice [data-relay-now]').onclick = () => continueInline(id, $('#reply').value.trim(), { relay: true });
      return;
    }
    return continueInline(id, text);
  }
  // "Ask about it": a separate assistant conversation in the side panel.
  if (state.streaming) { openClaude(); return; }
  if (!state.conv || state.conv.mode !== 'lens' || (state.conv.focusId || null) !== id) newConversation();
  setFocus(id);
  attach.prompt.push(...attach.reply.splice(0)); renderFiles('reply'); renderFiles('prompt');
  $('#reply').value = ''; autoGrow($('#reply')); $('#reply').blur();
  $('#prompt').value = text;
  if ([...$('#model').options].some((o) => o.value === $('#replyModel').value)) $('#model').value = $('#replyModel').value;
  $('#effort').value = $('#replyEffort').value;
  openClaude('assistant');
  $('#composer').requestSubmit();
});

// ---- continuing a chat right where you're reading it ----
// The new turn streams in at the bottom of the transcript; once the PC's copy
// of the chat syncs back, the real entries take its place.
async function continueInline(sessionId, text, opts = {}) {
  let conv;
  try {
    const r = await fetch('/api/continue', { method: 'POST', headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: sessionId }) });
    const j = await r.json();
    if (r.status === 409) { replyNotice(`${esc(j.message)} <button type="button" class="linkish" data-ask>Ask about it instead</button>`); $('#replyNotice [data-ask]').onclick = askAboutChat; return; }
    if (!r.ok) throw new Error(j.error || r.statusText);
    conv = j;
  } catch (err) { replyNotice(esc(err.message)); return; }
  return sendInline(conv, sessionId, text, opts);
}
// With the switch on, or when the desktop app's copy is out of date: then nothing is relayed into it.
const sendsAsMe = (sid) => !!state.byId.get(sid)?.live?.desktop_behind || (!$('#asMeWrap').classList.contains('hidden') && $('#asMe').checked);
async function sendInline(conv, sessionId, text, opts = {}) {
  state.suggest = null;
  if ($('#replyNotice').dataset.kind === 'unsent') { $('#replyNotice').classList.add('hidden'); $('#replyNotice').dataset.kind = ''; }
  $('#reply').value = ''; autoGrow($('#reply')); if (coarse) $('#reply').blur();
  const rw = opts.rewind || (state.rewind?.sid === sessionId ? state.rewind : null);
  // An edit or rewind takes the chat over (a relayed message can't change its history).
  const asMe = !!rw || (!opts.relay && (opts.asMe || sendsAsMe(sessionId)));
  const files = opts.noFiles ? [] : takeFiles('reply');
  const chat = state.chat;
  if (rw) { endRewind(true); for (let k = rw.i; k < state.rendered; k++) removeEntryEls(k); state.rendered = Math.min(state.rendered, rw.i); regroup(); }
  else renderMore(chat.entries.length); // show everything up to now
  const reply = { role: 'assistant', text: '', tools: [], _live: true };
  const p = { sessionId, conv, text, reply, asMe, files, startTotal: rw ? rw.i : chat.entries.length, rewoundAt: rw ? rw.i : undefined, status: `Sending to ${PC()}…`, done: false, history: [], queued: [] };
  state.pending = p;
  drawPending(true);
  setReplyBusy(true);
  let first;
  try {
    first = await fetch('/api/ask', {
      method: 'POST', headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json' },
      // Ultracode is a Claude Code setting (the "ultracode" word in a message does nothing in a turn run from here).
      body: JSON.stringify({ prompt: text, conversation_id: conv.id, model: $('#replyModel').value, effort: $('#replyEffort').value === 'ultracode' ? 'max' : $('#replyEffort').value, ultracode: $('#replyEffort').value === 'ultracode' || undefined, fast: fastOn() || undefined, permission: $('#replyPerm').value, full_tools: $('#replyPerm').value === 'bypassPermissions', as_me: asMe, refresh_desktop: !!(asMe && ls.get('autoRefreshDesktop', false)), add_to_desktop: ls.get('addToDesktop', true), answering: !!opts.answering, stop_work: opts.stopWork || undefined, rewind_at: rw?.at, restore_files_at: rw?.files ? rw.uuid : undefined, attachments: files.map((f) => f.id) }),
    });
    if (!first.ok) { const j = await first.json().catch(() => ({})); throw Object.assign(new Error(j.error || first.statusText), { work: j.desktop_work }); }
  } catch (err) {
    unsend(p, files, err.message);
    if (err.work && state.chat?.session_id === sessionId) askStopWork(sessionId, text, { ...opts, rewind: rw || undefined }, err.work);
    return;
  }
  follow(conv, reply, first, {
    inline: true,
    status: (t) => { p.status = t; drawPending(); },
    update: () => drawPending(),
    finish: () => finishPending(p),
  });
}

// The desktop app's process for this chat still runs background work, which ends if this goes in from here.
function askStopWork(id, text, opts, work) {
  const canRelay = !opts.rewind && !opts.asMe && !opts.answering;
  replyNotice(`<b>Not sent yet: Claude left background work running in this chat in the desktop app</b>${workNames(work)}. Sending this from here would stop it. <button type="button" class="linkish" data-stop-work>Stop the work and send</button>${canRelay
    ? ' or <button type="button" class="linkish" data-relay-now>relay it to that window</button> (the work goes on, but a relayed message can’t approve anything)' : ''}, or wait until it’s done.`, true);
  $('#replyNotice').dataset.kind = 'unsent';
  const send = (o) => continueInline(id, opts.noFiles ? text : $('#reply').value.trim() || text, { ...opts, ...o });
  $('#replyNotice [data-stop-work]').onclick = () => send({ stopWork: true });
  if (canRelay) $('#replyNotice [data-relay-now]').onclick = () => send({ relay: true });
}
// The message never went in (refused before the turn started): take it back out of the
// transcript, put what was hidden back, and return the text and files to the box.
function unsend(p, files, why) {
  if (state.pending === p) state.pending = null;
  if (state.chat?.session_id === p.sessionId) {
    $('#pendingTurn')?.remove();
    renderMore(state.chat.entries.length);
    setReplyBusy(false);
    if (!$('#reply').value.trim()) { $('#reply').value = p.text; autoGrow($('#reply')); updateSendButton(); }
    if (files?.length && !attach.reply.length) { attach.reply.push(...files); renderFiles('reply'); }
    replyNotice(`<b>${esc(why)}</b> Your message is back in the message box.`, true);
    $('#replyNotice').dataset.kind = 'unsent';
  }
}
const isStopped = (r) => /^Stopped\.?$/.test(r?.error || '');
// After a failed turn that never reached the chat, its text goes back in the box (if that's empty).
function giveBackText(p) {
  if (state.chat?.session_id !== p.sessionId || $('#reply').value.trim() || !p.text) return;
  if (p.reply.text || p.reply.tools.length || p.stopping || isStopped(p.reply)) return; // Claude got it, or you stopped it
  $('#reply').value = p.text; autoGrow($('#reply')); updateSendButton();
}
function stopPending() {
  const p = state.pending;
  if (p?.conv?.id) { p.stopping = true; drawPending(); api('/api/stop', { method: 'POST', body: JSON.stringify({ conversation_id: p.conv.id }) }); }
}

function setReplyBusy(busy) {
  state.replyBusy = busy;
  if (typeof renderQueue === 'function') renderQueue();
  $('#reply').disabled = false; // you can type (and queue) while Claude works
  updateSendButton();
  setReplyPlaceholder();
  renderHeaderExtras(); // the header's working spinner
  if (busy) $('#livePill')?.remove(); // (the spinner says it; no "Running" pill too)
}
// While Claude works: an empty box makes the button Stop; with text it sends it into the running reply.
function updateSendButton() {
  const send = $('#replyBar .send');
  const stop = !!state.replyBusy && !$('#reply').value.trim() && !readyFiles('reply').length;
  send.classList.toggle('stop', stop);
  send.innerHTML = `<svg><use href="#i-${stop ? 'stop' : 'send'}"/></svg>`;
  send.setAttribute('aria-label', stop ? 'Stop' : 'Send');
  send.title = stop ? 'Stop (Esc)' : state.replyBusy ? (ls.get('enterNewline', false) ? 'Send now: Claude reads it at its next step (Ctrl+Enter). Ctrl+Alt+Shift+Enter queues it for later.' : 'Send now: Claude reads it at its next step (Enter). Ctrl+Enter queues it for later.') : '';
}

let pendingRaf = 0;
function drawPending(scroll) {
  if (pendingRaf && !scroll) return;
  if (pendingRaf) cancelAnimationFrame(pendingRaf);
  pendingRaf = requestAnimationFrame(() => {
    pendingRaf = 0;
    const p = state.pending; // read now: it may have settled since this was queued
    let el = $('#pendingTurn');
    if (!p || state.chat?.session_id !== p.sessionId) { el?.remove(); drawPrompts(); if (typeof renderQueue === 'function') renderQueue(); return; }
    const t = $('#transcript');
    const stick = scroll || t.scrollTop + t.clientHeight > t.scrollHeight - 160;
    if (!el) { el = document.createElement('div'); el.id = 'pendingTurn'; }
    const dock = $('#promptDock');
    if (dock) t.insertBefore(el, dock); else t.appendChild(el); // always last (but above its cards)
    const r = p.reply;
    const earlier = (p.history || []).map((h) => `
      <div class="entry user"><div class="who"><span>You · from ChatLens</span></div>${filesLine(h.files)}${h.text ? `<div class="body">${esc(h.text)}</div>` : ''}</div>
      <div class="entry assistant pending">${msgHTML({ ...h.reply, role: 'assistant', _live: false, _acts: true })}</div>`).join('');
    el.innerHTML = earlier + `
      <div class="entry user"><div class="who"><span>You · from ChatLens</span></div>${filesLine(p.files)}${p.text ? `<div class="body">${esc(p.text)}</div>` : ''}</div>
      <div class="entry assistant pending"><div class="who"><span>Claude · ${p.asMe ? 'on ' + esc(PC()) + ', as you' : (p.reply.relay || state.byId.get(p.sessionId)?.live?.desktop ? 'in the desktop app' : 'on ' + esc(PC()))}</span></div>
        ${steeredReplyHTML({ ...r, error: isStopped(r) ? undefined : r.error, tools: r.tools.filter((x) => x !== runningTool(p)) }, !p.done)}
        ${isStopped(r) ? '<div class="statusRow">You stopped Claude’s response</div>' : ''}
        ${p.done && !p.relayed ? '' : p.done || p.relayed || r.relay ? `<div class="pendingStatus">${esc(p.status || '')}</div>` : workingLineHTML(p)}
      </div>`;
    drawPrompts();
    if (stick) t.scrollTop = t.scrollHeight;
    syncScrollButtons();
    if (typeof renderQueue === 'function') renderQueue(); // queued messages wait above the box
  });
}

// The reply so far, with the messages you sent into it shown where Claude read them
// (ones it hasn't read yet wait at the bottom).
function steeredReplyHTML(r, live) {
  r = { ...r, _acts: true }; // tool calls as activity lines
  const steers = r.steers || [];
  if (!steers.length) return msgHTML({ ...r, role: 'assistant', _live: live });
  const bubble = (x) => `</div><div class="entry user steered"><div class="who"><span>You · from ChatLens${x.at == null ? ' · Claude reads this at its next step' : ''}</span></div><div class="body">${esc(x.text)}</div></div><div class="entry assistant pending">`;
  let html = '', from = 0, toolFrom = 0;
  for (const x of steers.filter((y) => y.at != null)) {
    const part = { ...r, role: 'assistant', _live: false, text: r.text.slice(from, x.at), tools: r.tools.slice(toolFrom, x.toolsAt).map((t) => ({ ...t, at: Math.max(0, t.at - from) })), steers: null, error: null, prompts: null, cost_usd: null, duration_ms: null };
    if (part.text || part.tools.length) html += msgHTML(part);
    html += bubble(x);
    from = x.at; toolFrom = x.toolsAt;
  }
  html += msgHTML({ ...r, role: 'assistant', _live: live, text: r.text.slice(from), tools: r.tools.slice(toolFrom).map((t) => ({ ...t, at: Math.max(0, t.at - from) })) });
  for (const x of steers.filter((y) => y.at == null)) html += bubble(x);
  return html;
}

function finishPending(p = state.pending) {
  if (!p) return;
  p.done = true;
  p.reply._live = false;
  p.reply.tools.forEach((t) => (t.done = true));
  // Messages sent into the reply that Claude never read are first in the queue now (the server put them back).
  if (p.reply.steerBack?.length) { p.queued.unshift(...p.reply.steerBack.map((text) => ({ text, files: [] }))); p.reply.steers = (p.reply.steers || []).filter((x) => x.at != null); }
  if (p.queued?.length) return advanceQueue(p); // a message you sent meanwhile goes in now
  turnFinished(p);
  // Swap in the real entries once the chat's transcript has them (an error stays until the next send).
  p.relayed = !p.reply.error && !!p.reply.relay?.ok;
  p.waitUntil = p.reply.error ? Infinity : Date.now() + (p.relayed ? 10 * 60e3 : 20000);
  if (p.relayed) p.status = p.reply.relay.status === 'busy' ? 'Waiting for Claude in the desktop app to finish what it is doing…' : 'Delivered. Waiting for Claude in the desktop app…';
  if (p.sessionId !== state.chat?.session_id) return; // finished in another chat: it shows when you open that chat
  setReplyBusy(false);
  updateReplyState();
  drawPending();
  if (p.reply.error) return giveBackText(p);
  if (p.asMe && state.chat?.desktop_id) afterAsMe();
  scheduleTail(true);
}
// Called after each tail: has the real transcript caught up with the inline turn?
function settlePending() {
  const p = state.pending;
  if (!p || !p.done || !state.chat || state.chat.session_id !== p.sessionId) return;
  const fresh = state.chat.entries.slice(p.startTotal);
  // Relayed: the desktop chat has picked it up once your message shows there; its reply then streams in for real.
  // Every message sent from here (queued ones too) must be in the transcript, with a reply after the last.
  const users = fresh.filter((e) => e.role === 'user' && !e.meta && !e.dead);
  const caughtUp = p.relayed ? fresh.some((e) => e.role === 'user' && e.from)
    : users.length >= [...(p.history || []).map((h) => h.reply), p.reply].reduce((n, r) => n + 1 + (r.steers || []).filter((x) => x.at != null).length, 0) && fresh.slice(fresh.indexOf(users.at(-1))).some((e) => e.role === 'assistant' && e.text);
  if (caughtUp || Date.now() > (p.waitUntil || 0)) {
    state.pending = null;
    if (pendingRaf) { cancelAnimationFrame(pendingRaf); pendingRaf = 0; }
    $('#pendingTurn')?.remove();
    renderMore(state.chat.entries.length);
    const t = $('#transcript'); t.scrollTop = t.scrollHeight;
  }
}

// Jump to the latest message of a long chat.
$('#jumpEnd').onclick = () => {
  if (!state.chat) return;
  renderMore(state.chat.entries.length);
  scrollToBottom();
  $('#jumpEnd').classList.add('hidden');
};
// The jump button and the "New messages" pill only while the end is out of view: checked on
// scroll and whenever the transcript is redrawn (it can shrink, e.g. when a card closes).
function syncScrollButtons() {
  const t = $('#transcript');
  const gap = t.scrollHeight - t.scrollTop - t.clientHeight;
  // Entries held back behind a reply running from here count as shown (the inline turn stands in for them).
  const p = state.pending, n = state.chat?.entries.length || 0;
  const unshown = state.rendered < (p && p.sessionId === state.chat?.session_id ? Math.min(p.startTotal, n) : n);
  const far = !!state.chat && (unshown || gap > 400);
  $('#jumpEnd').classList.toggle('hidden', !far);
  if (gap < 80 && !unshown) $('#newPill').classList.add('hidden');
}
$('#transcript').addEventListener('scroll', syncScrollButtons, { passive: true });
new ResizeObserver(syncScrollButtons).observe($('#transcript'));

// Asking ChatLens's assistant about the open chat: the Ask Claude tab, focused on it.
function askAboutChat() {
  if (!state.chat) return openClaude('assistant');
  if (!state.conv || state.conv.mode !== 'lens' || (state.conv.focusId || null) !== state.chat.session_id) newConversation();
  setFocus(state.chat.session_id);
  openClaude('assistant');
  if (!coarse) $('#prompt').focus();
}

// ---------------- Claude panel ----------------
function setFocus(id) {
  state.focusId = id;
  const chip = $('#focusChip');
  if (!id) { chip.classList.add('hidden'); return; }
  const c = state.byId.get(id);
  chip.classList.remove('hidden');
  chip.innerHTML = `<span>About: <b>${esc(c?.title || id)}</b></span><button title="Ask about all chats instead" aria-label="Ask about all chats instead"><svg><use href="#i-close"/></svg></button>`;
  chip.querySelector('button').onclick = () => setFocus(null);
}

async function loadConversations() {
  state.convs = await api('/api/conversations');
  const sel = $('#convSelect');
  sel.innerHTML = '<option value="">New conversation</option>' + state.convs.filter((c) => c.mode !== 'pc').map((c) =>
    `<option value="${c.id}" ${state.conv?.id === c.id ? 'selected' : ''}>${c.mode === 'fork' ? '' : ''}${esc(c.title)} · ${fmtShort(c.updated)}</option>`).join('');
}
$('#convSelect').addEventListener('change', (e) => e.target.value ? openConversation(e.target.value) : newConversation());
$('#btnNew').onclick = () => newConversation();
$('#btnDelConv').onclick = async () => {
  if (!state.conv || !confirm('Delete this conversation from ChatLens?')) return;
  await api(`/api/conversations/${state.conv.id}`, { method: 'DELETE' });
  newConversation(); loadConversations();
};

function newConversation() {
  state.conv = null;
  $('#convSelect').value = '';
  renderMessages();
  ls.set('conv', null);
}

async function openConversation(id) {
  state.conv = await api(`/api/conversations/${id}`);
  $('#convSelect').value = id;
  ls.set('conv', id);
  renderMessages();
  // Still running on the server (reload, or another device started it): replay and follow it.
  const conv = state.conv;
  if (conv.running && !state.streaming) {
    const reply = { role: 'assistant', text: '', tools: [], _live: true };
    if (conv.messages.at(-1)?.role === 'assistant') conv.messages[conv.messages.length - 1] = reply; else conv.messages.push(reply);
    renderMessages();
    follow(conv, reply, null);
  }
}

function renderMessages() {
  const box = $('#messages');
  const c = state.conv;
  let html = '';
  if (!c) {
    const focused = state.focusId && state.byId.get(state.focusId);
    const ideas = focused
      ? ['Summarize this chat in 5 bullets', 'What is still unfinished here?', 'List the commands and hosts it touched', 'What decisions were made, and why?']
      : ['What did I work on this week?', 'Which chats are still unfinished?', 'Find every command I ran over SSH last week', 'Which chats had errors I never resolved?'];
    html = `<div class="welcome"><h3>${focused ? 'Ask about this chat' : 'Ask about any chat'}</h3>
      <p>${focused ? esc(focused.title) : 'Claude searches and reads every transcript itself.'}</p>
      <div class="suggest">${ideas.map((t) => `<button type="button" class="ex">${esc(t)}</button>`).join('')}</div></div>`;
  } else if (c.mode === 'pc') {
    const src = state.byId.get(c.sourceId);
    html = `<div class="forkNote pc"><b>Continuing on ${esc(PC())}</b> in <a href="#/chat/${c.sourceId}">${esc(src?.title || c.sourceId)}</a> itself. Claude runs there with that chat's folder, tools and history, and the new messages are added to the original chat, so the desktop app shows them when you open it. Full tools ${$('#fullTools').checked ? 'is on: it can run commands and edit files on the PC.' : 'is off: read-only.'}</div>`;
  } else if (c.mode === 'fork') {
    const src = state.byId.get(c.sourceId);
    html = `<div class="forkNote">Continuing <a href="#/chat/${c.sourceId}">${esc(src?.title || c.sourceId)}</a> with its full original context, in a fork (session <code>${esc(c.sdkSessionId)}</code>). The original chat is unchanged. Tools follow the Full tools switch above.</div>`;
  }
  for (const m of c?.messages || []) html += msgHTML(m);
  box.innerHTML = html;
  box.querySelectorAll('.ex').forEach((a) => (a.onclick = (e) => { e.preventDefault(); $('#prompt').value = a.textContent; $('#composer').requestSubmit(); }));
  box.scrollTop = box.scrollHeight;
  setFocus(c?.mode === 'fork' ? null : (c?.focusId ?? state.focusId));
  const running = !!state.streaming && state.streaming.convId === c?.id;
  $('#btnStop').classList.toggle('hidden', !running);
  $('#btnSend').classList.toggle('hidden', running);
}

const TOOL_LABEL = { mcp__chats__search_chats: 'search', mcp__chats__list_chats: 'list', mcp__chats__read_chat: 'read', mcp__chats__chat_overview: 'overview' };
function toolChip(t) {
  const name = TOOL_LABEL[t.name] || t.name;
  const i = t.input || {};
  const title = i.session_id ? (state.byId.get(i.session_id)?.title || i.session_id.slice(0, 8)) : '';
  let label = name;
  if (i.query) label += ` “${i.query}”`;
  if (title) label += ` ${title}`;
  if (i.start != null) label += ` #${i.start}`;
  if (i.file_path) label += ` ${i.file_path.split(/[\\/]/).pop()}`;
  if (i.pattern) label += ` /${i.pattern}/`;
  if (i.command) label += ` ${i.description || i.command}`;
  else if (i.description) label += ` ${i.description}`;
  if (i.url) label += ` ${i.url}`;
  label = label.slice(0, 120);
  const link = i.session_id ? `#/chat/${i.session_id}${i.subagent_id ? '/sub/' + i.subagent_id : ''}${i.start != null ? '@' + i.start : ''}` : '';
  const open = !link && state.openTools?.has(t.id);
  const detail = open ? `<div class="toolDetail">${esc(toolDetailText(t))}</div>` : '';
  return `<span class="tchip ${t.preview == null && !t.done ? 'pending' : ''} ${t.is_error ? 'err' : ''}" ${link ? `data-href="${esc(link)}"` : `data-tool="${esc(t.id || '')}"`} title="${esc(link ? 'Open in viewer' : 'Click to show input and output')}"><span class="tcText">${esc(label)}</span></span>${detail}`;
}
// Shell commands, edits etc.: what ran and what came back.
function toolDetailText(t) {
  const i = t.input || {};
  let s = i.command ? `$ ${i.command}` : i.old_string != null ? `${i.file_path}\n--- old\n${i.old_string}\n+++ new\n${i.new_string}` : i.content != null ? `${i.file_path}\n${i.content}` : JSON.stringify(i, null, 2);
  if (t.preview != null) s += `\n\n→ ${t.is_error ? 'error: ' : ''}${t.preview}${t.length > (t.preview || '').length ? `\n…(${t.length} chars total)` : ''}`;
  return s;
}
// A stretch of tool calls in a reply that is still running: one activity line ("Created a.txt, ran a
// command"), as the synced transcript shows it; clicking it lists the calls.
function liveActHTML(tools) {
  const json = (t) => JSON.stringify(t.input || {});
  const calls = tools.map((t) => [t.name, inputLabel(json(t)), 0, toolDesc({ name: t.name, input: json(t) }), t.is_error ? 1 : 0]);
  const results = tools.filter((t) => t.preview != null).map((t) => ({ text: String(t.preview), err: !!t.is_error }));
  const label = activityLabel(calls, results);
  if (!label) return '';
  const key = tools[0].id || '';
  const open = !!state.openLiveActs?.has(key);
  const list = open ? `<div class="liveCalls">${tools.map((t) => `<details class="tool" data-live-tool="${esc(t.id || '')}"${state.openLiveTools?.has(t.id) ? ' open' : ''}><summary><b>${esc(toolName(t.name))}</b> ${esc(inputLabel(json(t)))}</summary><pre>${esc(toolDetailText(t))}</pre></details>`).join('')}</div>` : '';
  return `<button type="button" class="actSum liveAct${open ? ' open' : ''}" data-live-key="${esc(key)}">${label.html || `<span>${esc(label.text)}</span>`}<svg><use href="#i-down"/></svg></button>${list}`;
}

// Link "Title #123"-style citations and bare session ids to the viewer.
function linkify(html) {
  html = html.replace(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b(?![^<]*>)/g, (m, id) => state.byId.has(id) ? `<a href="#/chat/${id}">${id.slice(0, 8)}</a>` : m);
  const focus = state.conv?.mode === 'fork' ? state.conv.sourceId : (state.conv?.focusId || state.focusId);
  const titles = [...state.byId.values()].filter((c) => c.title.length > 5).sort((a, b) => b.title.length - a.title.length);
  html = html.replace(/(?:(“|"|\*\*)?([^<>“”"*\n]{3,90}?)(”|"|\*\*)?\s*)?(?<![&\w/])#(\d{1,6})\b(?![^<]*>)/g, (m, q1, title, q2, n) => {
    let id = null;
    if (title) {
      const t = title.trim().replace(/[—–:,(]+$/, '').trim().toLowerCase();
      const hit = titles.find((c) => t.endsWith(c.title.toLowerCase()));
      if (hit) id = hit.session_id;
    }
    id ||= focus;
    if (!id) return m;
    const pre = m.slice(0, m.lastIndexOf('#'));
    return `${pre}<a href="#/chat/${id}@${n}">#${n}</a>`;
  });
  return html;
}

function msgHTML(m) {
  if (m.role === 'user') return `<div class="msg user"><div class="body">${esc(m.text)}</div>${filesLine(m.attachments)}${m.fullTools ? '<div class="mode">full tools</div>' : ''}</div>`;
  // interleave tool chips at the text offset where they happened
  // (a reply running in a chat shows each stretch of calls as one activity line instead, like the synced transcript)
  const tools = (m.tools || []).slice().sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  let out = '', pos = 0, chips = '', group = [];
  const flushText = (end) => { const seg = m.text.slice(pos, end); if (seg.trim()) out += linkify(md(seg)); pos = end; };
  const flushChips = () => {
    if (m._acts && group.length) out += liveActHTML(group);
    else if (chips) out += `<div>${chips}</div>`;
    chips = ''; group = [];
  };
  for (const t of tools) {
    const at = t.at ?? 0;
    if (at > pos) { flushChips(); flushText(at); }
    if (m._acts) group.push(t); else chips += toolChip(t);
  }
  flushChips();
  flushText(m.text.length);
  const foot = [m.cost_usd != null && `$${m.cost_usd.toFixed(3)}`, m.duration_ms && `${(m.duration_ms / 1000).toFixed(1)}s`].filter(Boolean).join(' · ');
  return `<div class="msg assistant"><div class="body ${m._live ? 'typing' : ''}">${out}</div>${m.error ? `<div class="err">${esc(m.error)}${/Settings|Claude login|Not logged in/i.test(m.error) ? ' <button type="button" class="linkish" data-open-settings>Open Settings</button>' : ''}</div>` : ''}${foot ? `<div class="foot">${foot}</div>` : ''}</div>`;
}

$('#messages').addEventListener('click', (e) => {
  const chip = e.target.closest('.tchip[data-href]');
  if (chip) return void (location.hash = chip.dataset.href);
  const tc = e.target.closest('.tchip[data-tool]');
  if (tc && tc.dataset.tool) {
    state.openTools ||= new Set();
    const id = tc.dataset.tool;
    state.openTools.has(id) ? state.openTools.delete(id) : state.openTools.add(id);
    const box = $('#messages'), top = box.scrollTop;
    renderMessages(); box.scrollTop = top;
  }
});

$('#prompt').addEventListener('keydown', (e) => {
  // On touch keyboards Enter makes a new line; the send button sends.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) { e.preventDefault(); $('#composer').requestSubmit(); }
});

$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const prompt = $('#prompt').value.trim();
  if (state.streaming) return;
  if (uploading('prompt')) { setStatus('Wait for the attachments to finish uploading.'); return; }
  if (!prompt && !readyFiles('prompt').length) return;
  const files = takeFiles('prompt');
  $('#prompt').value = ''; autoGrow($('#prompt'));
  if (coarse) $('#prompt').blur();
  const conv = state.conv || { id: null, mode: 'lens', messages: [], focusId: state.focusId };
  state.conv = conv;
  const reply = { role: 'assistant', text: '', tools: [], _live: true };
  conv.messages.push({ role: 'user', text: prompt || '(attached files)', fullTools: $('#fullTools').checked || undefined, attachments: files.map(({ id, name, type, size }) => ({ id, name, type, size })) }, reply);
  state.streaming = { convId: conv.id, reply };
  renderMessages();
  setStatus(conv.mode === 'pc' ? `Sending to ${PC()}…` : 'Thinking…');
  ls.set('model', $('#model').value); ls.set('effort', $('#effort').value); ls.set('fullTools', $('#fullTools').checked);

  let first;
  try {
    first = await fetch('/api/ask', {
      method: 'POST', headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, conversation_id: conv.id, focus_id: conv.mode === 'lens' ? state.focusId : null, model: $('#model').value, effort: $('#effort').value, full_tools: $('#fullTools').checked, attachments: files.map((f) => f.id) }),
    });
    if (!first.ok) throw new Error((await first.json().catch(() => ({}))).error || first.statusText);
  } catch (err) {
    reply.error = err.message;
    return finishStream(conv, reply);
  }
  follow(conv, reply, first);
});

// ---- following a turn: survives dropped connections, locked screens, reloads ----
function applyEvent(conv, reply, ev, d, status = setStatus) {
  if (ev === 'conversation') { conv.id = d.id; conv.title = d.title; if (d.turn) reply.turn = d.turn; }
  else if (ev === 'delta') { reply.text += d.text; status('Writing…'); }
  else if (ev === 'text_start') { if (reply.text && !reply.text.endsWith('\n\n')) reply.text += '\n\n'; }
  else if (ev === 'tool') { reply.tools.push({ id: d.id, name: d.name, input: d.input, at: reply.text.length }); status(`Using ${TOOL_LABEL[d.name] || d.name}…`); }
  else if (ev === 'tool_result') { const t = reply.tools.find((x) => x.id === d.id); if (t) Object.assign(t, { preview: d.preview, is_error: d.is_error, length: d.length, done: true }); }
  else if (ev === 'status') status(d.text);
  else if (ev === 'tokens') reply.tokens = d.n;
  else if (ev === 'thinking') { reply.thinking = d.on; if (!d.on && d.ms) reply.thoughtMs = (reply.thoughtMs || 0) + d.ms; }
  else if (ev === 'relay') { reply.relay = d; if (d.ok) status(d.status === 'busy' ? 'Delivered. Claude in the desktop app is finishing something first…' : 'Delivered to the desktop app. Claude is answering there…'); }
  else if (ev === 'fast') fastResult(d);
  else if (ev === 'done') { reply.cost_usd = d.cost_usd; reply.duration_ms = d.duration_ms; if (d.error) reply.error = d.error; }
  else if (ev === 'error') reply.error = d.message;
  else if (ev === 'prompt') { (reply.prompts ||= []).push(d); status(d.kind === 'question' ? 'Claude is asking you something…' : d.kind === 'plan' ? 'Claude has a plan for you to review…' : 'Waiting for your OK…'); }
  else if (ev === 'prompt_closed') reply.prompts = (reply.prompts || []).filter((x) => x.id !== d.id);
  else if (ev === 'mode') modeChanged(reply, d.mode);
  // Messages you sent into this reply: drawn where Claude read them (at its next step).
  else if (ev === 'steer') (reply.steers ||= []).push({ text: d.text });
  else if (ev === 'steer_taken') { const x = reply.steers?.[d.n - 1]; if (x) Object.assign(x, { at: reply.text.length, toolsAt: reply.tools.length }); }
  else if (ev === 'steer_back') reply.steerBack = d.texts || [];
  else if (ev === 'notice') sbToast(d.text);
}
// The machine the chats live on (its hostname, reported by the server).
function PC() { return state.byId?.get(state.chat?.session_id)?.pc_name || state.pcName || 'your PC'; }
const setStatus = (t) => { $('#convStatus').textContent = t; };
let repaintRaf = 0;
function repaint(conv) {
  if (repaintRaf) return;
  repaintRaf = requestAnimationFrame(() => {
    repaintRaf = 0;
    if (state.conv !== conv) return;
    const box = $('#messages'); const stick = box.scrollTop + box.clientHeight > box.scrollHeight - 80;
    renderMessages(); if (stick) box.scrollTop = box.scrollHeight;
  });
}

// Reads one SSE response; resolves when it ends, rejects on a dead connection.
async function readSSE(res, onEvent, ctl) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  // Aborting (watchdog, tab back in view, back online) ends the read so we reconnect.
  ctl.signal.addEventListener('abort', () => reader.cancel().catch(() => {}), { once: true });
  let buf = '', watchdog;
  // The server pings every 10 s; silence for 30 s means the connection is gone.
  const arm = () => { clearTimeout(watchdog); watchdog = setTimeout(() => ctl.abort(), 30000); };
  arm();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      arm();
      buf += value;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const id = /^id: (\d+)$/m.exec(block)?.[1];
        const ev = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (ev && data) onEvent(id == null ? null : Number(id), ev, JSON.parse(data));
      }
    }
  } finally { clearTimeout(watchdog); }
}

// Follow one turn's event stream until it ends, reconnecting as needed.
// hooks: { status(text), update(), finish(gone) } decide where it is shown.
const activeStreams = new Set();
async function follow(conv, reply, firstResponse, hooks) {
  hooks ||= {
    status: setStatus,
    update: () => repaint(conv),
    finish: (gone) => finishStream(conv, gone ? null : reply),
  };
  const slot = { reconnect: null };
  activeStreams.add(slot);
  if (!hooks.inline) state.streaming = { convId: conv.id, reply, reconnect: null };
  let last = -1, ended = false, attempt = 0, res = firstResponse, gone = false;
  const onEvent = (seq, ev, d) => {
    if (seq != null && seq <= last) return; // already applied before a reconnect
    if (seq != null) last = seq;
    if (ev === 'end') { ended = true; return; }
    applyEvent(conv, reply, ev, d, hooks.status);
    if (/^(chatlens_)?permission_request$/.test(ev) && conv.sessionId) permissionAsked(conv.sessionId, d); // Claude needs your OK to use a tool
    // A card in a reply ChatLens runs: a tool to allow, a question, or a plan to review.
    if (ev === 'prompt' && conv.sessionId && d) {
      if (d.kind === 'permission') permissionAsked(conv.sessionId, { tool_name: d.tool, input: d.input, description: d.description, id: d.id });
      else notify('question', conv.sessionId, d.kind === 'plan' ? 'Claude has a plan for you to review' : String(d.input?.questions?.[0]?.question || 'Claude is asking you a question').slice(0, 200), d.id);
    }
    if (ev === 'conversation') { if (!hooks.inline) { if (state.streaming) state.streaming.convId = d.id; ls.set('conv', d.id); } hooks.onConversation?.(d.id); }
    hooks.update();
  };
  try {
    while (!ended) {
      const ctl = new AbortController();
      slot.reconnect = () => ctl.abort(); // e.g. when the tab becomes visible again
      try {
        if (!res) {
          if (!conv.id) throw new Error('lost');
          res = await fetch(`/api/stream/${conv.id}?from=${last + 1}`, { headers: { 'X-ChatLens': '1' }, signal: ctl.signal });
          if (res.status === 404) { await reloadConversation(conv); gone = true; break; }
          if (!res.ok) throw new Error(res.statusText);
        }
        await readSSE(res, onEvent, ctl);
        attempt = 0;
      } catch (e) {
        if (e.message === 'lost') { reply.error = 'The connection dropped before the conversation was created. Try again.'; break; }
      }
      res = null;
      if (!ended) {
        hooks.status('Reconnecting…');
        await new Promise((r) => setTimeout(r, Math.min(500 * 2 ** attempt++, 8000)));
      }
    }
  } finally {
    activeStreams.delete(slot);
    hooks.finish(gone);
  }
}

function finishStream(conv, reply) {
  if (reply) { reply._live = false; reply.tools.forEach((t) => (t.done = true)); }
  state.streaming = null;
  setStatus('');
  updateReplyState();
  setTimeout(maybeReload, 1500);
  if (state.conv === conv) renderMessages();
  // Unread dot on the phone tab / drawer button when the answer lands out of sight.
  if (!claudeIsOpen() && !mqDesktop.matches) $('#claudeDot').classList.remove('hidden');
  loadConversations();
}

// Server copy wins (used when the turn already finished while we were away).
async function reloadConversation(conv) {
  if (!conv.id) return;
  try { const fresh = await api(`/api/conversations/${conv.id}`); Object.assign(conv, fresh); } catch { /* deleted */ }
}

// Coming back to the tab: reconnect at once instead of waiting for the watchdog.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') for (const s of activeStreams) s.reconnect?.();
});
window.addEventListener('online', () => { for (const s of activeStreams) s.reconnect?.(); });

$('#btnStop').onclick = () => { if (state.streaming?.convId) api('/api/stop', { method: 'POST', body: JSON.stringify({ conversation_id: state.streaming.convId }) }); };

// ---------------- routing & boot ----------------
function route() {
  if (/^#\/projects?(\/|$)/.test(location.hash)) return showProjects(location.hash);
  if (state.projPage) leaveProjects();
  if (location.hash === '#/new') return showNewChat();
  const m = location.hash.match(/^#\/chat\/([\w-]+)(?:\/sub\/([\w-]+))?(?:@(\d+))?/);
  if (!m) return;
  // A chat link (from the list, or a citation in Claude's answer) shows the chat.
  document.body.classList.remove('claude-open');
  if (mqPhone.matches) document.body.dataset.view = 'chat';
  openChat(m[1], m[2] || null, m[3] != null ? Number(m[3]) : null);
}
window.addEventListener('hashchange', route);

// After a deploy, reload into the new version as soon as nothing would be lost.
function checkBuild(build) {
  if (!build) return;
  state.build ||= build;
  if (build === state.build) return;
  state.reloadPending = true;
  maybeReload();
}
function maybeReload() {
  if (!state.reloadPending || state.streaming || [...state.pendings.values()].some((x) => !x.done)) return;
  if ($('#prompt').value.trim() || $('#reply').value.trim()) return; // don't eat a half-typed message
  location.reload();
}
setInterval(maybeReload, 5000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') api('/api/status').then((s) => { checkBuild(s.build); noteCatalog(s); }).catch(() => {});
});

// Claude Code's model list: the composer's model menu and the assistant's picker follow it.
// Until the server has it (it asks the PC at startup) the built-in list is used; look again shortly.
function noteCatalog(s) {
  if (Array.isArray(s?.catalog) && s.catalog.length) state.catalog = s.catalog;
  else if (!state.catalogRetry) state.catalogRetry = setTimeout(() => { state.catalogRetry = null; api('/api/status').then((x) => { if (x.catalog?.length) noteCatalog(x); }).catch(() => {}); }, 20000);
  // the assistant's picker: the main models, keeping what's picked
  if (Array.isArray(s?.models) && $('#model').options.length && JSON.stringify(s.models) !== state.mainModels) {
    state.mainModels = JSON.stringify(s.models);
    const cur = $('#model').value;
    $('#model').innerHTML = s.models.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
    setSel($('#model'), cur, modelLabel(cur));
  }
  if (typeof syncComposerControls === 'function') syncComposerControls();
  if (typeof drawFast === 'function' && $('#replyModel').options.length) drawFast();
}
// Under the ChatLens name: how many chats, and how fresh they are (of the picked PC, with several).
function drawSync() {
  const s = state.status, el = $('#indexStatus');
  if (!s) return;
  const p = state.pcs?.find((x) => x.id === curPc());
  const sync = p ? (p.lastSync ? { at: p.lastSync, from: p.name } : null) : s.sync;
  const count = plural(p && state.chatsLoaded ? state.chats.filter(onPc).length : s.chats, 'chat');
  // Nothing to say while all is well: the details are the name's tooltip.
  el.textContent = ''; el.style.color = '';
  $('.brandText').title = count;
  if (!s.hosted) return;
  const ago = sync ? Math.max(0, Math.round((Date.now() - new Date(sync.at)) / 1000)) : null;
  const when = ago == null ? 'never synced' : `synced ${ago < 90 ? ago + 's' : ago < 5400 ? Math.round(ago / 60) + 'm' : ago < 172800 ? Math.round(ago / 3600) + 'h' : Math.round(ago / 86400) + 'd'} ago`;
  $('.brandText').title = `${count} · ${when}\n` + (sync ? `Last sync from ${sync.from} at ${new Date(sync.at).toLocaleString()}` : 'The sync agent on your PC has not connected yet');
  if (ago == null || ago > 180) { el.textContent = `Offline · ${when}`; el.style.color = 'var(--err)'; }
}
async function pollStatus() {
  try {
    const s = await api('/api/status');
    checkBuild(s.build);
    if (s.pc_name) state.pcName = s.pc_name;
    state.hosted = !!s.hosted;
    state.auth = s.auth || null;
    if (s.pcs) {
      const ids = (l) => (l || []).map((x) => x.id).join(), changed = ids(state.pcs) !== ids(s.pcs), was = !!state.pcs;
      state.pcs = s.pcs;
      if (changed && was && state.chatsLoaded) { loadProjects().catch(() => {}); renderList(); renderStats(); } // a PC was added or removed
    }
    noteCatalog(s);
    if (!$('#model').options.length) {
      $('#model').innerHTML = s.models.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
      $('#replyModel').innerHTML = $('#model').innerHTML;
      state.mainModels = JSON.stringify(s.models);
      applyChatSettings();
      setSel($('#model'), ls.get('model', s.models[0]?.id || 'claude-opus-5-5'), modelLabel(ls.get('model', '')));
      $('#effort').value = ls.get('effort', 'high');
      $('#fullTools').checked = ls.get('fullTools', true);
      $('#fullTools').addEventListener('change', () => ls.set('fullTools', $('#fullTools').checked));
    }
    if (!s.progress.ready) {
      $('#indexStatus').textContent = `indexing ${s.progress.done}/${s.progress.total}`;
      setTimeout(pollStatus, 700);
      return false;
    }
    state.status = s;
    drawSync();
    if (s.hosted) setTimeout(pollStatus, 15000);
    return true;
  } catch (e) { $('#indexStatus').textContent = 'offline'; setTimeout(pollStatus, 3000); return false; }
}

(async function boot() {
  await pollStatus();
  await Promise.all([loadChats(), loadProjects(), loadConversations()]);
  renderStats();
  const saved = ls.get('conv', null);
  if (saved && state.convs.some((c) => c.id === saved)) await openConversation(saved); else renderMessages();
  route();
  // Pick up new chats and live status; quick while the page is in view.
  // While the tab is hidden, a lighter poll still notices replies finishing (for notifications).
  setInterval(() => { if (document.visibilityState === 'visible') loadChats().catch(() => {}); else if (notifyWanted()) pollLive(); }, 6000);
})();

// ---------------- Settings: Claude account ----------------
function openSettings() {
  $('#settings').classList.remove('hidden');
  $('#acctMsg').textContent = ''; $('#acctMsg').className = 'acctMsg';
  loadAccount(true);
  drawSignin();
}
function closeSettings() { $('#settings').classList.add('hidden'); $('#acctToken').value = ''; }
document.querySelectorAll('.openSettings').forEach((b) => (b.onclick = openSettings));
$('#btnCloseSettings').onclick = closeSettings;
$('#settings').addEventListener('click', (e) => { if (e.target.id === 'settings') closeSettings(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#settings').classList.contains('hidden')) closeSettings(); });

async function loadAccount(check) {
  const box = $('#acctStatus');
  box.className = 'acctStatus'; box.textContent = check ? 'Checking the Claude login…' : 'Loading…';
  try {
    const a = await api(`/api/account${check ? '?check=1' : ''}`);
    const where = {
      saved: `Connected with a token saved in ChatLens${a.saved_at ? ` on ${fmtDate(a.saved_at)}` : ''}.`,
      env: 'Using the token from the server configuration (CLAUDE_CODE_OAUTH_TOKEN).',
      local: 'Using Claude Code\'s own login on this computer.',
      none: 'Not connected to a Claude account yet. Run "claude setup-token" on any computer with Claude Code and paste the token below.',
    }[a.source] || a.source;
    let health = '';
    if (a.check && a.source !== 'none') health = a.check.ok ? ' ✓ Working.' : ` ✗ Not working: ${a.check.error}`;
    box.textContent = where + health;
    box.classList.toggle('ok', !!a.check?.ok);
    box.classList.toggle('bad', a.source === 'none' || (a.check && !a.check.ok));
    $('#acctRemove').classList.toggle('hidden', a.source !== 'saved');
    $('#acctSave').textContent = a.source === 'saved' ? 'Replace and test' : 'Save and test';
  } catch (e) { box.textContent = `Could not read the account status: ${e.message}`; box.classList.add('bad'); }
}

$('#acctForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const token = $('#acctToken').value.replace(/\s/g, '');
  const msg = $('#acctMsg');
  if (!token) { msg.textContent = 'Paste the token first.'; msg.className = 'acctMsg bad'; return; }
  $('#acctSave').disabled = true; msg.className = 'acctMsg'; msg.textContent = 'Testing the token with Claude…';
  try {
    const r = await fetch('/api/account', { method: 'POST', headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    $('#acctToken').value = '';
    msg.textContent = 'Saved. ChatLens now uses this Claude account.'; msg.className = 'acctMsg ok';
    loadAccount(false);
  } catch (err) { msg.textContent = err.message; msg.className = 'acctMsg bad'; }
  finally { $('#acctSave').disabled = false; }
});

$('#acctRemove').onclick = async () => {
  if (!confirm('Remove the saved Claude token from ChatLens? It falls back to the server configuration, if any.')) return;
  await api('/api/account', { method: 'DELETE' });
  $('#acctMsg').textContent = 'Removed.'; $('#acctMsg').className = 'acctMsg';
  loadAccount(true);
};

// ChatLens's own sign-in (CHATLENS_AUTH=builtin): change the owner password, sign out.
function drawSignin() {
  $('#signinSection').classList.toggle('hidden', state.auth !== 'builtin');
  $('#pwMsg').textContent = ''; $('#pwMsg').className = 'acctMsg';
}
$('#pwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#pwMsg'), cur = $('#pwCurrent').value, next = $('#pwNew').value;
  if (next.length < 8) { msg.textContent = 'Use at least 8 characters.'; msg.className = 'acctMsg bad'; return; }
  if (next !== $('#pwNew2').value) { msg.textContent = 'The two new passwords are different.'; msg.className = 'acctMsg bad'; return; }
  $('#pwSave').disabled = true;
  try {
    await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ current: cur, password: next }) });
    $('#pwForm').reset();
    msg.textContent = 'Password changed. Other devices have to sign in again.'; msg.className = 'acctMsg ok';
  } catch (err) { msg.textContent = err.message; msg.className = 'acctMsg bad'; }
  finally { $('#pwSave').disabled = false; }
});
$('#btnSignOut').onclick = async () => {
  await fetch('/auth/logout', { method: 'POST', headers: { 'X-ChatLens': '1' } }).catch(() => {});
  location.replace('/login');
};

// A reply that failed for lack of a login gets a shortcut to Settings.
$('#messages').addEventListener('click', (e) => { if (e.target.closest('[data-open-settings]')) openSettings(); });

// ---------------- Settings: PCs (hosted) ----------------
let pcPoll = null, pcKnown = null;
async function loadPcs() {
  if (!state.hosted) { $('#pcsSection').classList.add('hidden'); return; }
  $('#pcsSection').classList.remove('hidden');
  let r;
  try { r = await api('/api/pcs'); } catch (e) { $('#pcList').textContent = e.message; return; }
  const ago = (t) => { if (!t) return 'never synced'; const s = Math.round((Date.now() - new Date(t)) / 1000); return s < 90 ? `synced ${s}s ago` : s < 5400 ? `synced ${Math.round(s / 60)}m ago` : `last synced ${fmtDate(t)}`; };
  $('#pcList').innerHTML = r.pcs.map((x) => `
    <div class="pcRow">
      <i class="dot ${x.online ? 'on' : ''}" title="${x.online ? 'Online' : 'Offline'}"></i>
      <div class="pcInfo"><div class="pcName">${esc(x.name)}</div>
        <div class="pcMeta">${x.kind === 'ssh' ? 'SSH link' : 'Paired'} · ${plural(x.chats, 'chat')}${x.live ? ` · ${x.live} open` : ''} · ${ago(x.lastSync)}</div></div>
      ${x.kind === 'paired' ? `<button type="button" data-remove-pc="${esc(x.id)}" data-name="${esc(x.name)}">Remove</button>` : ''}
    </div>`).join('') || '<div class="muted small">No PCs attached yet.</div>';
  // While a pairing is open, say when the new PC shows up.
  if (pcKnown) {
    const fresh = r.pcs.find((x) => !pcKnown.has(x.id));
    if (fresh) {
      $('#pcPairNote').innerHTML = `<b>✓ ${esc(fresh.name)} is connected.</b> Its chats appear in the list as they sync.`;
      pcKnown = null; clearInterval(pcPoll); pcPoll = null;
      loadChats().catch(() => {});
    }
  }
}
$('#pcList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-remove-pc]');
  if (!b) return;
  if (!confirm(`Remove ${b.dataset.name} from ChatLens?\n\nIts synced chats are deleted from this server and its access key stops working. To uninstall the agent on that PC, delete the "ChatLens Agent" Startup shortcut and %LOCALAPPDATA%\ChatLens\agent.`)) return;
  await api(`/api/pcs/${b.dataset.removePc}`, { method: 'DELETE' });
  loadPcs(); loadChats().catch(() => {});
  if (state.pcs) { state.pcs = state.pcs.filter((p) => p.id !== b.dataset.removePc); loadProjects().catch(() => {}); }
});
$('#pcAdd').onclick = async () => {
  const r = await api('/api/pcs/pair', { method: 'POST' });
  $('#pcCmd').textContent = r.command;
  $('#pcPair').classList.remove('hidden');
  pairWarning(r);
  $('#pcPairNote').textContent = `This code works once and expires at ${new Date(r.expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Keep this open: the new PC appears above when it connects.`;
  const now = await api('/api/pcs');
  pcKnown = new Set(now.pcs.map((x) => x.id));
  clearInterval(pcPoll); pcPoll = setInterval(() => { if ($('#settings').classList.contains('hidden')) { clearInterval(pcPoll); pcPoll = null; } else loadPcs(); }, 3000);
};
// The agent and its key travel over the command's address: warn unless it is https (or this computer, for testing).
function pairWarning(r) {
  let u = null; try { u = new URL(r.address || ''); } catch { /* shown as is */ }
  const local = u && /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i.test(u.hostname);
  const bad = !u || (u.protocol !== 'https:' && !local);
  $('#pcWarn').classList.toggle('hidden', !bad);
  if (bad) $('#pcWarn').innerHTML = `<b>This command uses ${esc(r.address || 'an unknown address')}, which is not HTTPS.</b> `
    + `The PC's access key and every chat would cross the network unencrypted, and the address may not be reachable from the PC. `
    + (r.publicUrl ? '<code>CHATLENS_PUBLIC_URL</code> is set to this address: put HTTPS in front of ChatLens (a reverse proxy such as Caddy) and set it to the <code>https://</code> address'
      : 'Put HTTPS in front of ChatLens (a reverse proxy such as Caddy) and set <code>CHATLENS_PUBLIC_URL</code> in the server\'s <code>.env</code> to that <code>https://</code> address')
    + ', restart ChatLens and press Add a PC again.';
}
$('#pcCopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('#pcCmd').textContent); $('#pcCopy').textContent = 'Copied'; }
  catch { const r = document.createRange(); r.selectNodeContents($('#pcCmd')); getSelection().removeAllRanges(); getSelection().addRange(r); $('#pcCopy').textContent = 'Selected'; }
  setTimeout(() => ($('#pcCopy').textContent = 'Copy'), 1500);
};
document.querySelectorAll('.openSettings').forEach((b) => b.addEventListener('click', () => { $('#pcPair').classList.add('hidden'); loadPcs(); }));
// Android app → Copy install link: a 24-hour download link that works without signing in (to open on a phone).
$('#apkLink').onclick = async () => {
  const b = $('#apkLink'), note = $('#apkLinkNote');
  let r;
  try { r = await api('/api/downloads/apk-link', { method: 'POST' }); } catch (e) { note.textContent = e.message; note.classList.remove('hidden'); return; }
  const until = new Date(r.expires).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  let copied = true;
  try { await navigator.clipboard.writeText(r.url); } catch { copied = false; }
  note.innerHTML = `${copied ? 'Copied. ' : ''}Anyone with this link can download the app until ${esc(until)}, without signing in. Open it on the phone:<br><code>${esc(r.url)}</code>`;
  note.classList.remove('hidden');
  b.textContent = copied ? 'Copied' : 'Copy install link';
  setTimeout(() => (b.textContent = 'Copy install link'), 1500);
};

// ---------------- Claude's questions and next-step buttons ----------------
// AskUserQuestion and the desktop app's next-step box (wrap_up) are drawn as
// cards. Answering one continues the chat on the PC *as you*, because these are
// decisions (a relayed message can't approve anything).
// The desktop app's built-in next-step chips: their labels and the exact prompts they send.
const APP_ACTION_TEXT = {
  commit: 'Commit the working tree changes with a sensible message.',
  create_pr: 'Create a pull request for these changes.',
  resolve_conflicts: 'Find out which base branch this branch merges into, merge it in, and resolve the conflicts.',
  fix_ci: 'CI is failing on the PR. Find out why, fix it, and push.',
  address_comments: 'Address the open review comments on the PR, then push the changes.',
  merge: 'Merge the PR.',
  verify: 'Verify the changes you made actually work.',
};
const APP_ACTION_LABEL = {
  commit: 'Commit', create_pr: 'Create PR', resolve_conflicts: 'Fix merge conflicts', fix_ci: 'Fix CI', address_comments: 'Address comments',
  merge: 'Merge it', verify: 'Verify the changes', archive: 'Archive session', new_session: 'New session',
};
const decided = new Set(); // tool ids answered from this page

function answersFrom(text) {
  const out = {};
  const re = /"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g;
  let m; while ((m = re.exec(text || ''))) out[m[1]] = m[2];
  return out;
}

function decisionHTML(e, t, where = 'inline') {
  const q = t.q;
  if (!q || !state.chat) return '';
  const later = state.chat.entries.slice(e.i + 1);
  const userSince = later.some((x) => x.role === 'user' && !x.meta);
  const canAct = !state.chat.subagent && !decided.has(t.id) && !(state.pending && !state.pending.done);
  if (t.name === 'AskUserQuestion') {
    const res = later.find((x) => x.role === 'tool' && x.toolUseId === t.id);
    let answers = res ? answersFrom(res.text) : null;
    // Answered from ChatLens: the answer is the next message, in our own wording.
    if (!res) {
      const next = later.find((x) => x.role === 'user' && !x.meta);
      const m1 = next && /^My answer to your question "([\s\S]*?)": ([\s\S]*)$/.exec(next.text || '');
      if (m1) answers = { [m1[1]]: m1[2].trim() };
      else if (next && /^My answers to your questions:/.test(next.text || '')) {
        answers = {};
        for (const line of next.text.split('\n')) { const m2 = /^- ([\s\S]*?) → ([\s\S]*)$/.exec(line); if (m2) answers[m2[1]] = m2[2].trim(); }
      }
    }
    const open = !res && !userSince && canAct;
    if (open !== (where === 'dock')) return '';
    // Waiting here: the desktop-style card (your answer is sent as your next message).
    if (open) return needPillHTML() + questionCardHTML(q.questions || [], `data-dec-entry="${e.i}" data-dec-tool="${esc(t.id)}" data-kind="ask"`);
    // Settled: one line, "Asked 2 questions  Replied in chat ›", that opens to the answers.
    const vals = Object.values(answers || {}).map(String);
    const all = (re) => vals.length && vals.every((v) => re.test(v));
    let outcome = '';
    if (!res && !userSince && !decided.has(t.id)) outcome = 'Waiting for your answer';
    else if (res && /^(Nobody answered this in ChatLens|The user doesn't want to proceed)/.test(res.text || '')) outcome = 'Not answered';
    else if (all(/^\[User dismissed/)) outcome = 'Not answered';
    else if (all(/^\[No preference\]$/)) outcome = 'Skipped';
    else if (!res || all(/^\[User did not answer/)) outcome = 'Replied in chat';
    return askedLineHTML(q.questions || [], answers, outcome);
  }
  if (t.name === 'mcp__ccd_turn__wrap_up') {
    const acts = q.actions || [];
    if (!q.recap && !q.ask && !acts.length) return '';
    const open = !userSince && canAct && !!(q.ask || acts.length);
    if (where !== 'dock') {
      // Open: it's in the turn box above the reply box (unless "Summary and next steps" is off).
      if (open && nextStepsOn() && !ls.get('dismissedNext', []).includes(t.id)) return `<span class="askData" data-dec-entry="${e.i}" data-dec-tool="${esc(t.id)}"></span>`;
      if (!q.ask) return '';
      const labels = acts.map(chipLabel);
      return `<span class="askData" data-ask="${esc(q.ask)}" data-recap="${esc(q.recap || '')}" data-acts="${esc(JSON.stringify(labels))}"></span>`;
    }
    if (!open) return '';
    const btns = acts.map((a, k) => {
      const label = a.label || (a.action ? a.action.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'OK');
      return `<button type="button" class="${k === 0 ? 'primary ' : ''}decAct" ${open ? '' : 'disabled'} data-text="${esc(a.label || APP_ACTION_TEXT[a.action] || label)}">${esc(label)}</button>`;
    }).join('');
    return `<div class="decCard next ${open ? 'open' : ''}" data-dec-entry="${e.i}" data-dec-tool="${esc(t.id)}" data-kind="next">
      ${q.recap ? `<div class="decRecap">${esc(q.recap)}</div>` : ''}
      ${q.ask ? `<div class="decAsk">${esc(q.ask)}</div>` : ''}
      ${btns ? `<div class="decActs">${btns}</div>` : ''}
      ${open ? '<div class="decNote">Your choice is sent as you.</div>' : ''}</div>`;
  }
  return '';
}

// The newest unanswered question / next-step box, shown after the last message.
// The task list Claude keeps (update_plan / TodoWrite), replayed to its current state.
function currentPlan(ents) {
  let start = ents.length - 1;
  while (start >= 0 && !(ents[start].role === 'user' && !ents[start].meta)) start--;
  let items = null;
  for (let k = start + 1; k < ents.length; k++) {
    for (const t of ents[k].tools || []) {
      if (t.name === 'mcp__ccd_turn__wrap_up') { items = null; continue; }
      if (!isPlanTool(t)) continue;
      let p; try { p = JSON.parse(t.input); } catch { continue; }
      if (p.items || p.todos) items = (p.items || p.todos).map((x) => ({ text: x.content || x.activeForm || '', status: x.status }));
      if (!items) continue;
      if (p.advance) {
        const cur = items.findIndex((x) => x.status === 'in_progress');
        if (cur >= 0) items[cur].status = 'completed';
        const next = items.findIndex((x) => x.status === 'pending');
        if (next >= 0) items[next].status = 'in_progress';
      }
      for (const n of p.done || []) if (items[n - 1]) items[n - 1].status = 'completed';
      if (p.start && items[p.start - 1]) items[p.start - 1].status = 'in_progress';
    }
  }
  return items && items.some((x) => x.status !== 'completed') ? items : null;
}
function updateDock() {
  const t = $('#transcript');
  t.querySelector('#decDock')?.remove();
  renderTurnBox(); // the plan and the next-step box sit above the reply box
  const ents = state.chat?.entries || [];
  if (!state.chat || state.rendered < ents.length) return; // only once the end is on screen
  let html = '';
  for (let k = ents.length - 1; k >= Math.max(0, ents.length - 80) && !html; k--) {
    const e = ents[k];
    if (e.role === 'user' && !e.meta) break; // you've replied since: nothing is waiting
    for (const tool of e.tools || []) if (tool.q && tool.name !== 'mcp__ccd_turn__wrap_up' && (html = decisionHTML(e, tool, 'dock'))) break;
  }
  if (!html) return;
  const dock = document.createElement('div');
  dock.id = 'decDock'; dock.className = 'entry assistant';
  dock.innerHTML = html;
  const pend = t.querySelector('#pendingTurn');
  if (pend) t.insertBefore(dock, pend); else t.appendChild(dock);
}

function redrawEntry(i) {
  replaceEntry(i); // rebuild: an answered card shows here again
}
// After the chat moves on, earlier cards close.
function refreshDecisionCards() {
  document.querySelectorAll('#transcript .entry:not(#decDock) [data-dec-entry]').forEach((c) => redrawEntry(Number(c.dataset.decEntry)));
  updateDock();
}

function sendDecision(card, text) {
  decided.add(card.dataset.decTool);
  const kind = card.dataset.kind;
  redrawEntry(Number(card.dataset.decEntry));
  updateDock();
  continueInline(state.chat.session_id, text, { asMe: true, answering: kind === 'ask', noFiles: true });
}

$('#transcript').addEventListener('click', (ev) => {
  const card = ev.target.closest('.decCard.open:not(.promptCard):not(.qCard)');
  if (!card) return;
  const act = ev.target.closest('.decAct');
  if (act) return sendDecision(card, act.dataset.text);
});

// ---------------- the lines a settled question or plan leaves in the transcript ----------------
// "Needs your input" above a card that waits for you, as in the app.
const needPillHTML = () => '<div class="needPill" role="status"><i aria-hidden="true"></i><span>Needs your input</span></div>';
// A plan's title: its first heading (or first line).
function planTitle(plan) {
  const line = String(plan || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  return line.replace(/^#+\s*/, '').replace(/\*\*|__/g, '').slice(0, 140);
}
function planInputText(t) {
  if (t.input && typeof t.input === 'object') return String(t.input.plan || '');
  const m = /"plan"\s*:\s*"((?:[^"\\]|\\.){0,400})/.exec(t.input || '');
  if (!m) return '';
  try { return JSON.parse('"' + m[1].replace(/\\$/, '') + '"'); } catch { return m[1]; }
}
// "Proposed plan “Plan: write a test file” ›": opens the plan in the Plan pane.
function planLinesHTML(e) {
  return (e.tools || []).filter((t) => t.name === 'ExitPlanMode').map((t) => {
    const title = planTitle(planInputText(t));
    return `<button type="button" class="statusRow planLine" data-plan-line><span class="alVerb">${title ? 'Proposed plan' : 'Finished planning'}</span>${title ? `<span class="alVerb">“${esc(title)}”</span>` : ''}<svg><use href="#i-down"/></svg></button>`;
  }).join('');
}
document.addEventListener('click', (ev) => { if (ev.target.closest('[data-plan-line]')) openPane('plan'); });
// "Asked 2 questions  Replied in chat ›": opens to the questions and your answers.
function askedLineHTML(list, answers, outcome) {
  const header = list.length === 1 ? String(list[0].header || '').trim() : '';
  const head = list.length > 1 ? `Asked ${list.length} questions` : header ? `Asked “${header}”` : 'Asked a question';
  const body = list.map((qq) => {
    const a = answers?.[qq.question];
    const shown = a == null || /^\[(User did not answer|User dismissed)/.test(a) ? '' : a === '[No preference]' ? 'Skipped' : String(a).split(', ').map((x) => x.replace(REC_TAIL, '')).join(', ');
    return `<div class="alQ"><div>${esc(qq.question)}</div>${shown ? `<div class="alA">${esc(shown)}</div>` : ''}</div>`;
  }).join('');
  return `<details class="statusRow askedRow"><summary><span class="alVerb">${esc(head)}</span>${outcome ? `<span class="alVerb">${esc(outcome)}</span>` : ''}<svg><use href="#i-down"/></svg></summary><div class="alBody">${body}</div></details>`;
}

// ---------------- Claude's questions (AskUserQuestion), one at a time like the desktop card ----------------
// Each option is a row: a letter badge, its label (with "Recommended" when Claude marks it), and its
// description. Picking one answers that question and moves on; the last row, "Something else", opens a
// text field in place. Multi-select questions keep a Next / Submit button.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const REC_TAIL = /\s*[([]\s*recommended\s*[)\]]\s*$/i, REC_HEAD = /^\s*[([]?\s*recommended\s*[)\]]?\s*[.:,;—–-]?\s*/i;
function optionParts(o) {
  let label = String(o?.label ?? '').trim(), desc = String(o?.description ?? '').trim(), rec = false;
  if (REC_TAIL.test(label)) { label = label.replace(REC_TAIL, ''); rec = true; }
  if (REC_TAIL.test(desc)) { desc = desc.replace(REC_TAIL, ''); rec = true; } else if (/^\s*[([]?\s*recommended\b/i.test(desc)) { desc = desc.replace(REC_HEAD, ''); rec = true; }
  return { label, desc: desc === label ? '' : desc, rec };
}
function questionCardHTML(list, attrs, extra = '') {
  const check = '<svg class="qCheck" aria-hidden="true"><use href="#i-check"/></svg>';
  const qs = list.map((qq, qi) => {
    const opts = qq.options || [];
    const rows = opts.map((o, k) => {
      const p = optionParts(o);
      return `<button type="button" class="qRow" data-label="${esc(o.label)}"><span class="qBadge">${LETTERS[k] || ''}</span><span class="qText"><span class="lbl">${esc(p.label)}${p.rec ? '<span class="qRec">Recommended</span>' : ''}</span>${p.desc ? `<span class="desc">${esc(p.desc)}</span>` : ''}</span>${check}</button>`;
    }).join('');
    const other = `<div class="qRow qOther" role="button" tabindex="0"><span class="qBadge">${LETTERS[opts.length] || ''}</span><span class="qText"><span class="lbl">Something else</span><textarea class="qOtherText hidden" rows="1" aria-label="Your answer" placeholder="Type your answer, then press Enter"></textarea></span>${check}</div>`;
    return `<div class="decQ${qi ? ' hidden' : ''}" data-q="${qi}" data-multi="${qq.multiSelect ? 1 : 0}" data-text="${esc(qq.question)}"><div class="qHead">${esc(qq.question)}</div><div class="qOpts" role="group" aria-label="${esc(qq.question)}">${rows}${other}</div></div>`;
  }).join('');
  const n = list.length;
  const pager = n > 1 ? `<span class="qPager"><button type="button" class="iconBtn qPrev" data-act="prev" aria-label="Previous question"><svg><use href="#i-right"/></svg></button><span class="qPos">1 of ${n}</span><button type="button" class="iconBtn" data-act="next-page" aria-label="Next question"><svg><use href="#i-right"/></svg></button></span>` : '';
  return `<div class="decCard open qCard${/data-pid=/.test(attrs) ? ' promptCard' : ''}" ${attrs} data-at="0">${qs}<div class="qFoot">${pager}<span class="fill"></span><button type="button" class="qBtn hidden" data-act="next" title="${esc(cardKey('allowOnce'))}">Next</button><button type="button" class="qBtn qSkip" data-act="skip">Skip</button></div>${extra}</div>`;
}
function questionAnswer(qEl) {
  if (!qEl) return null;
  if (qEl.dataset.skipped === '1') return '[No preference]';
  const picks = [...qEl.querySelectorAll('.qRow.chosen:not(.qOther)')].map((r) => r.dataset.label);
  const typed = qEl.querySelector('.qOther.chosen .qOtherText')?.value.trim();
  if (typed) picks.push(typed);
  if (!picks.length) return null;
  return qEl.dataset.multi === '1' ? picks : picks[0];
}
function showQuestion(card, at) {
  const qs = card.querySelectorAll('.decQ');
  at = Math.max(0, Math.min(qs.length - 1, at));
  card.dataset.at = at;
  qs.forEach((q, k) => q.classList.toggle('hidden', k !== at));
  const pos = card.querySelector('.qPos'); if (pos) pos.textContent = `${at + 1} of ${qs.length}`;
  syncQuestionFoot(card);
  keepCardInView();
}
function syncQuestionFoot(card) {
  const qs = card.querySelectorAll('.decQ'), at = Number(card.dataset.at || 0), cur = qs[at];
  const next = card.querySelector('[data-act="next"]');
  // A pick answers at once; several picks, or a typed answer, wait for Next / Submit.
  next.classList.toggle('hidden', !(cur?.dataset.multi === '1' || cur?.querySelector('.qOther.chosen')));
  next.textContent = [...qs].some((q, k) => k !== at && questionAnswer(q) == null) ? 'Next' : 'Submit';
  next.disabled = questionAnswer(cur) == null || card.classList.contains('sending');
  const prev = card.querySelector('[data-act="prev"]'), fwd = card.querySelector('[data-act="next-page"]');
  if (prev) prev.disabled = at === 0;
  if (fwd) fwd.disabled = at === qs.length - 1;
}
// The current question is answered: go to the next one still open, or send them all.
function questionNext(card) {
  const qs = [...card.querySelectorAll('.decQ')], at = Number(card.dataset.at || 0);
  if (questionAnswer(qs[at]) == null) return;
  const later = qs.findIndex((q, k) => k > at && questionAnswer(q) == null);
  const any = qs.findIndex((q) => questionAnswer(q) == null);
  if (later >= 0 || any >= 0) return showQuestion(card, later >= 0 ? later : any);
  finishQuestions(card);
}
function finishQuestions(card) {
  const answers = {};
  for (const qEl of card.querySelectorAll('.decQ')) answers[qEl.dataset.text] = questionAnswer(qEl);
  if (card.classList.contains('promptCard')) return answerPrompt(card, { answers });
  // A question the desktop app is holding: the answer goes as your next message.
  const lines = Object.entries(answers).map(([q, a]) => ({ q, a: a === '[No preference]' ? 'No preference' : [].concat(a).join(', ') }));
  const text = lines.length === 1 ? `My answer to your question "${lines[0].q}": ${lines[0].a}` : 'My answers to your questions:\n' + lines.map((l) => `- ${l.q} → ${l.a}`).join('\n');
  card.classList.add('sending');
  sendDecision(card, text);
}
function questionPick(card, row) {
  const qEl = row.closest('.decQ'), multi = qEl.dataset.multi === '1';
  delete qEl.dataset.skipped;
  const other = qEl.querySelector('.qOther'), ta = other.querySelector('.qOtherText');
  if (row === other) {
    if (!multi) qEl.querySelectorAll('.qRow.chosen').forEach((r) => r.classList.remove('chosen'));
    other.classList.add('chosen', 'editing');
    ta.classList.remove('hidden');
    ta.focus();
    return syncQuestionFoot(card);
  }
  if (multi) { row.classList.toggle('chosen'); return syncQuestionFoot(card); }
  qEl.querySelectorAll('.qRow').forEach((r) => r.classList.toggle('chosen', r === row));
  other.classList.remove('editing'); ta.classList.add('hidden');
  questionNext(card);
}
function questionSkip(card) {
  const qEl = card.querySelectorAll('.decQ')[Number(card.dataset.at || 0)];
  qEl.dataset.skipped = '1';
  qEl.querySelectorAll('.qRow.chosen').forEach((r) => r.classList.remove('chosen'));
  questionNext(card);
}
document.addEventListener('click', (ev) => {
  const card = ev.target.closest('.qCard.open');
  if (!card || card.classList.contains('sending')) return;
  const row = ev.target.closest('.qRow');
  if (row && !ev.target.closest('.qOtherText')) return questionPick(card, row);
  const b = ev.target.closest('button[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  if (act === 'prev' || act === 'next-page') showQuestion(card, Number(card.dataset.at || 0) + (act === 'prev' ? -1 : 1));
  else if (act === 'next') questionNext(card);
  else if (act === 'skip') questionSkip(card);
});
document.addEventListener('keydown', (ev) => {
  const card = ev.target.closest?.('.qCard.open');
  if (!card || card.classList.contains('sending') || ev.isComposing) return;
  // Enter in "Something else" answers with what you typed (Shift+Enter: new line).
  if (ev.target.matches('.qOtherText') && ev.key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey) {
    ev.preventDefault();
    const qEl = ev.target.closest('.decQ');
    if (ev.target.value.trim() && qEl.dataset.multi !== '1') questionNext(card);
    return;
  }
  if (ev.target.matches('.qOther') && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); questionPick(card, ev.target); }
});
document.addEventListener('input', (ev) => {
  if (!ev.target.matches?.('.qOtherText')) return;
  ev.target.style.height = 'auto'; ev.target.style.height = Math.min(ev.target.scrollHeight, 96) + 'px';
  syncQuestionFoot(ev.target.closest('.qCard'));
});

// ---------------- cards for a reply ChatLens is running ----------------
// When a reply sent from here needs your OK (a tool that asks first, Claude's
// questions, a plan), Claude Code waits and the request shows as a card, one at a
// time, worded like the desktop app's: a tool or a question in the transcript (under
// "Needs your input"), a plan in the message box's place. The answer goes straight
// back into that same running turn.
const fileOf = (inp) => inp?.file_path || inp?.notebook_path || inp?.path || '';
const meta = (s) => `<span class="pcMeta">${esc(s)}</span>`;
function promptTitle(q) {
  const i = q.input || {}, f = fileOf(i) ? meta(baseName(fileOf(i))) : '';
  const ask = (verb, obj = '') => `Allow Claude to <b>${verb}</b>${obj ? ' ' + obj : ''}?`;
  switch (q.tool) {
    case 'Bash': case 'PowerShell': return ask('run this command');
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return ask('edit', f);
    case 'Write': return ask('write', f);
    case 'Read': return ask('read', f);
    case 'WebFetch': { let host = ''; try { host = new URL(i.url).hostname; } catch { /* */ } return host ? ask('fetch', meta(host)) : ask('fetch a web page'); }
    case 'Glob': return ask('find files');
    case 'Grep': return ask('search files');
    case 'WebSearch': return ask('search the web');
    case 'Task': case 'Agent': return ask('run an agent');
    case 'Skill': return ask('run skill', i.skill || i.name ? meta(i.skill || i.name) : '');
    case 'Workflow': return ask('run the workflow', i.name ? meta(i.name) : '');
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(q.tool);
  if (mcp) return `Allow Claude to <b>use ${esc(mcp[2])} from</b> ${esc(mcp[1].replace(/_/g, ' '))}?`;
  return ask(`use ${esc(q.tool)}`);
}
// A file path in a box: its folder dim, its name bold.
function pathBoxHTML(p) {
  const m = /^(.*[\\/])?([^\\/]*)$/.exec(String(p || ''));
  return `<div class="pcPath">${esc(m?.[1] || '')}<b>${esc(m?.[2] ?? p)}</b></div>`;
}
function promptDetail(q) {
  const i = q.input || {};
  if (typeof i.command === 'string') return `<pre class="pcCmd">${esc(i.command)}</pre>`;
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(q.tool)) return `${pathBoxHTML(fileOf(i))}<div class="pcDiff">${diffHTML(q.tool, JSON.stringify(i))}</div>`;
  if (i.url) return `<pre class="pcCmd">${esc(i.url)}</pre>`;
  if (i.query || i.pattern) return `<pre class="pcCmd">${esc(i.query || i.pattern)}</pre>`;
  if (q.tool === 'Read' && fileOf(i)) return pathBoxHTML(fileOf(i));
  const json = JSON.stringify(i, null, 2);
  return json && json !== '{}' ? `<pre class="pcCmd">${esc(json.length > 3000 ? json.slice(0, 3000) + '\n…' : json)}</pre>` : '';
}
const kbds = (...keys) => `<span class="kbds">${keys.map((k) => `<kbd>${k}</kbd>`).join('')}</span>`;
// A card's key as set in Settings → Keyboard shortcuts (the first one), as text and as key caps.
const cardKey = (id) => cardKeys(id)[0] || '';
const cardKbds = (id) => { const k = cardKey(id); return k ? kbds(...k.split('+').map((x) => (x === 'Enter' ? '⏎' : esc(x)))) : ''; };
const menuItem = (act, label, keys = '', desc = '') => `<button type="button" role="menuitem" data-act="${act}"><span class="miText"><span>${label}</span>${desc ? `<span class="desc">${desc}</span>` : ''}</span>${keys}</button>`;
// The white primary button with its key hints, and ▾ for the other choices.
function splitHTML(main, items, aria) {
  return `<span class="split"><button type="button" class="white" data-act="${main.act}" title="${esc(main.title)}">${main.label}${main.keys}</button><button type="button" class="white caret" data-act="menu" aria-label="${aria}" aria-haspopup="menu"><svg><use href="#i-down"/></svg></button><span class="promptMenu hidden" role="menu">${items}</span></span>`;
}
// What "Always allow" does, in the desktop app's words (from Claude Code's own suggestions).
function alwaysWhyHTML(sugs) {
  if (!sugs?.length) return '';
  if (sugs.length === 1 && sugs[0].type === 'setMode' && sugs[0].mode === 'acceptEdits') return '<p class="pcWhy">“Always allow” switches this session to Accept edits, so file edits and commands like rm stop asking.</p>';
  const code = (s) => `<code>${esc(s)}</code>`;
  const items = sugs.flatMap((s) => {
    if (s.type === 'addRules' && s.behavior !== 'deny') return (s.rules || []).map((r) => (r.ruleContent == null ? `every use of ${code(r.toolName)}` : code(ruleText(r))));
    if (s.type === 'setMode' && s.mode === 'acceptEdits') return ['Accept edits mode (file edits, and file commands such as rm and cp, in this session’s folders)'];
    if (s.type === 'addDirectories') return (s.directories || []).map((d) => `access to ${code(d)} for this session`);
    return [];
  });
  if (!items.length) return '';
  const head = sugs.every((s) => s.destination === 'session') ? '“Always allow” lasts for this session and covers:' : '“Always allow” covers:';
  return items.length === 1 ? `<p class="pcWhy">${head} ${items[0]}</p>` : `<div class="pcWhy">${head}<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul></div>`;
}
const ruleText = (r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName);
function promptCardHTML(q, waiting) {
  const head = `data-pid="${esc(q.id)}" data-kind="${q.kind}" data-approval-card-root${q.kind === 'plan' ? ' data-plan-card' : ''}`;
  const more = `<div class="decNote more${waiting ? '' : ' hidden'}">${waiting} more waiting</div>`;
  if (q.kind === 'question') return needPillHTML() + questionCardHTML(q.input?.questions || [], head, more);
  if (q.kind === 'plan') {
    const plan = q.input?.plan || '', title = planTitle(plan);
    return `<div class="decCard open promptCard planPrompt" ${head}>
      <div class="pcHead"><div class="pcHeadText"><div>Claude proposed a plan</div>${title ? `<div class="pcSub">${esc(title)}</div>` : '<div class="pcSub">Claude hasn’t written a plan, so there’s nothing to review.</div>'}</div>${plan.trim() ? '<button type="button" class="pcOpen" data-open-plan>Open plan</button>' : ''}</div>
      <div class="pcBody">
        <div class="promptNote hidden"><textarea class="promptMsg" rows="2" aria-label="Plan feedback" placeholder="What should change?"></textarea>
          <div class="promptFoot"><button type="button" data-act="back">Back</button><button type="button" class="white" data-act="revise" disabled title="Say what should change.">Revise</button></div></div>
        <div class="promptFoot main"><button type="button" data-act="reject">Reject</button><button type="button" data-act="revise-open" title="${esc(cardKey('deny'))}">Revise...</button>${splitHTML({ act: 'accept-auto', label: 'Accept and use auto mode', keys: cardKbds('allowOnce'), title: cardKey('allowOnce') }, menuItem('accept', 'Accept and allow edits') + menuItem('accept-default', 'Accept') + menuItem('accept-bypass', 'Accept and bypass permissions'), 'More accept options')}</div>${more}</div></div>`;
  }
  const sugs = !!q.suggestions?.length;
  const lede = q.input?.description && typeof q.input.command === 'string' ? `<p class="pcWhy">${esc(q.input.description)}</p>` : '';
  const primary = sugs ? { act: 'always', label: 'Always allow', keys: cardKbds('alwaysAllow'), title: alwaysTip(q.suggestions) + (cardKey('alwaysAllow') ? ` (${cardKey('alwaysAllow')})` : '') } : { act: 'allow', label: 'Allow once', keys: cardKbds('allowOnce'), title: cardKey('allowOnce') };
  const items = (sugs ? menuItem('allow', 'Allow once', cardKbds('allowOnce')) : '') + menuItem('allow-auto', 'Allow and switch to Auto', '', 'Auto reviews the rest of this session.');
  return needPillHTML() + `<div class="decCard open promptCard permCard" ${head}><div class="pcHead">${promptTitle(q)}</div>
    <div class="pcBody">${lede}${alwaysWhyHTML(q.suggestions)}${promptDetail(q)}
      <div class="promptNote hidden"><textarea class="promptMsg" rows="2" aria-label="Note for Claude" placeholder="Tell Claude what to do instead"></textarea>
        <div class="promptFoot"><button type="button" data-act="back">Back</button><button type="button" class="white" data-act="deny-note" disabled title="Write a note first.">Deny and send</button></div></div>
      <div class="promptFoot main"><button type="button" data-act="note">Add note</button><button type="button" data-act="deny" title="${esc(cardKey('deny'))}">Deny</button>${splitHTML(primary, items, 'More allow options')}</div>${more}</div></div>`;
}
// What "Always allow" saves, in the desktop app's words.
const ALWAYS_WHERE = { session: 'Applies to this session only', projectSettings: 'Saves to project settings', localSettings: 'Saves to local project settings', userSettings: 'Saves to user settings (all projects)' };
function alwaysTip(sugs) {
  const s = sugs[0] || {};
  if (s.type === 'setMode' && s.mode === 'acceptEdits') return 'Switches this session to Accept edits';
  return ALWAYS_WHERE[s.destination] || 'Don’t ask again for this tool';
}
// The turn's plan, above "Needs your input" (the turn box steps aside while a card is open).
function inlinePlanHTML() {
  const pl = state.chat && !state.chat.subagent ? planState(state.chat) : null;
  return pl ? `<div class="tbCard inlinePlan">${planHTML(pl, true)}</div>` : '';
}
// Drawn only when the open request changes, so typing in a card isn't lost.
function drawPrompts() {
  const p = state.pending, t = $('#transcript');
  const open = p && !p.done && state.chat?.session_id === p.sessionId ? (p.reply.prompts || []) : [];
  const hint = () => { if (typeof busyHint === 'function') busyHint(); }; // the hint under the box says what Esc does now
  const isPlan = open[0]?.kind === 'plan';
  let dock = $('#promptDock'), pdock = $('#planDock');
  let gone = false;
  if (dock && (!open.length || isPlan)) { dock.remove(); dock = null; gone = true; }
  if (pdock && !isPlan) { pdock.remove(); pdock = null; $('#replyBar').classList.remove('planMode'); gone = true; }
  if (!open.length) { if (gone) hint(); return; }
  const key = open[0].id + '+' + (open.length - 1);
  let host = isPlan ? pdock : dock;
  if (host?.dataset.key === key) return;
  if (!host) {
    host = document.createElement('div');
    if (isPlan) {
      // A plan to approve takes the message box's place; the row under the box stays.
      host.id = 'planDock';
      $('#replyBar .composerBox').before(host);
      $('#replyBar').classList.add('planMode');
    } else { host.id = 'promptDock'; host.className = 'entry assistant'; t.appendChild(host); }
  }
  const same = host.dataset.key?.split('+')[0] === open[0].id;
  host.dataset.key = key;
  if (same) { const n = host.querySelector('.decNote.more'); if (n) { n.textContent = `${open.length - 1} more waiting`; n.classList.toggle('hidden', open.length < 2); } return; } // only the queue count changed
  host.innerHTML = (isPlan ? '' : inlinePlanHTML()) + promptCardHTML(open[0], open.length - 1);
  syncPromptButtons(host.querySelector('.promptCard'));
  hint();
  t.scrollTop = t.scrollHeight;
}
async function answerPrompt(card, decision) {
  const p = state.pending;
  if (!p?.conv?.id || card.classList.contains('sending')) return;
  card.classList.add('sending');
  card.querySelectorAll('button, input, textarea').forEach((b) => (b.disabled = true));
  try {
    await api('/api/prompt-answer', { method: 'POST', body: JSON.stringify({ conversation_id: p.conv.id, id: card.dataset.pid, decision }) });
    p.reply.prompts = (p.reply.prompts || []).filter((x) => x.id !== card.dataset.pid);
    p.status = decision.allow || decision.answers ? 'Continuing…' : 'Telling Claude…';
    drawPending();
  } catch (e) {
    card.classList.remove('sending');
    card.querySelectorAll('button, input, textarea').forEach((b) => (b.disabled = false));
    syncPromptButtons(card);
    replyNotice(esc(e.message));
    if (/no longer open/i.test(e.message)) { p.reply.prompts = (p.reply.prompts || []).filter((x) => x.id !== card.dataset.pid); drawPending(); }
  }
}
function syncPromptButtons(card) {
  if (!card) return;
  if (card.classList.contains('qCard')) return syncQuestionFoot(card);
  const note = card.querySelector('.promptNote:not(.hidden) .promptMsg');
  const send = card.querySelector('[data-act="deny-note"], [data-act="revise"]');
  if (send) send.disabled = !note || !note.value.trim() || card.classList.contains('sending');
}
function openNote(card, show) {
  card.querySelector('.promptNote')?.classList.toggle('hidden', !show);
  card.querySelector('.promptFoot.main')?.classList.toggle('hidden', show);
  if (show) card.querySelector('.promptNote .promptMsg')?.focus();
  syncPromptButtons(card);
  keepCardInView();
}
const keepCardInView = () => { const t = $('#transcript'); t.scrollTop = t.scrollHeight; };
function promptAct(card, act) {
  const note = card.querySelector('.promptNote .promptMsg')?.value.trim() || '';
  if (act !== 'menu') card.querySelector('.promptMenu')?.classList.add('hidden');
  if (act === 'allow' || act === 'always') answerPrompt(card, { allow: true, always: act === 'always' });
  else if (act === 'deny') answerPrompt(card, { allow: false });
  else if (act === 'note' || act === 'revise-open') openNote(card, true);
  else if (act === 'back') openNote(card, false);
  else if ((act === 'deny-note' || act === 'revise') && note) answerPrompt(card, { allow: false, message: note });
  else if (act === 'reject') answerPrompt(card, { allow: false });
  else if (act === 'accept') answerPrompt(card, { allow: true, mode: 'acceptEdits' });
  else if (act === 'accept-default') answerPrompt(card, { allow: true, mode: 'default' });
  else if (act === 'accept-auto') answerPrompt(card, { allow: true, mode: 'auto' });
  else if (act === 'accept-bypass') answerPrompt(card, { allow: true, mode: 'bypassPermissions' });
  else if (act === 'allow-auto') answerPrompt(card, { allow: true, mode: 'auto' });
  else if (act === 'menu') card.querySelector('.promptMenu')?.classList.toggle('hidden');
}
// The plan card lives in the message box's place, so these listen on the whole page.
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('.promptCard .split')) document.querySelectorAll('.promptCard .promptMenu:not(.hidden)').forEach((m) => m.classList.add('hidden'));
  const card = ev.target.closest('.promptCard');
  if (!card || card.classList.contains('qCard') || card.classList.contains('sending')) return;
  if (ev.target.closest('[data-open-plan]')) return openPane('plan'); // the plan in the Plan pane beside the chat
  const b = ev.target.closest('button[data-act]');
  if (b && !b.disabled) promptAct(card, b.dataset.act);
});
document.addEventListener('input', (ev) => {
  const card = ev.target.closest?.('.promptCard');
  if (!card || !ev.target.matches('.promptMsg')) return;
  ev.target.style.height = 'auto'; ev.target.style.height = Math.min(ev.target.scrollHeight, 96) + 'px';
  syncPromptButtons(card);
});
// Shortcuts while a card is open: Ctrl+Enter allows / accepts / goes on, Ctrl+Shift+Enter always allows, Esc denies (or opens Revise for a plan).
// They work from the message box too, where the cursor is after you send (as in the desktop app):
// Esc always (unless a / or @ menu is open), Ctrl+Enter while the box is empty (with text it queues it).
document.addEventListener('keydown', (ev) => {
  const card = document.querySelector('#promptDock .promptCard, #planDock .promptCard');
  if (!card || card.classList.contains('sending') || ev.isComposing) return;
  // the keys come from Settings → Keyboard shortcuts (rebindable)
  const k = comboOf(ev), ok = cardKeys('allowOnce').includes(k), always = cardKeys('alwaysAllow').includes(k), deny = cardKeys('deny').includes(k);
  const menu = card.querySelector('.promptMenu:not(.hidden)');
  if (!ok && !always && !deny && !(menu && ev.key === 'Escape')) return;
  const a = document.activeElement, inCard = card.contains(a);
  const inReply = a === $('#reply');
  if (inReply && (deny ? $('#slashMenu') || $('#mentionMenu') : a.value.trim())) return;
  if (!inCard && !inReply && a && a !== document.body && a.matches('input, textarea, select, [contenteditable]')) return;
  if (document.querySelector('.ctxMenu, #msgMenu, .kbBack') || !$('#settings').classList.contains('hidden')) return;
  if (menu && ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); return menu.classList.add('hidden'); }
  const noteOpen = !!card.querySelector('.promptNote:not(.hidden)');
  const kind = card.dataset.kind;
  let act = null;
  if (ok || always) {
    if (noteOpen) act = () => promptAct(card, kind === 'plan' ? 'revise' : 'deny-note');
    else if (kind === 'permission') act = () => { if (ok) promptAct(card, 'allow'); else if (card.querySelector('[data-act="always"]')) promptAct(card, 'always'); };
    else if (kind === 'plan') act = () => promptAct(card, 'accept-auto');
    else act = () => { const next = card.querySelector('[data-act="next"]'); if (!next.classList.contains('hidden') && !next.disabled) questionNext(card); };
  } else if (noteOpen) act = () => openNote(card, false);
  else if (kind === 'permission') act = () => promptAct(card, 'deny');
  else if (kind === 'plan') act = () => promptAct(card, 'revise-open');
  if (!act) return; // (Esc on a question: nothing, as before)
  ev.preventDefault(); ev.stopImmediatePropagation();
  act();
}, true);

// Accepting a plan switches the chat's mode (as in the desktop app): the next message uses it too.
function modeChanged(reply, mode) {
  if (state.pending?.reply !== reply || state.chat?.session_id !== state.pending.sessionId) return;
  if (!PERM_LABEL[mode] || $('#replyPerm').value === mode) return;
  $('#replyPerm').value = mode;
  $('#replyPerm').dispatchEvent(new Event('change'));
}

// ---------------- attachments ----------------
// Each file uploads as soon as it's picked, pasted or dropped; a message then
// sends just the ids. target: 'reply' (under a chat) or 'prompt' (assistant).
const attach = { reply: [], prompt: [] };
const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const readyFiles = (t) => attach[t].filter((f) => f.id);
const uploading = (t) => attach[t].some((f) => !f.id && !f.error);
function takeFiles(t) { const ready = readyFiles(t); attach[t] = []; renderFiles(t); return ready.map(({ id, name, type, size, url, seconds, stills }) => ({ id, name, type, size, url, seconds, stills })); }
function filesLine(files) {
  if (!files?.length) return '';
  const pics = files.filter((f) => f.url && /^image\//.test(f.type || ''));
  const rest = files.filter((f) => !pics.includes(f));
  return (pics.length ? `<div class="imgs">${pics.map((f) => `<button type="button" class="thumb" data-src="${f.url}" aria-label="Open ${esc(f.name)}"><img alt="" src="${f.url}"></button>`).join('')}</div>` : '') +
    (rest.length ? `<div class="msgFiles">${rest.map((f) => `<span>${/^video\//.test(f.type || '') ? '🎬' : '📎'} ${esc(f.name)}</span>`).join('')}</div>` : '');
}

function renderFiles(t) {
  const box = $(t === 'reply' ? '#replyFiles' : '#promptFiles');
  box.innerHTML = attach[t].map((f, i) => f.url ? `
    <div class="fileThumb ${f.error ? 'error' : f.id ? '' : 'uploading'}" title="${esc(f.error || (f.stills ? `${f.name}: Claude sees ${f.stills} stills from it, without sound` : f.name))}">
      <img src="${f.url}" alt="">${f.error ? '<span class="ftNote">failed</span>' : !f.id ? '<span class="ftNote">…</span>' : f.stills ? `<span class="ftNote">🎬 ${fmtClip(f.seconds)}</span>` : ''}
      <button type="button" class="fx" data-t="${t}" data-i="${i}" aria-label="Remove ${esc(f.name)}"><svg><use href="#i-close"/></svg></button>
    </div>` : `
    <div class="fileChip ${f.error ? 'error' : f.id ? '' : 'uploading'}" title="${esc(f.error || f.name)}">
      ${f.url ? `<img src="${f.url}" alt="">` : `<span class="ficon">${esc((f.name.split('.').pop() || 'FILE').slice(0, 4).toUpperCase())}</span>`}
      <span class="fmeta"><span class="fname">${esc(f.name)}</span><span class="fsize">${f.error ? esc(f.error) : f.id ? fmtSize(f.size) : f.note || 'uploading…'}</span></span>
      <button type="button" class="fx" data-t="${t}" data-i="${i}" aria-label="Remove ${esc(f.name)}"><svg><use href="#i-close"/></svg></button>
    </div>`).join('');
}
document.addEventListener('click', (e) => {
  const x = e.target.closest('.fileChip .fx, .fileThumb .fx');
  if (x) { const f = attach[x.dataset.t].splice(Number(x.dataset.i), 1)[0]; if (f?.url) URL.revokeObjectURL(f.url); renderFiles(x.dataset.t); }
});

const fmtClip = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
// Small files go up in one request, larger ones in parts, so a dropped connection costs one part and not the file.
const PART = 8 * 1024 * 1024;
async function uploadFile(file, name, say, gone) {
  const post = async (q, body) => {
    const r = await fetch(`/api/uploads?${new URLSearchParams(q)}`, { method: 'POST', headers: { 'X-ChatLens': '1', 'Content-Type': file.type || 'application/octet-stream' }, body });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.statusText || `Upload failed (${r.status})`), { final: r.status < 500 });
    return j;
  };
  if (file.size <= PART) return post({ name }, file);
  const { id } = await post({ name, size: file.size });
  for (let have = 0, tries = 0; ;) {
    if (gone()) return null;
    const last = have + PART >= file.size;
    say(last && /^video\//.test(file.type) ? 'taking stills…' : `${Math.floor((have / file.size) * 100)}%`);
    try {
      const j = await post({ part: id, offset: have }, file.slice(have, have + PART));
      if (j.name) return j;
      if (j.have === have) await new Promise((r) => setTimeout(r, 1000)); // still writing the last try
      have = j.have; tries = 0;
    } catch (e) {
      if (e.final || ++tries > 5) throw e;
      say('connection lost, trying again…');
      await new Promise((r) => setTimeout(r, 1500 * tries));
    }
  }
}
async function addFiles(t, list) {
  for (const file of [...list].slice(0, 10)) {
    const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    const f = { name, size: file.size, type: file.type, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : null };
    attach[t].push(f); renderFiles(t);
    try {
      const j = await uploadFile(file, name, (note) => { f.note = note; renderFiles(t); }, () => !attach[t].includes(f));
      if (!j) continue; // removed meanwhile
      Object.assign(f, { id: j.id, size: j.size, name: j.name, seconds: j.seconds, stills: j.stills });
      if (j.poster) f.url = URL.createObjectURL(new Blob([Uint8Array.from(atob(j.poster), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }));
    } catch (err) { f.error = err.message; }
    renderFiles(t);
  }
}

let pickTarget = 'reply';
document.querySelectorAll('.attachBtn').forEach((b) => (b.onclick = () => { pickTarget = b.dataset.target; $('#filePicker').click(); }));
$('#filePicker').addEventListener('change', (e) => { addFiles(pickTarget, e.target.files); e.target.value = ''; });
// paste images/files straight into either box
for (const [sel, t] of [['#reply', 'reply'], ['#prompt', 'prompt']]) {
  $(sel).addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(t, files); }
  });
}
// drag and drop: onto the assistant panel -> assistant; anywhere else -> the open chat's reply box
let dragDepth = 0;
const dropTarget = (el) => (el?.closest?.('#claude') ? 'prompt' : (state.chat ? 'reply' : 'prompt'));
document.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; $('#dropHint').classList.remove('hidden'); } });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropHint').classList.add('hidden'); } });
document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault(); dragDepth = 0; $('#dropHint').classList.add('hidden');
  const t = dropTarget(e.target);
  if (t === 'prompt') openClaude();
  addFiles(t, e.dataTransfer.files);
});

// ---------------- picking a running reply back up ----------------
// Replies run on the server, not in the page. If the page went away (tab closed,
// phone killed the browser) and the chat is opened again while its reply is
// still going, show it streaming at the bottom again instead of waiting silently.
async function resumeInline(sessionId) {
  try { state.convs = await api('/api/conversations'); } catch { return; }
  const run = state.convs.find((x) => x.mode === 'pc' && x.sessionId === sessionId && x.running);
  if (!run || state.pending || state.chat?.session_id !== sessionId) return;
  let conv;
  try { conv = await api(`/api/conversations/${run.id}`); } catch { return; }
  if (!conv.running || state.pending || state.chat?.session_id !== sessionId) return;
  const lastUser = [...conv.messages].reverse().find((m) => m.role === 'user' && !m.steered);
  const text = lastUser?.text || '';
  // If the PC already wrote your message into the chat, the inline view starts there.
  const ents = state.chat.entries;
  let startTotal = ents.length;
  for (let k = ents.length - 1; k >= Math.max(0, ents.length - 30); k--) {
    const e = ents[k];
    if (e.role === 'user' && !e.meta && (e.text || '').startsWith(text.slice(0, 200))) { startTotal = k; break; }
  }
  if (startTotal < state.rendered) {
    for (let k = startTotal; k < state.rendered; k++) removeEntryEls(k);
    regroup();
    state.rendered = startTotal;
  }
  const reply = { role: 'assistant', text: '', tools: [], _live: true };
  const p = { sessionId, conv, text, reply, files: lastUser?.attachments, startTotal, status: 'Still running…', done: false, history: [],
    queued: (conv.queue || []).map((q) => ({ text: q.body?.prompt || '', files: [] })) };
  state.pending = p;
  setReplyBusy(true);
  drawPending(true);
  follow(conv, reply, null, {
    inline: true,
    status: (t) => { p.status = t; drawPending(); },
    update: () => drawPending(),
    finish: () => finishPending(p),
  });
}

// ---------------- reply box: model, effort and permissions, like the desktop app ----------------
// Each chat opens with its own settings from the desktop app; changes stick per chat for this visit.
state.chatOpts = new Map();
// The desktop app's permission modes, in its order (default = Manual).
const PERM_LABEL = { default: 'Manual', acceptEdits: 'Accept edits', plan: 'Plan', auto: 'Auto', bypassPermissions: 'Bypass permissions', dontAsk: "Don't ask" };
// Values older ChatLens builds used.
const PERM_OLD = { 'Plan mode': 'plan', 'Read only': 'default', readOnly: 'default' };
const modelLabel = (m) => String(m).replace(/^claude-/, '').replace(/\[.*\]$/, '').replace(/-(\d+)-(\d+)(?:-\d{8})?$/, ' $1.$2').replace(/^\w/, (x) => x.toUpperCase());
// Claude Code's own model list (state.catalog, from /api/status). A saved id matches its entry by alias or by
// model id, with or without a date ("claude-haiku-4-5" is "claude-haiku-4-5-20251001").
const modelKey = (id) => String(id || '').replace(/-\d{8}$/, '');
function catalogEntry(id) {
  const cat = state.catalog;
  if (!id || !cat?.length) return null;
  return cat.find((m) => m.value === id && m.value !== 'default') || cat.find((m) => modelKey(m.resolvedModel) === modelKey(id)) || (id === 'default' ? cat.find((m) => m.value === 'default') : null) || null;
}
function setSel(sel, v, label) {
  if (v == null || v === '') return;
  if (![...sel.options].some((o) => o.value === v)) sel.add(new Option(label || v, v));
  sel.value = v;
}
function optsKey() { return state.newChat ? '__new' : state.chat?.session_id; }
function applyChatSettings() {
  const key = optsKey();
  const o = (key && state.chatOpts.get(key)) || {};
  const st = (!state.newChat && state.chat?.settings) || {};
  if ($('#replyModel').options.length) setSel($('#replyModel'), o.model || st.model || ls.get('model', 'claude-opus-5-5'), modelLabel(o.model || st.model || ''));
  setSel($('#replyEffort'), o.effort || st.effort || ls.get('effort', 'high'));
  // ChatLens's own setting for this chat (the server keeps it); never the desktop app's mode.
  let perm = o.perm || st.perm || 'bypassPermissions';
  perm = PERM_OLD[perm] || perm;
  if (!PERM_LABEL[perm]) perm = 'bypassPermissions';
  setSel($('#replyPerm'), perm);
  $('#replyPerm').classList.toggle('danger', perm === 'bypassPermissions');
  state.fastPicked = !!(o.fast ?? st.fast);
  drawFast();
  drawEnvChips();
  if (typeof syncComposerControls === 'function') syncComposerControls();
}
// Under the box, left: the chat's folder (a saved environment shows its cube) and where it runs: "Local" when
// ChatLens runs on this PC itself, else the PC's name (hosted, the chat lives on an attached PC).
function drawEnvChips() {
  const li = state.chat && state.byId?.get(state.chat.session_id);
  const full = state.newChat ? '' : li?.folder || li?.cwd || state.chat?.cwd || '';
  const env = !state.newChat && state.chat && state.details?.sid === state.chat.session_id ? state.details.d.env?.name : null;
  const name = state.newChat ? 'New session' : env || (li ? folderLabel(li) : baseName(full)) || 'No folder';
  const e = $('#replyEnv');
  e.innerHTML = `<svg><use href="#i-cz-${env ? 'cube' : 'folder'}"/></svg><span>${esc(name)}</span>`;
  e.title = full || '';
  const multi = state.pcs?.length > 1;
  const where = state.newChat ? (state.newChat.project?.pc_name || curPcName() || (state.hosted && state.pcs?.length === 1 ? state.pcs[0].name : state.pcName) || 'your PC') : PC();
  const pc = $('#replyPc');
  pc.innerHTML = `<svg><use href="#i-cz-laptop"/></svg><span>${esc(state.hosted || multi ? where : 'Local')}</span>`;
  pc.title = state.hosted || multi ? 'The PC this chat runs on' : `Runs on ${where}`;
}
function chatOptsChanged() {
  const key = optsKey();
  if (key) state.chatOpts.set(key, { model: $('#replyModel').value, effort: $('#replyEffort').value, perm: $('#replyPerm').value, fast: !!state.fastPicked });
  if (key && key !== '__new') saveChatSettings(key);
  $('#replyPerm').classList.toggle('danger', $('#replyPerm').value === 'bypassPermissions');
  drawFast();
}
for (const id of ['#replyModel', '#replyEffort', '#replyPerm']) $(id).addEventListener('change', chatOptsChanged);
$('#replyPerm').addEventListener('change', () => renderDetails()); // Details → Permissions follows the box

// ---- Fast mode (/fast in Claude Code): faster output on Opus, charged at a higher rate ----
// Claude Code's own wording for why it can't run.
const FAST_WHY = {
  free: 'Fast mode requires a paid subscription', preference: 'Fast mode has been disabled by your organization',
  extra_usage_disabled: 'Fast mode requires usage credits', network_error: 'Fast mode unavailable due to network connectivity issues',
  not_first_party: 'Fast mode is only available when using the Anthropic API directly', disabled_by_env: 'Fast mode is not available',
  unknown: 'Fast mode is currently unavailable',
};
const fastModel = (m) => { const e = catalogEntry(m); return e ? !!e.supportsFastMode : /opus-(4-8|5)|^opus(\[1m\])?$/i.test(String(m || '')); };
// Why the PC's Claude login can't use Fast mode (from its last answer), or null.
const fastBlocked = () => (state.fastInfo?.state === 'off' && FAST_WHY[state.fastInfo.reason]) || null;
const fastOn = () => !!state.fastPicked && fastModel($('#replyModel').value) && !fastBlocked();
function drawFast() {
  const b = $('#replyFast');
  const blocked = fastBlocked(), model = fastModel($('#replyModel').value);
  b.disabled = !!blocked || !model;
  b.setAttribute('aria-pressed', String(fastOn()));
  b.title = blocked ? `${blocked}.` : !model ? "Fast mode isn't available for this model."
    : `Fast mode ${fastOn() ? "on" : "off"} (Ctrl+Alt+F). Significantly faster output at the same model quality. Charged at a higher rate from your usage credits.`;
}
$('#replyFast').addEventListener('click', () => { state.fastPicked = !state.fastPicked; chatOptsChanged(); });
// Ctrl+Alt+F, the desktop app's shortcut
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.altKey && !e.shiftKey && e.code === 'KeyF' && !$('#replyBar').classList.contains('hidden') && !$('#replyFast').disabled) { e.preventDefault(); $('#replyFast').click(); }
});
// What Claude Code said when a reply asked for Fast mode.
function fastResult(d) {
  if (!d?.state || d.reason === 'sdk_opt_in_required') return;
  state.fastInfo = { ...d, at: new Date().toISOString() };
  drawFast();
  if (!state.pending || state.pending.done) return; // the reply is in a chat you're not looking at
  if (d.state === 'cooldown') replyNotice('Fast mode is paused after hitting its rate limit, so this reply runs at standard speed.', true);
  else if (d.state !== 'on') replyNotice(`${esc(FAST_WHY[d.reason] || 'Fast mode is off')}. This reply runs at standard speed.`, true);
}

// ---------------- talk to type ----------------
// The browser's own speech recognition (Chrome and Edge send the audio to their speech service).
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let dictation = null;
document.querySelectorAll('.micBtn:not(.voiceBtn)').forEach((b) => {
  if (!SpeechRec) { b.classList.add('hidden'); return; }
  b.onclick = () => {
    if (dictation) { dictation.stop(); return; }
    if (state.voiceOn && typeof voiceStop === 'function') voiceStop(); // the mic and voice mode don't listen at once
    const ta = $('#' + b.dataset.target);
    const base = ta.value && !/\s$/.test(ta.value) ? ta.value + ' ' : ta.value;
    let said = '';
    const rec = new SpeechRec();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.continuous = !coarse;
    rec.onresult = (e) => {
      let interim = '';
      for (let k = e.resultIndex; k < e.results.length; k++) {
        if (e.results[k].isFinal) said += e.results[k][0].transcript; else interim += e.results[k][0].transcript;
      }
      ta.value = base + said + interim; autoGrow(ta);
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') (b.dataset.target === 'reply' ? replyNotice : setStatus)('The browser blocked the microphone. Allow it for this site to talk to type.');
    };
    rec.onend = () => { dictation = null; b.classList.remove('rec'); b.setAttribute('aria-label', 'Dictate'); ta.value = base + said; autoGrow(ta); ta.focus(); };
    dictation = rec;
    b.classList.add('rec'); b.setAttribute('aria-label', 'Stop dictating');
    try { rec.start(); } catch { dictation = null; b.classList.remove('rec'); }
  };
});

// ---------------- pictures: full size on click ----------------
let lbSet = [], lbAt = 0; // the pictures shown together with the open one
function lightboxShow(at) {
  lbAt = (at + lbSet.length) % lbSet.length;
  const th = lbSet[lbAt], name = th.dataset.name || '', many = lbSet.length > 1;
  let lb = $('#lightbox');
  if (!lb) {
    lb = document.createElement('div'); lb.id = 'lightbox';
    lb.onclick = (e) => {
      const go = e.target.closest('[data-lb]');
      if (go) lightboxShow(lbAt + Number(go.dataset.lb)); else if (!e.target.closest('a')) lb.classList.add('hidden');
    };
    document.body.appendChild(lb);
  }
  const arrow = (d, label) => `<button type="button" class="lbGo ${d < 0 ? 'prev' : 'next'}" data-lb="${d}" aria-label="${label}">${d < 0 ? '‹' : '›'}</button>`;
  lb.innerHTML = `<img src="${esc(th.dataset.src)}" alt="${esc(name)}">${many ? arrow(-1, 'Previous picture') + arrow(1, 'Next picture') : ''}`
    + (name ? `<div class="lbBar"><span>${esc(name)}${many ? ` · ${lbAt + 1} of ${lbSet.length}` : ''}</span><a href="${esc(th.dataset.src)}" download="${esc(name)}">Save</a></div>` : '');
  lb.classList.remove('hidden');
}
document.addEventListener('click', (e) => {
  const th = e.target.closest('.thumb');
  if (!th) return;
  if (th.classList.contains('gone')) { // try again
    th.classList.remove('gone'); th.querySelector('.cap').textContent = th.dataset.name;
    const img = th.querySelector('img'); img.src = `${th.dataset.src}?small&t=${Date.now()}`;
    return;
  }
  lbSet = [...(th.closest('.imgs, .madeGrid') || th.parentElement).querySelectorAll('.thumb:not(.gone)')];
  lightboxShow(lbSet.indexOf(th));
});
document.addEventListener('keydown', (e) => {
  const lb = $('#lightbox');
  if (!lb || lb.classList.contains('hidden')) return;
  if (e.key === 'Escape') lb.classList.add('hidden');
  else if (lbSet.length > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); lightboxShow(lbAt + (e.key === 'ArrowLeft' ? -1 : 1)); }
});

// ---------------- the side panel: chat details or the assistant ----------------
state.sideTab = ls.get('sideTab', 'details');
function setSideTab(t) {
  state.sideTab = t; ls.set('sideTab', t);
  $('#claude').classList.toggle('side-details', t === 'details');
  $('#claude').classList.toggle('side-assistant', t === 'assistant');
  document.querySelectorAll('.sideTabs [data-side]').forEach((b) => { b.classList.toggle('on', b.dataset.side === t); b.setAttribute('aria-selected', b.dataset.side === t); });
  if (t === 'details') loadDetails();
  else focusAssistantOnChat();
}
document.querySelectorAll('.sideTabs [data-side]').forEach((b) => (b.onclick = () => { setSideTab(b.dataset.side); if (b.dataset.side === 'assistant') $('#claudeDot').classList.add('hidden'); }));
$('#btnCloseSide').onclick = () => closeClaude();
setSideTab(state.sideTab);

// The side panel, like the desktop app's right side: Environment, Goal, Usage, Connectors, Progress, Outputs,
// Changes, Servers and Background tasks. Its list button picks which show (remembered); a heading folds its section.
const PANEL_SHOW = [['goal', 'Goal'], ['usage', 'Usage'], ['connectors', 'Connectors'], ['outputs', 'Outputs'], ['changes', 'Changes'], ['servers', 'Servers'], ['background', 'Background tasks']];
const PANEL_DEFAULT = { goal: true, usage: false, connectors: true, outputs: true, changes: true, servers: true, background: true };
state.panelShow = { ...PANEL_DEFAULT, ...ls.get('panelShow', {}) };
state.panelClosed = new Set(ls.get('panelClosed', []));
state.panelMore = new Set(); // sections showing all their rows (Show more)
state.panelInfo = false;     // the session facts under the environment's gear
let detailsTimer = null;
function detailsSoon() { clearTimeout(detailsTimer); detailsTimer = setTimeout(loadDetails, 4000); }
async function loadDetails() {
  if (state.sideTab !== 'details') return;
  const c = state.chat;
  if (!c || c._new) { state.details = null; return renderDetails(); }
  const sid = c.session_id;
  try {
    const d = await api(`/api/chat/${sid}/details`);
    if (state.chat?.session_id !== sid) return;
    state.details = { sid, d };
  } catch (e) { if (state.chat?.session_id === sid) $('#details').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  renderDetails();
  drawEnvChips(); // a saved environment's name shows under the box too
}
// Instructions says Add or Edit: whether the folder has its own CLAUDE.md (asked once per chat).
function memoryLabel(sid) {
  if (state.memInfo?.sid === sid) return state.memInfo.has == null ? '' : state.memInfo.has ? 'Edit' : 'Add';
  state.memInfo = { sid, has: null };
  api(`/api/chat/${sid}/memory`).then((r) => {
    if (state.memInfo?.sid !== sid) return;
    state.memInfo.has = (r.files || []).some((f) => f.exists && /^Project instructions/.test(f.label));
    renderDetails();
  }).catch(() => { if (state.memInfo?.sid === sid) state.memInfo.has = false; });
  return '';
}
const rIco = (id) => `<svg class="rIco"><use href="#i-${id}"/></svg>`;
const rNum = (n) => Number(n || 0).toLocaleString('en-US');
function rSec(k, title, sum, body) {
  const closed = state.panelClosed.has(k);
  return `<section class="rSec${closed ? ' closed' : ''}" data-sec="${k}"><button type="button" class="rHead" data-fold="${k}" aria-expanded="${!closed}"><span class="rTitle">${esc(title)}</span><svg class="rChev"><use href="#i-cz-right"/></svg><span class="fill"></span>${sum !== '' && sum != null ? `<span class="rSum">${sum}</span>` : ''}</button>${closed ? '' : `<div class="rBody">${body}</div>`}</section>`;
}
// The first `n` rows, then Show more / Show less.
function rLimit(k, rows, n) {
  if (rows.length <= n) return rows.join('');
  const all = state.panelMore.has(k);
  return (all ? rows : rows.slice(0, n)).join('') + `<button type="button" class="rMore" data-more="${k}">${all ? 'Show less' : 'Show more'}</button>`;
}
const fileIcon = (f) => (/\.(md|mdx|txt|rst|log|csv|pdf|docx?)$/i.test(f) ? 'cz-doc' : 'cz-code');
function renderDetails() {
  const box = $('#details');
  if (!box || state.sideTab !== 'details') return;
  const c = state.chat;
  if (state.newChat || c?._new) {
    box.innerHTML = `<div class="dEmpty"><b>New chat</b><p>Claude starts a new Claude Code session on ${esc(state.newChat?.project?.pc_name || curPcName() || state.pcName || 'your PC')} in ${state.newChat?.project ? 'this project’s folder' : 'the folder you pick'}, with the model and permission mode picked under the message box. Its environment, tasks and files show here once it starts.</p></div>`;
    return;
  }
  if (!c) { box.innerHTML = '<div class="dEmpty">Open a chat to see its environment, connectors, outputs and changes.</div>'; return; }
  const det = state.details?.sid === c.session_id ? state.details.d : null;
  if (!det) { box.innerHTML = '<div class="dEmpty">Loading…</div>'; return; }
  const show = state.panelShow, e = det.env;
  const live = state.byId?.get(c.session_id)?.live;
  let html = '';

  // Environment: the saved environment (gear: this session's facts), folder, other folders, branch, instructions, memory
  const folder = String(e.folder || e.cwd || '').replace(/[\\/]+$/, '');
  const fname = baseName(folder);
  const parent = folder.slice(0, folder.length - fname.length).replace(/[\\/]+$/, '');
  const gear = `<button type="button" class="rIcoBtn" data-env-info aria-expanded="${state.panelInfo}" aria-label="Session details" title="Session details"><svg><use href="#i-cz-gear"/></svg></button>`;
  const kv = (k, v, cls = '') => (v ? `<div class="kv"><span>${k}</span><b class="${cls}" title="${esc(v)}">${esc(v)}</b></div>` : '');
  const info = !state.panelInfo ? '' : `<div class="rInfo">${[
    kv('Status', live ? (live.status === 'busy' ? 'Working' : live.desktop ? 'Open in the desktop app' : 'Running') : 'Not running'),
    kv('PC', e.pc), kv('Model', e.model && modelLabel(e.model)), kv('Effort', e.effort && ({ xhigh: 'Extra', ultracode: 'Ultracode' }[e.effort] || e.effort[0].toUpperCase() + e.effort.slice(1))),
    e.desktop ? kv('Permissions (desktop app)', e.perm && (PERM_LABEL[e.perm] || e.perm)) : '', kv(e.desktop ? 'Permissions (ChatLens)' : 'Permissions', PERM_LABEL[$('#replyPerm').value] || e.perm && (PERM_LABEL[e.perm] || e.perm)),
    kv('Claude Code', e.version), kv('Started', e.created && fmtDate(e.created)), kv('Cost', e.cost != null ? `$${e.cost.toFixed(2)}` : ''), kv('App', e.desktop ? 'Claude desktop app' : 'Claude Code CLI'),
  ].join('')}${e.desktop ? '<button type="button" class="dRefresh" data-refresh-desktop title="Restart the desktop app on the PC so this chat shows what was sent from ChatLens. Waits until no chat there is busy.">Refresh desktop app</button>' : ''}</div>`;
  const mem = memoryLabel(c.session_id);
  const envRows = [
    e.name ? `<div class="rRow">${rIco('cz-cube')}<span class="rText">${esc(e.name)}</span>${gear}</div>` : '',
    folder ? `<div class="rRow" title="${esc(folder)}">${rIco('cz-folder')}<span class="rText">${esc(fname)}${parent ? `<span class="rDim"> · ${esc(parent)}</span>` : ''}</span>${e.name ? '' : gear}</div>` : '',
    info,
    ...(e.dirs || []).map((d) => `<div class="rRow" title="${esc(d)}">${rIco('cz-folder')}<span class="rText">${esc(baseName(d))}</span></div>`),
    e.branch || e.branches?.length ? `<div class="rRow">${rIco('branch')}<span class="rText">${esc(e.branch || e.branches.join(', '))}</span></div>` : '',
    `<button type="button" class="rRow" data-memory title="CLAUDE.md for this folder">${rIco('cz-note')}<span class="rText">Instructions</span><span class="rAct">${mem}</span></button>`,
    `<button type="button" class="rRow" data-memory title="The memory files Claude loads here">${rIco('cz-brain')}<span class="rText">Memory</span></button>`,
  ];
  html += rSec('env', 'Environment', esc(e.name || fname), envRows.join(''));

  // Goal: the condition set with /goal
  if (show.goal && det.goal) html += rSec('goal', 'Goal', det.goal.met ? 'Met' : 'Active', `<div class="rRow tall">${rIco('cz-target')}<span class="rText rWrap">${esc(det.goal.text)}</span>${det.goal.met ? '<span class="rAct ok">Met</span>' : ''}</div>`);

  // Usage: the plan's limits and this chat's context
  const u = state.usage, ctx = c.context;
  if (show.usage && (u || ctx)) {
    const pct = (x) => `${Math.round((x || 0) * 100)}%`;
    const bar = (label, x, extra = '') => `<div class="rUse"><div class="rUseTop"><span>${esc(label)}</span><b>${pct(x)}</b></div><div class="rUseBar ${x >= 0.9 ? 'crit' : ''}"><i style="width:${Math.min(100, Math.round((x || 0) * 100))}%"></i></div>${extra}</div>`;
    const rows = [
      u?.five_hour ? bar('5-hour limit', u.five_hour.utilization, `<small>${esc(resetText(u.five_hour))}</small>`) : '',
      u?.seven_day ? bar('Weekly · All models', u.seven_day.utilization, `<small>${esc(resetText(u.seven_day))}</small>`) : '',
      ...(u?.extra || []).map((x) => bar(`Weekly · ${x.name}`, x.utilization, `<small>${esc(resetText(x))}</small>`)),
      ctx && !ctx.compacted ? bar('Context', ctx.used / ctx.window, `<small>${fmtTokens(ctx.used)} / ${fmtTokens(ctx.window)}</small>`) : '',
    ];
    html += rSec('usage', 'Usage', u?.five_hour ? pct(u.five_hour.utilization) : '', rows.join(''));
  }

  // Connectors: the chat's connectors and MCP servers; ones waiting for sign-in offer Connect
  const conn = det.connectors || [];
  if (show.connectors && conn.length) {
    const auth = conn.filter((x) => x.state !== 'connected').length;
    const rows = conn.map((x) => `<div class="rRow" title="${esc(x.name)}${x.used ? ' · used in this chat' : ''}"><span class="rAvatar">${esc(x.name.charAt(0).toUpperCase())}</span><span class="rText">${esc(x.name)}</span>${x.state !== 'connected' ? `<button type="button" class="rConnect" data-connect="${esc(x.name)}">${x.state === 'failed' ? 'Retry' : 'Connect'}</button>` : ''}</div>`);
    html += rSec('connectors', 'Connectors', auth ? `${auth} to reconnect` : `${conn.length} connected`, rLimit('connectors', rows, 3));
  }

  // Progress: Claude's current task list
  const plan = currentPlan(c.entries || []);
  if (plan) html += rSec('progress', 'Progress', `${plan.filter((x) => x.status === 'completed').length}/${plan.length}`, `<div class="planCard">${plan.map((x) => `<div class="step ${x.status}"><i></i><span>${esc(x.text)}</span></div>`).join('')}</div>`);

  // Outputs: files Claude wrote; a row opens its edits
  const outs = det.outputs || [];
  if (show.outputs && outs.length) {
    const rows = outs.map((f) => `<div class="fcFile"><button type="button" class="fcRow rRow" data-refs="${esc(JSON.stringify(f.refs))}" title="${esc(f.file)}">${rIco(fileIcon(f.file))}<span class="rText">${esc(baseName(f.file))}</span></button><div class="fcDiff hidden"></div></div>`);
    html += rSec('outputs', 'Outputs', outs.length, `<div class="filesCard rFiles">${rLimit('outputs', rows, 5)}</div>`);
  }

  // Changes: lines added and removed in this chat (opens the Changes pane), and its pull requests
  const ch = det.changes || { add: 0, del: 0, files: 0 };
  const prs = det.prs || [];
  if (show.changes && (ch.files || prs.length)) {
    const nums = `<span class="add">+${rNum(ch.add)}</span> <span class="del">−${rNum(ch.del)}</span>`;
    const rows = [
      ch.files ? `<button type="button" class="rRow" data-open-changes title="${ch.files} file${ch.files === 1 ? '' : 's'} changed · open Changes">${rIco('cz-diffbox')}<span class="rText rNums">${nums}</span></button>` : '',
      ...prs.map((p) => `<a class="rRow" href="${esc(p.url)}" target="_blank" rel="noopener">${rIco('pr')}<span class="rText">${esc(p.repo)}#${esc(p.n)}</span><span class="rAct pr ${esc((p.state || '').toLowerCase())}">${esc((p.state || '').toLowerCase())}</span></a>`),
    ];
    html += rSec('changes', 'Changes', ch.files ? nums : prs.length, rows.join(''));
  }

  // Servers: background commands still running that look like a server
  const servers = det.servers || [];
  if (show.servers && servers.length) html += rSec('servers', 'Servers', `${servers.length} running`, servers.map((b) => `<a class="rRow" href="#/chat/${c.session_id}@${b.i}" title="${esc(b.label)}">${rIco('cz-server')}<span class="rText">${esc(b.label)}</span><span class="rAct ok">Running</span></a>`).join(''));

  // Background tasks: commands and agents run in the background, then the chat's subagents
  const bg = det.background || [], subs = det.subagents || [];
  if (show.background && (bg.length || subs.length)) {
    const running = bg.filter((b) => b.status === 'running').length;
    const word = (st) => ({ running: 'Running', completed: 'Completed', failed: 'Failed', stopped: 'Stopped', ended: 'Ended' }[typeof taskGroup === 'function' ? taskGroup(st) : st] || st);
    const rows = [
      ...bg.map((b) => `<a class="bgRow rRow ${esc(b.status)}" href="#/chat/${c.session_id}@${b.i}" title="${esc(b.label)}"><i class="bgDot"></i><span class="rText">${b.kind === 'agent' ? 'Agent: ' : ''}${esc(b.label)}</span><span class="bgWhen">${esc(word(b.status))}</span></a>`),
      ...subs.map((a) => `<a class="rRow" href="#/chat/${c.session_id}/sub/${esc(a.id)}" title="Subagent · ${esc(a.description || a.id)}">${rIco('cz-code')}<span class="rText">${esc(a.description || a.id)}</span><span class="bgWhen">Subagent</span></a>`),
    ];
    html += rSec('background', 'Background tasks', running ? `${running} running` : bg.length + subs.length, rLimit('background', rows, 5) + (bg.length ? '<button type="button" class="rMore" data-open-tasks>Open Background tasks</button>' : ''));
  }

  // Linked chats: ones the desktop app started from this one
  const kids = c.desktop_id ? state.chats.filter((x) => x.parent_desktop_id === c.desktop_id && x.session_id !== c.session_id) : [];
  if (kids.length) html += rSec('linked', 'Linked chats', kids.length, kids.map((k) => `<a class="rRow" href="#/chat/${k.session_id}">${rIco('fork')}<span class="rText">${esc(k.title)}</span><span class="bgWhen">${k.archived ? 'archived' : esc(fmtShort(lastAt(k)))}</span></a>`).join(''));

  // Keep open file diffs open across refreshes.
  const openRows = new Set([...box.querySelectorAll('.fcRow.open')].map((r) => r.title));
  const y = box.scrollTop;
  box.innerHTML = html;
  box.scrollTop = y;
  box.querySelectorAll('.fcRow').forEach((r) => { if (openRows.has(r.title)) openFileDiff(r, true); });
}
$('#details').addEventListener('click', (ev) => {
  const fold = ev.target.closest('[data-fold]');
  if (fold) {
    const k = fold.dataset.fold;
    if (state.panelClosed.has(k)) state.panelClosed.delete(k); else state.panelClosed.add(k);
    ls.set('panelClosed', [...state.panelClosed]);
    return renderDetails();
  }
  const more = ev.target.closest('[data-more]');
  if (more) { const k = more.dataset.more; if (state.panelMore.has(k)) state.panelMore.delete(k); else state.panelMore.add(k); return renderDetails(); }
  if (ev.target.closest('[data-env-info]')) { state.panelInfo = !state.panelInfo; return renderDetails(); }
  if (ev.target.closest('[data-memory]')) { if (state.chat && !state.newChat) cmdMemory(); return; }
  const conn = ev.target.closest('[data-connect]');
  if (conn) replyNotice(`<b>${esc(conn.dataset.connect)} needs you to sign in.</b> Connect it in the desktop app, or with /mcp in Claude Code on ${esc(PC())}; ChatLens can't sign in for you.`, true);
});
// The panel's list button: which sections show. Usage starts off, as in the app.
function openPanelShow() {
  const b = $('#panelShow');
  if (cmenu?.anchor === b) return closeChinMenu(true);
  const draw = () => `<div class="menuHead">Show</div>` + PANEL_SHOW.map(([k, label]) => `<button type="button" role="menuitemcheckbox" aria-checked="${!!state.panelShow[k]}" data-t="${k}"><span class="mBox"></span><span class="mText"><b>${esc(label)}</b></span></button>`).join('')
    + `<div class="menuSep"></div><button type="button" role="menuitem" data-v="reset">Reset to defaults</button>`;
  openChinMenu(b, draw(), () => {
    state.panelShow = { ...PANEL_DEFAULT };
    ls.set('panelShow', {});
    renderDetails();
  }, 'dropDown showMenu');
  cmenu.onToggle = (k, el) => {
    state.panelShow[k] = !state.panelShow[k];
    ls.set('panelShow', state.panelShow);
    el.setAttribute('aria-checked', String(state.panelShow[k]));
    renderDetails();
  };
}
$('#panelShow').addEventListener('click', openPanelShow);

// ---------------- new chat ----------------
// A new Claude Code session on a PC, in a folder you pick. It shows up in ChatLens
// (and in `claude --resume` there); the desktop app only lists chats it started.
function chatFolders() {
  const seen = new Map();
  for (const c of [...state.chats].sort((a, b) => lastAt(b).localeCompare(lastAt(a)))) {
    const f = c.folder || c.cwd;
    if (!f || !onPc(c) || /scratch-workspaces|[\\/]\.claude[\\/]/i.test(f)) continue;
    const k = (c.pc || '') + '|' + f.toLowerCase();
    if (!seen.has(k)) seen.set(k, { path: f, pc: c.pc || '' });
  }
  return [...seen.values()].slice(0, 40);
}
function showNewChat() {
  if (mqPhone.matches) document.body.dataset.view = 'chat';
  document.body.classList.remove('claude-open');
  clearTimeout(tailTimer);
  state.chat = null;
  state.newChat = {};
  document.body.classList.add('new-chat');
  $('#empty').classList.add('hidden');
  $('#chatHeader').classList.add('hidden');
  closeAllPanes(true);
  const folders = chatFolders();
  const last = ls.get('newChatFolder', '');
  $('#transcript').innerHTML = `<div class="newChat">
      <h1>New chat</h1>
      <p class="muted">Starts a new Claude Code session on ${esc(curPcName() || state.pcName || 'your PC')} in this folder.</p>
      <label class="ncRow"><span>Folder</span><select id="ncFolder">${folders.map((f) => { const v = JSON.stringify([f.pc, f.path]); return `<option value="${esc(v)}" ${v === last ? 'selected' : ''}>${esc(baseName(f.path))}  —  ${esc(f.path)}</option>`; }).join('')}<option value="other">Other folder…</option></select></label>
      <input id="ncOther" class="${folders.length ? 'hidden' : ''}" placeholder="Full path of the folder on the PC" spellcheck="false" autocapitalize="off">
    </div>`;
  if (!folders.length) $('#ncFolder').value = 'other';
  $('#ncFolder').onchange = () => $('#ncOther').classList.toggle('hidden', $('#ncFolder').value !== 'other');
  $('#replyBar').classList.remove('hidden', 'blocked');
  $('#replyBar').classList.add('newMode');
  $('#reply').disabled = false; $('#replyBar .send').disabled = false;
  $('#reply').placeholder = 'Describe a task or ask a question';
  $('#replyNotice').classList.add('hidden'); $('#replyBar').dataset.notice = '';
  $('#asMeWrap').classList.add('hidden');
  $('#tabChat').disabled = false;
  setReplyBusy(false);
  $('#reply').placeholder = 'Describe a task or ask a question';
  applyChatSettings();
  renderList();
  renderDetails();
  drawToc();
  if (!coarse) $('#reply').focus();
}
function leaveNewChat() {
  state.newChat = null;
  document.body.classList.remove('new-chat');
  $('#replyBar').classList.remove('newMode');
  setReplyMode(state.replyMode);
}
$('#btnNewChat').addEventListener('click', (e) => { if (location.hash === '#/new') { e.preventDefault(); showNewChat(); } });
async function startNewChat(text) {
  if (uploading('reply')) return replyNotice('Wait for the attachments to finish uploading.');
  if (!text && !readyFiles('reply').length) return;
  const sel = $('#ncFolder'), proj = state.newChat.project; // a project's page starts chats in its own folder
  let pc = '', cwd = '';
  if (proj) [pc, cwd] = [proj.pc, proj.folder];
  else if (sel.value === 'other') [pc, cwd] = [curPc(), $('#ncOther').value.trim()]; else [pc, cwd] = JSON.parse(sel.value);
  if (!cwd) return replyNotice('Type the full path of a folder on the PC.');
  let conv;
  try { conv = await api('/api/new-chat', { method: 'POST', body: JSON.stringify({ cwd, pc: pc || null }) }); } catch (err) { return replyNotice(esc(err.message)); }
  if (sel && sel.value !== 'other') ls.set('newChatFolder', sel.value);
  const sid = conv.sessionId;
  const opts = state.chatOpts.get('__new');
  if (opts) state.chatOpts.set(sid, opts);
  saveChatSettings(sid);
  leaveNewChat();
  const now = new Date().toISOString();
  state.chat = { _key: sid + '|', _new: true, session_id: sid, title: text.split('\n')[0].slice(0, 80) || 'New chat', cwd, project: '', created: now, updated: now, entries: [], subagents: [], earlier: [], settings: {} };
  if (state.replyMode !== 'continue') setReplyMode('continue');
  location.hash = `#/chat/${sid}`; // openChat sees it's already open
  renderHeader();
  $('#transcript').innerHTML = '';
  state.first = state.rendered = 0;
  return sendInline(conv, sid, text, {});
}

// ---------------- refreshing the desktop app ----------------
// The desktop app shows turns ChatLens added only after it reloads (your next
// message there, or a restart). ChatLens can restart it on the PC, once no chat in it is busy.
const pcOf = (sid) => state.byId?.get(sid)?.pc || 'default';
let refreshTimer = null;
function showRefresh(st) {
  const box = $('#deskRefresh');
  const anyway = st.work ? ' <button type="button" class="linkish" data-refresh-anyway>Refresh anyway</button> (stops that work)' : '';
  const msg = st.state === 'waiting' ? `<b>Refreshing the desktop app…</b> ${esc(st.detail || '')}${anyway} <button type="button" class="linkish" data-cancel-refresh>Cancel</button>`
    : st.state === 'done' ? `<b>Desktop app refreshed.</b> ${esc(st.detail || '')}`
    : st.state === 'failed' ? `<b>Desktop app not refreshed.</b> ${esc(st.detail || '')} <button type="button" class="linkish" data-refresh-desktop>Try again</button>${anyway}` : '';
  if (state.chat?.desktop_id && msg) { box.innerHTML = msg + (st.state === 'waiting' ? '' : '<button type="button" class="noticeX" aria-label="Close" title="Close"><svg><use href="#i-close"/></svg></button>'); box.classList.toggle('closable', st.state !== 'waiting'); box.classList.remove('hidden'); }
  $('#refreshDesktopStatus').textContent = st.state === 'none' ? '' : `${st.state === 'waiting' ? 'Working: ' : st.state === 'done' ? 'Done: ' : 'Failed: '}${st.detail || ''}`;
  if (st.state === 'done') setTimeout(() => { if ($('#deskRefresh').innerHTML.includes('Desktop app refreshed')) $('#deskRefresh').classList.add('hidden'); }, 15000);
}
async function pollRefresh(pc) {
  clearTimeout(refreshTimer);
  let st;
  try { st = await api(`/api/refresh-desktop?pc=${encodeURIComponent(pc)}`); } catch { refreshTimer = setTimeout(() => pollRefresh(pc), 5000); return; }
  showRefresh(st);
  if (st.state === 'waiting') refreshTimer = setTimeout(() => pollRefresh(pc), 2500);
}
async function refreshDesktopNow(pc, stopWork) {
  showRefresh({ state: 'waiting', detail: 'Asking the PC…' });
  try { showRefresh(await api('/api/refresh-desktop', { method: 'POST', body: JSON.stringify({ pc, stop_work: stopWork || undefined }) })); } catch (e) { showRefresh({ state: 'failed', detail: e.message }); return; }
  pollRefresh(pc);
}
function afterAsMe() {
  const pc = pcOf(state.chat.session_id);
  if (ls.get('autoRefreshDesktop', false)) { showRefresh({ state: 'waiting', detail: 'Waiting for the PC…' }); setTimeout(() => pollRefresh(pc), 1500); return; }
  const box = $('#deskRefresh');
  box.innerHTML = `This chat's window in the desktop app shows your message after it reloads: when you next send a message there, or after a restart. Don't answer an old question card there; it was answered here. <button type="button" class="linkish" data-refresh-desktop>Refresh desktop app</button><button type="button" class="noticeX" aria-label="Close" title="Close"><svg><use href="#i-close"/></svg></button>`;
  box.classList.add('closable');
  box.classList.remove('hidden');
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-cancel-refresh]')) {
    const pc = state.chat ? pcOf(state.chat.session_id) : 'default';
    api('/api/refresh-desktop', { method: 'POST', body: JSON.stringify({ pc, cancel: true }) }).then(showRefresh).catch(() => {});
    return;
  }
  const anyway = e.target.closest('[data-refresh-anyway]');
  if (!anyway && !e.target.closest('[data-refresh-desktop]')) return;
  refreshDesktopNow(state.chat ? pcOf(state.chat.session_id) : 'default', !!anyway);
});
$('#refreshDesktopNow').onclick = () => refreshDesktopNow(state.chat ? pcOf(state.chat.session_id) : (curPc() || state.pcs?.[0]?.id || 'default'));
$('#autoRefreshDesktop').checked = ls.get('autoRefreshDesktop', false);
$('#addToDesktop').checked = ls.get('addToDesktop', true);
$('#addToDesktop').addEventListener('change', () => ls.set('addToDesktop', $('#addToDesktop').checked));
$('#autoRefreshDesktop').addEventListener('change', () => ls.set('autoRefreshDesktop', $('#autoRefreshDesktop').checked));

// ---------------- reply box placeholder and predicted reply ----------------
// Like the desktop app: after Claude finishes, a likely reply shows in the empty
// box; Tab (or tapping it on a phone) puts it in. It's never sent on its own.
state.suggest = null; // { sid, key, text }
function setReplyPlaceholder() {
  const sug = state.suggest && state.chat && state.suggest.sid === state.chat.session_id && !state.newChat ? state.suggest.text : '';
  // the desktop app's placeholders; while Claude works, what you send waits in the queue above the box
  $('#reply').placeholder = state.voiceOn ? 'Listening… pause to send'
    : state.newChat ? 'Describe a task or ask a question'
    : state.replyBusy ? (ls.get('enterNewline', false) ? 'Ctrl+Alt+Shift+Enter to queue' : 'Ctrl+Enter to queue')
    : sug && !coarse ? `${sug}   ⇥ Tab` : 'Type / for commands';
  const chip = $('#replySuggest');
  chip.classList.toggle('hidden', !(sug && coarse && !state.replyBusy && !$('#reply').value));
  chip.textContent = sug ? `↳ ${sug}` : '';
}
function takeSuggestion() {
  if (!state.suggest?.text || $('#reply').value) return false;
  $('#reply').value = state.suggest.text;
  autoGrow($('#reply'));
  setReplyPlaceholder();
  $('#reply').focus();
  return true;
}
$('#reply').addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey && !$('#reply').value && state.suggest?.text && state.suggest.sid === state.chat?.session_id) { e.preventDefault(); takeSuggestion(); }
});
$('#reply').addEventListener('input', setReplyPlaceholder);
$('#replySuggest').onclick = takeSuggestion;
// Ask for one when the chat's last turn has ended and nothing is in flight.
let suggestTimer = null;
function suggestSoon() { clearTimeout(suggestTimer); suggestTimer = setTimeout(loadSuggestion, 1200); }
async function loadSuggestion() {
  const c = state.chat;
  // Settings → Code → Prompt suggestions off: no predicted reply (and none asked for).
  if (!ls.get('promptSuggestions', true)) { if (state.suggest) { state.suggest = null; setReplyPlaceholder(); } return; }
  if (!c || c.subagent || c._new || state.newChat || (state.pending && !state.pending.done)) return;
  if (state.byId.get(c.session_id)?.live?.status === 'busy') return;
  const last = [...(c.entries || [])].reverse().find((e) => !(e.role === 'user' && e.meta) && e.role !== 'tool');
  if (!last || last.role !== 'assistant' || !last.text) { if (state.suggest?.sid === c.session_id) { state.suggest = null; setReplyPlaceholder(); } return; }
  const key = `${c.session_id}:${last.i}`;
  if (state.suggest?.key === key) return;
  state.suggest = { sid: c.session_id, key, text: '' };
  setReplyPlaceholder();
  try {
    const r = await api(`/api/chat/${c.session_id}/suggest`);
    if (state.suggest?.key !== key) return;
    state.suggest.text = r.suggestion || '';
  } catch { if (state.suggest?.key === key) state.suggest.text = ''; }
  setReplyPlaceholder();
}

// ---------------- Send as me: on by default ----------------
$('#asMe').checked = ls.get('asMe', true);
$('#asMe').addEventListener('change', () => { ls.set('asMe', $('#asMe').checked); $('#replyBar').dataset.notice = ''; updateReplyState(); });

// The Ask Claude tab starts on the open chat when its conversation is empty.
function focusAssistantOnChat() {
  if (state.sideTab !== 'assistant' || !state.chat || state.chat._new) return;
  if (state.streaming || (state.conv && state.conv.messages?.length)) return;
  setFocus(state.chat.session_id);
}
document.querySelectorAll('.sideTabs [data-side="assistant"]').forEach((b) => b.addEventListener('click', focusAssistantOnChat));

// Remember ChatLens's reply settings for a chat on the server, so every device agrees.
function saveChatSettings(sid) {
  const body = { model: $('#replyModel').value, effort: $('#replyEffort').value, perm: $('#replyPerm').value, fast: !!state.fastPicked };
  api(`/api/chat/${sid}/settings`, { method: 'PUT', body: JSON.stringify(body) }).then(() => {
    if (state.chat?.session_id === sid && state.chat.settings) Object.assign(state.chat.settings, body);
  }).catch(() => {});
}


// ---------------- sending while Claude works ----------------
// Like the desktop app: Enter sends a message into the running reply; Ctrl+Enter queues it to
// go in after the reply. The server keeps the queue, so it goes in even if this page is closed.
$('#reply').addEventListener('input', updateSendButton);
async function queueSend(p, text) {
  const files = takeFiles('reply');
  const asMe = sendsAsMe(p.sessionId);
  $('#reply').value = ''; autoGrow($('#reply')); updateSendButton();
  let r;
  try {
    r = await fetch('/api/ask', {
      method: 'POST', headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: text, conversation_id: p.conv.id, model: $('#replyModel').value, effort: $('#replyEffort').value === 'ultracode' ? 'max' : $('#replyEffort').value, ultracode: $('#replyEffort').value === 'ultracode' || undefined, fast: fastOn() || undefined, permission: $('#replyPerm').value, full_tools: $('#replyPerm').value === 'bypassPermissions', as_me: asMe, refresh_desktop: !!(asMe && ls.get('autoRefreshDesktop', false)), add_to_desktop: ls.get('addToDesktop', true), attachments: files.map((f) => f.id) }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  } catch (err) { $('#reply').value = text; autoGrow($('#reply')); updateSendButton(); return replyNotice(`Could not send: ${esc(err.message)}`); }
  if ((r.headers.get('content-type') || '').includes('application/json')) {
    // queued on the server: it goes in when the running reply ends
    p.queued.push({ text, files });
    drawPending(true);
    return;
  }
  // The reply ended just before this arrived, so it started right away: follow it.
  p.queued.unshift({ text, files, response: r });
  if (p.done) advanceQueue(p);
}
// Enter while Claude works: the message goes into the running reply (Claude reads it at its
// next step), as in the desktop app. When the reply can't take it, the server queues it.
async function steerSend(p, text) {
  if (readyFiles('reply').length) return queueSend(p, text); // attachments wait for the next reply
  $('#reply').value = ''; autoGrow($('#reply')); updateSendButton();
  let j;
  try { j = await api('/api/steer', { method: 'POST', body: JSON.stringify({ prompt: text, conversation_id: p.conv.id, model: $('#replyModel').value, effort: $('#replyEffort').value === 'ultracode' ? 'max' : $('#replyEffort').value, ultracode: $('#replyEffort').value === 'ultracode' || undefined, fast: fastOn() || undefined, permission: $('#replyPerm').value, full_tools: $('#replyPerm').value === 'bypassPermissions', add_to_desktop: ls.get('addToDesktop', true) }) }); } catch (err) { $('#reply').value = text; autoGrow($('#reply')); updateSendButton(); return replyNotice(`Could not send: ${esc(err.message)}`); }
  if (j.queued) { p.queued.push({ text, files: [] }); drawPending(true); } // the reply couldn't take it: it goes in next
  // steered: the reply's event stream draws it
}
// The running reply ended and a queued message goes in next: keep the finished turn in
// view and follow the new one.
async function advanceQueue(p) {
  let next = p.queued[0];
  p.history.push({ text: p.text, reply: p.reply, files: p.files });
  const prevTurn = p.reply.turn;
  Object.assign(p, { text: next.text, files: next.files, reply: { role: 'assistant', text: '', tools: [], _live: true }, done: false, status: 'Sending your next message…' });
  if (state.chat?.session_id === p.sessionId) { setReplyBusy(true); drawPending(true); }
  let res = next.response || null;
  if (res) p.queued.shift();
  else {
    // The server starts the head of its queue a moment after the last reply ends: wait for that
    // new turn and show the message it really took (the server's queue is the one that counts).
    let c = null;
    for (let i = 0; i < 60; i++) {
      c = await api(`/api/conversations/${p.conv.id}`).catch(() => null);
      if (c?.running && c.turn !== prevTurn) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const took = c && [...c.messages].reverse().find((m) => m.role === 'user' && !m.steered);
    const k = took ? p.queued.findIndex((q) => !q.response && q.text === took.text) : -1;
    next = p.queued.splice(k >= 0 ? k : 0, 1)[0] || next;
    if (took) Object.assign(p, { text: took.text, files: next.files });
    drawPending();
  }
  follow(p.conv, p.reply, res, {
    inline: true,
    status: (t) => { p.status = t; drawPending(); },
    update: () => drawPending(),
    finish: () => finishPending(p),
  });
}

// Taking a queued message back before it goes in.
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-unqueue]');
  const p = state.pending;
  if (!b || !p) return;
  const i = Number(b.dataset.unqueue);
  try { await api(`/api/conversations/${p.conv.id}/queue/${i}`, { method: 'DELETE' }); } catch (err) { return replyNotice(`Could not remove it: ${esc(err.message)}`); }
  p.queued.splice(i, 1);
  drawPending();
});

// ---------------- plan usage ring (5-hour and weekly limits) ----------------
// Like the desktop app: a ring under the box fills with the 5-hour window's use;
// hover (or tap) for both windows and when they reset. The numbers are the latest
// Claude Code reported, from any reply sent from here.
function fmtReset(sec) {
  if (!sec) return '';
  const d = new Date(sec * 1000), now = new Date();
  const mins = Math.round((d - now) / 60000);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (mins <= 0) return 'resets soon';
  if (mins < 60) return `resets in ${mins} min (${time})`;
  const sameDay = d.toDateString() === now.toDateString();
  return `resets ${sameDay ? 'at ' + time : d.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + time}`;
}
function renderUsage(u) {
  const ring = $('#usageRing'), pop = $('#usagePop');
  if (u?.fast) { state.fastInfo = u.fast; drawFast(); }
  if (u && (u.five_hour || u.seven_day)) state.usage = u;
  u = state.usage;
  const ctx = !state.newChat && state.chat && !state.chat.subagent ? state.chat.context : null;
  if (!u && !ctx) { ring.classList.add('hidden'); pop.classList.add('hidden'); return; }
  // The little bar shows the 5-hour window (red from 90%); with no plan numbers, how full the context is.
  const f = u?.five_hour?.utilization ?? 0;
  const fill = u ? f : ctx.used / ctx.window || 0;
  ring.querySelector('i').style.width = `${Math.max(fill > 0 ? 12 : 0, Math.min(100, fill * 100)).toFixed(1)}%`;
  ring.classList.remove('hidden');
  ring.classList.toggle('crit', (u ? f : fill) >= 0.9 || u?.status === 'rejected');
  const pct = (x) => `${Math.round((x || 0) * 100)}%`;
  // Desktop rows: label, bar, "{percent}% used" and when it resets.
  const row = (label, x) => x ? `<div class="urow"><span>${esc(label)}</span><b>${pct(x.utilization)} used</b></div><div class="ubar"><i style="width:${Math.min(100, Math.round(x.utilization * 100))}%"></i></div><div class="ureset">${esc(resetText(x))}</div>` : '';
  const stale = u && Date.now() - new Date(u.at) > 5 * 60e3;
  pop.innerHTML = (u ? `<div class="utitle">Your usage limits${u.plan ? ' · ' + esc(u.plan) : ''}</div>` + row('5-hour limit', u.five_hour) + row('Weekly · All models', u.seven_day) + (u.extra || []).map((x) => row(`Weekly · ${x.name}`, x)).join('') + (stale ? `<div class="uat">As of ${esc(fmtShort(u.at))}</div>` : '')
    : '<div class="utitle">Plan usage unavailable</div>') + contextCardHTML(ctx);
  ring.setAttribute('aria-label', 'View usage limits');
  ring.title = [u ? `Plan ${pct(f)}` : 'Plan usage unavailable', ctx && !ctx.compacted && `Context ${pct(ctx.used / ctx.window)}`].filter(Boolean).join(' · ');
}
// Context card: the latest reply's input against the model's window, and room left before Claude Code compacts.
function contextCardHTML(ctx) {
  if (!ctx) return '';
  if (ctx.compacted) return `<div class="ctxCard"><div class="urow"><span>Context</span><b>Compacted</b></div><div class="ctxFoot"><span>The new size shows after Claude's next reply.</span></div><button type="button" class="linkish ctxLink" data-memory>View memory files</button></div>`;
  const left = ctx.compact_at - ctx.used;
  const part = (label, n) => `<div class="crow"><span>${esc(label)}</span><b>${fmtTokens(n)}</b></div>`;
  const busy = !!(state.pending && !state.pending.done) || state.byId?.get(state.chat?.session_id)?.live?.status === 'busy';
  return `<div class="ctxCard">
    <div class="urow"><span>Context</span><b>${fmtTokens(ctx.used)} / ${fmtTokens(ctx.window)}</b></div>
    <div class="ubar ctx"><i style="width:${Math.min(100, (ctx.used / ctx.window) * 100).toFixed(1)}%"></i></div>
    ${ctx.base ? part('System prompt, tools and memory', ctx.base) + part('Everything else', ctx.used - ctx.base) : ''}
    <div class="ctxFoot"><span>${left > 20000 ? `${fmtTokens(left)} until auto-compact` : 'Auto-compacts soon'}</span>
      <button type="button" class="btn small" data-compact ${busy ? 'disabled title="Wait for Claude to finish"' : ''}>Compact</button></div>
    <button type="button" class="linkish ctxLink" data-memory>View memory files</button>
  </div>`;
}
// Opens on click (stays open) or while hovering the ring.
state.usageOpen = null; // 'click' | 'hover' | null
let usageHideTimer = 0;
function showUsage(how) {
  clearTimeout(usageHideTimer);
  if (state.usageOpen === 'click' && how === 'hover') return;
  state.usageOpen = how;
  renderUsage();
  $('#usagePop').classList.remove('hidden');
  $('#usageRing').setAttribute('aria-expanded', 'true');
}
function hideUsage() { state.usageOpen = null; $('#usagePop').classList.add('hidden'); $('#usageRing').setAttribute('aria-expanded', 'false'); }
$('#usageRing').addEventListener('mouseenter', () => { if (!coarse) showUsage('hover'); });
for (const el of ['#usageRing', '#usagePop']) $(el).addEventListener('mouseleave', () => { if (state.usageOpen === 'hover') usageHideTimer = setTimeout(hideUsage, 250); });
$('#usagePop').addEventListener('mouseenter', () => clearTimeout(usageHideTimer));
$('#usageRing').addEventListener('click', (e) => { e.stopPropagation(); if (state.usageOpen === 'click') hideUsage(); else { showUsage('click'); refreshUsage(); } });
document.addEventListener('click', (e) => { if (state.usageOpen && !e.target.closest('#usagePop, #usageRing')) hideUsage(); });
$('#usagePop').addEventListener('click', (e) => {
  if (e.target.closest('[data-memory]')) { hideUsage(); if (state.chat && !state.newChat) cmdMemory(); return; }
  if (!e.target.closest('[data-compact]')) return;
  // Compact goes through the normal send path, like typing /compact.
  hideUsage();
  $('#reply').value = '/compact'; autoGrow($('#reply')); updateSendButton();
  $('#replyBar').requestSubmit();
});
async function refreshUsage(wait) { try { renderUsage(await api('/api/usage' + (wait ? '?wait=1' : ''))); } catch { /* offline */ } if (state.usageOpen) $('#usagePop').classList.remove('hidden'); }
$('#usageRing').addEventListener('mouseenter', () => refreshUsage());
setInterval(() => { if (document.visibilityState === 'visible') refreshUsage(); }, 60000);
refreshUsage();

// ---------------- editing a past message (like Claude Code's edit / rewind) ----------------
// Edit puts the message back in the box. Sending it continues the chat from just
// before that message, with the new text, as a new branch chat (the original stays as
// it was; editing in place would fight the desktop app, which keeps its own copy of
// where the chat ends). Optionally the files Claude changed are put back first.
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-edit]');
  if (!b || !state.chat) return;
  const e = state.chat.entries[Number(b.dataset.edit)];
  if (!e?.uuid) return;
  beginFork(e);
  b.closest('.entry')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
});
// why 'precompact': Edit or Rewind on a message from before a compaction, which Claude Code
// can't rewind this chat to. Sending makes a new chat from just before it instead.
function beginFork(e, why) {
  if (state.pending && !state.pending.done) return replyNotice('Wait for the running reply to finish (or stop it) before editing an earlier message.');
  if (state.rewind) endRewind(true);
  state.editing = { sid: state.chat.session_id, uuid: e.uuid, i: e.i, precompact: !!e.precompact };
  const bar = $('#editBar');
  bar.innerHTML = (why === 'precompact'
    ? `<b>This message is from before the session was compacted.</b> This chat can't be rewound that far back, so sending starts a new chat from just before it, with the full history up to there${forkDesktopNote()}. This chat stays as it is.`
    : `<b>Forking from this message.</b> Sending starts a new branch chat from just before it${forkDesktopNote()}; this chat stays as it was.`) +
    `<label class="editFiles"><input type="checkbox" id="editRestore"> Also put files back the way they were at this message</label>
    <button type="button" class="linkish" id="editCancel">Cancel</button>`;
  bar.classList.remove('hidden');
  $('#editCancel').onclick = cancelEdit;
  document.querySelectorAll('#transcript .entry').forEach((el) => {
    const k = Number((el.id.match(/^e(\d+)/) || [])[1]);
    el.classList.toggle('afterEdit', Number.isFinite(k) && k >= e.i);
  });
  $('#reply').value = ownText(e);
  autoGrow($('#reply')); updateSendButton(); setReplyPlaceholder();
  $('#reply').focus();
}
function cancelEdit() {
  state.editing = null;
  $('#editBar').classList.add('hidden');
  document.querySelectorAll('#transcript .afterEdit').forEach((el) => el.classList.remove('afterEdit'));
  $('#reply').value = ''; autoGrow($('#reply')); updateSendButton();
}
async function startEdit(text) {
  const ed = state.editing;
  if (ed.whole) return startForkSession(text); // Fork from the sidebar menu: the whole chat
  if (uploading('reply')) return replyNotice('Wait for the attachments to finish uploading.');
  if (!text && !readyFiles('reply').length) return;
  const restore = !!$('#editRestore')?.checked;
  let conv;
  try { conv = await api('/api/edit', { method: 'POST', body: JSON.stringify({ session_id: ed.sid, message_uuid: ed.uuid, restore_files: restore }) }); }
  catch (err) { return replyNotice(`Could not start the edit: ${esc(err.message)}`); }
  const from = state.chat;
  const sid = conv.sessionId;
  const opts = state.chatOpts.get(from.session_id);
  if (opts) state.chatOpts.set(sid, opts);
  saveChatSettings(sid);
  cancelEdit();
  // The branch keeps the conversation up to the edited message, as Claude Code loads it: from the
  // last compaction before it, without what an edit or rewind took out. Shown until its own copy syncs.
  let b = ed.i - 1;
  while (b > 0 && !(from.entries[b].role === 'summary' && from.entries[b].compact && !from.entries[b].dead)) b--;
  const kept = from.entries.slice(Math.max(0, b), ed.i).filter((x) => !x.dead).map((x, k) => ({ ...x, i: k, uuid: undefined, parent: undefined }));
  const now = new Date().toISOString();
  state.chat = { _key: sid + '|', _new: true, session_id: sid, title: from.title || 'Chat', cwd: from.cwd, project: from.project, created: now, updated: now, entries: kept, subagents: [], earlier: [], settings: from.settings || {} };
  location.hash = `#/chat/${sid}`;
  renderHeader();
  $('#transcript').innerHTML = '';
  state.first = state.rendered = 0;
  renderMore(kept.length);
  if (restore) replyNotice('Putting files back the way they were at that message, then sending…');
  return sendInline(conv, sid, text, {});
}

// ---------------- Edit / Rewind / Retry / Copy (like Claude Code) ----------------
// Edit and Rewind change this chat itself: your next message continues from before the
// chosen message, replacing it and everything after it. Fork (above) makes a new chat.
// Rewind can also put back the files Claude changed (Claude Code's checkpoints).
state.rewind = null; // { sid, i, at, uuid, files, kind }
function beginRewind(e, kind, files) {
  if (state.pending && !state.pending.done) return replyNotice('Wait for the running reply to finish (or stop it) first.');
  if (state.editing) cancelEdit();
  state.rewind = { sid: state.chat.session_id, i: e.i, at: e.parent, uuid: e.uuid, files: !!files, kind };
  document.querySelectorAll('#transcript .entry').forEach((el) => {
    const k = Number((el.id.match(/^e(\d+)/) || [])[1]);
    el.classList.toggle('afterEdit', Number.isFinite(k) && k >= e.i);
  });
  const bar = $('#editBar');
  bar.innerHTML = kind === 'edit'
    ? `<b>Editing your message.</b> Sending replaces it, and everything after it, in this chat.
       <button type="button" class="linkish" data-rewind-cancel>Cancel</button>`
    : `<b>Rewound to before this message.</b> Your next message continues from here and replaces what's dimmed.
       <button type="button" class="linkish" data-rewind-files-too title="Put the files Claude changed back the way they were at this message (can't be undone)">Put files back too</button>
       <button type="button" class="linkish" data-rewind-cancel>Undo</button>`;
  bar.insertAdjacentHTML('beforeend', `<button type="button" class="noticeX" data-rewind-cancel aria-label="Close" title="Close (${kind === 'edit' ? 'stop editing' : 'undo the rewind'})"><svg><use href="#i-close"/></svg></button>`);
  bar.classList.add('closable');
  bar.classList.remove('hidden');
  $('#reply').value = ownText(e); autoGrow($('#reply')); updateSendButton(); setReplyPlaceholder();
  $('#reply').focus();
}
function endRewind(keepText) {
  state.rewind = null;
  $('#editBar').classList.add('hidden');
  document.querySelectorAll('#transcript .afterEdit').forEach((el) => el.classList.remove('afterEdit'));
  if (!keepText) { $('#reply').value = ''; autoGrow($('#reply')); updateSendButton(); }
}
async function rewindFiles(e, quiet) {
  if (!quiet) replyNotice('Putting files back the way they were at that message…');
  try {
    const res = await api('/api/rewind-files', { method: 'POST', body: JSON.stringify({ session_id: state.chat.session_id, message_uuid: e.uuid }) });
    $('#replyNotice').classList.add('hidden');
    return res || true;
  } catch (err) {
    if (quiet) { $('#replyNotice').classList.add('hidden'); return false; } // nothing to put back (no checkpoint): just the conversation
    replyNotice(`<b>Files not put back.</b> ${esc(err.message)}${/not enabled|no file checkpoint/i.test(err.message) ? ' That message has no file checkpoint (replies ChatLens ran before Dec 18 kept none).' : ''}`, true);
    return false;
  }
}
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('[data-msg-edit], [data-msg-rewind], [data-copy], [data-retry], [data-rewind-cancel], [data-rewind-files-too], [data-undo-files]');
  if (!t) return;
  const chat = state.chat; if (!chat) return;
  if (t.dataset.rewindCancel !== undefined) {
    const undo = state.rewind?.undo;
    endRewind(false);
    if (undo) undoFileRestore(undo);
    return;
  }
  if (t.dataset.undoFiles !== undefined) {
    const undo = state.rewind?.undo;
    if (undo && await undoFileRestore(undo)) { state.rewind.undo = null; t.parentElement.querySelector('.filesDone')?.remove(); t.replaceWith(document.createTextNode('Files back as they were.')); }
    return;
  }
  if (t.dataset.rewindFilesToo !== undefined) {
    const rw = state.rewind, re = rw && chat.entries[rw.i];
    const r = re && await rewindFiles(re);
    if (r) {
      if (r.undo) {
        if (!state.rewind) return undoFileRestore(r.undo.token); // the rewind was undone meanwhile
        state.rewind.undo = r.undo.token;
        t.insertAdjacentHTML('afterend', `<span class="filesDone">${r.undo.count} file${r.undo.count === 1 ? '' : 's'} put back.</span> <button type="button" class="linkish" data-undo-files title="Put those files back the way they were before">Undo files</button>`);
        t.remove();
      } else t.replaceWith(document.createTextNode('No files needed changing.'));
    }
    return;
  }
  const e = chat.entries[Number(t.dataset.msgEdit ?? t.dataset.msgRewind ?? t.dataset.copy ?? t.dataset.retry)];
  if (!e) return;
  if (t.dataset.copy !== undefined) {
    try { await navigator.clipboard.writeText(ownText(e)); t.dataset.copyTip ||= t.title; t.classList.add('copied'); t.title = 'Copied'; setTimeout(() => { t.classList.remove('copied'); t.title = t.dataset.copyTip || 'Copy'; }, 1500); } catch { replyNotice('The browser blocked copying.'); }
    return;
  }
  // From before a compaction this chat can't be rewound there: a new chat from that point instead.
  if (e.precompact && (t.dataset.msgEdit !== undefined || t.dataset.msgRewind !== undefined)) return beginFork(e, 'precompact');
  if (t.dataset.msgEdit !== undefined) return beginRewind(e, 'edit', false);
  if (t.dataset.msgRewind !== undefined) return beginRewind(e, 'rewind', false);
  if (t.dataset.retry !== undefined) {
    // your last message before this reply, sent again from just before it
    const u = [...chat.entries].slice(0, e.i).reverse().find((x) => x.role === 'user' && !x.meta && !x.dead && x.uuid);
    if (!u?.parent) return replyNotice('There is no earlier message to retry from.');
    if (state.pending && !state.pending.done) return replyNotice('Wait for the running reply to finish (or stop it) first.');
    if (ownText(u) !== (u.text || '')) return replyNotice('Retry can’t send a video again. Edit that message and attach the video once more.');
    return continueInline(chat.session_id, u.text || '', { rewind: { sid: chat.session_id, i: u.i, at: u.parent, uuid: u.uuid } });
  }
});
// Retry only on the newest reply (like the desktop app)
function markLastReply() {
  document.querySelectorAll('#transcript .retryBtn').forEach((b) => b.classList.add('hidden'));
  const last = [...document.querySelectorAll('#transcript .entry.assistant:not(.hidden) .retryBtn')].pop();
  if (last) last.classList.remove('hidden');
}
new MutationObserver(() => markLastReply()).observe($('#transcript'), { childList: true });

// ---------------- the / menu (Claude Code's commands and your skills) ----------------
const CMD_HELP = { 'add-dir': 'Add a folder Claude may work in', agents: 'Manage custom agents', hooks: 'Show the configured hooks', mcp: 'Show the MCP servers', permissions: 'Show the permission rules', 'release-notes': 'What changed in Claude Code', export: 'Export the conversation', compact: 'Summarize the conversation to free up context', clear: 'Start the conversation over', context: 'Show how full the context window is', cost: 'Show usage for this session', usage: 'Show plan usage limits', model: 'Show or change the model', init: 'Write a CLAUDE.md for this project', review: 'Review a pull request', 'security-review': 'Review the pending changes for security issues', rename: 'Rename this chat', recap: 'Recap the session', insights: 'Insights about your sessions', effort: 'Show or change effort', doctor: 'Check the Claude Code install', 'code-review': 'Review the current diff for bugs', simplify: 'Clean up the changed code', schedule: 'Schedule a cloud agent', loop: 'Run something on an interval', goal: 'Set a goal for the session', autocompact: 'Auto-compact settings' };
function slashItems() {
  const v = $('#reply').value;
  if (!v.startsWith('/') || /\s/.test(v) || !state.chat) return [];
  state.commands = state.commands || [];
  const q = v.slice(1).toLowerCase();
  // Commands first, then skills (as the desktop app's menu sections), best matches first in each.
  return [...new Set([...LOCAL_CMDS, ...state.commands])].filter((c) => c.toLowerCase().includes(q))
    .sort((a, b) => (isSkill(a) - isSkill(b)) || (b.toLowerCase().startsWith(q) - a.toLowerCase().startsWith(q)) || a.localeCompare(b)).slice(0, 40);
}
// Claude Code's own commands; everything else in its list is a skill or a plugin's command.
const BUILTIN_CMDS = new Set(['add-dir', 'advisor', 'agents', 'autocompact', 'bashes', 'clear', 'compact', 'config', 'context', 'cost', 'doctor', 'effort', 'export', 'fast', 'goal', 'hooks', 'ide', 'init', 'insights', 'mcp', 'model', 'permissions', 'plan', 'pr-comments', 'recap', 'release-notes', 'rename', 'resume', 'review', 'security-review', 'statusline', 'usage']);
const isSkill = (c) => !(BUILTIN_CMDS.has(c) || LOCAL_CMDS.includes(c));
let slashSel = 0;
function drawSlash() {
  let m = $('#slashMenu');
  const items = slashItems();
  if (!items.length) { m?.remove(); return; }
  if (!m) { m = document.createElement('div'); m.id = 'slashMenu'; m.className = 'slashMenu'; $('#replyBar .composerBox').before(m); }
  slashSel = Math.min(slashSel, items.length - 1);
  m.innerHTML = items.map((c, k) => (k === 0 || isSkill(c) !== isSkill(items[k - 1]) ? `<div class="slashHead">${isSkill(c) ? 'Skills' : 'Commands'}</div>` : '')
    + `<button type="button" class="${k === slashSel ? 'on' : ''}" data-cmd="${esc(c)}"><b>/${esc(c)}</b><span>${esc(CMD_HELP[c] || '')}</span></button>`).join('');
  m.querySelector('button.on')?.scrollIntoView({ block: 'nearest' });
}
function pickSlash(c) { $('#reply').value = '/' + c + ' '; $('#slashMenu')?.remove(); autoGrow($('#reply')); updateSendButton(); $('#reply').focus(); }
$('#reply').addEventListener('input', () => { slashSel = 0; drawSlash(); });
$('#reply').addEventListener('keydown', (ev) => {
  const items = $('#slashMenu') ? slashItems() : [];
  if (!items.length) return;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); slashSel = (slashSel + (ev.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; drawSlash(); }
  else if ((ev.key === 'Enter' && !ev.shiftKey) || ev.key === 'Tab') { ev.preventDefault(); ev.stopImmediatePropagation(); pickSlash(items[slashSel]); }
  else if (ev.key === 'Escape') { $('#slashMenu')?.remove(); }
}, true);
document.addEventListener('click', (ev) => { const b = ev.target.closest('#slashMenu [data-cmd]'); if (b) pickSlash(b.dataset.cmd); });
(async () => { try { const s = await api('/api/status'); state.commands = s.commands || []; } catch { state.commands = []; } })();

// "2 days ago", like the desktop app's message row
// Always relative and in sentence case, like the app: "Just now", "12 minutes ago", "Yesterday".
const relTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function agoText(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'Just now';
  const [n, unit] = s < 3600 ? [s / 60, 'minute'] : s < 86400 ? [s / 3600, 'hour'] : s < 7 * 86400 ? [s / 86400, 'day']
    : s < 30 * 86400 ? [s / 604800, 'week'] : s < 365 * 86400 ? [s / 2592000, 'month'] : [s / 31536000, 'year'];
  const t = relTime.format(-Math.max(1, Math.round(n)), unit);
  return t.charAt(0).toUpperCase() + t.slice(1);
}
// "Resets at 4:20 AM" (today) or "Resets Sat 5:00 PM"; from a time or from /usage's "Dec 19, 4:20am"
function resetText(x) {
  let d = x.resetsAt ? new Date(x.resetsAt * 1000) : null;
  const m = !d && /^([A-Z][a-z]{2}) (\d{1,2}),(?: (\d{4}),)? (\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(x.resetsLabel || ''); // "Dec 31, 2:30pm", "Jan 2, 2027, 5pm"
  if (m) {
    const now = new Date();
    d = new Date(`${m[1]} ${m[2]} ${m[3] || now.getFullYear()} ${m[4]}:${m[5] || '00'} ${m[6]}`);
    if (!m[3] && d - now < -180 * 86400e3) d.setFullYear(now.getFullYear() + 1);
  }
  if (!d || isNaN(d)) return x.resetsLabel ? 'Resets ' + x.resetsLabel : '';
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `Resets at ${time}` : `Resets ${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
}

// ---------------- ChatLens's own / commands (Claude Code's interactive ones) ----------------
const LOCAL_CMDS = ['btw', 'help', 'memory', 'status', 'todos'];
Object.assign(CMD_HELP, { btw: 'Ask a quick side question; nothing is added to the chat', help: 'List the commands', memory: 'View and edit the CLAUDE.md and memory files', status: 'Version, model, account and folder', todos: "Show Claude's task list for this chat" });
function showCard(title, html) {
  const c = $('#cmdCard');
  c.innerHTML = `<div class="cmdHead"><b>${esc(title)}</b></div><div class="cmdBody">${html}</div><button type="button" class="noticeX" data-card-close aria-label="Close" title="Close"><svg><use href="#i-close"/></svg></button>`;
  c.classList.remove('hidden');
  return c;
}
document.addEventListener('click', (ev) => { if (ev.target.closest('[data-card-close]')) $('#cmdCard').classList.add('hidden'); });
function clearBox() { $('#reply').value = ''; autoGrow($('#reply')); updateSendButton(); $('#slashMenu')?.remove(); }
function localCommand(text) {
  const m = /^\/(btw|help|memory|status|todos)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return false;
  const arg = (m[2] || '').trim();
  if (m[1] === 'btw' && !arg) { replyNotice('Type your question after <b>/btw</b>, like <code>/btw what does this function do?</code>', true); return true; }
  clearBox();
  ({ btw: () => cmdBtw(arg), help: cmdHelp, memory: cmdMemory, status: cmdStatus, todos: cmdTodos })[m[1]]();
  return true;
}
function cmdHelp() {
  const all = [...new Set([...LOCAL_CMDS, ...(state.commands || [])])].sort();
  const builtIn = all.filter((c) => !c.includes(':')), skills = all.filter((c) => c.includes(':'));
  const row = (c) => `<div class="cmdRow"><button type="button" class="linkish" data-cmd="${esc(c)}">/${esc(c)}</button><span>${esc(CMD_HELP[c] || (c.includes(':') ? 'Skill' : ''))}</span></div>`;
  showCard('Commands', builtIn.map(row).join('') + (skills.length ? '<div class="cmdSub">Skills</div>' + skills.map(row).join('') : '') + '<div class="cmdNote">Type / in the box to pick one. Edit, Rewind and Fork are the buttons under your messages.</div>');
}
async function cmdStatus() {
  const chat = state.chat;
  showCard('Status', '<div class="cmdNote">Loading…</div>');
  let env = {};
  try { env = (await api(`/api/chat/${chat.session_id}/details`)).env || {}; } catch { /* show what we have */ }
  let u = null; try { u = await api('/api/usage'); } catch { /* offline */ }
  const sel = (id) => $(id)?.selectedOptions?.[0]?.textContent || '';
  const rows = [
    ['Claude Code', env.version ? 'v' + env.version : 'unknown'],
    ['Plan', u?.plan || ''],
    ['Model', sel('#replyModel')], ['Effort', sel('#replyEffort')], ['Permissions', sel('#replyPerm')],
    ['Folder', env.cwd || chat.cwd || ''], ['Branch', env.branch || ''], ['PC', env.pc || ''],
    ['Usage', u?.five_hour ? `5-hour ${Math.round(u.five_hour.utilization * 100)}% · weekly ${Math.round((u.seven_day?.utilization || 0) * 100)}%` : ''],
    ['Session', chat.session_id],
  ].filter((r) => r[1]);
  showCard('Status', '<table class="cmdTable">' + rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('') + '</table>');
}
// Claude's latest task list in this chat, finished or not.
function cmdTodos() {
  const ents = state.chat.entries || [];
  let items = null;
  for (const e of ents) for (const t of e.tools || []) {
    if (!isPlanTool(t)) continue;
    let p; try { p = JSON.parse(t.input); } catch { continue; }
    if (p.items || p.todos) items = (p.items || p.todos).map((x) => ({ text: x.content || x.activeForm || '', status: x.status }));
    if (!items) continue;
    if (p.advance) {
      const cur = items.findIndex((x) => x.status === 'in_progress'); if (cur >= 0) items[cur].status = 'completed';
      const next = items.findIndex((x) => x.status === 'pending'); if (next >= 0) items[next].status = 'in_progress';
    }
    for (const n of p.done || []) if (items[n - 1]) items[n - 1].status = 'completed';
    if (p.start && items[p.start - 1]) items[p.start - 1].status = 'in_progress';
  }
  showCard('Task list', items?.length ? `<div class="planCard">${items.map((x) => `<div class="step ${x.status}"><i></i><span>${esc(x.text)}</span></div>`).join('')}</div>` : '<div class="cmdNote">Claude hasn\'t made a task list in this chat.</div>');
}
async function cmdBtw(question) {
  const sid = state.chat.session_id;
  const c = showCard('Side question', `<div class="btwQ">${esc(question)}</div><div class="cmdNote">Asking…</div>`);
  try {
    const r = await api(`/api/chat/${sid}/btw`, { method: 'POST', body: JSON.stringify({ question, model: $('#replyModel').value }) });
    if (c.classList.contains('hidden') || state.chat?.session_id !== sid) return;
    showCard('Side question', `<div class="btwQ">${esc(question)}</div><div class="btwA">${md(r.text || '')}</div><div class="cmdNote">Not added to the chat.</div>`);
  } catch (err) {
    showCard('Side question', `<div class="btwQ">${esc(question)}</div><div class="cmdNote">Couldn't ask: ${esc(err.message)}</div>`);
  }
}
// base: which files (the open chat's folder, or a project's from its page)
async function cmdMemory(base = `/api/chat/${state.chat.session_id}/memory`) {
  showCard('Memory', '<div class="cmdNote">Reading the memory files on the PC…</div>');
  let files;
  try { files = (await api(base)).files || []; } catch (err) { return showCard('Memory', `<div class="cmdNote">Couldn't read them: ${esc(err.message)}</div>`); }
  const c = showCard('Memory', files.map((f, k) => `<div class="memFile"><div class="memHead"><b>${esc(f.label)}</b><span class="memPath">${esc(f.path)}</span><button type="button" class="linkish" data-mem-edit="${k}">${f.exists ? 'Edit' : 'Create'}</button></div>${f.exists ? `<pre class="memText">${esc(f.text.length > 4000 ? f.text.slice(0, 4000) + '\n…' : f.text)}</pre>` : '<div class="cmdNote">Not created yet.</div>'}</div>`).join('') || '<div class="cmdNote">No memory files for this folder.</div>');
  c.querySelectorAll('[data-mem-edit]').forEach((b) => (b.onclick = () => {
    const f = files[Number(b.dataset.memEdit)];
    const box = b.closest('.memFile');
    box.querySelector('.memText, .cmdNote')?.remove();
    b.remove();
    box.insertAdjacentHTML('beforeend', `<textarea class="memEdit" spellcheck="false"></textarea><div class="memBtns"><button type="button" class="btn primary" data-mem-save>Save</button><button type="button" class="linkish" data-mem-cancel>Cancel</button><span class="memMsg"></span></div>`);
    const ta = box.querySelector('.memEdit'); ta.value = f.text; ta.focus();
    box.querySelector('[data-mem-cancel]').onclick = () => cmdMemory(base);
    box.querySelector('[data-mem-save]').onclick = async () => {
      const msg = box.querySelector('.memMsg'); msg.textContent = 'Saving…';
      try { await api(base, { method: 'PUT', body: JSON.stringify({ path: f.path, text: ta.value }) }); cmdMemory(base); }
      catch (err) { msg.textContent = 'Not saved: ' + err.message; }
    };
  }));
}
async function undoFileRestore(token) {
  try {
    const r = await api('/api/undo-files', { method: 'POST', body: JSON.stringify({ session_id: state.chat.session_id, token }) });
    replyNotice('<b>Files back as they were</b> before you put them back. ' + esc(r.detail || ''), true);
    return true;
  } catch (err) { replyNotice('<b>Couldn\'t undo the files.</b> ' + esc(err.message), true); return false; }
}
document.addEventListener('click', (ev) => { const b = ev.target.closest('#cmdCard [data-cmd]'); if (b) { $('#cmdCard').classList.add('hidden'); pickSlash(b.dataset.cmd); } });

// ---------------- notifications (like the desktop app's) ----------------
// For chats you aren't looking at: a reply finished, or Claude needs you (a question or a
// permission request), in replies sent from here or running in the desktop app. Badge: a count
// in the tab title. Banners: the browser's notifications, once switched on in Settings (only
// then does the browser ask for permission).
const NOTIFY_DEFAULT = { permission: 'banner', question: 'banner', idle: 'banner' };
const notifyLevel = (kind) => ({ ...NOTIFY_DEFAULT, ...ls.get('notifyLevels', {}) })[kind];
const notifyWanted = () => Object.keys(NOTIFY_DEFAULT).some((k) => notifyLevel(k) !== 'off');
const canBanner = () => 'Notification' in window && Notification.permission === 'granted' && ls.get('notifyBanners', false);
state.unseen = new Set(); // chats with a finished reply you haven't opened since
state.needsYou = new Map(); // chat -> 'question' | 'permission'
const notified = new Map(); // what was announced -> when (a reply from here is seen twice: its stream and its live status)
const endedOnQuestion = new Map(); // chat -> when a reply from here ended on a question
// Like the app: nothing for the chat that's on screen with the window focused.
const lookingAt = (sid) => document.visibilityState === 'visible' && document.hasFocus() && !state.newChat && state.chat?.session_id === sid;
const openNotes = new Map(); // chat -> banners still showing (closed once you look at the chat)
function drawBadge() {
  const n = new Set([...state.unseen, ...state.needsYou.keys()]).size;
  document.title = n ? `(${n}) ChatLens` : 'ChatLens';
}
function notify(kind, sid, body, key = sid) {
  const level = notifyLevel(kind);
  if (!sid || !level || level === 'off' || lookingAt(sid)) return;
  const k = `${kind}:${key}`;
  if (Date.now() - (notified.get(k) || 0) < 60e3) return;
  notified.set(k, Date.now());
  if (kind === 'idle') state.unseen.add(sid); else state.needsYou.set(sid, kind);
  drawBadge(); renderList();
  // With phone and app notifications on for this device, ChatLens sends the banner itself.
  if (level !== 'banner' || !canBanner() || pushOn()) return;
  // Like the app: the chat's title (a permission request: "<project> · <chat title>"), and what happened.
  const li = state.byId?.get(sid);
  const chatName = li?.title || (state.chat?.session_id === sid ? state.chat.title : '');
  const title = kind === 'permission' ? [li && folderLabel(li), chatName].filter(Boolean).join(' · ') : chatName;
  try {
    // A newer notice for the same chat replaces the older one (same tag); a finished task arrives quietly.
    const n = new Notification(title || 'Claude Code', { body, tag: kind === 'idle' ? `chatlens-idle-${sid}` : `chatlens-${kind}-${key}`, silent: kind === 'idle' || ls.get('notifySound', 'system') === 'none' });
    n.onclick = () => { window.focus(); n.close(); location.hash = `#/chat/${sid}`; };
    openNotes.set(sid, [...(openNotes.get(sid) || []), n].slice(-5));
  } catch { /* this browser only shows notifications from a service worker */ }
}
// Opening a chat (with the tab in view) clears its badge.
function markSeen(sid) {
  if (!sid || document.visibilityState !== 'visible') return;
  const had = state.unseen.delete(sid);
  closeNotes(sid);
  if (state.needsYou.delete(sid) || had) { drawBadge(); renderList(); }
}
function closeNotes(sid) {
  for (const n of openNotes.get(sid) || []) n.close?.();
  openNotes.delete(sid);
  // and the phone/app notification ChatLens sent for it
  swReady()?.then((r) => r?.getNotifications({ tag: `chat-${sid}` })).then((ns) => ns?.forEach((n) => n.close())).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (!state.newChat) markSeen(state.chat?.session_id); });

// ---------------- phone and app notifications (service worker + Web Push) ----------------
// The service worker shows the notifications ChatLens's server sends (with ChatLens closed too) and
// brings this window forward on a tap. Settings → Notifications turns them on per device.
// updateViaCache none: the browser checks /sw.js itself on every load, so a deploy's new one takes over at once.
function swReady() {
  if (!('serviceWorker' in navigator)) return null;
  return (swReady.p ||= navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => null));
}
swReady();
function pushOn() { return !!ls.get('pushDevice', null) && 'Notification' in window && Notification.permission === 'granted'; }
// A tapped notification opens its chat here.
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type !== 'chatlens-open' || !/^[\w-]+$/.test(e.data.sessionId || '')) return;
  if (mqPhone.matches) document.body.dataset.view = 'chat';
  if (location.hash === `#/chat/${e.data.sessionId}`) route(); else location.hash = `#/chat/${e.data.sessionId}`;
});
// Tell the server which chat this page has on screen, so nothing is sent for it while you look.
const pageId = Math.random().toString(36).slice(2) + Date.now().toString(36);
let beatKey = '', beatAt = 0;
function heartbeat() {
  const active = document.visibilityState === 'visible' && document.hasFocus();
  const chat = active && !state.newChat ? state.chat?.session_id || null : null;
  const key = `${active}|${chat}`;
  if (key === beatKey && (!active || Date.now() - beatAt < 15e3)) return;
  beatKey = key; beatAt = Date.now();
  fetch('/api/push/seen', { method: 'POST', keepalive: true, headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ page: pageId, chat, active, device: ls.get('pushDevice', null) }) }).catch(() => { beatKey = ''; });
}
for (const ev of ['focus', 'blur']) window.addEventListener(ev, () => setTimeout(heartbeat, 50));
document.addEventListener('visibilitychange', () => setTimeout(heartbeat, 50));
window.addEventListener('hashchange', () => setTimeout(heartbeat, 400));
setInterval(heartbeat, 5000);
// Keep this device's sign-up current (a browser can renew its push address); removed from another
// device's Settings, or blocked in the browser, it's off here too.
async function syncPush() {
  const id = ls.get('pushDevice', null);
  if (!id || !window.PushManager) return;
  try {
    const [sub, { devices }] = await Promise.all([swReady().then((r) => r?.pushManager.getSubscription()), api('/api/push/devices')]);
    const mine = devices.find((d) => d.id === id);
    if (!mine || !sub || Notification.permission !== 'granted') {
      ls.set('pushDevice', null);
      sub?.unsubscribe().catch(() => {});
      if (mine) api(`/api/push/devices/${id}`, { method: 'DELETE' }).catch(() => {});
      return;
    }
    const d = await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON(), label: mine.label }) });
    if (d.id !== id) { ls.set('pushDevice', d.id); api(`/api/push/devices/${id}`, { method: 'DELETE' }).catch(() => {}); }
  } catch { /* offline: try next load */ }
}
setTimeout(syncPush, 3000);

const firstQuestion = (input) => { try { return (typeof input === 'string' ? JSON.parse(input) : input)?.questions?.[0]?.question || ''; } catch { return ''; } };
// A reply sent from ChatLens ended (not relayed: the desktop app's own reply is noticed through its live status).
function turnFinished(p) {
  const r = p.reply;
  if (r.relay?.ok || r.error === 'Stopped.') return;
  const ask = r.tools.find((t) => t.name === 'AskUserQuestion');
  if (ask) { endedOnQuestion.set(p.sessionId, Date.now()); return notify('question', p.sessionId, firstQuestion(ask.input) || 'Claude is asking you a question', ask.id); }
  if (!r.error && typeof projTurnDone === 'function') projTurnDone(p.sessionId);
  notify('idle', p.sessionId, r.error ? `Claude hit an error: ${String(r.error).slice(0, 180)}` : 'Claude finished a task');
}
// "Allow Claude to run npm test?", in the desktop app's words.
const PERM_VERB = { Bash: 'run', PowerShell: 'run', Read: 'read', Write: 'write', Edit: 'edit', NotebookEdit: 'edit', Glob: 'search', Grep: 'search', Task: 'run task', WebFetch: 'fetch', WebSearch: 'search' };
function permissionText(tool, input = {}, what = '') {
  const detail = String(what || input.command || input.file_path || input.path || input.pattern || input.url || input.query || input.description || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (PERM_VERB[tool]) return `Allow Claude to ${PERM_VERB[tool]}${detail ? ' ' + detail : ''}?`;
  return `Allow Claude to use ${tool ? toolName(tool) : 'a tool'}${detail ? ': ' + detail : ''}?`;
}
function permissionAsked(sid, d = {}) {
  const tool = d.tool_name || d.toolName || d.tool || d.name || '';
  let input = d.input || d.tool_input || {};
  if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = {}; } }
  notify('permission', sid, permissionText(tool, input, d.description), d.request_id || d.requestId || d.id || tool + JSON.stringify(input).slice(0, 100));
}
// Claude Code says what an open prompt waits for, e.g. "approve Bash: npm test" or "input needed".
function waitingNotice(sid, what) {
  const m = /^approve ([A-Z]\w*|mcp__\S+?)(?::\s*([\s\S]*))?$/.exec(what || '');
  if (m) return notify('permission', sid, permissionText(m[1], {}, m[2]), what);
  if (/^approve /.test(what || '')) return notify('permission', sid, `Claude is waiting for you to ${what}.`, what);
  notify('question', sid, 'Claude needs your input', what || 'waiting');
}
// Live status of running chats (from the chat list, or the lighter poll while the tab is hidden):
// a chat that was working and now isn't has finished; a new question or prompt needs you.
function noticeLive(live) {
  const prev = state.liveSeen;
  state.liveSeen = live;
  if (!prev) return; // first look: nothing has changed yet
  let cleared = false;
  for (const [sid, l] of live) {
    const was = prev.get(sid);
    if (l.asking && l.asking.id !== was?.asking?.id) notify('question', sid, l.asking.text || 'Claude is asking you a question', l.asking.id);
    if (l.status === 'waiting' && (was?.status !== 'waiting' || was.waiting_for !== l.waiting_for)) waitingNotice(sid, l.waiting_for);
    if (!l.asking && l.status !== 'waiting' && (was?.asking || was?.status === 'waiting') && state.needsYou.delete(sid)) { cleared = true; closeNotes(sid); } // answered
  }
  for (const [sid, was] of prev) {
    const l = live.get(sid);
    if (!(was.status === 'busy' || was.status === 'waiting') || (l && l.status !== 'idle') || l?.asking) continue;
    // It stopped on an open question (or a reply from here just ended on one): that was the announcement.
    if (was.asking || Date.now() - (endedOnQuestion.get(sid) || 0) < 60e3) continue;
    if (state.needsYou.delete(sid)) cleared = true;
    notify('idle', sid, 'Claude finished a task');
  }
  if (cleared) { drawBadge(); renderList(); }
}
async function pollLive() {
  try {
    const r = await api('/api/live?brief=1');
    noticeLive(new Map(r.sessions.map((x) => [x.session_id, x])));
  } catch { /* offline */ }
}

// Settings → Notifications
function drawNotifySettings() {
  document.querySelectorAll('[data-notify]').forEach((s) => { s.value = notifyLevel(s.dataset.notify); });
  $('#notifySound').value = ls.get('notifySound', 'system');
  const ok = 'Notification' in window;
  $('#notifyBanners').disabled = !ok;
  $('#notifyBanners').checked = canBanner();
  $('#notifyPermMsg').textContent = !ok ? "This browser can't show notifications from web pages (on a phone, add ChatLens to the home screen first)."
    : Notification.permission === 'denied' ? 'The browser is blocking notifications from ChatLens. Allow them in its site settings (left of the address bar), then switch this on.'
    : ls.get('notifyBanners', false) && Notification.permission !== 'granted' ? 'Switch this on again to let the browser show them.' : '';
}
$('#notifyBanners').addEventListener('change', async (e) => {
  if (!e.target.checked) { ls.set('notifyBanners', false); return drawNotifySettings(); }
  let perm = Notification.permission;
  if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; } }
  ls.set('notifyBanners', perm === 'granted');
  drawNotifySettings();
});
document.querySelectorAll('[data-notify]').forEach((s) => s.addEventListener('change', () => {
  ls.set('notifyLevels', { ...ls.get('notifyLevels', {}), [s.dataset.notify]: s.value });
  if (s.value === 'off') {
    if (s.dataset.notify === 'idle') state.unseen.clear();
    else for (const [sid, k] of state.needsYou) if (k === s.dataset.notify) state.needsYou.delete(sid);
    drawBadge(); renderList();
  }
}));
$('#notifySound').addEventListener('change', (e) => ls.set('notifySound', e.target.value));
document.querySelectorAll('.openSettings').forEach((b) => b.addEventListener('click', drawNotifySettings));
drawNotifySettings();

// ---------------- @-mentions: files in the chat's folder ----------------
// Like Claude Code: type @ and pick a file or folder; the message gets @path (relative to the
// chat's folder) and Claude reads it. The list comes from the chat's PC: git's files when the
// folder is a repo (new files too, not ignored ones), else the folder itself.
const mention = { items: [], sel: 0, q: null, src: null, timer: 0, seq: 0, cache: new Map(), dismissed: null };
function mentionAt() {
  const ta = $('#reply');
  if (ta.selectionStart !== ta.selectionEnd) return null;
  const before = ta.value.slice(0, ta.selectionStart);
  const m = /(^|\s)@("?)([^\s"]*)$/.exec(before);
  return m ? { start: before.length - m[3].length - m[2].length - 1, q: m[3] } : null;
}
// Which folder to list: the open chat's, or the one picked for a new chat.
function mentionSource() {
  if (state.newChat) {
    const pr = state.newChat.project;
    if (pr) return `cwd=${encodeURIComponent(pr.folder)}&pc=${encodeURIComponent(pr.pc)}`;
    const sel = $('#ncFolder');
    if (!sel) return null;
    if (sel.value === 'other') { const cwd = $('#ncOther').value.trim(); return cwd ? `cwd=${encodeURIComponent(cwd)}&pc=${encodeURIComponent(curPc())}` : null; }
    try { const [pc, cwd] = JSON.parse(sel.value); return `cwd=${encodeURIComponent(cwd)}&pc=${encodeURIComponent(pc || '')}`; } catch { return null; }
  }
  const c = state.chat;
  if (!c || c.subagent) return null;
  if (state.byId?.has(c.session_id) && !c._new) return `session=${c.session_id}`;
  return c.cwd ? `cwd=${encodeURIComponent(c.cwd)}&pc=${encodeURIComponent(pcOf(c.session_id))}` : null;
}
function closeMention() { $('#mentionMenu')?.remove(); mention.q = null; clearTimeout(mention.timer); }
function mentionInput() {
  const at = mentionAt();
  const src = at && mentionSource();
  if (!at) mention.dismissed = null;
  if (!at || !src || mention.dismissed === at.start) return closeMention();
  if (mention.q === at.q && mention.src === src && $('#mentionMenu')) return;
  mention.q = at.q; mention.src = src; mention.sel = 0;
  const key = src + '|' + at.q.toLowerCase();
  if (mention.cache.has(key)) { mention.items = mention.cache.get(key); return drawMention(); }
  // Until the PC answers: what's already listed that still matches (never a stale pick), else "Searching".
  const still = Array.isArray(mention.items) ? mention.items.filter((f) => f.path.toLowerCase().includes(at.q.toLowerCase())) : [];
  mention.items = still.length ? still : null;
  drawMention();
  clearTimeout(mention.timer);
  mention.timer = setTimeout(async () => {
    const seq = ++mention.seq;
    let items;
    try { items = (await api(`/api/files?${src}&q=${encodeURIComponent(at.q)}`)).files; } catch (e) { items = { error: e.message }; }
    if (Array.isArray(items)) { mention.cache.set(key, items); if (mention.cache.size > 200) mention.cache.delete(mention.cache.keys().next().value); }
    if (seq !== mention.seq || mention.q !== at.q || mention.src !== src) return; // typed more meanwhile
    mention.items = items;
    drawMention();
  }, 150);
}
function drawMention() {
  let m = $('#mentionMenu');
  if (!m) {
    m = document.createElement('div');
    m.id = 'mentionMenu'; m.className = 'slashMenu mentionMenu'; m.setAttribute('role', 'listbox');
    m.addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the box
    $('#replyBar .composerBox').before(m);
  }
  const it = mention.items;
  if (!Array.isArray(it)) { m.innerHTML = `<div class="mmEmpty">${it?.error ? esc(it.error) : 'Searching files…'}</div>`; return; }
  if (!it.length) { m.innerHTML = '<div class="mmEmpty">No matching files.</div>'; return; }
  mention.sel = Math.min(mention.sel, it.length - 1);
  m.innerHTML = it.map((f, k) => {
    const name = baseName(f.path.replace(/\/$/, '')) + (f.dir ? '/' : '');
    return `<button type="button" role="option" class="${k === mention.sel ? 'on' : ''}" data-mention="${k}"><b>${esc(name)}</b><span>${esc(f.path.slice(0, f.path.length - name.length))}</span></button>`;
  }).join('');
  m.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}
// A folder stays open for its contents ("@src/" lists what's in src); a file ends with a space.
function pickMention(f) {
  const ta = $('#reply'), at = mentionAt();
  if (!at || !f) return closeMention();
  const quoted = /\s/.test(f.path);
  ta.setRangeText('@' + (quoted ? `"${f.path}"` : f.path) + (f.dir && !quoted ? '' : ' '), at.start, ta.selectionStart, 'end');
  autoGrow(ta); updateSendButton(); ta.focus();
  if (f.dir && !quoted) mentionInput(); else closeMention();
}
$('#reply').addEventListener('input', mentionInput);
$('#reply').addEventListener('click', mentionInput);
$('#reply').addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== $('#reply')) closeMention(); }, 150));
$('#reply').addEventListener('keydown', (ev) => {
  if (!$('#mentionMenu')) return;
  const it = Array.isArray(mention.items) ? mention.items : [];
  if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); mention.dismissed = mentionAt()?.start ?? null; closeMention(); return; }
  // Still searching: Enter waits for the list instead of sending the half-typed @name.
  if (mention.items === null && ((ev.key === 'Enter' && !ev.shiftKey) || ev.key === 'Tab')) { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
  if (!it.length) return;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); mention.sel = (mention.sel + (ev.key === 'ArrowDown' ? 1 : it.length - 1)) % it.length; drawMention(); }
  else if ((ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) || ev.key === 'Tab') { ev.preventDefault(); ev.stopImmediatePropagation(); pickMention(it[mention.sel]); }
}, true);
document.addEventListener('click', (ev) => { const b = ev.target.closest('#mentionMenu [data-mention]'); if (b) pickMention(mention.items?.[Number(b.dataset.mention)]); });
window.addEventListener('hashchange', closeMention);
// ================= transcript, like the desktop app's Code tab =================
// View modes, thinking, the turn box above the reply box, the working line, status rows
// (compaction, errors, stops, forks), side-session cards and the message menu.

const isChatBusy = () => !!state.chat && state.byId?.get(state.chat.session_id)?.live?.status === 'busy' && !(state.pending && state.pending.sessionId === state.chat.session_id);
const ownTurnRunning = () => !!(state.chat && state.pending && !state.pending.done && state.pending.sessionId === state.chat.session_id);
const isRealUser = (x) => x.role === 'user' && !x.meta && !x.dead && !isStopNote(x);
const isStopNote = (e) => e.role === 'user' && !e.meta && /^\[Request interrupted by user( for tool use)?\]$/.test((e.text || '').trim());
// Claude Code's stand-in reply after you stop a turn: shown as the app's "You stopped Claude's response".
const isNoResponse = (e) => e.role === 'assistant' && !e.tools?.length && (e.text || '').trim() === 'No response requested.';
const isCardTool = (t) => /^mcp__ccd_session__(start_session|spawn_task|hand_off_to_session)$/.test(t.name);
const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n));
const nextStepsOn = () => ls.get('nextSteps', true);

// ---- transcript view: Normal / Focus / Thinking / Verbose; Ctrl+O cycles, remembered per chat ----
const VIEWS = ['normal', 'focus', 'thinking', 'verbose'];
const VIEW_LABEL = { normal: 'Normal', focus: 'Focus', thinking: 'Thinking', verbose: 'Verbose' };
const defaultView = () => (VIEWS.includes(ls.get('transcriptView', 'normal')) ? ls.get('transcriptView', 'normal') : 'normal');
function viewMode() {
  const v = state.chat && ls.get('chatViews', {})[state.chat.session_id];
  return VIEWS.includes(v) ? v : defaultView();
}
const showThinking = () => viewMode() === 'thinking' || viewMode() === 'verbose';
function syncViewUI() { const v = viewMode(); $('#viewMode').value = v; document.body.dataset.tview = v; }
function setViewMode(v, announce) {
  const sid = state.chat?.session_id;
  if (!sid || !VIEWS.includes(v)) return;
  const m = ls.get('chatViews', {});
  delete m[sid];
  if (v !== defaultView()) m[sid] = v;
  const keys = Object.keys(m); if (keys.length > 200) delete m[keys[0]];
  ls.set('chatViews', m);
  syncViewUI();
  rerenderTranscript();
  if (announce) announceView(`Transcript view: ${VIEW_LABEL[v]}`);
}
let announceTimer = null;
function announceView(text) {
  const a = $('#viewAnnounce');
  a.textContent = text; a.classList.remove('hidden');
  clearTimeout(announceTimer); announceTimer = setTimeout(() => a.classList.add('hidden'), 1600);
}
$('#viewMode').addEventListener('change', (e) => setViewMode(e.target.value, true));
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'o' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !state.chat || state.newChat) return;
  e.preventDefault();
  setViewMode(VIEWS[(VIEWS.indexOf(viewMode()) + 1) % VIEWS.length], true);
});
// Focus: each turn shows your message, one line for all its activity, and Claude's last words.
function applyFocusView(t) {
  t.querySelectorAll(':scope > .focusMid').forEach((el) => el.classList.remove('act', 'focusMid', 'folded'));
  if (viewMode() !== 'focus') return;
  let turn = [];
  const close = () => {
    const words = turn.filter((el) => el.matches('.entry.assistant:not(.hidden):not(.act)') && !el.querySelector('.decCard, .sessCard, .turnErr'));
    words.slice(0, -1).forEach((el) => el.classList.add('act', 'focusMid'));
    turn = [];
  };
  for (const el of t.children) {
    if (el.matches('.entry.user:not(.meta):not(.hidden), #pendingTurn, .partDivider')) close();
    else turn.push(el);
  }
  close();
}

// ---- thinking: "Thought for 12s", opened to read it (Thinking and Verbose views) ----
function fmtThought(ms) {
  const s = Math.round(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60);
  if (s < 60) return `Thought for ${s}s`;
  if (h) return m % 60 ? `Thought for ${h}h ${m % 60}m` : `Thought for ${h}h`;
  return s % 60 ? `Thought for ${m}m ${s % 60}s` : `Thought for ${m}m`;
}
function thinkHTML(e, sid = '') {
  if (!e.think) return '';
  const label = e.think.ms >= 1000 ? fmtThought(e.think.ms) : 'Thought about it';
  if (!e.think.len) return `<div class="think noText"><span class="thinkHead">${esc(label)}</span></div>`;
  return `<details class="think" data-think="${e.i}" ${sid ? `data-sid="${esc(sid)}"` : ''}><summary><span class="thinkHead">${esc(label)}</span><svg><use href="#i-down"/></svg></summary><div class="thinkBody"><p>${esc(e.think.head)}${e.think.len > e.think.head.length ? '…' : ''}</p></div></details>`;
}
$('#transcript').addEventListener('toggle', async (ev) => {
  const d = ev.target;
  if (!d.matches?.('details.think[open]') || d.dataset.loaded || !state.chat) return;
  d.dataset.loaded = '1';
  const sid = d.dataset.sid || state.chat.session_id, sub = !d.dataset.sid && state.chat.subagent;
  try {
    const r = await api(`/api/chat/${sid}/entry/${d.dataset.think}${sub ? '?sub=' + encodeURIComponent(sub) : ''}`);
    d.querySelector('.thinkBody').innerHTML = md(r.thinking || '');
  } catch (e) { d.dataset.loaded = ''; d.querySelector('.thinkBody').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}, true);

// ---- roll-up lines: settled phrases, or what Claude is doing right now ----
const DESC_RE = {
  description: /"description"\s*:\s*"((?:[^"\\]|\\.){0,200})/, skill: /"skill"\s*:\s*"((?:[^"\\]|\\.){0,120})/,
  subject: /"subject"\s*:\s*"((?:[^"\\]|\\.){0,160})/, status: /"status"\s*:\s*"(\w+)"/,
};
function toolDesc(t) {
  const key = t.name === 'Skill' ? 'skill' : t.name === 'TaskCreate' ? 'subject' : t.name === 'TaskUpdate' ? 'status' : 'description';
  const raw = typeof t.input === 'string' ? t.input : JSON.stringify(t.input || {});
  const m = DESC_RE[key].exec(raw);
  if (!m) return '';
  try { return JSON.parse('"' + m[1].replace(/\\$/, '') + '"'); } catch { return m[1]; }
}
const RUNNING = {
  read: 'Reading a file', create: 'Creating a file', edit: 'Editing a file', notebook: 'Editing a file', glob: 'Looking for files', grep: 'Searching files',
  websearch: 'Searching the web', page: 'Reading a page', agent: 'Running an agent', plan: 'Updating the plan', stop: 'Stopping a command', tools: 'Loading tools',
  browser: 'Using the browser', chrome: 'Using Claude in Chrome', code: 'Running code', tasks: 'Updating tasks',
};
const RUNNING_NAME = {
  AskUserQuestion: 'Asking a question', ExitPlanMode: 'Proposing a plan', EnterPlanMode: 'Starting a plan', PushNotification: 'Sending notification',
  mcp__ccd_session__mark_chapter: 'Marking chapter', mcp__ccd_turn__update_plan: 'Updating plan', mcp__ccd_turn__wrap_up: 'Wrapping up', mcp__ccd_session__start_session: 'Starting session',
};
function runningLabel([name, label = '', , desc = '']) {
  if (/^(Bash|PowerShell)$/.test(name)) return desc || label || 'Running a command';
  if (name === 'Skill') return desc ? `Running skill: ${desc}` : 'Running skill';
  if (name === 'TaskCreate') return desc ? `Added task: ${desc}` : 'Added task';
  if (name === 'TaskUpdate') return { completed: 'Completed task', in_progress: 'Started task', deleted: 'Removed task' }[desc] || 'Updating tasks';
  return RUNNING_NAME[name] || RUNNING[rollupKind(name)] || `Using ${toolName(name)}`;
}
// Nothing but hidden or folded rows after it: the stretch Claude is still working on.
function isTrailing(el) {
  for (let n = el.nextElementSibling; n; n = n.nextElementSibling) if (n.matches('.entry:not(.hidden):not(.act), #pendingTurn')) return false;
  return true;
}
function runLabel(shown, calls, results, stats) {
  const last = shown.at(-1);
  if (calls.length && isChatBusy() && isTrailing(last) && !last.classList.contains('tool')) return { text: runningLabel(calls.at(-1)), live: true };
  return activityLabel(calls, results, stats);
}

// ---- status rows: compaction, turn errors ----
function compactRowHTML(e) {
  const c = e.compact || {};
  let label = 'Compacted session';
  if (c.away) label = c.pre ? `Compacted session while you were away · from ${fmtTokens(c.pre)} tokens` : 'Compacted session while you were away';
  else if (c.pre && c.post > 0 && c.pre > c.post) label += ` · saved ${fmtTokens(c.pre - c.post)} tokens`;
  else if (c.pre) label += ` · from ${fmtTokens(c.pre)} tokens`;
  return e.text
    ? `<details class="statusRow compactRow"><summary><span>${esc(label)}</span><svg><use href="#i-down"/></svg></summary><div class="body">${md(e.text)}</div></details>`
    : `<div class="statusRow compactRow">${esc(label)}</div>`;
}
function turnErrorHTML(e) {
  const t = (e.text || '').trim();
  let title = 'Turn failed', detail = 'The request couldn\'t be completed. Try sending your message again.';
  if (/hit your .*limit/i.test(t)) { title = 'Rate limited'; detail = t; }
  else if (/\b429\b|rate.?limit|too many requests/i.test(t)) { title = 'Rate limited'; detail = 'Too many requests right now. Try again in a moment.'; }
  else if (/\b529\b|overloaded/i.test(t)) detail = 'Service is busy. Try again in a moment, or switch to a different model.';
  else if (/authenticat|oauth|\b401\b|not logged in/i.test(t)) detail = 'Authentication failed. You may need to sign in again…';
  else if (/maximum number of turns|max.?turns/i.test(t)) { title = 'Reached maximum number of turns'; detail = ''; }
  else if (/image.*too large|too large.*image/i.test(t)) detail = 'This image is too large to send. Rewind to remove it and try again.';
  return `<div class="turnErr"><div class="teTitle">${esc(title)}</div>${detail ? `<div class="teDetail">${esc(detail)}</div>` : ''}${t && t !== detail ? `<details class="teRaw"><summary>Details</summary><pre>${esc(t)}</pre></details>` : ''}</div>`;
}

// ---- side-session cards (start_session): read-only, ChatLens can't start desktop sessions ----
function cardInput(t) {
  try { return typeof t.input === 'string' ? JSON.parse(t.input) : (t.input || {}); } catch { /* clipped */ }
  const get = (k) => { const m = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.){0,300})`).exec(t.input || ''); try { return m ? JSON.parse('"' + m[1].replace(/\\$/, '') + '"') : undefined; } catch { return m?.[1]; } };
  return { title: get('title'), initiation: get('initiation'), proposal_id: get('proposal_id'), prompt: get('prompt') };
}
function sessionCardsHTML(e, sid) {
  if (!e.tools?.some(isCardTool) || !state.chat) return '';
  const ents = sid ? [] : state.chat.entries;
  return e.tools.filter(isCardTool).map((t) => {
    const inp = cardInput(t);
    const res = ents.find((x) => x.role === 'tool' && x.toolUseId === t.id);
    const r = res?.text || '';
    const quoted = /"([^"]+)"/.exec(r)?.[1];
    const title = inp.title || quoted || 'Untitled task';
    const taskId = /task_id: (task_\w+)/.exec(r)?.[1] || inp.proposal_id;
    if (/^Started session/.test(r) || (inp.proposal_id && !res)) {
      const desk = /session_id: (local_[\w-]+)/.exec(r)?.[1];
      const chat = desk && [...state.byId.values()].find((c) => c.desktop_id === desk);
      const inner = `<span class="scMain"><span class="scTitle">${esc(title)}</span><span class="scSub">${res ? 'Started session' : 'Starting session'}</span></span>`;
      return chat ? `<a class="sessCard started" href="#/chat/${chat.session_id}" aria-label="Open session ${esc(title)}">${inner}</a>` : `<div class="sessCard started">${inner}</div>`;
    }
    if (res?.isError) return `<div class="sessCard started"><span class="scMain"><span class="scTitle">${esc(title)}</span><span class="scSub">Session not started</span></span></div>`;
    if (/^The user chose "Do it here"/.test(r)) return `<div class="statusRow">Kept in this session</div>`;
    if (/^The user chose "New session"/.test(r)) return `<div class="statusRow">Offered a new session</div>`;
    if (inp.initiation === 'offer' && !res) return `<div class="statusRow">Offering a new session</div>`;
    // A suggestion: started later by a call that names its id?
    const started = taskId && state.chat.entries.some((x) => (x.tools || []).some((y) => isCardTool(y) && y.id !== t.id && cardInput(y).proposal_id === taskId));
    return `<div class="sessCard sugg"><div class="scHead">Suggested task</div><div class="scBody"><div class="scTitle">${esc(title)}</div>${inp.prompt ? `<div class="scPrompt">${esc(inp.prompt)}</div>` : ''}<div class="scSub">${started ? 'Started' : res ? 'Still suggested · start it from the desktop app' : 'Suggesting task'}</div></div></div>`;
  }).join('');
}

// ---- fork markers and the live working line, placed after each regroup ----
function placeTranscriptMarks(t) {
  const c = state.chat;
  if (!c || c.subagent) return;
  const mark = (html, cls = '') => { const d = document.createElement('div'); d.className = `tMark ${cls}`; d.innerHTML = html; return d; };
  if (c.fork) {
    const title = c.fork.title || state.byId.get(c.fork.of)?.title;
    const el = mark(`Forked from <a href="#/chat/${esc(c.fork.of)}">${esc(title || 'another session')}</a>`, 'forkMark');
    const at = c.fork.start != null && document.getElementById('e' + c.fork.start);
    if (at) t.insertBefore(el, at);
    else if (!(state.first > 0) && (c.fork.start == null || c.fork.start >= c.entries.length)) t.appendChild(el);
  }
  const byAt = new Map();
  for (const f of c.forks || []) { if (!byAt.has(f.at)) byAt.set(f.at, []); byAt.get(f.at).push(f); }
  for (const [at, list] of byAt) {
    let after = document.getElementById('e' + at + 't') || document.getElementById('e' + at);
    if (!after) continue;
    while (after.nextElementSibling?.matches('.turnEnd, .hidden')) after = after.nextElementSibling; // after that turn's files card
    const el = mark(`<a href="#/chat/${esc(list[0].session_id)}" title="${esc(list.map((f) => f.title).join('\n'))}">${list.length === 1 ? 'Forked here' : `${list.length} forks from here`}</a>`, 'forkMark');
    after.after(el);
  }
  // A turn that ended inside a tool call with nothing running it any more: you stopped it.
  // (Claude Code records the stop only when the chat next continues.)
  const last = c.entries.at(-1);
  if (last?.role === 'assistant' && !last.text && last.tools?.length && state.rendered >= c.entries.length
    && !state.byId.get(c.session_id)?.live && !(state.pending && state.pending.sessionId === c.session_id)) {
    t.appendChild(mark('<div class="statusRow stopRow">You stopped Claude’s response</div>'));
  }
  // One "You stopped" row per stop (Claude Code can leave two notes for one).
  let prevStop = false;
  for (const el of t.children) {
    if (el.matches('.act, .actSum, .turnEnd') || (el.classList.contains('hidden') && !el.dataset.dupStop)) continue;
    const stop = !!el.querySelector(':scope > .stopRow');
    if (stop && prevStop) { el.classList.add('hidden'); el.dataset.dupStop = '1'; }
    prevStop = stop;
  }
  // A chat busy in the desktop app: "Working…" under its last message.
  if (isChatBusy() && state.rendered >= c.entries.length) {
    const lastUser = [...c.entries].reverse().find(isRealUser);
    const start = lastUser?.ts ? new Date(lastUser.ts).getTime() : Date.now();
    const el = mark(workingLine(start, 0), 'liveWorking');
    t.appendChild(el);
  }
}

// ---- working line: "Working… · 42s · 1.2k tokens · Usually 1–2 minutes" ----
const fmtElapsed = (s) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`);
function workingText(start, tokens, label) {
  const s = Math.max(0, Math.floor((Date.now() - start) / 1000));
  const parts = [esc(label), fmtElapsed(s)];
  if (s >= 2 && tokens) parts.push(tokens === 1 ? '1 token' : `${fmtTokens(tokens)} tokens`);
  if (label === 'Working…') { if (s >= 180) parts.push('Longer than usual'); else if (s >= 5) parts.push('Usually 1–2 minutes'); }
  return `<i class="wlSpin"></i><span>${parts.join(' · ')}</span>`;
}
function workingLine(start, tokens, label = 'Working…') {
  return `<div class="workingLine" data-start="${start}" data-tokens="${tokens || 0}" data-label="${esc(label)}">${workingText(start, tokens, label)}</div>`;
}
// The step it's on, above the working line: "Thinking…", a tool's running label, or "Writing…".
// The tool call running right now: it shows only as the focus line, not also as a chip.
function runningTool(p) {
  const t = p.reply.tools.at(-1);
  return t && !p.done && !p.stopping && !p.reply.thinking && t.preview == null && !t.done ? t : null;
}
function pendingStep(p) {
  const r = p.reply;
  if (/^Sending/.test(p.status || '') && !r.text && !r.tools.length) return p.status;
  if (r.thinking) return 'Thinking…';
  const t = r.tools.at(-1);
  if (t && t.preview == null && !t.done) {
    const inp = t.input || {};
    return runningLabel([t.name, inputLabel(JSON.stringify(inp)), 0, t.name === 'Skill' ? inp.skill : t.name === 'TaskCreate' ? inp.subject : t.name === 'TaskUpdate' ? inp.status : inp.description]);
  }
  if (/^Writing/.test(p.status || '')) return 'Writing…';
  return '';
}
function workingLineHTML(p) {
  if (p._wlReply !== p.reply) { p._wlReply = p.reply; p.startedAt = Date.now(); }
  // Prompt cards come and go with the stream: the turn box follows.
  const np = (p.reply.prompts || []).length;
  if (p._wlPrompts !== np) { p._wlPrompts = np; setTimeout(renderTurnBox, 0); }
  // Waiting for you: the call that asks reads "Writing  test-file.txt ›" (the card below says the rest).
  const ask = !p.stopping && (p.reply.prompts || [])[0];
  if (ask?.kind === 'permission') return `<div class="waitLine">${verbTargetHTML(verbTarget([ask.tool, inputLabel(JSON.stringify(ask.input || {})), 0, ask.input?.description || '']))}<svg><use href="#i-down"/></svg></div>`;
  if (ask) return '';
  const label = p.stopping ? 'Stopping…' : /^\s*\/compact\b/.test(p.text || '') ? 'Compacting session…' : /^Reconnecting/.test(p.status || '') ? 'Reconnecting…' : 'Working…';
  const step = p.stopping ? '' : pendingStep(p);
  return `${step ? `<div class="focusLine">${esc(step)}</div>` : ''}${workingLine(p.startedAt, p.reply.tokens, label)}`;
}
setInterval(() => {
  document.querySelectorAll('.workingLine').forEach((el) => { el.innerHTML = workingText(Number(el.dataset.start), Number(el.dataset.tokens), el.dataset.label); });
}, 1000);

// ---- "New messages" pill when you're scrolled up and the chat grows ----
function showNewMessagesPill() {
  const pill = $('#newPill');
  pill.style.bottom = `${$('#replyBar').offsetHeight + $('#turnBox').offsetHeight + 14}px`;
  pill.classList.remove('hidden');
}
$('#newPill').onclick = () => { $('#newPill').classList.add('hidden'); if (!state.chat) return; renderMore(state.chat.entries.length); scrollToBottom(); };
$('#transcript').addEventListener('scroll', () => {
  const t = $('#transcript');
  if (t.scrollHeight - t.scrollTop - t.clientHeight < 80) $('#newPill').classList.add('hidden');
}, { passive: true });

// ---- the turn box: one card between the transcript and the reply box ----
// It holds Claude's plan while it works, or the next-step box (wrap_up) when it's done.
function replayPlan(tools) {
  let items = null, intro = '';
  for (const t of tools) {
    if (t.name === 'mcp__ccd_turn__wrap_up') { items = null; continue; }
    if (!isPlanTool(t)) continue;
    let p; try { p = typeof t.input === 'string' ? JSON.parse(t.input) : t.input; } catch { continue; }
    if (p.items || p.todos) { items = (p.items || p.todos).map((x) => ({ text: x.content || x.activeForm || '', status: x.status })); intro = typeof p.intro === 'string' ? p.intro : ''; }
    if (!items) continue;
    if (p.advance) {
      const cur = items.findIndex((x) => x.status === 'in_progress'); if (cur >= 0) items[cur].status = 'completed';
      const next = items.findIndex((x) => x.status === 'pending'); if (next >= 0) items[next].status = 'in_progress';
    }
    for (const n of p.done || []) if (items[n - 1]) items[n - 1].status = 'completed';
    if (p.start && items[p.start - 1]) items[p.start - 1].status = 'in_progress';
  }
  if (items) items.intro = intro; // the plan's bold heading
  return items;
}
function planState(c) {
  const ents = c.entries;
  const busy = isChatBusy() || ownTurnRunning();
  let u = ents.length - 1;
  while (u >= 0 && !isRealUser(ents[u])) u--;
  // Your message from here hasn't reached the transcript yet: the last turn's plan is from before it.
  if (ownTurnRunning() && !ents.slice(state.pending.startTotal).some(isRealUser)) u = ents.length;
  const toolsIn = (a, b) => ents.slice(a, b).flatMap((x) => x.tools || []);
  let items = replayPlan(toolsIn(u + 1, ents.length)), stale = false;
  if (!items && busy) {
    let u2 = Math.min(u, ents.length) - 1;
    while (u2 >= 0 && !isRealUser(ents[u2])) u2--;
    items = replayPlan(toolsIn(u2 + 1, u));
    stale = !!items;
  }
  if (!items?.length || (!busy && (stale || items.every((x) => x.status === 'completed')))) return null;
  const answered = new Set(ents.slice(u + 1).filter((x) => x.role === 'tool').map((x) => x.toolUseId));
  const agents = busy && !stale ? toolsIn(u + 1, ents.length).filter((t) => /^(Agent|Task)$/.test(t.name) && !answered.has(t.id)).length : 0;
  return { items, stale, agents };
}
function nextStepState(c) {
  if (!nextStepsOn() || ownTurnRunning() || isChatBusy()) return null;
  const ents = c.entries;
  for (let k = ents.length - 1; k >= Math.max(0, ents.length - 80); k--) {
    const e = ents[k];
    if (isRealUser(e)) return null; // you've replied since
    const t = (e.tools || []).filter((x) => x.name === 'mcp__ccd_turn__wrap_up' && x.q).at(-1);
    if (!t) continue;
    if (decided.has(t.id) || ls.get('dismissedNext', []).includes(t.id)) return null;
    const q = t.q;
    const ask = q.ask ?? q.next_ask ?? q.next_brief ?? '';
    const recap = q.recap ?? q.next_recap ?? (typeof q.outcome === 'string' ? q.outcome : q.outcome?.summary) ?? '';
    const actions = (q.actions ?? q.next_actions ?? []).filter((a) => a && (a.label || a.action));
    if (!ask && !q.blocked && !actions.length) return null; // nothing pending: no box
    return { id: t.id, i: e.i, ask, recap, actions, blocked: !!q.blocked };
  }
  return null;
}
function chipLabel(a) {
  if (a.action === 'create_pr' && a.draft) return 'Create draft PR';
  if (a.action === 'reconnect_connector') return a.name ? `Reconnect ${a.name}` : 'Reconnect';
  if (a.action === 'correct_slash_command') return `Run /${a.name || ''}`;
  return a.label || APP_ACTION_LABEL[a.action] || 'OK';
}
function chipPrompt(a) {
  if (a.action === 'create_pr' && a.draft) return 'Create a draft pull request for these changes.';
  if (a.action === 'correct_slash_command' && a.name) return `/${a.name}`;
  return APP_ACTION_TEXT[a.action] || a.label || '';
}
// blocked: the turn waits for you (or the plan is from before your message): the step shows ⋯, not a spinner.
function planHTML(pl, blocked = pl.stale) {
  const items = pl.items, N = items.length, MAX = 12;
  let start = 0;
  if (N > MAX && !state.planOpen) {
    const active = items.findIndex((x) => x.status !== 'completed');
    start = Math.min(Math.max(0, (active < 0 ? N : active) - 1), N - MAX);
  }
  const end = state.planOpen ? N : Math.min(N, start + MAX);
  const activeIdx = items.findIndex((x) => x.status === 'in_progress');
  const icon = (x) => (blocked && x.status === 'in_progress' ? '<svg class="tbWait" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><circle class="d" cx="5.3" cy="8" r=".9"/><circle class="d" cx="8" cy="8" r=".9"/><circle class="d" cx="10.7" cy="8" r=".9"/></svg>' : '<i></i>');
  const rows = items.slice(start, end).map((x, k) => `<li class="tbStep ${esc(x.status)}${blocked ? ' blocked' : ''}">${icon(x)}<span>${esc(x.text)}</span>${start + k === activeIdx && pl.agents ? `<div class="tbSub">${pl.agents === 1 ? '1 subagent working' : `${pl.agents} subagents working`}</div>` : ''}</li>`).join('');
  const intro = !pl.stale && items.intro ? `<h4 class="tbIntro">${esc(items.intro)}</h4>` : '';
  return `<div class="tbPlan">${pl.stale ? '<div class="tbStale">Plan from before your last message</div>' : intro}${start ? `<button type="button" class="tbFold" data-plan-open>${start} earlier steps</button>` : ''}<ol>${rows}</ol>${N - end ? `<button type="button" class="tbFold" data-plan-open>${N - end} more to go</button>` : ''}</div>`;
}
function nextHTML(n) {
  const chips = n.actions.map((a, k) => `<button type="button" class="tbChip ${k === 0 ? 'primary' : ''}" data-testid="next-step-chip" data-k="${k}" title="${esc(chipLabel(a))}${k === 0 ? ' (Ctrl+Enter)' : ''}">${esc(chipLabel(a))}</button>`).join('');
  const ask = n.ask || (n.blocked ? 'Claude is waiting on you. Pick a reply or type your own.' : '');
  return `<div class="tbNext" data-turn-next data-tool="${esc(n.id)}">
    <button type="button" class="iconBtn tbX" aria-label="Dismiss" title="Dismiss" data-testid="turn-box-dismiss"><svg><use href="#i-close"/></svg></button>
    ${n.recap && (ask || chips) ? `<p class="tbRecap">${esc(n.recap)}</p>` : ''}${ask ? `<p class="tbAsk">${esc(ask)}</p>` : ''}
    ${chips ? `<div class="tbChips" role="group" aria-label="Suggested next actions">${chips}</div>` : ''}</div>`;
}
function renderTurnBox() {
  syncViewUI();
  if ($('#planDock')) drawPrompts(); // a plan card in the box's place belongs to one chat only
  const box = $('#turnBox'), c = state.chat;
  // The box takes room from the transcript: keep its end in view if you were there.
  const tr = $('#transcript'), h0 = box.offsetHeight, atEnd = tr.scrollTop + tr.clientHeight > tr.scrollHeight - 60;
  requestAnimationFrame(() => { if (atEnd && box.offsetHeight !== h0) tr.scrollTop = tr.scrollHeight; });
  if (state._tbFor !== c?.session_id) { state._tbFor = c?.session_id; state.planOpen = false; $('#newPill').classList.add('hidden'); }
  // A permission / question / plan card waiting for you takes the turn box's place.
  const prompting = ownTurnRunning() && (state.pending.reply.prompts || []).length > 0;
  const next = c && !state.newChat && !c.subagent && !prompting ? nextStepState(c) : null;
  const plan = c && !state.newChat && !c.subagent && !next && !prompting ? planState(c) : null;
  if (!next && !plan) { box.classList.add('hidden'); box.innerHTML = ''; box.dataset.sig = ''; return; }
  const sig = JSON.stringify([next, plan, plan?.items.intro, state.planOpen]);
  if (box.dataset.sig !== sig) { box.dataset.sig = sig; box.innerHTML = `<div class="tbCard">${next ? nextHTML(next) : planHTML(plan)}</div>`; }
  box.classList.remove('hidden');
}
// The jump-to-latest button sits above the reply box, its queue and notices, and the turn box.
const jumpEndRO = new ResizeObserver(() => {
  const h = $('#replyBar').offsetHeight + $('#turnBox').offsetHeight;
  $('#jumpEnd').style.bottom = h ? `${h + 14}px` : '';
});
jumpEndRO.observe($('#replyBar')); jumpEndRO.observe($('#turnBox'));
// Clicking a chip sends it the way a typed message goes (as you); Ctrl-click puts its prompt in the box.
async function runChip(n, a, load) {
  if (a.action === 'new_session') { location.hash = '#/new'; return; }
  if (a.action === 'archive') {
    if (typeof archiveChat === 'function') return archiveChat(state.chat.session_id); // eslint-disable-line no-undef
    return replyNotice('Archiving isn\'t available from ChatLens yet. Archive this session in the desktop app.', true);
  }
  if (a.action === 'reconnect_connector') return replyNotice('Reconnect the connector in the desktop app.', true);
  const text = chipPrompt(a);
  if (!text) return;
  if (load) {
    if ($('#reply').value.trim()) return replyNotice('Send or clear your draft first, then hold ⌘ or Ctrl and click the chip to load its prompt.', true);
    $('#reply').value = text; autoGrow($('#reply')); updateSendButton(); setReplyPlaceholder(); $('#reply').focus();
    return;
  }
  const draft = $('#reply').value;
  decided.add(n.id);
  renderTurnBox();
  await continueInline(state.chat.session_id, text, { asMe: true, noFiles: true });
  if (draft && !$('#reply').value) { $('#reply').value = draft; autoGrow($('#reply')); updateSendButton(); }
}
$('#turnBox').addEventListener('click', (ev) => {
  if (ev.target.closest('[data-plan-open]')) { state.planOpen = true; return renderTurnBox(); }
  const n = state.chat && nextStepState(state.chat);
  if (!n) return;
  if (ev.target.closest('.tbX')) { ls.set('dismissedNext', [...ls.get('dismissedNext', []), n.id].slice(-100)); renderTurnBox(); if (document.getElementById('e' + n.i)) replaceEntry(n.i); return; }
  const chip = ev.target.closest('[data-testid="next-step-chip"]');
  if (chip) runChip(n, n.actions[Number(chip.dataset.k)], ev.ctrlKey || ev.metaKey);
});
// Ctrl+Enter takes the first chip (when the reply box is empty).
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey) return;
  const chip = $('#turnBox:not(.hidden) [data-testid="next-step-chip"]');
  if (!chip || (ev.target.matches?.('textarea, input') && ev.target.value.trim())) return;
  ev.preventDefault(); ev.stopPropagation();
  chip.click();
}, true);

// ---- right-click a message of yours: Copy, Edit, Rewind, Fork ----
function closeMsgMenu() { $('#msgMenu')?.remove(); }
$('#transcript').addEventListener('contextmenu', (ev) => {
  const ent = ev.target.closest('.entry.user:not(.meta):not(.stopNote)');
  if (!ent || !state.chat || state.chat.subagent || !/^e\d+$/.test(ent.id) || String(getSelection())) return;
  const e = state.chat.entries[Number(ent.id.slice(1))];
  if (!e?.uuid) return;
  ev.preventDefault();
  closeMsgMenu();
  const item = (act, label, desc = '', off = false) => `<button type="button" role="menuitem" data-act="${act}" ${off ? 'disabled' : ''}><span>${esc(label)}</span>${desc ? `<small>${esc(desc)}</small>` : ''}</button>`;
  const m = document.createElement('div');
  m.id = 'msgMenu'; m.className = 'ctxMenu'; m.setAttribute('role', 'menu');
  // The desktop app's menu (Edit stays on the hover row; pin chapters from the chapter list).
  m.innerHTML = item('copy', 'Copy message') + item('copymd', 'Copy message as Markdown') + '<hr>' +
    item('attach', 'Attach message as context') + '<hr>' +
    item('rewind', 'Rewind to here', 'Takes this and what follows out of the conversation', !e.parent) +
    item('fork', 'Fork from here', 'Starts a new session, keeps this one');
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(6, Math.min(ev.clientX, innerWidth - r.width - 6))}px`;
  m.style.top = `${Math.max(6, Math.min(ev.clientY, innerHeight - r.height - 6))}px`;
  m.onclick = async (ce) => {
    const b = ce.target.closest('[data-act]');
    if (!b || b.disabled) return;
    closeMsgMenu();
    if (b.dataset.act === 'attach') return attachQuote(e.text || '');
    const sel = { copy: '[data-copy]', rewind: '[data-msg-rewind]', fork: '[data-edit]' }[b.dataset.act];
    if (sel) return ent.querySelector(sel)?.click();
    try { await navigator.clipboard.writeText(ownText(e)); } catch { replyNotice('The browser blocked copying.'); }
  };
});
document.addEventListener('click', (ev) => { if (!ev.target.closest('#msgMenu')) closeMsgMenu(); });
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeMsgMenu(); });
// "Attach message as context": the message rides along as a quote chip in the message box and
// goes, as a quote, at the top of the next message you send.
state.quotes = [];
function drawQuotes() {
  let box = $('#replyQuotes');
  if (!box) { box = document.createElement('div'); box.id = 'replyQuotes'; box.className = 'quoteChips'; $('#replyBar .composerBox').prepend(box); }
  box.classList.toggle('hidden', !state.quotes.length);
  box.innerHTML = state.quotes.map((q, k) => `<span class="quoteChip" title="${esc(q.slice(0, 600))}"><span class="qcMark" aria-hidden="true">“</span><span class="qcText">${esc(q.replace(/\s+/g, ' ').slice(0, 90))}</span><button type="button" class="qcX" data-quote-x="${k}" aria-label="Remove attached message"><svg><use href="#i-close"/></svg></button></span>`).join('');
}
function attachQuote(text) {
  if (!text.trim() || state.quotes.includes(text)) return $('#reply').focus();
  state.quotes.push(text);
  drawQuotes();
  $('#reply').focus();
  updateSendButton();
}
document.addEventListener('click', (ev) => {
  const x = ev.target.closest('[data-quote-x]');
  if (!x) return;
  state.quotes.splice(Number(x.dataset.quoteX), 1);
  drawQuotes();
});
// On send, the quotes go into the message's text (and stay there if the send is refused).
function foldQuotes() {
  if (!state.quotes.length) return;
  const quoted = state.quotes.map((q) => q.trim().split('\n').map((l) => '> ' + l).join('\n')).join('\n\n');
  const own = $('#reply').value.trim();
  $('#reply').value = own ? `${quoted}\n\n${own}` : quoted;
  state.quotes = [];
  drawQuotes();
}
window.addEventListener('hashchange', () => { if (state.quotes.length) { state.quotes = []; drawQuotes(); } });
$('#transcript').addEventListener('scroll', closeMsgMenu, { passive: true });

// ---- Settings: Summary and next steps, Default transcript view, Transcript width ----
function applyWidth() { document.body.dataset.twidth = ls.get('transcriptWidth', 'narrow'); }
applyWidth();
syncViewUI();
$('#setNextSteps').checked = nextStepsOn();
$('#setView').value = defaultView();
$('#setWidth').value = ls.get('transcriptWidth', 'narrow');
$('#setNextSteps').addEventListener('change', (e) => { ls.set('nextSteps', e.target.checked); rerenderTranscript(); renderTurnBox(); });
$('#setView').addEventListener('change', (e) => { ls.set('transcriptView', e.target.value); syncViewUI(); rerenderTranscript(); });
$('#setWidth').addEventListener('change', (e) => { ls.set('transcriptWidth', e.target.value); applyWidth(); });
// ---------------- sidebar: row status, menus, sections, group and sort (like the desktop app) ----------------
// Pins, archive, unread, "completed", hidden chats and sections are kept by the ChatLens
// server, so they follow you between the PC and the phone. Rename also goes to the PC
// (custom-title.json + the transcript), the way the desktop app picks up a new name.
const SB_DEFAULT = { group: 'folder', sort: 'updated', dir: 'desc', meta: false, sideChats: true, emptyGroups: true, hiddenSecs: [] };
const sbView = () => ({ ...SB_DEFAULT, ...ls.get('sbView', {}) });
function setSbView(patch) { ls.set('sbView', { ...sbView(), ...patch }); renderList(); }
const sbTime = (c, v = sbView()) => (v.sort === 'created' ? c.created || '' : lastAt(c));
function sbCompare(v = sbView()) {
  const sign = v.dir === 'asc' ? 1 : -1;
  if (v.sort === 'name') return (a, b) => sign * (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' });
  return (a, b) => sign * sbTime(a, v).localeCompare(sbTime(b, v));
}
// Date headings: Today, Yesterday, the weekday for this past week, then months, then Older.
function sbDateBucket(iso) {
  if (!iso) return { label: 'Older', ord: 1e6 };
  const d = new Date(iso), now = new Date();
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
  if (days <= 0) return { label: 'Today', ord: 0 };
  if (days === 1) return { label: 'Yesterday', ord: 1 };
  if (days < 7) return { label: d.toLocaleDateString(undefined, { weekday: 'long' }), ord: days };
  const months = (now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth();
  if (months >= 12) return { label: 'Older', ord: 1e6 };
  return { label: d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' }), ord: 10 + months };
}

// The row's status from the server, plus what this page knows sooner: a question or
// permission card it was told about (needsYou / live.asking), a reply it saw finish
// (unseen, from the notifications code when present), a reply running from here.
function sbRowOf(c) {
  const r = { ...(c.row || {}) };
  const id = c.session_id;
  const need = state.needsYou?.get?.(id);
  const own = state.pendings?.get(id);
  if (r.state !== 'awaiting' && (need || c.live?.asking || c.live?.status === 'waiting')) {
    const q = need === 'question' || (!need && c.live?.asking);
    Object.assign(r, { state: 'awaiting', ask: q ? 'question' : 'permission', word: 'Waiting', text: q ? (c.live?.asking?.text || 'Waiting for your answer') : `Needs approval${c.live?.waiting_for ? ' · ' + c.live.waiting_for : ''}` });
  } else if (r.state !== 'awaiting' && own && !own.done && own.reply?.prompts?.length) {
    const k = own.reply.prompts[0].kind; // a permission / question / plan card open here
    Object.assign(r, { state: 'awaiting', ask: k === 'question' ? 'question' : k === 'plan' ? 'plan' : 'permission', word: 'Waiting', text: k === 'question' ? 'Waiting for your answer' : k === 'plan' ? 'Plan ready for review' : `Needs approval · ${own.reply.prompts[0].tool || 'a tool'}` });
  } else if (r.state !== 'awaiting' && own && !own.done) Object.assign(r, { state: 'running', word: 'Working', text: '' });
  else if ((r.state === 'idle' || !r.state) && state.unseen?.has?.(id)) Object.assign(r, { state: 'unread', unread: true });
  return r;
}

// ---- what a row shows: status at the end, then the pull request, then archived ----
const PR_STATES = { OPEN: ['Open', 'pr', 'open'], DRAFT: ['Draft', 'pr-draft', 'draft'], MERGED: ['Merged', 'merged', 'merged'], CLOSED: ['Closed', 'pr-closed', 'closed'] };
const prState = (p) => PR_STATES[String(p?.state || 'OPEN').toUpperCase()] || PR_STATES.OPEN;
const mainPr = (c) => c.prs?.find((p) => /open|draft/i.test(p.state || 'open')) || c.prs?.at(-1) || null;
function sbStatusHTML(c) {
  const r = sbRowOf(c);
  if (r.state === 'awaiting') {
    // an orange dot, as in the app's sidebar (the tooltip says which kind of ask)
    const q = r.ask === 'question' || r.ask === 'standing';
    return `<span class="sbStat warn" title="${q ? 'Awaiting answer' : r.ask === 'plan' ? 'Plan ready for review' : 'Awaiting input'}"><i class="sbDot need"></i></span>`;
  }
  if (r.state === 'running') return '<span class="sbStat" title="Running"><i class="sbDot run"></i></span>';
  if (r.state === 'unread') return `<button type="button" class="sbStat" data-sb-read="${c.session_id}" title="Unread response · Click to mark as read" aria-label="Click to mark as read"><i class="sbDot unread"></i></button>`;
  if (r.state === 'error') return `<span class="sbStat err" title="${esc(r.error || 'Something went wrong')}"><svg><use href="#i-warn"/></svg></span>`;
  return '';
}
function sbTailHTML(c) {
  let h = '';
  const pr = mainPr(c);
  if (pr) {
    const st = prState(pr);
    h += `<span class="sbPr ${st[2]}" title="${esc(c.prs.map((p) => `#${p.n} · ${prState(p)[0]}`).join('\n'))}"><svg><use href="#i-${st[1]}"/></svg>${c.prs.length > 1 ? `<span>${c.prs.length}</span>` : ''}</span>`;
  }
  if (c.archived) h += '<span class="sbArch" title="Archived"><svg><use href="#i-archive"/></svg></span>';
  return h;
}
// The optional second line (Group and sort → Show → Metadata): status word, summary · folder.
function sbDescHTML(c) {
  const r = sbRowOf(c);
  const place = folderLabel(c);
  const word = r.word ? `<span class="w ${r.state === 'awaiting' ? 'warn' : r.state === 'error' ? 'err' : ''}">${esc(r.word)}</span>` : '';
  const lead = [word, esc(r.text || '')].filter(Boolean).join(' ');
  return `<div class="sbDesc">${[lead, place && `<span class="pl">${esc(place)}</span>`].filter(Boolean).join(' · ')}</div>`;
}
function sbMoreBtn(c) { return `<button type="button" class="sbMore" data-sb-more="${c.session_id}" aria-label="More options for ${esc(c.title)}" title="More options"><svg><use href="#i-more"/></svg></button>`; }
function sbRowHTML(c, { child, key, kidsBtn, activeId }) {
  const meta = sbView().meta;
  return `<div class="item drow sbRow ${child ? 'child' : ''} ${meta ? 'withMeta' : ''} ${c.session_id === activeId ? 'active' : ''} st-${sbRowOf(c).state || 'idle'}" data-id="${c.session_id}" ${key ? `data-key="${key}"` : ''} title="${esc(c.title)}\n${esc(fmtDate(lastAt(c)))}">
      <div class="sbText"><span class="t">${esc(c.title)}</span>${meta ? sbDescHTML(c) : ''}</div>${kidsBtn || ''}<span class="sbTail">${sbStatusHTML(c)}${sbTailHTML(c)}</span>${key ? `<span class="key" aria-hidden="true">${key}</span>` : ''}${sbMoreBtn(c)}
    </div>`;
}
// A closed section still says what needs you: Needs input, Unread, +N more.
function sbBadgesHTML(cs) {
  const need = cs.filter((c) => sbRowOf(c).state === 'awaiting').length, unread = cs.filter((c) => sbRowOf(c).state === 'unread').length;
  const chips = [need && '<span class="sbBadge warn">Needs input</span>', unread && '<span class="sbBadge">Unread</span>'].filter(Boolean);
  const more = need + unread - chips.length;
  return chips.length ? `<span class="sbBadges">${chips.join('')}${more > 0 ? `<span class="sbBadge plain">+${more} more</span>` : ''}</span>` : '';
}
// Section names: the desktop app's (in its order), then ones made here.
function sbSections() {
  const names = [];
  const desk = state.chats.filter((c) => c.group && c.group_order != null).sort((a, b) => a.group_order - b.group_order);
  for (const c of desk) if (!names.includes(c.group)) names.push(c.group);
  for (const s of state.sections || []) if (!names.includes(s.name)) names.push(s.name);
  return names;
}
function sbEmptyHTML(kind) {
  if (kind === 'loading') return '<div class="sbEmpty">Still loading your sessions…</div>';
  if (kind === 'filtered') return `<div class="sbEmpty"><p>${$('#q').value.trim() ? `Nothing matches “${esc($('#q').value.trim())}”${curPc() ? ` on ${esc(curPcName())}` : ''}` : 'No sessions match the current filters'}</p>${$('#q').value.trim() ? '<p class="muted small">Press Enter to search inside messages.</p>' : ''}<button type="button" data-sb-showall>Show all sessions</button></div>`;
  if (kind === 'archived') return '<div class="sbEmpty"><p>No active sessions</p><button type="button" data-sb-viewarchived>View archived</button></div>';
  return `<div class="sbEmpty">Sessions you start${curPc() ? ` on ${esc(curPcName())}` : ''} will show up here</div>`;
}
// Which empty text fits when the list has nothing to show.
function sbEmptyKind() {
  if (!state.chatsLoaded) return 'loading';
  if ($('#q').value.trim() || $('#project').value) return 'filtered';
  if (!$('#showArchived').checked && state.chats.some((c) => c.archived && !c.hidden && onPc(c))) return 'archived';
  return 'none';
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-sb-showall]')) { $('#q').value = ''; $('#project').value = ''; state.searchResults = null; renderList(); closeSearch(); }
  if (e.target.closest('[data-sb-viewarchived]')) { $('#showArchived').checked = true; renderList(); }
});

// ---- changing ChatLens's sidebar state ----
function sbPatch(ids, patch) {
  for (const id of ids) { const c = state.byId.get(id); if (c) Object.assign(c, typeof patch === 'function' ? patch(c) : patch); }
  renderList();
  if (state.chat && ids.includes(state.chat.session_id)) renderHeaderExtras();
}
async function sbSet(action, ids, body = {}) {
  ids = [].concat(ids);
  try { await api('/api/sidebar/' + action, { method: 'POST', body: JSON.stringify({ ids, ...body }) }); }
  catch (e) { sbToast(`Couldn’t save that: ${e.message}`); return false; }
  loadChats().catch(() => {});
  return true;
}
const sbRow = (c, patch) => ({ ...(c.row || {}), ...patch });
async function sbPin(c) {
  const on = !c.pinned;
  sbPatch([c.session_id], { pinned: on || undefined });
  await sbSet('pin', c.session_id, { on });
}
async function sbArchive(c, on = !c.archived) {
  sbPatch([c.session_id], { archived: on });
  if (!await sbSet('archive', c.session_id, { on })) return;
  if (on) sbToast('Archived 1 session', () => { sbPatch([c.session_id], { archived: false }); sbSet('archive', c.session_id, { on: null }); });
}
async function sbMarkUnread(c, on) {
  if (on && state.chat?.session_id === c.session_id) state.sbKeepUnread = c.session_id; // stays unread until you come back to it
  if (!on && state.sbKeepUnread === c.session_id) state.sbKeepUnread = null;
  if (!on) { state.unseen.delete(c.session_id); closeNotes(c.session_id); drawBadge(); } // read here clears the tab badge and its banners too
  sbPatch([c.session_id], (x) => ({ row: sbRow(x, on ? { state: x.row?.state === 'idle' || !x.row?.state ? 'unread' : x.row.state, unread: true, explicitUnread: true } : { state: x.row?.state === 'unread' ? 'idle' : x.row?.state, unread: undefined, explicitUnread: undefined }) }));
  await sbSet('unread', c.session_id, { on, updated: c.updated });
}
async function sbComplete(c) {
  const prev = c.row;
  sbPatch([c.session_id], (x) => ({ row: sbRow(x, { state: 'idle', ask: null, word: null, completable: undefined }) }));
  if (await sbSet('completed', c.session_id, { on: true })) sbToast('Marked 1 session as completed', () => { sbPatch([c.session_id], { row: prev }); sbSet('completed', c.session_id, { on: false }); });
}
async function sbDelete(c, skipConfirm) {
  if (!skipConfirm && !await sbDialog({ title: 'Delete session?', body: 'ChatLens stops listing it. Its transcript stays on the PC and the desktop app keeps it; tick “all transcripts” to find it again.', ok: 'Delete', danger: true })) return;
  sbPatch([c.session_id], { hidden: true });
  if (await sbSet('hide', c.session_id, { on: true })) sbToast('Deleted session');
}
async function sbMove(c, name) {
  const from = c.group;
  sbPatch([c.session_id], name ? { group: name, section: name } : { group: undefined, section: null });
  if (!await sbSet('section', c.session_id, { name })) return;
  if (name && !(state.sections || []).some((s) => s.name === name)) state.sections = [...(state.sections || []), { name }];
  sbToast(name ? `Moved to ${name}` : `Removed from ${from}`);
}
async function sbNewSection(c) {
  const name = await sbDialog({ title: 'New section', input: 'Section name', ok: 'Create' });
  if (!name?.trim()) return;
  if (c) return sbMove(c, name.trim());
  if (!await sbSet('new-section', [], { name: name.trim() })) return;
  state.sections = [...(state.sections || []), { name: name.trim() }];
  renderList();
}
// Open in → Desktop app: the app's own claude://resume link, handled by the computer this
// browser runs on (it imports the chat into the app's sidebar if it isn't there yet).
function sbOpenInDesktop(c) {
  if (coarse && mqPhone.matches) return sbToast('Open this on a computer with the Claude desktop app.');
  const a = document.createElement('a');
  a.href = `claude://resume?session=${encodeURIComponent(c.session_id)}`;
  document.body.appendChild(a); a.click(); a.remove();
  sbToast('Opening in the Claude desktop app…');
}
// + on a section heading: New chat, in the folder of that section's latest chat.
function sbNewInGroup(g) {
  const v = sbView();
  const fits = (c) => (g === 'Pinned' ? c.pinned : c.group ? c.group === g : v.group === 'folder' && folderLabel(c) === g);
  const c = state.chats.filter((x) => !x.hidden && onPc(x) && (x.folder || x.cwd) && fits(x)).sort((a, b) => lastAt(b).localeCompare(lastAt(a)))[0];
  if (c) ls.set('newChatFolder', JSON.stringify([c.pc || '', c.folder || c.cwd]));
  if (location.hash === '#/new') showNewChat(); else location.hash = '#/new';
}
async function sbCopyId(c) {
  const id = c.session_id;
  try { await navigator.clipboard.writeText(id); }
  catch {
    const ta = document.createElement('textarea'); ta.value = id; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
  }
  sbToast('Session ID copied to clipboard.');
}
async function sbExport(c) {
  try {
    const r = await fetch(`/api/sidebar/export/${c.session_id}`, { headers: { 'X-ChatLens': '1' } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    const name = (/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '') || [])[1] || `${c.session_id}.md`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await r.blob()); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) { sbToast(`Couldn’t export: ${e.message}`); }
}
// Fork: a new chat carrying the whole conversation, made when you send its first message.
// It is added to the desktop app only when Settings says chats started here go there.
const forkDesktopNote = () => (ls.get('addToDesktop', true) ? ' (the desktop app gets it too)' : '');
async function sbFork(c) {
  const id = c.session_id;
  if (state.chat?.session_id !== id) {
    if (mqPhone.matches) document.body.dataset.view = 'chat';
    location.hash = `#/chat/${id}`;
    for (let k = 0; k < 100 && state.chat?.session_id !== id; k++) await new Promise((r) => setTimeout(r, 50));
    if (state.chat?.session_id !== id) return;
  }
  if (state.pending && !state.pending.done) return replyNotice('Wait for the running reply to finish (or stop it) before forking.');
  if (state.rewind) endRewind();
  state.editing = { sid: id, whole: true, i: state.chat.entries.length };
  const bar = $('#editBar');
  bar.innerHTML = `<b>Forking this session.</b> Sending starts a new chat with the whole conversation so far${forkDesktopNote()}; this one stays as it was. <button type="button" class="linkish" id="editCancel">Cancel</button>`;
  bar.classList.remove('hidden');
  $('#editCancel').onclick = cancelEdit;
  setReplyPlaceholder();
  $('#reply').focus();
}
async function startForkSession(text) {
  const ed = state.editing;
  if (uploading('reply')) return replyNotice('Wait for the attachments to finish uploading.');
  if (!text && !readyFiles('reply').length) return;
  let conv;
  try { conv = await api('/api/fork-session', { method: 'POST', body: JSON.stringify({ session_id: ed.sid }) }); }
  catch (err) { return replyNotice(`Could not fork: ${esc(err.message)}`); }
  const from = state.chat, sid = conv.sessionId;
  const opts = state.chatOpts.get(from.session_id);
  if (opts) state.chatOpts.set(sid, opts);
  saveChatSettings(sid);
  cancelEdit();
  const now = new Date().toISOString();
  state.chat = { _key: sid + '|', _new: true, session_id: sid, title: from.title || 'Chat', cwd: from.cwd, project: from.project, created: now, updated: now, entries: from.entries.slice(), subagents: [], earlier: [], settings: from.settings || {} };
  location.hash = `#/chat/${sid}`;
  renderHeader();
  $('#transcript').innerHTML = '';
  state.first = state.rendered = Math.max(0, state.chat.entries.length - CHUNK);
  renderMore(state.chat.entries.length);
  return sendInline(conv, sid, text, {});
}

// ---- nest under another chat (ChatLens's own; the desktop app keeps its own nesting) ----
function sbNestTargets(c) {
  const folder = (x) => (x.folder || x.cwd || '').toLowerCase();
  const list = state.chats.filter((x) => x.session_id !== c.session_id && x.pc === c.pc && !x.archived && !x.hidden && !x.nest_parent && (x.desktop_id || x.started_here || x.pinned))
    .sort((a, b) => ((folder(b) === folder(c)) - (folder(a) === folder(c))) || lastAt(b).localeCompare(lastAt(a))).slice(0, 12);
  if (!list.length) return [{ label: 'No sessions to nest under', disabled: true }];
  const own = c.nest_parent || c.nest_detached;
  return [...list.map((x) => ({ label: x.title || 'Untitled', checked: c.nest_parent === x.session_id, act: () => sbNest(c, x.session_id) })),
    own && '-', own && { label: 'Use the desktop app’s nesting', act: () => sbNest(c, null) }];
}
async function sbNest(c, parent) {
  sbPatch([c.session_id], parent ? { nest_parent: parent, nest_detached: undefined } : parent === '' ? { nest_parent: undefined, nest_detached: true } : { nest_parent: undefined, nest_detached: undefined });
  if (parent) { state.openKids ||= new Set(); state.openKids.add(parent); renderList(); }
  if (!await sbSet('nest', c.session_id, { parent })) return;
  sbToast(parent ? `Nested under ${state.byId.get(parent)?.title || 'that session'}` : parent === '' ? 'Detached to top level' : 'Nesting reset');
}
// More → Transcript view for one chat (the open chat redraws at once).
function sbSetView(id, v) {
  if (state.chat?.session_id === id) return setViewMode(v || defaultView(), true);
  const m = ls.get('chatViews', {});
  if (v && v !== defaultView()) m[id] = v; else delete m[id];
  ls.set('chatViews', m);
}

// ---- rename: inline in the row or the header ----
async function sbRename(id, title) {
  title = String(title || '').replace(/\s+/g, ' ').trim();
  const c = state.byId.get(id);
  const old = c?.title ?? state.chat?.title;
  if (!title || title === old) return;
  if (c) c.title = title;
  if (state.chat?.session_id === id) { state.chat.title = title; sbSetHeaderTitle(); }
  renderList();
  try {
    const r = await api('/api/sidebar/rename', { method: 'POST', body: JSON.stringify({ session_id: id, title }) });
    if (!r.pc) sbToast(`Renamed in ChatLens only: ${r.detail || 'the PC did not answer.'}`);
  } catch (e) {
    if (c) c.title = old;
    if (state.chat?.session_id === id) { state.chat.title = old; sbSetHeaderTitle(); }
    renderList();
    sbToast(`Couldn’t rename: ${e.message}`);
  }
}
// An inline text box over a title; Enter keeps it, Escape or clicking away cancels.
function sbInlineEdit(host, value, onDone) {
  const inp = document.createElement('input');
  inp.type = 'text'; inp.className = 'sbRename'; inp.value = value; inp.maxLength = 200;
  inp.setAttribute('aria-label', 'Session name'); inp.dataset.testid = 'name-session';
  host.classList.add('renaming');
  host.appendChild(inp);
  state.sbRenaming = true;
  let done = false;
  const finish = (keep) => {
    if (done) return; done = true;
    state.sbRenaming = false;
    host.classList.remove('renaming');
    inp.remove();
    if (keep) onDone(inp.value); else renderList();
  };
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(false));
  inp.addEventListener('click', (e) => e.stopPropagation());
  inp.focus(); inp.select();
}
function sbStartRename(id) {
  const row = document.querySelector(`#chatList .item[data-id="${id}"]`);
  if (!row) { if (state.chat?.session_id === id) return sbStartHeaderRename(); return; }
  sbInlineEdit(row, state.byId.get(id)?.title || '', (v) => sbRename(id, v));
}

// ---- the row menu (right-click, long-press, or the … button), also the header's … ----
function sbChatFor(id) {
  const c = state.byId.get(id);
  if (c) return c;
  if (state.chat?.session_id === id) return { session_id: id, title: state.chat.title, updated: state.chat.updated, row: {}, prs: [] };
  return null;
}
function sessionMenu(c) {
  const id = c.session_id, r = sbRowOf(c);
  const working = r.state === 'running' || r.state === 'awaiting';
  const pr = mainPr(c);
  const sections = sbSections();
  const curView = ls.get('chatViews', {})[id] || null;
  const nested = !!sbParentOf(c, new Map(state.chats.map((x) => [x.session_id, x])), new Map(state.chats.filter((x) => x.desktop_id).map((x) => [x.desktop_id, x])));
  // More: the app's Copy session ID and Export, then ChatLens's own extras.
  const more = [
    { label: 'Copy session ID', act: () => sbCopyId(c) },
    { label: 'Export', act: () => sbExport(c) },
    '-',
    { label: 'Transcript view', sub: () => [
      ...VIEWS.map((v) => ({ label: VIEW_LABEL[v], checked: curView === v, act: () => sbSetView(id, v) })),
      '-',
      { label: `Default (${VIEW_LABEL[defaultView()]})`, checked: !curView, act: () => sbSetView(id, null) },
    ] },
    { label: 'Nest under', sub: () => sbNestTargets(c) },
    nested && { label: 'Detach to top level', act: () => sbNest(c, '') },
  ];
  // The app's row menu, in its order: Open in ›, Pin, Mark as unread, Rename, Move ›,
  // Fork, Continue in cloud, More ›, Archive, Delete; Open PR and Mark as completed only when they apply.
  return [
    pr && { label: 'Open PR', key: 'g', act: () => window.open(pr.url, '_blank', 'noopener') },
    { label: 'Open in', sub: () => [
      { label: 'Desktop app', key: '1', act: () => sbOpenInDesktop(c) },
      { label: 'New tab', key: '2', act: () => window.open(`${location.pathname}#/chat/${id}`, '_blank', 'noopener') },
    ] },
    '-',
    { label: c.pinned ? 'Unpin' : 'Pin', key: 'p', act: () => sbPin(c) },
    { label: r.unread ? 'Mark as read' : 'Mark as unread', key: 'u', disabled: working, reason: 'This session is still working or needs your input.', act: () => sbMarkUnread(c, !r.unread) },
    r.completable && { label: 'Mark as completed', key: 'u', act: () => sbComplete(c) },
    { label: 'Rename', key: 'r', act: () => sbStartRename(id) },
    { label: 'Move', sub: () => [
      ...sections.map((n) => ({ label: n, checked: c.group === n, act: () => (c.group === n ? null : sbMove(c, n)) })),
      sections.length && '-',
      { label: 'New section', act: () => sbNewSection(c) },
      c.group && { label: `Remove from ${c.group}`, act: () => sbMove(c, null) },
    ] },
    { label: 'Move to project', disabled: !!c._new, sub: () => projMenu(c) },
    '-',
    mqPhone.matches && state.chat?.session_id === id && { label: $('#chatHeader').classList.contains('tools-open') ? 'Hide find and view' : 'Find and view', act: toggleTools },
    { label: 'Fork', key: 'f', disabled: !!c._new, act: () => sbFork(c) },
    { label: 'Continue in cloud', disabled: true, reason: 'ChatLens can’t move a session to the cloud. Use the desktop app for this.' },
    { label: 'More', sub: () => more },
    '-',
    { label: c.archived ? 'Unarchive' : 'Archive', key: 'a', act: () => sbArchive(c, !c.archived) },
    c.hidden ? { label: 'Restore', act: () => { sbPatch([id], { hidden: undefined }); sbSet('hide', id, { on: false }); } }
      : { label: 'Delete', key: 'Backspace', keyLabel: 'Backspace', danger: true, act: (ev) => sbDelete(c, ev?.shiftKey) },
  ];
}

// A small menu: groups split by '-', single-letter keys while it is open, ▸ submenus
// beside it (a sheet from the bottom on a phone, where submenus open in place).
function sbOpenMenu(items, at, { label = 'Menu', onClose } = {}) {
  sbCloseMenu();
  const root = document.createElement('div');
  root.className = 'sbMenuLayer';
  document.body.appendChild(root);
  const phone = mqPhone.matches;
  const panels = [];
  const openedAt = Date.now();
  const clean = (list) => {
    const out = [];
    for (const x of list) { if (!x) continue; if (x === '-') { if (out.length && out.at(-1) !== '-') out.push('-'); } else out.push(x); }
    while (out.at(-1) === '-') out.pop();
    return out;
  };
  const draw = (list, level, anchorRect, title) => {
    panels.splice(level).forEach((p) => p.el.remove());
    const el = document.createElement('div');
    el.className = 'ctxMenu' + (phone ? ' sheet' : '');
    el.setAttribute('role', 'menu'); el.setAttribute('aria-label', title || label);
    const its = clean(list);
    if (!its.some((x) => x !== '-' && x.checked != null)) el.classList.add('noChecks'); // no tick column, like the app's row menu
    el.innerHTML = (phone && level ? '<button type="button" class="ctxItem back" data-back role="menuitem"><svg><use href="#i-back"/></svg><span class="l">Back</span></button><div class="ctxSep"></div>' : '')
      + its.map((x, k) => (x === '-' ? '<div class="ctxSep" role="separator"></div>'
        : `<button type="button" class="ctxItem ${x.danger ? 'danger' : ''}" role="${x.checked != null ? 'menuitemcheckbox' : 'menuitem'}" ${x.checked != null ? `aria-checked="${!!x.checked}"` : ''} data-k="${k}" ${x.disabled ? 'aria-disabled="true"' : ''} ${(x.disabled && x.reason) || x.title ? `title="${esc((x.disabled && x.reason) || x.title)}"` : ''}>`
          + `<span class="ck">${x.checked ? '<svg><use href="#i-check"/></svg>' : ''}</span><span class="l">${esc(x.label)}</span>`
          + (x.sub ? '<svg class="sub"><use href="#i-right"/></svg>' : x.key ? `<kbd>${esc(x.keyLabel || x.key.toUpperCase())}</kbd>` : x.note ? `<span class="nt">${esc(x.note)}</span>` : '') + '</button>')).join('');
    root.appendChild(el);
    const panel = { el, its, level };
    panels[level] = panel;
    if (!phone) {
      const w = el.offsetWidth, h = el.offsetHeight;
      let x = anchorRect ? anchorRect.right - 2 : at.x, y = anchorRect ? anchorRect.top - 4 : at.y;
      if (anchorRect && x + w > innerWidth - 6) x = anchorRect.left - w + 2;
      if (x + w > innerWidth - 6) x = innerWidth - w - 6;
      if (y + h > innerHeight - 6) y = Math.max(6, innerHeight - h - 6);
      el.style.left = Math.max(6, x) + 'px'; el.style.top = Math.max(6, y) + 'px';
    } else panels.slice(0, level).forEach((p) => p.el.classList.add('under'));
    el.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-back]')) { panels.splice(level).forEach((p) => p.el.remove()); panels[level - 1]?.el.classList.remove('under'); return; }
      const b = ev.target.closest('.ctxItem[data-k]');
      // The tap that opened it (a long press) can land on an item as the menu appears: ignore it.
      if (b && Date.now() - openedAt > 350) choose(panel, Number(b.dataset.k), b, ev);
    });
    if (!phone) el.addEventListener('mouseover', (ev) => {
      const b = ev.target.closest('.ctxItem[data-k]');
      if (!b) return;
      const x = its[Number(b.dataset.k)];
      if (x.sub && !x.disabled) { if (panels[level + 1]?.from !== b) openSub(panel, x, b); }
      else panels.splice(level + 1).forEach((p) => p.el.remove());
    });
    (el.querySelector('.ctxItem:not([aria-disabled])') || el).focus({ preventScroll: true });
    return panel;
  };
  const openSub = (panel, x, b) => { const p = draw(x.sub(), panel.level + 1, b.getBoundingClientRect(), x.label); p.from = b; };
  const choose = (panel, k, b, ev) => {
    const x = panel.its[k];
    if (!x || x === '-' || x.disabled) return;
    if (x.sub) return openSub(panel, x, b || panel.el.querySelector(`[data-k="${k}"]`));
    sbCloseMenu();
    x.act?.(ev);
  };
  const onKey = (ev) => {
    const top = panels.at(-1);
    if (!top) return;
    const btns = [...top.el.querySelectorAll('.ctxItem:not([aria-disabled])')];
    const at_ = btns.indexOf(document.activeElement);
    if (ev.key === 'Escape') { ev.preventDefault(); if (panels.length > 1) { panels.pop().el.remove(); panels.at(-1).el.classList.remove('under'); panels.at(-1).el.querySelector('.ctxItem')?.focus(); } else sbCloseMenu(); return; }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); const n = btns.length; btns[(Math.max(at_, ev.key === 'ArrowDown' ? -1 : 0) + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n]?.focus(); return; }
    if (ev.key === 'ArrowRight' && document.activeElement?.dataset.k) { const x = top.its[Number(document.activeElement.dataset.k)]; if (x?.sub) { ev.preventDefault(); openSub(top, x, document.activeElement); } return; }
    if (ev.key === 'ArrowLeft' && panels.length > 1) { ev.preventDefault(); panels.pop().el.remove(); return; }
    if (ev.key === 'Enter' || ev.key === ' ') { if (document.activeElement?.dataset.k) { ev.preventDefault(); choose(top, Number(document.activeElement.dataset.k), document.activeElement, ev); } return; }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const want = ev.key === 'Backspace' ? 'Backspace' : ev.key.length === 1 ? ev.key.toLowerCase() : null;
    const k = want && top.its.findIndex((x) => x && x !== '-' && !x.disabled && x.key === want);
    if (k >= 0) { ev.preventDefault(); choose(top, k, null, ev); }
  };
  const onDown = (ev) => { if (!ev.target.closest('.ctxMenu')) sbCloseMenu(); };
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  const onScroll = (ev) => { if (!ev.target.closest?.('.ctxMenu')) sbCloseMenu(); };
  window.addEventListener('resize', sbCloseMenu);
  document.addEventListener('scroll', onScroll, true);
  state.sbMenu = { root, close: () => {
    document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('resize', sbCloseMenu); document.removeEventListener('scroll', onScroll, true);
    root.remove(); onClose?.();
  } };
  if (phone) root.classList.add('sheetLayer');
  draw(items, 0, null, label);
}
function sbCloseMenu() { const m = state.sbMenu; state.sbMenu = null; m?.close(); }
function sbRowMenu(id, at, anchorEl) {
  const c = sbChatFor(id);
  if (!c) return;
  const row = anchorEl?.closest('.item');
  row?.classList.add('menuOpen');
  sbOpenMenu(sessionMenu(c), at, { label: `More options for ${c.title}`, onClose: () => row?.classList.remove('menuOpen') });
}

// Row buttons and gestures: …, the unread dot, right-click, long-press, double-click to rename.
$('#chatList').addEventListener('click', (e) => {
  if (e.target.closest('.sbRename')) { e.stopPropagation(); return; }
  const more = e.target.closest('[data-sb-more]');
  if (more) {
    e.stopPropagation(); e.preventDefault();
    const r = more.getBoundingClientRect();
    return sbRowMenu(more.dataset.sbMore, { x: r.left, y: r.bottom + 2 }, more);
  }
  const dot = e.target.closest('[data-sb-read]');
  if (dot) { e.stopPropagation(); e.preventDefault(); const c = state.byId.get(dot.dataset.sbRead); if (c) sbMarkUnread(c, false); return; }
  if (state.sbLongPressed) { state.sbLongPressed = false; e.stopPropagation(); e.preventDefault(); }
}, true);
$('#chatList').addEventListener('contextmenu', (e) => {
  const item = e.target.closest('.item[data-id]');
  if (!item || e.target.closest('.sbRename')) return;
  e.preventDefault();
  sbRowMenu(item.dataset.id, { x: e.clientX, y: e.clientY }, item);
});
$('#chatList').addEventListener('dblclick', (e) => {
  const t = e.target.closest('.item[data-id] .t');
  if (t) { e.preventDefault(); sbStartRename(t.closest('.item').dataset.id); }
});
(() => { // long-press on touch screens (iOS has no contextmenu event)
  let timer = null, start = null;
  $('#chatList').addEventListener('touchstart', (e) => {
    const item = e.target.closest('.item[data-id]');
    if (!item || e.touches.length > 1 || e.target.closest('.sbRename, button')) return;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    timer = setTimeout(() => { timer = null; state.sbLongPressed = true; navigator.vibrate?.(10); sbRowMenu(item.dataset.id, start, item); }, 480);
  }, { passive: true });
  const cancel = () => { clearTimeout(timer); timer = null; };
  $('#chatList').addEventListener('touchmove', (e) => { if (timer && start && Math.hypot(e.touches[0].clientX - start.x, e.touches[0].clientY - start.y) > 10) cancel(); }, { passive: true });
  $('#chatList').addEventListener('touchend', () => { cancel(); setTimeout(() => { state.sbLongPressed = false; }, 400); });
  $('#chatList').addEventListener('touchcancel', cancel);
})();

// ---- Group and sort ----
function sbGroupSortMenu() {
  const v = sbView();
  const radio = (label, on, act) => ({ label, checked: on, act });
  const isDefault = JSON.stringify({ group: v.group, sort: v.sort, dir: v.dir, meta: v.meta, sideChats: v.sideChats, emptyGroups: v.emptyGroups, hiddenSecs: v.hiddenSecs }) === JSON.stringify(SB_DEFAULT);
  const secs = sbSections();
  return [
    { label: 'Group by', sub: () => [
      radio('Date', v.group === 'date', () => setSbView({ group: 'date' })),
      radio('Folder', v.group === 'folder', () => setSbView({ group: 'folder' })),
      radio('None', v.group === 'none', () => setSbView({ group: 'none' })),
    ] },
    { label: 'Sort by', sub: () => [
      radio('Last updated', v.sort === 'updated', () => setSbView({ sort: 'updated', dir: 'desc' })),
      radio('Date created', v.sort === 'created', () => setSbView({ sort: 'created', dir: 'desc' })),
      radio('Name', v.sort === 'name', () => setSbView({ sort: 'name', dir: 'asc' })),
      '-',
      radio('Descending', v.dir === 'desc', () => setSbView({ dir: 'desc' })),
      radio('Ascending', v.dir === 'asc', () => setSbView({ dir: 'asc' })),
    ] },
    { label: 'Show', sub: () => [
      { label: 'Metadata', checked: !!v.meta, act: () => setSbView({ meta: !v.meta }) },
      { label: 'Side chats', checked: !!v.sideChats, act: () => setSbView({ sideChats: !v.sideChats }) },
      { label: 'Empty groups', checked: !!v.emptyGroups, act: () => setSbView({ emptyGroups: !v.emptyGroups }) },
      { label: 'Archived', checked: $('#showArchived').checked, act: () => { $('#showArchived').checked = !$('#showArchived').checked; ls.set('showArchived', $('#showArchived').checked); renderList(); } },
      secs.length && '-',
      secs.length && { label: 'Sections', disabled: true },
      ...secs.map((n) => ({ label: n, checked: !(v.hiddenSecs || []).includes(n), act: () => setSbView({ hiddenSecs: (v.hiddenSecs || []).includes(n) ? v.hiddenSecs.filter((x) => x !== n) : [...(v.hiddenSecs || []), n] }) })),
    ] },
    '-',
    { label: 'Reset to defaults', disabled: isDefault, reason: 'Grouping and sorting are already at their defaults.', act: () => { ls.set('sbView', {}); renderList(); } },
    { label: 'New section', act: () => sbNewSection(null) },
  ];
}
// ---- Search: a row like the others that turns into the box, and back once it's empty ----
function openSearch() {
  $('#btnSearch').classList.add('hidden'); $('#searchRow').classList.remove('hidden');
  $('#q').focus(); $('#q').select();
}
function closeSearch() {
  if ($('#q').value.trim() || state.searchResults) return;
  $('#btnSearch').classList.remove('hidden'); $('#searchRow').classList.add('hidden');
}
$('#btnSearch').onclick = openSearch;
$('#searchRow').addEventListener('focusout', (e) => { if (!$('#searchRow').contains(e.relatedTarget) && document.hasFocus()) closeSearch(); });

// ---- More: what the list shows ----
function sbSetFilter(id, v) {
  const el = $('#' + id);
  if (el.type === 'checkbox') el.checked = v; else el.value = v;
  el.dispatchEvent(new Event('change'));
}
const sbFolderName = (o) => baseName(o.textContent.replace(/ \(\d+\)$/, '').replace(/[\\/]+$/, ''));
function sbMoreMenu() {
  const folder = $('#project').value;
  return [
    { label: 'Folder', sub: () => [
      { label: 'All folders', checked: !folder, act: () => sbSetFilter('project', '') }, '-',
      ...[...$('#project').options].slice(1).map((o) => ({ label: sbFolderName(o), title: o.textContent, checked: o.value === folder, act: () => sbSetFilter('project', o.value) })),
    ] },
    { label: 'Group and sort', sub: () => sbGroupSortMenu() },
    '-',
    { label: 'Show archived', checked: $('#showArchived').checked, act: () => sbSetFilter('showArchived', !$('#showArchived').checked) },
    { label: 'Show all transcripts', title: 'Every transcript on the PC, including ones the desktop app folds into a chat or never showed', checked: $('#showForks').checked, act: () => sbSetFilter('showForks', !$('#showForks').checked) },
  ];
}
$('#btnMore').onclick = () => {
  const b = $('#btnMore'), r = b.getBoundingClientRect();
  b.setAttribute('aria-expanded', 'true');
  sbOpenMenu(sbMoreMenu(), { x: r.right + 4, y: r.top }, { label: 'More', onClose: () => b.setAttribute('aria-expanded', 'false') });
};
function drawSbChips() {
  const o = $('#project').selectedOptions[0], chips = [];
  if (o?.value) chips.push(['project', sbFolderName(o), o.textContent]);
  if ($('#showArchived').checked) chips.push(['showArchived', 'Archived', 'Archived chats are in the list']);
  if ($('#showForks').checked) chips.push(['showForks', 'All transcripts', 'Every transcript on the PC is in the list']);
  const html = chips.map(([id, name, tip]) => `<button type="button" class="sbChip" data-off="${id}" title="${esc(tip)} · Click to turn off" aria-label="${esc(name)}: turn off"><span>${esc(name)}</span><svg><use href="#i-close"/></svg></button>`).join('');
  if ($('#sbChips')._html !== html) { $('#sbChips').innerHTML = html; $('#sbChips')._html = html; }
}
$('#sbChips').addEventListener('click', (e) => { const b = e.target.closest('[data-off]'); if (b) sbSetFilter(b.dataset.off, b.dataset.off === 'project' ? '' : false); });

// ---- unread: a turn that ended while the chat wasn't on screen ----
// The open chat counts as seen (on a phone, only while its screen is showing).
function sbNoteViewed() {
  const c = state.chat;
  if (!c || (c._new && !state.byId?.has(c.session_id)) || c.subagent || document.visibilityState !== 'visible') return;
  if (mqPhone.matches && document.body.dataset.view !== 'chat') return;
  if (state.sbKeepUnread === c.session_id) return;
  const li = state.byId.get(c.session_id);
  const upd = li?.updated || c.updated;
  state.sbSeen ||= new Map();
  if (state.sbSeen.get(c.session_id) === upd && !li?.row?.unread) return;
  state.sbSeen.set(c.session_id, upd);
  if (li?.row?.unread) sbPatch([c.session_id], (x) => ({ row: sbRow(x, { state: 'idle', unread: undefined, explicitUnread: undefined }) }));
  api('/api/sidebar/seen', { method: 'POST', body: JSON.stringify({ session_id: c.session_id, updated: upd }) }).catch(() => {});
}
document.addEventListener('visibilitychange', sbNoteViewed);

// ---- toast with Undo (Ctrl+Z while it shows) ----
function sbToast(text, undo) {
  let el = $('#sbToast');
  if (!el) { el = document.createElement('div'); el.id = 'sbToast'; el.className = 'sbToast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  clearTimeout(state.sbToastTimer);
  el.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button" class="linkish" data-undo>Undo</button>' : ''}`;
  el.classList.add('show');
  state.sbUndo = undo || null;
  // Gone means gone: hidden, emptied (so screen readers and later looks don't find it), Undo spent.
  const hide = () => { clearTimeout(state.sbToastTimer); el.classList.remove('show'); state.sbUndo = null; state.sbToastTimer = setTimeout(() => { if (!el.classList.contains('show')) el.innerHTML = ''; }, 200); };
  if (undo) el.querySelector('[data-undo]').onclick = () => { const u = state.sbUndo; hide(); u?.(); };
  state.sbToastTimer = setTimeout(hide, 6000);
}
document.addEventListener('keydown', (e) => {
  if (!state.sbUndo || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return;
  if (e.target.closest?.('input, textarea, [contenteditable]')) return;
  e.preventDefault();
  $('#sbToast [data-undo]')?.click();
});

// ---- a small dialog: confirm, or ask for a name ----
function sbDialog({ title, body = '', ok = 'OK', danger = false, input = null, value = '' }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'sbDlgWrap';
    wrap.innerHTML = `<div class="sbDlg" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h3>${esc(title)}</h3>${body ? `<p>${esc(body)}</p>` : ''}${input ? `<input type="text" class="sbDlgInput" aria-label="${esc(input)}" placeholder="${esc(input)}" value="${esc(value)}" maxlength="60">` : ''}<div class="sbDlgBtns"><button type="button" data-no>Cancel</button><button type="button" class="${danger ? 'danger' : 'primary'}" data-yes>${esc(ok)}</button></div></div>`;
    document.body.appendChild(wrap);
    const inp = wrap.querySelector('input');
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', key, true); resolve(v); };
    const yes = () => done(input ? inp.value : true);
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(input ? null : false); } else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); yes(); } };
    document.addEventListener('keydown', key, true);
    wrap.querySelector('[data-no]').onclick = () => done(input ? null : false);
    wrap.querySelector('[data-yes]').onclick = yes;
    wrap.addEventListener('pointerdown', (e) => { if (e.target === wrap) done(input ? null : false); });
    (inp || wrap.querySelector('[data-yes]')).focus();
  });
}

// ---------------- header: rename in place, the … session menu, working spinner, branch row ----------------
function sbSetHeaderTitle() {
  const c = state.chat;
  if (!c) return;
  $('#chatTitle').textContent = c.subagent ? `${c.title} › ${c.subagent_description || c.subagent}` : c.title;
  updateLivePill();
  renderHeaderExtras();
}
function sbStartHeaderRename() {
  const c = state.chat;
  if (!c || c.subagent || c._new) return;
  const line = $('#hdrLine');
  sbInlineEdit(line, c.title || '', (v) => sbRename(c.session_id, v));
}
// The fixed prompts the desktop app's branch row sends.
const BRANCH_PROMPTS = {
  commit: 'Commit the working tree changes with a sensible message.',
  pr: 'Create a pull request for these changes.',
  draft: 'Create a draft pull request for these changes.',
};
function sbSendPrompt(text) {
  const c = state.chat;
  if (!c || c.subagent) return;
  if (state.pending && !state.pending.done) return replyNotice('Available once Claude finishes this turn.', true);
  if (state.replyMode !== 'continue') setReplyMode('continue');
  $('#reply').value = text;
  autoGrow($('#reply')); updateSendButton();
  $('#replyBar').requestSubmit();
}
function sbChatEdits(c) {
  let add = 0, del = 0;
  for (const e of c.entries || []) {
    if (e.dead || e.sidechain || e.role !== 'assistant') continue;
    for (const t of e.tools || []) if (t.stat && !/[\\/]\.claude[\\/]/.test(t.stat.file)) { add += t.stat.add || 0; del += t.stat.del || 0; }
  }
  return { add, del };
}
function renderHeaderExtras() {
  const c = state.chat;
  const head = $('#chatHeader');
  if (!c || !head) return;
  const title = $('#chatTitle');
  // Title, … and the spinner on one line.
  let line = $('#hdrLine');
  if (!line) {
    line = document.createElement('div');
    line.id = 'hdrLine'; line.className = 'hdrLine';
    title.replaceWith(line);
    line.appendChild(title);
    line.insertAdjacentHTML('beforeend', '<i class="hdrSpin hidden" title="Working…" aria-label="Working…"></i><button type="button" id="hdrMore" class="icon hdrMore" data-testid="session-title-menu"><svg><use href="#i-more"/></svg></button>');
    title.tabIndex = 0;
    title.setAttribute('role', 'button');
    title.addEventListener('click', (e) => { if (!e.target.closest('.livePill')) sbStartHeaderRename(); });
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sbStartHeaderRename(); } });
    const menu = (at) => { const cur = state.chat && sbChatFor(state.chat.session_id); if (cur) sbOpenMenu(sessionMenu(cur), at, { label: `More options for ${cur.title}` }); };
    title.addEventListener('contextmenu', (e) => { e.preventDefault(); menu({ x: e.clientX, y: e.clientY }); });
    $('#hdrMore').addEventListener('click', () => { const r = $('#hdrMore').getBoundingClientRect(); menu({ x: r.left, y: r.bottom + 4 }); });
  }
  const li = state.byId.get(c.session_id);
  const sub = !!c.subagent || !!c._new;
  title.title = title.scrollWidth > title.clientWidth ? c.title : 'Rename';
  title.classList.toggle('renamable', !sub);
  $('#hdrMore').classList.toggle('hidden', sub);
  $('#hdrMore').setAttribute('aria-label', `More options for ${c.title}`);
  const busy = (li && sbRowOf(li).state === 'running') || li?.live?.status === 'busy' || !!(state.pending && !state.pending.done && state.pending.sessionId === c.session_id);
  line.querySelector('.hdrSpin').classList.toggle('hidden', !busy);
  head.classList.toggle('hdrBusy', busy);
  requestAnimationFrame(() => $('#viewer').style.setProperty('--hdr-h', head.offsetHeight + 10 + 'px')); // announcements sit below the header, not over the find box
  // Branch row: branch, +A −D (opens Changes), then one button that fits the state:
  // the PR, Commit (uncommitted changes), or Create PR ▾ (a branch ahead of its base).
  if (!sub) gitWatch(c, busy);
  const g = sub ? null : gitFor(c.session_id);
  const repo = g?.repo === true;
  const branch = repo ? g.branch : g?.repo === false ? null : (c.git_branch && c.git_branch !== 'HEAD' ? c.git_branch : null);
  // In a repo the chip is the real working tree; elsewhere it is Claude's own edits.
  const mine = sbChatEdits(c);
  const add = repo ? g.add : mine.add, del = repo ? g.del : mine.del;
  const dirty = repo ? g.count > 0 : !!(add || del);
  let br = $('#branchRow');
  if (sub || (!branch && !(g?.repo === false && dirty))) { br?.remove(); return; }
  if (!br) {
    br = document.createElement('div');
    br.id = 'branchRow'; br.className = 'branchRow'; br.setAttribute('aria-label', 'Repository and pull request controls');
    head.querySelector('.titleRow').after(br);
    br.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.getAttribute('aria-disabled') === 'true') return;
      if (b.dataset.br === 'diff') return openChangesView();
      if (b.dataset.br === 'commit') return sbSendPrompt(BRANCH_PROMPTS.commit);
      if (b.dataset.br === 'pr') return sbSendPrompt(BRANCH_PROMPTS.pr);
      if (b.dataset.br === 'prmenu') {
        const r = b.getBoundingClientRect(), cur = state.byId.get(state.chat?.session_id), gi = gitFor(state.chat?.session_id);
        const ghRepo = gi?.github || cur?.prs?.find((p) => p.repo)?.repo;
        const name = gi?.branch || state.chat.git_branch;
        sbOpenMenu([
          { label: 'Create PR', checked: true, act: () => sbSendPrompt(BRANCH_PROMPTS.pr) },
          { label: 'Create draft PR', checked: false, act: () => sbSendPrompt(BRANCH_PROMPTS.draft) },
          ghRepo && '-',
          ghRepo && { label: 'Manually create PR', act: () => window.open(`https://github.com/${ghRepo}/compare/${gi?.base ? encodeURIComponent(gi.base) + '...' : ''}${encodeURIComponent(name)}?expand=1`, '_blank', 'noopener') },
        ], { x: r.left, y: r.bottom + 4 }, { label: 'More PR options' });
      }
    });
  }
  const pr = li && mainPr(li);
  const open = pr && /open|draft/i.test(pr.state || 'open');
  const wait = busy ? 'Available once Claude finishes this turn.' : '';
  const dis = (why) => (why ? `aria-disabled="true" title="${esc(why)}"` : '');
  const prWhy = !repo ? '' : !g.remote ? 'Add a GitHub remote to create a pull request' : g.onBase ? 'Already on the base branch — check out a feature branch first' : g.base && !g.baseAhead ? 'No changes to create a PR from' : '';
  let action = '';
  if (open) action = `<a class="brPr ${prState(pr)[2]}" href="${esc(pr.url)}" target="_blank" rel="noopener"><svg><use href="#i-${prState(pr)[1]}"/></svg>#${esc(pr.n)} · ${prState(pr)[0]}</a>`;
  else if (dirty && (repo || !g)) action = `<button type="button" class="brBtn primary" data-br="commit" ${dis(wait)}>Commit</button>`;
  else if (repo && !(g.onBase && !g.remote)) {
    const why = wait || prWhy;
    action = `<span class="brSplit"><button type="button" class="brBtn" data-br="pr" ${dis(why)}>Create PR</button><button type="button" class="brBtn brCaret" data-br="prmenu" aria-label="More PR options" ${dis(why)}><svg><use href="#i-down"/></svg></button></span>`;
  }
  const where = repo ? [g.branch, g.upstream && `tracking ${g.upstream}`, g.ahead && `${g.ahead} to push`, g.behind && `${g.behind} behind`, g.base && !g.onBase && `${g.baseAhead} commit${g.baseAhead === 1 ? '' : 's'} ahead of ${g.base}`].filter(Boolean).join(' · ') : branch || '';
  const label = branch ? `<svg><use href="#i-branch"/></svg>${esc(branch)}` : `<svg><use href="#i-doc"/></svg>${esc(li ? folderLabel(li) : baseName(c.cwd || ''))}`;
  const chipTip = repo ? `Uncommitted changes: ${g.count} file${g.count === 1 ? '' : 's'}` : 'Claude’s edits in this chat';
  br.innerHTML = `<span class="brName" title="${esc(where || (g?.repo === false ? 'Not a git repository' : ''))}">${label}${repo && g.ahead ? `<span class="brAhead" title="${g.ahead} commit${g.ahead === 1 ? '' : 's'} not pushed">↑${g.ahead}</span>` : ''}</span>`
    + (add || del || (repo && g.count) ? `<button type="button" class="brDiff" data-br="diff" title="${esc(chipTip)}"><span class="add">+${add}</span><span class="del">−${del}</span></button>` : '')
    + '<span class="fill"></span>' + action;
}
