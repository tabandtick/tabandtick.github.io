// Siri's part of the server (functions/_shared/voice.ts): reading what was said, and
// adding it to Google Tasks in memory (fake_google.ts). Needs nothing else running:
//   deno test -A supabase/tests/voice.test.ts

import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { FakeGoogle } from './fake_google.ts';
import { FakeDb, keyHash } from './fake_db.ts';
import type { Deps } from '../functions/_shared/keys.ts';
import { tokenFor } from '../functions/_shared/tokens.ts';
import { addSaid, readSaid, SAY, typedDate, voiceRequest } from '../functions/_shared/voice.ts';

const lists = [
  { id: 'L1', title: 'My Tasks' }, { id: 'L2', title: 'Shopping' }, { id: 'L3', title: 'Things to buy' }, { id: 'L4', title: 'Personal' },
];
const MON = new Date(2026, 10, 30); // Monday 30 November 2026

Deno.test('what was said: the task, the list named, and a date at the end', () => {
  const read = (said: string) => {
    const r = readSaid(said, lists, MON);
    return [r.title, r.list ? r.list.title : null, r.due];
  };
  assertEquals(read('Milk'), ['Milk', null, null]);
  assertEquals(read('milk to Shopping.'), ['Milk', 'Shopping', null]);
  assertEquals(read('Add eggs to my shopping list'), ['Eggs', 'Shopping', null]);
  assertEquals(read('Bread on the Shopping list'), ['Bread', 'Shopping', null]);
  assertEquals(read('Batteries to Things to buy'), ['Batteries', 'Things to buy', null]);
  assertEquals(read('Send a card to Mum'), ['Send a card to Mum', null, null]);
  assertEquals(read('Add Sam to the group chat'), ['Add Sam to the group chat', null, null]); // no such list: as said
  assertEquals(read('Dentist tomorrow'), ['Dentist', null, '2026-12-01']);
  assertEquals(read('Dentist to Personal tomorrow'), ['Dentist', 'Personal', '2026-12-01']);
  assertEquals(read('Pay rent fri to Personal'), ['Pay rent', 'Personal', '2026-12-04']);
  assertEquals(read('Mum’s birthday on 5 Dec'), ['Mum’s birthday', null, '2026-12-05']);
  assertEquals(read('Mum’s birthday on the 5th of December to Personal.'), ['Mum’s birthday', 'Personal', '2026-12-05']);
  assertEquals(read('“Tomorrow”'), ['Tomorrow', null, null]); // a date and nothing else is the title
  assertEquals(read('  '), ['', null, null]);
});

// The server's copy of Tab & Tick's date reading must read as the app does
Deno.test('dates are read as Tab & Tick reads them', async () => {
  const app = await Deno.readTextFile(new URL('../../tasks.js', import.meta.url));
  const from = app.indexOf('var WEEKDAYS'), to = app.indexOf('// On leaving a title you changed');
  const iso = app.slice(app.indexOf('function isoDay('), app.indexOf('\n}\n', app.indexOf('function isoDay(')) + 3);
  const appTypedDate = new Function(iso + app.slice(from, to) + 'return typedDate;')();
  const phrases = ['Pay rent fri', 'Dentist tomorrow', 'Birthday on 5 dec', 'Taxes 31/1', 'Call in 2 weeks', 'Plan next week', 'Gym next tuesday',
    'Party dec 24th', 'Today', 'Nothing here', 'Leap 29/2', 'Bad 31/4', 'Lunch tod', 'Run due sat', 'x in 10 days', 'Sale 1st jan', 'Meet sun',
    'Birthday on the 5th of December', 'Party December the 24th', 'Pay this Friday', 'Trip in two weeks', 'Call in a day', 'Odd the 30th of February', 'in an hour',
    'Buy 4 marbles', 'Read 3 novels', 'Enjoy the sun', 'Football sat', 'Football on sat', 'Party this sun', 'Exam 3 sept', 'Birthday 5 dec.', 'Birthday 29 feb'];
  for (const now of [MON, new Date(2026, 11, 31), new Date(2028, 1, 28), new Date(2026, 5, 7), new Date(2028, 2, 5)]) {
    for (const p of phrases) assertEquals(typedDate(p, now), appTypedDate(p, now), p + ' on ' + now.toDateString());
  }
});

