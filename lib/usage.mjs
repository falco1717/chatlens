// Plan limits as Claude Code's /usage prints them (what the desktop app shows), one per line:
//   Current session: 50% used · 4h 5m of 5h · resets Dec 31, 2:30pm (America/Los_Angeles)
//   Current week (all models): 12% used · day 5 of 7 · resets Jan 2, 2027, 5pm (America/Los_Angeles)
//   Current week (Fable): 13% used · resets Jan 2, 2027, 5pm (America/Los_Angeles)
// Only the name, the percentage and "resets ..." are relied on: what stands between them changes between versions.
const LINE = /^\s*Current (session|week)(?: \(([^)]+)\))?:\s*(\d+(?:\.\d+)?)% used\b(.*)$/gim;

/** { five_hour, seven_day, extra: [{ name, ... }] } (extra: limits of single models), or null when nothing could be read. */
export function parseUsageText(text) {
  let five = null, week = null;
  const extra = [];
  for (const [, kind, name, used, rest] of String(text || '').matchAll(LINE)) {
    const resets = /\bresets (?:at |on )?([^·]+?)(?: \([^)]*\))?\s*(?:·|$)/i.exec(rest);
    const x = { utilization: Number(used) / 100, resetsLabel: resets ? resets[1].trim() : '' };
    if (/session/i.test(kind)) five ||= x;
    else if (!name || /^all models$/i.test(name)) week ||= x;
    else if (!extra.some((e) => e.name === name)) extra.push({ name, ...x });
  }
  if (!five && !week && !extra.length) return null;
  const at = new Date().toISOString();
  return { five_hour: five, seven_day: week, extra, extraAt: at, at, live: true };
}

/** The single-model limits of the last /usage, for numbers that come without them: a day at most, then they'd mislead. */
export const freshExtra = (usage, now = Date.now()) => (usage?.extraAt && now - new Date(usage.extraAt) < 24 * 3600e3 ? usage.extra || [] : []);
