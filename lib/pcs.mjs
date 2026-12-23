// PCs attached to a hosted ChatLens.
//
// Two kinds:
//   ssh     - the original setup: the PC's agent connects over SSH and
//             receiver.py writes into a folder mounted at /data/sync.
//   paired  - added from Settings: the PC's agent connects out over HTTPS to
//             /agent/* with its own bearer token, and this server writes its
//             mirror into DATA/pcs/<id>/.
// Either way each PC has the same layout: projects/, desktop.json, live.json,
// last-sync.json. "Continue this chat" jobs go through the bridge folder,
// tagged with the PC they are for.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sha256, versionOf } from './agentupdate.mjs';

const APP_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SAFE = /^[A-Za-z0-9._ \-/]+$/;
const JOB_ID = /^[A-Za-z0-9-]{8,64}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sameHash = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
// Files a new PC downloads while pairing (they are also in the public repo). Installed agents
// update themselves to whatever these files are (see lib/agentupdate.mjs).
const AGENT_FILES = { 'sync/chatlens-sync.mjs': 'sync/chatlens-sync.mjs', 'lib/relay.mjs': 'lib/relay.mjs', 'lib/desktop.mjs': 'lib/desktop.mjs', 'lib/pcjobs.mjs': 'lib/pcjobs.mjs', 'lib/pcprojects.mjs': 'lib/pcprojects.mjs', 'lib/prompts.mjs': 'lib/prompts.mjs', 'lib/livecli.mjs': 'lib/livecli.mjs', 'lib/agentupdate.mjs': 'lib/agentupdate.mjs', 'sync/start-sync-hidden.vbs': 'sync/start-sync-hidden.vbs' };

// The agent version this server offers: a hash of the files above (re-read when one changes).
let release = null;
export function agentRelease() {
  const names = Object.keys(AGENT_FILES);
  const key = names.map((n) => { try { const st = fs.statSync(path.join(APP_ROOT, AGENT_FILES[n])); return `${st.mtimeMs}:${st.size}`; } catch { return '-'; } }).join('|');
  if (release?.key !== key) {
    const files = {};
    for (const n of names) { try { files[n] = sha256(fs.readFileSync(path.join(APP_ROOT, AGENT_FILES[n]))); } catch { files[n] = null; } }
    release = { key, version: versionOf(files), files };
  }
  return { version: release.version, files: release.files };
}