async function account() {
  const fake = new FakeGoogle(), token = 'tok-g-alex';
  const first = await fake.as(token, 'POST', 'users/@me/lists', { title: 'My Tasks' });
  const shop = await fake.as(token, 'POST', 'users/@me/lists', { title: 'Shopping' });
  const woken: string[][] = [];
  const d: Deps = {
    google: fake.google,
    token: () => Promise.resolve(token),
    shared: (tasklist) => Promise.resolve(tasklist === shop.id ? 'hub-shop' : null),
    wake: (l) => { woken.push(l); return Promise.resolve(); },
  };
  const tasks = async (list: string) => (await fake.as(token, 'GET', 'lists/' + list + '/tasks')).items.map((t: { title: string; due?: string }) => t.title + (t.due ? ' ' + t.due.slice(0, 10) : '')).sort();
  return { fake, d, first, shop, woken, tasks };
}

Deno.test('added to the list named, with its date, and the others told', async () => {
  const { d, first, shop, woken, tasks } = await account();
  assertEquals(await addSaid(d, { text: 'milk to shopping', today: '2026-11-30' }), 'Added “Milk” to Shopping.');
  assertEquals(await addSaid(d, { text: 'Eggs to Shopping tomorrow', today: '2026-11-30' }), 'Added “Eggs” to Shopping, for tomorrow.');
  assertEquals(await tasks(shop.id), ['Eggs 2026-12-01', 'Milk']);
  assertEquals(woken, [['hub-shop'], ['hub-shop']]);
  assertEquals(await addSaid(d, { text: 'Dentist on 4 Dec', today: '2026-11-30' }), 'Added “Dentist” to My Tasks, for Friday 4 December.');
  assertEquals(await tasks(first.id), ['Dentist 2026-12-04']);
  assertEquals(woken.length, 2); // not a shared list
});

Deno.test('otherwise to the list chosen for Siri, or your first', async () => {
  const { d, first, shop, tasks } = await account();
  assertEquals(await addSaid(d, { text: 'Bread', tasklist: shop.id }), 'Added “Bread” to Shopping.');
  assertEquals(await addSaid(d, { text: 'Call Sam', tasklist: 'gone' }), 'Added “Call Sam” to My Tasks.');
  assertEquals([await tasks(shop.id), await tasks(first.id)], [['Bread'], ['Call Sam']]);
});

Deno.test('what Siri says when it can’t', async () => {
  const { fake, d } = await account();
  assertEquals(await addSaid(d, { text: '' }), SAY.nothing);
  assertEquals(await addSaid(d, { text: 42 }), SAY.nothing);
  assertEquals(await addSaid({ ...d, token: () => Promise.resolve(null) }, { text: 'Milk' }), SAY.google);
  assertEquals(await addSaid({ ...d, token: () => Promise.resolve('revoked') }, { text: 'Milk' }), SAY.google);
  fake.busy = 1;
  assertEquals(await addSaid(d, { text: 'Milk' }), SAY.busy);
});

Deno.test('not to a shared list you can only view: Siri says so, and nothing is added', async () => {
  const { fake, d, tasks, woken, first } = await account();
  const rota = await fake.as('tok-g-alex', 'POST', 'users/@me/lists', { title: 'Rota (view only)' }); // as the sync names a viewer's copy
  const viewing: Deps = {
    ...d,
    shared: (tasklist) => Promise.resolve(tasklist === rota.id ? 'hub-rota' : null),
    viewOnly: (list) => Promise.resolve(list === 'hub-rota'),
  };
  const sorry = 'You can only view Rota, so nothing was added to it.';
  assertEquals(await addSaid(viewing, { text: 'Bins to the rota' }), sorry); // named as the list is, without "(view only)"
  assertEquals(await addSaid(viewing, { text: 'Bins to Rota view only' }), sorry);
  assertEquals(await addSaid(viewing, { text: 'Bins', tasklist: rota.id }), sorry); // the list chosen for Siri
  assertEquals([await tasks(rota.id), await tasks(first.id), woken], [[], [], []]);
  const mine = await fake.as('tok-g-alex', 'POST', 'users/@me/lists', { title: 'Rota' }); // one of your own called that is yours to add to
  assertEquals(await addSaid(viewing, { text: 'Bins to rota' }), 'Added “Bins” to Rota.');
  assertEquals(await tasks(mine.id), ['Bins']);
});

// Google also answers 403 when asked too often, which logging in again wouldn't help
const TOO_MANY = { status: 403, body: { error: { code: 403, message: 'Quota exceeded', errors: [{ reason: 'rateLimitExceeded' }] } } };
const FORBIDDEN = { status: 403, body: { error: { code: 403, message: 'Request had insufficient authentication scopes.' } } };

