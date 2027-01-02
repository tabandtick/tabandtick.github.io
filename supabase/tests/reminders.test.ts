// Reminders (functions/_shared/reminders.ts and push.ts): which tasks are due, what's
// sent for them, to which devices, and how, against Google Tasks in memory
// (fake_google.ts) and push services that only listen. Needs nothing else running:
//   deno test -A supabase/tests/reminders.test.ts

import { assert, assertEquals } from 'jsr:@std/assert@1';
import { FakeGoogle } from './fake_google.ts';
import { type Claimed, type ClaimedNotice, type ClaimedTask, type Deps, dueTasks, messagesFor, noticeMessage, reminderRequest, sendDue, sendNotices, sendTimed } from '../functions/_shared/reminders.ts';
import { b64url, type Device, encrypt, forgetPushTokens, fromB64url, type Message, sendAndroid, sendApple, sendWeb } from '../functions/_shared/push.ts';
import { allLists } from '../functions/_shared/keys.ts';
import { signOut } from '../functions/_shared/sign_out.ts';

const DAY = '2026-12-15';

async function account() {
  const fake = new FakeGoogle(), token = 'tok-alex';
  const mine = await fake.as(token, 'POST', 'users/@me/lists', { title: 'My Tasks' });
  const shop = await fake.as(token, 'POST', 'users/@me/lists', { title: 'Shopping' });
  const add = (list: string, title: string, extra: Record<string, unknown> = {}) => fake.as(token, 'POST', 'lists/' + list + '/tasks', { title, ...extra });
  const dentist = await add(mine.id, 'Dentist', { due: DAY + 'T00:00:00.000Z' });
  await add(mine.id, 'Tomorrow’s', { due: '2026-12-16T00:00:00.000Z' });
  await add(mine.id, 'Yesterday’s', { due: '2026-12-14T00:00:00.000Z' });
  await add(mine.id, 'No date');
  await add(mine.id, 'Done already', { due: DAY + 'T00:00:00.000Z', status: 'completed' });
  await add(mine.id, '  ', { due: DAY + 'T00:00:00.000Z' });
  const milk = await add(shop.id, 'Milk', { due: DAY + 'T00:00:00.000Z' });
  const on = (day: number) => ({ deadline: { date: { year: 2026, month: 12, day } } });
  const report = await add(shop.id, 'Report', { due: '2026-12-10T00:00:00.000Z', ...on(15) });
  await add(shop.id, 'Later', on(16));
  await add(shop.id, 'Done by its deadline', { ...on(15), status: 'completed' });
  await fake.as(token, 'PATCH', 'lists/' + mine.id + '/tasks/' + dentist.id, on(15)); // due and its deadline the same day: once
  const ask = (method: string, path: string, body?: unknown) => fake.google(method, path, token, body);
  return { fake, token, mine, shop, dentist, milk, report, ask };
}

Deno.test('the open tasks due that day, from every list', async () => {
  const { ask, mine, shop, dentist, milk, report } = await account();
  const due = await dueTasks(ask, DAY);
  assertEquals(due, [
    { list: mine.id, listTitle: 'My Tasks', task: dentist.id, title: 'Dentist' },
    { list: shop.id, listTitle: 'Shopping', task: milk.id, title: 'Milk' },
    { list: shop.id, listTitle: 'Shopping', task: report.id, title: 'Report', deadline: true }, // its deadline is that day
  ]);
  assertEquals(messagesFor([due![2]], DAY)[0].body, 'Deadline today · Shopping');
  assertEquals((await allLists(ask) as { lists: unknown[] }).lists.length, 2);
});

Deno.test('one reminder each for a few, and one naming them for more', () => {
  const t = (n: number) => ({ list: 'L' + (n % 2), listTitle: n % 2 ? 'Shopping' : '', task: 'T' + n, title: 'Task ' + n });
  assertEquals(messagesFor([t(1), t(2)], DAY), [
    { title: 'Task 1', body: 'Due today · Shopping', tag: 'task-T1', list: 'L1', task: 'T1' },
    { title: 'Task 2', body: 'Due today', tag: 'task-T2', list: 'L0', task: 'T2' },
  ]);
  assertEquals(messagesFor([1, 2, 3, 4, 5].map(t), DAY), [
    { title: '5 tasks due today', body: 'Task 1, Task 2, Task 3 and 2 more', tag: 'due-' + DAY, list: undefined },
  ]);
  assertEquals(messagesFor([], DAY), []);
  assertEquals(messagesFor([{ ...t(1), title: 'x'.repeat(300) }], DAY)[0].title.length, 200);
});

