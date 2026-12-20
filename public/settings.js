// ChatLens: the Settings modal (left nav and pages, like the desktop app's Settings), its Code page,
// Desktop app → Keyboard shortcuts (rebindable keys, "Enter starts a new line"), and the key layer that
// makes custom bindings work. Loaded after app.js, panes.js and composer.js and uses their helpers.

// ---------------- the modal: nav, pages, search ----------------
const SET_PAGES = ['account', 'usage', 'appearance', 'notifications', 'code', 'desktop', 'shortcuts', 'pcs'];
const setBox = $('#settings .setBox');
function setShowPage(page) {
  if (!SET_PAGES.includes(page) || (page === 'pcs' && !state.hosted)) page = 'code';
  state.setPage = page;
  const navPage = $(`#settings .setPage[data-page="${page}"]`)?.dataset.parent || page;
  document.querySelectorAll('#settings .setPage').forEach((s) => s.classList.toggle('on', s.dataset.page === page));
  document.querySelectorAll('#settings .setNav [data-page]').forEach((b) => { b.classList.toggle('on', b.dataset.page === navPage); b.setAttribute('aria-current', b.dataset.page === navPage ? 'page' : 'false'); });
  setBox.classList.add('pageOpen');
  $('#setNavBack').classList.toggle('hidden', !mqPhone.matches);
  $('#settingsTitle').textContent = mqPhone.matches ? $(`#settings .setPage[data-page="${page}"]`).dataset.title : 'Settings';
  if (page !== 'shortcuts') ls.set('settingsPage', page);
  if (page === 'usage') drawSetUsage();
  if (page === 'code') drawCodePage();
  if (page === 'notifications') drawPushSettings();
  if (page === 'shortcuts') { drawKeysPage(); if (!coarse) $('#settings .kSearch').focus(); }
  $('#settings .setPages').scrollTop = 0;
}
function setShowNav() { // a phone shows the list of pages first
  setBox.classList.remove('pageOpen');
  $('#setNavBack').classList.add('hidden');
  $('#settingsTitle').textContent = 'Settings';
}
// Settings opens on the page you last used (a phone starts on the list).
function openSettingsAt(page) {
  if ($('#settings').classList.contains('hidden')) { openSettings(); $('#pcPair').classList.add('hidden'); loadPcs(); drawNotifySettings(); }
  document.querySelectorAll('#settings .pcsOnly').forEach((x) => x.classList.toggle('hidden', !state.hosted));
  if (page) setShowPage(page); else if (mqPhone.matches) setShowNav(); else setShowPage(ls.get('settingsPage', 'code'));
}
document.querySelectorAll('.openSettings').forEach((b) => b.addEventListener('click', () => openSettingsAt()));
$('#settings .setNav').addEventListener('click', (e) => { const b = e.target.closest('[data-page]'); if (b) { clearSetSearch(); setShowPage(b.dataset.page); } });
$('#setNavBack').addEventListener('click', () => (state.setPage === 'shortcuts' ? setShowPage('desktop') : setShowNav()));
$('#setOpenKeys').addEventListener('click', () => setShowPage('shortcuts'));
// Send as me: the same switch as the + menu's (the hidden checkbox under the box keeps it).
$('#setAsMe').checked = $('#asMe').checked;
$('#setAsMe').addEventListener('change', (e) => { $('#asMe').checked = e.target.checked; $('#asMe').dispatchEvent(new Event('change')); });
$('#asMe').addEventListener('change', () => { $('#setAsMe').checked = $('#asMe').checked; });

// Search: every page's rows that match, under their page's name.
function clearSetSearch() { if ($('#setSearch').value) { $('#setSearch').value = ''; runSetSearch(); } }
function runSetSearch() {
  const q = $('#setSearch').value.trim().toLowerCase();
  setBox.classList.toggle('searching', !!q);
  if (q) drawKeysPage();
  let any = false;
  document.querySelectorAll('#settings .setPage').forEach((pg) => {
    if (pg.id === 'pcsSection' && !state.hosted) return;
    let hits = 0;
    pg.querySelectorAll('.setRow, .keyRow').forEach((r) => { const on = !q || (r.dataset.q || r.textContent).toLowerCase().includes(q); r.classList.toggle('setMiss', !on); if (on) hits++; });
    pg.querySelectorAll('h4, h5').forEach((h) => { // a heading stays while a row under it matches
      let n = h.nextElementSibling, keep = !q;
      while (!keep && n && !/^H[45]$/.test(n.tagName)) { if ((n.matches('.setRow, .keyRow') && !n.classList.contains('setMiss')) || n.querySelector?.('.keyRow:not(.setMiss)')) keep = true; n = n.nextElementSibling; }
      h.classList.toggle('setMiss', !keep);
    });
    pg.classList.toggle('hit', !!q && hits > 0);
    any ||= hits > 0;
  });
  $('#setNoMatch').classList.toggle('hidden', !q || any);
  $('#setNoMatch').textContent = q ? `Nothing matches “${$('#setSearch').value.trim()}”` : '';
  if (!q && state.setPage) setShowPage(state.setPage);
  else if (q) setBox.classList.add('pageOpen');
}
$('#setSearch').addEventListener('input', runSetSearch);
$('#setSearch').addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#setSearch').value) { e.preventDefault(); e.stopPropagation(); clearSetSearch(); } });
new MutationObserver(() => { if ($('#settings').classList.contains('hidden')) { stopKeyCapture(); clearSetSearch(); } }).observe($('#settings'), { attributes: true, attributeFilter: ['class'] });

