// ChatLens right-side panes, like the desktop app's: Changes, Background tasks and Plan open
// beside the chat (full screen on a phone), as tabs of one pane. Also the git facts the
// header's branch row shows. Loaded after app.js and uses its helpers ($, api, esc, md, state...).

// ---------------- git in the chat's folder (asked on its PC, cached briefly) ----------------
state.git = new Map(); // session id -> { at, d, p }
function gitFor(sid) { return state.git.get(sid)?.d || null; }
function gitRefresh(sid, force) {
  const hit = state.git.get(sid);
  if (hit?.p || (!force && hit && Date.now() - hit.at < 20e3)) return hit.p || Promise.resolve(hit.d);
  const ent = { at: Date.now(), d: hit?.d || null, p: null };
  ent.p = api(`/api/chat/${sid}/git?what=status${force ? '&fresh=1' : ''}`)
    .then((d) => { ent.d = d.ok === false ? (hit?.d || null) : d; ent.err = d.ok === false ? d.detail : null; })
    .catch((e) => { ent.err = e.message; })
    .finally(() => { ent.p = null; ent.at = Date.now(); if (state.chat?.session_id === sid) { renderHeaderExtras(); if (paneOn('diff') && state.diffScope === 'uncommitted' && force) loadChanges(); } });
  state.git.set(sid, ent);
  return ent.p;
}
// The header asks on every redraw; a turn that just finished asks again at once.
state.gitBusy = new Map();
function gitWatch(c, busy) {
  if (!c || c._new || c.subagent) return;
  const was = state.gitBusy.get(c.session_id);
  state.gitBusy.set(c.session_id, busy);
  gitRefresh(c.session_id, was && !busy);
}