function server(fake: FakeGoogle, claims: Claimed[][], outcomes: Record<string, string> = {}) {
  const sent: string[] = [], again: string[] = [], forgotten: string[] = [];
  const d: Deps = {
    claim: () => Promise.resolve(claims.shift() || []),
    again: (ids) => { again.push(...ids); return Promise.resolve(); },
    forget: (ids) => { forgotten.push(...ids); return Promise.resolve(); },
    google: fake.google,
    token: (sub) => Promise.resolve(sub === 'g-alex' ? 'tok-alex' : sub === 'g-busy' ? 'tok-busy' : null),
    forgetToken: () => Promise.resolve(),
    send: (device: Device, message: Message) => {
      sent.push(device.address + ': ' + message.title);
      return Promise.resolve((outcomes[device.address] || 'sent') as 'sent');
    },
  };
  return { d, sent, again, forgotten };
}

const device = (id: string, sub: string | null, address = id, kind: Device['kind'] = 'ios'): Claimed =>
  ({ id, google_sub: sub, kind, address, keys: null, day: DAY });

Deno.test('every device whose time has come gets them, and Google is asked once for each account', async () => {
  const { fake } = await account();
  const { d, sent } = server(fake, [[device('phone', 'g-alex'), device('laptop', 'g-alex', 'laptop', 'web')]]);
  const before = fake.calls;
  assertEquals(await sendDue(d), { sent: 6, devices: 2 });
  assertEquals(sent, ['phone: Dentist', 'phone: Milk', 'phone: Report', 'laptop: Dentist', 'laptop: Milk', 'laptop: Report']);
  assertEquals(fake.calls - before, 6); // the lists; each list's tasks due, and its deadlines; and the one task whose deadline it is
});

Deno.test('a task with a time of its own is reminded of then, on each device, and not with the rest', async () => {
  const { fake, token, mine, shop, dentist, milk } = await account();
  const done = await fake.as(token, 'POST', 'lists/' + mine.id + '/tasks', { title: 'Done since', due: DAY + 'T00:00:00.000Z', status: 'completed' });
  const later = await fake.as(token, 'POST', 'lists/' + mine.id + '/tasks', { title: 'Another day', due: '2026-12-20T00:00:00.000Z' });
  const at = (reminder: string, list: string, task: string, id: string, address = id): ClaimedTask =>
    ({ reminder, id, google_sub: 'g-alex', tasklist: list, task, at_minute: 15 * 60 + 5, kind: 'ios', address, keys: null, day: DAY });
  const { d, sent, forgotten } = server(fake, [[device('phone', 'g-alex')]], { old: 'gone', away: 'failed' });
  const again: string[] = [], dropped: string[] = [], bodies: string[] = [];
  const claims = [[at('r1', shop.id, milk.id, 'phone'), at('r1', shop.id, milk.id, 'laptop'), at('r1', shop.id, milk.id, 'old'), at('r1', shop.id, milk.id, 'away'),
    at('r2', mine.id, done.id, 'phone'), at('r3', mine.id, 'gone-task', 'phone'), at('r4', mine.id, later.id, 'phone')]];
  d.claimTimed = () => Promise.resolve(claims.shift() || []);
  d.againTimed = (pairs) => { again.push(...pairs.map((p) => p.reminder + ' ' + p.id)); return Promise.resolve(); };
  d.dropTimed = (ids) => { dropped.push(...ids); return Promise.resolve(); };
  d.timed = () => Promise.resolve([milk.id]);
  const send = d.send;
  d.send = (dev, message) => { bodies.push(message.body); return send(dev, message); };
  assertEquals(await sendTimed(d), { sent: 2, devices: 7 });
  assertEquals(sent, ['phone: Milk', 'laptop: Milk', 'old: Milk', 'away: Milk']); // not the one done, gone, or due another day
  assertEquals(bodies[0], 'Due today at 15:05');
  assertEquals([forgotten, again, dropped.sort()], [['old'], ['r1 away'], ['r2', 'r3']]);
  sent.length = 0;
  await sendDue(d);
  assertEquals(sent, ['phone: Dentist', 'phone: Report']); // Milk has its own time; Report's deadline is still said
  void dentist;
});

