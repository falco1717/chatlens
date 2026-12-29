// Restart the Claude desktop app on this PC, so its open chats re-read their
// transcripts (it keeps each chat in memory and does not watch the files, so
// turns ChatLens added only show after it reloads). Waits until no chat in the
// app is busy first. Windows only.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function ps(script, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout }, (err, out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 400))) : resolve(String(out).trim())));
  });
}

// The desktop app's own processes (not Claude Code CLIs, which share the name).
const FIND_APP = String.raw`
$p = @(Get-Process -Name Claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -like '*\WindowsApps\Claude_*' -or $_.Path -like '*\AnthropicClaude\*') -and $_.Path -notlike '*\claude-code\*' })
$pkg = Get-AppxPackage -Name Claude -ErrorAction SilentlyContinue | Select-Object -First 1
$app = $null
if ($pkg) { try { $app = @((Get-AppxPackageManifest $pkg).Package.Applications.Application)[0].Id } catch {} }
[pscustomobject]@{ pids = @($p | ForEach-Object { $_.Id }); path = ($p | Select-Object -First 1).Path; family = $pkg.PackageFamilyName; app = $app } | ConvertTo-Json -Compress
`;

/** The desktop app's chats a restart has to wait for: busy ones first, then ones with background work. */
export function holdsRefresh(sessions, stopWork = false) {
  const desk = sessions.filter((s) => s.entrypoint === 'claude-desktop');
  const busy = desk.filter((s) => s.status && s.status !== 'idle');
  return { busy, held: busy.length ? busy : stopWork ? [] : desk.filter((s) => s.bg?.length) };
}

/**
 * live(): the PC's running Claude sessions ({entrypoint, status, name}).
 * onStatus(text, work): progress; work = only background work holds it up, which a restart would
 * end (stopWork: restart anyway). Resolves { ok, detail, work }.
 */
export async function refreshDesktopApp({ live, onStatus, maxWaitMs = 15 * 60e3, signal, stopWork = false } = {}) {
  if (process.platform !== 'win32') return { ok: false, detail: 'Refreshing the desktop app only works on Windows PCs for now.' };
  const t0 = Date.now();
  for (;;) {
    if (signal?.aborted) return { ok: false, detail: 'Cancelled.' };
    const { busy, held } = holdsRefresh(await live(), stopWork);
    if (!held.length) break;
    const work = !busy.length, what = work ? 'background work' : held.length === 1 ? 'a busy chat' : held.length + ' busy chats';
    const names = held.map((b) => b.name).filter(Boolean).slice(0, 3).join(', ');
    if (Date.now() - t0 > maxWaitMs) return { ok: false, work, detail: `Not restarted: ${work ? 'background work is still running' : held.length === 1 ? 'a chat was still busy' : held.length + ' chats were still busy'} in the desktop app after ${Math.round(maxWaitMs / 60000)} minutes${names ? ` (${names})` : ''}.` };
    onStatus?.(`Waiting for ${what} in the desktop app to finish${names ? ` (${names})` : ''}…`, work);
    await sleep(5000);
  }
  let info;
  try { info = JSON.parse(await ps(FIND_APP) || '{}'); } catch (e) { return { ok: false, detail: `Could not find the desktop app: ${e.message}` }; }
  const pids = (Array.isArray(info.pids) ? info.pids : [info.pids]).filter(Boolean);
  const start = info.family && info.app ? `Start-Process ('shell:AppsFolder\\' + '${info.family}' + '!' + '${info.app}')`
    : info.path ? `Start-Process -FilePath '${String(info.path).replace(/'/g, "''")}'` : null;
  if (!start) return { ok: false, detail: 'The desktop app is not running and its install could not be found.' };
  if (signal?.aborted) return { ok: false, detail: 'Cancelled.' };
  if (pids.length) {
    onStatus?.('Restarting the desktop app…');
    try { await ps(`Stop-Process -Id ${pids.join(',')} -Force -ErrorAction SilentlyContinue`); } catch { /* some already gone */ }
    for (let i = 0; i < 40; i++) {
      const left = JSON.parse(await ps(FIND_APP).catch(() => '{}') || '{}');
      if (!(Array.isArray(left.pids) ? left.pids : [left.pids]).filter(Boolean).length) break;
      await sleep(250);
    }
  } else onStatus?.('Starting the desktop app…');
  try { await ps(start); } catch (e) { return { ok: false, detail: `Closed the desktop app but could not start it again: ${e.message}` }; }
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const now = JSON.parse(await ps(FIND_APP).catch(() => '{}') || '{}');
    if ((Array.isArray(now.pids) ? now.pids : [now.pids]).filter(Boolean).length) {
      return { ok: true, detail: pids.length ? 'The desktop app restarted; open chats now show what was sent from ChatLens.' : 'The desktop app was not running; started it.' };
    }
  }
  return { ok: false, detail: 'Asked Windows to start the desktop app again, but it has not appeared yet.' };
}

