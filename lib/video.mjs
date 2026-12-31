// Attached videos. Claude can't watch a video, but it reads pictures: ffmpeg takes stills from it,
// evenly spread, and those go with the message (with the video itself when it is small enough).
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const MAX_STILLS = 12;       // per video
export const MAX_STILLS_ALL = 24;   // per message
const LONG_SIDE = 1280;             // enough to read a screen recording
const TYPES = /^video\//i, EXTS = /\.(mov|mp4|m4v|webm|mkv|avi|3gp)$/i;
export const isVideo = (name, type) => TYPES.test(type || '') || EXTS.test(name || '');

// Only these containers, only from this disk: a playlist dressed up as a video could name other files or sites.
const SAFE = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi'];
const run = (exe, args, timeout = 90000) => new Promise((resolve, reject) => {
  execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 4e6 }, (e, out, err) => (e ? reject(Object.assign(e, { missing: e.code === 'ENOENT', detail: String(err || '').trim().split('\n').pop() })) : resolve(String(out))));
});
let have = null;
/** Is ffmpeg here? (Asked once; the container has it, a ChatLens run straight on a PC may not.) */
export const hasFfmpeg = () => (have ||= Promise.all([run('ffmpeg', ['-version'], 10000), run('ffprobe', ['-version'], 10000)]).then(() => true, () => { have = null; return false; }));

/** When to take the stills: the middles of equal parts, about one per second up to MAX_STILLS. */
export function stillTimes(seconds) {
  const n = Math.min(MAX_STILLS, Math.max(3, Math.ceil(seconds)));
  return Array.from({ length: n }, (_, i) => (seconds * (i + 0.5)) / n);
}
export const clock = (s) => { const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };

let queue = Promise.resolve(); // one video at a time: decoding 4K takes a lot of memory
/** Stills of `file` into `dir`: { seconds, width, height, stills: [{ file, name, t, size }] }. Throws when it isn't a readable video. */
export function takeStills(file, dir, name) {
  const job = queue.then(() => stills(file, dir, name));
  queue = job.catch(() => {});
  return job;
}
async function stills(file, dir, name) {
  let info;
  try {
    info = JSON.parse(await run('ffprobe', ['-v', 'error', ...SAFE, '-select_streams', 'v:0', '-show_entries', 'stream=width,height,duration:stream_side_data=rotation:format=duration', '-of', 'json', file]));
  } catch (e) { throw new Error(e.missing ? 'ffmpeg is not installed' : 'This video could not be read.'); }
  const v = info.streams?.[0];
  if (!v?.width) throw new Error('This file has no video in it.');
  const turned = Math.abs(v.side_data_list?.find((x) => x.rotation !== undefined)?.rotation || 0) % 180 === 90;
  const [width, height] = turned ? [v.height, v.width] : [v.width, v.height];
  const seconds = Number(info.format?.duration) || Number(v.duration) || 0;
  await fsp.mkdir(dir, { recursive: true });
  const base = path.parse(name).name.slice(0, 60);
  const size = `scale=w='if(gte(iw,ih),min(${LONG_SIDE},iw),-2)':h='if(gte(iw,ih),-2,min(${LONG_SIDE},ih))'`;
  const common = ['-nostdin', '-v', 'error', '-threads', '2', ...SAFE], out = [];
  const add = async (f, t) => { const st = await fsp.stat(f).catch(() => null); if (st?.size) out.push({ file: f, t, size: st.size }); };
  if (seconds) {
    for (const [i, t] of stillTimes(seconds).entries()) {
      const f = path.join(dir, `${i}.jpg`);
      await run('ffmpeg', [...common, '-ss', t.toFixed(3), '-i', file, '-an', '-sn', '-frames:v', '1', '-vf', size, '-q:v', '4', '-y', f]).catch(() => {});
      await add(f, t);
    }
  } else {
    // Some recordings don't say how long they are: one a second from the start.
    await run('ffmpeg', [...common, '-i', file, '-an', '-sn', '-frames:v', String(MAX_STILLS), '-vf', `fps=1,${size}`, '-q:v', '4', '-start_number', '0', '-y', path.join(dir, '%d.jpg')]).catch(() => {});
    for (let i = 0; i < MAX_STILLS; i++) await add(path.join(dir, `${i}.jpg`), i);
  }
  if (!out.length) throw new Error('No picture could be taken from this video.');
  return { seconds, width, height, stills: out.map((s, i) => ({ ...s, name: `${base} still ${String(i + 1).padStart(2, '0')} at ${clock(s.t).replace(/:/g, '.')}.jpg` })) };
}

const ordinal = (n) => n + (['st', 'nd', 'rd'][n - 1] || 'th'); // (at most MAX_STILLS)
const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor(((i + 0.5) * list.length) / n)]));
/**
 * A message's files with every video replaced by its stills (after the other files), plus the video
 * itself while it fits in `room` bytes. note: what Claude is told about them ('' without videos).
 */
export function withStills(files, room = Infinity) {
  const videos = files.filter((f) => f.video);
  if (!videos.length) return { files, note: '' };
  const each = Math.max(3, Math.floor(MAX_STILLS_ALL / videos.length));
  const picked = videos.map((f) => ({ f, stills: spread(f.video.stills, each) }));
  const rest = files.filter((f) => !f.video);
  const out = [...rest, ...picked.flatMap(({ f, stills }) => stills.map((s, k) => ({ id: `${f.id}-${k}`, name: s.name, type: 'image/jpeg', size: s.size, file: s.file })))];
  let left = room - out.reduce((n, f) => n + f.size, 0);
  const lines = picked.map(({ f, stills }) => {
    const send = f.video.kept && f.size <= left;
    if (send) { left -= f.size; out.push({ id: f.id, name: f.name, type: f.type, size: f.size, file: f.file }); }
    return `- ${f.name} (${f.video.seconds ? clock(f.video.seconds) : 'length unknown'}, ${f.video.width}×${f.video.height}): ${stills.length} stills: ${stills.map((s, k) => `${ordinal(k + 1)} at ${s.t.toFixed(1)} s${s.t >= 60 ? ` (${clock(s.t)})` : ''}`).join(', ')}. ${send
      ? 'The video itself is among the attached files; the Read tool can’t open it, ffmpeg can.' : 'The video itself was too large to pass on.'} No sound.`;
  });
  return { files: out, note: `\n\n[Video stills — pictures taken from the attached video, in order, after any other pictures]\n${lines.join('\n')}` };
}
