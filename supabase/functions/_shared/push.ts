// Sending a notification to a phone or a browser, through its maker's push service:
//   web      the browser's own (Chrome's, Safari's, Firefox's), with Web Push (RFC 8030),
//            the message encrypted for that browser alone (RFC 8291) and the server
//            named by its VAPID key (RFC 8292)
//   ios      Apple's (APNs), with Tab & Tick's key from Apple
//   android  Google's (Firebase Cloud Messaging), with Tab & Tick's Firebase project
// Used by reminders.ts. Each answers 'sent', 'gone' (the device no longer takes them:
// forget it) or 'failed' (try again later).

export type Message = { title: string; body: string; tag: string; list?: string; task?: string };
export type Outcome = 'sent' | 'gone' | 'failed';
export type Device = { kind: 'web' | 'ios' | 'android'; address: string; keys?: { p256dh: string; auth: string } | null };
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const text = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

export function b64url(bytes: Bytes): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Bytes {
  const plain = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(plain + '='.repeat((4 - (plain.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

function join(...parts: Bytes[]): Bytes {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

// HKDF (RFC 5869) with SHA-256, for at most 32 bytes
async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, join(info, new Uint8Array([1])))).slice(0, length);
}

// A JSON Web Token signed with ES256 (an EC P-256 key) or RS256 (an RSA key)
async function jwt(header: Record<string, unknown>, claims: Record<string, unknown>, key: CryptoKey): Promise<string> {
  const head = b64url(text.encode(JSON.stringify(header))) + '.' + b64url(text.encode(JSON.stringify(claims)));
  const how = key.algorithm.name === 'ECDSA' ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'RSASSA-PKCS1-v1_5' };
  return head + '.' + b64url(new Uint8Array(await crypto.subtle.sign(how, key, text.encode(head))));
}

function pemBody(pem: string): Bytes {
  return Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
}

// ---- Web Push

// The server's VAPID key: { publicKey, privateKey } as base64url, the public key as the
// browser is given it (65 bytes, uncompressed) and the private one its 32-byte d
export type Vapid = { publicKey: string; privateKey: string; subject: string };

async function vapidKey(v: Vapid): Promise<CryptoKey> {
  const pub = fromB64url(v.publicKey);
  return await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', d: v.privateKey, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: true,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

// The message encrypted for one browser (RFC 8291, aes128gcm), in a single record.
// salt and the server's one-off key are made here, unless a test gives them.
export async function encrypt(payload: Bytes, p256dh: string, auth: string,
  given?: { salt: Bytes; keys: CryptoKeyPair }): Promise<Bytes> {
  const uaPublic = fromB64url(p256dh);
  const keys = given?.keys || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const theirs = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, keys.privateKey, 256));
  const ikm = await hkdf(fromB64url(auth), shared, join(text.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = given?.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, text.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, text.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, join(payload, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  new DataView(header.buffer).setUint32(16, 4096);
  header.set(salt);
  header[20] = asPublic.length;
  return join(header, asPublic, sealed);
}

export async function sendWeb(f: Fetch, v: Vapid, device: Device, message: Message): Promise<Outcome> {
  if (!device.keys) return 'gone';
  const url = new URL(device.address);
  const token = await jwt({ typ: 'JWT', alg: 'ES256' }, { aud: url.origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: v.subject }, await vapidKey(v));
  const body = await encrypt(text.encode(JSON.stringify(message)), device.keys.p256dh, device.keys.auth);
  const response = await f(device.address, {
    method: 'POST',
    headers: {
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: String(6 * 3600), Urgency: 'high', Topic: message.tag.replace(/[^\w-]/g, '').slice(0, 32) || 'tabandtick',
      Authorization: 'vapid t=' + token + ', k=' + v.publicKey,
    },
    body,
  });
  await response.body?.cancel();
  if (response.status === 404 || response.status === 410) return 'gone';
  return response.ok ? 'sent' : 'failed';
}

// ---- Apple (APNs)

export type Apple = { keyId: string; teamId: string; key: string; topic: string; sandbox?: boolean };
let appleToken: { value: string; until: number } | null = null;
let firebaseToken: { value: string; until: number } | null = null;

export async function sendApple(f: Fetch, a: Apple, device: Device, message: Message): Promise<Outcome> {
  if (!appleToken || appleToken.until < Date.now()) { // Apple wants a new one at least hourly, and not more than every 20 minutes
    const key = await crypto.subtle.importKey('pkcs8', pemBody(a.key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    appleToken = { value: await jwt({ alg: 'ES256', kid: a.keyId }, { iss: a.teamId, iat: Math.floor(Date.now() / 1000) }, key), until: Date.now() + 40 * 60000 };
  }
  const host = a.sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  const response = await f(host + '/3/device/' + encodeURIComponent(device.address), {
    method: 'POST',
    headers: {
      authorization: 'bearer ' + appleToken.value, 'apns-topic': a.topic, 'apns-push-type': 'alert', 'apns-priority': '10',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + 6 * 3600), 'apns-collapse-id': message.tag.slice(0, 64),
    },
    body: JSON.stringify({
      aps: { alert: { title: message.title, body: message.body }, sound: 'default', 'thread-id': 'reminders' },
      body: { list: message.list || '', task: message.task || '' }, // where the app's expo-notifications looks
    }),
  });
  const answer = await response.json().catch(() => ({}));
  if (response.status === 410 || answer.reason === 'BadDeviceToken' || answer.reason === 'Unregistered' || answer.reason === 'DeviceTokenNotForTopic') return 'gone';
  if (response.status === 403 && /Token/.test(answer.reason || '')) appleToken = null; // a new one next time
  return response.ok ? 'sent' : 'failed';
}

// For tests: the next message makes its tokens anew
export function forgetPushTokens(): void {
  appleToken = null;
  firebaseToken = null;
}

// ---- Google (Firebase Cloud Messaging)

// The Firebase project's service account, as Google gives it (JSON)
export type Firebase = { project_id: string; client_email: string; private_key: string };

async function firebaseAccess(f: Fetch, fb: Firebase): Promise<string | null> {
  if (firebaseToken && firebaseToken.until > Date.now()) return firebaseToken.value;
  const key = await crypto.subtle.importKey('pkcs8', pemBody(fb.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const assertion = await jwt({ alg: 'RS256', typ: 'JWT' }, {
    iss: fb.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }, key);
  const response = await f('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  });
  const answer = await response.json().catch(() => ({}));
  if (!answer.access_token) return null;
  firebaseToken = { value: answer.access_token, until: Date.now() + ((answer.expires_in || 3600) - 300) * 1000 };
  return firebaseToken.value;
}

export async function sendAndroid(f: Fetch, fb: Firebase, device: Device, message: Message): Promise<Outcome> {
  const access = await firebaseAccess(f, fb);
  if (!access) return 'failed';
  const response = await f('https://fcm.googleapis.com/v1/projects/' + encodeURIComponent(fb.project_id) + '/messages:send', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        token: device.address,
        notification: { title: message.title, body: message.body },
        data: { list: message.list || '', task: message.task || '' },
        android: { priority: 'high', ttl: 6 * 3600 + 's', notification: { channel_id: 'reminders', tag: message.tag } },
      },
    }),
  });
  const answer = await response.json().catch(() => ({}));
  const code = answer?.error?.details?.find?.((d: { errorCode?: string }) => d.errorCode)?.errorCode || answer?.error?.status;
  if (response.status === 404 || code === 'UNREGISTERED') return 'gone';
  if (response.status === 401) firebaseToken = null;
  if (response.status === 400 && code === 'INVALID_ARGUMENT' && /token/i.test(answer?.error?.message || '')) return 'gone';
  return response.ok ? 'sent' : 'failed';
}
