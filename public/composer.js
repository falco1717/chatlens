// ChatLens composer, like the desktop app's Code tab: the permission mode and model menus in
// the box, the queue of messages waiting above it, prompt history, Esc to stop, and the
// page-wide keyboard shortcuts (Ctrl+/ lists them). Loaded after app.js and uses its helpers.

// ---------------- icons used only here ----------------
document.body.insertAdjacentHTML('afterbegin', `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <symbol id="i-cz-hand" viewBox="0 0 24 24"><path d="M8 12V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v7c0 4-2.5 7-6.5 7-2.6 0-4.2-1.3-5.6-3.6L3.6 13.6a1.5 1.5 0 0 1 2.5-1.6L8 14.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-code" viewBox="0 0 24 24"><path d="m8 7-5 5 5 5M16 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-scroll" viewBox="0 0 24 24"><path d="M7 4h11a2 2 0 0 1 2 2v1h-4M7 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7M7 4a2 2 0 0 1 2 2v0M9 10h6M9 14h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-bolt" viewBox="0 0 24 24"><path d="M13 3 5 14h6l-1 7 8-11h-6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-warn" viewBox="0 0 24 24"><path d="M12 4 2.8 19.5h18.4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 10v4.5M12 17v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></symbol>
  <symbol id="i-cz-check" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-grip" viewBox="0 0 24 24"><g fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></g></symbol>
  <symbol id="i-cz-right" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
</svg>`);

const isTypingField = (el) => !!el?.closest?.('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select, [contenteditable=""], [contenteditable="true"]');
const replyBusy = () => !!(state.pending && !state.pending.done && state.pending.sessionId === state.chat?.session_id && !state.newChat);
const composerShown = () => !$('#replyBar').classList.contains('hidden') && !$('#replyBar').classList.contains('mode-ask');

// ---------------- popup menus above the box ----------------
// One menu at a time; arrows move, Enter picks, digits pick a numbered item, Esc closes.
let cmenu = null; // { el, anchor, onPick }
function openChinMenu(anchor, html, onPick, cls = '') {
  closeChinMenu();
  const el = document.createElement('div');
  el.className = 'chinMenu ' + cls;
  el.setAttribute('role', 'menu');
  el.innerHTML = html;
  document.body.appendChild(el);
  cmenu = { el, anchor, onPick };
  placeChinMenu();
  anchor.setAttribute('aria-expanded', 'true');
  (el.querySelector('[aria-checked="true"]') || el.querySelector('[data-v]'))?.focus();
  return el;
}
function placeChinMenu() {
  if (!cmenu) return;
  const r = cmenu.anchor.getBoundingClientRect(), el = cmenu.el;
  const w = Math.min(el.offsetWidth, innerWidth - 16);
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  el.style.bottom = Math.max(8, innerHeight - r.top + 6) + 'px';
  el.style.maxHeight = Math.max(160, r.top - 16) + 'px';
}
function closeChinMenu(refocus) {
  if (!cmenu) return;
  const a = cmenu.anchor;
  cmenu.el.remove();
  a.setAttribute('aria-expanded', 'false');
  cmenu = null;
  if (refocus) a.focus();
}
addEventListener('resize', placeChinMenu);
document.addEventListener('mousedown', (e) => { if (cmenu && !cmenu.el.contains(e.target) && !cmenu.anchor.contains(e.target)) closeChinMenu(); });
document.addEventListener('click', (e) => {
  const b = cmenu && e.target.closest('.chinMenu [data-v]');
  if (b && !b.disabled) { const m = cmenu; closeChinMenu(true); m.onPick(b.dataset.v, b); }
});
document.addEventListener('keydown', (e) => {
  if (!cmenu) return;
  const items = [...cmenu.el.querySelectorAll('[data-v]:not([disabled])')].filter((x) => x.offsetParent);
  const at = items.indexOf(document.activeElement);
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeChinMenu(true); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1) + (at < 0 && e.key === 'ArrowUp' ? 1 : 0)) % items.length]?.focus(); }
  else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1]?.focus(); }
  else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const b = cmenu.el.querySelector(`[data-key="${e.key}"]`);
    if (b) { e.preventDefault(); b.click(); }
  } else if (e.key === 'Tab') closeChinMenu();
}, true);