Deno.test('a task can be reminded of days before its date, at its time, saying when it’s due; and still on its day', async () => {
  const { fake, token, mine, dentist } = await account();
  const add = async (title: string, due: string) => (await fake.as(token, 'POST', 'lists/' + mine.id + '/tasks', { title, due: due + 'T00:00:00.000Z' })).id as string;
  const tomorrow = await add('Pack', '2026-12-16'), nextWeek = await add('Flight', '2026-12-22'), newYear = await add('Party', '2027-01-01');
  const at = (reminder: string, task: string, days_before: number): ClaimedTask =>
    ({ reminder, id: 'phone', google_sub: 'g-alex', tasklist: mine.id, task, at_minute: 18 * 60, kind: 'ios', address: 'phone', keys: null, day: DAY, days_before });
  const { d, sent } = server(fake, [[device('phone', 'g-alex')]]);
  const claims = [[at('r1', tomorrow, 1), at('r2', nextWeek, 7), at('r3', dentist.id, 1), at('r4', tomorrow, 0)]];
  const bodies: string[] = [];
  d.claimTimed = () => Promise.resolve(claims.shift() || []);
  d.timed = () => Promise.resolve([]); // none on its day: those reminded of days before aren't left out of it (…_remind_days_before.sql)
  const send = d.send;
  d.send = (dev, message) => { bodies.push(message.title + ': ' + message.body); return send(dev, message); };
  assertEquals(await sendTimed(d), { sent: 2, devices: 4 });
  assertEquals(bodies, ['Pack: Due tomorrow', 'Flight: Due Tuesday 22 December']); // not Dentist, due today, nor Pack on its day, which is tomorrow
  claims.push([{ ...at('r5', newYear, 1), day: '2026-12-31' }]);
  bodies.length = 0;
  await sendTimed(d);
  assertEquals(bodies, ['Party: Due tomorrow'], 'into the next year');
  sent.length = 0;
  await sendDue(d);
  assert(sent.includes('phone: Dentist'), 'and on its day, with the rest');
});

Deno.test('a shared task given to someone else is theirs to be reminded of, deadline and all', async () => {
  const { fake, milk, report } = await account();
  const { d, sent } = server(fake, [[device('phone', 'g-alex')]]);
  d.elsewhere = (sub) => Promise.resolve(sub === 'g-alex' ? [milk.id, report.id] : []);
  await sendDue(d);
  assertEquals(sent, ['phone: Dentist']);
});

Deno.test('someone given a task is told on each of their devices, once, by whom and in which list', async () => {
  const { fake } = await account();
  const { d, sent, forgotten } = server(fake, [], { old: 'gone' });
  const notice = (n: number, address: string, extra: Partial<ClaimedNotice> = {}): ClaimedNotice =>
    ({ notice: n, device: 'dev-' + address, kind: 'android', address, keys: null, title: 'Wash up', list_title: 'Chores', by_name: 'Alex Morgan', list: 'gl-chores', task: 'g-a1', ...extra });
  const claims = [[notice(1, 'phone'), notice(1, 'old'), notice(2, 'phone', { title: '  ', by_name: '', list: 'cloud:c1', task: 'a2' })]];
  d.claimNotices = () => Promise.resolve(claims.shift() || []);
  const messages: Message[] = [];
  const send = d.send;
  d.send = (dev, message) => { messages.push(message); return send(dev, message); };
  assertEquals(await sendNotices(d), { sent: 2, devices: 3 });
  assertEquals(sent, ['phone: Wash up', 'old: Wash up', 'phone: A task']);
  assertEquals({ ...messages[0], tag: '' }, { title: 'Wash up', body: 'Assigned to you by Alex · Chores', tag: '', list: 'gl-chores', task: 'g-a1' });
  assertEquals([messages[2].body, messages[2].list, messages[2].task], ['Assigned to you · Chores', 'cloud:c1', 'a2']);
  assertEquals(forgotten, ['dev-old']);
  // Tagged by its task, so the same task told of again replaces it, and another doesn't
  assert(/^assigned-[0-9a-f]{8}$/.test(messages[0].tag), messages[0].tag);
  assertEquals(messages[1].tag, messages[0].tag);
  assert(messages[2].tag !== messages[0].tag);
  assertEquals(noticeMessage(notice(9, 'phone')).tag, messages[0].tag);
});

