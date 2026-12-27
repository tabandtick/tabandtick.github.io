// The home-screen widget's part of the server (functions/_shared/widget.ts): a list's
// open tasks, in order, and ticking them, against Google Tasks in memory (fake_google.ts).
// Needs nothing else running:
//   deno test -A supabase/tests/widget.test.ts

import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { FakeGoogle } from './fake_google.ts';
import { FakeDb, keyHash } from './fake_db.ts';
import type { Deps } from '../functions/_shared/keys.ts';
import { widgetList, widgetLists, widgetRequest, widgetTick, WidgetError } from '../functions/_shared/widget.ts';

async function account() {
  const fake = new FakeGoogle(), token = 'tok-g-alex';
  const first = await fake.as(token, 'POST', 'users/@me/lists', { title: 'My Tasks' });
  const shop = await fake.as(token, 'POST', 'users/@me/lists', { title: 'Shopping' });
  // Google puts a new task first, unless it's given the one before it
  const add = async (list: string, title: string, extra: Record<string, unknown> = {}, where = '') =>
    await fake.as(token, 'POST', 'lists/' + list + '/tasks' + where, { title, ...extra });
  const milk = await add(shop.id, 'Milk');
  const bread = await add(shop.id, 'Bread', {}, '?previous=' + milk.id);
  const wholemeal = await add(shop.id, 'Wholemeal', {}, '?parent=' + bread.id);
  await add(shop.id, 'Seeded', { due: '2026-12-05T00:00:00.000Z' }, '?parent=' + bread.id + '&previous=' + wholemeal.id);
  await fake.as(token, 'PATCH', 'lists/' + shop.id + '/tasks/' + bread.id, { deadline: { date: { year: 2026, month: 12, day: 4 } } });
  await add(shop.id, 'Eggs', { status: 'completed' });
  await add(shop.id, '   ');
  const woken: string[][] = [];
  const d: Deps = {
    google: fake.google,
    token: () => Promise.resolve(token),
    shared: (tasklist) => Promise.resolve(tasklist === shop.id ? 'hub-shop' : null),
    wake: (l) => { woken.push(l); return Promise.resolve(); },
  };
  return { fake, token, d, first, shop, milk, bread, woken };
}

const titles = (shown: { tasks: { title: string; sub: boolean; due: string | null; deadline: string | null }[] }) =>
  shown.tasks.map((t) => (t.sub ? '  ' : '') + t.title + (t.due ? ' ' + t.due : '') + (t.deadline ? ' by ' + t.deadline : ''));

Deno.test('your lists, to choose the widget’s', async () => {
  const { d } = await account();
  assertEquals((await widgetLists(d)).map((l) => l.title), ['My Tasks', 'Shopping']);
});

Deno.test('a list’s open tasks in order, each followed by its subtasks', async () => {
  const { d, shop } = await account();
  const shown = await widgetList(d, shop.id, null);
  assertEquals(shown.list, { id: shop.id, title: 'Shopping' });
  assertEquals(titles(shown), ['Milk', 'Bread by 2026-12-04', '  Wholemeal', '  Seeded 2026-12-05']); // not done, nor blank
  assertEquals(shown.more, 0);
});

Deno.test('no list chosen: the one chosen for Siri, or your first', async () => {
  const { d, first, shop } = await account();
  assertEquals((await widgetList(d, null, shop.id)).list.title, 'Shopping');
  assertEquals((await widgetList(d, null, null)).list.id, first.id);
  assertEquals((await widgetList(d, null, 'gone')).list.id, first.id); // Siri's was deleted
});

Deno.test('at most 50 tasks, and how many more', async () => {
  const { fake, token, d, first } = await account();
  for (let i = 0; i < 53; i++) await fake.as(token, 'POST', 'lists/' + first.id + '/tasks', { title: 'Task ' + i });
  const shown = await widgetList(d, first.id, null);
  assertEquals([shown.tasks.length, shown.more, shown.tasks[0].title], [50, 3, 'Task 52']);
});

Deno.test('ticking a task off, and back on; a shared list’s others are told', async () => {
  const { fake, token, d, first, shop, milk, woken } = await account();
  await widgetTick(d, shop.id, milk.id, true);
  assertEquals(titles(await widgetList(d, shop.id, null))[0], 'Bread by 2026-12-04');
  assertEquals(fake.find(token, shop.id, 'Milk').status, 'completed');
  assertEquals(woken, [['hub-shop']]);
  await widgetTick(d, shop.id, milk.id, false);
  assertEquals(titles(await widgetList(d, shop.id, null))[0], 'Milk');
  const mine = await fake.as(token, 'POST', 'lists/' + first.id + '/tasks', { title: 'Call Sam' });
  await widgetTick(d, first.id, mine.id, true);
  assertEquals(woken.length, 2); // not a shared list
});

Deno.test('what the widget is told when it can’t', async () => {
  const { fake, d, shop, milk } = await account();
  const why = async (work: Promise<unknown>) => (await assertRejects(() => work, WidgetError)).why;
  assertEquals(await why(widgetList({ ...d, token: () => Promise.resolve(null) }, shop.id, null)), 'google');
  assertEquals(await why(widgetList({ ...d, token: () => Promise.resolve('revoked') }, shop.id, null)), 'google');
  assertEquals(await why(widgetList(d, 'deleted', null)), 'gone');
  assertEquals(await why(widgetTick(d, shop.id, 'deleted', true)), 'gone');
  fake.busy = 1;
  assertEquals(await why(widgetTick(d, shop.id, milk.id, true)), 'busy');
  // Google also answers 403 when asked too often, which logging in again wouldn't help
  fake.next = [{ status: 403, body: { error: { message: 'Quota exceeded', errors: [{ reason: 'rateLimitExceeded' }] } } }];
  assertEquals(await why(widgetList(d, shop.id, null)), 'busy');
  fake.next = [{ status: 403, body: { error: { message: 'Request had insufficient authentication scopes.' } } }];
  assertEquals(await why(widgetLists(d)), 'google');
});