// ---------------- permission mode ----------------
// The desktop app's six modes, labels, descriptions and order. ChatLens keeps its own
// choice per chat (separate from the desktop app's) and passes it to each reply it runs.
const PERM_MODES = [
  { v: 'default', label: 'Manual', icon: 'cz-hand', desc: 'Asks before edits and most commands' },
  { v: 'acceptEdits', label: 'Accept edits', short: 'Accept', icon: 'cz-code', desc: 'Edits and deletes project files without asking' },
  { v: 'plan', label: 'Plan', icon: 'cz-scroll', desc: 'Explores and presents a plan before editing' },
  { v: 'auto', label: 'Auto', icon: 'cz-bolt', desc: 'Runs what it judges lower-risk, blocks the rest, rarely asks' },
  { v: 'bypassPermissions', label: 'Bypass permissions', short: 'Bypass', icon: 'cz-warn', desc: 'Runs even dangerous commands without asking', warn: true },
  { v: 'dontAsk', label: "Don't ask", icon: 'cz-hand', desc: 'Denies actions that need approval' },
];
const permMode = () => PERM_MODES.find((m) => m.v === $('#replyPerm').value) || PERM_MODES[4];
function openPermMenu() {
  if (!composerShown()) return;
  if (cmenu?.anchor === $('#permBtn')) return closeChinMenu(true);
  const cur = $('#replyPerm').value;
  openChinMenu($('#permBtn'), `<div class="menuHead">Permission mode · this session</div>` + PERM_MODES.map((m, k) => `
    <button type="button" role="menuitemradio" aria-checked="${m.v === cur}" data-v="${m.v}" data-key="${k + 1}" class="${m.warn ? 'warn' : ''}">
      <svg class="mIcon"><use href="#i-${m.icon}"/></svg><span class="mText"><b>${esc(m.label)}</b><small>${esc(m.desc)}</small></span>
      <kbd>${k + 1}</kbd><svg class="mCheck"><use href="#i-cz-check"/></svg></button>`).join('')
    + `<div class="menuFoot">ChatLens's own setting for this chat, separate from the desktop app's.</div>`, (v) => {
    $('#replyPerm').value = v;
    $('#replyPerm').dispatchEvent(new Event('change'));
  }, 'permMenu');
}
$('#permBtn').addEventListener('click', openPermMenu);

// ---------------- model and effort ----------------
// The desktop app's catalog: main section, then "More models".
const MODEL_MAIN = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5', desc: 'For complex work and everyday tasks' },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', desc: 'Most efficient for simpler tasks' },
  { id: 'claude-fable-5-2', name: 'Fable 5.2', desc: 'For your toughest challenges' },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', desc: 'Fastest for quick answers' },
];
const MODEL_MORE = [['claude-fable-5-1', 'Fable 5.1'], ['claude-haiku-4-5', 'Haiku 4.5'], ['claude-sonnet-5', 'Sonnet 5'], ['claude-opus-5', 'Opus 5'], ['claude-fable-5', 'Fable 5'],
  ['claude-opus-4-8', 'Opus 4.8'], ['claude-opus-4-7', 'Opus 4.7'], ['claude-opus-4-6', 'Opus 4.6'], ['claude-sonnet-4-6', 'Sonnet 4.6'], ['claude-opus-4-1', 'Opus 4.1']].map(([id, name]) => ({ id, name }));