export class PcRegistry {
  constructor({ dataDir, legacySyncDir, bridgeDir }) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'pcs.json');
    this.pcsDir = path.join(path.dirname(dataDir), 'pcs'); // next to state/, on the writable volume
    this.legacy = legacySyncDir || null;
    this.bridge = bridgeDir;
    this.pairings = new Map(); // code -> { expires, name }
    this.lastSeen = new Map();  // pc id -> ms
    this.onNewChat = null;      // called when a PC sends a transcript the server didn't have (the index re-reads)
    try { this.pcs = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.pcs = []; }
  }

  _save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.pcs, null, 1), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }
  dirOf(id) { return id === 'default' ? this.legacy : path.join(this.pcsDir, id); }

  _syncInfo(id) { try { return JSON.parse(fs.readFileSync(path.join(this.dirOf(id), 'last-sync.json'), 'utf8')); } catch { return null; } }

  /** Every PC with data or a registration: [{ id, name, kind, lastSync, created }] */
  list() {
    const out = [];
    if (this.legacy && fs.existsSync(path.join(this.legacy, 'projects'))) {
      const s = this._syncInfo('default');
      out.push({ id: 'default', name: s?.from || 'PC', kind: 'ssh', lastSync: s?.at || null, created: null });
    }
    for (const p of this.pcs) {
      const s = this._syncInfo(p.id);
      out.push({ id: p.id, name: s?.from || p.name, kind: 'paired', lastSync: s?.at || null, created: p.created });
    }
    return out;
  }

  /** Index roots, one per PC. */
  roots() {
    return this.list().map((p) => {
      const d = this.dirOf(p.id);
      return { pc: p.id, name: p.name, projectsDir: path.join(d, 'projects'), desktopFile: path.join(d, 'desktop.json') };
    });
  }

  /** Live sessions across all PCs, each tagged with its pc. */
  async live() {
    const sessions = [];
    let newest = null, anyFresh = false;
    for (const p of this.list()) {
      try {
        const j = JSON.parse(await fsp.readFile(path.join(this.dirOf(p.id), 'live.json'), 'utf8'));
        const age = Date.now() - new Date(j.at).getTime();
        if (age < 60000) anyFresh = true;
        if (!newest || j.at > newest) newest = j.at;
        if (age <= 600000) for (const s of j.sessions) sessions.push({ ...s, pc: p.id, pcName: p.name });
      } catch { /* no live file yet */ }
    }
    return { at: newest, stale: !anyFresh, sessions };
  }

  pcName(id) { return this.list().find((p) => p.id === id)?.name || 'the PC'; }

  // ---- pairing ----
  createPairing() {
    for (const [c, v] of this.pairings) if (v.expires < Date.now()) this.pairings.delete(c);
    const code = crypto.randomBytes(18).toString('base64url');
    const expires = Date.now() + 15 * 60e3;
    this.pairings.set(code, { expires });
    return { code, expires: new Date(expires).toISOString() };
  }
  pairingValid(code) { const p = this.pairings.get(code); return !!p && p.expires > Date.now(); }
  // replace: { pcId, token } of the agent already installed on that PC (the installer run again).
  // When its key is still valid, that PC keeps its entry and chats and only gets a new key.
  claim(code, name, replace = null) {
    if (!this.pairingValid(code)) return null;
    this.pairings.delete(code);
    const token = crypto.randomBytes(32).toString('base64url');
    const old = replace?.pcId && replace?.token ? this.pcs.find((p) => p.id === String(replace.pcId) && sameHash(p.tokenHash, sha(String(replace.token)))) : null;
    if (old) {
      old.tokenHash = sha(token);
      old.name = String(name || old.name).slice(0, 64);
      old.repaired = new Date().toISOString();
      this._save();
      fs.mkdirSync(path.join(this.pcsDir, old.id, 'projects'), { recursive: true });
      return { id: old.id, token, replaced: true };
    }
    const id = crypto.randomBytes(6).toString('hex');
    this.pcs.push({ id, name: String(name || 'PC').slice(0, 64), tokenHash: sha(token), created: new Date().toISOString() });
    this._save();
    fs.mkdirSync(path.join(this.pcsDir, id, 'projects'), { recursive: true });
    return { id, token };
  }
  remove(id) {
    const before = this.pcs.length;
    this.pcs = this.pcs.filter((p) => p.id !== id);
    if (this.pcs.length === before) return false;
    this._save();
    fs.rmSync(path.join(this.pcsDir, id), { recursive: true, force: true });
    return true;
  }
  _newChat(rel) { if (/^projects\/[^/]+\/[^/]+\.jsonl$/.test(rel)) this.onNewChat?.(rel); }
  authenticate(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const h = sha(m[1]);
    const pc = this.pcs.find((p) => sameHash(p.tokenHash, h));
    if (pc) this.lastSeen.set(pc.id, Date.now());
    return pc || null;
  }

  // ---- the agent API (/agent/*), the HTTPS twin of receiver.py ----
  async handleAgent(req, res, url, { publicUrl }) {
    const p = url.pathname;
    const send = (code, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };

    // Unauthenticated: the installer (needs a live pairing code) and the agent's own files.
    if (req.method === 'GET' && p === '/agent/install.ps1') {
      const code = url.searchParams.get('code') || '';
      if (!this.pairingValid(code)) return send(403, 'Write-Host "This pairing code has expired or was already used. Make a new one in ChatLens: Settings > PCs > Add a PC." -ForegroundColor Red\n', 'text/plain; charset=utf-8');
      return send(200, installScript(publicUrl, code), 'text/plain; charset=utf-8');
    }
    if (req.method === 'GET' && p.startsWith('/agent/files/')) {
      const rel = AGENT_FILES[p.slice('/agent/files/'.length)];
      if (!rel) return send(404, { error: 'unknown file' });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return fs.createReadStream(path.join(APP_ROOT, rel)).pipe(res);
    }
    if (req.method === 'POST' && p === '/agent/claim') {
      const body = JSON.parse((await readRaw(req, 1e5)).toString('utf8') || '{}');
      const r = this.claim(String(body.code || ''), body.name, body.replace && typeof body.replace === 'object' ? body.replace : null);
      if (!r) return send(403, { error: 'pairing code expired or already used' });
      return send(200, { id: r.id, token: r.token, replaced: !!r.replaced });
    }

    const pc = this.authenticate(req);
    if (!pc) return send(401, { error: 'unknown or removed PC' });
    if (req.method !== 'POST') return send(405, { error: 'POST only' });
    const root = path.join(this.pcsDir, pc.id);
    const op = p.slice('/agent/'.length);
    const resolve = (rel) => {
      if (!rel || !SAFE.test(rel) || rel.startsWith('/') || rel.split('/').includes('..')) throw new Error(`bad path: ${rel}`);
      const full = path.resolve(root, rel);
      if (!full.startsWith(root + path.sep)) throw new Error('path escapes root');
      return full;
    };
    try {
      if (op === 'hello') {
        await fsp.mkdir(root, { recursive: true });
        return send(200, { ok: true, files: await manifest(root), agent: agentRelease() });
      }
      if (op === 'release') {
        // the files of the agent version announced with each jobs reply, and their hashes
        return send(200, { ok: true, ...agentRelease() });
      }
      if (op === 'append') {
        const rel = url.searchParams.get('path');
        const full = resolve(rel);
        const offset = Number(url.searchParams.get('offset'));
        const data = await readRaw(req, 16e6);
        let size = 0; try { size = (await fsp.stat(full)).size; } catch { /* new */ }
        if (size !== offset) return send(200, { ok: false, path: rel, size, error: 'offset mismatch' });
        await fsp.mkdir(path.dirname(full), { recursive: true });
        await fsp.appendFile(full, data);
        if (!size) this._newChat(rel);
        return send(200, { ok: true, path: rel, size: size + data.length });
      }
      if (op === 'put') {
        const rel = url.searchParams.get('path');
        const full = resolve(rel);
        // The agent sends transcripts up to 64 MiB whole (a little more if one grew meanwhile).
        const data = await readRaw(req, 72 * 1024 * 1024);
        const isNew = !fs.existsSync(full);
        await fsp.mkdir(path.dirname(full), { recursive: true });
        await fsp.writeFile(full + '.chatlens-tmp', data);
        await fsp.rename(full + '.chatlens-tmp', full);
        if (isNew) this._newChat(rel);
        return send(200, { ok: true, path: rel, size: data.length });
      }
      if (op === 'delete') {
        await fsp.rm(resolve(url.searchParams.get('path')), { force: true });
        return send(200, { ok: true });
      }
      if (op === 'stamp') {
        const data = await readRaw(req, 1e5);
        await fsp.writeFile(path.join(root, 'last-sync.json'), data);
        return send(200, { ok: true });
      }
      if (op === 'jobs') {
        const jobsDir = path.join(this.bridge, 'jobs');
        await fsp.mkdir(jobsDir, { recursive: true });
        const jobs = [], stops = [], answers = [];
        for (const n of (await fsp.readdir(jobsDir)).sort()) {
          const f = path.join(jobsDir, n);
          if (n.endsWith('.json') && JOB_ID.test(n.slice(0, -5))) {
            let j; try { j = JSON.parse(await fsp.readFile(f, 'utf8')); } catch { continue; }
            if (j.pcId !== pc.id) continue; // other PCs' jobs
            await fsp.rename(f, f.slice(0, -5) + '.taken');
            jobs.push(j);
          } else if (n.endsWith('.answer')) {
            // your answer to a card in a running reply (<job>.<request>.answer)
            const [id, reqId] = n.slice(0, -7).split('.');
            if (!JOB_ID.test(id || '') || !/^[0-9a-f]{6,32}$/.test(reqId || '')) continue;
            let owner = null; try { owner = JSON.parse(await fsp.readFile(path.join(jobsDir, id + '.taken'), 'utf8')).pcId; } catch { /* */ }
            if (owner !== pc.id) continue;
            try { answers.push({ job: id, id: reqId, decision: JSON.parse(await fsp.readFile(f, 'utf8')) }); } catch { /* half-written */ continue; }
            await fsp.rm(f, { force: true });
          } else if (n.endsWith('.stop') && JOB_ID.test(n.slice(0, -5))) {
            // only stops for this PC's jobs (the .taken file says whose it is)
            const id = n.slice(0, -5);
            let owner = null; try { owner = JSON.parse(await fsp.readFile(path.join(jobsDir, id + '.taken'), 'utf8')).pcId; } catch { /* */ }
            if (owner === pc.id) { stops.push(id); await fsp.rm(f, { force: true }); }
          }
        }
        return send(200, { ok: true, jobs, stops, answers, agent: agentRelease().version });
      }
      if (op === 'event') {
        const job = url.searchParams.get('job') || '';
        if (!JOB_ID.test(job)) throw new Error('bad job id');
        const evDir = path.join(this.bridge, 'events');
        await fsp.mkdir(evDir, { recursive: true });
        await fsp.appendFile(path.join(evDir, job + '.jsonl'), await readRaw(req, 16e6));
        return send(200, { ok: true });
      }
      return send(404, { error: 'unknown op' });
    } catch (e) {
      return send(200, { ok: false, error: String(e.message || e) });
    }
  }
}

