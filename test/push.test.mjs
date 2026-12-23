// When the phone is told "Claude finished a task": only for a chat with a new reply to read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PushService } from '../lib/push.mjs';

const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const replies = new Map(), sent = []; // chat -> when Claude last replied
  const p = new PushService({ dataDir: dir, describe: () => ({ title: 'A chat' }), replyAt: (sid) => (replies.has(sid) ? replies.get(sid) : undefined) });
  p.devices = [{ id: 'phone', settings: {} }];
  p.deliver = async (d, x) => { if (x.type === 'show') sent.push(`${x.kind}:${x.sessionId}`); return { ok: true }; };
  const look = (o) => p.tick(new Map(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? { status: v } : v])));
  return { p, replies, sent, look };
}

test('short runs that are not chats never notify (usage checks, other tools)', (t) => {
  const { sent, look, p } = setup(t);
  look({});
  for (let k = 0; k < 5; k++) { look({ [`run${k}`]: 'busy' }); look({}); look({}); }
  look({ odd: { status: 'waiting', waiting_for: 'approve Bash: ls' } }); look({});
  for (const k of p.stopped.keys()) p.stopped.set(k, Date.now() - 60e3);
  look({});
  assert.deepEqual(sent, []);
  assert.equal(p.stopped.size, 0);
});

test('a chat that finishes with a new reply notifies once', (t) => {
  const { sent, look, replies } = setup(t);
  replies.set('a', ago(300));
  look({ a: 'idle' }); look({ a: 'busy' });
  replies.set('a', ago(1));
  look({ a: 'idle' }); look({ a: 'idle' }); look({ a: 'idle' });
  assert.deepEqual(sent, ['idle:a']);
});

test('busy and idle again without a new reply says nothing', (t) => {
  const { sent, look, replies } = setup(t);
  replies.set('a', ago(120));
  look({ a: 'idle' });
  for (let k = 0; k < 4; k++) { look({ a: 'busy' }); look({ a: 'idle' }); }
  look({ a: 'busy' }); look({});
  assert.deepEqual(sent, []);
});

test('the last reply may arrive a little after the chat stops', (t) => {
  const { sent, look, replies } = setup(t);
  replies.set('a', ago(300));
  look({ a: 'idle' }); look({ a: 'busy' }); look({ a: 'idle' });
  assert.deepEqual(sent, []);
  replies.set('a', ago(2)); look({ a: 'idle' });
  assert.deepEqual(sent, ['idle:a']);
});

test('a new chat whose transcript arrives after it ended still notifies', (t) => {
  const { sent, look, replies } = setup(t);
  look({}); look({ n: 'busy' }); look({});
  replies.set('n', ago(3)); look({});
  assert.deepEqual(sent, ['idle:n']);
});

test('an old reply is not news', (t) => {
  const { sent, look, replies } = setup(t);
  look({}); look({ a: 'busy' });
  replies.set('a', ago(3600)); look({});
  assert.deepEqual(sent, []);
});

test('questions and permissions in real chats still come through', (t) => {
  const { sent, look, replies } = setup(t);
  replies.set('a', ago(60)); replies.set('b', null);
  look({ a: 'busy', b: 'busy' });
  look({ a: { status: 'waiting', waiting_for: 'approve Bash: npm test' }, b: { status: 'busy', asking: { id: 'q1', text: 'Which one?' } } });
  assert.deepEqual(sent.sort(), ['permission:a', 'question:b']);
});

test('one that waits before its transcript is here is announced once it is', (t) => {
  const { sent, look, replies } = setup(t);
  const w = { status: 'waiting', waiting_for: 'approve Bash: npm test' };
  look({}); look({ n: 'busy' }); look({ n: w });
  assert.deepEqual(sent, []);
  replies.set('n', null); look({ n: w }); look({ n: w });
  assert.deepEqual(sent, ['permission:n']);
});

test('a reply run from ChatLens is announced once, not again by the live status', (t) => {
  const { sent, look, replies, p } = setup(t);
  replies.set('a', ago(300));
  look({ a: 'idle' }); look({ a: 'busy' });
  replies.set('a', ago(1)); p.turnEnded('a');
  look({}); look({ a: 'busy' }); look({});
  assert.deepEqual(sent, ['idle:a']);
});