// "Extra" stays Extra (the user's choice); Ultracode is ChatLens's own extra level.
const EFFORT_LEVELS = [
  { v: 'low', label: 'Low' }, { v: 'medium', label: 'Medium', badge: 'Recommended' }, { v: 'high', label: 'High' }, { v: 'xhigh', label: 'Extra' },
  { v: 'max', label: 'Max', badge: 'High usage', tip: 'May use excessive tokens resulting in long response times and may hit token limits. Use sparingly for the hardest tasks.' },
  { v: 'ultracode', label: 'Ultracode', tip: 'Max effort, and Claude runs substantive work as multi-agent workflows, which can use much more of your usage. For this chat in ChatLens.' },
];
const modelName = (id) => [...MODEL_MAIN, ...MODEL_MORE].find((m) => m.id === id)?.name || modelLabel(id || '');
let showMoreModels = false;
function openModelMenu() {
  if (!composerShown()) return;
  if (cmenu?.anchor === $('#modelBtn')) return closeChinMenu(true);
  const cur = $('#replyModel').value, eff = $('#replyEffort').value;
  const known = [...MODEL_MAIN, ...MODEL_MORE].some((m) => m.id === cur);
  showMoreModels = showMoreModels || MODEL_MORE.some((m) => m.id === cur);
  const item = (m, k) => `<button type="button" role="menuitemradio" aria-checked="${m.id === cur}" data-v="m:${esc(m.id)}" ${k ? `data-key="${k}"` : ''}>
      <span class="mText"><b>${esc(m.name)}</b>${m.desc ? `<small>${esc(m.desc)}</small>` : ''}</span>${k ? `<kbd>${k}</kbd>` : ''}<svg class="mCheck"><use href="#i-cz-check"/></svg></button>`;
  const el = openChinMenu($('#modelBtn'), `<div class="menuHead">Model</div>`
    + (cur && !known ? item({ id: cur, name: modelName(cur), desc: 'This chat\'s model' }, 0) : '')
    + MODEL_MAIN.map((m, k) => item(m, k + 1)).join('')
    + `<button type="button" class="moreModels" aria-expanded="${showMoreModels}"><span>More models</span><svg><use href="#i-cz-right"/></svg></button>`
    + `<div class="moreList ${showMoreModels ? '' : 'hidden'}">${MODEL_MORE.map((m) => item(m, 0)).join('')}</div>`
    + fastRowHTML()
    + `<div class="menuSep"></div><div class="menuHead">Effort</div><div class="menuDesc">Higher effort means more thorough responses, but takes longer and uses your limits faster.</div>`
    + EFFORT_LEVELS.map((x) => `<button type="button" role="menuitemradio" aria-checked="${x.v === eff}" data-v="e:${x.v}" ${x.tip ? `title="${esc(x.tip)}"` : ''}>
      <span class="mText"><b>${esc(x.label)}</b></span>${x.badge ? `<span class="mBadge">${esc(x.badge)}</span>` : ''}<svg class="mCheck"><use href="#i-cz-check"/></svg></button>`).join(''),
  (v) => {
    if (v === 'fast') return $('#replyFast')?.click();
    const [kind, val] = [v.slice(0, 1), v.slice(2)];
    const sel = kind === 'm' ? $('#replyModel') : $('#replyEffort');
    setSel(sel, val, kind === 'm' ? modelName(val) : val);
    sel.dispatchEvent(new Event('change'));
  }, 'modelMenu');
  el.querySelector('.moreModels').onclick = (e) => {
    showMoreModels = !showMoreModels;
    e.currentTarget.setAttribute('aria-expanded', showMoreModels);
    el.querySelector('.moreList').classList.toggle('hidden', !showMoreModels);
    placeChinMenu();
  };
}
$('#modelBtn').addEventListener('click', openModelMenu);
// The effort selector on its own (Ctrl+Shift+E), as in the desktop app.
function openEffortMenu() {
  if (!composerShown()) return;
  if (cmenu?.anchor === $('#modelBtn')) return closeChinMenu(true);
  const eff = $('#replyEffort').value;
  openChinMenu($('#modelBtn'), `<div class="menuHead">Effort</div><div class="menuDesc">Higher effort means more thorough responses, but takes longer and uses your limits faster.</div>`
    + EFFORT_LEVELS.map((x, k) => `<button type="button" role="menuitemradio" aria-checked="${x.v === eff}" data-v="${x.v}" data-key="${k + 1}" ${x.tip ? `title="${esc(x.tip)}"` : ''}>
      <span class="mText"><b>${esc(x.label)}</b></span>${x.badge ? `<span class="mBadge">${esc(x.badge)}</span>` : ''}<kbd>${k + 1}</kbd><svg class="mCheck"><use href="#i-cz-check"/></svg></button>`).join(''),
  (v) => { setSel($('#replyEffort'), v, v); $('#replyEffort').dispatchEvent(new Event('change')); }, 'modelMenu effortMenu');
}
// Fast mode sits in the model menu, as in the desktop app; the Fast button (Ctrl+Alt+F) keeps the per-chat setting.
const fastIsOn = () => typeof fastOn === 'function' && fastOn();
function fastRowHTML() {
  const b = $('#replyFast');
  if (!b) return '';
  return `<div class="menuSep"></div><button type="button" role="menuitemcheckbox" aria-checked="${fastIsOn()}" data-v="fast" ${b.disabled ? 'disabled' : ''} title="${esc(b.title || '')}">
      <svg class="mIcon"><use href="#i-cz-bolt"/></svg><span class="mText"><b>Fast mode</b><small>Faster output, charged at a higher rate</small></span><kbd>Ctrl+Alt+F</kbd><span class="mSwitch"></span></button>`;
}

// Trigger texts: "Manual" / "Opus 5.5 High", like the desktop app.
function syncComposerControls() {
  const m = permMode();
  const pb = $('#permBtn');
  pb.innerHTML = `<svg><use href="#i-${m.icon}"/></svg><span class="long">${esc(m.label)}</span><span class="short">${esc(m.short || m.label)}</span><svg class="caret"><use href="#i-down"/></svg>`;
  pb.classList.toggle('warn', !!m.warn);
  pb.setAttribute('aria-label', `Permission mode: ${m.label}`);
  pb.title = m.v === 'bypassPermissions' ? 'Claude can modify or delete files without asking' : m.desc;
  const eff = EFFORT_LEVELS.find((x) => x.v === $('#replyEffort').value);
  const name = modelName($('#replyModel').value);
  const mb = $('#modelBtn');
  mb.innerHTML = `<span>${esc([name, fastIsOn() && 'Fast', eff?.label].filter(Boolean).join(' '))}</span><svg class="caret"><use href="#i-down"/></svg>`;
  mb.setAttribute('aria-label', `Model: ${name}`);
  if (typeof renderUsage === 'function') renderUsage();
}

