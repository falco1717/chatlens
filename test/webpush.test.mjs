// Web Push crypto checks: node --test test/
// The decryption here is written separately from lib/webpush.mjs (plain HMAC for HKDF, as the RFC
// spells it out) so the two don't share mistakes; the RFC's own worked example pins the bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { encryptPayload, vapidAuth, sendPush, b64u, unb64u } from '../lib/webpush.mjs';

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// What a browser does with a push it receives (RFC 8291 section 3 and RFC 8188).
function decrypt(body, uaPrivate, uaPublic, authSecret) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  assert.ok(rs >= 18 && ct.length <= rs, 'one record');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const secret = ecdh.computeSecret(asPublic);
  const prkKey = hmac(authSecret, secret);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info'), Buffer.from([0]), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm'), Buffer.from([0, 1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce'), Buffer.from([0, 1])])).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--; // padding
  assert.equal(plain[end], 2, 'last-record delimiter');
  return plain.subarray(0, end).toString('utf8');
}

function browserKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { priv: ecdh.getPrivateKey(), pub: ecdh.getPublicKey(), auth: crypto.randomBytes(16) };
}

test('RFC 8291 Appendix A: same bytes as the worked example', () => {
  const out = encryptPayload('When I grow up, I want to be a watermelon',
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg',
    { salt: 'DGv6ra1nlYgDCS1FRnbzlw', privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' });
  assert.equal(b64u(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  // and the independent decryption reads it back with the example's browser key
  assert.equal(decrypt(out, unb64u('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94'), unb64u('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), unb64u('BTBZMqHH6r4Tts7J_aSIgg')), 'When I grow up, I want to be a watermelon');
});

test('random keys: encrypt here, decrypt independently (unicode, long)', () => {
  const b = browserKeys();
  for (const msg of ['{}', JSON.stringify({ title: 'Projekt · Überschrift ✓', body: 'x'.repeat(3000) })]) {
    const out = encryptPayload(msg, b64u(b.pub), b64u(b.auth));
    assert.equal(decrypt(out, b.priv, b.pub, b.auth), msg);
  }
  // fresh salt and key every time
  assert.notEqual(b64u(encryptPayload('a', b64u(b.pub), b64u(b.auth))), b64u(encryptPayload('a', b64u(b.pub), b64u(b.auth))));
  // a wrong auth secret fails the tag check
  const out = encryptPayload('secret', b64u(b.pub), b64u(b.auth));
  assert.throws(() => decrypt(out, b.priv, b.pub, crypto.randomBytes(16)));
});

test('VAPID: ES256 JWT for the endpoint origin, at most 12 h, verifiable with k=', () => {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const keys = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
  const h = vapidAuth('https://push.example.net/wpush/v2/abc?x=1', keys, 'mailto:admin@localhost');
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(h);
  assert.ok(m, h);
  assert.deepEqual(JSON.parse(unb64u(m[1])), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(unb64u(m[2]));
  assert.equal(claims.aud, 'https://push.example.net');
  assert.equal(claims.sub, 'mailto:admin@localhost');
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 12 * 3600);
  assert.equal(m[4], keys.publicKey);
  const pub = unb64u(m[4]);
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) } });
  const sig = unb64u(m[3]);
  assert.equal(sig.length, 64);
  assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, sig));
});

test('sendPush: a fake push service gets the right headers and a message the browser can read', async () => {
  const b = browserKeys();
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const keys = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
  let got = null, code = 201;
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    got = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    res.writeHead(code); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${srv.address().port}/push/abc`;
  const sub = { endpoint, keys: { p256dh: b64u(b.pub), auth: b64u(b.auth) } };
  try {
    const r = await sendPush(sub, { title: 'T', body: 'B' }, { keys, subject: 'mailto:admin@localhost', ttl: 60, urgency: 'high', topic: 'chat-1234' });
    assert.equal(r.status, 201);
    assert.equal(got.method, 'POST');
    assert.equal(got.headers.ttl, '60');
    assert.equal(got.headers.urgency, 'high');
    assert.equal(got.headers.topic, 'chat-1234');
    assert.equal(got.headers['content-encoding'], 'aes128gcm');
    assert.match(got.headers.authorization, /^vapid t=.+, k=/);
    assert.deepEqual(JSON.parse(decrypt(got.body, b.priv, b.pub, b.auth)), { title: 'T', body: 'B' });
    code = 410;
    assert.equal((await sendPush(sub, '{}', { keys, subject: 'mailto:admin@localhost' })).gone, true);
  } finally { srv.close(); }
});
