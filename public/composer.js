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
  <symbol id="i-cz-wave" viewBox="0 0 24 24"><path d="M4 11v2M8 8v8M12 5v14M16 8v8M20 11v2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></symbol>
  <symbol id="i-cz-folder" viewBox="0 0 24 24"><path d="M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v9.3A1.5 1.5 0 0 1 19 19.5H5a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-cube" viewBox="0 0 24 24"><path d="M12 3.2 4.5 7.3v9.4l7.5 4.1 7.5-4.1V7.3zM4.5 7.3 12 11.4l7.5-4.1M12 11.4v9.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-laptop" viewBox="0 0 24 24"><path d="M5.5 6.5a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1V15h-13zM3 15h18v1.8a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 16.8z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-note" viewBox="0 0 24 24"><path d="M5.5 5.5a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v8l-5 5h-7a1 1 0 0 1-1-1zM18.5 13.5h-4a1 1 0 0 0-1 1v4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-brain" viewBox="0 0 24 24"><path d="M12 5.5a3 3 0 0 0-5.6-1.2A3 3 0 0 0 4.5 9a3 3 0 0 0 .6 5.3A3.2 3.2 0 0 0 9 18.8a3 3 0 0 0 3 1.2zM12 5.5a3 3 0 0 1 5.6-1.2A3 3 0 0 1 19.5 9a3 3 0 0 1-.6 5.3 3.2 3.2 0 0 1-3.9 4.5A3 3 0 0 1 12 20zM12 5.5V20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-diffbox" viewBox="0 0 24 24"><rect x="4.5" y="4.5" width="15" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 8v6M9 11h6M9 16.5h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></symbol>
  <symbol id="i-cz-doc" viewBox="0 0 24 24"><path d="M6.5 4.5a1 1 0 0 1 1-1h6.5l4.5 4.5v11.5a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1zM14 3.5V8h4.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-gear" viewBox="0 0 24 24"><path d="M12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M10.3 3.5h3.4l.5 2.4 1.7 1 2.3-.8 1.7 2.9-1.8 1.6v2l1.8 1.6-1.7 2.9-2.3-.8-1.7 1-.5 2.4h-3.4l-.5-2.4-1.7-1-2.3.8-1.7-2.9 1.8-1.6v-2L4.1 9l1.7-2.9 2.3.8 1.7-1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></symbol>
  <symbol id="i-cz-server" viewBox="0 0 24 24"><rect x="4" y="4.5" width="16" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="4" y="13.5" width="16" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M7.5 7.5h.01M7.5 16.5h.01" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></symbol>
  <symbol id="i-cz-target" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="1" fill="currentColor"/></symbol>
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
  if (el.classList.contains('dropDown')) {
    // opens below its button, right edges lined up (the side panel's Show menu)
    el.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px';
    el.style.top = (r.bottom + 6) + 'px';
    el.style.maxHeight = Math.max(160, innerHeight - r.bottom - 16) + 'px';
  } else {
    // the model and mode menus open above the line under the box, from the button's right edge
    const right = el.classList.contains('alignRight');
    el.style.left = Math.max(8, Math.min(right ? r.right - w : r.left, innerWidth - w - 8)) + 'px';
    el.style.bottom = Math.max(8, innerHeight - r.top + 6) + 'px';
    el.style.maxHeight = Math.max(160, r.top - 16) + 'px';
  }
  placeSubMenu();
}
// A sub menu (Effort, More models) beside the row that opened it; on a phone it covers the menu, with a Back row.
function openSubMenu(row, html, onPick) {
  closeSubMenu();
  if (!cmenu) return null;
  const el = document.createElement('div');
  el.className = 'chinMenu subMenu';
  el.setAttribute('role', 'menu');
  const narrow = innerWidth < 600;
  el.innerHTML = (narrow ? `<button type="button" class="subBack" data-t="back"><svg><use href="#i-back"/></svg><span>Back</span></button>` : '') + html;
  document.body.appendChild(el);
  cmenu.sub = { el, row, onPick, narrow };
  row.setAttribute('aria-expanded', 'true');
  cmenu.el.querySelectorAll('.hasSub').forEach((x) => x.classList.toggle('subOpen', x === row));
  placeSubMenu();
  return el;
}
function placeSubMenu() {
  const sub = cmenu?.sub;
  if (!sub) return;
  const m = cmenu.el.getBoundingClientRect(), r = sub.row.getBoundingClientRect(), el = sub.el;
  const w = Math.min(el.offsetWidth, innerWidth - 16);
  if (sub.narrow) {
    el.style.left = Math.max(8, Math.min(m.left, innerWidth - w - 8)) + 'px';
    el.style.bottom = (innerHeight - m.bottom) + 'px';
    el.style.maxHeight = Math.max(160, m.bottom - 16) + 'px';
    return;
  }
  const left = m.right + 4 + w <= innerWidth - 8 ? m.right + 4 : Math.max(8, m.left - w - 4);
  el.style.left = left + 'px';
  el.style.bottom = Math.max(8, innerHeight - r.bottom - 5) + 'px';
  el.style.maxHeight = Math.max(160, r.bottom - 8) + 'px';
}
function closeSubMenu(refocus) {
  const sub = cmenu?.sub;
  if (!sub) return;
  sub.el.remove();
  sub.row.setAttribute('aria-expanded', 'false');
  sub.row.classList.remove('subOpen');
  cmenu.sub = null;
  if (refocus) sub.row.focus();
}
function closeChinMenu(refocus) {
  if (!cmenu) return;
  const a = cmenu.anchor;
  closeSubMenu();
  cmenu.el.remove();
  a.setAttribute('aria-expanded', 'false');
  cmenu = null;
  if (refocus) a.focus();
}
addEventListener('resize', placeChinMenu);
document.addEventListener('mousedown', (e) => { if (cmenu && !cmenu.el.contains(e.target) && !cmenu.sub?.el.contains(e.target) && !cmenu.anchor.contains(e.target)) closeChinMenu(); });
document.addEventListener('click', (e) => {
  const b = cmenu && e.target.closest('.chinMenu [data-v]');
  if (b && !b.disabled) { const pick = cmenu.sub?.el.contains(b) ? cmenu.sub.onPick : cmenu.onPick; closeChinMenu(true); pick(b.dataset.v, b); }
  // toggles keep the menu open; Back on a phone returns to the menu
  const t = cmenu && e.target.closest('.chinMenu [data-t]');
  if (t && !t.disabled) { if (t.dataset.t === 'back') return closeSubMenu(true); (cmenu.sub?.el.contains(t) ? cmenu.sub.onToggle : cmenu.onToggle)?.(t.dataset.t, t); }
});
document.addEventListener('keydown', (e) => {
  if (!cmenu) return;
  const inSub = !!cmenu.sub?.el.contains(document.activeElement);
  const box = inSub ? cmenu.sub.el : cmenu.el;
  const items = [...box.querySelectorAll('[data-v]:not([disabled]), [data-t]:not([disabled]), .hasSub')].filter((x) => x.offsetParent);
  const at = items.indexOf(document.activeElement);
  if (e.key === 'Escape' && cmenu.sub) { e.preventDefault(); e.stopImmediatePropagation(); closeSubMenu(true); return; }
  if (e.key === 'ArrowRight' && document.activeElement?.classList.contains('hasSub')) { e.preventDefault(); document.activeElement.click(); return; }
  if (e.key === 'ArrowLeft' && inSub) { e.preventDefault(); closeSubMenu(true); return; }
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeChinMenu(true); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1) + (at < 0 && e.key === 'ArrowUp' ? 1 : 0)) % items.length]?.focus(); }
  else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1]?.focus(); }
  else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const b = box.querySelector(`[data-key="${e.key}"]`);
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
  }, 'permMenu alignRight');
}
$('#permBtn').addEventListener('click', openPermMenu);
// The x on the mode chip: back to ChatLens's default mode for its chats.
const PERM_DEFAULT = 'bypassPermissions';
$('#permReset').addEventListener('click', () => {
  closeChinMenu();
  $('#replyPerm').value = PERM_DEFAULT;
  $('#replyPerm').dispatchEvent(new Event('change'));
});