// ---------------- the pane: tabs, close, expand, resize ----------------
const PANES = { diff: 'Changes', tasks: 'Background tasks', plan: 'Plan' };
state.panes = [];      // open tabs, in order
state.paneKind = null; // the tab on screen
const paneOn = (k) => !!state.paneKind && (!k || state.paneKind === k);
const changesOpen = () => paneOn('diff');
function openPane(kind, opts = {}) {
  const c = state.chat;
  if (!c || c._new || !PANES[kind]) return;
  if (!state.panes.includes(kind)) state.panes.push(kind);
  const wasOpen = !!state.paneKind;
  state.paneKind = kind;
  // On a phone the pane is a screen of its own (Back closes it); the side panel gives way.
  if (mqPhone.matches) {
    if (claudeIsOpen()) closeClaude(true);
    document.body.dataset.view = 'chat';
    if (!history.state?.pane) history.pushState({ pane: 1 }, '');
  } else if (document.body.classList.contains('claude-open')) closeClaude();
  document.body.classList.add('pane-open');
  closeToc();
  drawPane();
  if (!wasOpen) announcePane(`Opened ${PANES[kind]}`);
  if (kind === 'diff') loadChanges(opts);
  else if (kind === 'plan') loadPlan();
  else if (kind === 'tasks') loadTasks();
}
function closePane(kind = state.paneKind, fromPop) {
  if (!kind || !state.panes.includes(kind)) return;
  state.panes = state.panes.filter((k) => k !== kind);
  if (state.paneKind === kind) state.paneKind = state.panes.at(-1) || null;
  if (!state.paneKind) {
    document.body.classList.remove('pane-open', 'pane-expanded');
    if (!fromPop && history.state?.pane) history.back();
    announcePane(`Closed ${PANES[kind]}`);
  }
  drawPane();
  if (state.paneKind === 'diff') loadChanges();
  else if (state.paneKind === 'plan') loadPlan();
  else if (state.paneKind === 'tasks') loadTasks();
}
function closeAllPanes(fromPop) {
  state.panes = []; state.paneKind = null;
  document.body.classList.remove('pane-open', 'pane-expanded');
  if (!fromPop && history.state?.pane) history.back();
  drawPane();
}
// Old names the rest of the page uses.
function openChanges(focus) { openPane('diff', Array.isArray(focus) ? { focus, scope: 'all' } : focus && typeof focus === 'object' && !(focus instanceof Event) ? focus : {}); }
function closeChanges(fromPop) { if (fromPop === true) return; closePane('diff'); }
function openChangesView() { const g = state.chat && gitFor(state.chat.session_id); openChanges({ scope: g?.repo ? 'uncommitted' : 'all' }); }
function drawPane() {
  const host = $('#pane');
  host.classList.toggle('hidden', !state.paneKind);
  $('#paneTabs').innerHTML = state.panes.map((k) => `<button type="button" role="tab" class="paneTab ${k === state.paneKind ? 'on' : ''}" aria-selected="${k === state.paneKind}" data-tab="${k}">${esc(PANES[k])}${k === 'tasks' && taskCount() ? ` <span class="paneCount">${taskCount()}</span>` : ''}</button>`).join('');
  for (const b of host.querySelectorAll('.paneBody')) b.classList.toggle('hidden', b.dataset.pane !== state.paneKind);
  const exp = document.body.classList.contains('pane-expanded');
  $('#paneExpand').setAttribute('aria-label', exp ? 'Collapse pane' : 'Expand pane');
  $('#paneExpand').title = `${exp ? 'Collapse pane' : 'Expand pane'} (Ctrl+Shift+\\)`;
  $('#paneExpand').classList.toggle('on', exp);
  $('#btnViews')?.classList.toggle('on', !!state.paneKind);
}
function announcePane(text) { const a = $('#paneAnnounce'); if (a) a.textContent = text; }
function togglePaneExpand() {
  if (!state.paneKind) return;
  document.body.classList.toggle('pane-expanded');
  drawPane();
}
$('#pane').addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab]');
  if (t) { state.paneKind = t.dataset.tab; drawPane(); return openPane(t.dataset.tab); }
  if (e.target.closest('#paneClose')) return closePane();
  if (e.target.closest('#paneExpand')) return togglePaneExpand();
});
window.addEventListener('popstate', (e) => { if (!e.state?.pane && state.paneKind && mqPhone.matches) closeAllPanes(true); });
// Drag the pane's left edge to make it wider or narrower (kept for next time).
(() => {
  const grip = $('#paneGrip');
  const setW = (w) => document.documentElement.style.setProperty('--pane-w', `${Math.round(w)}px`);
  if (ls.get('paneW', 0)) setW(ls.get('paneW', 0));
  grip.addEventListener('pointerdown', (e) => {
    if (mqPhone.matches) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const right = $('#pane').getBoundingClientRect().right;
    const move = (ev) => setW(Math.max(340, Math.min(right - ev.clientX, innerWidth - 640)));
    const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); ls.set('paneW', $('#pane').offsetWidth); };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
  });
  grip.addEventListener('dblclick', () => { document.documentElement.style.removeProperty('--pane-w'); ls.set('paneW', 0); });
})();
// Shortcuts: Ctrl+Shift+D Changes, Ctrl+\ close the pane, Ctrl+Shift+\ expand it, Escape on a phone goes back.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || !state.chat) return;
  if (e.shiftKey && e.code === 'KeyD') { e.preventDefault(); return paneOn('diff') ? closePane('diff') : openChanges({}); }
  if (e.code === 'Backslash' && state.paneKind) { e.preventDefault(); return e.shiftKey ? togglePaneExpand() : closePane(); }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !state.paneKind || $('#lightbox:not(.hidden)') || state.sbMenu) return;
  if (mqPhone.matches || document.body.classList.contains('pane-expanded') || e.target.closest?.('#pane')) closePane();
});
// A different chat: the open panes show that one.
function panesChatChanged() {
  if (!state.chat || state.chat._new) return closeAllPanes(true);
  state.changes = null;
  if (state.paneKind === 'diff') loadChanges({});
  else if (state.paneKind === 'plan') loadPlan();
  else if (state.paneKind === 'tasks') loadTasks();
  drawPane();
}
// The chat grew or finished: keep an open Plan or Background tasks pane current.
let paneTimer = null;
function panesRefreshSoon() {
  if (!state.paneKind || state.paneKind === 'diff') return;
  clearTimeout(paneTimer);
  paneTimer = setTimeout(() => { if (state.paneKind === 'plan') loadPlan(true); else if (state.paneKind === 'tasks') loadTasks(true); }, 1500);
}

