// Background work of a chat open in the desktop app, read from its transcript.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transcriptBackground } from '../lib/livecli.mjs';
import { holdsRefresh } from '../lib/desktop.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatlens-bg-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const T0 = Date.UTC(2026, 0, 2), ts = (min) => new Date(T0 + min * 60e3).toISOString();
const result = (tool, min, toolUseResult, content = 'ok') => ({ type: 'user', timestamp: ts(min), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content }] }, toolUseResult });
const note = (id, status = '<status>completed</status>') => `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>x</tool-use-id>\n${status}\n</task-notification>`;
let n = 0;
function chat(...lines) {
  const file = path.join(dir, `${++n}.jsonl`), text = (l) => l.map((x) => JSON.stringify(x) + '\n').join('');
  fs.writeFileSync(file, text(lines));
  return { file, add: (...l) => fs.appendFileSync(file, text(l)), raw: (s) => fs.appendFileSync(file, s), now: (min = 10, since = 0) => transcriptBackground(file, T0 + since * 60e3, T0 + min * 60e3) };
}

test('a command and an agent run until their end is noted', async () => {
  const c = chat(result('toolu_a', 1, { backgroundTaskId: 'b1' }), result('toolu_b', 2, { isAsync: true, status: 'async_launched', agentId: 'a1' }));
  assert.deepEqual(await c.now(), ['toolu_a', 'toolu_b']);
  c.add({ type: 'queue-operation', operation: 'enqueue', timestamp: ts(3), content: note('b1') });
  assert.deepEqual(await c.now(), ['toolu_b']);
  c.add({ type: 'user', timestamp: ts(4), message: { role: 'user', content: note('a1', '<status>failed</status>') } });
  assert.deepEqual(await c.now(), []);
});
test('stopped by Claude', async () => {
  const c = chat(result('toolu_a', 1, { backgroundTaskId: 'b1' }), result('toolu_s', 2, { message: 'Successfully stopped task: b1', task_id: 'b1', task_type: 'local_bash' }));
  assert.deepEqual(await c.now(), []);
});
test('what an earlier process started is gone', async () => {
  const c = chat(result('toolu_a', 1, { backgroundTaskId: 'b1' }), result('toolu_b', 6, { backgroundTaskId: 'b2' }));
  assert.deepEqual(await c.now(10, 5), ['toolu_b']);
});
test('a watch: news is not its end, its time limit is', async () => {
  const c = chat(result('toolu_m', 1, { taskId: 'm1', timeoutMs: 300000, persistent: false }), result('toolu_p', 1, { taskId: 'm2', timeoutMs: 300000, persistent: true }));
  c.add({ type: 'user', timestamp: ts(2), message: { role: 'user', content: note('m1', '<event>line</event>') } });
  assert.deepEqual(await c.now(3), ['toolu_m', 'toolu_p']);
  assert.deepEqual(await c.now(7), ['toolu_p']);
});
test('an end note quoted in a tool\'s output does not count', async () => {
  const c = chat(result('toolu_a', 1, { backgroundTaskId: 'b1' }), result('toolu_c', 2, { stdout: note('b1') }, note('b1')));
  assert.deepEqual(await c.now(), ['toolu_a']);
});
test('a half-written line is read once it is whole; a rewritten file from the start', async () => {
  const c = chat(result('toolu_é', 1, { backgroundTaskId: 'b1' })), end = JSON.stringify({ type: 'queue-operation', content: note('b1') }) + '\n';
  assert.equal((await c.now()).length, 1);
  c.raw(end.slice(0, 40)); assert.equal((await c.now()).length, 1);
  c.raw(end.slice(40)); assert.equal((await c.now()).length, 0);
  fs.writeFileSync(c.file, JSON.stringify(result('t2', 1, { backgroundTaskId: 'b1' })) + '\n');
  assert.deepEqual(await c.now(), ['t2']);
});
test('no transcript: unknown', async () => assert.equal(await transcriptBackground(path.join(dir, 'none.jsonl')), null));

test('restarting the desktop app waits for busy chats, then for background work unless told not to', () => {
  const idle = { entrypoint: 'claude-desktop', status: 'idle', bg: [] }, work = { ...idle, bg: ['t'] }, busy = { ...idle, status: 'busy' }, ours = { entrypoint: 'sdk-cli', status: 'busy', bg: ['t'] };
  assert.equal(holdsRefresh([idle, ours]).held.length, 0);
  assert.deepEqual(holdsRefresh([idle, work, ours]).held, [work]);
  assert.deepEqual(holdsRefresh([work, busy]).held, [busy]);
  assert.equal(holdsRefresh([work], true).held.length, 0);
  assert.deepEqual(holdsRefresh([work, busy], true).held, [busy]);
});