// ---------------- model and effort ----------------
// The desktop app's menu: the main models (1-n), then Effort › and More models › as menus beside it.
// Built from Claude Code's own list when the server has it; this built-in list until then.
const MODEL_MAIN = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-fable-5-2', name: 'Fable 5.2' },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' }, { id: 'claude-haiku-5-5', name: 'Haiku 5.5' },
];
const MODEL_MORE = [['claude-fable-5-1', 'Fable 5.1'], ['claude-haiku-4-5', 'Haiku 4.5'], ['claude-sonnet-5', 'Sonnet 5'], ['claude-opus-5', 'Opus 5'], ['claude-fable-5', 'Fable 5'],
  ['claude-opus-4-8', 'Opus 4.8'], ['claude-opus-4-7', 'Opus 4.7'], ['claude-opus-4-6', 'Opus 4.6'], ['claude-sonnet-4-6', 'Sonnet 4.6']].map(([id, name]) => ({ id, name }));
// "Extra" stays Extra (the user's choice). Ultracode is a switch under the levels; ChatLens sends it as Max effort plus Ultracode.
const EFFORT_LEVELS = [
  { v: 'low', label: 'Low' }, { v: 'medium', label: 'Medium', badge: 'Recommended' }, { v: 'high', label: 'High' }, { v: 'xhigh', label: 'Extra' },
  { v: 'max', label: 'Max', warn: '3.5× or more usage' },
];
const EFFORT_HEAD = 'Higher effort means more thorough responses, but takes longer and uses your limits faster.';
const effortLabel = (v) => (v === 'ultracode' ? 'Ultracode' : EFFORT_LEVELS.find((x) => x.v === v)?.label || '');
// Main = Claude Code's aliases (opus, fable, sonnet, haiku...) in its order; More = the rest, each model once.
// A model is kept as its full id ("claude-opus-5-6"), so a chat stays on it when an alias moves on.
function modelLists() {
  const cat = state.catalog;
  if (!cat?.length) return { main: MODEL_MAIN, more: MODEL_MORE };
  const seen = new Set(), main = [], more = [];
  const add = (list, m) => { const k = modelKey(m.resolvedModel); if (m.value === 'default' || seen.has(k)) return; seen.add(k); list.push({ id: m.resolvedModel, name: m.displayName || modelLabel(m.resolvedModel) }); };
  for (const m of cat) if (!m.value.startsWith('claude-')) add(main, m);
  for (const m of cat) add(more, m);
  return main.length ? { main, more } : { main: more.slice(0, 4), more: more.slice(4) };
}
// The full id a saved value stands for ("opus" → the model it means now); ids Claude Code doesn't list stay as they are.
const modelIdOf = (id) => { const e = catalogEntry(id); return e ? e.resolvedModel : id; };
const sameModel = (a, b) => !!a && !!b && modelKey(modelIdOf(a)) === modelKey(modelIdOf(b));
const modelName = (id) => {
  const e = catalogEntry(id);
  if (e) return e.value === 'default' ? modelLabel(e.resolvedModel) : e.displayName || modelLabel(e.resolvedModel);
  return [...MODEL_MAIN, ...MODEL_MORE].find((m) => m.id === id)?.name || modelLabel(id || '');
};
// What the chosen model can do (unknown models: everything, as before).
const curModelInfo = () => catalogEntry($('#replyModel').value);
const effortLevels = () => { const e = curModelInfo(); return e ? EFFORT_LEVELS.filter((x) => e.supportedEffortLevels?.includes(x.v)) : EFFORT_LEVELS; };
const hasEffort = () => { const e = curModelInfo(); return !e || (e.supportsEffort && e.supportedEffortLevels?.length > 0); };
const checkSvg = '<svg class="mCheck"><use href="#i-cz-check"/></svg>';
function pickModel(id) { setSel($('#replyModel'), id, modelName(id)); $('#replyModel').dispatchEvent(new Event('change')); }
function pickEffort(v) { setSel($('#replyEffort'), v, effortLabel(v)); $('#replyEffort').dispatchEvent(new Event('change')); }
function openModelMenu() {
  if (!composerShown()) return;
  if (cmenu?.anchor === $('#modelBtn')) return closeChinMenu(true);
  const cur = $('#replyModel').value, eff = $('#replyEffort').value;
  const { main, more } = modelLists();
  const known = [...main, ...more].some((m) => sameModel(m.id, cur));
  // the selected model shows a check where the others show their number
  const item = (m, k) => `<button type="button" role="menuitemradio" aria-checked="${sameModel(m.id, cur)}" data-v="m:${esc(m.id)}" ${k ? `data-key="${k}"` : ''}>
      <span class="mText"><b>${esc(m.name)}</b></span>${sameModel(m.id, cur) ? checkSvg : k > 1 ? `<span class="mNum">${k}</span>` : ''}</button>`;
  // a model Claude Code no longer lists stays shown (as its id) at the top
  const el = openChinMenu($('#modelBtn'), (cur && !known ? item({ id: cur, name: state.catalog?.length ? cur : modelName(cur) }, 0) : '')
    + main.map((m, k) => item(m, k + 1)).join('')
    + `<div class="menuSep"></div>`
    + (hasEffort() ? `<button type="button" class="hasSub" data-sub="effort" aria-haspopup="menu" aria-expanded="false"><span class="mText"><b>Effort</b></span><span class="mVal">${esc(eff === 'ultracode' ? 'Max' : effortLabel(eff))}</span><svg class="mChev"><use href="#i-cz-right"/></svg></button>` : '')
    + (more.length ? `<button type="button" class="hasSub" data-sub="more" aria-haspopup="menu" aria-expanded="false"><span class="mText"><b>More models</b></span><svg class="mChev"><use href="#i-cz-right"/></svg></button>` : '')
    + `<div class="menuSep"></div><button type="button" class="menuRefresh" data-t="refresh" title="Ask the PC's Claude Code for its model list again"><span class="mText"><small>${state.modelsRefreshing ? 'Refreshing the model list…' : 'Refresh model list'}</small></span></button>`,
  (v) => pickModel(v.slice(2)), 'modelMenu alignRight');
  cmenu.onToggle = (t) => { if (t === 'refresh') refreshModels(); };
  const open = (row) => (row.dataset.sub === 'effort' ? openEffortSub(row) : openMoreSub(row));
  el.querySelectorAll('.hasSub').forEach((row) => {
    row.onclick = () => (cmenu?.sub?.row === row && !cmenu.sub.narrow ? closeSubMenu() : open(row));
    // a mouse opens them by resting on the row, as in the app
    row.onmouseenter = () => { if (!coarse && innerWidth >= 600 && cmenu?.sub?.row !== row) open(row); };
  });
  el.querySelectorAll('[data-v]').forEach((b) => (b.onmouseenter = () => { if (!coarse && innerWidth >= 600) closeSubMenu(); }));
}
// Refresh model list: the server asks the PC's Claude Code again (POST /api/models), then the menu is redrawn.
async function refreshModels() {
  if (state.modelsRefreshing) return;
  state.modelsRefreshing = true;
  const label = () => cmenu?.el.querySelector('[data-t="refresh"] small');
  if (label()) label().textContent = 'Refreshing the model list…';
  let note = '';
  try {
    const r = await api('/api/models', { method: 'POST' });
    if (Array.isArray(r.models) && r.models.length) noteCatalog({ catalog: r.models, models: r.main });
    else note = "The PC didn't answer; showing the list from before.";
  } catch (e) { note = `Could not refresh: ${e.message}`; }
  state.modelsRefreshing = false;
  if (cmenu?.anchor === $('#modelBtn')) { closeChinMenu(); openModelMenu(); if (note && label()) label().textContent = note; }
}
function openMoreSub(row) {
  const cur = $('#replyModel').value;
  const el = openSubMenu(row, modelLists().more.map((m) => `<button type="button" role="menuitemradio" aria-checked="${sameModel(m.id, cur)}" data-v="${esc(m.id)}"><span class="mText"><b>${esc(m.name)}</b></span>${sameModel(m.id, cur) ? checkSvg : ''}</button>`).join(''), pickModel);
  el?.classList.add('moreSub');
}
function effortSubHTML() {
  const eff = $('#replyEffort').value, ultra = eff === 'ultracode';
  const level = ultra ? 'max' : eff;
  const b = $('#replyFast'), info = curModelInfo(), levels = effortLevels();
  // only the levels this model has; Ultracode needs Max; Fast mode only on models that have it
  const fastShown = b && (!info || info.supportsFastMode);
  return `<div class="menuDesc">${esc(EFFORT_HEAD)}</div>`
    + levels.map((x, k) => `<button type="button" role="menuitemradio" aria-checked="${x.v === level}" data-v="${x.v}" data-key="${k + 1}">
      <span class="mText row"><b>${esc(x.label)}</b>${x.badge ? `<span class="mBadge">${esc(x.badge)}</span>` : ''}${x.warn ? `<span class="mBadge warn"><svg><use href="#i-cz-warn"/></svg>${esc(x.warn)}</span>` : ''}</span>${x.v === level ? checkSvg : ''}</button>`).join('')
    + (levels.some((x) => x.v === 'max') || fastShown ? `<div class="menuSep"></div>` : '')
    + (!levels.some((x) => x.v === 'max') ? '' : `<button type="button" role="menuitemcheckbox" aria-checked="${ultra}" data-t="ultracode" title="Max effort, and Claude runs substantive work as multi-agent workflows, which can use much more of your usage. For this chat in ChatLens.">
      <span class="mText"><b>Ultracode</b><small>Big coding tasks. Claude plans and runs the workflow.</small></span><span class="mSwitch"></span></button>`)
    + (fastShown ? `<button type="button" role="menuitemcheckbox" aria-checked="${fastIsOn()}" data-t="fast" ${b.disabled ? 'disabled' : ''} title="${esc(b.title || '')}">
      <span class="mText"><b>Fast mode</b><small>${esc(b.disabled ? (fastBlocked() || "Not available for this model") : 'Faster output, charged at a higher rate. Ctrl+Alt+F')}</small></span><span class="mSwitch"></span></button>` : '');
}
function openEffortSub(row) {
  const el = openSubMenu(row, effortSubHTML(), (v) => pickEffort(v));
  if (!el) return;
  el.classList.add('effortSub');
  cmenu.sub.onToggle = (t) => {
    if (t === 'ultracode') {
      const on = $('#replyEffort').value === 'ultracode';
      if (!on) ls.set('effortBeforeUltra', $('#replyEffort').value);
      pickEffort(on ? (ls.get('effortBeforeUltra', 'high') || 'high') : 'ultracode');
    } else if (t === 'fast') $('#replyFast')?.click();
    el.innerHTML = (cmenu.sub.narrow ? `<button type="button" class="subBack" data-t="back"><svg><use href="#i-back"/></svg><span>Back</span></button>` : '') + effortSubHTML();
    const v = cmenu.el.querySelector('[data-sub="effort"] .mVal');
    if (v) v.textContent = $('#replyEffort').value === 'ultracode' ? 'Max' : effortLabel($('#replyEffort').value);
    el.querySelector(`[data-t="${t}"]`)?.focus();
  };
}
$('#modelBtn').addEventListener('click', openModelMenu);
// The effort selector on its own (Ctrl+Shift+E): the model menu with Effort open.
function openEffortMenu() {
  if (!composerShown()) return;
  if (cmenu?.anchor !== $('#modelBtn')) openModelMenu();
  const row = cmenu?.el.querySelector('[data-sub="effort"]');
  if (row) { openEffortSub(row); cmenu.sub?.el.querySelector('[aria-checked="true"]')?.focus(); }
}
// Fast mode is a switch in the Effort menu; the hidden Fast button (Ctrl+Alt+F) keeps the per-chat setting.
const fastIsOn = () => typeof fastOn === 'function' && fastOn();

