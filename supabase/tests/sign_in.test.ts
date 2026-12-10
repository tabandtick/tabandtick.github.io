// Logging in (functions/google-sign-in) and staying logged in (functions/google-token),
// as they're deployed, against a Supabase and a Google that are only here. What matters
// most: a refresh token never leaves the server, or is kept with more access than Tab &
// Tick asks for; and no one is logged out because something didn't answer. Needs no
// local server:
//   deno test -A supabase/tests/sign_in.test.ts

import { assertEquals, assertNotEquals } from 'jsr:@std/assert@1';
import { exportJWK, generateKeyPair, SignJWT } from 'npm:jose@5.9.6';

type Row = Record<string, unknown>;
const SCOPES = 'openid https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/userinfo.email';

// ---- Supabase: the google_tokens table, the signing key, and who a session is

const signing = await generateKeyPair('ES256');
const jwk = { ...(await exportJWK(signing.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
let rows: Row[] = [];
let down = '';        // requests with this in their address aren't answered ('' for all that are)
let user = 200;       // how Supabase answers when asked who a session is
const supabase = Deno.serve({ port: 0, hostname: '127.0.0.1', onListen() {} }, async (req) => {
  const url = new URL(req.url);
  if (down && req.url.includes(down)) return Response.json({ message: 'down' }, { status: 503 });
  if (url.pathname.endsWith('/jwks.json')) return Response.json({ keys: [jwk] });
  if (url.pathname === '/auth/v1/user') {
    if (user !== 200) return Response.json({ code: user, msg: 'no' }, { status: user });
    return Response.json({ id: 'user-1', aud: 'authenticated', identities: [{ provider: 'google', id: 'g-alex', identity_data: { sub: 'g-alex' } }] });
  }
  if (url.pathname !== '/rest/v1/google_tokens') return new Response('what?', { status: 404 });
  const wanted = [...url.searchParams].filter(([, value]) => value.startsWith('eq.'));
  const found = rows.filter((row) => wanted.every(([column, value]) => row[column] === value.slice(3)));
  if (req.method === 'GET') return Response.json(found);
  if (req.method === 'DELETE') rows = rows.filter((row) => !found.includes(row));
  if (req.method === 'PATCH') {
    const change = await req.json();
    for (const row of found) Object.assign(row, change);
  }
  if (req.method === 'POST') { // an upsert
    const row = await req.json(), old = rows.find((r) => r.google_sub === row.google_sub);
    if (old) Object.assign(old, row);
    else rows.push(row);
    return new Response(null, { status: 201 });
  }
  return new Response(null, { status: 204 });
});
const url = 'http://127.0.0.1:' + supabase.addr.port;
for (const [name, value] of Object.entries({
  SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: 'service', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret',
  TOKEN_KEY: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
})) Deno.env.set(name, value);

// ---- Google's token endpoint

let asked: Record<string, string>[] = [];
let google: Row | 'unreached' = {};
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (String(input) !== 'https://oauth2.googleapis.com/token') return realFetch(input, init);
  if (google === 'unreached') return Promise.reject(new TypeError('network'));
  asked.push(Object.fromEntries(init!.body as URLSearchParams));
  return Promise.resolve(Response.json(google));
};
const idToken = 'x.' + btoa(JSON.stringify({ sub: 'g-alex', email: 'alex@example.com' })) + '.y';

// ---- The functions themselves: what each would serve

type Handler = (req: Request) => Promise<Response>;
async function functionAt(name: string): Promise<Handler> {
  let handler: Handler | null = null;
  const serve = Deno.serve;
  Object.assign(Deno, { serve: (h: Handler) => { handler = h; } });
  await import('../functions/' + name + '/index.ts');
  Object.assign(Deno, { serve });
  return handler!;
}
const signIn = await functionAt('google-sign-in'), token = await functionAt('google-token');
const { open, seal } = await import('../functions/_shared/common.ts');

async function answer(work: Promise<Response>): Promise<{ status: number; body: Row }> {
  const response = await work;
  return { status: response.status, body: await response.json() };
}
const signingIn = (body: unknown) =>
  answer(signIn(new Request('http://x/', { method: 'POST', body: JSON.stringify(body), headers: { Origin: 'https://tabandtick.com' } })));
const session = (expires = 3600) =>
  new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'ES256', kid: 'k1' }).setSubject('user-1')
    .setIssuer(url + '/auth/v1').setAudience('authenticated').setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + expires).sign(signing.privateKey);
