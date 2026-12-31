import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { picturesIn, mayHavePictures, pictureSearch, pictureType, Pictures } from '../lib/pics.mjs';
import { pictureJob } from '../lib/pcjobs.mjs';

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(400, 7)]);
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-pics-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const reply = (text, extra = {}) => ({ role: 'assistant', text, tools: [], ts: new Date().toISOString(), ...extra });

test('finds the pictures and folders a reply names', () => {
  const r = picturesIn('**Open the folder:** `C:\\work\\room\\renders`\n\n| Picture | |\n|---|---|\n| `1-in.png` | x |\n| `2-desk.png` | y |');
  assert.deepEqual(r, { names: ['1-in.png', '2-desk.png'], dirs: ['C:\\work\\room\\renders'] });
  assert.deepEqual(picturesIn('Saved to C:\\my files\\a b.png.').names, ['C:\\my files\\a b.png']);
  assert.deepEqual(picturesIn('See ![plan](out/plan%20two.jpg) and [it](file:///C:/x/y.webp), or /c/work/z.gif').names, ['out/plan two.jpg', 'C:/x/y.webp', '/c/work/z.gif']);
  assert.deepEqual(picturesIn('Look at shots/a.png, b.jpeg and **c.png**.').names, ['shots/a.png', 'b.jpeg', '**c.png'.replace('**', '')]);
  assert.deepEqual(picturesIn('```\n<img src="logo.png">\n```\n```\nC:\\out\\x.png\n```').names, ['C:\\out\\x.png']);
});
test('leaves web addresses, network paths and patterns alone', () => {
  assert.deepEqual(picturesIn('https://example.com/a.png \\\\server\\share\\b.png `*.png` `.png` `//host/x/c.png`').names, []);
  assert.equal(mayHavePictures('I changed app.js and C:\\work\\x.js'), false);
  assert.equal(mayHavePictures('see data.png.json'), false);
  assert.equal(mayHavePictures('The pictures are in `C:\\work\\out`'), true);
  assert.equal(mayHavePictures('I made seven pictures.\n\n**Open the folder:** `C:\\work\\out_L`'), true);
  assert.equal(mayHavePictures('The image was rebuilt.\nIts logs are at `/opt/app/logs`'), false);
});
test('looks in the folders used before the reply, newest first', () => {
  const s = { id: 'x', cwd: 'C:\\w', messages: [{ role: 'user', ts: '2026-01-01T00:00:00Z', text: 'draw' },
    reply('', { tools: [{ name: 'Read', input: JSON.stringify({ file_path: 'C:\\w\\old\\a.png' }) }] }),
    reply('', { tools: [{ name: 'Bash', input: JSON.stringify({ command: 'cd /c/w/new && go' }) }] }), reply('Here is `a.png`.')] };
  const r = pictureSearch(s, 3);
  assert.deepEqual([r.names, r.near, r.since], [['a.png'], ['/c/w/new', 'C:\\w\\old'], '2026-01-01T00:00:00Z']);
  assert.equal(pictureSearch(s, 0), null);
  // a message sent while Claude was working on it is not where the work began
  s.messages.push({ role: 'user', ts: '2026-01-01T01:00:00Z', text: 'an L desk' }, reply('Working', { tools: [{ name: 'Bash', input: '{}' }] }),
    { role: 'user', ts: '2026-01-01T01:05:00Z', text: 'and a fridge' }, reply('', { tools: [{ name: 'Bash', input: '{}' }] }), reply('Here is `b.png`.'));
  assert.equal(pictureSearch(s, 8).since, '2026-01-01T01:00:00Z');
});
test('the PC finds and reads them, and only pictures', async (t) => {
  const d = tmp(t), out = path.join(d, 'out'), old = path.join(d, 'old');
  fs.mkdirSync(out); fs.mkdirSync(old);
  for (const f of ['out/1.png', 'old/1.png', 'old/2.png', 'top.png']) fs.writeFileSync(path.join(d, f), PNG);
  fs.writeFileSync(path.join(out, 'fake.png'), 'password=1 and more text');
  const find = async (o) => (await pictureJob({ what: 'find', cwd: d, ...o })).pics.map((p) => path.relative(d, p.path).replace(/\\/g, '/'));
  assert.deepEqual(await find({ names: ['1.png', '2.png', 'top.png', 'no.png'], dirs: [out], near: [old] }), ['out/1.png', 'old/2.png', 'top.png']);
  assert.deepEqual(await find({ names: ['out/1.png', path.join(out, '1.png')] }), ['out/1.png']);
  assert.deepEqual(await find({ names: ['\\\\127.0.0.1\\c$\\x.png', '//127.0.0.1/c$/x.png'], dirs: ['\\\\127.0.0.1\\c$'] }), []);
  // only a folder named: what turned up there meanwhile
  const past = new Date(Date.now() - 3600e3); fs.utimesSync(path.join(old, '1.png'), past, past);
  assert.deepEqual(await find({ dirs: [old], since: new Date(Date.now() - 60e3).toISOString(), until: new Date().toISOString() }), ['old/2.png']);
  // one picture named, the rest of the set in the folder named with it
  for (const f of ['10.png', '3.png']) fs.writeFileSync(path.join(old, f), PNG);
  assert.deepEqual(await find({ names: ['3.png'], dirs: [old], since: new Date(Date.now() - 60e3).toISOString(), until: new Date().toISOString() }), ['old/2.png', 'old/3.png', 'old/10.png']);
  const r = await pictureJob({ what: 'read', path: path.join(out, '1.png'), at: 10, len: 20 });
  assert.deepEqual([r.ok, r.size, Buffer.from(r.data, 'base64')], [true, PNG.length, PNG.subarray(10, 30)]);
  assert.equal((await pictureJob({ what: 'read', path: path.join(out, 'fake.png'), at: 0, len: 99 })).ok, false);
  assert.equal((await pictureJob({ what: 'read', path: path.join(d, 'nothing.txt'), at: 0, len: 99 })).ok, false);
});
test('the server keeps what it fetched, so it opens with the PC off', async (t) => {
  const d = tmp(t), f = path.join(d, 'a.png'); fs.writeFileSync(f, PNG);
  let off = false, asked = 0;
  const ask = async (j) => { asked++; if (off) throw new Error('The PC did not pick this up.'); return pictureJob({ ...j, len: 100 }); }; // small parts
  const s = { id: 'chat', cwd: d, messages: [{ role: 'user', ts: '2026-01-01T00:00:00Z' }, reply('Saved `a.png`'), reply('Also `b.png`')] };
  let p = new Pictures(path.join(d, 'keep'), ask);
  const { pics } = await p.find(s, 1);
  assert.deepEqual(pics.map((x) => [x.name, x.size]), [['a.png', PNG.length]]);
  const [a, b] = await Promise.all([p.open(s, pics[0].id), p.open(s, pics[0].id)]);
  assert.deepEqual([a.type, b.file, fs.readFileSync(a.file)], ['image/png', a.file, PNG]);
  assert.equal(asked, 1 + Math.ceil(PNG.length / 100)); // fetched once
  off = true; p = new Pictures(path.join(d, 'keep'), ask); // (restarted)
  assert.equal((await p.find(s, 1)).pics.length, 1);
  assert.equal((await p.open(s, pics[0].id)).type, 'image/png');
  assert.match((await p.find(s, 2)).offline, /did not pick this up/);
  await assert.rejects(p.open(s, 'f'.repeat(24)), { status: 404 });
  await p.prune(0);
  await assert.rejects(p.open(s, pics[0].id), { status: 503 });
});
test('several replies looked at together are all kept', async (t) => {
  const d = tmp(t), messages = [{ role: 'user', ts: '2026-01-01T00:00:00Z' }];
  for (let i = 1; i <= 8; i++) { fs.writeFileSync(path.join(d, `${i}.png`), PNG); messages.push(reply(`Saved \`${i}.png\``)); }
  const s = { id: 'chat', cwd: d, messages }, keep = path.join(d, 'keep'), p = new Pictures(keep, pictureJob);
  const found = await Promise.all(messages.slice(1).map((_, i) => p.find(s, i + 1)));
  for (const q of [p, new Pictures(keep, pictureJob)]) for (const f of found) assert.equal((await q.open(s, f.pics[0].id)).type, 'image/png');
});
test('knows pictures by their bytes', () => {
  assert.equal(pictureType(PNG), 'png');
  assert.equal(pictureType(Buffer.from('<svg onload=alert(1)>')), null);
});
