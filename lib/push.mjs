// Phone and app notifications: Web Push to every device that turned them on in Settings, decided
// here on the server so they arrive with ChatLens closed. The same moments the page notifies about:
// a reply finished (or failed), Claude asked a question or has a plan to review, or needs your OK.
// Nothing is sent for a chat that a page has on screen and focused right now.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadVapidKeys, sendPush, unb64u } from './webpush.mjs';

export const PUSH_KINDS = ['permission', 'question', 'idle'];
const DEFAULTS = { permission: 'banner', question: 'banner', idle: 'banner' };
const VIEW_MS = 30e3; // a page's "I'm looking at this chat" lasts this long without a new heartbeat
const AGAIN_MS = 60e3; // the same event isn't announced twice within this
const MAX_DEVICES = 30;
const SETTLE_MS = 20e3; // how long a chat that just stopped may take to get its last reply here from the PC
const FRESH_MS = 15 * 60e3; // a reply older than this isn't news

const deviceId = (endpoint) => crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 16);
const clean = (s, n) => String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// "Allow Claude to run npm test?", in the desktop app's words (as the page says it).
const PERM_VERB = { Bash: 'run', PowerShell: 'run', Read: 'read', Write: 'write', Edit: 'edit', NotebookEdit: 'edit', Glob: 'search', Grep: 'search', Task: 'run task', WebFetch: 'fetch', WebSearch: 'search' };
const toolName = (n) => (n.startsWith('mcp__') ? n.split('__').slice(2).join(' ').replace(/_/g, ' ') : n);
export function permissionText(tool, input = {}, what = '') {
  if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = {}; } }
  input ||= {};
  const detail = clean(what || input.command || input.file_path || input.path || input.pattern || input.url || input.query || input.description || '', 160);
  if (PERM_VERB[tool]) return `Allow Claude to ${PERM_VERB[tool]}${detail ? ' ' + detail : ''}?`;
  return `Allow Claude to use ${tool ? toolName(tool) : 'a tool'}${detail ? ': ' + detail : ''}?`;
}
const firstQuestion = (input) => { try { return clean((typeof input === 'string' ? JSON.parse(input) : input)?.questions?.[0]?.question, 200); } catch { return ''; } };

function validSubscription(sub) {
  let u;
  try { u = new URL(String(sub?.endpoint || '')); } catch { return null; }
  // Push services are HTTPS; plain http only to this machine (a local test push service).
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname))) || u.href.length > 2000) return null;
  const p256dh = String(sub.keys?.p256dh || ''), auth = String(sub.keys?.auth || '');
  if (unb64u(p256dh).length !== 65 || unb64u(auth).length < 16) return null;
  return { endpoint: u.href, keys: { p256dh, auth } };
}
function cleanSettings(s, base = DEFAULTS) {
  const out = { ...base };
  for (const k of PUSH_KINDS) if (s?.[k] === 'off' || s?.[k] === 'banner') out[k] = s[k];
  return out;
}

