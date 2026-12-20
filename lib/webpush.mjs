// Web Push without a library: VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291),
// using node:crypto only. A push service (Chrome's, Firefox's, Edge's...) is just an HTTPS URL
// the browser gave us; we POST an encrypted message to it and it wakes the phone.
import crypto from 'node:crypto';
import fs from 'node:fs';

export const b64u = (buf) => Buffer.from(buf).toString('base64url');
export const unb64u = (s) => Buffer.from(String(s || '').replace(/=+$/, ''), 'base64url');

// ---------- VAPID keys: one P-256 pair for this ChatLens, made once and kept ----------
export function loadVapidKeys(file) {
  try {
    const k = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (unb64u(k.publicKey).length === 65 && unb64u(k.privateKey).length === 32) return k;
  } catch { /* none yet */ }
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const k = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()), created: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(k), { mode: 0o600 });
  return k;
}

// The raw keys as a signing key (JWK: d is the private scalar, x/y the public point).
function signingKey(keys) {
  const pub = unb64u(keys.publicKey);
  return crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
}

// ---------- RFC 8292: the Authorization header that says the push comes from us ----------
// An ES256 JWT for the push service's origin, good for at most 12 hours (cached a while per origin).
const jwtCache = new Map(); // origin -> { exp, token }
export function vapidAuth(endpoint, keys, subject, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const hit = jwtCache.get(aud);
  if (hit && hit.key === keys.publicKey && hit.exp - now / 1000 > 3600) return `vapid t=${hit.token}, k=${keys.publicKey}`;
  const exp = Math.floor(now / 1000) + 12 * 3600 - 60;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp, sub: subject }));
  // ieee-p1363: the raw 64-byte r||s signature JWS wants (not DER).
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: signingKey(keys), dsaEncoding: 'ieee-p1363' });
  const token = `${head}.${body}.${b64u(sig)}`;
  jwtCache.set(aud, { exp, token, key: keys.publicKey });
  return `vapid t=${token}, k=${keys.publicKey}`;
}

// ---------- RFC 8291: encrypt the message for one browser ----------
// p256dh: the browser's public key; auth: its 16-byte secret (both base64url, from the subscription).
// One aes128gcm record: salt(16) | record size(4) | key id length(1) | our one-time public key(65) | ciphertext+tag.
// `fixed` ({ salt, privateKey }) is only for checking against the RFC's worked example.
export function encryptPayload(plaintext, p256dh, auth, fixed = null) {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('bad p256dh key');
  if (authSecret.length < 16) throw new Error('bad auth secret');
  const ecdh = crypto.createECDH('prime256v1');
  if (fixed?.privateKey) ecdh.setPrivateKey(unb64u(fixed.privateKey)); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = fixed?.salt ? unb64u(fixed.salt) : crypto.randomBytes(16);
  // IKM from the shared secret and the browser's auth secret, bound to both public keys.
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const data = Buffer.concat([Buffer.from(plaintext), Buffer.from([2])]); // 0x02: the last (only) record
  const rs = 4096;
  if (data.length + 16 > rs) throw new Error('push message too long');
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(rs, 16);
  head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, ct]);
}

// ---------- sending ----------
// sub: { endpoint, keys: { p256dh, auth } }. Resolves { status, ok, gone, text }.
// gone: the push service says the subscription no longer exists (drop it).
export async function sendPush(sub, payload, { keys, subject, ttl = 4 * 3600, urgency = 'normal', topic, timeoutMs = 15000 } = {}) {
  const body = encryptPayload(typeof payload === 'string' ? payload : JSON.stringify(payload), sub.keys.p256dh, sub.keys.auth);
  const headers = {
    TTL: String(Math.max(0, Math.round(ttl))), Urgency: urgency,
    'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
    Authorization: vapidAuth(sub.endpoint, keys, subject),
  };
  // Topic: a newer message for the same chat replaces one still waiting on the push service.
  if (topic) headers.Topic = String(topic).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  const r = await fetch(sub.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) });
  const text = r.ok ? '' : (await r.text().catch(() => '')).slice(0, 300);
  return { status: r.status, ok: r.ok, gone: r.status === 404 || r.status === 410, text };
}