const renewing = async (jwt?: string) =>
  answer(token(new Request('http://x/', { method: 'POST', headers: { Authorization: 'Bearer ' + (jwt ?? await session()) } })));

// A row as it's kept: with the hour-long token last made from it
const kept = async (more: Row = {}): Promise<Row> => ({
  google_sub: 'g-alex', refresh_token: await seal('refresh-old'), scopes: SCOPES,
  access_token: await seal('access-old'), access_until: '2099-01-01T00:00:00Z', ...more,
});
const opened = () => open(rows[0].refresh_token as string);

function test(name: string, fn: () => Promise<void>) {
  Deno.test({ name, sanitizeResources: false, sanitizeOps: false, fn: async () => {
    const { error, warn } = console;
    Object.assign(console, { error() {}, warn() {} }); // what goes wrong here is meant to
    rows = [], asked = [], down = '', user = 200, google = {};
    try { await fn(); } finally { Object.assign(console, { error, warn }); }
  } });
}

// ---- Logging in

test('logging in: the code is swapped for Google’s tokens, and the refresh token kept, encrypted', async () => {
  google = { access_token: 'access-1', expires_in: 3599, refresh_token: 'refresh-1', scope: SCOPES, id_token: idToken };
  const { status, body } = await signingIn({ code: 'code-1' });
  assertEquals([status, body], [200, { access_token: 'access-1', expires_in: 3599, scope: SCOPES, id_token: idToken, kept: true }]); // not the refresh token
  assertEquals(asked, [{ client_id: 'client', client_secret: 'secret', code: 'code-1', grant_type: 'authorization_code', redirect_uri: 'postmessage' }]);
  assertEquals([rows.length, rows[0].google_sub, rows[0].scopes], [1, 'g-alex', SCOPES]);
  assertEquals(JSON.stringify(rows).includes('refresh-1'), false);
  assertEquals(await opened(), 'refresh-1');
});

test('logging in again, having agreed again: the new refresh token replaces the old', async () => {
  rows = [await kept()];
  google = { access_token: 'access-1', refresh_token: 'refresh-1', scope: SCOPES, id_token: idToken };
  assertEquals((await signingIn({ code: 'c' })).body.kept, true);
  assertEquals([rows.length, await opened()], [1, 'refresh-1']);
  assertEquals([rows[0].access_token, rows[0].access_until], [null, null]); // made from the old one, which may have been revoked
});

test('logging in again otherwise: the refresh token kept from before goes on', async () => {
  rows = [await kept()];
  google = { access_token: 'access-1', scope: SCOPES, id_token: idToken };
  assertEquals((await signingIn({ code: 'c' })).body.kept, true);
  assertEquals(await opened(), 'refresh-old');
});

test('no refresh token, and none kept: Tab & Tick is told, to ask again', async () => {
  google = { access_token: 'access-1', scope: SCOPES, id_token: idToken };
  assertEquals((await signingIn({ code: 'c' })).body.kept, false);
  assertEquals(rows, []);
});

test('a token with more access than Tab & Tick asks for is never kept', async () => {
  rows = [await kept()];
  google = { access_token: 'access-1', refresh_token: 'refresh-1', scope: SCOPES + ' https://www.googleapis.com/auth/chromewebstore', id_token: idToken };
  const { status, body } = await signingIn({ code: 'c' });
  assertEquals([status, body.access_token, body.kept], [200, 'access-1', false]);
  assertEquals(rows, []);
});

test('where Google sends the code: only Tab & Tick’s own places, and the app’s secret goes with it', async () => {
  google = { access_token: 'access-1', refresh_token: 'refresh-1', scope: SCOPES, id_token: idToken };
  assertEquals(await signingIn({ code: 'c', redirect_uri: 'https://evil.example/' }), { status: 400, body: { error: 'redirect' } });
  assertEquals(await signingIn({ code: 'c', redirect_uri: '' }), { status: 400, body: { error: 'redirect' } });
  assertEquals(await signingIn({}), { status: 400, body: { error: 'no_code' } });
  assertEquals(asked, []); // Google wasn't asked
  const secret = 'a'.repeat(64);
  assertEquals((await signingIn({ code: 'c', redirect_uri: 'https://tabandtick.com/signed-in/', code_verifier: secret })).status, 200);
  assertEquals([asked[0].redirect_uri, asked[0].code_verifier], ['https://tabandtick.com/signed-in/', secret]);
});

test('a code Google won’t take', async () => {
  google = { error: 'invalid_grant', error_description: 'Bad Request' };
  assertEquals(await signingIn({ code: 'used' }), { status: 400, body: { error: 'invalid_grant', reason: 'Bad Request' } });
  assertEquals(rows, []);
});

