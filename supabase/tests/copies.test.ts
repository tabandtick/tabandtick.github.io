// The sync between shared lists and everyone's Google Tasks (functions/_shared/copies.ts),
// against the local database and a Google Tasks in memory (fake_google.ts).
// Needs the local server (supabase start); run from the app folder:
//   deno test -A supabase/tests/copies.test.ts

import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { FakeGoogle } from './fake_google.ts';
import { between, Busy, deadlineDay, type Deps, spread, staying, syncDue, syncMine } from '../functions/_shared/copies.ts';

const status = JSON.parse(new TextDecoder().decode((await new Deno.Command('supabase', { args: ['status', '-o', 'json'], stderr: 'null' }).output()).stdout));
const db = createClient(status.API_URL, status.SECRET_KEY || status.SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const ALEX = 'c0000000-0000-0000-0000-000000000001', SAM = 'c0000000-0000-0000-0000-000000000002', PAT = 'c0000000-0000-0000-0000-000000000003';
const A = 'tok-g-alex', S = 'tok-g-sam', P = 'tok-g-pat';
const names: Record<string, string> = { [ALEX]: 'alex', [SAM]: 'sam', [PAT]: 'pat' };

async function sql(query: string): Promise<string> {
  const out = await new Deno.Command('docker', {
    args: ['exec', '-i', 'supabase_db_tabandtick', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qtA', '-c', query],
    stdout: 'piped', stderr: 'piped',
  }).output();
  if (!out.success) throw new Error(new TextDecoder().decode(out.stderr));
  return new TextDecoder().decode(out.stdout).trim();
}

// As a signed-in person, as Tab & Tick would be
function as(user: string, query: string): Promise<string> {
  return sql(`begin; set local role authenticated; set local request.jwt.claims = '{"sub":"${user}","role":"authenticated"}'; ${query}; commit;`);
}

async function reset() {
  await sql(`delete from public.lists where owner in ('${ALEX}', '${SAM}', '${PAT}')`); // first, as deleting an account does
  await sql(`delete from auth.users where id in ('${ALEX}', '${SAM}', '${PAT}')`);
  for (const id of [ALEX, SAM, PAT]) {
    await sql(`insert into auth.users (id, email, aud, role) values ('${id}', '${names[id]}@example.com', 'authenticated', 'authenticated');
      insert into auth.identities (provider_id, user_id, identity_data, provider) values ('g-${names[id]}', '${id}', '{"email":"${names[id]}@example.com","email_verified":true}', 'google')`);
  }
}

async function join(list: string, user: string, role = 'editor') {
  await sql(`insert into public.list_members (list_id, email, user_id, role) values ('${list}', '${names[user]}@example.com', '${user}', '${role}')`);
}

// The shared list as Tab & Tick shows it: open tasks in order, subtasks indented,
// then completed ones
async function hubView(list: string): Promise<string[]> {
  const rows = JSON.parse(await sql(`select coalesce(json_agg(t), '[]') from (select id, parent, title, status, position from public.tasks
    where list_id = '${list}' and deleted_at is null order by position, id) t`)) as { id: string; parent: string | null; title: string; status: string }[];
  const out: string[] = [];
  for (const t of rows.filter((r) => !r.parent && r.status !== 'completed')) {
    out.push(t.title);
    for (const k of rows.filter((r) => r.parent === t.id && r.status !== 'completed')) out.push('  ' + k.title);
  }
  return out.concat(rows.filter((r) => r.status === 'completed').map((r) => 'x ' + r.title).sort());
}

async function copyOf(list: string, user: string) {
  return JSON.parse(await sql(`select row_to_json(c) from public.google_copies c where list_id = '${list}' and user_id = '${user}'`) || 'null');
}

Deno.test('between() places tasks as shared.js does', async () => {
  const source = await Deno.readTextFile(new URL('../../shared.js', import.meta.url));
  const body = source.match(/function between\(a, b\) \{[\s\S]*?\n  \}\n/)![0];
  const app = new Function(body + '; return between;')() as (a: string, b: string | null) => string;
  const samples = ['', '5', '25', '5', '55', '505', '9', '91', '1', '15', '45', '75', '0001'];
  for (const a of samples) for (const b of [...samples, null]) assertEquals(between(a, b), app(a, b), `between(${a}, ${b})`);
});

Deno.test('staying() keeps the longest run in order', () => {
  assertEquals(staying([1, 0, 2]).filter(Boolean).length, 2); // B moved to the top, or A below it: the same
  assertEquals(staying([1, 2, 3, 0]), [true, true, true, false]);
  assertEquals(staying([0, 1, 2]), [true, true, true]);
  assertEquals(staying([2, 0, 1]), [false, true, true]);
});

Deno.test('spread() gives positions in order, with none ending in 0', () => {
  for (const count of [1, 2, 9, 10, 99, 1000, 2500]) {
    const places = spread(count);
    assertEquals(places.length, count);
    assert(places.every((p, i) => /^\d*[1-9]$/.test(p) && (i === 0 || p > places[i - 1])), `spread(${count})`);
  }
});

Deno.test('shared lists are everyone\'s Google Tasks lists, kept in sync', async (t) => {
  await reset();
  const fake = new FakeGoogle();
  const noToken = new Set<string>(['g-pat']);
  const d: Deps = { db, google: fake.google, token: (sub) => Promise.resolve(noToken.has(sub) ? null : 'tok-' + sub) };
  const sync = async (user: string) => {
    const r = await syncMine(d, list, user);
    assert(r, 'synced');
    return r!;
  };
  const writesDuring = async (work: () => Promise<unknown>) => {
    const before = fake.writes;
    await work();
    return fake.writes - before;
  };

  // Alex's Google list, before it's shared
  const shop = await fake.as(A, 'POST', 'users/@me/lists', { title: 'Shopping' });
  const milk = await fake.as(A, 'POST', `lists/${shop.id}/tasks`, { title: 'Milk' });
  const bread = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${milk.id}`, { title: 'Bread' });
  await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${bread.id}`, { title: 'Wholemeal' });
  await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${bread.id}`, { title: 'Eggs', status: 'completed' });
  let list = '', samList = '';

  await t.step('sharing a Google list brings its tasks in, without copying the list', async () => {
    list = await as(ALEX, `select public.share_list('Shopping', '${shop.id}')`);
    const r = await sync(ALEX);
    assertEquals([r.state, r.tasklist], ['on', shop.id]);
    assertEquals(await hubView(list), ['Milk', 'Bread', '  Wholemeal', 'x Eggs']);
    assertEquals(fake.account(A).size, 1);
  });

  await t.step('joining makes the list in your Google Tasks', async () => {
    await join(list, SAM);
    samList = (await sync(SAM)).tasklist!;
    assertEquals(fake.view(S, samList), ['Milk', 'Bread', '  Wholemeal', 'x Eggs']);
    assertEquals(fake.account(S).get(samList)!.title, 'Shopping');
  });

  await t.step('syncing again changes nothing', async () => {
    assertEquals(await writesDuring(() => sync(ALEX)), 0);
    assertEquals(await writesDuring(() => sync(SAM)), 0);
    assertEquals(await writesDuring(() => sync(ALEX)), 0);
  });

  await t.step('a change in one Google list reaches the other, as its maker\'s', async () => {
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${fake.find(S, samList, 'Milk').id}`, { status: 'completed' });
    await fake.as(S, 'POST', `lists/${samList}/tasks`, { title: 'Butter' });
    await sync(SAM);
    assertEquals(await hubView(list), ['Butter', 'Bread', '  Wholemeal', 'x Eggs', 'x Milk']);
    assertEquals(await sql(`select updated_by from public.tasks where list_id = '${list}' and title = 'Butter'`), SAM);
    await sync(ALEX);
    assertEquals(fake.view(A, shop.id), ['Butter', 'Bread', '  Wholemeal', 'x Eggs', 'x Milk']);
  });

  await t.step('a change in Tab & Tick reaches everyone\'s Google list', async () => {
    await as(SAM, `update public.tasks set title = 'Salted butter' where list_id = '${list}' and title = 'Butter'`);
    await as(SAM, `insert into public.tasks (list_id, id, title, position) values ('${list}', 'tapp1', 'Jam', '9')`);
    await sync(ALEX);
    await sync(SAM);
    assertEquals(fake.view(A, shop.id), ['Salted butter', 'Bread', '  Wholemeal', 'Jam', 'x Eggs', 'x Milk']);
    assertEquals(fake.view(S, samList), ['Salted butter', 'Bread', '  Wholemeal', 'Jam', 'x Eggs', 'x Milk']);
  });

  await t.step('both changing one task: different fields are both kept', async () => {
    await fake.as(A, 'PATCH', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Bread').id}`, { title: 'Sourdough' });
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${fake.find(S, samList, 'Bread').id}`, { notes: 'From the bakery', due: '2026-12-01T00:00:00.000Z' });
    await sync(ALEX);
    await sync(SAM);
    await sync(ALEX);
    for (const [token, id] of [[A, shop.id], [S, samList]]) {
      const bread = fake.find(token, id, 'Sourdough');
      assertEquals([bread.notes, bread.due], ['From the bakery', '2026-12-01T00:00:00.000Z']);
    }
  });

  await t.step('both changing the same field: the later wins', async () => {
    await fake.as(A, 'PATCH', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Jam').id}`, { title: 'Strawberry jam' });
    await sync(ALEX);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${fake.find(S, samList, 'Jam').id}`, { title: 'Raspberry jam' });
    await sync(SAM);
    await sync(ALEX);
    assertEquals(fake.view(A, shop.id).includes('Raspberry jam'), true);
    assertEquals(fake.view(S, samList).includes('Raspberry jam'), true);
  });

  await t.step('an edit beats a delete', async () => {
    await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Raspberry jam').id}`);
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${fake.find(S, samList, 'Raspberry jam').id}`, { notes: 'The big jar' });
    await sync(ALEX);
    await sync(SAM);
    await sync(ALEX);
    assertEquals(fake.find(A, shop.id, 'Raspberry jam').notes, 'The big jar');
    assertEquals(fake.view(S, samList).includes('Raspberry jam'), true);
  });

  await t.step('a delete reaches everyone', async () => {
    await fake.as(S, 'DELETE', `lists/${samList}/tasks/${fake.find(S, samList, 'Raspberry jam').id}`);
    await sync(SAM);
    await sync(ALEX);
    assertEquals(fake.view(A, shop.id), ['Salted butter', 'Sourdough', '  Wholemeal', 'x Eggs', 'x Milk']);
    assertEquals(await hubView(list), ['Salted butter', 'Sourdough', '  Wholemeal', 'x Eggs', 'x Milk']);
  });

  await t.step('moves in Google reach the others', async () => {
    const sour = fake.find(A, shop.id, 'Sourdough'), whole = fake.find(A, shop.id, 'Wholemeal');
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${sour.id}/move`); // to the top
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${whole.id}/move?previous=${fake.find(A, shop.id, 'Salted butter').id}`); // out, to the end
    await sync(ALEX);
    assertEquals(await hubView(list), ['Sourdough', 'Salted butter', 'Wholemeal', 'x Eggs', 'x Milk']);
    await sync(SAM);
    assertEquals(fake.view(S, samList), ['Sourdough', 'Salted butter', 'Wholemeal', 'x Eggs', 'x Milk']);
  });

  await t.step('moves in Tab & Tick reach everyone', async () => {
    const sour = await sql(`select id from public.tasks where list_id = '${list}' and title = 'Sourdough'`);
    await as(SAM, `update public.tasks set parent = '${sour}', position = '5' where list_id = '${list}' and title = 'Wholemeal'`);
    await as(SAM, `update public.tasks set position = '0001' where list_id = '${list}' and title = 'Salted butter'`);
    await sync(ALEX);
    await sync(SAM);
    for (const [token, id] of [[A, shop.id], [S, samList]]) assertEquals(fake.view(token, id), ['Salted butter', 'Sourdough', '  Wholemeal', 'x Eggs', 'x Milk']);
    assertEquals(await writesDuring(() => sync(ALEX)), 0);
  });

  await t.step('a task ticked in Google\'s own apps is completed for everyone, not deleted', async () => {
    fake.tick(S, samList, 'Wholemeal');
    await sync(SAM);
    await sync(ALEX);
    const ticked = ['Salted butter', 'Sourdough', 'x Eggs', 'x Milk', 'x Wholemeal'];
    assertEquals(await hubView(list), ticked);
    assertEquals(fake.view(A, shop.id), ticked);
    await as(ALEX, `update public.tasks set status = 'needsAction', completed = null where list_id = '${list}' and title = 'Wholemeal'`);
    await sync(ALEX);
    await sync(SAM);
    for (const [token, id] of [[A, shop.id], [S, samList]]) assertEquals(fake.view(token, id), ['Salted butter', 'Sourdough', '  Wholemeal', 'x Eggs', 'x Milk']);
  });

  await t.step('completed tasks deleted in Google\'s own apps are deleted for everyone', async () => {
    fake.deleteCompleted(S, samList);
    await sync(SAM);
    await sync(ALEX);
    assertEquals(fake.view(A, shop.id), ['Salted butter', 'Sourdough', '  Wholemeal']);
  });

  await t.step('a rename in Google renames it for everyone', async () => {
    await fake.as(S, 'PATCH', `users/@me/lists/${samList}`, { title: 'Food' });
    await sync(SAM);
    await sync(ALEX);
    assertEquals(fake.account(A).get(shop.id)!.title, 'Food');
    assertEquals(await sql(`select title from public.lists where id = '${list}'`), 'Food');
  });

  await t.step('a title too long for Google is cut there, and stays whole here', async () => {
    const long = 'x'.repeat(1100);
    await as(ALEX, `insert into public.tasks (list_id, id, title, position) values ('${list}', 'tlong', '${long}', '95')`);
    await sync(ALEX);
    assertEquals(fake.find(A, shop.id, 'x'.repeat(1024)).title.length, 1024);
    assertEquals(await writesDuring(() => sync(ALEX)), 0);
    assertEquals((await sql(`select length(title) from public.tasks where id = 'tlong'`)), '1100');
  });

  await t.step('without permission, a copy waits', async () => {
    await join(list, PAT);
    assertEquals((await sync(PAT)).state, 'needs_permission');
  });

  await t.step('given permission, it catches up, and a third person\'s changes reach everyone', async () => {
    noToken.delete('g-pat');
    const patList = (await sync(PAT)).tasklist!;
    assertEquals(fake.view(P, patList).slice(0, 3), ['Salted butter', 'Sourdough', '  Wholemeal']);
    await fake.as(P, 'POST', `lists/${patList}/tasks`, { title: 'Apples' });
    await sync(PAT);
    await sync(ALEX);
    await sync(SAM);
    assertEquals(fake.view(A, shop.id)[0], 'Apples');
    assertEquals(fake.view(S, samList)[0], 'Apples');
  });

  await t.step('when Google is busy, it waits and tries later', async () => {
    fake.busy = 1;
    const r = await sync(SAM);
    assertEquals(r.state, 'error');
    const c = await copyOf(list, SAM);
    assert(c.next_try && c.dirty, 'tries again later');
    assertEquals((await sync(SAM)).state, 'on'); // someone asking doesn't wait
  });

  await t.step('the cron syncs copies that are behind', async () => {
    await as(SAM, `update public.tasks set title = 'Green apples' where list_id = '${list}' and title = 'Apples'`);
    await sql(`update public.google_copies set synced_at = now() where list_id = '${list}'`); // only the change makes them due
    assertEquals(await syncDue(d, null), 3); // Sam changed it in Tab & Tick, so his Google list is behind too
    assertEquals(fake.view(A, shop.id)[0], 'Green apples');
  });

  await t.step('if Google is busy giving one person\'s token, the others still sync, and theirs tries later', async () => {
    await as(SAM, `update public.tasks set notes = 'Ripe ones' where list_id = '${list}' and title = 'Green apples'`);
    await sql(`update public.google_copies set synced_at = now() where list_id = '${list}'`);
    const token = d.token, notes = () => [fake.find(A, shop.id, 'Green apples')!.notes, fake.find(S, samList, 'Green apples')!.notes];
    d.token = (sub) => sub === 'g-alex' ? Promise.reject(new Busy('google token 503')) : token(sub);
    assertEquals(await syncDue(d, null), 3); // it used to stop the round
    d.token = token;
    assertEquals(notes(), [undefined, 'Ripe ones']);
    const c = await copyOf(list, ALEX);
    assert(c.dirty && c.next_try, 'tries again later');
    await sync(ALEX);
    assertEquals(notes(), ['Ripe ones', 'Ripe ones']);
  });

  await t.step('a check when nothing changed costs two requests a list', async () => {
    await sql(`update public.google_copies set synced_at = now() - interval '2 minutes', dirty = false where list_id = '${list}'`);
    const before = fake.calls;
    assertEquals(await syncDue(d, null), 3);
    assertEquals(fake.calls - before, 6); // each: the list (for its name), and what changed
  });

  await t.step('a sync that stops halfway doesn\'t make tasks twice', async () => {
    await as(ALEX, `insert into public.tasks (list_id, id, title, position) values ('${list}', 'th1', 'Pears', '96'), ('${list}', 'th2', 'Plums', '97'), ('${list}', 'th3', 'Figs', '98')`);
    const real = fake.google;
    let made = 0;
    d.google = (method, path, token, body) => {
      if (token === S && method === 'POST' && /tasks\?/.test(path) && ++made === 2) return Promise.resolve({ status: 503, body: null });
      return real(method, path, token, body);
    };
    assertEquals((await sync(SAM)).state, 'error');
    d.google = real;
    assertEquals((await sync(SAM)).state, 'on');
    for (const title of ['Pears', 'Plums', 'Figs']) assertEquals(fake.view(S, samList).filter((x) => x === title).length, 1, title);
    assertEquals(await writesDuring(() => sync(SAM)), 0);
  });

  await t.step('deleting your copy in Google takes it out of your Google Tasks only', async () => {
    await fake.as(S, 'DELETE', `users/@me/lists/${samList}`);
    assertEquals((await sync(SAM)).state, 'off');
    assertEquals((await copyOf(list, SAM)).wanted, false);
    assertEquals(await sql(`select count(*) from public.list_members where list_id = '${list}' and user_id = '${SAM}'`), '1');
  });

  await t.step('and adding it back makes it again', async () => {
    await as(SAM, `select public.add_back('${list}')`);
    samList = (await sync(SAM)).tasklist!;
    assertEquals(fake.view(S, samList).slice(0, 4), ['Green apples', 'Salted butter', 'Sourdough', '  Wholemeal']);
  });

  await t.step('leaving deletes your Google list', async () => {
    await as(SAM, `delete from public.list_members where list_id = '${list}' and user_id = '${SAM}'`);
    await syncDue(d, null);
    assertEquals(fake.account(S).has(samList), false);
    assertEquals(fake.account(A).has(shop.id), true);
  });

  await t.step('deleting the list deletes everyone\'s', async () => {
    await as(ALEX, `delete from public.lists where id = '${list}'`);
    await syncDue(d, null);
    assertEquals(fake.account(A).size, 0);
    assertEquals(fake.account(P).size, 0);
  });

  await reset();
});

Deno.test('shared lists, when people change the same things', async (t) => {
  await reset();
  const fake = new FakeGoogle();
  const d: Deps = { db, google: fake.google, token: (sub) => Promise.resolve('tok-' + sub) };
  const sync = (user: string) => syncMine(d, list, user);
  const shop = await fake.as(A, 'POST', 'users/@me/lists', { title: 'Shopping' });
  let last = '';
  for (const title of ['Milk', 'Bread', 'Eggs', 'Jam']) last = (await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${last}`, { title })).id;
  const list = await as(ALEX, `select public.share_list('Shopping', '${shop.id}')`);
  await sync(ALEX);
  await join(list, SAM);
  const samList = (await sync(SAM))!.tasklist!;
  const both = async (want: string[]) => {
    for (let i = 0; i < 2; i++) for (const user of [ALEX, SAM]) assertEquals((await sync(user))!.state, 'on');
    assertEquals(await hubView(list), want);
    assertEquals(fake.view(A, shop.id), want);
    assertEquals(fake.view(S, samList), want);
  };

  await t.step('a change made while a sync is under way isn\'t lost', async () => {
    await fake.as(A, 'PATCH', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Milk').id}`, { title: 'Oat milk' });
    let ticked = 0;
    d.google = async (method, path, token, body) => {
      if (method === 'GET' && /\/tasks\?/.test(path) && !ticked++) { // Alex's sync has read the shared list by now
        await as(SAM, `update public.tasks set status = 'completed', completed = '2026-12-10T10:00:00.000Z' where list_id = '${list}' and title = 'Milk'`);
      }
      return await fake.google(method, path, token, body);
    };
    await sync(ALEX);
    d.google = fake.google;
    await both(['Bread', 'Eggs', 'Jam', 'x Oat milk']);
  });

  await t.step('a completed task moved to another list, then reopened by someone else, comes back', async () => {
    const own = await fake.as(A, 'POST', 'users/@me/lists', { title: 'Own' });
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Oat milk').id}/move?destinationTasklist=${own.id}`);
    await sync(ALEX);
    await as(SAM, `update public.tasks set status = 'needsAction', completed = null where list_id = '${list}' and title = 'Oat milk'`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('moving a task to another list takes its completed subtasks from everyone too', async () => {
    const own = fake.listNamed(A, 'Own')!.id;
    const cake = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title: 'Cake' });
    await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Candles', status: 'completed' });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', 'x Candles']);
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${cake.id}/move?destinationTasklist=${own}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('...unless someone changed it meanwhile: then they all stay', async () => {
    const own = fake.listNamed(A, 'Own')!.id;
    const cake = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title: 'Cake' });
    await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Candles', status: 'completed' });
    const icing = await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Icing' });
    await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}&previous=${icing.id}`, { title: 'Sprinkles' });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', '  Icing', '  Sprinkles', 'x Candles']);
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${cake.id}/move?destinationTasklist=${own}`);
    await as(SAM, `update public.tasks set title = 'Birthday cake' where list_id = '${list}' and title = 'Cake' and deleted_at is null`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Birthday cake', '  Icing', '  Sprinkles', 'x Candles']);
    // ...and the same if it was deleted in Google
    await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Birthday cake').id}`);
    await as(SAM, `update public.tasks set title = 'Wedding cake' where list_id = '${list}' and title = 'Birthday cake' and deleted_at is null`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Wedding cake', '  Icing', '  Sprinkles', 'x Candles']);
    await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Wedding cake').id}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('a subtask taken out of a task, which is then deleted, stays', async () => {
    const jam = fake.find(A, shop.id, 'Jam').id;
    const cake = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${jam}`, { title: 'Cake' });
    const candles = await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Candles' });
    await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}&previous=${candles.id}`, { title: 'Icing' });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', '  Candles', '  Icing']);
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${candles.id}/move?previous=${jam}`);
    await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${cake.id}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Candles']);
    await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${candles.id}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('...and a completed one too, however soon the task is deleted', async () => {
    for (const between of [false, true]) {
      const cake = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title: 'Cake' });
      await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Candles', status: 'completed' });
      await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', 'x Candles']);
      await as(SAM, `update public.tasks set parent = null where list_id = '${list}' and title = 'Candles' and deleted_at is null`);
      if (between) await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', 'x Candles']);
      await as(SAM, `update public.tasks set deleted_at = now() where list_id = '${list}' and title = 'Cake' and deleted_at is null`);
      await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'x Candles']);
      await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Candles').id}`);
      await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
    }
  });

  await t.step('...and one completed as it\'s deleted with its task, as an edit beats a delete', async () => {
    for (const inGoogle of [false, true]) for (const first of [ALEX, SAM]) {
      const cake = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title: 'Cake' });
      const candles = await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Candles' });
      await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', '  Candles']);
      await as(SAM, `update public.tasks set deleted_at = now() where list_id = '${list}' and title in ('Cake', 'Candles') and deleted_at is null`);
      if (inGoogle) fake.tick(A, shop.id, 'Candles'); // in Google's own apps, or Tab & Tick
      else await fake.as(A, 'PATCH', `lists/${shop.id}/tasks/${candles.id}`, { status: 'completed' });
      await sync(first);
      await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'x Candles']);
      await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Candles').id}`);
      await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
    }
  });

  await t.step('...though Google won\'t move it', async () => {
    const cake = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title: 'Cake' });
    await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Candles', status: 'completed' });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', 'x Candles']);
    await as(SAM, `update public.tasks set parent = null where list_id = '${list}' and title = 'Candles' and deleted_at is null`);
    let refused = 0;
    d.google = async (method, path, token, body) =>
      /\/move$/.test(path) && ++refused ? { status: 400, body: null } : await fake.google(method, path, token, body);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', 'x Candles']);
    assertEquals(refused, 2); // once for each of them
    d.google = fake.google;
    await as(SAM, `update public.tasks set deleted_at = now() where list_id = '${list}' and title = 'Cake' and deleted_at is null`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'x Candles']);
    await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Candles').id}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('a completed subtask reopened under another task stays there', async () => {
    const jam = fake.find(A, shop.id, 'Jam').id, eggs = fake.find(A, shop.id, 'Eggs').id;
    const cake = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${jam}`, { title: 'Cake' });
    const candles = await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Candles', status: 'completed' });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', 'x Candles']);
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${candles.id}/move`);
    await fake.as(A, 'PATCH', `lists/${shop.id}/tasks/${candles.id}`, { status: 'needsAction' });
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${candles.id}/move?parent=${eggs}`);
    await both(['Oat milk', 'Bread', 'Eggs', '  Candles', 'Jam', 'Cake']);
    // ...or at the end of the list
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${candles.id}/move?previous=${cake.id}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', 'Candles']);
    for (const id of [cake.id, candles.id]) await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${id}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('a task added in Google isn\'t brought in twice, though a sync stops halfway', async () => {
    await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title: 'Lemons' });
    await as(SAM, `update public.tasks set title = 'Brown bread' where list_id = '${list}' and title = 'Bread' and deleted_at is null`);
    let refused = 0;
    d.google = async (method, path, token, body) =>
      token === A && method === 'PATCH' && !refused++ ? { status: 503, body: null } : await fake.google(method, path, token, body);
    assertEquals((await sync(ALEX))!.state, 'error');
    d.google = fake.google;
    assertEquals(refused, 1);
    // ...nor put back where it was, if someone moves it before the next
    await as(SAM, `update public.tasks set parent = (select id from public.tasks where list_id = '${list}' and title = 'Eggs' and deleted_at is null), position = '5' where list_id = '${list}' and title = 'Lemons' and deleted_at is null`);
    await both(['Oat milk', 'Brown bread', 'Eggs', '  Lemons', 'Jam']);
    await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Lemons').id}`);
    await fake.as(A, 'PATCH', `lists/${shop.id}/tasks/${fake.find(A, shop.id, 'Brown bread').id}`, { title: 'Bread' });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('new tasks stay at the end, though the ones above them have just been ticked', async () => {
    const ticking = ['Rice', 'Pasta', 'Salt', 'Oil'];
    for (const title of ticking) await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', ...ticking.toReversed()]);
    await as(SAM, `insert into public.tasks (list_id, id, title, position) values ('${list}', 'ttea', 'Tea', '99999998'), ('${list}', 'tcoffee', 'Coffee', '99999999')`);
    let ticked = 0;
    d.google = async (method, path, token, body) => {
      if (token === A && method === 'POST' && /\/tasks\?/.test(path) && !ticked++) for (const title of ticking) fake.tick(A, shop.id, title);
      return await fake.google(method, path, token, body);
    };
    await sync(ALEX);
    d.google = fake.google;
    assertEquals(ticked > 0, true);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Tea', 'Coffee', 'x Oil', 'x Pasta', 'x Rice', 'x Salt']);
    fake.deleteCompleted(A, shop.id);
    for (const title of ['Tea', 'Coffee']) await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${fake.find(A, shop.id, title).id}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('a task ticked in Google\'s own apps while a sync is reading is completed, not deleted', async () => {
    await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title: 'Tea' });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Tea']);
    let ticked = 0;
    d.google = async (method, path, token, body) => {
      if (token === A && /showCompleted=false/.test(path) && !ticked++) fake.tick(A, shop.id, 'Tea'); // it's read the changes by now
      return await fake.google(method, path, token, body);
    };
    await sync(ALEX);
    d.google = fake.google;
    assertEquals(ticked > 0, true);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'x Tea']);
    fake.deleteCompleted(A, shop.id);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('a new subtask stays in its task, though the one above it has just been ticked', async () => {
    const cake = await fake.as(A, 'POST', `lists/${shop.id}/tasks?previous=${fake.find(A, shop.id, 'Jam').id}`, { title: 'Cake' });
    const sugar = await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}`, { title: 'Sugar' });
    await fake.as(A, 'POST', `lists/${shop.id}/tasks?parent=${cake.id}&previous=${sugar.id}`, { title: 'Butter' });
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', '  Sugar', '  Butter']);
    await as(SAM, `insert into public.tasks (list_id, id, parent, title, position) select '${list}', 'tflour', id, 'Flour', '99999999' from public.tasks where list_id = '${list}' and title = 'Cake' and deleted_at is null`);
    let ticked = 0;
    d.google = async (method, path, token, body) => {
      if (token === A && method === 'POST' && /\/tasks\?/.test(path) && !ticked++) fake.tick(A, shop.id, 'Butter');
      return await fake.google(method, path, token, body);
    };
    await sync(ALEX);
    d.google = fake.google;
    assertEquals(ticked > 0, true);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Cake', '  Sugar', '  Flour', 'x Butter']);
    await fake.as(A, 'DELETE', `lists/${shop.id}/tasks/${cake.id}`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  // As when Tab & Tick closes just after they're added: each is sent on its own, at once
  await t.step('a subtask that reaches the server before its task goes under it when that comes', async () => {
    await as(SAM, `insert into public.tasks (list_id, id, parent, title, position) values ('${list}', 'tmince', 'tpie', 'Mince', '5')`);
    for (const user of [ALEX, SAM]) await sync(user);
    assert(fake.view(A, shop.id).includes('Mince'), 'on its own till then');
    await as(SAM, `insert into public.tasks (list_id, id, title, position) values ('${list}', 'tpie', 'Pie', '99999999')`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam', 'Pie', '  Mince']);
    await as(SAM, `update public.tasks set deleted_at = now() where list_id = '${list}' and id in ('tpie', 'tmince')`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
  });

  await t.step('subtasks stay one level deep, however people put them together', async () => {
    const id = (token: string, l: string, title: string) => fake.find(token, l, title).id;
    await fake.as(A, 'POST', `lists/${shop.id}/tasks/${id(A, shop.id, 'Jam')}/move?parent=${id(A, shop.id, 'Eggs')}`);
    await fake.as(S, 'POST', `lists/${samList}/tasks/${id(S, samList, 'Eggs')}/move?parent=${id(S, samList, 'Bread')}`);
    await both(['Oat milk', 'Bread', '  Eggs', '  Jam']);
  });

  await t.step('two tasks each put under the other are let go', async () => {
    await as(SAM, `update public.tasks set parent = null, position = case title when 'Eggs' then '8' else '9' end where list_id = '${list}' and title in ('Eggs', 'Jam')`);
    await both(['Oat milk', 'Bread', 'Eggs', 'Jam']);
    const ids = JSON.parse(await sql(`select json_object_agg(title, id) from public.tasks where list_id = '${list}' and title in ('Eggs', 'Jam')`));
    await as(ALEX, `update public.tasks set parent = '${ids.Jam}' where id = '${ids.Eggs}' and list_id = '${list}'`);
    await as(SAM, `update public.tasks set parent = '${ids.Eggs}' where id = '${ids.Jam}' and list_id = '${list}'`);
    for (let i = 0; i < 2; i++) for (const user of [ALEX, SAM]) await sync(user);
    const view = fake.view(A, shop.id);
    assertEquals(view.map((x) => x.trim()).sort(), ['Bread', 'Eggs', 'Jam', 'Oat milk']);
    assertEquals(fake.view(S, samList), view);
    assertEquals(await hubView(list), view);
  });

  await reset();
});

Deno.test('deadlines in a shared list', async (t) => {
  await reset();
  const fake = new FakeGoogle();
  const d: Deps = { db, google: fake.google, token: (sub) => Promise.resolve('tok-' + sub) };
  const on = (day: string) => {
    const [year, month, date] = day.split('-').map(Number);
    return { date: { year, month, day: date } };
  };
  const trip = await fake.as(A, 'POST', 'users/@me/lists', { title: 'Trip' });
  const add = (title: string, extra = {}) => fake.as(A, 'POST', `lists/${trip.id}/tasks`, { title, ...extra });
  await add('Passport', { deadline: on('2027-01-09') });
  for (const title of ['Tickets', 'Bins', 'Visa']) await add(title);
  const list = await as(ALEX, `select public.share_list('Trip', '${trip.id}')`);
  const sync = async (...users: string[]) => {
    let r;
    for (const user of users) assertEquals((r = await syncMine(d, list, user))?.state, 'on');
    return r!;
  };
  await sync(ALEX);
  await join(list, SAM);
  const samList = (await sync(SAM)).tasklist!;
  const change = (who: string, title: string, body: unknown) => {
    const tasklist = who === A ? trip.id : samList;
    return fake.as(who, 'PATCH', `lists/${tasklist}/tasks/${fake.find(who, tasklist, title).id}`, body);
  };
  // A task's deadline on the server, in Alex's Google list, and in Sam's
  const everywhere = async (title: string) => [
    await sql(`select deadline from public.tasks where list_id = '${list}' and title = '${title}' and deleted_at is null`),
    deadlineDay(fake.find(A, trip.id, title).deadline), deadlineDay(fake.find(S, samList, title).deadline),
  ];
  const writes = async (user: string) => {
    const before = fake.writes;
    await sync(user);
    return fake.writes - before;
  };

  await t.step('a deadline comes in with its task, and goes to the others', async () => {
    assertEquals(await everywhere('Passport'), ['2027-01-09', '2027-01-09', '2027-01-09']);
    assertEquals(await everywhere('Tickets'), ['', '', '']);
    assertEquals([await writes(ALEX), await writes(SAM)], [0, 0]);
  });

  await t.step('set, changed and cleared in someone\'s Google list', async () => {
    await change(S, 'Tickets', { deadline: on('2027-03-01') });
    await sync(SAM, ALEX);
    assertEquals(await everywhere('Tickets'), ['2027-03-01', '2027-03-01', '2027-03-01']);
    await change(A, 'Passport', { deadline: null });
    await change(A, 'Tickets', { deadline: on('2027-03-02'), title: 'Train tickets' });
    await sync(ALEX, SAM);
    assertEquals(await everywhere('Passport'), ['', '', '']);
    assertEquals(await everywhere('Train tickets'), ['2027-03-02', '2027-03-02', '2027-03-02']);
  });

  await t.step('set in Tab & Tick, while someone changes its title in Google: both are kept', async () => {
    await as(SAM, `update public.tasks set deadline = '2028-02-29' where list_id = '${list}' and title = 'Passport'`);
    await change(A, 'Passport', { title: 'Renew passport' });
    await sync(ALEX, SAM);
    assertEquals(await everywhere('Renew passport'), ['2028-02-29', '2028-02-29', '2028-02-29']);
    assertEquals([await writes(ALEX), await writes(SAM)], [0, 0]);
  });

  await t.step('Google has none for a repeating task: the rest of the change is made, and the others keep the deadline', async () => {
    const bins = fake.find(A, trip.id, 'Bins').id; // it repeats in Alex's Google Tasks
    fake.repeats.add(bins);
    await as(SAM, `update public.tasks set deadline = '2027-01-05', title = 'Bins out' where list_id = '${list}' and title = 'Bins'`);
    await sync(ALEX, SAM);
    assertEquals(await everywhere('Bins out'), ['2027-01-05', '', '2027-01-05']);
    assertEquals([await writes(ALEX), await writes(SAM)], [0, 0]); // nor is Google asked again
    await change(A, 'Bins out', { title: 'Bins and recycling' }); // not read as Alex clearing it
    await sync(ALEX, SAM);
    assertEquals(await everywhere('Bins and recycling'), ['2027-01-05', '', '2027-01-05']);
    await as(SAM, `update public.tasks set deadline = '2027-01-06' where list_id = '${list}' and title = 'Bins and recycling'`); // and only a deadline
    await sync(ALEX, SAM);
    assertEquals(await everywhere('Bins and recycling'), ['2027-01-06', '', '2027-01-06']);
    assertEquals(await writes(ALEX), 0);
    fake.repeats.delete(bins); // it's stopped repeating: it takes the next one
    await as(SAM, `update public.tasks set deadline = '2027-01-12' where list_id = '${list}' and title = 'Bins and recycling'`);
    await sync(ALEX, SAM);
    assertEquals(await everywhere('Bins and recycling'), ['2027-01-12', '2027-01-12', '2027-01-12']);
    await change(A, 'Bins and recycling', { deadline: null }); // and now it is Alex clearing it
    await sync(ALEX, SAM);
    assertEquals(await everywhere('Bins and recycling'), ['', '', '']);
  });

  await t.step('one set in Google before shared lists had deadlines comes in, without its task having changed', async () => {
    await sql(`update public.google_copy_tasks set base = base - 'deadline' where list_id = '${list}'`);
    fake.find(S, samList, 'Visa').deadline = on('2027-02-03');
    await sync(SAM, ALEX);
    assertEquals(await everywhere('Visa'), ['2027-02-03', '2027-02-03', '2027-02-03']);
    assertEquals(await everywhere('Train tickets'), ['2027-03-02', '2027-03-02', '2027-03-02']); // and the rest are as they were
    assertEquals([await writes(ALEX), await writes(SAM)], [0, 0]);
  });
});

Deno.test('a list shared to view only (…_viewers.sql)', async (t) => {
  await reset();
  const fake = new FakeGoogle();
  const d: Deps = { db, google: fake.google, token: (sub) => Promise.resolve('tok-' + sub) };
  const rota = await fake.as(A, 'POST', 'users/@me/lists', { title: 'Rota' });
  let last = '';
  for (const [title, extra] of [['Bins', {}], ['Dishes', {}], ['Hoover', {}], ['Laundry', {}], ['Windows', { status: 'completed' }]] as const) {
    last = (await fake.as(A, 'POST', `lists/${rota.id}/tasks?previous=${last}`, { title, ...extra })).id;
  }
  await fake.as(A, 'POST', `lists/${rota.id}/tasks?parent=${fake.find(A, rota.id, 'Dishes').id}`, { title: 'Plates' });
  const list = await as(ALEX, `select public.share_list('Rota', '${rota.id}')`);
  const sync = async (user: string) => {
    const r = await syncMine(d, list, user);
    assertEquals(r?.state, 'on');
    return r!;
  };
  const writes = async (user: string) => {
    const before = fake.writes;
    await sync(user);
    return fake.writes - before;
  };
  const role = (who: string, what: string) => as(ALEX, `select public.set_role('${list}', '${names[who]}@example.com', '${what}')`);
  const id = (title: string) => fake.find(S, samList, title).id;
  const bySam = () => sql(`select count(*) from public.tasks where list_id = '${list}' and updated_by = '${SAM}'`);
  await sync(ALEX);
  let samList = '';
  const all = ['Bins', 'Dishes', '  Plates', 'Hoover', 'Laundry', 'x Windows'];

  await t.step('a viewer has it in their Google Tasks, saying it\'s view only', async () => {
    await join(list, SAM, 'viewer');
    samList = (await sync(SAM)).tasklist!;
    assertEquals([fake.view(S, samList), fake.account(S).get(samList)!.title], [all, 'Rota (view only)']);
    assertEquals((await copyOf(list, SAM)).view_only, true);
    assertEquals(await writes(SAM), 0);
  });

  await t.step('what they change there is put back, and reaches nobody', async () => {
    fake.tick(S, samList, 'Bins');
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${id('Hoover')}`, { title: 'Hoover (done?)' });
    await fake.as(S, 'DELETE', `lists/${samList}/tasks/${id('Laundry')}`);
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${id('Windows')}`, { status: 'needsAction' });
    const party = await fake.as(S, 'POST', `lists/${samList}/tasks`, { title: 'Party' });
    await fake.as(S, 'POST', `lists/${samList}/tasks?parent=${party.id}`, { title: 'Cake' });
    await fake.as(S, 'POST', `lists/${samList}/tasks/${id('Plates')}/move`); // out of Dishes, to the top
    await fake.as(S, 'PATCH', `users/@me/lists/${samList}`, { title: 'Mine now' });
    await sync(SAM);
    assertEquals([fake.view(S, samList), fake.account(S).get(samList)!.title], [all, 'Rota (view only)']);
    assertEquals([await hubView(list), await bySam(), await sql(`select title from public.lists where id = '${list}'`)], [all, '0', 'Rota']);
    assertEquals([await writes(ALEX), await writes(SAM)], [0, 0]);
  });

  await t.step('everyone else\'s changes reach them', async () => {
    await as(ALEX, `update public.tasks set title = 'Bins out' where list_id = '${list}' and title = 'Bins'`);
    await as(ALEX, `update public.tasks set deleted_at = now() where list_id = '${list}' and title = 'Laundry'`);
    await as(ALEX, `update public.lists set title = 'Chores' where id = '${list}'`);
    await sync(SAM);
    assertEquals([fake.view(S, samList), fake.account(S).get(samList)!.title], [['Bins out', 'Dishes', '  Plates', 'Hoover', 'x Windows'], 'Chores (view only)']);
  });

  await t.step('made an editor: the name\'s as everyone\'s, and changes go both ways, though not those made as a viewer', async () => {
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${id('Hoover')}`, { title: 'Hoover now' });
    await role(SAM, 'editor');
    await sync(SAM);
    assertEquals([fake.view(S, samList), fake.account(S).get(samList)!.title], [['Bins out', 'Dishes', '  Plates', 'Hoover', 'x Windows'], 'Chores']);
    assertEquals([(await copyOf(list, SAM)).view_only, await bySam()], [false, '0']);
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${id('Hoover')}`, { title: 'Hoover the rug' });
    await fake.as(S, 'PATCH', `users/@me/lists/${samList}`, { title: 'Chores rota' });
    await sync(SAM);
    await sync(ALEX);
    assertEquals([await hubView(list), await sql(`select title from public.lists where id = '${list}'`), fake.view(A, rota.id)[3]], [
      ['Bins out', 'Dishes', '  Plates', 'Hoover the rug', 'x Windows'], 'Chores rota', 'Hoover the rug']);
  });

  await t.step('made a viewer while a sync of theirs is under way: it starts again, one way, and their change is put back', async () => {
    await fake.as(S, 'PATCH', `lists/${samList}/tasks/${id('Dishes')}`, { title: 'Dishes and pans' });
    let switched = false;
    d.google = async (method, path, token, body) => {
      if (!switched && /showHidden=true/.test(path)) { // reading Sam's changes, as an editor
        switched = true;
        await role(SAM, 'viewer');
      }
      return await fake.google(method, path, token, body);
    };
    await sync(SAM);
    d.google = fake.google;
    assertEquals(switched, true);
    assertEquals([await hubView(list), fake.view(S, samList)[1], fake.account(S).get(samList)!.title], [
      ['Bins out', 'Dishes', '  Plates', 'Hoover the rug', 'x Windows'], 'Dishes', 'Chores rota (view only)']);
    assertEquals((await copyOf(list, SAM)).view_only, true);
  });

  await t.step('deleting it in Google takes it out of their Google Tasks, as for anyone, and it can be added back', async () => {
    await fake.as(S, 'DELETE', `users/@me/lists/${samList}`);
    assertEquals((await syncMine(d, list, SAM))!.state, 'off');
    assertEquals((await copyOf(list, SAM)).wanted, false);
    await as(SAM, `select public.add_back('${list}')`);
    samList = (await sync(SAM)).tasklist!;
    assertEquals([fake.view(S, samList), fake.account(S).get(samList)!.title], [['Bins out', 'Dishes', '  Plates', 'Hoover the rug', 'x Windows'], 'Chores rota (view only)']);
  });

  await reset();
});

Deno.test('a very long shared list', async (t) => {
  await reset();
  const fake = new FakeGoogle();
  const d: Deps = { db, google: fake.google, token: (sub) => Promise.resolve('tok-' + sub) };
  const big = await fake.as(A, 'POST', 'users/@me/lists', { title: 'Big' });
  const want: string[] = [];
  let last = '', list = '', samList = '';
  for (let i = 0; i < 1300; i++) {
    const title = 'Task ' + i;
    last = (await fake.as(A, 'POST', `lists/${big.id}/tasks?previous=${last}`, { title })).id;
    want.push(title);
  }
  // Where two views differ, as all of both is too long to read
  const alike = (got: string[], what: string) => {
    const at = want.findIndex((x, i) => got[i] !== x);
    assertEquals([what, got.length, at, got[at]], [what, want.length, -1, undefined]);
  };

  await t.step('can be shared, in order', async () => {
    list = await as(ALEX, `select public.share_list('Big', '${big.id}')`);
    assertEquals((await syncMine(d, list, ALEX))!.state, 'on');
    alike(await hubView(list), 'the shared list');
    alike(fake.view(A, big.id), 'Alex\'s');
    assert(Number(await sql(`select max(length(position)) from public.tasks where list_id = '${list}'`)) < 10, 'short positions');
  });

  await t.step('is made for someone who joins, over as many runs as it takes', async () => {
    await join(list, SAM);
    let made = 0;
    d.google = (method, path, token, body) => {
      if (method === 'POST' && /\/tasks\?/.test(path)) made++;
      return fake.google(method, path, token, body);
    };
    for (const most of [0, 300, 750]) {
      d.enough = () => made >= most;
      const r = (await syncMine(d, list, SAM))!;
      assertEquals([r.state, fake.view(S, r.tasklist!)], ['on', want.slice(0, most)]);
      assertEquals((await copyOf(list, SAM)).dirty, true, 'more to come');
    }
    delete d.enough;
    samList = (await syncMine(d, list, SAM))!.tasklist!;
    alike(fake.view(S, samList), 'Sam\'s');
    assertEquals(made, want.length);
    d.google = fake.google;
  });

  await t.step('stays as it is when nothing changes', async () => {
    const before = fake.writes;
    for (const user of [ALEX, SAM, ALEX]) await syncMine(d, list, user);
    assertEquals(fake.writes - before, 0);
    alike(await hubView(list), 'the shared list');
    alike(fake.view(A, big.id), 'Alex\'s');
  });

  await t.step('and stays in order as more is added', async () => {
    await as(SAM, `update public.tasks set position = repeat('9', 150) || '5' where list_id = '${list}' and title = 'Task 1299'`);
    await as(SAM, `insert into public.tasks (list_id, id, title, position) values ('${list}', 'tnew', 'New', repeat('9', 150) || '7')`);
    want.push('New');
    for (const user of [ALEX, SAM, ALEX]) await syncMine(d, list, user);
    assert(Number(await sql(`select max(length(position)) from public.tasks where list_id = '${list}'`)) < 10, 'short positions');
    alike(await hubView(list), 'the shared list');
    alike(fake.view(A, big.id), 'Alex\'s');
    alike(fake.view(S, samList), 'Sam\'s');
  });

  await t.step('a task put under a new one stays there, though a sync stops before making that', async () => {
    await as(ALEX, `insert into public.tasks (list_id, id, title, position) values ('${list}', 'tparty', 'Party', '99999999999')`);
    await as(ALEX, `update public.tasks set parent = 'tparty' where list_id = '${list}' and title = 'Task 5'`);
    want.splice(want.indexOf('Task 5'), 1);
    want.push('Party', '  Task 5');
    d.enough = () => true;
    await syncMine(d, list, SAM);
    assertEquals((await copyOf(list, SAM)).dirty, true, 'more to come');
    delete d.enough;
    for (const user of [SAM, ALEX, SAM]) await syncMine(d, list, user);
    alike(await hubView(list), 'the shared list');
    alike(fake.view(A, big.id), 'Alex\'s');
    alike(fake.view(S, samList), 'Sam\'s');
  });

  await reset();
});
