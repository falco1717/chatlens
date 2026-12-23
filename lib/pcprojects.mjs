// Projects, the PC's side: git in a project's folder (status, fetch, fast-forward pull, switching to a
// pushed branch, clone) and which known folders are git repositories. Used by the local runner
// (lib/pcrun.mjs) and the sync agent on paired PCs; the path and URL helpers also by the server.
//
// What this never does: merge, rebase, reset, stash, force or delete anything, or change a folder that
// has uncommitted work or a Claude working in it. Git uses the PC's own sign-in and never asks for one.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { baseBranch } from './pcjobs.mjs';

export const NOTE = 'HANDOFF.md';
const NOTE_CAP = 60000;   // characters of the note shown
const SESSIONS_DIR = path.join(os.homedir(), '.claude', 'sessions');

// ---- folder names, Windows and POSIX (the server may be on Linux while the PC is on Windows) ----
const WIN = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/?.]+[\\/])/;
/** A folder path tidied up (.. resolved, no trailing slash), or null when it isn't a full path. */
export function normFolder(p) {
  let s = String(p ?? '').trim().replace(/^\\\\\?\\(?=[A-Za-z]:)/, '');
  if (!s || s.length > 400 || /[\x00-\x1f\x7f]/.test(s)) return null;
  if (WIN.test(s)) {
    s = path.win32.normalize(s);
    return /^[A-Za-z]:\\$/.test(s) ? s : s.replace(/\\+$/, '');
  }
  if (!s.startsWith('/')) return null;
  s = path.posix.normalize(s);
  return s === '/' ? s : s.replace(/\/+$/, '');
}
/** The same folder always gives the same key: Windows ignores case. */
export const folderKey = (p) => { const n = normFolder(p); return n && WIN.test(n) ? n.toLowerCase() : n; };
/** Is p the folder itself or something below it? (C:\ab is not in C:\a) */
export function within(folder, p) {
  const a = folderKey(folder), b = folderKey(p);
  if (!a || !b || WIN.test(a) !== WIN.test(b)) return false;
  if (a === b) return true;
  const sep = WIN.test(a) ? '\\' : '/';
  return b.startsWith(a.endsWith(sep) ? a : a + sep);
}

