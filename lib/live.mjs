// A chat can be open in more than one Claude process on its PC: most often ChatLens's own one,
// replying, and the desktop app's, which opened the chat and sits idle. Which of them to go by,
// and whether the desktop app's copy has fallen behind (it reads a chat once, when it opens it).
// Between replies with background work running in ChatLens's process (bg: its tool calls).
const working = (l) => !!l.bg?.length;
const RANK = { waiting: 2, busy: 1 };
const rank = (l) => RANK[l.status] || (working(l) ? 0.5 : 0);
const isDesktop = (l) => l.entrypoint === 'claude-desktop';
const newer = (a, b) => (Number(b.statusUpdatedAt) || 0) > (Number(a.statusUpdatedAt) || 0);
// The one that is doing something; between two idle ones the desktop app's (a message can go into it).
const better = (a, b) => rank(b) - rank(a) || isDesktop(b) - isDesktop(a) || (newer(a, b) ? 1 : -1);

/** One entry per chat: Map sessionId -> the process to go by, with `desktopIdle` = the desktop app's idle one, if any. */
export function pickLive(sessions) {
  const by = new Map();
  for (const l of sessions || []) {
    const cur = by.get(l.sessionId);
    const best = !cur || better(cur, l) > 0 ? l : cur;
    const idle = [cur?.desktopIdle, isDesktop(l) && rank(l) === 0 ? l : null].filter(Boolean).sort((a, b) => (newer(a, b) ? 1 : -1))[0];
    const { desktopIdle, ...rest } = best;
    by.set(l.sessionId, idle ? { ...rest, desktopIdle: { statusUpdatedAt: idle.statusUpdatedAt || null } } : rest);
  }
  return by;
}
export const liveOf = (sessions, id) => pickLive((sessions || []).filter((l) => l.sessionId === id)).get(id);

/**
 * Has the desktop app's idle copy missed something? null, or { since: ms, busy, work }.
 * It has when another process is at work in the chat, or when the transcript (lastAt: its newest
 * message) went on after the copy last loaded the chat or finished a turn of its own. With work,
 * background work is running here: the copy won't see how it ends, and a message there would stop it.
 */
const SLACK_MS = 5000; // the two times come from different writers
export function desktopBehind(l, lastAt) {
  const since = Number(l?.desktopIdle?.statusUpdatedAt) || 0;
  if (!since) return null;
  const busy = rank(l) >= 1, work = !busy && working(l);
  if (work) return { since, busy, work };
  return busy || (Date.parse(lastAt || '') || 0) > since + SLACK_MS ? { since, busy } : null;
}
