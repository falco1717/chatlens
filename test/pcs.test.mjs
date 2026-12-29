// Several PCs: search and the folder list can be limited to one of them. node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatIndex } from '../lib/indexer.mjs';

test('search and folders of one PC', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chatlens-pcs-'));
  try {
    const add = (pc, id, cwd, text) => {
      const dir = path.join(root, pc, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, id + '.jsonl'), JSON.stringify({ type: 'user', uuid: id, sessionId: id, cwd, timestamp: '2026-01-02T00:00:00Z', message: { role: 'user', content: text } }) + '\n');
    };
    // the same folder path on both PCs
    add('a', '11111111-1111-4111-8111-111111111111', 'C:\\work\\app', 'needle on the first');
    add('b', '22222222-2222-4222-8222-222222222222', 'C:\\work\\app', 'needle on the second');
    add('b', '33333333-3333-4333-8333-333333333333', 'C:\\work\\other', 'nothing here');
    const index = new ChatIndex({ roots: () => ['a', 'b'].map((pc) => ({ pc, name: pc, projectsDir: path.join(root, pc, 'projects'), desktopFile: path.join(root, pc, 'desktop.json') })) });
    await index.ensureFresh(true);
    assert.equal(index.search({ query: 'needle' }).total_sessions, 2);
    const one = index.search({ query: 'needle', pc: 'b' });
    assert.deepEqual(one.results.map((r) => r.session_id), ['22222222-2222-4222-8222-222222222222']);
    assert.deepEqual(index.projects('a').map((p) => p.count), [1]);
    assert.equal(index.projects('b').length, 2);
    assert.equal(index.projects().reduce((n, p) => n + p.count, 0), 3);
    // a removed PC's chats are gone at once
    fs.rmSync(path.join(root, 'b'), { recursive: true, force: true });
    index.dropPc('b');
    assert.deepEqual(index.sessions().map((s) => s.pc), ['a']);
    clearTimeout(index.soon);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