// ---------------- the queue above the box ----------------
// Messages queued while Claude works (Ctrl+Enter) wait on the server and go in, in order, when
// the reply ends. "Send now" puts one into the running reply, which keeps going.
state.queueOpen = true;
const queuedHere = () => { const p = state.pending; return p && p.sessionId === state.chat?.session_id && !state.newChat ? p.queued || [] : []; };
// Items already handed to the server as a new turn aren't in its queue.
const serverIndex = (i) => queuedHere().slice(0, i).filter((q) => !q.response).length;
function renderQueue() {
  const box = $('#queueList');
  const q = queuedHere().map((x, i) => [x, i]).filter(([x]) => !x.response);
  if (!q.length) { if (cmenu && box.contains(cmenu.anchor)) closeChinMenu(); box.classList.add('hidden'); box.innerHTML = ''; if (renderQueue.last) busyHint(); renderQueue.last = ''; return; }
  const n = q.length;
  box.classList.remove('hidden');
  const html = `<div class="qHead"><button type="button" class="qToggle" aria-expanded="${state.queueOpen}" aria-label="${state.queueOpen ? 'Collapse' : 'Expand'} queued messages"><svg><use href="#i-down"/></svg><span>${n} message${n === 1 ? '' : 's'} queued</span></button><span class="qNote">Will send after the current response.</span></div>`
    + (state.queueOpen ? q.map(([x, i]) => `<div class="qItem" draggable="true" data-qi="${i}">
      <button type="button" class="qGrip" aria-label="Reorder queued message" title="Drag to reorder (or use the arrow keys)"><svg><use href="#i-cz-grip"/></svg></button>
      <span class="qText">${esc(x.text || '')}${x.files?.length ? ` <em>+${x.files.length} file${x.files.length === 1 ? '' : 's'}</em>` : ''}</span>
      <button type="button" class="qMore" aria-label="Queued message actions" aria-haspopup="menu"><svg><use href="#i-more"/></svg></button></div>`).join('') : '')
    + `<span class="srOnly" aria-live="polite">${n} message${n === 1 ? '' : 's'} queued. Will send after the current response.</span>`;
  // drawn again on every streamed word: only touch it when it changed, so focus, drags and menus survive
  if (html !== renderQueue.last) { if (cmenu && box.contains(cmenu.anchor)) closeChinMenu(); box.innerHTML = html; renderQueue.last = html; busyHint(); }
}
async function queueRemove(i) {
  const p = state.pending;
  try { await api(`/api/conversations/${p.conv.id}/queue/${serverIndex(i)}`, { method: 'DELETE' }); } catch (err) { replyNotice(`Could not remove it: ${esc(err.message)}`, true); return null; }
  const [x] = p.queued.splice(i, 1);
  renderQueue();
  return x;
}
async function queueEdit(i) {
  const x = await queueRemove(i);
  if (!x) return;
  const ta = $('#reply');
  ta.value = ta.value.trim() ? `${ta.value.replace(/\s+$/, '')}\n${x.text}` : x.text;
  if (x.files?.length) { attach.reply.push(...x.files); renderFiles('reply'); }
  autoGrow(ta); updateSendButton(); setReplyPlaceholder();
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}
// Send now: into the running reply, which keeps going (the server stops it first only when it can't take it).
async function queueSendNow(i) {
  const p = state.pending;
  let j;
  try { j = await api(`/api/conversations/${p.conv.id}/queue/${serverIndex(i)}/now`, { method: 'POST' }); } catch (err) { return replyNotice(`Could not send it: ${esc(err.message)}`, true); }
  if (j.steered) { p.queued.splice(i, 1); renderQueue(); drawPending(); return; }
  const first = p.queued.findIndex((q) => !q.response);
  p.queued.splice(first < 0 ? 0 : first, 0, p.queued.splice(i, 1)[0]);
  p.status = 'Stopping, then sending your queued message…';
  renderQueue(); drawPending();
}
async function queueMove(from, to) {
  const p = state.pending, list = p?.queued;
  if (!list || from === to || to < 0 || to >= list.length || list[to].response || list[from].response) return;
  try { await api(`/api/conversations/${p.conv.id}/queue/move`, { method: 'POST', body: JSON.stringify({ from: serverIndex(from), to: serverIndex(to) }) }); } catch (err) { return replyNotice(`Could not move it: ${esc(err.message)}`, true); }
  list.splice(to, 0, list.splice(from, 1)[0]);
  renderQueue();
  $(`#queueList .qItem[data-qi="${to}"] .qGrip`)?.focus();
}
// With the box empty, Ctrl+Enter sends the queue now.
function sendQueueNow() {
  const i = queuedHere().findIndex((q) => !q.response);
  if (i >= 0) queueSendNow(i);
}
$('#queueList').addEventListener('click', (e) => {
  if (e.target.closest('.qToggle')) { state.queueOpen = !state.queueOpen; return renderQueue(); }
  const more = e.target.closest('.qMore');
  if (!more) return;
  const i = Number(more.closest('.qItem').dataset.qi);
  openChinMenu(more, `<button type="button" role="menuitem" data-v="now" title="Claude reads it at its next step, without stopping">Send now</button>
    <button type="button" role="menuitem" data-v="edit">Edit in composer</button>
    <button type="button" role="menuitem" data-v="remove" class="danger">Remove from queue</button>`, (v) => {
    if (v === 'now') queueSendNow(i); else if (v === 'edit') queueEdit(i); else queueRemove(i);
  }, 'queueMenu');
});
$('#queueList').addEventListener('keydown', (e) => {
  const g = e.target.closest('.qGrip');
  if (!g || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault(); e.stopPropagation();
  const i = Number(g.closest('.qItem').dataset.qi);
  queueMove(i, i + (e.key === 'ArrowUp' ? -1 : 1));
});
let dragFrom = -1;
$('#queueList').addEventListener('dragstart', (e) => { const it = e.target.closest('.qItem'); if (!it) return; dragFrom = Number(it.dataset.qi); it.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); });
$('#queueList').addEventListener('dragover', (e) => { const it = e.target.closest('.qItem'); if (dragFrom < 0 || !it) return; e.preventDefault(); document.querySelectorAll('#queueList .dropAt').forEach((x) => x.classList.remove('dropAt')); it.classList.add('dropAt'); });
$('#queueList').addEventListener('drop', (e) => { const it = e.target.closest('.qItem'); if (dragFrom < 0 || !it) return; e.preventDefault(); queueMove(dragFrom, Number(it.dataset.qi)); dragFrom = -1; });
$('#queueList').addEventListener('dragend', () => { dragFrom = -1; document.querySelectorAll('#queueList .dragging, #queueList .dropAt').forEach((x) => x.classList.remove('dragging', 'dropAt')); });