// ---- the desktop app's own sidebar folders ----
// Folders you make in the app's sidebar (e.g. "Work") and starred chats live in
// its settings file, not in the chats' own files. Returns a function that gives a
// chat's place by its desktop id: { group, groupOrder, sessionsOrder, pinned }.
export function desktopSidebar(claudeDir) {
  let prefs;
  try { prefs = JSON.parse(fs.readFileSync(path.join(claudeDir, 'claude_desktop_config.json'), 'utf8').replace(/^\uFEFF/, ''))?.preferences?.epitaxyPrefs || {}; } catch { return () => ({}); }
  const names = new Map(), assign = new Map(), order = new Map(), hidden = new Set();
  let sessionsOrder = 1e6;
  for (const scope of Object.values(prefs['dframe-group-scopes'] || {})) {
    for (const g of scope?.groups || []) if (g?.id && g.name && (!g.mode || g.mode === 'code')) names.set(g.id, g.name);
    for (const [k, gid] of Object.entries(scope?.assignments || {})) if (k.startsWith('code:')) assign.set(k.slice(5), gid);
  }
  for (const scope of Object.values(prefs['dframe-code-sections'] || {})) {
    for (const s of scope?.sections || []) {
      if (s?.kind === 'sessions') sessionsOrder = Number(s.order) || 0;
      if (s?.kind !== 'manual') continue;
      if (s.name) names.set(s.id, s.name);
      order.set(s.id, Number(s.order) || 0);
      if (s.shown === false) hidden.add(s.id);
      for (const m of s.members || []) if (typeof m === 'string') assign.set(m.replace(/^code:/, ''), s.id);
    }
  }
  const starred = new Set((prefs['starred-local-code-sessions'] || []).map((x) => (typeof x === 'string' ? x : x?.id)).filter(Boolean));
  return (desktopId) => {
    const gid = assign.get(desktopId);
    const out = {};
    if (gid && names.has(gid) && !hidden.has(gid)) Object.assign(out, { group: names.get(gid), groupOrder: order.get(gid) ?? 0, sessionsOrder });
    if (starred.has(desktopId)) out.pinned = true;
    return out;
  };
}

// ---- the desktop app's saved environments ----
// A chat started from one shows its name (e.g. "Claude") in the side panel. Returns id -> name.
export function desktopEnvironments(claudeDir) {
  const out = new Map();
  try {
    const j = JSON.parse(fs.readFileSync(path.join(claudeDir, 'ccd-session-presets.json'), 'utf8').replace(/^\uFEFF/, ''));
    for (const acct of Object.values(j?.byAccount || {})) for (const p of acct?.presets || []) if (p?.id && p.name) out.set(p.id, String(p.name));
  } catch { /* none saved */ }
  return out;
}

// ---- adding a chat to the desktop app ----
// The app lists only chats it started or imported. Its own claude://resume link
// imports a Claude Code session into the sidebar (and opens the app on it).
export function addToDesktopApp(sessionId) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, detail: 'Only on Windows PCs for now.' });
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(sessionId))) return resolve({ ok: false, detail: 'Not a session id.' });
    // Windows hands the link to the app that registered claude:// (the desktop app).
    ps(`Start-Process 'claude://resume?session=${sessionId}'`).then(() => resolve({ ok: true }), (e) => resolve({ ok: false, detail: e.message }));
  });
}