Deno.test('asked too often, Google’s busy; refused, log in again', async () => {
  const { fake, d } = await account();
  fake.next = [TOO_MANY];
  assertEquals(await addSaid(d, { text: 'Milk' }), SAY.busy);
  const ok = { status: 200, body: { items: [] } }; // your lists, then your first list
  fake.next = [ok, TOO_MANY];
  assertEquals(await addSaid(d, { text: 'Milk' }), SAY.busy);
  fake.next = [FORBIDDEN];
  assertEquals(await addSaid(d, { text: 'Milk' }), SAY.google);
});

Deno.test('a list past the first hundred can be named', async () => {
  const { fake, d, tasks } = await account();
  for (let i = 0; i < 120; i++) await fake.as('tok-g-alex', 'POST', 'users/@me/lists', { title: 'List ' + i });
  const far = await fake.as('tok-g-alex', 'POST', 'users/@me/lists', { title: 'Allotment' });
  assertEquals(await addSaid(d, { text: 'Dig to Allotment' }), 'Added “Dig” to Allotment.');
  assertEquals(await tasks(far.id), ['Dig']);
});

Deno.test('a token kept that’s since been revoked is renewed, once', async () => {
  const { fake, d, tasks, first } = await account();
  let token = 'tok-g-old', forgotten = 0;
  fake.revoked.add('tok-g-old');
  const renewing: Deps = { ...d, token: () => Promise.resolve(token), forgetToken: () => { forgotten++; token = 'tok-g-alex'; return Promise.resolve(); } };
  assertEquals(await addSaid(renewing, { text: 'Milk' }), 'Added “Milk” to My Tasks.');
  assertEquals([forgotten, await tasks(first.id)], [1, ['Milk']]);
  fake.revoked.add('tok-g-alex');
  assertEquals(await addSaid(renewing, { text: 'Eggs' }), SAY.google);
  assertEquals(forgotten, 2); // not over and over
  token = 'tok-g-old';
  const gone: Deps = { ...renewing, token: () => Promise.resolve(forgotten > 2 ? null : 'tok-g-old') };
  assertEquals(await addSaid(gone, { text: 'Eggs' }), SAY.google); // and there's no other
});

const KEY = 'tt_' + 'c'.repeat(48);
async function database() {
  return new FakeDb({
    voice_keys: [{ id: 'k1', hash: await keyHash(KEY), user_id: 'u1', tasklist: null, app: false }],
    google_copies: [],
  }, 'g-alex');
}

Deno.test('added to a shared list: your copy is marked as changed, then the sync woken', async () => {
  const { fake, shop } = await account();
  const db = await database(), steps: unknown[] = [];
  db.rows.google_copies = [
    { list_id: 'hub-shop', user_id: 'u1', tasklist: shop.id, wanted: true, dirty: false },
    { list_id: 'hub-shop', user_id: 'u2', tasklist: 'theirs', wanted: true, dirty: false },
  ];
  const s = { google: fake.google, token: () => Promise.resolve('tok-g-alex'), later: () => {},
    wake: (l: string[]) => { steps.push([l, db.rows.google_copies.map((c) => c.dirty)]); return Promise.resolve(); } };
  assertEquals(await voiceRequest(db.client, s, KEY, { text: 'Milk to Shopping' }), { status: 200, text: 'Added “Milk” to Shopping.' });
  assertEquals(steps, [[['hub-shop'], [true, false]]]);
  assertEquals(await voiceRequest(db.client, s, 'tt_' + '0'.repeat(48), { text: 'Milk' }), { status: 401, text: SAY.key });
});

Deno.test('the database not answering isn’t a wrong key, nor being logged out', async () => {
  const { fake } = await account();
  const s = { google: fake.google, token: () => Promise.resolve('tok-g-alex'), wake: () => Promise.resolve(), later: () => {} };
  for (const what of ['voice_keys', 'google_sub_of']) {
    const db = await database();
    db.failing.add(what);
    await assertRejects(() => voiceRequest(db.client, s, KEY, { text: 'Milk' }), Error, 'no answer'); // "try again": functions/voice
  }
  const db = await database();
  db.failing.add('google_tokens');
  await assertRejects(() => tokenFor(db.client, 'g-alex'), Error, 'no answer');
});