// ---------------- Usage ----------------
async function drawSetUsage() {
  const box = $('#setUsage');
  if (!state.usage) box.textContent = 'Loading…';
  await refreshUsage().catch(() => {});
  const u = state.usage;
  if (!u) { box.textContent = 'Plan usage isn’t available right now. It comes from Claude Code on the PC.'; return; }
  const pct = (x) => `${Math.round((x.utilization || 0) * 100)}%`;
  const row = (label, x) => (x ? `<div class="setRow suRow"><span><b>${esc(label)}</b><small>${esc(resetText(x))}</small></span><span class="suBar"><span class="ubar"><i style="width:${Math.min(100, Math.round(x.utilization * 100))}%"></i></span><span class="suPct">${pct(x)} used</span></span></div>` : '');
  box.classList.remove('muted', 'small');
  box.innerHTML = (u.plan ? `<p class="muted small">Plan: ${esc(u.plan)}</p>` : '') + row('Current session', u.five_hour) + row('Weekly · All models', u.seven_day)
    + (u.extra || []).map((x) => row(`Weekly · ${x.name}`, x)).join('') + `<p class="muted small">As of ${esc(fmtShort(u.at))}.</p>`;
}

// ---------------- Notifications → Phone and app notifications ----------------
// Web Push: this device signs up with the server's key; the server decides what to send and when.
const PUSH_DEFAULTS = { permission: 'banner', question: 'banner', idle: 'banner' };
const pushCan = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
function pushLabel() {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'a device';
  const app = matchMedia('(display-mode: standalone)').matches ? 'ChatLens app' : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${app} on ${os}`;
}
const keyBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4)), (c) => c.charCodeAt(0));
let pushDevices = [];
async function drawPushSettings(msg) {
  const id = ls.get('pushDevice', null);
  try { pushDevices = (await api('/api/push/devices')).devices; } catch (e) { $('#pushDevices').textContent = e.message; return; }
  if (id && !pushDevices.some((d) => d.id === id)) ls.set('pushDevice', null); // removed elsewhere
  const mine = pushDevices.find((d) => d.id === ls.get('pushDevice', null));
  $('#pushToggle').textContent = mine ? 'Turn off for this device' : 'Turn on for this device';
  $('#pushToggle').disabled = !pushCan();
  $('#pushKinds').classList.toggle('hidden', !mine);
  document.querySelectorAll('[data-push]').forEach((s) => { s.value = mine?.settings?.[s.dataset.push] || PUSH_DEFAULTS[s.dataset.push]; });
  $('#pushMsg').textContent = msg ?? (!pushCan() ? "This browser can't get push notifications. On a phone, use the ChatLens app or add ChatLens to the home screen."
    : 'Notification' in window && Notification.permission === 'denied' ? 'The browser is blocking notifications from ChatLens. Allow them in its site settings, then turn this on.'
    : mine ? `On, as “${mine.label}”.` : 'Off.');
  $('#pushDevices').innerHTML = pushDevices.map((d) => `
    <div class="pcRow">
      <div class="pcInfo"><div class="pcName">${esc(d.label)}${d.id === mine?.id ? ' <i class="setBadge">This device</i>' : ''}</div>
        <div class="pcMeta">Added ${esc(fmtDate(d.created))}${d.last_error ? ` · last send failed: ${esc(d.last_error)}` : d.last_ok ? ` · last sent ${esc(fmtDate(d.last_ok))}` : ''}</div></div>
      <button type="button" data-push-remove="${esc(d.id)}">Remove</button>
    </div>`).join('') || '<div class="muted small">No devices yet.</div>';
}
async function pushTurnOn() {
  let perm = Notification.permission;
  if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; } }
  if (perm !== 'granted') return drawPushSettings('Notifications were not allowed, so this device is still off.');
  const reg = await swReady();
  if (!reg) return drawPushSettings("ChatLens's service worker didn't start in this browser.");
  await navigator.serviceWorker.ready;
  const { key } = await api('/api/push/key');
  let sub = await reg.pushManager.getSubscription();
  // Signed up with another server key before (a different ChatLens): start over.
  const had = sub?.options?.applicationServerKey;
  if (sub && had && btoa(String.fromCharCode(...new Uint8Array(had))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  const settings = {};
  document.querySelectorAll('[data-push]').forEach((s) => { settings[s.dataset.push] = s.value; });
  const d = await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON(), label: pushLabel(), settings }) });
  ls.set('pushDevice', d.id);
  heartbeat();
  $('#pushTestMsg').textContent = '';
  drawPushSettings();
}
async function pushTurnOff() {
  const id = ls.get('pushDevice', null);
  ls.set('pushDevice', null);
  const sub = await swReady()?.then((r) => r?.pushManager.getSubscription()).catch(() => null);
  await sub?.unsubscribe().catch(() => {});
  if (id) await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ device: id }) }).catch(() => {});
  $('#pushTestMsg').textContent = '';
  drawPushSettings();
}
$('#pushToggle').addEventListener('click', async (e) => {
  e.currentTarget.disabled = true;
  try { await (ls.get('pushDevice', null) ? pushTurnOff() : pushTurnOn()); } catch (err) { drawPushSettings(`Couldn't turn notifications on: ${err.message}`); }
});
document.querySelectorAll('[data-push]').forEach((s) => s.addEventListener('change', async () => {
  const id = ls.get('pushDevice', null);
  if (!id) return;
  const settings = {};
  document.querySelectorAll('[data-push]').forEach((x) => { settings[x.dataset.push] = x.value; });
  try { await api(`/api/push/devices/${id}`, { method: 'PUT', body: JSON.stringify({ settings }) }); } catch (err) { sbToast(`Couldn't save that: ${err.message}`); }
}));
$('#pushTest').addEventListener('click', async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  $('#pushTestMsg').textContent = 'Sending…';
  try { await api('/api/push/test', { method: 'POST', body: JSON.stringify({ device: ls.get('pushDevice', null) }) }); $('#pushTestMsg').textContent = 'Sent. It should appear in a few seconds.'; } catch (err) { $('#pushTestMsg').textContent = err.message; drawPushSettings(); }
  b.disabled = false;
});
$('#pushDevices').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-push-remove]');
  if (!b) return;
  if (b.dataset.pushRemove === ls.get('pushDevice', null)) return pushTurnOff();
  b.disabled = true;
  try { await api(`/api/push/devices/${b.dataset.pushRemove}`, { method: 'DELETE' }); } catch (err) { sbToast(err.message); }
  drawPushSettings();
});

