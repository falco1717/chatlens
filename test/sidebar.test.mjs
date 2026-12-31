// The sidebar's status per chat: when a "waiting for you" note from the desktop app still counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decorateRows } from '../lib/sidebar.mjs';

const T = (m) => new Date(Date.UTC(2026, 0, 2, 0, m)).toISOString();
const say = (role, uuid, m, text) => ({ role, uuid, ts: T(m), text, tools: [] });
function rowOf(messages, desktop, completed = {}) {
  const s = { id: 's', updated: messages.at(-1).ts, messages, desktop };
  const items = [{ session_id: 's', title: 't', updated: s.updated }];
  decorateRows(items, { state: { s: { since: T(0), pins: {}, archived: {}, unread: {}, seen: { s: s.updated }, completed, hidden: {}, titles: {}, sections: [], assign: {}, nest: {} } }, sessions: new Map([['s', s]]), live: [], facts: () => null });
  return items[0].row;
}
// The app names the reply by an id this index doesn't have (a reply's parts are read as one message).
const note = { lastActivityAt: Date.parse(T(2)), pts: { cat: 'blocked', needs: 'Shall I go on?', of: 'text-part' } };
const first = [say('user', 'u1', 1, 'do it'), say('assistant', 'thinking-part', 2, 'Shall I go on?')];

test('a question from the last turn is waiting for you', () => {
  const r = rowOf(first, note);
  assert.equal(r.state, 'awaiting'); assert.equal(r.text, 'Shall I go on?');
});
test('answered from ChatLens or a terminal: no longer waiting', () => {
  assert.equal(rowOf([...first, say('user', 'u2', 9, 'yes'), say('assistant', 'a2', 10, 'Done.')], note).state, 'idle');
});
test('marked as completed: opening the chat in the desktop app does not bring it back, a new question does', () => {
  const done = { s: T(5) }, opened = { ...note, lastActivityAt: Date.parse(T(30)) };
  assert.equal(rowOf(first, opened).state, 'awaiting');
  assert.equal(rowOf(first, opened, done).state, 'idle');
  const more = [...first, say('user', 'u2', 9, 'yes'), say('assistant', 'a2', 10, 'And this one?')];
  assert.equal(rowOf(more, { lastActivityAt: Date.parse(T(10)), pts: { cat: 'blocked', needs: 'And this one?', of: 'a2' } }, done).state, 'awaiting');
});