// ---------------- hints under the box ----------------
function setComposerHint(text) { const h = $('#histHint'); h.textContent = text || ''; h.classList.toggle('hidden', !text || coarse); }
function busyHint() {
  if (promptHist) return;
  const has = !!$('#reply').value.trim();
  // With a card open, Esc and Ctrl+Enter from the empty box answer the card (they don't stop Claude).
  const kind = $('#promptDock .promptCard, #planDock .promptCard')?.dataset.kind;
  const cardHint = kind === 'permission' ? 'Esc to deny, Ctrl+Enter to allow' : kind === 'plan' ? 'Esc to revise the plan, Ctrl+Enter to accept' : kind ? 'Ctrl+Enter to answer' : '';
  setComposerHint(!replyBusy() ? '' : has ? 'Enter to send, Ctrl+Enter to queue for later' : cardHint || (queuedHere().some((q) => !q.response) ? 'Ctrl+Enter to send the queue now' : 'Esc to stop'));
}
$('#reply').addEventListener('input', () => { promptHist = null; busyHint(); });

// ---------------- prompt history (Up / Down) ----------------
// Up with the caret at the start brings back your earlier messages in this chat; Down at the end goes forward, then back to your draft.
let promptHist = null; // { list, i, draft }
function promptHistory() {
  const out = [];
  const add = (t) => { t = (t || '').trim(); if (t && out.at(-1) !== t) out.push(t); };
  for (const e of state.chat?.entries || []) if (e.role === 'user' && !e.meta && !e.dead) add(e.text);
  const p = state.pending;
  if (p && p.sessionId === state.chat?.session_id) { for (const h of p.history || []) add(h.text); add(p.text); }
  return out.slice(-100);
}
function showHist() {
  const ta = $('#reply');
  ta.value = promptHist.i < promptHist.list.length ? promptHist.list[promptHist.i] : promptHist.draft;
  autoGrow(ta); updateSendButton(); drawSlash();
  setComposerHint(promptHist.i < promptHist.list.length ? `History ${promptHist.i + 1}/${promptHist.list.length} · ↓ to restore your draft` : '');
}