async function readRaw(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('body too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}

async function manifest(root) {
  const files = {};
  const walk = async (dir) => {
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (!e.name.endsWith('.chatlens-tmp')) files[path.relative(root, full).split(path.sep).join('/')] = (await fsp.stat(full)).size;
    }
  };
  await walk(root);
  return files;
}

// The installer a PC runs while pairing (PowerShell, Windows). Run again on a PC whose agent already
// talks to this server, it re-pairs in place: the running agent is stopped, its files and key are
// replaced, and the PC keeps its entry (and chats) in Settings > PCs.
// For testing: CHATLENS_AGENT_DIR installs into another folder, CHATLENS_AGENT_STARTUP=0 adds no Startup shortcut,
// CHATLENS_AGENT_NAME names the PC (kept in config.json; else the agent's own name for it, the DNS host name).
export function installScript(server, code) {
  const files = Object.keys(AGENT_FILES).map((f) => `'${f}'`).join(', ');
  return `# ChatLens agent installer (pairing code is single-use and expires in 15 minutes)
$ErrorActionPreference = 'Stop'
$server = '${server}'
$code = '${code}'
$dir = if ($env:CHATLENS_AGENT_DIR) { $env:CHATLENS_AGENT_DIR } else { Join-Path $env:LOCALAPPDATA 'ChatLens\\agent' }
$dir = [IO.Path]::GetFullPath($dir).TrimEnd('\\')
$files = @(${files})
$vbs = Join-Path $dir 'sync\\start-sync-hidden.vbs'
# The PC's name as the agent reports it (Node's os.hostname()), so Settings shows the name printed here.
$pcName = if ($env:CHATLENS_AGENT_NAME) { $env:CHATLENS_AGENT_NAME } else { [System.Net.Dns]::GetHostName() }
Write-Host "Installing the ChatLens agent into $dir" -ForegroundColor Cyan
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js 20 or newer is required. Install the LTS version from https://nodejs.org and run this command again.' }
$claude = Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'
if (-not (Test-Path $claude) -and -not (Test-Path (Join-Path $env:APPDATA 'Claude\\claude-code'))) { Write-Warning 'Claude Code was not found (~\\.local\\bin\\claude.exe). Chats will sync, but continuing them on this PC needs Claude Code installed and signed in.' }

# 1. Download the files beside the install folder first, so nothing changes if this fails.
$stage = "$dir.new"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force (Join-Path $stage 'sync'), (Join-Path $stage 'lib') | Out-Null
foreach ($f in $files) { Invoke-WebRequest -UseBasicParsing "$server/agent/files/$f" -OutFile (Join-Path $stage $f) }

# 2. An agent already installed here: re-pair it in place if it talks to this server. Stop it first.
$old = $null
$cfgFile = Join-Path $dir 'config.json'
if (Test-Path $cfgFile) { try { $old = (Get-Content -Raw $cfgFile).TrimStart([char]0xFEFF) | ConvertFrom-Json } catch { $old = $null } }
$replace = $null
if ($old -and $old.server -and $old.pcId -and $old.token -and ([string]$old.server).TrimEnd('/') -eq $server.TrimEnd('/')) { $replace = @{ pcId = [string]$old.pcId; token = [string]$old.token } }
function Stop-ChatLensAgent {
  $was = $false
  # its launcher first (it would start the agent again), matched by this folder's launcher path only
  $launchers = @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($vbs.ToLower()) })
  foreach ($l in $launchers) { Stop-Process -Id $l.ProcessId -Force -ErrorAction SilentlyContinue; $was = $true }
  # then the agent: the pid in its lock file, only if that process really runs this folder's agent
  $agentPid = 0
  $lock = Join-Path $dir 'sync.lock'
  if (Test-Path $lock) { [void][int]::TryParse(([string](Get-Content -Raw $lock)).Trim(), [ref]$agentPid) }
  $proc = if ($agentPid) { Get-CimInstance Win32_Process -Filter "ProcessId=$agentPid" -ErrorAction SilentlyContinue } else { $null }
  $mine = (Join-Path $dir 'sync\\chatlens-sync.mjs').ToLower()
  if ($proc -and $proc.CommandLine -and $proc.CommandLine.ToLower().Contains($mine)) {
    Write-Host 'Stopping the agent that is running now...'
    $p = Get-Process -Id $agentPid -ErrorAction SilentlyContinue
    # a current agent stops cleanly when asked; an older one is stopped after 20 seconds
    Set-Content -Path (Join-Path $dir 'stop') -Value 'stop' -Encoding ascii
    if ($p -and -not $p.WaitForExit(20000)) { Stop-Process -Id $agentPid -Force -ErrorAction SilentlyContinue; [void]$p.WaitForExit(5000) }
    $was = $true
  }
  Remove-Item (Join-Path $dir 'stop') -Force -ErrorAction SilentlyContinue
  return $was
}
$stopped = $false
if (Test-Path $dir) { $stopped = Stop-ChatLensAgent }

# 3. Pair (or re-pair) with ChatLens.
$body = @{ code = $code; name = $pcName }
if ($replace) { $body.replace = $replace }
try { $r = Invoke-RestMethod -Method Post "$server/agent/claim" -ContentType 'application/json' -Body ($body | ConvertTo-Json) }
catch {
  Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
  if ($stopped -and (Test-Path $vbs)) { Start-Process "$env:WINDIR\\System32\\wscript.exe" -ArgumentList ('"' + $vbs + '"'); Write-Host 'The agent that was here runs again, unchanged.' }
  throw
}

# 4. The new files and key in place (other settings in config.json are kept).
New-Item -ItemType Directory -Force (Join-Path $dir 'sync'), (Join-Path $dir 'lib') | Out-Null
foreach ($f in $files) { Copy-Item -Force (Join-Path $stage $f) (Join-Path $dir $f) }
Remove-Item -Recurse -Force $stage
foreach ($x in '.update', '.previous', 'update-state.json') { Remove-Item -Recurse -Force (Join-Path $dir $x) -ErrorAction SilentlyContinue }
Set-Content -Path (Join-Path $dir 'package.json') -Value '{"type":"module"}' -Encoding ascii
$cfg = [ordered]@{}
if ($old) { foreach ($p in $old.PSObject.Properties) { $cfg[$p.Name] = $p.Value } }
$cfg.server = $server; $cfg.pcId = $r.id; $cfg.token = $r.token
if ($env:CHATLENS_AGENT_NAME) { $cfg.name = $pcName }
[IO.File]::WriteAllText($cfgFile, ($cfg | ConvertTo-Json))  # no BOM
# Start at sign-in, hidden.
$startup = $env:CHATLENS_AGENT_STARTUP -ne '0'
if ($startup) {
  $lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'ChatLens Agent.lnk'
  $ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut($lnk)
  $s.TargetPath = "$env:WINDIR\\System32\\wscript.exe"; $s.Arguments = '"' + $vbs + '"'
  $s.WorkingDirectory = (Join-Path $dir 'sync'); $s.Description = 'ChatLens agent'; $s.Save()
}
Start-Process "$env:WINDIR\\System32\\wscript.exe" -ArgumentList ('"' + $vbs + '"')
if ($r.replaced) { Write-Host "Re-paired $pcName in place: same entry in Settings > PCs, new key, new agent files." -ForegroundColor Green }
else { Write-Host "Paired as $pcName. Its chats will appear in ChatLens within a minute (Settings > PCs)." -ForegroundColor Green }
$remove = if ($startup) { "delete the 'ChatLens Agent' Startup shortcut and $dir" } else { "stop the agent (no Startup shortcut was made) and delete $dir" }
Write-Host "Log: $dir\\sync.log    It updates itself when ChatLens is updated.    To remove: $remove, and remove the PC in Settings." -ForegroundColor DarkGray
`;
}