Deno.test('tasks given together go as one push, naming the newest and how many more, opening the list', async () => {
  const { fake } = await account();
  const { d, sent } = server(fake, []);
  const group = (n: number, address: string, extra: Partial<ClaimedNotice> = {}): ClaimedNotice =>
    ({ notice: n, device: 'dev-' + address, kind: 'ios', address, keys: null, title: 'Wash up', list_title: 'Food shop', by_name: 'Alex Morgan',
      list: 'cloud:f1', task: 'a12', by_user: 'u-alex', tasks: 12, ...extra });
  const claims = [[group(12, 'phone'), group(12, 'laptop'), group(15, 'phone', { list: 'cloud:f2', list_title: 'Chores', tasks: 2, title: 'Hoover' })]];
  d.claimNotices = () => Promise.resolve(claims.shift() || []);
  const messages: Message[] = [];
  const send = d.send;
  d.send = (dev, message) => { messages.push(message); return send(dev, message); };
  assertEquals(await sendNotices(d), { sent: 3, devices: 3 });
  assertEquals(sent, ['phone: Wash up and 11 more', 'laptop: Wash up and 11 more', 'phone: Hoover and 1 more']);
  assertEquals({ ...messages[0], tag: '' }, { title: 'Wash up and 11 more', body: 'Assigned to you by Alex · Food shop', tag: '', list: 'cloud:f1', task: undefined });
  // A later lot from Alex in Food shop shows as well, rather than quietly replacing this one
  // (it may not have been seen); so do Chores' and a single task's
  const later = noticeMessage(group(40, 'phone', { tasks: 3, title: 'Bread', task: 'a40' }));
  assertEquals(later.title, 'Bread and 2 more');
  assert(later.tag !== messages[0].tag);
  // The same lot sent again (to another device, or claimed again) has the same tag
  assertEquals(noticeMessage(group(12, 'laptop')).tag, messages[0].tag);
  assert(messages[2].tag !== messages[0].tag);
  assert(noticeMessage(group(12, 'phone', { tasks: 1 })).tag !== messages[0].tag);
  // A single task's tag is the server's id for it, which stays the same once the person's
  // Google list has it (and so task changes to Google's id)
  const one = noticeMessage(group(12, 'phone', { tasks: 1, task: null, task_id: 'a12' }));
  assertEquals(noticeMessage(group(13, 'phone', { tasks: 1, list: 'gl-food', task: 'g-a12', task_id: 'a12' })).tag, one.tag);
  assertEquals(noticeMessage(group(12, 'phone', { title: 'x'.repeat(300) })).title.length, 150 + ' and 11 more'.length);
  // As the claim was before (no tasks or by_user): one push for each task
  const old = noticeMessage({ ...group(12, 'phone'), tasks: undefined, by_user: undefined });
  assertEquals([old.title, old.task], ['Wash up', 'a12']);
});

Deno.test('notices are claimed until none are left, and not after their time is up', async () => {
  const { fake } = await account();
  const { d, sent } = server(fake, []);
  const one = (n: number): ClaimedNotice =>
    ({ notice: n, device: 'dev-' + n, kind: 'web', address: 'p' + n, keys: null, title: 'Task ' + n, list_title: '', by_name: '', list: 'cloud:c', task: 't' + n });
  const asked: number[] = [];
  const claims = [[one(1)], [one(2)], [], [one(3)]];
  d.claimNotices = (n) => { asked.push(n); return Promise.resolve(claims.shift() || []); };
  assertEquals(await sendNotices(d), { sent: 2, devices: 2 });
  assertEquals([sent, asked], [['p1: Task 1', 'p2: Task 2'], [20, 20, 20]]); // an empty claim means nothing more to send
  sent.length = 0;
  d.until = Date.now() - 1;
  assertEquals(await sendNotices(d), { sent: 0, devices: 0 });
  assertEquals([sent, claims.length], [[], 1]);
});

Deno.test('a device that no longer takes them is forgotten; one that couldn’t be reached is tried again', async () => {
  const { fake } = await account();
  const { d, forgotten, again } = server(fake, [[device('old', 'g-alex'), device('away', 'g-alex'), device('fine', 'g-alex')]], { old: 'gone', away: 'failed' });
  await sendDue(d);
  assertEquals(forgotten, ['old']);
  assertEquals(again, ['away']);
});

Deno.test('Google busy: tried again; no permission, or nothing due: nothing sent', async () => {
  const { fake } = await account();
  fake.busy = 10;
  const busy = server(fake, [[device('a', 'g-alex')]]);
  await sendDue(busy.d);
  assertEquals([busy.sent, busy.again], [[], ['a']]);
  fake.busy = 0;
  const none = server(fake, [[device('b', 'g-nobody'), device('c', null)], [device('d', 'g-busy')]]);
  await sendDue(none.d);
  assertEquals([none.sent, none.again, none.forgotten], [[], [], []]); // tok-busy has no lists, so nothing's due
});

