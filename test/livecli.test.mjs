// The desktop app opens a chat ChatLens has a process for: when that process makes way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { LiveCli, sweepForDesktop } from '../lib/livecli.mjs';

let n = 0;
function open() {
  const stream = () => Object.assign(new EventEmitter(), { setEncoding() {}, writable: true, write() {}, end() {} });
  const proc = Object.assign(new EventEmitter(), { pid: 0, stdin: stream(), stdout: stream(), stderr: stream() });
  const id = 'chat-' + ++n, l = new LiveCli({ sessionId: id, proc, key: 'k' });
  l.stops = []; l.stop = async (why) => { l.stops.push(why); };
  const out = (o) => proc.stdout.emit('data', JSON.stringify(o) + '\n');
  const sweep = (status, now) => sweepForDesktop(status ? [{ sessionId: id, entrypoint: 'claude-desktop', status }] : [], now);
  return { l, out, sweep, end: () => proc.emit('close', 0) };
}
const started = { type: 'system', subtype: 'task_started', is_backgrounded: true, task_id: 't1', tool_use_id: 'toolu_1' };
const over = { type: 'system', subtype: 'background_tasks_changed', tasks: [] };

test('nothing running: ours stops, as before', () => {
  const c = open(); c.sweep(null, 0); assert.equal(c.l.stops.length, 0);
  c.sweep('idle', 0); assert.equal(c.l.stops.length, 1); c.end();
});
test('background work keeps it open, through Claude\'s own answer to it', () => {
  const c = open(); c.out(started);
  for (const t of [0, 60e3, 600e3]) c.sweep('idle', t);
  c.out(over); c.sweep('idle', 601e3); // Claude is about to answer the task's note
  c.out({ type: 'system', subtype: 'init' }); c.sweep('idle', 602e3);
  assert.deepEqual(c.l.stops, []); assert.equal(c.l.ended, false);
  c.out({ type: 'result', num_turns: 1, duration_api_ms: 5 });
  assert.equal(c.l.ended, true, 'closes by itself when the work is done'); c.end();
});
test('going on with the chat in the desktop app: ours makes way, but not for a moment\'s busy', () => {
  const c = open(); c.out(started);
  c.sweep('busy', 1000); c.sweep('idle', 3000); c.sweep('busy', 20e3); c.sweep('busy', 25e3);
  assert.equal(c.l.stops.length, 0);
  c.sweep('busy', 31e3); assert.equal(c.l.stops.length, 1); c.end();
});