// Trigger texts like the desktop app: "Opus 5.5 High" (effort dimmer), the mode chip, Local or the PC.
function syncComposerControls() {
  const m = permMode();
  const pb = $('#permBtn');
  pb.textContent = m.label;
  pb.setAttribute('aria-label', `Permission mode: ${m.label}`);
  pb.title = m.v === 'bypassPermissions' ? 'Claude can modify or delete files without asking' : m.desc;
  // a mode other than the default shows as an orange chip with an x; Plan is plain text
  const chip = $('#permChip');
  chip.classList.toggle('isChip', m.v !== 'plan');
  chip.classList.toggle('warn', m.v !== 'plan');
  $('#permReset').classList.toggle('hidden', m.v === PERM_DEFAULT || m.v === 'plan');
  $('#permReset').title = `Back to ${PERM_MODES.find((x) => x.v === PERM_DEFAULT).label}`;
  const name = modelName($('#replyModel').value);
  const mb = $('#modelBtn');
  mb.innerHTML = `<span>${esc(name)}</span>${fastIsOn() ? '<span class="mFast">Fast</span>' : ''}${hasEffort() ? `<span class="mEff">${esc(effortLabel($('#replyEffort').value))}</span>` : ''}`;
  mb.setAttribute('aria-label', `Model: ${name}, effort ${effortLabel($('#replyEffort').value)}`);
  if (typeof renderUsage === 'function') renderUsage();
}

