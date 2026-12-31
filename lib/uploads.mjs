// Files attached in ChatLens (images, documents, logs...). The browser uploads
// each file once; a message then refers to them by id, and they are put where
// the Claude that handles the message can open them with its Read tool.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { isVideo, hasFfmpeg, takeStills } from './video.mjs';

export const MAX_FILE = 25 * 1024 * 1024;   // per file
export const MAX_VIDEO = 500 * 1024 * 1024; // a video: Claude gets stills from it
export const MAX_PART = 9 * 1024 * 1024;    // larger files come in parts
export const MAX_JOB = 30 * 1024 * 1024;    // per message sent to the PC

export function safeName(name) {
  const base = path.basename(String(name || 'file')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '_').slice(0, 120);
  return base || 'file';
}

export class Uploads {
  /** keepVideos: also keep videos too large to travel with a message (they are used from this disk). */
  constructor(dir, { keepVideos = false } = {}) { this.dir = dir; this.keepVideos = keepVideos; this.parts = new Map(); fs.mkdirSync(dir, { recursive: true }); }

  async save(name, type, data) {
    const { id } = await this.begin(name, type, data.length);
    return this.add(id, 0, data);
  }
  /** Start a file that comes in parts. Throws (status 413) when it is over the limit for its kind. */
  async begin(name, type, size) {
    const no = (message) => { throw Object.assign(new Error(message), { status: 413 }); };
    if (!(size > 0)) throw new Error('empty file');
    const video = isVideo(name, type);
    if (video && size > MAX_VIDEO) no(`Videos can be up to ${MAX_VIDEO / 1048576} MB.`);
    if (!video && size > MAX_FILE) no(`Files can be up to ${MAX_FILE / 1048576} MB.`);
    const ready = video && await hasFfmpeg();
    if (video && !ready && size > MAX_FILE) no(`Without ffmpeg on the computer running ChatLens, videos can be up to ${MAX_FILE / 1048576} MB.`);
    const id = crypto.randomBytes(9).toString('hex');
    await fsp.mkdir(path.join(this.dir, id), { recursive: true });
    this.parts.set(id, { name: safeName(name), type: String(type || 'application/octet-stream').slice(0, 100), size, video: ready, have: 0, busy: false });
    return { id };
  }
  /** The next part. Resolves { id, have } until the file is whole, then its meta. */
  async add(id, offset, data) {
    const p = this.parts.get(id);
    if (!p) throw Object.assign(new Error('This upload was interrupted. Attach the file again.'), { status: 404 });
    // The answer to an earlier try may have been lost: say where it stands.
    if (p.done) return p.done;
    if (p.busy || offset !== p.have) return { id, have: p.have };
    if (p.have + data.length > p.size) throw new Error('more data than announced');
    p.busy = true;
    const file = path.join(this.dir, id, p.name);
    try {
      // (at its place, not at the end: a part that failed half way is written over)
      const fh = await fsp.open(file, p.have ? 'r+' : 'w');
      try { await fh.write(data, 0, data.length, p.have); } finally { await fh.close(); }
      p.have += data.length;
    } finally { p.busy = false; }
    if (p.have < p.size) return { id, have: p.have };
    p.done = this._finish(id, p, file);
    setTimeout(() => this.parts.delete(id), 10 * 60e3).unref();
    return p.done;
  }
  async _finish(id, p, file) {
    const meta = { id, name: p.name, type: p.type, size: p.size, at: new Date().toISOString() };
    let poster;
    if (p.video) {
      let v;
      try { v = await takeStills(file, path.join(this.dir, id, 'stills'), p.name); }
      catch (e) { await fsp.rm(path.join(this.dir, id), { recursive: true, force: true }).catch(() => {}); throw e; }
      const kept = this.keepVideos || p.size <= MAX_JOB;
      if (!kept) await fsp.rm(file, { force: true });
      meta.video = { ...v, kept, stills: v.stills.map((s) => ({ ...s, file: path.basename(s.file) })) };
      poster = (await fsp.readFile(v.stills[0].file)).toString('base64');
    }
    await fsp.writeFile(path.join(this.dir, id, 'meta.json'), JSON.stringify(meta));
    return { id, name: meta.name, type: meta.type, size: meta.size, at: meta.at, ...(meta.video ? { seconds: meta.video.seconds, stills: meta.video.stills.length, poster } : {}) };
  }

  /** ids -> [{ id, name, type, size, file }] (unknown ids are skipped) */
  async resolve(ids) {
    const out = [];
    for (const id of (Array.isArray(ids) ? ids : []).slice(0, 10)) {
      if (!/^[a-f0-9]{18}$/.test(String(id))) continue;
      try {
        const meta = JSON.parse(await fsp.readFile(path.join(this.dir, id, 'meta.json'), 'utf8'));
        if (meta.video) for (const s of meta.video.stills) s.file = path.join(this.dir, id, 'stills', s.file);
        out.push({ ...meta, file: path.join(this.dir, id, meta.name) });
      } catch { /* expired or never uploaded */ }
    }
    return out;
  }

  async clean(maxAgeMs = 7 * 24 * 3600e3) {
    for (const id of await fsp.readdir(this.dir).catch(() => [])) {
      const d = path.join(this.dir, id);
      try { if (Date.now() - (await fsp.stat(d)).mtimeMs > maxAgeMs) await fsp.rm(d, { recursive: true, force: true }); } catch { /* */ }
    }
  }
}

const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The line added to a message so Claude knows where the files are. */
export function attachmentNote(files) {
  if (!files.length) return '';
  return `\n\n[Attached files — open them with the Read tool]\n` + files.map((f) => `- ${f.path} (${f.type || 'file'}, ${kb(f.size)})`).join('\n');
}