export class PushService {
  // describe(sid) -> { title, project }: how the notification names the chat.
  // replyAt(sid) -> when Claude last replied there (null: not yet), or undefined when it isn't a chat ChatLens has.
  constructor({ dataDir, subject, describe, replyAt }) {
    this.file = path.join(dataDir, 'push-devices.json');
    this.keys = loadVapidKeys(path.join(dataDir, 'push-vapid.json'));
    this.subject = /^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject || '') ? subject : 'mailto:admin@localhost';
    this.describe = describe || (() => ({}));
    this.replyAt = replyAt || (() => undefined);
    try { this.devices = JSON.parse(fs.readFileSync(this.file, 'utf8')).devices || []; } catch { this.devices = []; }
    this.viewers = new Map(); // page -> { chat, active, device, at }
    this.open = new Map(); // device id -> Map(chat -> kind): notifications we sent that are still showing
    this.sent = new Map(); // `${kind}:${key}` -> when
    this.prev = null; // the live status at the last look
    this.endedOnQuestion = new Map(); // chat -> when a reply from here ended on a question
    this.stopped = new Map(); // chat -> when it stopped working (until its reply is here, or it turns out there is none)
    this.told = new Map(); // chat -> the reply (its time) already announced, or there before we looked
  }
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ devices: this.devices }, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  publicDevice(d) { return { id: d.id, label: d.label, created: d.created, settings: d.settings, last_ok: d.lastOk || null, last_error: d.lastError || null }; }
  list() { return this.devices.map((d) => this.publicDevice(d)); }
  find(b) { const id = b?.device || b?.id || (b?.endpoint ? deviceId(b.endpoint) : null); return id ? this.devices.find((d) => d.id === id) : null; }

  subscribe(b) {
    const sub = validSubscription(b?.subscription);
    if (!sub) throw Object.assign(new Error('That is not a push subscription this server can use.'), { status: 400 });
    const id = deviceId(sub.endpoint);
    let d = this.devices.find((x) => x.id === id);
    if (d) Object.assign(d, sub, { label: clean(b.label, 60) || d.label, settings: cleanSettings(b.settings, d.settings) });
    else {
      if (this.devices.length >= MAX_DEVICES) throw Object.assign(new Error(`Up to ${MAX_DEVICES} devices can get notifications. Remove one first.`), { status: 409 });
      d = { id, ...sub, label: clean(b.label, 60) || 'A device', settings: cleanSettings(b.settings), created: new Date().toISOString() };
      this.devices.push(d);
    }
    this.save();
    return this.publicDevice(d);
  }
  remove(b) {
    const d = this.find(b);
    if (!d) return false;
    this.devices = this.devices.filter((x) => x !== d);
    this.open.delete(d.id);
    this.save();
    return true;
  }
  setSettings(id, settings) {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return null;
    d.settings = cleanSettings(settings, d.settings);
    this.save();
    return this.publicDevice(d);
  }

  async deliver(d, payload, opts) {
    try {
      const r = await sendPush(d, payload, { keys: this.keys, subject: this.subject, ...opts });
      if (r.gone) { this.devices = this.devices.filter((x) => x !== d); this.open.delete(d.id); this.save(); return { ok: false, gone: true, status: r.status }; }
      if (r.ok) { d.lastOk = new Date().toISOString(); d.lastError = null; } else d.lastError = `${r.status} ${r.text}`.trim().slice(0, 200);
      return { ok: r.ok, status: r.status, error: r.ok ? undefined : d.lastError };
    } catch (e) {
      d.lastError = String(e.message || e).slice(0, 200);
      return { ok: false, error: d.lastError };
    }
  }
  test(b) {
    const d = this.find(b);
    if (!d) return Promise.resolve({ ok: false, missing: true });
    return this.deliver(d, { type: 'show', title: 'ChatLens', body: 'Notifications are working on this device.', tag: 'chatlens-test', kind: 'test', renotify: true }, { urgency: 'high', ttl: 600 });
  }

  // ---------- who is looking at what ----------
  heartbeat(b) {
    const page = clean(b?.page, 40);
    if (!page) return;
    const v = { chat: typeof b.chat === 'string' && /^[\w-]{1,80}$/.test(b.chat) ? b.chat : null, active: b.active === true, device: this.find(b)?.id || null, at: Date.now() };
    if (b.gone === true) this.viewers.delete(page); else this.viewers.set(page, v);
    for (const [k, x] of this.viewers) if (Date.now() - x.at > VIEW_MS * 4) this.viewers.delete(k);
    // Looking at a chat clears its notifications on your other devices (this one closes its own).
    if (v.active && v.chat && b.gone !== true) this.closeChat(v.chat, { except: v.device });
  }
  viewing(sid) { for (const v of this.viewers.values()) if (v.active && v.chat === sid && Date.now() - v.at < VIEW_MS) return true; return false; }
  dismissed(b) {
    const d = this.find(b);
    if (d && typeof b.session_id === 'string') this.open.get(d.id)?.delete(b.session_id);
  }

  // ---------- sending ----------
  notify(kind, sid, body, key = sid) {
    if (!sid || !this.devices.length || this.viewing(sid)) return;
    const k = `${kind}:${key}`;
    if (Date.now() - (this.sent.get(k) || 0) < AGAIN_MS) return;
    this.sent.set(k, Date.now());
    for (const [x, at] of this.sent) if (Date.now() - at > AGAIN_MS * 10) this.sent.delete(x);
    const who = this.describe(sid) || {};
    // Like the app: the chat's title (a permission request: "<project> · <chat title>").
    const title = (kind === 'permission' ? [who.project, who.title].filter(Boolean).join(' · ') : who.title) || 'Claude Code';
    // One notification per chat (a newer one replaces it); ones that need you alert again when they do.
    const payload = { type: 'show', title: clean(title, 120), body: clean(body, 300), tag: `chat-${sid}`, sessionId: sid, kind, renotify: kind !== 'idle' };
    for (const d of this.devices) {
      if (d.settings?.[kind] === 'off') continue;
      this.deliver(d, payload, { urgency: 'high', ttl: 4 * 3600, topic: sid.replace(/-/g, '') }).then((r) => {
        if (!r.ok) return;
        if (!this.open.has(d.id)) this.open.set(d.id, new Map());
        this.open.get(d.id).set(sid, kind);
      });
    }
  }
  // Close a chat's notification wherever one we sent is still showing (needsOnly: only a question or permission).
  closeChat(sid, { needsOnly = false, except = null } = {}) {
    for (const d of this.devices) {
      const kind = this.open.get(d.id)?.get(sid);
      if (!kind || d.id === except || (needsOnly && kind === 'idle')) continue;
      this.open.get(d.id).delete(sid);
      this.deliver(d, { type: 'close', sessionId: sid, tag: `chat-${sid}` }, { urgency: 'normal', ttl: 3600, topic: sid.replace(/-/g, '') });
    }
  }

  // ---------- the moments ----------
  // A card in a reply run from ChatLens: a permission, Claude's questions, or a plan.
  prompt(sid, q) {
    if (q.kind === 'permission') return this.notify('permission', sid, permissionText(q.tool, q.input, q.description), q.id);
    this.notify('question', sid, q.kind === 'plan' ? 'Claude has a plan for you to review' : firstQuestion(q.input) || 'Claude is asking you a question', q.id);
  }
  promptClosed(sid) { this.closeChat(sid, { needsOnly: true }); }
  // A reply run from ChatLens ended (not stopped, not handed to the desktop app).
  turnEnded(sid, { error, ask } = {}) {
    this.told.set(sid, this.replyAt(sid) || null);
    if (ask) { this.endedOnQuestion.set(sid, Date.now()); return this.notify('question', sid, firstQuestion(ask.input) || 'Claude is asking you a question', ask.id); }
    this.notify('idle', sid, error ? `Claude hit an error: ${clean(error, 180)}` : 'Claude finished a task');
  }
  // Claude Code says what an open prompt waits for, e.g. "approve Bash: npm test" or "input needed".
  waiting(sid, what) {
    if (/^approve ExitPlanMode\b/.test(what || '')) return this.notify('question', sid, 'Claude has a plan for you to review', what);
    const m = /^approve ([A-Z]\w*|mcp__\S+?)(?::\s*([\s\S]*))?$/.exec(what || '');
    if (m) return this.notify('permission', sid, permissionText(m[1], {}, m[2]), what);
    if (/^approve /.test(what || '')) return this.notify('permission', sid, `Claude is waiting for you to ${what}.`, what);
    this.notify('question', sid, 'Claude needs your input', what || 'waiting');
  }
  // The live status of running chats (polled): a chat that was working and now isn't has finished;
  // a new question or prompt needs you; one that no longer waits was answered.
  // Claude Code also runs for a second or two without being a chat (ChatLens reading your usage or the model
  // list, other tools' background work): those have no transcript, so nothing is ever said about them.
  tick(live) {
    const prev = this.prev, isChat = (sid) => this.replyAt(sid) !== undefined;
    // One that waits before its transcript is here is looked at again once it is.
    this.prev = new Map([...live].filter(([sid, l]) => l.status === 'busy' || isChat(sid)));
    for (const [sid, l] of live) if (l.status === 'idle' && !this.stopped.has(sid) && (!prev || !prev.has(sid))) this.told.set(sid, this.replyAt(sid) || null);
    if (!prev) return; // first look: nothing has changed yet
    for (const [sid, l] of live) {
      if (!isChat(sid)) continue;
      const was = prev.get(sid);
      if (l.asking && l.asking.id !== was?.asking?.id) this.notify('question', sid, l.asking.text || 'Claude is asking you a question', l.asking.id);
      if (l.status === 'waiting' && (was?.status !== 'waiting' || was.waiting_for !== l.waiting_for)) this.waiting(sid, l.waiting_for);
      if (!l.asking && l.status !== 'waiting' && (was?.asking || was?.status === 'waiting')) this.closeChat(sid, { needsOnly: true });
    }
    for (const [sid, was] of prev) {
      const l = live.get(sid);
      if (!(was.status === 'busy' || was.status === 'waiting') || (l && l.status !== 'idle') || l?.asking) continue;
      // It stopped on an open question (or a reply from here just ended on one): that was the announcement.
      if (was.asking || Date.now() - (this.endedOnQuestion.get(sid) || 0) < AGAIN_MS) continue;
      this.stopped.set(sid, Date.now());
    }
    // Finished means there is a new reply to read, not just that something stopped.
    for (const [sid, at] of this.stopped) {
      const l = live.get(sid);
      if (l && l.status !== 'idle') { this.stopped.delete(sid); continue; } // working again: the next stop counts
      const reply = this.replyAt(sid);
      if (reply && reply !== this.told.get(sid) && Date.now() - Date.parse(reply) < FRESH_MS) {
        this.told.set(sid, reply); this.stopped.delete(sid);
        this.notify('idle', sid, 'Claude finished a task');
      } else if (Date.now() - at > SETTLE_MS) this.stopped.delete(sid);
    }
  }
}