// ---------------- Views menu in the header ----------------
function taskCount() {
  const bg = state.details?.sid === state.chat?.session_id ? state.details.d.background || [] : [];
  return bg.filter((b) => b.status === 'running').length;
}
function hasPlan() { return !!(state.chat?.entries || []).some((e) => !e.dead && (e.tools || []).some((t) => t.name === 'ExitPlanMode')) || !!planPrompt(); }
function viewsMenu() {
  const bg = state.details?.sid === state.chat?.session_id ? state.details.d.background || [] : [];
  const run = taskCount();
  return [
    { label: 'Changes', checked: paneOn('diff'), key: 'ctrl+shift+d', keyLabel: 'Ctrl+Shift+D', act: () => (paneOn('diff') ? closePane('diff') : openChanges({})) },
    { label: `Background tasks${run ? ` (${run})` : bg.length ? ` (${bg.length})` : ''}`, checked: paneOn('tasks'), act: () => (paneOn('tasks') ? closePane('tasks') : openPane('tasks')) },
    { label: 'Plan', checked: paneOn('plan'), disabled: !hasPlan(), reason: 'Claude hasn’t proposed a plan in this chat.', act: () => (paneOn('plan') ? closePane('plan') : openPane('plan')) },
    '-',
    state.paneKind && { label: document.body.classList.contains('pane-expanded') ? 'Collapse pane' : 'Expand pane', key: 'ctrl+shift+\\', keyLabel: 'Ctrl+Shift+\\', act: togglePaneExpand },
    state.paneKind && { label: 'Close pane', key: 'ctrl+\\', keyLabel: 'Ctrl+\\', act: () => closePane() },
  ];
}
(() => {
  const b = document.createElement('button');
  b.type = 'button'; b.id = 'btnViews'; b.className = 'icon'; b.title = 'Views'; b.setAttribute('aria-label', 'Views'); b.setAttribute('aria-haspopup', 'menu');
  b.innerHTML = '<svg><use href="#i-views"/></svg>';
  $('#chatHeader .actions').prepend(b);
  b.addEventListener('click', () => { const r = b.getBoundingClientRect(); sbOpenMenu(viewsMenu(), { x: r.right - 230, y: r.bottom + 4 }, { label: 'Views' }); });
})();