Deno.test('a kind that isn’t set up yet sends nothing, and isn’t tried again', async () => {
  const { fake } = await account();
  const { d, again } = server(fake, [[device('p', 'g-alex')]], { p: 'off' });
  assertEquals((await sendDue(d)).sent, 0);
  assertEquals(again, []);
});

// ---- Web Push

Deno.test('a browser’s message is encrypted as RFC 8291’s own example', async () => {
  // RFC 8291, Appendix A
  const asPrivate = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
  const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const uaPublic = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
  const auth = 'BTBZMqHH6r4Tts7J_aSIgg', salt = 'DGv6ra1nlYgDCS1FRnbzlw';
  const pub = fromB64url(asPublic);
  const keys = {
    privateKey: await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: asPrivate, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33)), ext: true },
      { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', pub, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
  };
  const body = await encrypt(new TextEncoder().encode('When I grow up, I want to be a watermelon'), uaPublic, auth, { salt: fromB64url(salt), keys });
  assertEquals(b64url(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

async function vapidPair() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { pair, vapid: { publicKey: b64url(raw), privateKey: jwk.d!, subject: 'https://tabandtick.com/support/' } };
}

async function verifies(token: string, key: CryptoKey, how: AlgorithmIdentifier | EcdsaParams): Promise<Record<string, unknown>> {
  const [head, claims, sig] = token.split('.');
  assert(await crypto.subtle.verify(how, key, fromB64url(sig), new TextEncoder().encode(head + '.' + claims)), 'signed');
  return JSON.parse(new TextDecoder().decode(fromB64url(claims)));
}

Deno.test('a browser’s push service gets the message, named by the server’s VAPID key; 410 means forget it', async () => {
  const { pair, vapid } = await vapidPair();
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const p256dh = b64url(new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey)));
  const seen: { url: string; init: RequestInit }[] = [];
  let status = 201;
  const f = (url: string, init: RequestInit) => { seen.push({ url, init }); return Promise.resolve(new Response(null, { status })); };
  const browser: Device = { kind: 'web', address: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh, auth: b64url(crypto.getRandomValues(new Uint8Array(16))) } };
  const message = { title: 'Dentist', body: 'Due today', tag: 'task-T1', list: 'L1', task: 'T1' };
  assertEquals(await sendWeb(f, vapid, browser, message), 'sent');
  const headers = seen[0].init.headers as Record<string, string>;
  assertEquals([seen[0].url, headers['Content-Encoding'], headers.Topic], [browser.address, 'aes128gcm', 'task-T1']);
  const [, t, k] = headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/)!;
  assertEquals(k, vapid.publicKey);
  const claims = await verifies(t, pair.publicKey, { name: 'ECDSA', hash: 'SHA-256' });
  assertEquals([claims.aud, claims.sub], ['https://fcm.googleapis.com', 'https://tabandtick.com/support/']);
  status = 410;
  assertEquals(await sendWeb(f, vapid, browser, message), 'gone');
  status = 500;
  assertEquals(await sendWeb(f, vapid, browser, message), 'failed');
});

// ---- Apple and Google

function pem(bytes: ArrayBuffer): string {
  return '-----BEGIN PRIVATE KEY-----\n' + btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/(.{64})/g, '$1\n') + '\n-----END PRIVATE KEY-----\n';
}