// ---------------- Code ----------------
const promptSuggestionsOn = () => ls.get('promptSuggestions', true);
function drawCodePage() {
  $('#setStatusLabels').checked = !!sbView().meta;
  $('#setSuggest').checked = promptSuggestionsOn();
  $('#setNextSteps').checked = nextStepsOn();
  const v = defaultView();
  $('#setViewSeg').querySelectorAll('[data-v]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === v)));
  readAutoMemory();
}
$('#setStatusLabels').addEventListener('change', (e) => setSbView({ meta: e.target.checked }));
$('#setSuggest').addEventListener('change', (e) => { ls.set('promptSuggestions', e.target.checked); if (e.target.checked) suggestSoon(); else loadSuggestion(); });
$('#setViewSeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-v]');
  if (!b) return;
  $('#setView').value = b.dataset.v;
  $('#setView').dispatchEvent(new Event('change'));
  drawCodePage();
});
// The chat whose PC answers questions about Claude Code's own files: the open one, else the latest.
function setChatForPc() {
  if (state.chat && !state.chat._new && !state.chat.subagent && state.byId?.has(state.chat.session_id)) return state.chat.session_id;
  return [...(state.chats || [])].filter((c) => !c.hidden && c.cwd).sort((a, b) => lastAt(b).localeCompare(lastAt(a)))[0]?.session_id || null;
}
// Auto memory: Claude Code's own switch, shown as it is on the PC (ChatLens can't change it).
let autoMemAsked = 0;
async function readAutoMemory() {
  if (Date.now() - autoMemAsked < 60e3) return;
  autoMemAsked = Date.now();
  const sid = setChatForPc();
  if (!sid) return;
  try {
    const r = await api(`/api/chat/${sid}/memory`);
    if (typeof r.auto_memory !== 'boolean') return; // an older PC agent doesn't say
    $('#setAutoMemory').checked = r.auto_memory;
    $('#setAutoMemoryRow').classList.remove('hidden');
    $('#setAutoMemoryRow').title = `${r.auto_memory ? 'On' : 'Off'} in Claude Code's settings on the PC. Change it there (autoMemoryEnabled); ChatLens only reads it.`;
  } catch { /* the PC is offline */ }
}
// Personal instructions → Edit: the /memory editor, opened on your own CLAUDE.md.
$('#setPersonal').addEventListener('click', async () => {
  const sid = setChatForPc();
  if (!sid) return sbToast('Open a chat first: the editor reads the file through that chat’s PC.');
  closeSettings();
  if (state.chat?.session_id !== sid || state.newChat) {
    if (mqPhone.matches) document.body.dataset.view = 'chat';
    location.hash = `#/chat/${sid}`;
    for (let k = 0; k < 100 && state.chat?.session_id !== sid; k++) await new Promise((r) => setTimeout(r, 50));
    if (state.chat?.session_id !== sid) return;
  }
  await cmdMemory();
  const mine = [...document.querySelectorAll('#cmdCard .memFile')].find((f) => /all projects/.test(f.querySelector('.memHead b')?.textContent || ''));
  mine?.querySelector('[data-mem-edit]')?.click();
  mine?.scrollIntoView({ block: 'nearest' });
});