// ---------------- + : add files, slash commands, Send as me ----------------
function openPlusMenu() {
  const b = $('#plusBtn');
  if (cmenu?.anchor === b) return closeChinMenu(true);
  const asMeShown = !$('#asMeWrap').classList.contains('hidden');
  openChinMenu(b, `<button type="button" role="menuitem" data-v="files"><svg class="mIcon"><use href="#i-clip"/></svg><span class="mText"><b>Add files or photos</b></span></button>`
    + `<button type="button" role="menuitem" data-v="slash"><span class="mIcon slashIcon">/</span><span class="mText"><b>Slash commands</b></span></button>`
    + (asMeShown ? `<div class="menuSep"></div><button type="button" role="menuitemcheckbox" aria-checked="${$('#asMe').checked}" data-t="asme" title="${esc(ASME_TIP)}">
      <span class="mText"><b>Send as me</b><small>Counts as your own message, so approvals work; the desktop window shows it after it reloads</small></span><span class="mSwitch"></span></button>` : ''),
  (v) => {
    if (v === 'files') { pickTarget = 'reply'; $('#filePicker').click(); }
    else { const ta = $('#reply'); if (!ta.value.startsWith('/')) ta.value = '/' + ta.value; ta.focus(); ta.setSelectionRange(1, 1); ta.dispatchEvent(new Event('input', { bubbles: true })); }
  }, 'plusMenu');
  cmenu.onToggle = (t, el) => {
    if (t !== 'asme') return;
    $('#asMe').checked = !$('#asMe').checked;
    $('#asMe').dispatchEvent(new Event('change'));
    el.setAttribute('aria-checked', $('#asMe').checked);
  };
}
const ASME_TIP = 'On: counts as your own message, so approvals work; the desktop window shows it after it reloads. Off: relayed into the open window live, but it can\'t approve anything.';
$('#plusBtn').onclick = openPlusMenu;

