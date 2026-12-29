// One chat open in two processes: which one counts, and when the desktop app's copy is out of date.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickLive, liveOf, desktopBehind } from '../lib/live.mjs';

const T0 = Date.UTC(2026, 0, 2), at = (min) => new Date(T0 + min * 60e3).toISOString();
const desk = (status, min) => ({ sessionId: 's', entrypoint: 'claude-desktop', status, statusUpdatedAt: T0 + min * 60e3 });
const cli = (status, min) => ({ sessionId: 's', entrypoint: 'sdk-cli', status, statusUpdatedAt: T0 + min * 60e3 });
const both = (a, b, check) => { check(liveOf([a, b], 's')); check(liveOf([b, a], 's')); }; // the order they are listed in must not matter

test('the working process counts, not the idle desktop copy', () => {
  both(desk('idle', 5), cli('busy', 1), (l) => { assert.equal(l.status, 'busy'); assert.equal(l.entrypoint, 'sdk-cli'); });
  both(desk('idle', 5), cli('waiting', 1), (l) => assert.equal(l.status, 'waiting'));
  both(desk('waiting', 1), cli('busy', 5), (l) => assert.equal(l.status, 'waiting'));
  both(desk('idle', 1), cli('idle', 5), (l) => assert.equal(l.entrypoint, 'claude-desktop'));
});
test('one entry per chat', () => {
  const m = pickLive([desk('idle', 1), cli('busy', 2), { ...cli('idle', 3), sessionId: 'other' }]);
  assert.equal(m.size, 2); assert.equal(m.get('other').status, 'idle');
  assert.equal(pickLive(undefined).size, 0);
});
test('opened in the desktop app during a reply: behind, and still behind afterwards', () => {
  both(desk('idle', 5), cli('busy', 1), (l) => assert.deepEqual(desktopBehind(l, at(4)), { since: T0 + 5 * 60e3, busy: true }));
  assert.deepEqual(desktopBehind(liveOf([desk('idle', 5)], 's'), at(9)), { since: T0 + 5 * 60e3, busy: false });
  both(desk('idle', 5), cli('idle', 9), (l) => assert.equal(desktopBehind(l, at(9))?.busy, false));
});
test('not behind: opened after the last message, ran the last turn itself, working, or not open', () => {
  assert.equal(desktopBehind(liveOf([desk('idle', 9)], 's'), at(4)), null);
  assert.equal(desktopBehind(liveOf([desk('idle', 9)], 's'), new Date(T0 + 9 * 60e3 + 1500).toISOString()), null); // written a moment after
  assert.equal(desktopBehind(liveOf([desk('busy', 5)], 's'), at(9)), null);
  assert.equal(desktopBehind(liveOf([cli('idle', 5)], 's'), at(9)), null);
  assert.equal(desktopBehind(undefined, at(9)), null);
  assert.equal(desktopBehind(liveOf([{ ...desk('idle', 5), statusUpdatedAt: undefined }], 's'), at(9)), null);
});
test('background work here: that process counts, and the desktop copy is to be left alone', () => {
  const bg = { ...cli('idle', 1), bg: ['toolu_1'] };
  both(desk('idle', 5), bg, (l) => { assert.equal(l.entrypoint, 'sdk-cli'); assert.deepEqual(desktopBehind(l, at(4)), { since: T0 + 5 * 60e3, busy: false, work: true }); });
  both(desk('busy', 5), bg, (l) => assert.equal(l.entrypoint, 'claude-desktop'));
  both(desk('idle', 5), { ...bg, bg: [] }, (l) => assert.equal(desktopBehind(l, at(4)), null)); // the work ended
});
test('an agent that lists our background work on both entries: it is still ours', () => {
  const bg = ['toolu_1'];
  both({ ...desk('idle', 5), bg }, { ...cli('idle', 1), bg }, (l) => { assert.equal(l.entrypoint, 'sdk-cli'); assert.equal(l.desktopWork, undefined); assert.equal(desktopBehind(l, at(4)).work, true); });
});
test('background work in the desktop app: named, not mistaken for ours', () => {
  const d = { ...desk('idle', 5), bg: ['toolu_2'] };
  assert.deepEqual(liveOf([d], 's').desktopWork, ['toolu_2']);
  assert.equal(desktopBehind(liveOf([d], 's'), at(4)), null);
  both(d, cli('busy', 1), (l) => { assert.equal(l.status, 'busy'); assert.deepEqual(l.desktopWork, ['toolu_2']); });
  assert.equal(liveOf([{ ...desk('idle', 5), bg: [] }], 's').desktopWork, undefined);
});