// ---------------- Esc: stop, or edit your last message ----------------
let lastEsc = { at: 0, kind: '' };
function escHint(text) {
  let h = $('#escHint');
  if (!h) { h = document.createElement('div'); h.id = 'escHint'; h.className = 'escHint'; h.setAttribute('role', 'status'); $('#replyBar .composerBox').before(h); }
  h.textContent = text;
  h.classList.remove('hidden');
  clearTimeout(escHint.t);
  escHint.t = setTimeout(() => h.classList.add('hidden'), 2500);
}
function editLastMessage() {
  const e = [...(state.chat?.entries || [])].reverse().find((x) => x.role === 'user' && !x.meta && !x.dead && x.uuid);
  if (!e) return;
  if (e.precompact) beginFork(e, 'precompact'); // from before a compaction: becomes a new chat
  else beginRewind(e, 'edit', false);
  document.getElementById('e' + e.i)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
// A card answering Claude (permission, question, plan) has its own Esc.
const cardOpen = () => !!document.querySelector('#promptDock .promptCard, #planDock .promptCard');

// ---------------- keys inside the box ----------------
document.addEventListener('keydown', (e) => {
  if (e.target !== $('#reply') || e.isComposing || cmenu) return;
  const ta = $('#reply');
  const slash = !!$('#slashMenu');
  // Ctrl+Enter: queue for later while Claude works (empty box: send the queue now); otherwise send.
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && !slash) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (!replyBusy()) return $('#replyBar').requestSubmit();
    const text = ta.value.trim();
    if (!text && !readyFiles('reply').length) return sendQueueNow();
    if (uploading('reply')) return replyNotice('Wait for the attachments to finish uploading.');
    return queueSend(state.pending, text);
  }
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !slash && !coarse) {
    const atStart = ta.selectionStart === 0 && ta.selectionEnd === 0;
    const atEnd = ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length;
    if (e.key === 'ArrowUp' && atStart) {
      if (!promptHist) { const list = promptHistory(); if (!list.length) return; promptHist = { list, i: list.length, draft: ta.value }; }
      if (promptHist.i === 0) return;
      e.preventDefault(); promptHist.i--; showHist(); ta.setSelectionRange(0, 0);
    } else if (e.key === 'ArrowDown' && atEnd && promptHist) {
      e.preventDefault(); promptHist.i++; showHist(); ta.setSelectionRange(ta.value.length, ta.value.length);
      if (promptHist.i >= promptHist.list.length) promptHist = null;
    }
  }
}, true);

