// Projects: addresses, folder containment, membership, and what a pull may and may not touch.
// The git tests use throwaway repositories with a local bare "remote": node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cloneUrlProblem, cleanRemote, scrub, explainGit, normFolder, within, projectStatus, fetchRemote, pickupPreview, takeWork, cloneRepo, checkFolders, projectJob, claudeWorking } from '../lib/pcprojects.mjs';
import { ProjectStore, chatsOf, editedFolders, knownFolders, offerFolders, cleanLink } from '../lib/projects.mjs';

// ---- addresses ----
test('clone addresses: https and SSH only', () => {
  for (const u of ['https://github.com/owner/repo', 'https://github.com/owner/repo.git', 'https://gitlab.example.com:8443/group/sub/repo.git', 'git@github.com:owner/repo.git', 'ssh://git@git.example.com:2222/owner/repo.git', 'ssh://git.example.com/repo', 'https://[::1]/r.git', 'deploy@host:r']) assert.equal(cloneUrlProblem(u), null, u);
  for (const u of ['', 'ext::sh -c calc', 'ext::calc', 'fd::17', 'https::https://x/y', 'file:///c:/repo', 'file://host/x', 'C:\\repo', 'c:/repo', '/srv/repo.git', '../repo', 'http://host/r.git', 'git://host/r.git', 'ftp://host/r',
    '-uhttps://x/y', '--upload-pack=calc', 'git@-oProxyCommand=calc:x', 'ssh://-oProxyCommand=calc/x', 'git@host:-x', '-x@host:y', 'ssh://-x@host/y',
    'https://user:secret@host/r.git', 'https://token@host/r.git', 'ssh://git:pw@host/r.git', 'user:pw@host:r.git',
    'https://host/r.git\n--config', 'https://host/a b', 'https://host/r%0aX', 'https://host/\u0000', 'https://', 'https://host', 'https://host/', 'https://host/r?token=1', 'https://host/r#x', 'https://ho st/r', 'git@host:a\\b', 'https://' + 'a'.repeat(600) + '/r']) assert.ok(cloneUrlProblem(u), 'should refuse ' + JSON.stringify(u));
  assert.match(cloneUrlProblem('https://token@host/r.git'), /token/);
});
test('passwords and tokens never reach the page', () => {
  assert.equal(cleanRemote('https://user:secret@github.com/o/r.git').url, 'https://github.com/o/r.git');
  assert.equal(cleanRemote('https://ghp_abc@github.com/o/r.git').url, 'https://github.com/o/r.git');
  assert.equal(cleanRemote('https://github.com/o/r.git?private_token=abc#x').url, 'https://github.com/o/r.git');
  assert.equal(cleanRemote('ssh://git:pw@host:22/o/r.git').url, 'ssh://git@host:22/o/r.git');
  assert.deepEqual(cleanRemote('git@github.com:o/r.git'), { url: 'git@github.com:o/r.git', host: 'github.com', path: 'o/r', web: 'https://github.com/o/r' });
  assert.equal(cleanRemote('u:pw@host:o/r.git').url.includes('pw'), false);
  assert.equal(cleanRemote('https://gitlab.example.com/g/r.git').host, 'gitlab.example.com');
  assert.equal(cleanRemote('C:\\repos\\r.git').host, null);
  assert.equal(scrub("fatal: unable to access 'https://oauth2:tok@host/r.git/': x"), "fatal: unable to access 'https://host/r.git/': x");
  assert.equal(scrub('a https://a:b@c@host/x and ssh://q:w@h/y'), 'a https://host/x and ssh://h/y');
});
test('a missing sign-in says how to fix it on the PC', () => {
  const gh = explainGit({ err: "fatal: could not read Username for 'https://github.com': terminal prompts disabled" }, cleanRemote('https://github.com/o/r.git'));
  assert.equal(gh.code, 'signin'); assert.match(gh.detail, /git ls-remote https:\/\/github\.com\/o\/r\.git/);
  assert.equal(explainGit({ err: 'git@host: Permission denied (publickey).\nfatal: Could not read from remote repository.' }, { host: 'host' }).code, 'sshkey');
  assert.equal(explainGit({ err: 'Host key verification failed.' }, { host: 'host' }).code, 'hostkey');
  assert.equal(explainGit({ err: "fatal: unable to access 'https://h/': Could not resolve host: h" }, { host: 'h' }).code, 'network');
});
test('project links are https without a sign-in', () => {
  assert.equal(cleanLink('https://claude.ai/project/abc'), 'https://claude.ai/project/abc');
  assert.equal(cleanLink(''), '');
  for (const u of ['javascript:alert(1)', 'http://x/', 'https://u:p@x/', 'nope']) assert.equal(cleanLink(u), null);
});