Deno.test('an iPhone gets it through Apple, with Tab & Tick’s key; a token Apple no longer knows is forgotten', async () => {
  forgetPushTokens();
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const apple = { keyId: 'KEY123', teamId: 'TEAM456', key: pem(await crypto.subtle.exportKey('pkcs8', pair.privateKey)), topic: 'com.tabandtick.app' };
  const seen: { url: string; init: RequestInit }[] = [];
  let answer: [number, unknown] = [200, {}];
  const f = (url: string, init: RequestInit) => { seen.push({ url, init }); return Promise.resolve(new Response(JSON.stringify(answer[1]), { status: answer[0] })); };
  const phone: Device = { kind: 'ios', address: 'ab'.repeat(32) };
  assertEquals(await sendApple(f, apple, phone, { title: 'Dentist', body: 'Due today', tag: 'task-T1', list: 'L1', task: 'T1' }), 'sent');
  const headers = seen[0].init.headers as Record<string, string>;
  assertEquals([seen[0].url, headers['apns-topic'], headers['apns-push-type']], ['https://api.push.apple.com/3/device/' + phone.address, 'com.tabandtick.app', 'alert']);
  assertEquals(JSON.parse(seen[0].init.body as string), { aps: { alert: { title: 'Dentist', body: 'Due today' }, sound: 'default', 'thread-id': 'reminders' }, body: { list: 'L1', task: 'T1' } });
  const claims = await verifies(headers.authorization.replace('bearer ', ''), pair.publicKey, { name: 'ECDSA', hash: 'SHA-256' });
  assertEquals(claims.iss, 'TEAM456');
  answer = [400, { reason: 'BadDeviceToken' }];
  assertEquals(await sendApple(f, apple, phone, { title: 'x', body: '', tag: 't' }), 'gone');
  answer = [410, { reason: 'Unregistered' }];
  assertEquals(await sendApple(f, apple, phone, { title: 'x', body: '', tag: 't' }), 'gone');
  answer = [503, {}];
  assertEquals(await sendApple(f, apple, phone, { title: 'x', body: '', tag: 't' }), 'failed');
});

Deno.test('an Android phone gets it through Firebase, as its service account; an unregistered one is forgotten', async () => {
  forgetPushTokens();
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const firebase = { project_id: 'tabandtick', client_email: 'push@tabandtick.iam.gserviceaccount.com', private_key: pem(await crypto.subtle.exportKey('pkcs8', pair.privateKey)) };
  const seen: { url: string; init: RequestInit }[] = [];
  let sendAnswer: [number, unknown] = [200, { name: 'm1' }];
  const f = (url: string, init: RequestInit) => {
    seen.push({ url, init });
    if (url.startsWith('https://oauth2')) return Promise.resolve(new Response(JSON.stringify({ access_token: 'fcm-access', expires_in: 3600 })));
    return Promise.resolve(new Response(JSON.stringify(sendAnswer[1]), { status: sendAnswer[0] }));
  };
  const phone: Device = { kind: 'android', address: 'fcm-token-' + 'x'.repeat(30) };
  assertEquals(await sendAndroid(f, firebase, phone, { title: 'Dentist', body: 'Due today', tag: 'task-T1', list: 'L1', task: 'T1' }), 'sent');
  const assertion = new URLSearchParams(seen[0].init.body as string).get('assertion')!;
  const claims = await verifies(assertion, pair.publicKey, { name: 'RSASSA-PKCS1-v1_5' });
  assertEquals([claims.iss, claims.scope], [firebase.client_email, 'https://www.googleapis.com/auth/firebase.messaging']);
  assertEquals(seen[1].url, 'https://fcm.googleapis.com/v1/projects/tabandtick/messages:send');
  assertEquals((seen[1].init.headers as Record<string, string>).authorization, 'Bearer fcm-access');
  const sent = JSON.parse(seen[1].init.body as string).message;
  assertEquals([sent.token, sent.notification, sent.data, sent.android.notification], [phone.address, { title: 'Dentist', body: 'Due today' }, { list: 'L1', task: 'T1' }, { channel_id: 'reminders', tag: 'task-T1' }]);
  sendAnswer = [404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }];
  assertEquals(await sendAndroid(f, firebase, phone, { title: 'x', body: '', tag: 't' }), 'gone');
  assertEquals(seen.filter((s) => s.url.startsWith('https://oauth2')).length, 1); // its access is kept for the hour
});

// ---- A signed-in page saying where reminders go, and when

function fakeDb() {
  const tables: Record<string, Record<string, unknown>[]> = { reminder_devices: [], reminder_settings: [], google_tokens: [], google_copies: [], voice_keys: [], sessions: [] };
  const query = (table: string) => {
    const tests: [string, unknown][] = [];
    let deleting = false;
    const matching = () => tables[table].filter((row) => tests.every(([c, v]) => row[c] === v));
    const q = {
      select: () => q,
      limit: () => q,
      eq: (c: string, v: unknown) => { tests.push([c, v]); return q; },
      delete: () => { deleting = true; return q; },
      upsert: (row: Record<string, unknown>, o: { onConflict: string }) => {
        const keys = o.onConflict.split(',');
        const found = tables[table].find((r) => keys.every((k) => r[k] === row[k]));
        if (found) Object.assign(found, row);
        else tables[table].push({ ...(table === 'reminder_settings' ? { turned_on: true, at_minute: 540, tell_assigned: true, tell_shared: true } : {}), ...row }); // the columns' defaults
        return Promise.resolve({ error: null });
      },
      maybeSingle: () => Promise.resolve({ data: matching()[0] || null, error: null }),
      then: (done: (a: unknown) => unknown) => {
        const found = matching();
        if (deleting) tables[table] = tables[table].filter((row) => !found.includes(row));
        return Promise.resolve({ data: found, error: null }).then(done);
      },
    };
    return q;
  };
  // deno-lint-ignore no-explicit-any
  return { tables, db: { from: query, rpc: (name: string, args: Record<string, unknown>) => Promise.resolve({ error: null,
    data: name === 'logged_in_elsewhere' ? tables.sessions.some((s) => s.user_id === args.u && s.id !== args.this) : 'g-u1' }) } as any };
}