// ---------------- diffs: unified or side by side ----------------
// ops: [type, text, oldNo, newNo] with type '=', '-', '+', or '@' (a hunk break).
state.diffSplit = ls.get('diffSplit', false);
function opsFromEdit(o, n, numbered) {
  let a = 0, b = 0;
  return lineOps(diffLines(o), diffLines(n)).map(([t, l]) => {
    if (t !== '+') a++;
    if (t !== '-') b++;
    return [t, l, numbered && t !== '+' ? a : null, numbered && t !== '-' ? b : null];
  });
}
// A unified patch (git diff / git show) split into files with their lines.
function parsePatch(patch) {
  const files = [];
  let f = null, a = 0, b = 0;
  for (const line of String(patch || '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = / b\/(.*)$/.exec(line);
      f = { path: m ? m[1] : line.slice(11), status: 'modified', add: 0, del: 0, ops: [] };
      files.push(f);
      continue;
    }
    if (!f) continue;
    if (line.startsWith('new file')) { f.status = 'new'; continue; }
    if (line.startsWith('deleted file')) { f.status = 'deleted'; continue; }
    if (line.startsWith('Binary files') || line === 'GIT binary patch') { f.binary = true; continue; }
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ') || line.startsWith('old mode') || line.startsWith('new mode') || line.startsWith('similarity') || line.startsWith('rename ')) continue;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) { a = Number(h[1]); b = Number(h[2]); f.ops.push(['@', h[3].trim(), a, b]); continue; }
    if (line.startsWith('\\')) continue; // "\ No newline at end of file"
    const t = line[0];
    if (t === '+') { f.ops.push(['+', line.slice(1), null, b++]); f.add++; }
    else if (t === '-') { f.ops.push(['-', line.slice(1), a++, null]); f.del++; }
    else if (t === ' ') f.ops.push(['=', line.slice(1), a++, b++]);
  }
  return files;
}
// Changed words: each removed line paired with the added line in the same spot.
function markWords(ops) {
  const html = ops.map((x) => esc(x[1]));
  for (let k = 0; k < ops.length;) {
    if (ops[k][0] !== '-') { k++; continue; }
    let d = k; while (d < ops.length && ops[d][0] === '-') d++;
    let p = d; while (p < ops.length && ops[p][0] === '+') p++;
    for (let x = 0; x < Math.min(d - k, p - d); x++) [html[k + x], html[d + x]] = wordMarks(ops[k + x][1], ops[d + x][1]);
    k = p;
  }
  return html;
}
const PANE_DIFF_MAX = 2500;
function paneDiffHTML(ops, split = state.diffSplit) {
  if (!ops.length) return '<div class="diff"><div class="dr ctx"><span class="ds"> </span><span class="dc muted">(no change)</span></div></div>';
  const html = markWords(ops);
  const num = (n) => `<span class="dn">${n ?? ''}</span>`;
  const sign = (t) => (t === '-' ? '−' : t === '+' ? '+' : ' ');
  const cls = (t) => (t === '-' ? 'del' : t === '+' ? 'add' : 'ctx');
  let out = '', rows = 0;
  const hunk = (x) => `<div class="dHunk">${x[1] ? esc(x[1]) : '⋯'}</div>`;
  // Long unchanged stretches fold into "Show N unmodified lines".
  const ctxRun = (k, z, line) => {
    const keepHead = k === 0 || ops[k - 1][0] === '@' ? 0 : 3, keepTail = z === ops.length || ops[z]?.[0] === '@' ? 0 : 3;
    const hide = z - k - keepHead - keepTail;
    if (hide < 4) { let s = ''; for (let x = k; x < z; x++) s += line(x); return s; }
    let s = '', hid = '';
    for (let x = k; x < k + keepHead; x++) s += line(x);
    for (let x = k + keepHead; x < z - keepTail; x++) hid += line(x);
    s += `<button type="button" class="dFold">Show ${hide} unmodified line${hide > 1 ? 's' : ''}</button><div class="dHid hidden">${hid}</div>`;
    for (let x = z - keepTail; x < z; x++) s += line(x);
    return s;
  };
  if (!split) {
    const line = (k) => { rows++; const [t, , a, b] = ops[k]; return `<div class="dr ${cls(t)}">${num(a)}${num(b)}<span class="ds">${sign(t)}</span><span class="dc">${html[k] || ' '}</span></div>`; };
    for (let k = 0; k < ops.length;) {
      if (rows >= PANE_DIFF_MAX) { out += `<div class="dMore">… ${ops.length - k} more lines</div>`; break; }
      if (ops[k][0] === '@') { if (k) out += hunk(ops[k]); k++; continue; }
      if (ops[k][0] !== '=') { out += line(k); k++; continue; }
      let z = k; while (z < ops.length && ops[z][0] === '=') z++;
      out += ctxRun(k, z, line); k = z;
    }
    return `<div class="diff paneDiff uni"><div class="dRows">${out}</div></div>`;
  }
  // Side by side: old on the left, new on the right; a change's removed and added lines share rows.
  const side = (k, t) => (k == null ? '<div class="sc blank"></div>' : `<div class="sc ${cls(t)}">${num(t === '+' ? ops[k][3] : ops[k][2])}<span class="dc">${html[k] || ' '}</span></div>`);
  const ctxLine = (k) => { rows++; const c = `<span class="dc">${html[k] || ' '}</span>`; return `<div class="sr"><div class="sc ctx">${num(ops[k][2])}${c}</div><div class="sc ctx">${num(ops[k][3])}${c}</div></div>`; };
  for (let k = 0; k < ops.length;) {
    if (rows >= PANE_DIFF_MAX) { out += `<div class="dMore">… ${ops.length - k} more lines</div>`; break; }
    if (ops[k][0] === '@') { if (k) out += hunk(ops[k]); k++; continue; }
    if (ops[k][0] === '=') { let z = k; while (z < ops.length && ops[z][0] === '=') z++; out += ctxRun(k, z, ctxLine); k = z; continue; }
    let d = k; while (d < ops.length && ops[d][0] === '-') d++;
    let p = d; while (p < ops.length && ops[p][0] === '+') p++;
    for (let x = 0; x < Math.max(d - k, p - d); x++) { rows++; out += `<div class="sr">${side(k + x < d ? k + x : null, '-')}${side(d + x < p ? d + x : null, '+')}</div>`; }
    k = p;
  }
  return `<div class="diff paneDiff split"><div class="dRows">${out}</div></div>`;
}
// One Claude edit (Edit / MultiEdit / Write / NotebookEdit input) as lines.
function editOps(name, raw) {
  let inp;
  try { inp = JSON.parse(raw); } catch { return null; }
  const blocks = name === 'MultiEdit' ? (inp.edits || []).map((x) => [x.old_string, x.new_string])
    : name === 'Edit' ? [[inp.old_string, inp.new_string]]
    : [['', inp.content ?? inp.new_source ?? '']];
  const out = [];
  blocks.forEach(([o, n], k) => { if (k) out.push(['@', '', null, null]); out.push(...opsFromEdit(o, n, name === 'Write')); });
  return out;
}