// ---- folders ----
test('a folder contains itself and what is below it, nothing beside it', () => {
  assert.ok(within('C:\\a', 'c:\\A')); assert.ok(within('C:\\a\\', 'C:/a/b/c')); assert.ok(within('C:\\', 'c:\\x')); assert.ok(within('\\\\srv\\share\\a', '\\\\SRV\\share\\A\\b'));
  assert.ok(within('\\\\?\\C:\\a', 'C:\\a\\b'));
  for (const [f, p] of [['C:\\a', 'C:\\ab'], ['C:\\a', 'C:\\a\\..\\b'], ['C:\\a', 'C:\\a\\..\\ab\\c'], ['C:\\a\\b', 'C:\\a'], ['C:\\a', 'D:\\a\\b'], ['C:\\a', 'a\\b'], ['C:\\a', ''], ['C:\\a', null], ['', 'C:\\a'], ['C:\\a', '/a/b'], ['/a', '/ab'], ['/a', '/A/b'], ['/a', '/a/../b']]) assert.equal(within(f, p), false, `${f} | ${p}`);
  assert.ok(within('/a', '/a/b')); assert.ok(within('/', '/a')); assert.ok(within('C:\\a\\x\\..', 'C:\\a\\b'));
  assert.equal(normFolder('C:\\a\\.\\b\\..\\'), 'C:\\a'); assert.equal(normFolder('relative'), null); assert.equal(normFolder('C:\\a\nb'), null); assert.equal(normFolder('C:'), null);
});
const chat = (id, cwd, files = [], extra = {}) => ({ id, pc: 'p1', cwd, updated: '2026-01-02T00:00:00Z', messages: files.map((f, i) => ({ role: 'assistant', ts: `2026-01-01T00:00:0${i}Z`, tools: [{ name: 'Edit', stat: { file: f } }] })), subagents: [], ...extra });
test('which chats belong to a project', () => {
  const p = { id: 'x', pc: 'p1', folder: 'C:\\work\\app', chats: ['hand', 'both'], removed: ['no', 'gone'] };
  const sub = chat('sub', 'C:\\work'); sub.subagents = [{ messages: chat('_', '', ['c:/WORK/app/lib/x.js']).messages }];
  const all = [chat('in', 'c:\\Work\\App\\src'), chat('edits', 'C:\\work', ['C:\\work\\app\\a.js']), chat('trap', 'C:\\work', ['C:\\work\\app2\\a.js', 'C:\\work\\app\\..\\b.js']), chat('next', 'C:\\work\\app2'),
    chat('hand', 'C:\\other'), chat('both', 'C:\\work\\app'), chat('no', 'C:\\work\\app'), chat('gone', 'C:\\work', ['C:\\work\\app\\a.js']), sub, chat('elsewhere', 'C:\\work\\app', [], { pc: 'p2' }), chat('desk', 'C:\\wt\\1', [], { desktop: { folder: 'C:\\work\\app' } })];
  assert.deepEqual(chatsOf(p, all).map((c) => `${c.id}:${c.why}`), ['in:folder', 'edits:edited', 'hand:added', 'both:added', 'sub:edited', 'desk:folder']);
});
test('edited folders are worked out once per change of the chat', () => {
  const s = chat('a', 'C:\\w', ['C:\\w\\app\\a.js']);
  const one = editedFolders(s);
  assert.equal(editedFolders(s), one);
  s.messages.push(...chat('_', '', ['C:\\w\\two\\b.js']).messages);
  assert.equal(editedFolders(s).size, 2);
  const big = chat('big', 'C:\\w', Array.from({ length: 60000 }, (_, i) => `C:\\w\\d${i % 300}\\f${i % 3000}.js`));
  const t = performance.now(); editedFolders(big); const first = performance.now() - t;
  const t2 = performance.now(); for (let i = 0; i < 100; i++) editedFolders(big); const again = performance.now() - t2;
  assert.ok(first < 1500 && again < 50, `first ${first} ms, 100 more ${again} ms`);
});
test('folders offered: repositories first, one row each', () => {
  const known = knownFolders([chat('a', 'C:\\work', ['C:\\work\\app\\src\\x.js', 'C:\\work\\app\\lib\\y.js', 'C:\\work\\notes\\deep\\er\\z.md', 'C:\\Users\\u\\.claude\\plans\\p.md']), chat('b', 'C:\\work\\old')], 'p1');
  const says = known.map((k) => (/old/.test(k.dir) ? { dir: k.dir, gone: true } : { dir: k.dir, root: /app/.test(k.dir) ? 'C:\\work\\app' : null }));
  const rows = offerFolders(known, says);
  assert.deepEqual(rows.map((r) => [r.folder, r.repo]), [['C:\\work\\app', true], ['C:\\work', false], ['C:\\work\\notes', false]]);
});
test('the store keeps projects and hand-made choices', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatlens-projects-'));
  try {
    const s = new ProjectStore(dir), a = s.add({ name: ' One\n', pc: 'p1', folder: 'C:\\x\\' }), b = s.add({ pc: 'p1', folder: 'C:\\y', link: 'https://claude.ai/project/1' });
    assert.equal(a.name, 'One'); assert.equal(b.name, 'y'); assert.equal(s.at('p1', 'c:\\X').id, a.id); assert.equal(s.at('p2', 'C:\\x'), null);
    s.setChats(a.id, ['c1'], true); s.setChats(b.id, ['c1'], true);
    assert.deepEqual([s.get(a.id).chats, s.get(b.id).chats], [[], ['c1']]);
    s.setChats(b.id, ['c1'], false);
    s.setChats(a.id, ['c2'], false); s.setChats(a.id, ['c2'], true, new Set(['c2'])); assert.deepEqual([s.get(a.id).chats, s.get(a.id).removed], [[], []]);
    const again = new ProjectStore(dir);
    assert.deepEqual([again.get(b.id).chats, again.get(b.id).removed, again.get(b.id).link], [[], ['c1'], 'https://claude.ai/project/1']);
    assert.ok(again.remove(a.id)); assert.equal(new ProjectStore(dir).items.length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- git, with a local bare remote ----
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
const commit = (dir, f, t, msg = 'change ' + f) => { write(dir, f, t); git(dir, 'add', '-f', '--', f); git(dir, 'commit', '-q', '-m', msg); };
// Everything a refused pull must leave alone: commit, branch, index, files, stashes.
const snapshot = (d) => JSON.stringify([git(d, 'rev-parse', 'HEAD'), git(d, 'branch', '-a', '-v'), git(d, 'status', '--porcelain'), git(d, 'stash', 'list'), git(d, 'tag'), fs.readdirSync(d).filter((f) => f !== '.git').sort().map((f) => [f, fs.statSync(path.join(d, f)).isFile() ? fs.readFileSync(path.join(d, f), 'utf8') : 'dir'])]);
function setup(t) {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'chatlens-git-')));
  t.after(() => fs.rmSync(top, { recursive: true, force: true, maxRetries: 5 }));
  const remote = path.join(top, 'remote.git'), mate = path.join(top, 'mate'), mine = path.join(top, 'mine');
  const none = path.join(top, 'sessions'); fs.mkdirSync(none);
  git(top, 'init', '-q', '--bare', '-b', 'main', remote);
  git(top, 'clone', '-q', remote, mate); git(mate, 'checkout', '-q', '-B', 'main');
  commit(mate, 'a.txt', 'one\n'); git(mate, 'push', '-q', '-u', 'origin', 'main');
  git(top, 'clone', '-q', remote, mine); git(mine, 'config', 'user.name', 'Test'); git(mine, 'config', 'user.email', 'test@example.com');
  git(mine, 'config', 'core.autocrlf', 'false'); git(mine, 'reset', '-q', '--hard');
  return { top, remote, mate, mine, deps: { sessionsDir: none }, none };
}
test('status, fetch and a fast-forward pull', async (t) => {
  const { mate, mine, deps } = setup(t);
  commit(mate, 'b.txt', 'two\n', 'second'); commit(mate, 'HANDOFF.md', '# Goal\nnext: three\n', 'note'); git(mate, 'push', '-q');
  let st = await projectStatus({ folder: mine });
  assert.equal(st.behind, 0); assert.equal(st.note, null); assert.equal(st.branch, 'main'); assert.equal(st.defaultBranch, 'main'); assert.equal(st.changes.count, 0);
  assert.deepEqual(await fetchRemote({ folder: mine }), { ok: true });
  st = await projectStatus({ folder: mine });
  assert.equal(st.behind, 2); assert.ok(st.fetchedAt); assert.equal(st.branches[0].ahead, 2);
  const pv = await pickupPreview({ folder: mine }, deps);
  assert.equal(pv.can, true); assert.equal(pv.how, 'pull'); assert.deepEqual(pv.incoming.map((c) => c.subject), ['note', 'second']); assert.match(pv.incomingNote.text, /three/); assert.equal(pv.incomingNote.author, 'Test');
  const r = await takeWork({ folder: mine }, deps);
  assert.equal(r.ok, true, r.detail); assert.equal(r.commits, 2);
  assert.equal(git(mine, 'rev-parse', 'HEAD'), git(mate, 'rev-parse', 'HEAD'));
  assert.match((await projectStatus({ folder: mine })).note.text, /three/);
  assert.equal((await takeWork({ folder: mine }, deps)).how, 'none');
});
test('a folder with uncommitted work is never touched', async (t) => {
  const { mate, mine, deps } = setup(t);
  commit(mate, 'b.txt', 'two\n'); git(mate, 'push', '-q'); git(mate, 'checkout', '-q', '-b', 'feature'); commit(mate, 'c.txt', 'c\n'); git(mate, 'push', '-q', '-u', 'origin', 'feature');
  await fetchRemote({ folder: mine });
  for (const make of [() => write(mine, 'a.txt', 'mine\n'), () => { git(mine, 'checkout', '-q', '--', 'a.txt'); write(mine, 'new.txt', 'untracked\n'); }, () => git(mine, 'add', 'new.txt')]) {
    make();
    const before = snapshot(mine);
    for (const branch of [undefined, 'feature']) {
      const r = await takeWork({ folder: mine, branch }, deps);
      assert.equal(r.ok, false); assert.equal(r.code, 'dirty'); assert.match(r.detail, /committed/);
      assert.equal((await pickupPreview({ folder: mine, branch }, deps)).can, false);
    }
    assert.equal(snapshot(mine), before);
  }
});
test('branches that went two ways are not merged or rebased', async (t) => {
  const { mate, mine, deps } = setup(t);
  commit(mate, 'b.txt', 'theirs\n'); git(mate, 'push', '-q'); commit(mine, 'b.txt', 'mine\n');
  await fetchRemote({ folder: mine });
  const before = snapshot(mine), r = await takeWork({ folder: mine }, deps);
  assert.equal(r.ok, false); assert.equal(r.code, 'diverged'); assert.equal(snapshot(mine), before);
  const st = await projectStatus({ folder: mine, brief: true });
  assert.deepEqual([st.ahead, st.behind], [1, 1]);
});
test('a pushed file does not replace an ignored one', async (t) => {
  const { mate, mine, deps } = setup(t);
  commit(mate, '.gitignore', 'local.env\n'); git(mate, 'push', '-q'); await fetchRemote({ folder: mine }); await takeWork({ folder: mine }, deps);
  write(mine, 'local.env', 'keep me\n');
  commit(mate, 'local.env', 'theirs\n'); git(mate, 'push', '-q');
  git(mate, 'checkout', '-q', '-b', 'other'); commit(mate, 'z.txt', 'z\n'); git(mate, 'push', '-q', '-u', 'origin', 'other');
  await fetchRemote({ folder: mine });
  const before = snapshot(mine);
  for (const branch of [undefined, 'other']) { const r = await takeWork({ folder: mine, branch }, deps); assert.equal(r.ok, false); assert.equal(r.code, 'git'); assert.match(r.detail, /local\.env/); }
  assert.equal(snapshot(mine), before);
});
test('switching to a pushed branch', async (t) => {
  const { mate, mine, deps } = setup(t);
  git(mate, 'checkout', '-q', '-b', 'feature/x'); commit(mate, 'HANDOFF.md', 'on x\n'); git(mate, 'push', '-q', '-u', 'origin', 'feature/x');
  await fetchRemote({ folder: mine });
  assert.equal((await takeWork({ folder: mine, branch: 'nope' }, deps)).code, 'branch');
  assert.equal((await takeWork({ folder: mine, branch: '--orphan' }, deps)).ok, false);
  const pv = await pickupPreview({ folder: mine, branch: 'feature/x' }, deps);
  assert.equal(pv.how, 'switch'); assert.match(pv.incomingNote.text, /on x/); assert.equal(git(mine, 'branch', '--show-current'), 'main');
  const r = await takeWork({ folder: mine, branch: 'feature/x' }, deps);
  assert.equal(r.ok, true, r.detail); assert.equal(git(mine, 'branch', '--show-current'), 'feature/x'); assert.equal(git(mine, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/feature/x');
  // back on main, more is pushed to x: switching again also brings it up to date
  git(mine, 'checkout', '-q', 'main'); commit(mate, 'd.txt', 'd\n'); git(mate, 'push', '-q'); await fetchRemote({ folder: mine });
  assert.equal((await takeWork({ folder: mine, branch: 'feature/x' }, deps)).ok, true); assert.ok(fs.existsSync(path.join(mine, 'd.txt')));
  // own commits there that went another way: stays where it is
  commit(mine, 'e.txt', 'mine\n'); git(mine, 'checkout', '-q', 'main'); commit(mate, 'f.txt', 'f\n'); git(mate, 'push', '-q'); await fetchRemote({ folder: mine });
  const before = snapshot(mine);
  assert.equal((await takeWork({ folder: mine, branch: 'feature/x' }, deps)).code, 'diverged'); assert.equal(snapshot(mine), before);
  // a commit on no branch would be lost by switching
  git(mine, 'checkout', '-q', '--detach'); commit(mine, 'g.txt', 'g\n');
  assert.equal((await takeWork({ folder: mine, branch: 'main' }, deps)).code, 'detached');
});
test('an unfinished merge, or a Claude at work, stops a pull', async (t) => {
  const { mate, mine, deps, none } = setup(t);
  commit(mate, 'b.txt', 'two\n'); git(mate, 'push', '-q'); await fetchRemote({ folder: mine });
  const sess = (o) => fs.writeFileSync(path.join(none, 'x.json'), JSON.stringify({ pid: process.pid, sessionId: 'sid-1', status: 'busy', cwd: 'C:\\elsewhere', ...o }));
  const before = snapshot(mine);
  sess({ cwd: path.join(mine, 'sub') }); assert.equal((await takeWork({ folder: mine }, deps)).code, 'busy');
  sess({}); assert.equal((await takeWork({ folder: mine, ids: ['sid-1'] }, deps)).code, 'busy'); assert.equal(await claudeWorking([mine], [], none), null);
  sess({ cwd: mine, status: 'waiting' }); assert.equal((await takeWork({ folder: mine }, deps)).code, 'busy');
  assert.equal(snapshot(mine), before);
  sess({ cwd: mine, status: 'idle' });
  fs.writeFileSync(path.join(mine, '.git', 'MERGE_HEAD'), git(mine, 'rev-parse', 'HEAD') + '\n');
  assert.equal((await takeWork({ folder: mine }, deps)).code, 'half');
  fs.rmSync(path.join(mine, '.git', 'MERGE_HEAD'));
  assert.equal((await takeWork({ folder: mine }, deps)).ok, true);
});
test('fetching changes no branch, tag or file, runs no hooks on pull, and prunes only the remote\'s branches', async (t) => {
  const { mate, mine, deps } = setup(t);
  git(mate, 'checkout', '-q', '-b', 'old'); commit(mate, 'o.txt', 'o\n'); git(mate, 'push', '-q', '-u', 'origin', 'old'); await fetchRemote({ folder: mine });
  git(mine, 'branch', 'local-only'); git(mine, 'tag', 'my-tag'); git(mine, 'config', 'fetch.pruneTags', 'true'); git(mine, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*');
  write(path.join(mine, '.git', 'hooks'), 'post-merge', '#!/bin/sh\necho ran > hook-ran.txt\n');
  git(mate, 'push', '-q', 'origin', '--delete', 'old'); git(mate, 'checkout', '-q', 'main'); commit(mate, 'b.txt', 'two\n'); git(mate, 'push', '-q');
  const head = git(mine, 'rev-parse', 'HEAD');
  assert.equal((await fetchRemote({ folder: mine })).ok, true);
  assert.equal(git(mine, 'rev-parse', 'refs/heads/main'), head); assert.equal(git(mine, 'tag'), 'my-tag');
  assert.match(git(mine, 'branch'), /local-only/); assert.doesNotMatch(git(mine, 'branch', '-r'), /origin\/old/);
  assert.equal((await takeWork({ folder: mine }, deps)).ok, true); assert.equal(fs.existsSync(path.join(mine, 'hook-ran.txt')), false);
});
test('cloning: local paths only from tests, only into a new or empty folder', async (t) => {
  const { top, remote, mine } = setup(t);
  const dest = path.join(top, 'copy');
  for (const url of [remote, 'file://' + remote, 'ext::sh -c "echo x"']) { const r = await projectJob({ what: 'clone', url, folder: dest, allowLocal: true }); assert.equal(r.ok, false); assert.equal(r.code, 'url'); }
  assert.equal(fs.existsSync(dest), false);
  assert.equal((await cloneRepo({ url: remote, folder: mine }, { allowLocal: true })).code, 'folder');
  assert.equal((await cloneRepo({ url: remote, folder: path.join(top, 'no', 'such') }, { allowLocal: true })).code, 'folder');
  assert.equal((await cloneRepo({ url: remote, folder: 'relative' }, { allowLocal: true })).code, 'folder');
  fs.mkdirSync(dest);
  const r = await cloneRepo({ url: remote, folder: dest }, { allowLocal: true });
  assert.equal(r.ok, true, r.detail); assert.ok(fs.existsSync(path.join(dest, 'a.txt')));
});
test('status: odd folders, a token in the remote, and the hand-off after a push', async (t) => {
  const { top, mine } = setup(t);
  assert.equal((await projectStatus({ folder: path.join(top, 'gone') })).exists, false);
  assert.equal((await projectStatus({ folder: 'x' })).ok, false);
  const empty = path.join(top, 'empty'); fs.mkdirSync(empty); git(empty, 'init', '-q', '-b', 'main');
  const e = await projectStatus({ folder: empty }); assert.equal(e.repo, true); assert.equal(e.empty, true); assert.equal(e.remote, null);
  assert.equal((await fetchRemote({ folder: empty })).code, 'remote');
  git(mine, 'checkout', '-q', '-b', 'handoff/x'); commit(mine, 'HANDOFF.md', 'n\n');
  assert.equal((await projectStatus({ folder: mine, handoff: { branch: 'handoff/x' } })).handoff.pushed, false);
  git(mine, 'push', '-q', '-u', 'origin', 'handoff/x');
  let h = (await projectStatus({ folder: mine, handoff: { branch: 'handoff/x' } })).handoff; assert.equal(h.pushed, true); assert.equal(h.note, true);
  commit(mine, 'more.txt', 'm\n'); h = (await projectStatus({ folder: mine, handoff: { branch: 'handoff/x' } })).handoff; assert.equal(h.pushed, false);
  const tok = 'tok' + crypto.randomBytes(4).toString('hex');
  git(mine, 'remote', 'set-url', 'origin', `https://me:${tok}@host.invalid/o/r.git`); git(mine, 'remote', 'set-url', '--push', 'origin', `https://${tok}@push.invalid/o/r.git`);
  const st = await projectStatus({ folder: mine }); assert.equal(JSON.stringify(st).includes(tok), false); assert.equal(st.remote.host, 'host.invalid'); assert.equal(st.push.host, 'push.invalid');
  const f = await fetchRemote({ folder: mine }); assert.equal(f.ok, false); assert.equal(JSON.stringify(f).includes(tok), false); assert.equal(f.code, 'network');
  const c = await checkFolders({ dirs: [mine, path.join(mine, '.git', 'refs'), top, path.join(top, 'gone'), 'rel'] });
  assert.deepEqual(c.folders.map((x) => [x.dir, x.root ?? null, !!x.gone]), [[mine, mine, false], [path.join(mine, '.git', 'refs'), mine, false], [top, null, false], [path.join(top, 'gone'), null, true]]);
});