// ---------------- voice mode (the waveform) ----------------
// Hands-free: talks to type, and a pause of about 2 seconds sends what you said; it keeps listening for the next
// message until you turn it off. Uses the browser's speech recognition, like the mic.
const VOICE_PAUSE_MS = 2000;
let voice = null; // { rec, timer }
function voiceUi() {
  const b = $('#voiceBtn'), on = !!voice;
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
  b.setAttribute('aria-label', on ? 'Turn off voice mode' : 'Voice mode');
  if (SpeechRec) b.title = on ? 'Voice mode on: listening. Pause for 2 seconds to send. Click to turn off.' : 'Voice mode: talk hands-free; a pause of 2 seconds sends';
  state.voiceOn = on;
  if (typeof setReplyPlaceholder === 'function') setReplyPlaceholder();
}
function voiceListen() {
  if (!voice) return;
  const ta = $('#reply');
  const base = ta.value && !/\s$/.test(ta.value) ? ta.value + ' ' : ta.value;
  let said = '';
  const rec = new SpeechRec();
  rec.lang = navigator.language || 'en-US';
  rec.interimResults = true;
  rec.continuous = true;
  voice.rec = rec;
  rec.onresult = (e) => {
    if (voice?.rec !== rec) return;
    let interim = '';
    for (let k = e.resultIndex; k < e.results.length; k++) {
      if (e.results[k].isFinal) said += e.results[k][0].transcript; else interim += e.results[k][0].transcript;
    }
    ta.value = base + said + interim; autoGrow(ta); updateSendButton(); setReplyPlaceholder();
    clearTimeout(voice.timer);
    if ((said + interim).trim()) voice.timer = setTimeout(voiceSend, VOICE_PAUSE_MS);
  };
  rec.onerror = (e) => {
    if (!['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) return;
    replyNotice(e.error === 'audio-capture' ? 'Voice mode found no microphone.' : 'The browser blocked the microphone. Allow it for this site to use voice mode.', true);
    voiceStop();
  };
  // the browser ends a session now and then: keep listening while voice mode is on
  rec.onend = () => { if (voice?.rec === rec) { voice.rec = null; setTimeout(() => { if (voice && !voice.rec) voiceListen(); }, 250); } };
  try { rec.start(); } catch { voiceStop(); }
}
function voiceSend() {
  if (!voice) return;
  if (!$('#reply').value.trim() || $('#reply').disabled) return;
  const r = voice.rec; voice.rec = null;
  try { r?.abort(); } catch { /* already ended */ }
  $('#replyBar').requestSubmit();
  setTimeout(() => { if (voice && !voice.rec) voiceListen(); }, 400);
}
function voiceStart() {
  if (!SpeechRec || voice) return;
  if (dictation) dictation.stop();
  voice = { rec: null, timer: 0 };
  voiceUi();
  voiceListen();
  $('#reply').focus();
}
function voiceStop() {
  const v = voice;
  voice = null;
  if (v) { clearTimeout(v.timer); try { v.rec?.abort(); } catch { /* ended */ } }
  voiceUi();
}
if (!SpeechRec) {
  $('#voiceBtn').disabled = true;
  $('#voiceBtn').title = 'Voice mode needs speech recognition, which this browser doesn\'t have. Try Chrome or Edge.';
} else $('#voiceBtn').onclick = () => (voice ? voiceStop() : voiceStart());
// leaving the chat turns it off
addEventListener('hashchange', () => { if (voice) voiceStop(); });

// ---------------- one line until it needs more ----------------
// Like the app: + | text | buttons on one line; once the text wraps (or files are attached) it gets the full width.
const autoGrowBase = autoGrow;
function fitComposer() {
  const ta = $('#reply'), box = ta.closest('.composerBox');
  if (!ta.value) box.classList.remove('tall');
  else if (!box.classList.contains('tall') && (ta.value.includes('\n') || ta.scrollHeight > 52)) box.classList.add('tall');
  autoGrowBase(ta);
}
autoGrow = (el) => (el?.id === 'reply' ? fitComposer() : autoGrowBase(el));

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
  const no = cardKey('deny'), yes = cardKey('allowOnce'), say = (a, b) => [a, b].filter(Boolean).join(', ');
  const cardHint = kind === 'permission' ? say(no && `${no} to deny`, yes && `${yes} to allow`) : kind === 'plan' ? say(no && `${no} to revise the plan`, yes && `${yes} to accept`) : ''; // a question is answered by picking
  setComposerHint(!replyBusy() ? '' : has ? (newlineMode() ? 'Ctrl+Enter to send, Ctrl+Alt+Shift+Enter to queue for later' : 'Enter to send, Ctrl+Enter to queue for later') : kind ? cardHint : (queuedHere().some((q) => !q.response) ? 'Ctrl+Enter to send the queue now' : 'Esc to stop'));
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
// a menu never outlives the chat it was opened on
addEventListener('hashchange', () => closeChinMenu());