test('logging in when the database doesn’t answer is an error, not a refresh token that’s missing', async () => {
  down = 'google_tokens';
  google = { access_token: 'access-1', refresh_token: 'refresh-1', scope: SCOPES, id_token: idToken };
  assertEquals(await signingIn({ code: 'c' }), { status: 500, body: { error: 'server' } });
  google = { access_token: 'access-1', scope: SCOPES, id_token: idToken };
  assertEquals(await signingIn({ code: 'c' }), { status: 500, body: { error: 'server' } });
});

test('only Tab & Tick’s own sites may ask from a browser', async () => {
  const from = async (origin: string) => (await signIn(new Request('http://x/', { method: 'OPTIONS', headers: { Origin: origin } }))).headers.get('Access-Control-Allow-Origin');
  assertEquals(await from('https://tabandtick.com'), 'https://tabandtick.com');
  assertEquals(await from('chrome-extension://amidicalcieolbecimlogomhnokopigp'), 'chrome-extension://amidicalcieolbecimlogomhnokopigp');
  for (const other of ['https://evil.example', 'https://tabandtick.com.evil.example']) assertNotEquals(await from(other), other);
  assertEquals((await answer(signIn(new Request('http://x/')))).status, 405);
  assertEquals((await answer(token(new Request('http://x/')))).status, 405);
});

// ---- Staying logged in

test('a fresh token, from your own refresh token', async () => {
  rows = [await kept({ user_id: 'user-1', last_used_at: 'before' }), await kept({ google_sub: 'g-sam', user_id: 'user-2', refresh_token: await seal('refresh-sam') })];
  google = { access_token: 'access-2', expires_in: 3599, scope: SCOPES };
  assertEquals(await renewing(), { status: 200, body: { access_token: 'access-2', expires_in: 3599, scope: SCOPES } });
  assertEquals(asked, [{ client_id: 'client', client_secret: 'secret', grant_type: 'refresh_token', refresh_token: 'refresh-old' }]);
  await settled(() => rows[0].last_used_at !== 'before');
});

test('the first time, it’s found by the Google account, and linked to the person', async () => {
  rows = [await kept(), await kept({ google_sub: 'g-sam', user_id: 'user-2' })];
  google = { access_token: 'access-2', scope: SCOPES };
  assertEquals((await renewing()).status, 200);
  await settled(() => rows[0].user_id === 'user-1');
  assertEquals(rows[1].user_id, 'user-2');
});

test('no session, or one that’s expired: signed out, and Google isn’t asked', async () => {
  rows = [await kept({ user_id: 'user-1' })];
  const out = { status: 401, body: { error: 'signed_out' } };
  assertEquals(await renewing(''), out);
  assertEquals(await renewing('nonsense'), out);
  assertEquals(await renewing(await session(-60)), out);
  assertEquals([asked, rows.length], [[], 1]);
});

test('no refresh token kept: signed out', async () => {
  rows = [await kept({ google_sub: 'g-sam', user_id: 'user-2' })];
  assertEquals(await renewing(), { status: 401, body: { error: 'signed_out' } });
  user = 403; // Supabase no longer knows the session
  assertEquals(await renewing(), { status: 401, body: { error: 'signed_out' } });
  assertEquals(asked, []);
});

test('Google won’t renew it, or it has more access than Tab & Tick asks for: signed out, and it’s deleted', async () => {
  for (const said of [{ error: 'invalid_grant' }, { access_token: 'access-2', scope: SCOPES + ' https://www.googleapis.com/auth/drive' }]) {
    rows = [await kept({ user_id: 'user-1' })];
    google = said;
    assertEquals(await renewing(), { status: 401, body: { error: 'signed_out' } });
    assertEquals(rows, []);
  }
});

test('anything that doesn’t answer is an error, not being signed out', async () => {
  const not = async (what: string) => {
    const { status, body } = await renewing();
    assertEquals([what, status >= 500, body.error === 'signed_out', rows.length], [what, true, false, 1]);
  };
  rows = [await kept({ user_id: 'user-1' })];
  google = 'unreached';
  await not('Google');
  google = { error: 'temporarily_unavailable' };
  await not('Google, busy');
  down = 'google_tokens';
  await not('the database');
  rows = [await kept()]; // not linked yet, so it's looked for twice
  down = 'google_sub=eq.';
  await not('the database, the second time');
  down = '/auth/v1/user';
  await not('who the session is');
});

// What's done after replying
async function settled(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assertEquals(done(), true);
}