Deno.test('a shared list you can only view is shown, but its tasks can’t be ticked', async () => {
  const { fake, token, d, shop, milk, woken } = await account();
  const viewing: Deps = { ...d, viewOnly: (list) => Promise.resolve(list === 'hub-shop') };
  assertEquals(titles(await widgetList(viewing, shop.id, null))[0], 'Milk');
  const why = async (work: Promise<unknown>) => (await assertRejects(() => work, WidgetError)).why;
  assertEquals(await why(widgetTick(viewing, shop.id, milk.id, true)), 'view');
  assertEquals([fake.find(token, shop.id, 'Milk').status, woken], ['needsAction', []]);
});

Deno.test('a token kept that’s since been revoked is renewed', async () => {
  const { fake, d, shop } = await account();
  let token = 'tok-g-old';
  fake.revoked.add('tok-g-old');
  const renewing: Deps = { ...d, token: () => Promise.resolve(token), forgetToken: () => { token = 'tok-g-alex'; return Promise.resolve(); } };
  assertEquals(titles(await widgetList(renewing, shop.id, null))[0], 'Milk');
});

// The key: only the app's own, not a shortcut's
const APP_KEY = 'tt_' + 'a'.repeat(48), SHORTCUT_KEY = 'tt_' + 'b'.repeat(48);
async function database() {
  return new FakeDb({
    voice_keys: [
      { id: 'k1', hash: await keyHash(APP_KEY), user_id: 'u1', tasklist: null, app: true },
      { id: 'k2', hash: await keyHash(SHORTCUT_KEY), user_id: 'u1', tasklist: null, app: false },
    ],
    google_copies: [],
  }, 'g-alex');
}

Deno.test('only the app’s own key reads tasks', async () => {
  const { fake, shop } = await account();
  const db = await database();
  const s = { google: fake.google, token: () => Promise.resolve('tok-g-alex'), wake: () => Promise.resolve(), later: () => {} };
  const ask = (key: string, query: string) => widgetRequest(db.client, s, key, 'GET', new URLSearchParams(query), null);
  assertEquals((await ask(APP_KEY, 'list=' + shop.id)).status, 200);
  assertEquals(await ask(SHORTCUT_KEY, 'list=' + shop.id), { status: 401, body: { error: 'key' } });
  assertEquals(await ask('tt_nonsense', 'lists'), { status: 401, body: { error: 'key' } });
  assertEquals(((await ask(APP_KEY, 'lists')).body as any).lists.length, 2);
  assertEquals(await ask(APP_KEY, 'list=../../x'), { status: 400, body: { error: 'asked' } });
  assertEquals(await widgetRequest(db.client, s, APP_KEY, 'POST', new URLSearchParams(), { list: shop.id, task: 'T1' }), { status: 400, body: { error: 'asked' } });
});

Deno.test('the database not answering isn’t a wrong key', async () => {
  const { fake, shop } = await account();
  const s = { google: fake.google, token: () => Promise.resolve('tok-g-alex'), wake: () => Promise.resolve(), later: () => {} };
  for (const what of ['voice_keys', 'google_sub_of']) {
    const db = await database();
    db.failing.add(what);
    await assertRejects(() => widgetRequest(db.client, s, APP_KEY, 'GET', new URLSearchParams('list=' + shop.id), null), Error, 'no answer'); // busy: functions/widget
  }
});

Deno.test('a shared list’s task ticked: your copy is marked as changed, then the sync woken', async () => {
  const { fake, shop, milk } = await account();
  const db = await database(), steps: unknown[] = [];
  db.rows.google_copies = [
    { list_id: 'hub-shop', user_id: 'u1', tasklist: shop.id, wanted: true, dirty: false },
    { list_id: 'hub-shop', user_id: 'u2', tasklist: 'theirs', wanted: true, dirty: false },
  ];
  const s = { google: fake.google, token: () => Promise.resolve('tok-g-alex'), later: () => {},
    wake: (l: string[]) => { steps.push([l, db.rows.google_copies.map((c) => c.dirty)]); return Promise.resolve(); } };
  assertEquals(await widgetRequest(db.client, s, APP_KEY, 'POST', new URLSearchParams(), { list: shop.id, task: milk.id, done: true }), { status: 200, body: { ok: true } });
  assertEquals(steps, [[['hub-shop'], [true, false]]]);
});

Deno.test('the server asks whether you can only view the list, and says so to the widget', async () => {
  const { fake, shop, milk, token } = await account();
  const db = await database();
  db.rows.google_copies = [{ list_id: 'hub-shop', user_id: 'u1', tasklist: shop.id, wanted: true, dirty: false }];
  db.rows.list_members = [{ list_id: 'hub-shop', user_id: 'u1', role: 'viewer' }];
  const s = { google: fake.google, token: () => Promise.resolve('tok-g-alex'), wake: () => Promise.resolve(), later: () => {} };
  const tick = () => widgetRequest(db.client, s, APP_KEY, 'POST', new URLSearchParams(), { list: shop.id, task: milk.id, done: true });
  assertEquals(await tick(), { status: 403, body: { error: 'view' } }); // the widget shows it again, as when any tick fails
  assertEquals(fake.find(token, shop.id, 'Milk').status, 'needsAction');
  db.rows.list_members[0].role = 'editor';
  assertEquals(await tick(), { status: 200, body: { ok: true } });
  db.failing.add('list_members');
  await assertRejects(() => tick(), Error, 'no answer'); // not knowing isn't a yes: busy (functions/widget)
});