// ---------------- page-wide shortcuts ----------------
// The browser-safe part of the desktop app's keymap. The session actions are the sidebar's
// (the same as its … menu), on the open chat.
const CHAT_ACTIONS = {
  p: { fn: (c) => sbPin(c), label: 'Pin / unpin session' },
  r: { fn: () => sbStartHeaderRename(), label: 'Rename session' },
  a: { fn: (c) => sbArchive(c, !c.archived), label: 'Archive session' },
  u: { fn: kbToggleUnread, label: 'Mark read/unread' },
  o: { fn: (c) => sbFork(c), label: 'Fork session' },
  g: { fn: kbOpenPR, label: 'Open PR' },
};
function runChatAction(letter) {
  const a = CHAT_ACTIONS[letter], sid = state.chat?.session_id;
  if (!a || !sid || state.newChat || state.chat.subagent) return;
  const c = sbChatFor(sid);
  if (c) a.fn(c);
}
// Like the menu: not while the session is working or needs your input.
function kbToggleUnread(c) {
  const r = sbRowOf(c);
  if (r.state === 'running' || r.state === 'awaiting') return;
  sbMarkUnread(c, !r.unread);
}
// Open PR: the chat's pull request (an open one first), as in the … menu.
function kbOpenPR(c) {
  const pr = mainPr(c);
  if (pr?.url) window.open(pr.url, '_blank', 'noopener');
}
// Search or start a session: the sidebar's search box (or a palette, once there is one).
function shortcutSearch() {
  if (typeof globalThis.openCommandPalette === 'function') return globalThis.openCommandPalette();
  if (mqPhone.matches) setView('list');
  document.body.classList.remove('sidebar-hidden');
  $('#q').focus(); $('#q').select();
}
// Previous / next session in the sidebar's order.
function stepChat(dir) {
  const items = [...document.querySelectorAll('#chatList .item[data-id]')].filter((x) => x.offsetParent || mqPhone.matches);
  if (!items.length) return;
  const at = items.findIndex((x) => x.dataset.id === state.chat?.session_id);
  const next = at < 0 ? items[dir > 0 ? 0 : items.length - 1] : items[at + dir];
  if (next) { next.click(); next.scrollIntoView({ block: 'nearest' }); }
}
function toggleSidebarShortcut() {
  if (typeof globalThis.toggleSidebar === 'function') return globalThis.toggleSidebar();
  if (mqPhone.matches) return setView(document.body.dataset.view === 'list' ? (state.chat ? 'chat' : 'list') : 'list');
  document.body.classList.toggle('sidebar-hidden');
}
// Alt+Up / Alt+Down: your previous / next message in the transcript, as in the desktop app.
function jumpPrompt(dir, again = true) {
  const t = $('#transcript');
  if (!t || !state.chat) return;
  const els = [...t.querySelectorAll('.entry.user:not(.meta):not(.hidden)')].filter((x) => x.offsetParent);
  const top = t.getBoundingClientRect().top;
  const pos = (x) => x.getBoundingClientRect().top - top;
  // From the message the last jump landed on while it's still in view (at the bottom it can't reach the top),
  // otherwise from what's on screen (a jump puts the message 12px from the top).
  const at = els.indexOf(jumpPrompt.at);
  const target = at >= 0 && pos(els[at]) >= 0 && pos(els[at]) < t.clientHeight ? els[at + dir]
    : dir < 0 ? [...els].reverse().find((x) => pos(x) < 0) : els.find((x) => pos(x) > 16);
  if (!target) {
    // the earlier part of a long chat isn't drawn yet: draw it, then look again
    const more = dir < 0 && again && t.querySelector('.loadEarlier');
    if (more) { more.click(); setTimeout(() => jumpPrompt(dir, false), 300); }
    else if (dir > 0) t.scrollTo({ top: t.scrollHeight, behavior: 'smooth' });
    return;
  }
  jumpPrompt.at = target;
  t.scrollTo({ top: t.scrollTop + pos(target) - 12, behavior: 'smooth' });
  t.querySelectorAll('.jumpFlash').forEach((x) => x.classList.remove('jumpFlash'));
  void target.offsetWidth; target.classList.add('jumpFlash');
}
function scrollTranscript(toEnd) { const t = $('#transcript'); if (t) t.scrollTo({ top: toEnd ? t.scrollHeight : 0, behavior: 'smooth' }); }
function focusReply() { if (!composerShown()) return; const ta = $('#reply'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
const otherOverlay = () => !$('#settings')?.classList.contains('hidden') || ($('#lightbox') && !$('#lightbox').classList.contains('hidden'));
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing) return;
  const ctrl = e.ctrlKey || e.metaKey, inText = isTypingField(e.target);
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const go = (f) => { e.preventDefault(); e.stopPropagation(); f(); };

  if (e.key === 'Escape') {
    if (kbSheet) return go(closeSheet);
    if (state.usageOpen) return go(hideUsage);
    if ($('#slashMenu') || cardOpen() || otherOverlay() || document.body.classList.contains('claude-open')) return;
    const inReply = e.target === $('#reply');
    if (inText && !inReply) return;
    if (replyBusy()) {
      // twice to stop, like the desktop app
      if (lastEsc.kind === 'stop' && Date.now() - lastEsc.at < 2500) { lastEsc = { at: 0, kind: '' }; $('#escHint')?.classList.add('hidden'); return go(stopPending); }
      lastEsc = { at: Date.now(), kind: 'stop' };
      return go(() => escHint('Claude is still working. Press Esc again to stop.'));
    }
    // Esc Esc in the empty box: edit your last message
    if (inReply && !$('#reply').value && state.chat && !state.newChat && !state.editing && !state.rewind) {
      if (lastEsc.kind === 'edit' && Date.now() - lastEsc.at < 800) { lastEsc = { at: 0, kind: '' }; return go(editLastMessage); }
      lastEsc = { at: Date.now(), kind: 'edit' };
    }
    return;
  }
  if (ctrl && !e.altKey && !e.shiftKey && k === 'k') return go(shortcutSearch);
  if (ctrl && !e.altKey && !e.shiftKey && (e.code === 'Slash' || k === '/')) return go(toggleSheet);
  if (ctrl && e.shiftKey && !e.altKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) return go(() => stepChat(e.code === 'BracketRight' ? 1 : -1));
  if (e.altKey && !ctrl && !e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown')) return go(() => jumpPrompt(k === 'ArrowDown' ? 1 : -1));
  if (ctrl && !e.altKey && !e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown') && !inText) return go(() => scrollTranscript(k === 'ArrowDown'));
  if (ctrl && ((e.shiftKey && !e.altKey) || (e.altKey && !e.shiftKey)) && e.code === 'KeyM') return go(openPermMenu);
  if (ctrl && e.shiftKey && !e.altKey && e.code === 'KeyI') return go(openModelMenu); // where the browser lets it through
  if (ctrl && e.shiftKey && !e.altKey && e.code === 'KeyE') return go(openEffortMenu);
  if (ctrl && e.shiftKey && !e.altKey && e.code === 'KeyH') return go(focusReply);
  // Ctrl+\ (close the pane) and Ctrl+Shift+\ (expand it) are handled in panes.js.
  if (ctrl && !e.altKey && !e.shiftKey && k === 'b' && !inText) return go(toggleSidebarShortcut);
  // Ctrl+Alt+letter; a letter AltGr turns into another character is left alone
  if (ctrl && e.altKey && !e.shiftKey && CHAT_ACTIONS[k]) return go(() => runChatAction(k));
});

// ---------------- Ctrl+/ : the shortcuts sheet ----------------
// The desktop app's section names and labels, for the keys that work in ChatLens.
const SHORTCUTS = [
  ['General', [['Search or start a session', 'Ctrl+K'], ['Toggle sidebar', 'Ctrl+B'], ['Keyboard shortcuts', 'Ctrl+/']]],
  ['Sessions', [['Next session', 'Ctrl+Shift+]'], ['Previous session', 'Ctrl+Shift+['],
    ...Object.entries(CHAT_ACTIONS).map(([l, a]) => [a.label, `Ctrl+Alt+${l.toUpperCase()}`]),
    ['Jump to previous prompt', 'Alt+↑'], ['Jump to next prompt', 'Alt+↓'], ['Scroll to top', 'Ctrl+↑'], ['Scroll to bottom', 'Ctrl+↓'],
    ['Transcript view', 'Ctrl+O'], ['Stop Claude\'s response', 'Esc'], ['Deny permission request', 'Esc'], ['Rewind the session to an earlier message', 'Esc Esc']]],
  ['Changes and files', [['Toggle changes', 'Ctrl+Shift+D']]],
  ['Panes', [['Close pane', 'Ctrl+\\'], ['Expand pane', 'Ctrl+Shift+\\']]],
  ['Composer', [['Send message', 'Enter'], ['New line in message', 'Shift+Enter'], ['Focus message box', 'Ctrl+Shift+H'], ['Open mode menu', 'Ctrl+Shift+M', 'Ctrl+Alt+M'], ['Open model menu', 'Ctrl+Shift+I'], ['Open effort selector', 'Ctrl+Shift+E'],
    ['Toggle fast mode', 'Ctrl+Alt+F'], ['Select menu item', '1…9'], ['Reuse an earlier prompt', '↑ / ↓'], ['Accept prompt suggestion', 'Tab'],
    ['Send now (into Claude\'s running reply)', 'Enter'], ['Queue for later (while Claude is working)', 'Ctrl+Enter'], ['Send now (with the box empty)', 'Ctrl+Enter']]],
];
let kbSheet = null;
function toggleSheet() { if (kbSheet) closeSheet(); else openSheet(); }
function openSheet() {
  closeChinMenu();
  const back = document.createElement('div');
  back.className = 'kbBack';
  back.innerHTML = `<div class="kbSheet" role="dialog" aria-modal="true" aria-label="Shortcuts">
    <div class="kbHead"><b>Shortcuts</b><button type="button" class="icon" data-kb-close aria-label="Close"><svg><use href="#i-close"/></svg></button></div>
    <label class="searchBox small"><svg><use href="#i-search"/></svg><input type="search" class="kbSearch" placeholder="Search shortcuts" aria-label="Search shortcuts"></label>
    <div class="kbList"></div></div>`;
  document.body.appendChild(back);
  kbSheet = back;
  const draw = (q = '') => {
    q = q.trim().toLowerCase();
    const keys = (s) => s.split(' ').map((w) => w.split('+').map((x) => `<kbd>${esc(x)}</kbd>`).join('<i>+</i>')).join(' ');
    const html = SHORTCUTS.map(([sec, rows]) => {
      const hit = rows.filter((r) => !q || r.join(' ').toLowerCase().includes(q) || sec.toLowerCase().includes(q));
      return hit.length ? `<div class="kbSec">${esc(sec)}</div>` + hit.map(([label, ...ks]) => `<div class="kbRow"><span>${esc(label)}</span><span class="kbKeys">${ks.map(keys).join('<em>or</em>')}</span></div>`).join('') : '';
    }).join('');
    back.querySelector('.kbList').innerHTML = html || '<div class="kbEmpty">No matching shortcuts</div>';
  };
  draw();
  back.querySelector('.kbSearch').addEventListener('input', (e) => draw(e.target.value));
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-kb-close]')) closeSheet(); });
  if (!coarse) back.querySelector('.kbSearch').focus();
}
function closeSheet() { kbSheet?.remove(); kbSheet = null; }

// Esc on a busy chat and the busy hint also follow the send button's state.
$('#reply').addEventListener('focus', busyHint);
new MutationObserver(busyHint).observe($('#replyBar .send'), { attributes: true, attributeFilter: ['aria-label'] });
// Trigger texts follow the values behind them (picked here, or changed by a plan approval or the Fast button).
for (const id of ['#replyModel', '#replyEffort', '#replyPerm']) $(id).addEventListener('change', syncComposerControls);
if ($('#replyFast')) new MutationObserver(syncComposerControls).observe($('#replyFast'), { attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
syncComposerControls();