// ---------------- Changes pane ----------------
// Scopes, like the desktop app's: Uncommitted changes (git, in the chat's folder), All changes
// (every edit Claude made in this chat), Commits (the branch's recent commits).
const SCOPES = { uncommitted: 'Uncommitted changes', all: 'All changes', commits: 'Commits' };
state.diffScope = null;
const num2 = (a, d) => `<span class="add">+${a}</span><span class="del">−${d}</span>`;
function drawScopes(repo) {
  const sel = $('#diffScope');
  const keys = repo ? ['uncommitted', 'all', 'commits'] : ['all'];
  sel.innerHTML = keys.map((k) => `<option value="${k}" ${k === state.diffScope ? 'selected' : ''}>${SCOPES[k]}</option>`).join('');
  sel.disabled = keys.length < 2;
  sel.setAttribute('aria-label', `Diff scope: ${SCOPES[state.diffScope]}`);
  sel.title = repo ? 'Diff scope' : 'This folder isn’t a git repository, so only Claude’s own edits can be shown.';
  document.querySelectorAll('#diffMode [data-split]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.split === '1') === String(!!state.diffSplit)));
}
async function loadChanges(opts = {}) {
  const c = state.chat;
  if (!c || c._new) return;
  const sid = c.session_id;
  const body = $('#changesBody');
  if (opts.scope) state.diffScope = opts.scope;
  let g = gitFor(sid);
  if (!g && !state.git.get(sid)?.err) { body.innerHTML = '<div class="muted chEmpty">Loading…</div>'; await gitRefresh(sid).catch(() => {}); g = gitFor(sid); }
  if (state.chat?.session_id !== sid) return;
  const repo = !!g?.repo;
  if (!state.diffScope || (!repo && state.diffScope !== 'all')) state.diffScope = repo && g.count ? 'uncommitted' : 'all';
  drawScopes(repo);
  state.changes = { sid, scope: state.diffScope };
  $('#changesSum').textContent = '';
  $('#changesAll').classList.add('hidden');
  body.innerHTML = '<div class="muted chEmpty">Loading…</div>';
  if (state.diffScope === 'all') return loadClaudeChanges(sid, opts.focus);
  if (state.diffScope === 'commits') return loadCommits(sid);
  return loadUncommitted(sid);
}
function fileRowHTML(f, key, extra = '') {
  const name = baseName(f.path), dir = f.path.slice(0, Math.max(0, f.path.length - name.length - 1));
  const tag = f.status === 'new' ? '<span class="chTag new">New</span>' : f.status === 'deleted' ? '<span class="chTag del">Deleted</span>' : '';
  return `<details class="chFile" data-key="${esc(key)}"><summary title="${esc(f.path)}"><svg class="chev"><use href="#i-down"/></svg><span class="chName">${esc(name)}</span>${tag}<span class="chDir">${esc(dir)}</span><span class="fill"></span>${extra}${f.binary ? '<span class="chCount">Binary file</span>' : num2(f.add, f.del)}</summary><div class="chEdits"></div></details>`;
}
function summaryLine(scope, files, add, del, more = '') {
  return `${esc(scope)}${files ? ` · ${files} file${files > 1 ? 's' : ''} ${num2(add, del)}` : ''}${more}`;
}
// Uncommitted: the git patch, one file per row, diffs drawn as rows open.
async function loadUncommitted(sid) {
  const body = $('#changesBody');
  let d;
  try { d = await api(`/api/chat/${sid}/git?what=diff`); } catch (e) { body.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  if (state.changes?.sid !== sid || state.changes.scope !== 'uncommitted') return;
  if (d.ok === false) { body.innerHTML = `<div class="err">${esc(d.detail || 'Git did not answer.')}</div>`; return; }
  const files = parsePatch(d.patch).sort((a, b) => a.path.localeCompare(b.path));
  state.changes.files = new Map(files.map((f) => [f.path, f]));
  const add = files.reduce((n, f) => n + f.add, 0), del = files.reduce((n, f) => n + f.del, 0);
  const g = gitFor(sid);
  $('#changesSum').innerHTML = summaryLine('Uncommitted changes', files.length, add, del, g?.branch ? ` · on ${esc(g.branch)}` : '');
  if (!files.length) { body.innerHTML = '<div class="chEmpty"><b>No uncommitted changes</b><p class="muted">The working tree matches the last commit.</p></div>'; return; }
  body.innerHTML = (d.cut ? '<div class="muted small chNote">Very large change: some files aren’t shown.</div>' : '') + files.map((f) => fileRowHTML(f, f.path)).join('');
  openFirstFiles(body, files);
}
function openFirstFiles(body, files) {
  let rows = 0;
  for (const el of body.querySelectorAll('.chFile')) {
    const f = files.find((x) => x.path === el.dataset.key);
    rows += f?.ops?.length || 0;
    if (rows > 1500 && el !== body.querySelector('.chFile')) break;
    el.open = true;
  }
  $('#changesAll').classList.toggle('hidden', files.length < 2);
  $('#changesAll').textContent = [...body.querySelectorAll('.chFile')].every((x) => x.open) ? 'Collapse all' : 'Expand all';
}
// Commits on this branch (or the latest ones), each opening into its files.
async function loadCommits(sid) {
  const body = $('#changesBody');
  let d;
  try { d = await api(`/api/chat/${sid}/git?what=commits`); } catch (e) { body.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  if (state.changes?.sid !== sid || state.changes.scope !== 'commits') return;
  if (d.ok === false) { body.innerHTML = `<div class="err">${esc(d.detail || 'Git did not answer.')}</div>`; return; }
  const cs = d.commits || [];
  $('#changesSum').innerHTML = `Commits · ${cs.length ? (d.own ? `${cs.length} on ${esc(d.branch)} not in ${esc(d.base)}` : `latest ${cs.length}${d.branch ? ` on ${esc(d.branch)}` : ''}`) : 'none yet'}`;
  if (!cs.length) { body.innerHTML = '<div class="chEmpty"><b>No commits</b><p class="muted">This branch has no commits yet.</p></div>'; return; }
  body.innerHTML = cs.map((x) => `<details class="chFile chCommit" data-sha="${esc(x.hash)}"><summary title="${esc(x.subject)}\n${esc(x.author)} · ${esc(fmtDate(x.date))}"><svg class="chev"><use href="#i-down"/></svg><span class="chName">${esc(x.subject)}</span><span class="chDir"><code>${esc(x.short)}</code> · ${esc(fmtShort(x.date))}</span><span class="fill"></span>${num2(x.add, x.del)}</summary><div class="chEdits"></div></details>`).join('');
}
async function loadCommitFiles(el) {
  const box = el.querySelector('.chEdits'), sid = state.changes.sid;
  el.dataset.loaded = '1';
  box.innerHTML = '<div class="muted small">Loading…</div>';
  try {
    const d = await api(`/api/chat/${sid}/git?what=commit&sha=${encodeURIComponent(el.dataset.sha)}`);
    if (d.ok === false) throw new Error(d.detail || 'Git did not answer.');
    const files = parsePatch(d.patch);
    el._files = files;
    box.innerHTML = files.map((f) => `<div class="chEdit" data-path="${esc(f.path)}"><div class="chEditHead"><b>${esc(f.path)}</b>${f.status === 'new' ? '<span class="chTag new">New</span>' : f.status === 'deleted' ? '<span class="chTag del">Deleted</span>' : ''}<span class="fill"></span>${f.binary ? '<span class="muted">Binary file</span>' : num2(f.add, f.del)}</div>${f.binary ? '' : paneDiffHTML(f.ops)}</div>`).join('') || '<div class="muted small">No file changes.</div>';
  } catch (e) { el.dataset.loaded = ''; box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
// All changes: every file Claude changed in the chat (subagents too), each file's edits in order.
async function loadClaudeChanges(sid, focus) {
  const body = $('#changesBody');
  let d;
  try { d = await api(`/api/chat/${sid}/changes`); } catch (e) { body.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  if (state.changes?.sid !== sid || state.changes.scope !== 'all') return;
  state.changes.data = d;
  $('#changesSum').innerHTML = summaryLine('All changes', d.files.length, d.add, d.del, ' · Claude’s edits in this chat');
  $('#changesAll').classList.toggle('hidden', d.files.length < 2);
  $('#changesAll').textContent = 'Expand all';
  if (!d.files.length) { body.innerHTML = '<div class="chEmpty"><b>Changes appear here</b><p class="muted">Claude hasn’t changed any files in this chat.</p></div>'; return; }
  const cwd = (d.cwd || '').replace(/[\\/]+$/, '');
  const inside = (f) => !!cwd && f.slice(0, cwd.length).toLowerCase() === cwd.toLowerCase() && /[\\/]/.test(f[cwd.length] || '');
  const rows = d.files.map((f) => ({ ...f, inside: inside(f.file), path: inside(f.file) ? f.file.slice(cwd.length + 1) : f.file }))
    .sort((a, b) => (b.inside - a.inside) || a.path.toLowerCase().localeCompare(b.path.toLowerCase()));
  let html = '';
  rows.forEach((f, n) => {
    if (!f.inside && rows[0].inside && (n === 0 || rows[n - 1].inside)) html += '<div class="chGroup">Outside the chat’s folder</div>';
    html += fileRowHTML(f, f.key, `<span class="chCount">${f.edits > 1 ? `${f.edits} edits` : ''}</span>`).replace(`title="${esc(f.path)}"`, `title="${esc(f.file)}"`);
  });
  body.innerHTML = html;
  if (d.files.length === 1) body.querySelector('.chFile').open = true;
  if (focus?.length) {
    const keys = new Set(focus.map(changeKey));
    const hits = [...body.querySelectorAll('.chFile')].filter((f) => keys.has(f.dataset.key));
    hits.forEach((f) => (f.open = true));
    hits[0]?.scrollIntoView({ block: 'start' });
  }
}
const changeKey = (f) => (/^[a-z]:/i.test(f) ? f.replace(/\//g, '\\').toLowerCase() : f);
const EDIT_LABEL = { Edit: 'Edited', MultiEdit: 'Edited', Write: 'Wrote the file', NotebookEdit: 'Edited a notebook cell' };
async function loadFileEdits(f) {
  if (!f || f.dataset.loaded || !state.changes) return;
  f.dataset.loaded = '1';
  const box = f.querySelector('.chEdits'), sid = state.changes.sid, key = f.dataset.key;
  if (state.changes.scope === 'uncommitted') {
    const file = state.changes.files?.get(key);
    box.innerHTML = file?.binary ? '<div class="muted small">Binary file</div>' : paneDiffHTML(file?.ops || []);
    return;
  }
  box.innerHTML = '<div class="muted small">Loading…</div>';
  try {
    const r = await api(`/api/chat/${sid}/changes?file=${encodeURIComponent(key)}`);
    if (state.changes?.sid !== sid) return;
    box.innerHTML = r.edits.map((x) => {
      const ops = editOps(x.name, x.input);
      const n = ops ? { add: ops.filter((o) => o[0] === '+').length, del: ops.filter((o) => o[0] === '-').length } : { add: x.add, del: x.del };
      const diff = ops ? paneDiffHTML(ops) : `<div class="muted small diffNote">${x.name === 'Write' ? 'Wrote the whole file' : 'A large edit'}: too long to show here.</div>`;
      return `<div class="chEdit"><div class="chEditHead"><span>${esc(EDIT_LABEL[x.name] || x.name)}${x.sub ? ` <span class="chSub" title="${esc(x.sub_description || '')}">by a subagent</span>` : ''}</span><span class="muted">${esc(fmtDate(x.ts))}</span>${!x.sub && state.chat?.session_id === sid && !state.chat.subagent ? `<button type="button" class="chJump" data-i="${x.i}">Show in chat</button>` : ''}<span class="fill"></span>${num2(n.add, n.del)}</div>${diff}</div>`;
    }).join('') || '<div class="muted small">No edits.</div>';
  } catch (e) { f.dataset.loaded = ''; box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
// A file's diff is drawn once it is opened and near the screen, so big changes stay quick.
const changesSeen = new IntersectionObserver((xs) => xs.forEach((x) => { if (x.isIntersecting) { changesSeen.unobserve(x.target); const el = x.target.closest('.chFile'); if (el?.dataset.sha) loadCommitFiles(el); else loadFileEdits(el); } }), { root: $('#changesBody'), rootMargin: '400px 0px' });
$('#changesBody').addEventListener('toggle', (e) => {
  const f = e.target;
  if (!f.classList?.contains('chFile') || !f.open || f.dataset.loaded) return;
  changesSeen.observe(f.querySelector('.chEdits'));
}, true);
$('#paneChanges').addEventListener('click', (e) => {
  if (e.target.closest('#changesAll')) {
    const files = [...$('#changesBody').querySelectorAll('.chFile')];
    const open = files.some((f) => !f.open);
    files.forEach((f) => (f.open = open));
    $('#changesAll').textContent = open ? 'Collapse all' : 'Expand all';
    return;
  }
  const sp = e.target.closest('[data-split]');
  if (sp) {
    state.diffSplit = sp.dataset.split === '1'; ls.set('diffSplit', state.diffSplit);
    drawScopes(!!gitFor(state.chat?.session_id)?.repo);
    // Redraw the diffs already shown.
    for (const el of $('#changesBody').querySelectorAll('.chFile[data-loaded]')) { el.dataset.loaded = ''; if (el.open) changesSeen.observe(el.querySelector('.chEdits')); }
    return;
  }
  const j = e.target.closest('.chJump');
  if (j) { if (mqPhone.matches || document.body.classList.contains('pane-expanded')) closePane('diff'); jumpToTool(Number(j.dataset.i)); }
});
$('#diffScope').addEventListener('change', (e) => { state.diffScope = e.target.value; loadChanges({}); });

// ---------------- Background tasks pane ----------------
const TASK_GROUPS = [['running', 'Running'], ['completed', 'Completed'], ['failed', 'Failed'], ['stopped', 'Stopped'], ['ended', 'Ended']];
const taskGroup = (s) => (/^(killed|stopped|cancell?ed|interrupted)$/i.test(s) ? 'stopped' : /^(completed|done|success)$/i.test(s) ? 'completed' : /^(failed|error)$/i.test(s) ? 'failed' : s === 'running' ? 'running' : 'ended');
async function loadTasks(quiet) {
  const c = state.chat, sid = c?.session_id;
  if (!sid) return;
  const box = $('#paneTasks');
  if (!quiet && state.details?.sid !== sid) box.innerHTML = '<div class="muted chEmpty">Loading…</div>';
  try {
    const d = await api(`/api/chat/${sid}/details`);
    if (state.chat?.session_id !== sid) return;
    state.details = { sid, d };
  } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  drawTasks();
  drawPane();
}
function drawTasks() {
  const box = $('#paneTasks'), c = state.chat;
  const bg = state.details?.sid === c?.session_id ? state.details.d.background || [] : [];
  if (!bg.length) { box.innerHTML = '<div class="chEmpty"><b>No background tasks</b><p class="muted">Commands and agents Claude runs in the background show here.</p></div>'; return; }
  const groups = new Map(TASK_GROUPS.map(([k]) => [k, []]));
  for (const b of bg) groups.get(taskGroup(b.status)).push(b);
  // ChatLens can't stop one background task on its own (it ends with the reply's process), so there is no Stop task.
  box.innerHTML = `<div class="tasksNote muted small">Background work runs inside a reply’s Claude Code process on the PC and ends with it.</div>` + TASK_GROUPS.filter(([k]) => groups.get(k).length).map(([k, label]) => `<section class="taskGroup"><h4>${label} <span class="muted">${groups.get(k).length}</span></h4>${groups.get(k).map((b) => `<a class="taskRow ${k}" href="#/chat/${esc(c.session_id)}@${b.i}" title="${esc(b.label)}"><i class="bgDot"></i><span class="tKind">${b.kind === 'agent' ? 'Agent' : 'Command'}</span><span class="tLabel">${esc(b.label)}</span><span class="tWhen">${esc(fmtShort(b.ts))}</span></a>`).join('')}</section>`).join('');
}

// ---------------- Plan pane ----------------
// The plan Claude proposed last (ExitPlanMode), the one waiting for you first.
function planPrompt() {
  const p = state.pending;
  if (!p || p.done || p.sessionId !== state.chat?.session_id) return null;
  return (p.reply?.prompts || []).find((q) => q.kind === 'plan') || null;
}
const PLAN_STATE = { waiting: 'Waiting for your review', accepted: 'Accepted', rejected: 'Not accepted' };
async function loadPlan(quiet) {
  const sid = state.chat?.session_id;
  if (!sid) return;
  const box = $('#panePlan');
  const live = planPrompt();
  let d = null;
  if (live?.input?.plan) d = { plan: String(live.input.plan), state: 'waiting' };
  else {
    if (!quiet) box.innerHTML = '<div class="muted chEmpty">Loading…</div>';
    try { d = await api(`/api/chat/${sid}/plan`); } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
    if (state.chat?.session_id !== sid) return;
  }
  if (!d?.plan) { box.innerHTML = '<div class="chEmpty"><b>No plan yet</b><p class="muted">When Claude proposes a plan (in Plan mode), it shows here.</p></div>'; return; }
  const y = box.scrollTop;
  box.innerHTML = `<div class="planBar"><span class="planState ${esc(d.state || '')}">${esc(PLAN_STATE[d.state] || '')}</span>${d.ts ? `<span class="muted small">${esc(fmtShort(d.ts))}</span>` : ''}<span class="fill"></span>${d.i != null ? `<button type="button" class="pill" data-plan-jump="${d.i}">Show in chat</button>` : ''}<button type="button" class="pill" data-plan-copy>Copy plan</button></div><div class="planDoc body">${md(d.plan)}</div>`;
  box.scrollTop = y;
  box._plan = d.plan;
}
$('#panePlan').addEventListener('click', async (e) => {
  if (e.target.closest('[data-plan-copy]')) {
    try { await navigator.clipboard.writeText($('#panePlan')._plan || ''); sbToast('Plan copied.'); } catch { sbToast('The browser blocked copying.'); }
  }
  const j = e.target.closest('[data-plan-jump]');
  if (j) { if (mqPhone.matches || document.body.classList.contains('pane-expanded')) closePane('plan'); jumpTo(Number(j.dataset.planJump)); }
});
$('#details').addEventListener('click', (e) => { if (e.target.closest('[data-open-changes]')) openChanges({ scope: 'all' }); });
$('#details').addEventListener('click', (e) => { if (e.target.closest('[data-open-tasks]')) openPane('tasks'); });
$('#btnChanges').addEventListener('click', () => (paneOn('diff') ? closePane('diff') : openChanges({})));
