// The home-screen widget in Tab & Tick's iPhone and Android app: one of your lists, with
// its open tasks, which can be ticked off there. Used by functions/widget, and by the
// tests. It reads only the list the widget shows (and, to choose one, your lists' names),
// and keeps none of it.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4';
import { type Answer, deadlineDay, refused } from './copies.ts';
import { allLists, type Ask, asOwner, type Deps, findKey, type List, ownerOf, type Server } from './keys.ts';

export type WidgetTask = { id: string; title: string; due: string | null; deadline: string | null; sub: boolean };
export type Shown = { list: List; tasks: WidgetTask[]; more: number };

// What went wrong, for the widget to say: 'google' (log in again in the app), 'gone'
// (the list was deleted: choose another), 'busy' (try again later), 'view' (a shared
// list you can only view: its tasks can't be ticked, so the tick goes, as for any fault)
export class WidgetError extends Error {
  constructor(public why: 'google' | 'gone' | 'busy' | 'view') { super(why); }
}

const MOST = 50; // tasks sent: more than the largest widget shows
const enc = encodeURIComponent;

function check(answer: Answer, gone = false): void {
  if (answer.status >= 200 && answer.status < 300) return;
  if (refused(answer)) throw new WidgetError('google');
  if (answer.status === 404 && gone) throw new WidgetError('gone');
  throw new WidgetError('busy');
}

async function asking(d: Deps): Promise<Ask> {
  const ask = await asOwner(d);
  if (!ask) throw new WidgetError('google');
  return ask;
}

// Your lists, by name, to choose the widget's
export async function widgetLists(d: Deps): Promise<List[]> {
  const all = await allLists(await asking(d));
  if ('lists' in all) return all.lists;
  check(all.failed);
  return [];
}

// A list's open tasks in order, each followed by its subtasks, as Tab & Tick shows them.
// tasklist '' (or null) is the list chosen for Siri, else your first.
export async function widgetList(d: Deps, tasklist: string | null, fallback: string | null): Promise<Shown> {
  const ask = await asking(d);
  let id = tasklist || fallback || '@default';
  let about = await ask('GET', 'users/@me/lists/' + enc(id));
  if (about.status === 404 && !tasklist && id !== '@default') { // the list chosen for Siri is gone
    id = '@default';
    about = await ask('GET', 'users/@me/lists/@default');
  }
  check(about, true);
  const list: List = { id: about.body.id, title: about.body.title || '' };

  type G = { id: string; title?: string; due?: string; deadline?: unknown; parent?: string; position?: string };
  const all: G[] = [];
  let page = '';
  do {
    const answer = await ask('GET', 'lists/' + enc(list.id) + '/tasks?maxResults=100&showCompleted=false&showHidden=false&showAssigned=true' + (page ? '&pageToken=' + enc(page) : ''));
    check(answer, true);
    all.push(...(answer.body?.items || []));
    page = answer.body?.nextPageToken || '';
  } while (page && all.length < 1000);

  const byPlace = (a: G, b: G) => ((a.position || '') < (b.position || '') ? -1 : (a.position || '') > (b.position || '') ? 1 : 0);
  const named = all.filter((t) => (t.title || '').trim());
  const ids = new Set(named.map((t) => t.id));
  const top = named.filter((t) => !t.parent || !ids.has(t.parent)).sort(byPlace);
  const tasks: WidgetTask[] = [];
  for (const t of top) {
    tasks.push(shown(t, false));
    for (const k of named.filter((x) => x.parent === t.id).sort(byPlace)) tasks.push(shown(k, true));
  }
  return { list, tasks: tasks.slice(0, MOST), more: Math.max(0, tasks.length - MOST) };

  function shown(t: G, sub: boolean): WidgetTask {
    return { id: t.id, title: (t.title || '').trim().slice(0, 300), due: t.due ? t.due.slice(0, 10) : null, deadline: deadlineDay(t.deadline) || null, sub };
  }
}

// Ticks a task off, or (done false) back on, and tells the sync if it's a shared list's.
// Not in one you can only view.
export async function widgetTick(d: Deps, tasklist: string, task: string, done: boolean): Promise<void> {
  const ask = await asking(d);
  const hub = await d.shared(tasklist).catch(() => null);
  if (hub && d.viewOnly && await d.viewOnly(hub)) throw new WidgetError('view');
  const body = done ? { status: 'completed' } : { status: 'needsAction', completed: null };
  const answer = await ask('PATCH', 'lists/' + enc(tasklist) + '/tasks/' + enc(task), body);
  check(answer, true);
  if (hub) await d.wake([hub]).catch(() => null);
}

// ---- A request, as functions/widget gets it
//   GET  ?lists                    → { lists: [{ id, title }] }
//   GET  ?list=<id, or empty>      → { list: { id, title }, tasks: [{ id, title, due, deadline, sub }], more }
//   POST { list, task, done }      → { ok: true }
// with Authorization: Bearer <the app's key>. Otherwise { error: 'key' | 'google' |
// 'gone' | 'busy' | 'view' | 'asked' }.

const ID = /^[\w@-]{1,200}$/; // Google's list and task ids

export async function widgetRequest(db: SupabaseClient, s: Server, given: string, method: string, query: URLSearchParams, body: any): Promise<{ status: number; body: unknown }> {
  const fail = (status: number, error: string) => ({ status, body: { error } });
  const key = await findKey(db, given);
  if (!key || !key.app) return fail(401, 'key'); // only the app's own key: a shortcut's only adds tasks
  const d = await ownerOf(db, s, key);
  try {
    if (method === 'GET' && query.has('lists')) return { status: 200, body: { lists: await widgetLists(d) } };
    if (method === 'GET') {
      const list = query.get('list') || '';
      if (list && !ID.test(list)) return fail(400, 'asked');
      return { status: 200, body: await widgetList(d, list || null, key.tasklist) };
    }
    if (method === 'POST') {
      if (!body || typeof body.list !== 'string' || !ID.test(body.list) || typeof body.task !== 'string' || !ID.test(body.task) || typeof body.done !== 'boolean') return fail(400, 'asked');
      await widgetTick(d, body.list, body.task, body.done);
      return { status: 200, body: { ok: true } };
    }
    return fail(405, 'asked');
  } catch (error) {
    if (error instanceof WidgetError) return fail(error.why === 'google' || error.why === 'view' ? 403 : error.why === 'gone' ? 404 : 503, error.why);
    throw error;
  }
}