// ---- repository addresses ----
const HOST = '(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\\[[0-9A-Fa-f:.]+\\])';
const HTTPS_URL = new RegExp(`^https://${HOST}(?::\\d{1,5})?/[^\\s?#\\\\]+$`, 'i');
const SSH_URL = new RegExp(`^ssh://(?:[A-Za-z0-9_][\\w.-]*@)?${HOST}(?::\\d{1,5})?/[^\\s?#\\\\]+$`, 'i');
const SCP_URL = new RegExp(`^[A-Za-z0-9_][\\w.-]*@${HOST}:(?![-/]{2}|-)[^\\s:\\\\][^\\s\\\\]*$`);
/** Why an address can't be cloned, or null when it's fine: https://… or SSH, with no password in it. */
export function cloneUrlProblem(url) {
  const s = String(url ?? '');
  if (!s) return 'Type the address of a repository.';
  if (s.length > 500 || /[\x00-\x20\x7f-\x9f]/.test(s) || /%(?:[01][0-9a-f]|7f)/i.test(s)) return 'That address has spaces or characters an address can\'t have.';
  if (s.startsWith('-')) return 'An address can\'t start with a dash.';
  if (/^[a-z0-9+.-]*::/i.test(s)) return 'ChatLens only clones https:// and SSH addresses.';
  if (/^https:\/\/[^/]*@/i.test(s) || /^ssh:\/\/[^/@]*:[^/@]*@/i.test(s) || /^[^/@]*:[^/@]*@/.test(s)) {
    return 'That address has a user name, password or token in it. Leave it out (https://host/owner/repo.git): the PC\'s own git sign-in is used.';
  }
  if (/^http:\/\//i.test(s)) return 'Use the https:// address: http:// is not encrypted.';
  if (HTTPS_URL.test(s) || SSH_URL.test(s) || SCP_URL.test(s)) return null;
  return 'Use an https:// address, or an SSH one like git@host:owner/repo.git.';
}
/** A remote's address as shown on the page: no password or token, plus its host and (when known) web page. */
export function cleanRemote(url) {
  const s = String(url ?? '').trim();
  if (!s) return null;
  if (!WIN.test(s) && !s.startsWith('/')) {
    const scp = /^(?:([^/@]+)@)?([A-Za-z0-9.-]{2,}):(?!\/\/)(.+)$/.exec(s);
    if (scp && !s.includes('://') && !s.includes('::')) {
      const user = scp[1] && !scp[1].includes(':') ? scp[1] + '@' : '';
      return { url: `${user}${scp[2]}:${scp[3]}`, host: scp[2].toLowerCase(), path: repoPath(scp[3]), web: webOf(scp[2], scp[3]) };
    }
    try {
      const u = new URL(s);
      if (/^(https?|ssh|git|git\+ssh):$/.test(u.protocol) && u.hostname) {
        const ssh = /ssh/.test(u.protocol);
        u.password = ''; if (!ssh) u.username = '';
        u.search = ''; u.hash = '';
        const web = /^https?:$/.test(u.protocol) ? u.href.replace(/\.git\/?$/, '') : webOf(u.hostname, u.pathname);
        return { url: u.href, host: u.hostname.toLowerCase(), path: repoPath(u.pathname), web };
      }
    } catch { /* a folder, or something else git understands */ }
  }
  return { url: scrub(s), host: null, path: null, web: null };
}
const repoPath = (p) => String(p).replace(/^\/+/, '').replace(/\.git\/?$/, '').replace(/\/+$/, '');
const webOf = (host, p) => (/^(github\.com|gitlab\.com|bitbucket\.org)$/i.test(host) ? `https://${host.toLowerCase()}/${repoPath(p)}` : null);
/** Text from git with any user:password@ taken out of the addresses in it. */
export const scrub = (t) => String(t ?? '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s'"]*@/gi, '$1');

// ---- running git ----
// Never asks: no terminal, no sign-in window, no askpass. A call that takes too long is stopped with everything it started.
function gitEnv(custom) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', LC_ALL: 'C', LANGUAGE: 'C' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX', 'SSH_ASKPASS']) delete env[k];
  if (!env.GIT_SSH_COMMAND && !env.GIT_SSH && !custom) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o ConnectTimeout=20';
  return env;
}
function killTree(p) {
  if (process.platform === 'win32' && p.pid) execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else { try { p.kill('SIGTERM'); } catch { /* gone */ } }
}
export function runGit(cwd, args, { timeoutMs = 15e3, max = 1e6, ownSsh = false, readOnly = true } = {}) {
  return new Promise((resolve) => {
    const env = gitEnv(ownSsh);
    if (readOnly) env.GIT_OPTIONAL_LOCKS = '0'; // so `git status` doesn't touch the index
    const p = spawn('git', ['-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    let out = '', err = '', late = false, settled = false;
    const end = (r) => { if (settled) return; settled = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => { late = true; killTree(p); setTimeout(() => end({ code: -2, out, err: 'timed out', late }), 3000).unref?.(); }, timeoutMs);
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d) => { if (out.length < max) out += d; });
    p.stderr.on('data', (d) => { if (err.length < 1e5) err += d; });
    p.on('error', (e) => end({ code: -1, out: '', err: e.message, missing: e.code === 'ENOENT' }));
    p.on('close', (code) => end({ code: late ? -2 : code, out: out.slice(0, max), err: late ? 'timed out' : scrub(err.trim()), late }));
  });
}
const ok = async (cwd, args, opts) => { const r = await runGit(cwd, args, opts); return r.code === 0 ? r.out.trim() : null; };
const NO_HOOKS = ['-c', 'core.hooksPath=' + '/dev/null']; // a pull or switch from here runs no scripts
const BRANCH = /^(?!-)[^\s~^:?*[\\\x00-\x1f\x7f]{1,240}$/;

/** What git said, as something you can act on. code: signin | sshkey | hostkey | network | time | missing | other */
export function explainGit(r, remote) {
  const e = r.err || '', host = remote?.host || 'the server';
  if (r.missing) return { code: 'missing', detail: 'Git isn\'t installed on the PC. Install it from git-scm.com, then try again.' };
  if (r.late) return { code: 'time', detail: `${host === 'the server' ? 'The server' : host} took too long to answer, so ChatLens stopped waiting. Nothing was changed.` };
  if (/dubious ownership/i.test(e)) return { code: 'other', detail: 'Git won\'t use this folder because another Windows account owns it. On the PC, run git status in it: git shows the command that allows it.' };
  if (/Host key verification failed|authenticity of host/i.test(e)) return { code: 'hostkey', detail: `The PC has never connected to ${host} over SSH. On the PC, run  ssh -T git@${host}  once, check the fingerprint it shows and answer yes, then try again.` };
  if (/Permission denied \(|publickey|Too many authentication failures/i.test(e)) return { code: 'sshkey', detail: `${host} didn't accept the PC's SSH key. Add the PC's public key (in the .ssh folder, a file ending in .pub) to your account on ${host}, check it on the PC with  ssh -T git@${host}  and try again. Or use the https:// address.` };
  if (/could not read (Username|Password)|terminal prompts disabled|Authentication failed|Access denied|Invalid username|interactivity|interactive|returned error: 40[13]|HTTP 40[13]|credential/i.test(e)) return { code: 'signin', detail: signinHelp(host, remote?.url) };
  if (/repository .*not found|not found|does not appear to be a git repository|returned error: 404/i.test(e)) return { code: 'signin', detail: `${host} says there is no such repository. Either the address is wrong, or the PC isn't signed in with an account that can see it. ${signinHelp(host, remote?.url, true)}` };
  if (/Could not resolve host|Failed to connect|Connection (refused|timed out|reset)|unable to access|Could not read from remote|network/i.test(e)) return { code: 'network', detail: `The PC couldn't reach ${host}. ${lastLine(e)}` };
  return { code: 'other', detail: lastLine(e) || 'Git stopped without saying why.' };
}
const lastLine = (e) => e.split('\n').map((l) => l.trim()).filter((l) => /^(fatal|error|ssh):/i.test(l)).slice(0, 2).join(' ').slice(0, 400) || e.trim().slice(-300);
function signinHelp(host, url, only) {
  const cmd = url && /^https:/.test(url) ? `git ls-remote ${url}` : 'git fetch';
  return `${only ? 'To sign in' : `The PC isn't signed in to ${host} for git, or that account can't open this repository. To fix it`}: on the PC, open PowerShell and run  ${cmd}  . Git opens a sign-in window${host === 'github.com' ? ' (or run  gh auth login  if you use the GitHub CLI)' : ' or asks for a user name and password; for GitLab and most other hosts the password is an access token you make on the site, with permission to read and write repositories'}. Git on the PC remembers it; ChatLens never sees or stores it.`;
}

// ---- reading a project ----
const exists = async (f) => { try { return await fsp.stat(f); } catch { return null; } };
async function repoOf(folder) {
  const st = await exists(folder);
  if (!st?.isDirectory()) return { exists: false };
  const r = await runGit(folder, ['rev-parse', '--show-toplevel', '--absolute-git-dir']);
  if (r.missing) return { exists: true, repo: false, git: false };
  if (r.code !== 0) return { exists: true, repo: false, why: /not a git repository|must be run in a work tree/i.test(r.err) ? null : explainGit(r).detail };
  const [root, gitDir] = r.out.trim().split(/\r?\n/).map((x) => path.resolve(x));
  return { exists: true, repo: true, root, gitDir };
}
// Commits as rows: %x1f between fields, %x1e between commits.
const LOG = '--format=%h%x1f%s%x1f%an%x1f%aI%x1e';
async function commits(root, range, n) {
  const r = await runGit(root, ['log', '--no-color', '--no-show-signature', LOG, '-n', String(n), ...range, '--']);
  if (r.code !== 0) return [];
  return r.out.split('\x1e').map((x) => x.trim()).filter(Boolean).map((x) => { const [sha, subject, author, date] = x.split('\x1f'); return { sha, subject: (subject || '').slice(0, 300), author, date }; });
}
const count = async (root, range) => Number(await ok(root, ['rev-list', '--count', range, '--'])) || 0;
async function heads(root) {
  const [branch, sha, remotes] = await Promise.all([ok(root, ['symbolic-ref', '--short', '-q', 'HEAD']), ok(root, ['rev-parse', '--verify', '-q', 'HEAD']), ok(root, ['remote'])]);
  const names = (remotes || '').split(/\r?\n/).filter(Boolean);
  const cfg = async (k) => (branch ? ok(root, ['config', '--get', `branch.${branch}.${k}`]) : null);
  const own = await cfg('remote');
  const remote = own && names.includes(own) ? own : names.includes('origin') ? 'origin' : names[0] || null;
  // The pushed copy of this branch: what it tracks, else the branch of the same name.
  let ref = branch ? await ok(root, ['for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`]) : null;
  if (!ref?.startsWith('refs/remotes/')) ref = branch && remote ? `refs/remotes/${remote}/${branch}` : null;
  if (ref && !await ok(root, ['rev-parse', '--verify', '-q', ref])) ref = null;
  return { branch, sha, remote, remotes: names, ref, pushRemote: (await cfg('pushRemote')) || (await ok(root, ['config', '--get', 'remote.pushDefault'])) || remote };
}
async function apart(root, a, b) {
  const r = await ok(root, ['rev-list', '--left-right', '--count', `${a}...${b}`, '--']);
  const [ahead, behind] = (r || '0 0').split(/\s+/).map(Number);
  return { ahead: ahead || 0, behind: behind || 0, unknown: r === null };
}
async function uncommitted(root) {
  const r = await runGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none'], { timeoutMs: 30e3, max: 4e6 });
  if (r.code !== 0) return { count: -1, err: explainGit(r).detail };
  const parts = r.out.split('\0'), files = [];
  for (let k = 0; k < parts.length; k++) {
    if (parts[k].length < 4) continue;
    const st = parts[k].slice(0, 2);
    files.push({ st, path: parts[k].slice(3) });
    if (/[RC]/.test(st)) k++; // the old name follows a rename
  }
  const n = (re) => files.filter((f) => re.test(f.st)).length;
  return { count: files.length, new: n(/^\?\?$/), deleted: n(/D/), sample: files.slice(0, 8).map((f) => f.path) };
}
// A merge, rebase or the like someone started and hasn't finished.
const HALF = { MERGE_HEAD: 'merge', 'rebase-merge': 'rebase', 'rebase-apply': 'rebase', CHERRY_PICK_HEAD: 'cherry-pick', REVERT_HEAD: 'revert', BISECT_LOG: 'bisect' };
const halfDone = (gitDir) => Object.entries(HALF).find(([f]) => fs.existsSync(path.join(gitDir, f)))?.[1] || null;
// The hand-off note in the folder (a plain file only: a link in a repo could point anywhere on the PC).
async function noteIn(root) {
  const f = path.join(root, NOTE);
  try {
    const st = await fsp.lstat(f);
    if (!st.isFile()) return null;
    const fh = await fsp.open(f, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, NOTE_CAP * 3));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return noteText(buf.toString('utf8', 0, bytesRead), st.mtime.toISOString());
    } finally { await fh.close(); }
  } catch { return null; }
}
const noteText = (t, at) => ({ text: t.replace(/^\uFEFF/, '').slice(0, NOTE_CAP), cut: t.length > NOTE_CAP || undefined, at });
async function noteAt(root, ref) {
  const mode = await ok(root, ['ls-tree', ref, '--', NOTE]);
  if (!/^100/.test(mode || '')) return null;
  const [r, at] = await Promise.all([runGit(root, ['show', `${ref}:${NOTE}`], { max: NOTE_CAP * 2 }), ok(root, ['log', '-1', '--format=%an%x1f%aI', ref, '--', NOTE])]);
  if (r.code !== 0) return null;
  const [author, date] = (at || '').split('\x1f');
  return { ...noteText(r.out, date || null), author: author || null };
}
async function branchesOf(root, h, limit) {
  const r = await runGit(root, ['for-each-ref', '--sort=-committerdate', '--count=40', '--format=%(refname)%1f%(symref)%1f%(objectname:short)%1f%(authorname)%1f%(committerdate:iso8601-strict)%1f%(contents:subject)', `refs/remotes/${h.remote}`]);
  const rows = r.out.split('\n').map((l) => l.trim().split('\x1f')).filter((x) => x.length >= 6 && !x[1]).slice(0, limit)
    .map(([ref, , sha, author, date, subject]) => ({ name: ref.slice(`refs/remotes/${h.remote}/`.length), sha, author, date, subject: (subject || '').slice(0, 300), current: ref === h.ref || undefined }));
  await Promise.all(rows.map(async (b) => { b.ahead = h.sha ? await count(root, `HEAD..refs/remotes/${h.remote}/${b.name}`) : null; }));
  return rows;
}

/**
 * Where a project's folder stands. Reads only; never contacts the remote.
 * brief: what a card shows. handoff: { branch } also says whether that branch has been pushed.
 */
export async function projectStatus({ folder, brief, handoff } = {}) {
  const dir = normFolder(folder);
  if (!dir || !path.isAbsolute(dir)) return { ok: false, detail: 'That isn\'t a full folder path on this PC.' };
  const info = await repoOf(dir);
  if (!info.exists) return { ok: true, exists: false };
  if (!info.repo) return { ok: true, exists: true, repo: false, git: info.git, why: info.why || undefined, note: brief ? undefined : await noteIn(dir) };
  const { root, gitDir } = info;
  const h = await heads(root);
  const [dist, changes, url, pushUrl, base, commonDir] = await Promise.all([
    h.ref && h.sha ? apart(root, 'HEAD', h.ref) : { ahead: 0, behind: 0 },
    uncommitted(root),
    h.remote ? ok(root, ['remote', 'get-url', h.remote]) : null,
    h.pushRemote ? ok(root, ['remote', 'get-url', '--push', '--all', h.pushRemote]) : null,
    h.remotes.length ? baseBranch(root, h.remote) : baseBranch(root, null),
    ok(root, ['rev-parse', '--git-common-dir']),
  ]);
  let fetchedAt = null;
  for (const d of [gitDir, path.resolve(root, commonDir || '.')]) { const st = await exists(path.join(d, 'FETCH_HEAD')); if (st && (!fetchedAt || st.mtime.toISOString() > fetchedAt)) fetchedAt = st.mtime.toISOString(); }
  const out = {
    ok: true, exists: true, repo: true, root, branch: h.branch, sha: h.sha?.slice(0, 9) || null, detached: !h.branch, empty: !h.sha,
    remote: url ? { name: h.remote, ...cleanRemote(url) } : null,
    // where a push would go (it can be set to a different place than fetching)
    push: pushUrl ? { name: h.pushRemote, ...cleanRemote(pushUrl.split(/\r?\n/)[0]), more: pushUrl.split(/\r?\n/).slice(1).map((u) => cleanRemote(u).url) } : null,
    defaultBranch: base?.name || null, tracks: h.ref ? h.ref.replace(/^refs\/remotes\//, '') : null, ahead: dist.ahead, behind: dist.behind,
    changes, busyWith: halfDone(gitDir), fetchedAt,
  };
  if (brief) return out;
  const [log, branches, note] = await Promise.all([h.sha ? commits(root, ['HEAD'], 12) : [], h.remote ? branchesOf(root, h, 12) : [], noteIn(root)]);
  Object.assign(out, { commits: log, branches, note });
  if (handoff?.branch && BRANCH.test(handoff.branch)) {
    const ref = `refs/remotes/${h.pushRemote}/${handoff.branch}`, sha = await ok(root, ['rev-parse', '--verify', '-q', ref]);
    const local = await ok(root, ['rev-parse', '--verify', '-q', `refs/heads/${handoff.branch}`]);
    const unpushed = sha && local ? await count(root, `${ref}..refs/heads/${handoff.branch}`) : 0;
    out.handoff = { branch: handoff.branch, pushed: !!sha && !unpushed, unpushed, sha: sha?.slice(0, 9) || null, at: sha ? await ok(root, ['log', '-1', '--format=%cI', sha]) : null, note: sha ? !!(await noteAt(root, ref)) : false };
  }
  return out;
}

// ---- is a Claude working in the folder? ----
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** A Claude session on this PC that is mid-turn in the folder, or is one of the project's chats (ids). */
export async function claudeWorking(folders, ids = [], dir = SESSIONS_DIR) {
  for (const n of await fsp.readdir(dir).catch(() => [])) {
    if (!n.endsWith('.json')) continue;
    let j; try { j = JSON.parse(await fsp.readFile(path.join(dir, n), 'utf8')); } catch { continue; }
    if (!j.sessionId || !pidAlive(j.pid) || j.status === 'idle') continue;
    if (ids.includes(j.sessionId) || folders.some((f) => within(f, j.cwd))) return { name: j.name || null, status: j.status || null, id: j.sessionId };
  }
  return null;
}

// ---- picking up: what would happen, and doing it ----
// The one place that decides whether a pull or switch is safe; the page's preview and the action both ask it.
async function plan(dir, { branch, ids }, { sessionsDir } = {}) {
  const info = await repoOf(dir);
  if (!info.exists) return { ok: false, code: 'folder', why: 'The project\'s folder isn\'t on this PC any more.' };
  if (!info.repo) return { ok: false, code: 'repo', why: info.why || (info.git === false ? 'Git isn\'t installed on the PC.' : 'This folder isn\'t a git repository.') };
  const { root, gitDir } = info;
  const h = await heads(root);
  const p = { ok: true, root, h, from: h.branch, branch: branch || h.branch, how: 'none', ahead: 0, behind: 0 };
  const no = (code, why) => ({ ...p, ok: false, code, why });
  if (!h.remote) return no('remote', 'This repository has no remote, so there is nothing to pull from.');
  const going = !!branch && branch !== h.branch;
  if (going) {
    if (!BRANCH.test(branch)) return no('branch', 'That isn\'t a branch name.');
    p.how = 'switch';
    p.ref = `refs/remotes/${h.remote}/${branch}`;
    if (!await ok(root, ['rev-parse', '--verify', '-q', p.ref])) return no('branch', `There is no pushed branch called ${branch}.`);
    p.local = !!await ok(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]);
    if (p.local) Object.assign(p, await apart(root, `refs/heads/${branch}`, p.ref)); else p.behind = h.sha ? await count(root, `HEAD..${p.ref}`) : 1;
  } else {
    if (!h.branch) return no('detached', 'The folder is on a single commit, not on a branch, so there is nothing to pull into. Pick a pushed branch to switch to instead.');
    if (!h.ref) return no('upstream', `${h.branch} hasn't been pushed, so there is nothing to pull for it.`);
    p.ref = h.ref;
    Object.assign(p, h.sha ? await apart(root, 'HEAD', h.ref) : { ahead: 0, behind: 1 });
    p.how = p.behind ? 'pull' : 'none';
  }
  if (p.unknown) return no('other', 'Git couldn\'t compare this branch with its pushed copy, so nothing was changed.');
  p.sha = await ok(root, ['rev-parse', '--verify', '-q', p.ref]);
  p.old = going ? (p.local ? await ok(root, ['rev-parse', `refs/heads/${branch}`]) : h.sha) : h.sha;
  const st = await uncommitted(root);
  p.changes = st;
  if (p.how === 'none') return p; // nothing to do, so nothing can go wrong
  if (st.count < 0) return no('other', `Git couldn't read the folder's state, so nothing was changed. ${st.err || ''}`);
  if (st.count) return no('dirty', `This folder has ${st.count} ${st.count === 1 ? 'change that isn\'t' : 'changes that aren\'t'} committed. ChatLens left everything as it is: commit or put away that work first, then pick up.`);
  const half = halfDone(gitDir);
  if (half) return no('half', `A ${half} was started in this folder and isn't finished. ChatLens left it alone.`);
  if (p.ahead && p.behind) return no('diverged', `${p.branch} has gone two ways: ${p.ahead} ${p.ahead === 1 ? 'commit' : 'commits'} here that ${p.ahead === 1 ? 'isn\'t' : 'aren\'t'} pushed, and ${p.behind} pushed that ${p.behind === 1 ? 'isn\'t' : 'aren\'t'} here. ChatLens doesn't merge or rebase; ask Claude in a chat to combine them.`);
  if (going && !h.branch && h.sha && !await ok(root, ['for-each-ref', '--count=1', '--format=%(refname)', '--contains', h.sha, 'refs/heads', 'refs/remotes', 'refs/tags'])) return no('detached', 'The folder is on a commit that no branch has. Switching away could lose it, so ChatLens left it alone.');
  const busy = await claudeWorking([root, dir], ids, sessionsDir);
  if (busy) return no('busy', `Claude is working in this folder right now${busy.name ? ` (“${busy.name}”)` : ''}. Pull once it finishes.`);
  return p;
}
const shown = (p) => ({ can: p.ok, code: p.code, why: p.why, how: p.how, branch: p.branch, from: p.from, ahead: p.ahead, behind: p.behind, old: p.old?.slice(0, 9) || null, sha: p.sha?.slice(0, 9) || null, changes: p.changes?.count || 0 });

/** What picking up (this branch, or another pushed one) would bring in, and whether it is safe. Reads only. */
export async function pickupPreview({ folder, branch, ids } = {}, deps) {
  const dir = normFolder(folder);
  if (!dir) return { ok: false, detail: 'That isn\'t a full folder path on this PC.' };
  const p = await plan(dir, { branch, ids }, deps);
  if (!p.root) return { ok: true, ...shown(p) };
  const range = p.sha && p.h.sha ? [`${p.local && p.how === 'switch' ? `refs/heads/${p.branch}` : 'HEAD'}..${p.ref}`] : p.sha ? [p.ref] : null;
  const [incoming, incomingNote] = await Promise.all([range ? commits(p.root, range, 30) : [], p.sha ? noteAt(p.root, p.ref) : noteIn(p.root)]);
  return { ok: true, ...shown(p), incoming, incomingNote };
}

/** Pull (fast-forward only) or switch to a pushed branch. Checks everything again first; refuses rather than merging. */
export async function takeWork({ folder, branch, ids } = {}, deps) {
  const dir = normFolder(folder);
  if (!dir) return { ok: false, detail: 'That isn\'t a full folder path on this PC.' };
  const p = await plan(dir, { branch, ids }, deps);
  if (!p.ok) return { ok: false, code: p.code, detail: p.why };
  if (p.how === 'none') return { ok: true, how: 'none', branch: p.branch, detail: `${p.branch} already has everything that was pushed.` };
  // --no-overwrite-ignore: a pushed file never replaces one of yours that git ignores (a local .env, say).
  if (p.how === 'switch') {
    const r = await runGit(p.root, [...NO_HOOKS, 'checkout', '--quiet', '--no-overwrite-ignore', ...(p.local ? ['--no-guess', p.branch] : ['--track', '-b', p.branch, p.ref]), '--'], { timeoutMs: 120e3, readOnly: false });
    if (r.code !== 0) return { ok: false, code: 'git', detail: `Git didn't switch: ${refusal(r)}` };
  }
  if (p.how === 'pull' || (p.local && p.behind)) {
    const r = await runGit(p.root, [...NO_HOOKS, '-c', 'merge.autoStash=false', '-c', 'submodule.recurse=false', 'merge', '--ff-only', '--no-overwrite-ignore', '--quiet', p.sha], { timeoutMs: 120e3, readOnly: false });
    if (r.code !== 0) return { ok: false, code: 'git', detail: `Git didn't pull: ${refusal(r)}` };
  }
  return { ok: true, how: p.how, branch: p.branch, from: p.from, old: p.old?.slice(0, 9) || null, sha: p.sha.slice(0, 9), commits: p.behind,
    detail: p.how === 'switch' ? `Switched to ${p.branch}.` : `Pulled ${p.behind} ${p.behind === 1 ? 'commit' : 'commits'} into ${p.branch}.` };
}
function refusal(r) {
  if (r.late) return 'it took too long and was stopped. Look at the folder on the PC before trying again.';
  const files = r.err.split('\n').filter((l) => /^\t/.test(l)).map((l) => l.trim()).slice(0, 5);
  if (files.length) return `it would replace files that are only on this PC (${files.join(', ')}). Nothing was changed.`;
  return `${lastLine(r.err) || r.err.slice(-300) || `exit ${r.code}`}`;
}

/** git fetch --prune: the remote's branches as they are now. Only refs/remotes changes, never your branches, tags or files. */
export async function fetchRemote({ folder } = {}) {
  const dir = normFolder(folder);
  const info = dir ? await repoOf(dir) : { exists: false };
  if (!info.exists) return { ok: false, code: 'folder', detail: 'The project\'s folder isn\'t on this PC.' };
  if (!info.repo) return { ok: false, code: 'repo', detail: 'This folder isn\'t a git repository.' };
  const h = await heads(info.root);
  if (!h.remote) return { ok: false, code: 'remote', detail: 'This repository has no remote, so there is nowhere to check for new work.' };
  const ownSsh = !!await ok(info.root, ['config', '--get', 'core.sshCommand']);
  // The refspec is spelled out (and the configured ones left out): a repository set up as a mirror would otherwise overwrite local branches.
  const r = await runGit(info.root, ['fetch', '--prune', '--no-prune-tags', '--no-recurse-submodules', '--no-auto-maintenance', '--refmap=', '--quiet', '--', h.remote, `+refs/heads/*:refs/remotes/${h.remote}/*`], { timeoutMs: 90e3, ownSsh, readOnly: false });
  if (r.code !== 0) return { ok: false, ...explainGit(r, cleanRemote(await ok(info.root, ['remote', 'get-url', h.remote]))) };
  return { ok: true };
}

/** Clone into a new or empty folder with the PC's own git sign-in. allowLocal is for tests only: no job can set it. */
export async function cloneRepo({ url, folder } = {}, { allowLocal = false, timeoutMs = 15 * 60e3 } = {}) {
  const bad = allowLocal && path.isAbsolute(String(url)) ? null : cloneUrlProblem(url);
  if (bad) return { ok: false, code: 'url', detail: bad };
  const dir = normFolder(folder);
  if (!dir || !path.isAbsolute(dir) || (process.platform === 'win32' && /[<>"|?*]|^.{2}.*:/.test(dir))) return { ok: false, code: 'folder', detail: 'Type the full path of a new folder on the PC, like C:\\Projects\\my-repo.' };
  const parent = path.dirname(dir);
  if (!(await exists(parent))?.isDirectory()) return { ok: false, code: 'folder', detail: `${parent} doesn't exist on the PC. Pick a folder that does, and ChatLens makes the new one in it.` };
  let there = null;
  try { there = await fsp.lstat(dir); } catch { /* new */ }
  if (there && !there.isDirectory()) return { ok: false, code: 'folder', detail: `${dir} already exists and isn't an empty folder.` };
  if (there && (await fsp.readdir(dir)).length) return { ok: false, code: 'folder', detail: `${dir} already has files in it. Pick a new or empty folder; to use this one as it is, add it as a project instead.` };
  const protocols = ['protocol.allow=never', 'protocol.https.allow=always', 'protocol.ssh.allow=always', ...(allowLocal ? ['protocol.file.allow=always'] : []), 'submodule.recurse=false'].flatMap((c) => ['-c', c]);
  const ownSsh = !!await ok(parent, ['config', '--get', 'core.sshCommand']);
  const r = await runGit(parent, [...protocols, 'clone', '--quiet', '--', String(url), dir], { timeoutMs, ownSsh, readOnly: false });
  if (r.code !== 0) {
    const e = explainGit(r, allowLocal ? null : cleanRemote(url));
    if (r.late) e.detail = `The clone took longer than ${Math.round(timeoutMs / 60e3)} minutes and was stopped. A partial copy may be in ${dir}; remove it before trying again.`;
    return { ok: false, ...e };
  }
  return { ok: true, folder: dir };
}

/** Which of these folders exist, and the git repository each is in (found by its .git, without running git). */
export async function checkFolders({ dirs } = {}) {
  const roots = new Map(), copies = new Set();
  const rootOf = async (d) => {
    if (roots.has(d)) return roots.get(d);
    const up = path.dirname(d);
    const g = await exists(path.join(d, '.git'));
    if (g?.isFile() && /[\\/]worktrees[\\/]/.test(await fsp.readFile(path.join(d, '.git'), 'utf8').catch(() => ''))) copies.add(d); // a linked worktree of another folder's repository
    const r = g ? d : up === d ? null : await rootOf(up);
    roots.set(d, r);
    return r;
  };
  const list = (Array.isArray(dirs) ? dirs : []).map(normFolder).filter((d) => d && path.isAbsolute(d)).slice(0, 600);
  const out = [], until = Date.now() + 10e3;
  for (let k = 0; k < list.length && Date.now() < until; k += 16) {
    out.push(...await Promise.all(list.slice(k, k + 16).map(async (dir) => ((await exists(dir))?.isDirectory() ? { dir, root: await rootOf(dir) } : { dir, gone: true }))));
  }
  for (const f of out) if (copies.has(f.root)) f.worktree = true;
  return { ok: true, folders: out };
}

/** A 'project' job from ChatLens. Only these fields of the job are used. */
export async function projectJob(job) {
  const { folder, branch, url } = job;
  const ids = (Array.isArray(job.ids) ? job.ids : []).map(String);
  switch (job.what) {
    case 'status': return projectStatus({ folder, brief: job.brief === true, handoff: job.handoff });
    case 'fetch': { const r = await fetchRemote({ folder }); return r.ok && job.preview === true ? pickupPreview({ folder, branch, ids }) : r; }
    case 'preview': return pickupPreview({ folder, branch, ids });
    case 'take': return takeWork({ folder, branch, ids });
    case 'clone': return cloneRepo({ url, folder });
    case 'folders': return checkFolders({ dirs: job.dirs });
    default: return { ok: false, code: 'old-agent', detail: `This PC's ChatLens agent doesn't know '${job.what}' — update it.` };
  }
}
