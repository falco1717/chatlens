// Pictures Claude made on the PC and names in a reply ("I saved chart.png in C:\work\out"): ChatLens
// asks the chat's PC which of them are there and shows them under the reply. Nothing is uploaded
// anywhere else; the server keeps the ones you looked at, so they also open while the PC is off.
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { hasFfmpeg } from './video.mjs';

export const MAX_PICS = 24;                 // per reply
export const PART = 6 * 1024 * 1024;        // one read from the PC (an agent's event carries at most 16 MB, base64)
export const MAX_PIC = 40 * 1024 * 1024;
const KEEP = 500 * 1024 * 1024;             // on the server, oldest go first
const EXT = '(?:png|jpe?g|gif|webp)';
const NAMES = new RegExp(`\\.${EXT}(?![\\w.-]*\\w)`, 'i');
const ABS = /^(?:[A-Za-z]:[\\/]|~?\/(?!\/))/;
const TALKS = /\b(?:pictures?|images?|photos?|renders?|rendered|screenshots?|drawings?|charts?|mock-?ups?)\b/i;

const clean = (s) => {
  let p = s.trim().replace(/^<|>$/g, '');
  if (/^file:\/\//i.test(p)) p = p.replace(/^file:\/\/\/?(?=[A-Za-z]:)/i, '').replace(/^file:\/\//i, '');
  if (/%[0-9a-f]{2}/i.test(p)) { try { p = decodeURIComponent(p); } catch { /* a real % */ } }
  return p;
};
// "\\server\share" would make the PC sign in to another machine: never.
const usable = (p) => p.length > 0 && p.length < 500 && !/^[\\/]{2}/.test(p) && !/^[a-z][a-z0-9+.-]+:/i.test(p) && !/[*?"<>|\x00-\x1f]/.test(p);

/** The pictures and folders a reply names: { names: [...], dirs: [...] }, in the order they're mentioned. */
export function picturesIn(text) {
  const names = [], dirs = [];
  const add = (list, p) => { if (usable(p) && !list.includes(p)) list.push(p); };
  const take = (raw) => {
    const p = clean(raw);
    if (new RegExp(`\\.${EXT}$`, 'i').test(p)) { if (!/^\.\w+$/.test(p)) add(names, p); } else if (ABS.test(p)) add(dirs, p.replace(/[.,;:]+$/, ''));
  };
  // Code blocks: only full paths count (a page's source names plenty of pictures).
  let rest = String(text || '').replace(/```[\s\S]*?(?:```|$)/g, (b) => { for (const m of b.matchAll(new RegExp(`(?:[A-Za-z]:[\\\\/]|(?<![\\w.:/])~?/)[^\\n"'\`<>|*?:]*?\\.${EXT}\\b`, 'gi'))) take(m[0]); return '\n'; });
  rest = rest.replace(/\bhttps?:\/\/[^\s)>\]]+/gi, ' ');
  const cut = (re, k = 1) => { rest = rest.replace(re, (...m) => { take(m[k]); return ' '; }); };
  cut(/\]\(\s*(<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+?)(?:\s+"[^"\n]*")?\s*\)/g); // links and markdown pictures
  cut(/`([^`\n]+)`/g);
  cut(/["“]([^"“”\n]+)["”]/g);
  cut(new RegExp(`((?:[A-Za-z]:[\\\\/]|(?<![\\w.:/])~?/)[^\\n"'<>|*?:]*?\\.${EXT})\\b`, 'gi')); // full paths may have spaces
  cut(/((?:[A-Za-z]:[\\/]|(?<![\w.:/\\])~?\/(?=\w))[^\s"'<>|*?:,;)\]]+)/g);
  cut(new RegExp(`([^\\s"'<>|*?:,;()[\\]]+\\.${EXT})(?![\\w-])`, 'gi'));
  return { names: names.slice(0, MAX_PICS), dirs: dirs.slice(0, 20) };
}
// "I made seven pictures. Open the folder: C:\work\out": folders they may be in, in a reply about pictures.
const PLACES = /\b(?:folders?|director(?:y|ies)|saved?|open|put|wrote)\b/i;
const pictureFolders = (text) => text.split('\n').filter((l) => l.length < 2000 && (TALKS.test(l) || PLACES.test(l)) && /[A-Za-z]:[\\/]\w|~?\/\w/.test(l))
  .flatMap((l) => picturesIn(l).dirs).filter((d) => /[\\/][^\\/]+[\\/][^\\/]/.test(d) && !/\.\w{1,12}$/.test(d));
/** Could this reply have pictures to show? (Cheap: it runs for every message of a chat.) */
export const mayHavePictures = (text) => !!text && (NAMES.test(text) || (TALKS.test(text) && pictureFolders(text).length > 0));

/** What to look for on the PC for message `i` of a chat, or null. */
export function pictureSearch(s, i) {
  const m = s.messages[i];
  if (m?.role !== 'assistant' || !mayHavePictures(m.text)) return null;
  const { names, dirs: all } = picturesIn(m.text), dirs = names.length ? all : pictureFolders(m.text);
  if (!names.length && !dirs.length) return null;
  // Not in a folder the reply names, nor the chat's own: the folders used up to then, newest first.
  // since: your message that started this work (one sent while Claude was working on it doesn't count).
  const near = [], since = { at: null, done: false };
  const dir = (p) => { if (usable(p) && !near.includes(p) && near.length < 60) near.push(p); };
  for (let k = i, looked = 0; k >= 0 && looked < 600 && near.length < 60; k--, looked++) {
    const x = s.messages[k];
    if (x.role === 'user' && !x.meta && !since.done) since.at = x.ts;
    if (x.role !== 'assistant') continue;
    if (since.at && !x.tools?.length) since.done = true; // the reply before it
    if (k !== i) for (const d of picturesIn(x.text).dirs) dir(d);
    for (const t of x.tools || []) for (const h of t.input.replace(/\\\\/g, '\\').matchAll(/(?:[A-Za-z]:[\\/]|(?<![\w.:/\\])\/(?=\w))[^\s"'<>|*?:,;)\]&]+/g)) {
      const p = h[0].replace(/\\[nrt]?$/, '');
      dir(/\.\w{1,5}$/.test(p) ? p.replace(/[\\/][^\\/]*$/, '') || p : p);
    }
  }
  return { names, dirs, near, cwd: s.cwd || '', since: since.at, until: m.ts || null };
}

const TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** What the bytes are, whatever the file is called. */
export function pictureType(b) {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export class Pictures {
  /** ask(job) runs a small job on a PC and resolves with its answer. */
  constructor(dir, ask) { this.dir = dir; this.ask = ask; this.lane = 0; this.busy = new Map(); this.missed = new Map(); this.queues = new Map(); this.lists = new Map(); this.off = new Map(); }
  _once(key, fn) { let p = this.busy.get(key); if (!p) { p = fn().finally(() => this.busy.delete(key)); this.busy.set(key, p); } return p; }
  // One after another; pictures are fetched three at a time per PC, so replies being written there keep flowing.
  _turn(pc, fn) { const p = (this.queues.get(pc) || Promise.resolve()).then(fn); this.queues.set(pc, p.catch(() => {})); return p; }
  _chat(sid) { return path.join(this.dir, sid); }
  // What was found for a chat's replies: { "<entry>.<time>": [{ id, path, name, size, mtime }] }.
  // One copy per chat, however many replies ask at once.
  _list(sid) {
    let l = this.lists.get(sid);
    if (!l) { l = fsp.readFile(path.join(this._chat(sid), 'list.json'), 'utf8').then(JSON.parse).catch(() => ({})); this.lists.set(sid, l); }
    return l;
  }
  _save(sid) {
    return this._turn(`save ${sid}`, async () => {
      await fsp.mkdir(this._chat(sid), { recursive: true });
      const f = path.join(this._chat(sid), 'list.json');
      await fsp.writeFile(`${f}.tmp`, JSON.stringify(await this._list(sid))); await fsp.rename(`${f}.tmp`, f);
    });
  }

  /** The pictures of message `i`: { pics: [{ id, name, size }], offline? }. force: you pressed Try again. */
  find(s, i, force = false) {
    const want = pictureSearch(s, i);
    if (!want) return Promise.resolve({ pics: [] });
    const key = `${i}.${s.messages[i].ts || ''}.2`, sid = s.id;
    return this._once(`f:${sid}:${key}`, async () => {
      const list = await this._list(sid), had = list[key];
      const out = (l, why) => ({ pics: (l || []).map(({ id, name, size }) => ({ id, name, size })), ...(why && want.names.length ? { offline: why } : {}) });
      // All there, or asked a moment ago: no need to ask the PC again.
      const again = this.missed.get(`${sid}:${key}`) || 0;
      if (had && (had.length >= (want.names.length || 1) || Date.now() - again < 60e3)) return out(had);
      if (!had && Date.now() - again < 15e3) return out();
      // A PC that just didn't answer isn't asked for each reply on the screen.
      const pc = s.pc || 'default', off = this.off.get(pc);
      if (!force && off && Date.now() - off.at < 10e3) return out(had, off.why);
      let r;
      try { r = await this.ask({ kind: 'picture', what: 'find', pcId: pc, ...want }); } catch (e) { const why = String(e.message || e); this.off.set(pc, { at: Date.now(), why }); return out(had, why); }
      this.missed.set(`${sid}:${key}`, Date.now());
      if (this.missed.size > 5000) this.missed.clear();
      if (!r.ok) return out(had, r.detail || 'The PC could not look.');
      const found = (Array.isArray(r.pics) ? r.pics : []).filter((p) => typeof p?.path === 'string' && p.path.length < 1000 && p.size > 0 && p.size <= MAX_PIC).slice(0, MAX_PICS)
        .map((p) => ({ id: crypto.createHash('sha256').update(`${s.pc || ''}\0${p.path}\0${p.mtime}\0${p.size}`).digest('hex').slice(0, 24), path: p.path, name: p.path.split(/[\\/]/).pop(), size: p.size, mtime: p.mtime }));
      // A picture replaced since then: the reply keeps the one you saw with it.
      const all = [...found];
      for (const [n, p] of all.entries()) { const old = (had || []).find((x) => x.path === p.path); if (old) all[n] = old; }
      for (const old of had || []) if (!all.includes(old)) all.push(old);
      if (all.length) { list[key] = all; await this._save(sid); }
      return out(all);
    });
  }

  /** One picture's file on this server, fetched from the PC the first time: { file, type }. Throws { status, message }. */
  async open(s, id, small) {
    const list = await this._list(s.id), pic = Object.values(list).flat().find((p) => p.id === id);
    if (!pic) throw Object.assign(new Error('No such picture.'), { status: 404 });
    const base = path.join(this._chat(s.id), id);
    const have = async () => { for (const t of Object.keys(TYPES)) if (await fsp.stat(`${base}.${t}`).catch(() => null)) return t; return null; };
    let t = await have();
    if (!t) { t = await this._once(`o:${base}`, () => this._turn(`${s.pc || 'default'} ${this.lane = (this.lane + 1) % 3}`, async () => (await have()) || this._fetch(s, pic, base))); }
    const full = { file: `${base}.${t}`, type: TYPES[t] };
    fsp.utimes(full.file, new Date(), new Date()).catch(() => {});
    if (!small || t === 'gif' || pic.size < 200e3 || !(await hasFfmpeg())) return full;
    const mini = `${base}-small`;
    return this._once(`s:${base}`, async () => {
      if (await fsp.stat(mini).catch(() => null)) return { file: mini, type: 'image/webp' };
      const tmp = `${mini}.webp`;
      const ok = await new Promise((r) => execFile('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '2', '-protocol_whitelist', 'file', '-i', full.file, '-frames:v', '1', '-vf', "scale=w='min(720,iw)':h=-2", '-c:v', 'libwebp', '-quality', '80', '-y', tmp], { timeout: 30000, windowsHide: true }, (e) => r(!e)));
      if (!ok) { await fsp.rm(tmp, { force: true }); return full; }
      await fsp.rename(tmp, mini);
      return { file: mini, type: 'image/webp' };
    });
  }
  async _fetch(s, pic, base) {
    const parts = []; let at = 0, size = pic.size;
    while (at < size) {
      let r;
      try { r = await this.ask({ kind: 'picture', what: 'read', path: pic.path, at, len: PART, pcId: s.pc || 'default' }); } catch (e) { throw Object.assign(new Error(String(e.message || e)), { status: 503 }); }
      if (!r.ok) throw Object.assign(new Error(r.detail || 'The picture could not be read.'), { status: 410 });
      const b = Buffer.from(String(r.data || ''), 'base64');
      if (!b.length || !(r.size > 0) || r.size > MAX_PIC || (at && r.size !== size)) throw Object.assign(new Error('The picture changed while it was being read.'), { status: 410 });
      parts.push(b); at += b.length; size = r.size;
    }
    const all = Buffer.concat(parts), t = pictureType(all);
    if (!t) throw Object.assign(new Error('That file is not a picture.'), { status: 410 });
    await fsp.mkdir(path.dirname(base), { recursive: true });
    const tmp = `${base}.${crypto.randomUUID()}`;
    await fsp.writeFile(tmp, all); await fsp.rename(tmp, `${base}.${t}`);
    this.prune().catch(() => {});
    return t;
  }
  /** Keep the newest KEEP bytes (they can be fetched from the PC again). */
  async prune(keep = KEEP) {
    const files = [];
    for (const d of await fsp.readdir(this.dir).catch(() => [])) for (const f of await fsp.readdir(path.join(this.dir, d)).catch(() => [])) {
      if (f.startsWith('list.json')) continue;
      const p = path.join(this.dir, d, f), st = await fsp.stat(p).catch(() => null);
      if (st) files.push({ p, size: st.size, at: st.mtimeMs });
    }
    files.sort((a, b) => b.at - a.at);
    let n = 0;
    for (const f of files) if ((n += f.size) > keep) await fsp.rm(f.p, { force: true });
  }
}