Deno.test('a page says this device takes reminders, and the account’s choice; on at 9:00 to start; and whether the server may read its tasks', async () => {
  const { tables, db } = fakeDb();
  const web = { kind: 'web', address: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }, zone: 'Europe/London' };
  assertEquals(await reminderRequest(db, 'u1', { device: web }), { status: 200, body: { on: true, at: 540, assigned: true, shared: true, allowed: false } });
  tables.google_tokens.push({ google_sub: 'g-u1' });
  assertEquals(await reminderRequest(db, 'u1', { device: { ...web, zone: 'America/New_York' } }), { status: 200, body: { on: true, at: 540, assigned: true, shared: true, allowed: true } });
  assertEquals(tables.reminder_devices.map((r) => [r.user_id, r.kind, r.time_zone]), [['u1', 'web', 'America/New_York']]); // the same browser, moved
  assertEquals(await reminderRequest(db, 'u1', { on: false, at: 450 }), { status: 200, body: { on: false, at: 450, assigned: true, shared: true, allowed: true } });
  assertEquals(await reminderRequest(db, 'u1', { at: 480 }), { status: 200, body: { on: false, at: 480, assigned: true, shared: true, allowed: true } });
  await reminderRequest(db, 'u1', { forget: { kind: 'web', address: web.address } });
  assertEquals(tables.reminder_devices.length, 0);
});

Deno.test('being told when someone assigns you a task has a switch of its own, on to start, apart from reminders', async () => {
  const { tables, db } = fakeDb();
  const answer = async (body: unknown) => ((await reminderRequest(db, 'u1', body)).body as { on: boolean; at: number; assigned: boolean });
  const choice = (a: { on: boolean; at: number; assigned: boolean }) => [a.on, a.at, a.assigned];
  assertEquals(choice(await answer({})), [true, 540, true]); // nobody's chosen: both on
  assertEquals(choice(await answer({ assigned: false })), [true, 540, false]); // reminders stay on
  assertEquals(tables.reminder_settings.map((r) => [r.turned_on, r.at_minute, r.tell_assigned]), [[true, 540, false]]);
  assertEquals(choice(await answer({ on: false, at: 450 })), [false, 450, false]);
  assertEquals(choice(await answer({ on: true })), [true, 450, false]); // a page from before the switch: not told still
  assertEquals(choice(await answer({ assigned: true })), [true, 450, true]);
  assertEquals(choice(await answer({ on: false })), [false, 450, true]); // reminders off: still told
  assertEquals(choice(await answer({ on: true, at: 600, assigned: false })), [true, 600, false]); // all at once
  assertEquals((await reminderRequest(db, 'u1', { assigned: 'no' })).status, 400);
  assertEquals((await reminderRequest(db, 'u1', { assigned: null })).status, 400);
  assertEquals(choice(await answer({})), [true, 600, false]); // the refused changed nothing
});

Deno.test('being told when someone shares a list with you has a switch of its own too, on to start', async () => {
  const { tables, db } = fakeDb();
  const answer = async (body: unknown) => ((await reminderRequest(db, 'u1', body)).body as { on: boolean; assigned: boolean; shared: boolean });
  const choice = (a: { on: boolean; assigned: boolean; shared: boolean }) => [a.on, a.assigned, a.shared];
  assertEquals(choice(await answer({})), [true, true, true]); // nobody's chosen
  assertEquals(choice(await answer({ shared: false })), [true, true, false]); // the others stay as they were
  assertEquals(tables.reminder_settings.map((r) => r.tell_shared), [false]);
  assertEquals(choice(await answer({ on: false, assigned: false })), [false, false, false]); // a page from before it changes nothing of it
  assertEquals(choice(await answer({ shared: true })), [false, false, true]);
  assertEquals((await reminderRequest(db, 'u1', { shared: 'yes' })).status, 400);
  assertEquals(choice(await answer({})), [false, false, true]); // the refused changed nothing
});