// ---------------- keyboard shortcuts: what ChatLens has, and custom bindings ----------------
// A key is written like the desktop app's Settings shows it: Ctrl+Shift+K, Alt+↑, Esc.
const KEY_NAMES = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc', ' ': 'Space' };
const CODE_KEYS = { Backslash: '\\', BracketLeft: '[', BracketRight: ']', Slash: '/', Comma: ',', Period: '.', Backquote: '`', Minus: '-', Equal: '=', Semicolon: ';', Quote: "'" };
function comboOf(e) {
  if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock'].includes(e.key)) return null;
  let k = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : CODE_KEYS[e.code] || KEY_NAMES[e.key] || (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  if (k === 'Unidentified' || !k) return null;
  return [(e.ctrlKey || e.metaKey) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
}
// Keys the browser keeps for itself (a page never sees them), and ones that would stop typing.
const BROWSER_KEYS = new Set(['Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+Shift+W', 'Ctrl+Shift+T', 'Ctrl+Shift+N', 'Alt+F4', 'Ctrl+PageUp', 'Ctrl+PageDown']);
const browserKeeps = (k) => BROWSER_KEYS.has(k);
function keyRefusal(k) {
  if (browserKeeps(k)) return `The browser keeps ${k} for itself, so ChatLens would never see it.`;
  if (/^(Ctrl\+)?(Shift\+)?[1-9]$/.test(k) && k.startsWith('Ctrl')) return `${k} opens a session from the sidebar (Jump to session).`;
  if (!/^(Ctrl|Alt)\+/.test(k) && !/^(Shift\+)?(F\d{1,2}|Esc)$/.test(k)) return 'Use Ctrl or Alt with it, so typing still works.';
  if (/^Ctrl\+[CVXAZY]$/.test(k)) return `${k} is copy, paste or undo.`;
  return '';
}
const inTextNow = (e) => isTypingField(e.target);
const chatOpen = () => !!state.chat && !state.newChat;
// The previous chat you looked at, for Switch between recents.
const recentChats = [];
function noteRecent() { const m = location.hash.match(/^#\/chat\/([\w-]+)/); if (!m) return; const i = recentChats.indexOf(m[1]); if (i >= 0) recentChats.splice(i, 1); recentChats.unshift(m[1]); recentChats.length = Math.min(recentChats.length, 20); }
window.addEventListener('hashchange', noteRecent);
noteRecent();
function switchRecent() {
  const id = recentChats.find((x) => x !== state.chat?.session_id && state.byId?.has(x));
  if (!id) return sbToast('No other recent session yet.');
  if (mqPhone.matches) document.body.dataset.view = 'chat';
  location.hash = `#/chat/${id}`;
}
// Close tab, pane, or session: the open pane, else (on a phone) back to the list.
function closeTabPaneSession() {
  if (state.paneKind) return closePane();
  if (mqPhone.matches && document.body.dataset.view !== 'list') return setView('list');
}
// Search (Ctrl+Shift+K): the search box, searching inside messages for what is in it.
function searchMessages() {
  shortcutSearch();
  if ($('#q').value.trim()) $('#q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  else sbToast('Type, then press Enter to search inside messages.');
}
// Find (Ctrl+F): the find-in-chat bar under the title; Esc in it closes it again.
function openFind() {
  $('#chatHeader').classList.add('tools-open');
  $('#findInChat').focus(); $('#findInChat').select();
}
$('#findInChat').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault(); e.stopPropagation();
  if ($('#findInChat').value) { $('#findInChat').value = ''; $('#findInChat').dispatchEvent(new Event('input')); }
  $('#chatHeader').classList.remove('tools-open');
  $('#findInChat').blur();
});
function stopIfBusy() { if (replyBusy()) stopPending(); }
// Esc means "stop" only when nothing else would take it.
const escWouldStop = (e) => replyBusy() && !kbSheet && !state.usageOpen && !state.sbMenu && !$('#slashMenu') && !cardOpen() && !otherOverlay() && !document.body.classList.contains('claude-open') && (!inTextNow(e) || e.target === $('#reply'));

// Every shortcut ChatLens has, in the desktop app's sections and words.
// run: what it does; own: ChatLens handles its keys here (else the default keys are handled where the
// feature lives and only a custom binding comes through here); fixed: can't be rebound (why).
const KEYMAP = [
  // General, in the app's order
  { id: 'search', sec: 'General', label: 'Search or start a session', keys: ['Ctrl+K'], run: shortcutSearch },
  { id: 'searchMsgs', sec: 'General', label: 'Search', keys: ['Ctrl+Shift+K'], run: searchMessages, own: true },
  { id: 'recents', sec: 'General', label: 'Switch between recents', keys: ['Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+Q'], run: switchRecent, own: true },
  { id: 'toggleSidebar', sec: 'General', label: 'Toggle sidebar', keys: ['Ctrl+B'], run: toggleSidebarShortcut, can: (e) => !inTextNow(e) },
  { id: 'sheet', sec: 'General', label: 'Keyboard shortcuts', keys: ['Ctrl+/'], run: toggleSheet },
  { id: 'settings', sec: 'General', label: 'Settings', keys: ['Ctrl+,'], run: () => openSettingsAt(), own: true },
  { id: 'closeTab', sec: 'General', label: 'Close tab, pane, or session', keys: ['Ctrl+W'], run: closeTabPaneSession, own: true },
  { id: 'find', sec: 'General', label: 'Find', keys: ['Ctrl+F'], run: openFind, own: true, can: chatOpen },
  // Sessions
  { id: 'stop', sec: 'Sessions', label: 'Stop Claude’s response', keys: ['Esc'], run: stopIfBusy, block: escWouldStop },
  { id: 'jump', sec: 'Sessions', label: 'Jump to session', keys: ['Ctrl+1…9', 'Alt+1…9'], fixed: 'Hold Ctrl to see the numbers in the sidebar.' },
  { id: 'next', sec: 'Sessions', label: 'Next session', keys: ['Ctrl+Shift+]'], run: () => stepChat(1) },
  { id: 'prev', sec: 'Sessions', label: 'Previous session', keys: ['Ctrl+Shift+['], run: () => stepChat(-1) },
  ...Object.entries(CHAT_ACTIONS).map(([l, a]) => ({ id: 'chat-' + l, sec: 'Sessions', label: a.label, keys: [`Ctrl+Alt+${l.toUpperCase()}`], run: () => runChatAction(l), can: chatOpen })),
  { id: 'promptUp', sec: 'Sessions', label: 'Jump to previous prompt', keys: ['Alt+↑'], run: () => jumpPrompt(-1), can: chatOpen },
  { id: 'promptDown', sec: 'Sessions', label: 'Jump to next prompt', keys: ['Alt+↓'], run: () => jumpPrompt(1), can: chatOpen },
  { id: 'view', sec: 'Sessions', label: 'Transcript view', keys: ['Ctrl+O'], run: () => setViewMode(VIEWS[(VIEWS.indexOf(viewMode()) + 1) % VIEWS.length], true), can: chatOpen },
  { id: 'top', sec: 'Sessions', label: 'Scroll to top', keys: ['Ctrl+↑'], run: () => scrollTranscript(false), can: (e) => !inTextNow(e) },
  { id: 'bottom', sec: 'Sessions', label: 'Scroll to bottom', keys: ['Ctrl+↓'], run: () => scrollTranscript(true), can: (e) => !inTextNow(e) },
  // keys of the card that is open (permission, question, plan): they may share keys with the shortcuts above
  { id: 'deny', sec: 'Sessions', label: 'Deny permission request', keys: ['Esc'], ctx: 'card' },
  { id: 'allowOnce', sec: 'Sessions', label: 'Allow once, or accept the plan', keys: ['Ctrl+Enter'], ctx: 'card' },
  { id: 'alwaysAllow', sec: 'Sessions', label: 'Always allow', keys: ['Ctrl+Shift+Enter'], ctx: 'card' },
  { id: 'rewind', sec: 'Sessions', label: 'Rewind the session to an earlier message', keys: ['Esc Esc'], fixed: 'Esc twice in the empty message box edits your last message.' },
  { id: 'changes', sec: 'Changes and files', label: 'Toggle changes', keys: ['Ctrl+Shift+D'], run: () => (paneOn('diff') ? closePane('diff') : openChanges({})), can: chatOpen },
  { id: 'closePane', sec: 'Panes', label: 'Close pane', keys: ['Ctrl+\\'], run: () => closePane(), can: () => !!state.paneKind },
  { id: 'expandPane', sec: 'Panes', label: 'Expand or collapse pane', keys: ['Ctrl+Shift+\\'], run: togglePaneExpand, can: () => !!state.paneKind },
  { id: 'send', sec: 'Composer', label: 'Send message', keys: ['Enter'], fixed: 'Follows “Enter starts a new line”.', dyn: () => (newlineMode() ? ['Ctrl+Enter'] : ['Enter']) },
  { id: 'newline', sec: 'Composer', label: 'New line in message', keys: ['Shift+Enter'], fixed: 'Follows “Enter starts a new line”.', dyn: () => (newlineMode() ? ['Enter', 'Shift+Enter'] : ['Shift+Enter']) },
  { id: 'queue', sec: 'Composer', label: 'Queue for later (while Claude is working)', keys: ['Ctrl+Enter'], fixed: 'Follows “Enter starts a new line”.', dyn: () => (newlineMode() ? ['Ctrl+Alt+Shift+Enter'] : ['Ctrl+Enter']) },
  { id: 'focusBox', sec: 'Composer', label: 'Focus message box', keys: ['Ctrl+Shift+H'], run: focusReply },
  { id: 'modeMenu', sec: 'Composer', label: 'Open mode menu', keys: ['Ctrl+Shift+M', 'Ctrl+Alt+M'], run: openPermMenu },
  { id: 'modelMenu', sec: 'Composer', label: 'Open model menu', keys: ['Ctrl+Shift+I'], run: openModelMenu },
  { id: 'effortMenu', sec: 'Composer', label: 'Open effort selector', keys: ['Ctrl+Shift+E'], run: openEffortMenu },
  { id: 'fast', sec: 'Composer', label: 'Toggle fast mode', keys: ['Ctrl+Alt+F'], run: () => $('#replyFast').click(), can: () => !$('#replyBar').classList.contains('hidden') && !$('#replyFast').disabled },
  { id: 'menuItem', sec: 'Composer', label: 'Select menu item', keys: ['1…9'], fixed: 'Inside an open menu.' },
  { id: 'history', sec: 'Composer', label: 'Reuse an earlier prompt', keys: ['↑', '↓'], fixed: 'At the start or end of the message box.' },
  { id: 'suggestion', sec: 'Composer', label: 'Accept prompt suggestion', keys: ['Tab'], fixed: 'In the empty message box.' },
];
const RECOMMENDED = ['stop', 'closeTab', 'toggleSidebar', 'search', 'searchMsgs', 'recents'];
const KEY_SECTIONS = ['General', 'Sessions', 'Changes and files', 'Panes', 'Composer'];
const keyById = new Map(KEYMAP.map((s) => [s.id, s]));
const customKeys = () => ls.get('keyBindings', {});
const isCustom = (s) => Object.prototype.hasOwnProperty.call(customKeys(), s.id);
const keysOf = (s) => (s.dyn ? s.dyn() : isCustom(s) ? customKeys()[s.id] : s.keys);
const newlineMode = () => !!ls.get('enterNewline', false);
// A card's keys only count while it is open, so they are checked against each other, not the rest.
const sameCtx = (a, b) => (a.ctx || '') === (b.ctx || '');
const cardKeys = (id) => keysOf(keyById.get(id));
const isCardKey = (k) => !!k && cardOpen() && KEYMAP.some((s) => s.ctx === 'card' && keysOf(s).includes(k));
function setKeys(id, keys) {
  const all = customKeys(), s = keyById.get(id);
  if (keys == null || JSON.stringify(keys) === JSON.stringify(s.keys)) delete all[id]; else all[id] = keys;
  ls.set('keyBindings', all);
  syncSheet();
}

// The key layer: custom bindings first; a rebound shortcut's old keys stop doing it.
window.addEventListener('keydown', (e) => {
  if (e.isComposing || keyCapture || e.defaultPrevented) return;
  const k = comboOf(e);
  // An open card's keys go to the card (from the empty message box too; with text there they send or queue it).
  if (isCardKey(k) && !(e.target === $('#reply') && $('#reply').value.trim())) return;
  // Enter starts a new line: Ctrl+Enter sends, Ctrl+Alt+Shift+Enter queues.
  const box = e.target === $('#reply') || e.target === $('#prompt');
  if (box && e.key === 'Enter' && newlineMode() && !coarse && !$('#slashMenu') && !$('#mentionMenu') && !cmenu) {
    const ctrl = e.ctrlKey || e.metaKey;
    if (!ctrl && !e.altKey) { e.stopImmediatePropagation(); return; } // the box adds the new line
    if (ctrl && !e.altKey && !e.shiftKey) { e.preventDefault(); e.stopImmediatePropagation(); return e.target === $('#reply') ? sendFromKeys() : $('#composer').requestSubmit(); }
    if (ctrl && e.altKey && e.shiftKey && e.target === $('#reply')) { e.preventDefault(); e.stopImmediatePropagation(); return queueFromBox(); }
  }
  if (!k) return;
  for (const s of KEYMAP) {
    if (!s.run || s.fixed || !(s.own || isCustom(s))) continue;
    if (keysOf(s).includes(k) && (s.can?.(e) ?? true)) { e.preventDefault(); e.stopImmediatePropagation(); s.run(e); return; }
  }
  for (const s of KEYMAP) {
    if (!s.run || s.own || !isCustom(s) || !s.keys.includes(k)) continue;
    if (KEYMAP.some((t) => t !== s && !t.fixed && sameCtx(t, s) && keysOf(t).includes(k))) continue;
    if (s.block?.(e) ?? true) { e.stopImmediatePropagation(); return; } // the browser still gets the key
  }
}, true);
// What Ctrl+Enter does in the box normally: queue while Claude works, else send.
function queueFromBox() {
  if (!replyBusy()) return $('#replyBar').requestSubmit();
  const text = $('#reply').value.trim();
  if (!text && !readyFiles('reply').length) return sendQueueNow();
  if (uploading('reply')) return replyNotice('Wait for the attachments to finish uploading.');
  return queueSend(state.pending, text);
}

// The Ctrl+/ sheet lists the same shortcuts, with your keys.
function syncSheet() {
  SHORTCUTS.length = 0;
  for (const sec of KEY_SECTIONS) {
    const rows = KEYMAP.filter((s) => s.sec === sec).map((s) => [s.label, ...keysOf(s).filter((x) => !browserKeeps(x))]).filter((r) => r.length > 1);
    if (rows.length) SHORTCUTS.push([sec, rows]);
  }
}
syncSheet();

// ---------------- Settings → Desktop app → Keyboard shortcuts ----------------
let keyCapture = null; // { id, el }
let keysChangedOnly = false, keysAllOpen = true, keysByKey = false;
const kbdHTML = (k) => (k === 'None' ? '<span class="kNone">None</span>' : `<span class="kCombo">${k.split(' ').map((w) => w.split('+').map((x) => `<kbd>${esc(x === 'Enter' ? '⏎' : x)}</kbd>`).join('')).join('<i class="kThen"></i>')}</span>`);
function keysCellHTML(s) {
  const ks = keysOf(s);
  if (!ks.length) return kbdHTML('None');
  return ks.map((k) => (browserKeeps(k) ? `<span class="kNa" title="The browser keeps ${esc(k)} for itself, so ChatLens never sees it. Use the pencil to pick another key.">${kbdHTML(k)}</span>` : kbdHTML(k))).join('<em>or</em>');
}
function keyRowHTML(s) {
  const custom = isCustom(s), cap = keyCapture?.id === s.id;
  const allNa = keysOf(s).length && keysOf(s).every(browserKeeps);
  return `<div class="keyRow ${custom ? 'changed' : ''} ${cap ? 'capturing' : ''}" data-key-id="${s.id}" data-q="${esc(`${s.label} ${keysOf(s).join(' ')}`)}">
    <span class="kl">${esc(s.label)}${allNa ? '<i class="setBadge naBadge" title="The desktop app’s keys for this are kept by the browser. Pick a key ChatLens can use with the pencil.">Not in a browser</i>' : ''}${custom ? '<button type="button" class="linkish kReset" data-key-reset>Reset</button>' : ''}</span>
    <span class="kk">${cap ? `<span class="kCap" role="status">${esc(keyCapture.msg || 'Press the new keys…')}</span>` : keysCellHTML(s)}</span>
    <button type="button" class="kEdit" data-key-edit ${s.fixed ? `disabled title="${esc(s.fixed)}"` : `title="Change shortcut" aria-label="Change shortcut for ${esc(s.label)}"`}><svg><use href="#i-pencil"/></svg></button></div>`;
}
function drawKeysPage() {
  const pg = $('#settings .keysPage');
  const q = (pg.querySelector('.kSearch')?.value || '').trim().toLowerCase();
  if (!pg.querySelector('.keysHead')) {
    pg.innerHTML = `<div class="keysHead"><button type="button" class="linkish keysBack" data-keys-back><svg><use href="#i-arrow-left"/></svg>Desktop app</button><span class="keysSlash">/</span><b>Keyboard shortcuts</b></div>
      <div class="keysTools"><label class="searchBox small"><svg><use href="#i-search"/></svg><input type="search" class="kSearch" placeholder="Search shortcuts" aria-label="Search shortcuts" autocomplete="off"></label>
        <button type="button" class="icon kByKey" aria-pressed="false" title="Find a shortcut by pressing its keys" aria-label="Find a shortcut by pressing its keys"><svg><use href="#i-keyboard"/></svg></button>
        <button type="button" class="kChanged" aria-pressed="false">Changed</button></div>
      <div class="keysBody"></div>`;
    pg.querySelector('.kSearch').addEventListener('input', drawKeysPage);
    pg.querySelector('.kSearch').addEventListener('keydown', (e) => {
      if (!keysByKey) return;
      const k = comboOf(e);
      if (!k || e.key === 'Tab') return;
      e.preventDefault(); e.stopPropagation();
      e.target.value = k === 'Esc' && e.target.value ? '' : k;
      drawKeysPage();
    });
  }
  pg.querySelector('.kChanged').setAttribute('aria-pressed', String(keysChangedOnly));
  pg.querySelector('.kByKey').setAttribute('aria-pressed', String(keysByKey));
  pg.querySelector('.kSearch').placeholder = keysByKey ? 'Press keys to find a shortcut' : 'Search shortcuts';
  const fits = (s) => (!keysChangedOnly || isCustom(s)) && (!q || s.label.toLowerCase().includes(q) || keysOf(s).some((k) => k.toLowerCase() === q || (!keysByKey && k.toLowerCase().includes(q))));
  const rec = RECOMMENDED.map((id) => keyById.get(id)).filter(fits);
  const nl = (!q || 'enter starts a new line send with ctrl'.includes(q) || 'enter'.startsWith(q)) && !keysChangedOnly;
  let html = '';
  if (rec.length || nl) {
    html += '<h4>Recommended</h4>';
    if (nl) html += `<label class="setRow keyRow nlRow"><span><b>Enter starts a new line</b><small>Send with ${kbdHTML('Ctrl+Enter')} instead. Queue for later moves to ${kbdHTML('Ctrl+Alt+Shift+Enter')}.</small></span><input type="checkbox" class="tgl" id="setEnterNewline" ${newlineMode() ? 'checked' : ''}></label>`;
    html += rec.map(keyRowHTML).join('');
  }
  const secs = KEY_SECTIONS.map((sec) => [sec, KEYMAP.filter((s) => s.sec === sec && fits(s))]).filter(([, l]) => l.length);
  if (secs.length) {
    html += `<button type="button" class="keysAllTog" aria-expanded="${keysAllOpen || !!q}"><svg><use href="#i-down"/></svg>All shortcuts</button>`;
    if (keysAllOpen || q) html += secs.map(([sec, l]) => `<h5>${esc(sec)}</h5>` + l.map(keyRowHTML).join('')).join('');
  }
  pg.querySelector('.keysBody').innerHTML = html || `<div class="kbEmpty">${keysChangedOnly ? 'No changed shortcuts' : 'No matching shortcuts'}</div>`;
  if (keyCapture) keyCapture.el = pg.querySelector(`.keyRow[data-key-id="${keyCapture.id}"]`);
  if ($('#setSearch').value.trim()) runSetSearchRows();
}
// The nav search box also filters these rows (without redrawing the page under it).
function runSetSearchRows() {
  const q = $('#setSearch').value.trim().toLowerCase();
  $('#settings .keysPage').querySelectorAll('.keyRow').forEach((r) => r.classList.toggle('setMiss', !!q && !(r.dataset.q || r.textContent).toLowerCase().includes(q)));
}
$('#settings .keysPage').addEventListener('click', (e) => {
  const pg = $('#settings .keysPage');
  if (e.target.closest('[data-keys-back]')) return setShowPage('desktop');
  if (e.target.closest('.kChanged')) { keysChangedOnly = !keysChangedOnly; return drawKeysPage(); }
  if (e.target.closest('.kByKey')) { keysByKey = !keysByKey; pg.querySelector('.kSearch').value = ''; drawKeysPage(); return pg.querySelector('.kSearch').focus(); }
  if (e.target.closest('.keysAllTog')) { keysAllOpen = !keysAllOpen; return drawKeysPage(); }
  const row = e.target.closest('.keyRow[data-key-id]');
  if (!row) return;
  if (e.target.closest('[data-key-reset]')) { setKeys(row.dataset.keyId, null); stopKeyCapture(); return drawKeysPage(); }
  if (e.target.closest('[data-key-edit]')) { if (keyCapture?.id === row.dataset.keyId) stopKeyCapture(); else startKeyCapture(row.dataset.keyId); drawKeysPage(); }
});
$('#settings .keysPage').addEventListener('change', (e) => {
  if (e.target.id !== 'setEnterNewline') return;
  ls.set('enterNewline', e.target.checked);
  syncSheet(); drawKeysPage(); setReplyPlaceholder(); busyHint();
});
// Rebinding: the next keys pressed become the shortcut. Esc cancels, Backspace sets None.
function startKeyCapture(id) { keyCapture = { id, msg: '' }; document.addEventListener('keydown', onKeyCapture, true); }
function stopKeyCapture() { if (!keyCapture) return; keyCapture = null; document.removeEventListener('keydown', onKeyCapture, true); }
function onKeyCapture(e) {
  if (!keyCapture) return;
  const k = comboOf(e);
  if (!k) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const s = keyById.get(keyCapture.id);
  if (k === 'Esc') { stopKeyCapture(); return drawKeysPage(); }
  if (k === 'Backspace' || k === 'Delete') { setKeys(s.id, []); stopKeyCapture(); return drawKeysPage(); }
  const why = keyRefusal(k);
  if (why) { keyCapture.msg = `${why} Try another, or Esc to cancel.`; return drawKeysPage(); }
  // A key does one thing: it moves here from any other shortcut that had it.
  const from = KEYMAP.find((t) => t !== s && !t.fixed && sameCtx(t, s) && keysOf(t).includes(k));
  if (from) { setKeys(from.id, keysOf(from).filter((x) => x !== k)); sbToast(`${k} was “${from.label}”. That shortcut now has ${keysOf(from).filter((x) => !browserKeeps(x)).join(' or ') || 'no keys'}.`); }
  setKeys(s.id, [k]);
  stopKeyCapture();
  drawKeysPage();
}
