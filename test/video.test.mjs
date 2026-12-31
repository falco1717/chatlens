// Attached videos: uploads in parts, stills, and what Claude is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isVideo, stillTimes, withStills, hasFfmpeg, clock } from '../lib/video.mjs';
import { Uploads, MAX_VIDEO, MAX_FILE } from '../lib/uploads.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatlens-video-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const ff = await hasFfmpeg(), needs = { skip: ff ? false : 'ffmpeg is not installed here' };
const make = (name, args) => { const f = path.join(dir, name); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15', ...args, '-y', f]); return fs.readFileSync(f); };
const store = (o) => new Uploads(fs.mkdtempSync(path.join(dir, 'up-')), o);

test('what counts as a video', () => {
  assert.ok(isVideo('IMG_1.MOV', '')); assert.ok(isVideo('x', 'video/quicktime')); assert.ok(isVideo('a.mp4', 'application/octet-stream'));
  assert.ok(!isVideo('movie.txt', 'text/plain')); assert.ok(!isVideo('song.mp3', 'audio/mpeg'));
});
test('stills are spread over the whole video', () => {
  assert.equal(stillTimes(0.5).length, 3); assert.equal(stillTimes(6).length, 6); assert.equal(stillTimes(3600).length, 12);
  assert.ok(stillTimes(60).every((t) => t > 0 && t < 60)); assert.equal(clock(3725), '1:02:05'); assert.equal(clock(9.7), '0:09');
});
const clip = (name, n, size, kept = true) => ({ id: name, name, type: 'video/quicktime', size, file: '/v/' + name, video: { seconds: n, width: 1920, height: 1080, kept, stills: Array.from({ length: n }, (_, i) => ({ file: `/v/${i}.jpg`, name: `${name} still ${i}.jpg`, t: i, size: 100 })) } });
test('a message carries the stills, and the video only while it fits', () => {
  const pic = { id: 'p', name: 'p.png', type: 'image/png', size: 50, file: '/p' };
  const small = withStills([clip('a.mov', 3, 500), pic], 1000);
  assert.deepEqual(small.files.map((f) => f.name), ['p.png', 'a.mov still 0.jpg', 'a.mov still 1.jpg', 'a.mov still 2.jpg', 'a.mov']);
  assert.match(small.note, /- a\.mov \(0:03, 1920×1080\): 3 stills: 1st at 0\.0 s, 2nd at 1\.0 s, 3rd at 2\.0 s\. .*ffmpeg can/);
  const big = withStills([clip('a.mov', 3, 5000)], 1000);
  assert.equal(big.files.length, 3); assert.match(big.note, /too large to pass on/);
  assert.equal(withStills([clip('a.mov', 3, 5, false)]).files.length, 3); // not kept on disk
  assert.deepEqual(withStills([pic]), { files: [pic], note: '' });
});
test('many videos share the room for stills', () => {
  const r = withStills(Array.from({ length: 4 }, (_, i) => clip(`${i}.mov`, 12, 1e9)), 1e6);
  assert.equal(r.files.length, 24);
});
test('a file in parts, with a part sent twice', async () => {
  const u = store(), data = Buffer.from('0123456789'), { id } = await u.begin('a.txt', 'text/plain', 10);
  assert.deepEqual(await u.add(id, 0, data.subarray(0, 4)), { id, have: 4 });
  assert.deepEqual(await u.add(id, 0, data.subarray(0, 4)), { id, have: 4 }); // its answer got lost
  assert.equal((await u.add(id, 4, data.subarray(4))).name, 'a.txt');
  assert.equal((await u.add(id, 4, data.subarray(4))).name, 'a.txt');
  const [f] = await u.resolve([id]); assert.equal(fs.readFileSync(f.file, 'utf8'), '0123456789');
  await assert.rejects(u.add('0'.repeat(18), 0, data), { status: 404 });
});
test('limits', async () => {
  const u = store();
  await assert.rejects(u.begin('a.zip', '', MAX_FILE + 1), { status: 413 });
  await assert.rejects(u.begin('a.mov', '', MAX_VIDEO + 1), { status: 413 });
  await assert.rejects(u.begin('a.mov', '', 0));
});
for (const [name, args, w, h] of [
  ['h264.mov', ['-t', '5', '-pix_fmt', 'yuv420p'], 640, 360],
  ['hevc 10-bit.mov', ['-t', '2', '-c:v', 'libx265', '-x265-params', 'log-level=error', '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1'], 640, 360],
  ['large.mov', ['-t', '1', '-vf', 'scale=2560:1440', '-pix_fmt', 'yuv420p'], 2560, 1440],
]) test(`stills from ${name}`, needs, async () => {
  const u = store(), m = await u.save(name, 'video/quicktime', make(name, args));
  assert.ok(m.stills >= 3); assert.ok(m.poster.length > 100);
  const [f] = await u.resolve([m.id]);
  assert.deepEqual([f.video.width, f.video.height, f.video.kept], [w, h, true]);
  for (const s of f.video.stills) assert.equal(fs.readFileSync(s.file).readUInt16BE(0), 0xffd8); // JPEG
});
test('a playlist named .mov reads nothing else', needs, async () => {
  const u = store(), secret = path.join(dir, 'secret.ts').replace(/\\/g, '/'); fs.writeFileSync(secret, make('s.mp4', ['-t', '1', '-pix_fmt', 'yuv420p']));
  await assert.rejects(u.save('x.mov', 'video/quicktime', Buffer.from(`#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${secret}\n#EXT-X-ENDLIST\n`)), /could not be read/);
  assert.equal(u.dir && fs.readdirSync(u.dir).length, 0);
});