Deno.test('only real push addresses, phone tokens and time zones are taken', async () => {
  const { tables, db } = fakeDb();
  const bad = [
    { kind: 'web', address: 'https://example.com/push', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }, zone: 'Europe/London' }, // not a push service
    { kind: 'web', address: 'http://fcm.googleapis.com/x', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }, zone: 'Europe/London' },
    { kind: 'web', address: 'https://fcm.googleapis.com/x', zone: 'Europe/London' }, // no keys
    { kind: 'ios', address: 'not-hex', zone: 'Europe/London' },
    { kind: 'ios', address: 'ab'.repeat(32), zone: 'Mars/Olympus' },
    { kind: 'fax', address: 'ab'.repeat(32), zone: 'Europe/London' },
  ];
  for (const device of bad) assertEquals((await reminderRequest(db, 'u1', { device })).status, 400);
  assertEquals((await reminderRequest(db, 'u1', { at: 1440 })).status, 400);
  assertEquals((await reminderRequest(db, 'u1', { on: 'yes' })).status, 400);
  assertEquals(tables.reminder_devices.length + tables.reminder_settings.length, 0);
  assertEquals((await reminderRequest(db, 'u1', { device: { kind: 'ios', address: 'ab'.repeat(32), zone: 'Europe/London' } })).status, 200);
  assertEquals((await reminderRequest(db, 'u1', { device: { kind: 'android', address: 'fcm:' + 'x'.repeat(40), zone: 'Asia/Kolkata' } })).status, 200);
});

Deno.test('logging out of one device: it takes no more reminders, and the server keeps its permission while another does', async () => {
  const { tables, db } = fakeDb();
  const phone = { kind: 'ios', address: 'ab'.repeat(32), zone: 'Europe/London' };
  const web = { kind: 'web', address: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }, zone: 'Europe/London' };
  await reminderRequest(db, 'u1', { device: phone });
  await reminderRequest(db, 'u1', { device: web });
  tables.google_tokens.push({ google_sub: 'g-u1' });
  assertEquals(await signOut(db, 'u1', 'g-u1', { device: { kind: 'web', address: web.address } }), { kept: true });
  assertEquals([tables.reminder_devices.map((r) => r.kind), tables.google_tokens.length], [['ios'], 1]);
  await reminderRequest(db, 'u1', { on: false });
  // Turned off: nothing needs it (being told of tasks given to you, still on, doesn't read Google)
  assertEquals(await signOut(db, 'u1', 'g-u1', {}), { kept: false });
  assertEquals(tables.google_tokens.length, 0);
  tables.google_tokens.push({ google_sub: 'g-u1' });
  await reminderRequest(db, 'u1', { on: true });
  assertEquals(await signOut(db, 'u1', 'g-u1', { device: phone }), { kept: false }); // the last one
  assertEquals([tables.reminder_devices.length, tables.google_tokens.length], [0, 0]);
  tables.google_tokens.push({ google_sub: 'g-u1' });
  tables.sessions.push({ id: 's-laptop', user_id: 'u1' }, { id: 's-desk', user_id: 'u1' }, { id: 's-other', user_id: 'u2' });
  assertEquals(await signOut(db, 'u1', 'g-u1', {}, 's-laptop'), { kept: true }); // still logged in at the desk
  assertEquals(tables.google_tokens.length, 1);
  tables.sessions = tables.sessions.filter((s) => s.id !== 's-laptop');
  assertEquals(await signOut(db, 'u1', 'g-u1', {}, 's-desk'), { kept: false }); // the last; someone else's doesn't count
  tables.google_tokens.push({ google_sub: 'g-u1' });
  tables.voice_keys.push({ id: 'k', user_id: 'u1' });
  assertEquals(await signOut(db, 'u1', 'g-u1', {}), { kept: true }); // a Siri key still adds with it
  await reminderRequest(db, 'u1', { device: phone });
  assertEquals(await signOut(db, 'u1', 'g-u1', { forget: true }), { kept: false }); // forgetting the account
  assertEquals([tables.voice_keys.length, tables.reminder_devices.length, tables.google_tokens.length], [0, 0, 0]);
});
