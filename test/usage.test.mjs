import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUsageText, freshExtra } from '../lib/usage.mjs';

const read = (t) => { const { five_hour: f, seven_day: w, extra } = parseUsageText(t); return [f, w, ...extra].map((x) => x && [x.name || '', x.utilization, x.resetsLabel]); };
test('plan limits, as Claude Code 2.1.358 words them', () => {
  assert.deepEqual(read(`You are currently using your subscription to power your Claude Code usage

Current session: 50% used · 4h 5m of 5h · resets Dec 31, 2:30pm (America/Los_Angeles)
Current week (all models): 12% used · day 5 of 7 · resets Jan 2, 2027, 5pm (America/Los_Angeles)
Current week (Fable): 13% used · resets Jan 2, 2027, 5pm (America/Los_Angeles)

What's contributing to your usage?
  88%  Start fresh when you switch tasks · run /clear`), [['', 0.5, 'Dec 31, 2:30pm'], ['', 0.12, 'Jan 2, 2027, 5pm'], ['Fable', 0.13, 'Jan 2, 2027, 5pm']]);
});
test('and as older versions did', () => {
  assert.deepEqual(read('Current session: 7% used · resets Dec 22, 2pm (UTC)\nCurrent week (all models): 3% used · resets Dec 26, 5pm (UTC)\nCurrent week (Fable): 0% used · resets Dec 26, 5pm (UTC)'),
    [['', 0.07, 'Dec 22, 2pm'], ['', 0.03, 'Dec 26, 5pm'], ['Fable', 0, 'Dec 26, 5pm']]);
});
test('one line worded in a new way does not lose the others', () => {
  assert.deepEqual(read('Current session: about half\nCurrent week (Fable): 13% used'), [null, null, ['Fable', 0.13, '']]);
  assert.equal(parseUsageText('You are using an API key.'), null);
});
test('old single-model limits are not kept', () => {
  const u = { extra: [{ name: 'Fable' }], extraAt: '2026-01-01T00:00:00Z' };
  assert.equal(freshExtra(u, Date.parse('2026-01-01T10:00:00Z')).length, 1);
  assert.equal(freshExtra(u, Date.parse('2026-01-03T00:00:00Z')).length, 0);
  assert.equal(freshExtra({ extra: [{ name: 'Fable' }] }).length, 0);
});