// ---------- routes: /api/push/* ----------
export async function handlePush(req, res, p, { push, json, readBody }) {
  const post = req.method === 'POST';
  if (p === '/api/push/key') return json(res, 200, { key: push.keys.publicKey });
  if (p === '/api/push/devices' && req.method === 'GET') return json(res, 200, { key: push.keys.publicKey, devices: push.list() });
  if (p === '/api/push/subscribe' && post) {
    try { return json(res, 200, push.subscribe(await readBody(req))); } catch (e) { return json(res, e.status || 400, { error: e.message }); }
  }
  if (p === '/api/push/unsubscribe' && post) return json(res, 200, { ok: push.remove(await readBody(req)) });
  if (p === '/api/push/test' && post) {
    const r = await push.test(await readBody(req));
    if (r.missing) return json(res, 404, { error: 'This device is not signed up for notifications. Turn them on first.' });
    return json(res, r.ok ? 200 : 502, r.ok ? { ok: true } : { error: r.gone ? 'The push service says this device is no longer signed up. Turn notifications on again.' : `The push service did not take it: ${r.error || r.status}` });
  }
  if (p === '/api/push/seen' && post) { push.heartbeat(await readBody(req)); return json(res, 200, { ok: true }); }
  if (p === '/api/push/dismissed' && post) { push.dismissed(await readBody(req)); return json(res, 200, { ok: true }); }
  const m = p.match(/^\/api\/push\/devices\/([0-9a-f]{16})$/);
  if (m && req.method === 'PUT') {
    const d = push.setSettings(m[1], (await readBody(req)).settings);
    return d ? json(res, 200, d) : json(res, 404, { error: 'not found' });
  }
  if (m && req.method === 'DELETE') return push.remove({ device: m[1] }) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'not found' });
  return json(res, 404, { error: 'unknown endpoint' });
}
