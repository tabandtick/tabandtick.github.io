// Keeps shared lists matched across everyone's Google Tasks. Each member of a shared list
// has it as a normal Google Tasks list (their copy); the shared list's tasks on the
// server (the hub) are the record in the middle. A sync of one copy:
//
//   1. reads what changed in that Google list since last time, and the hub's tasks;
//   2. merges each task that changed on either side, field by field, against what the
//      two last agreed (base): one side changed a field → take it; both → the later;
//      an edit beats a delete; a new task on either side is made on the other;
//   3. matches the order (Google doesn't say when a task moves, so the order of open
//      tasks is read now and then);
//   4. saves the hub's side in one go, as the member, then changes Google to match. If
//      the hub changed while it was working, it starts again instead.
//
// A viewer's copy (someone the list is shared with to see, not change) is kept one way:
// the hub's version is put back over anything changed in it, and nothing is taken from
// it. It's named "<the list's name> (view only)" in Google.
//
// Google's things: a list's tasks, each with title, notes, due (a date), status,
// completed, parent (one level) and position. A task ticked in Google's own apps comes
// back as "hidden", and one deleted as "deleted". See
// supabase/migrations/…_google_copies.sql for the tables.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4';

export const TITLE_MAX = 1024;
export const NOTES_MAX = 8192;
export const VIEW_ONLY = ' (view only)'; // after the name of a viewer's copy
const ORDER_EVERY = 5 * 60 * 1000; // when idle, how often to read the order
const MAKE_FOR = 80 * 1000; // a run stops making tasks in Google after this, and goes on in the next: a copy is only claimed for two minutes
const POSITION_LONG = 100;  // the database holds 200 characters

// ---- Talking to Google

export type Answer = { status: number; body: any };
// One request to the Tasks API as the account the token is for. path is after /tasks/v1/.
export type Google = (method: string, path: string, token: string, body?: unknown) => Promise<Answer>;

export const google: Google = async (method, path, token, body) => {
  try {
    const response = await fetch('https://tasks.googleapis.com/tasks/v1/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: response.status, body: json };
  } catch {
    return { status: 0, body: null }; // not reached
  }
};

export class Busy extends Error {}         // Google asks us to wait, or can't be reached
export class NoPermission extends Error {} // the token's refused
class ListGone extends Error {}            // the copy was deleted in Google
class Changed extends Busy {}              // the hub changed while a sync worked from what it was

// Whether Google won't have the token. A 403 can also mean too many requests.
export function refused({ status, body }: Answer): boolean {
  return status === 401 || (status === 403 && !/rate|quota|limit/i.test(JSON.stringify(body?.error || '')));
}

function ok(answer: Answer, what: string): any {
  const { status, body } = answer;
  if (status >= 200 && status < 300) return body;
  if (refused(answer)) throw new NoPermission(what + ' ' + status);
  if (status === 0 || status === 429 || status >= 500 || status === 403) throw new Busy(what + ' ' + (status || 'no connection'));
  throw new Error(what + ' ' + status + ' ' + JSON.stringify(body?.error || ''));
}

// ---- A task's fields, as both sides keep them

type Done = 'needsAction' | 'completed';
export type Fields = { title: string; notes: string | null; due: string | null; deadline: string | null; status: Done; completed: string | null }; // (deadline: a day)
// noDeadline: Google wouldn't take the deadline, as it has none for a repeating task, so it isn't there
export type Base = Fields & { parent: string | null; pos: string; noDeadline?: boolean };

type Hub = {
  id: string; parent: string | null; title: string; notes: string | null; due: string | null; deadline: string | null;
  status: string; completed: string | null; position: string; updated: string; deleted_at: string | null;
};
type GTask = {
  id: string; title?: string; notes?: string; due?: string; deadline?: unknown; status?: string; completed?: string;
  parent?: string; position?: string; updated?: string; deleted?: boolean; hidden?: boolean;
};
type Link = { task_id: string; google_id: string | null; base: Base };

const KEYS = ['title', 'notes', 'due', 'deadline', 'done'] as const;
type Key = typeof KEYS[number];

function day(due: string | null | undefined): string | null {
  return due ? due.slice(0, 10) + 'T00:00:00.000Z' : null; // Google keeps no time
}

// A deadline as Google has it, { date: { year, month, day } }, as a day (YYYY-MM-DD), or ''
// deno-lint-ignore no-explicit-any
export function deadlineDay(deadline: any): string {
  const d = deadline?.date;
  if (!d?.year || !d?.month || !d?.day) return '';
  return String(d.year).padStart(4, '0') + '-' + String(d.month).padStart(2, '0') + '-' + String(d.day).padStart(2, '0');
}

function deadlineOf(day: string | null): unknown {
  const [year, month, date] = (day || '').split('-').map(Number);
  return day ? { date: { year, month, day: date } } : null; // null clears it
}

export function cut(text: string | null, max: number): string | null {
  if (text === null || text.length <= max) return text;
  return Array.from(text).slice(0, max).join('').slice(0, max);
}

// A list's name in a viewer's Google Tasks, which says so: cut short if need be, so
// that it does
export function viewName(title: string): string {
  return cut(title, TITLE_MAX - VIEW_ONLY.length) + VIEW_ONLY;
}

function ofHub(h: Hub): Fields {
  const done = h.status === 'completed';
  return { title: h.title || '', notes: h.notes || null, due: day(h.due), deadline: h.deadline || null, status: done ? 'completed' : 'needsAction', completed: done ? h.completed || null : null };
}

// A Google task's fields. A title or notes Google has cut short is read as the whole, and
// a deadline it wouldn't take as being there.
function ofGoogle(g: GTask, base?: Base): Fields {
  let title = g.title || '';
  let notes = g.notes || null;
  if (base && base.title.length > TITLE_MAX && title === cut(base.title, TITLE_MAX)) title = base.title;
  if (base && base.notes && base.notes.length > NOTES_MAX && notes === cut(base.notes, NOTES_MAX)) notes = base.notes;
  const deadline = deadlineDay(g.deadline) || (base?.noDeadline ? base.deadline : null);
  const done = g.status === 'completed';
  return { title, notes, due: day(g.due), deadline, status: done ? 'completed' : 'needsAction', completed: done ? g.completed || null : null };
}

function get(f: Fields, key: Key): string | null {
  return key === 'done' ? f.status : f[key] ?? null;
}

function put(to: Fields, from: Fields, key: Key): void {
  if (key === 'done') {
    to.status = from.status;
    to.completed = from.completed;
  } else if (key === 'title') to.title = from.title;
  else to[key] = from[key];
}

function same(a: Fields, b: Fields): boolean {
  return KEYS.every((key) => get(a, key) === get(b, key));
}

function time(t: string | null | undefined): number {
  const n = t ? Date.parse(t) : NaN;
  return isNaN(n) ? 0 : n;
}

// Field by field against what both last had: a field changed on one side is taken
// from it; changed on both, the later change wins.
export function merge(base: Fields, g: Fields, gTime: string | undefined, h: Fields, hTime: string): Fields {
  const out = { ...h };
  for (const key of KEYS) {
    const gChanged = get(g, key) !== get(base, key), hChanged = get(h, key) !== get(base, key);
    if (gChanged && (!hChanged || (get(g, key) !== get(h, key) && time(gTime) > time(hTime)))) put(out, g, key);
  }
  if (out.status === 'completed' && !out.completed) out.completed = new Date().toISOString();
  return out;
}

// What Google needs to change from g to f
function patchOf(f: Fields, g: Fields): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (f.title !== g.title) body.title = cut(f.title, TITLE_MAX);
  if (f.notes !== g.notes) body.notes = cut(f.notes, NOTES_MAX);
  if (f.due !== g.due) body.due = f.due;
  if (f.deadline !== g.deadline) body.deadline = deadlineOf(f.deadline);
  if (f.status !== g.status) {
    body.status = f.status;
    body.completed = f.status === 'completed' ? f.completed : null;
  }
  return body;
}

function bodyOf(f: Fields): Record<string, unknown> {
  const body: Record<string, unknown> = { title: cut(f.title, TITLE_MAX), status: f.status };
  if (f.notes) body.notes = cut(f.notes, NOTES_MAX);
  if (f.due) body.due = f.due;
  if (f.deadline) body.deadline = deadlineOf(f.deadline);
  if (f.status === 'completed' && f.completed) body.completed = f.completed;
  return body;
}

// ---- Order

// A string of digits that sorts after a and before b (or anywhere after a when b is
// null), as shared.js's between(), so the app and the sync place tasks alike.
export function between(a: string | null, b: string | null): string {
  a = a || '';
  if (b !== null && b !== undefined && b <= a) b = null;
  let out = '';
  for (let i = 0; ; i++) {
    const x = i < a.length ? +a.charAt(i) : 0;
    const y = b === null || b === undefined ? 10 : i < b.length ? +b.charAt(i) : 0;
    if (y - x > 1) return out + Math.floor((x + y) / 2);
    out += x;
    if (y - x === 1) b = null;
  }
}

// Which of these, in this order, can stay where they are: the longest run whose ranks
// go up. The others moved.
export function staying(ranks: number[]): boolean[] {
  const tails: number[] = [], prev = new Array(ranks.length).fill(-1);
  for (let i = 0; i < ranks.length; i++) {
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ranks[tails[mid]] < ranks[i]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out = new Array(ranks.length).fill(false);
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out[i] = true;
  return out;
}

// Positions for this many tasks, in order, with room between them
export function spread(count: number): string[] {
  const digits = String(count).length + 1, step = Math.floor(10 ** digits / (count + 1));
  return Array.from({ length: count }, (_, i) => String((i + 1) * step).padStart(digits, '0').replace(/0+$/, ''));
}

function byPlace(a: { pos: string; id: string }, b: { pos: string; id: string }): number {
  return a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function newId(): string {
  return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// ---- One copy

export type Copy = {
  list_id: string; user_id: string; tasklist: string | null; state: string;
  title_seen: string | null; pulled_to: string | null; order_seen: string | null; google_sub: string | null;
};

export type Deps = {
  db: SupabaseClient;
  google: Google;
  token: (sub: string) => Promise<string | null>; // a Google token for that account, or null if none
  forgetToken?: (sub: string) => Promise<void>;     // the token was refused
  enough?: () => boolean; // whether a run's gone on long enough, in place of MAKE_FOR, for tests
};

export type Outcome = { state: string; tasklist: string | null; calls: number };

// Syncs a claimed copy, and lets go of it. asked: someone's waiting (read the order).
export async function syncCopy(d: Deps, c: Copy, asked = false): Promise<Outcome> {
  const db = d.db;
  let calls = 0;
  const done = (fields: Record<string, unknown>) =>
    db.from('google_copies').update({ ...fields, locked_until: null }).eq('list_id', c.list_id).eq('user_id', c.user_id);
  try {
    // Getting the token can find Google busy too: tried again, as for the sync
    const token = c.google_sub ? await d.token(c.google_sub) : null;
    if (!token) {
      await done({ state: 'needs_permission', error: null });
      return { state: 'needs_permission', tasklist: c.tasklist, calls };
    }
    const g = async (method: string, path: string, body?: unknown) => {
      calls++;
      return await d.google(method, path, token, body);
    };
    let result;
    for (let tries = 1; !result; tries++) {
      try {
        result = await sync(d, c, g, asked);
      } catch (error) {
        if (!(error instanceof Changed) || tries === 4) throw error;
      }
    }
    await done({ ...result, state: 'on', error: null, next_try: null, synced_at: new Date().toISOString() });
    return { state: 'on', tasklist: result.tasklist, calls };
  } catch (error) {
    if (error instanceof ListGone) { // they deleted it in Google: they no longer want it
      await db.from('google_copy_tasks').delete().eq('list_id', c.list_id).eq('user_id', c.user_id);
      await done({ wanted: false, state: 'off', tasklist: null, title_seen: null, pulled_to: null, order_seen: null, error: null });
      return { state: 'off', tasklist: null, calls };
    }
    if (error instanceof NoPermission) {
      if (d.forgetToken && c.google_sub) await d.forgetToken(c.google_sub);
      await done({ dirty: true, error: String(error.message), next_try: new Date(Date.now() + 60000).toISOString() });
      return { state: c.state, tasklist: c.tasklist, calls };
    }
    const wait = error instanceof Busy ? 2 : 5;
    if (error instanceof Busy) console.warn('google-copies: busy', c.list_id, (error as Error).message);
    else console.error('google-copies', c.list_id, c.user_id, error);
    await done({ dirty: true, error: String((error as Error).message || error).slice(0, 500), next_try: new Date(Date.now() + wait * 60000).toISOString() });
    return { state: 'error', tasklist: c.tasklist, calls };
  }
}

type G = (method: string, path: string, body?: unknown) => Promise<Answer>;
const enc = encodeURIComponent;

async function readTasks(g: G, tasklist: string, query: string): Promise<GTask[]> {
  const out: GTask[] = [];
  let page = '';
  do {
    const answer = await g('GET', `lists/${enc(tasklist)}/tasks?maxResults=100&${query}${page ? '&pageToken=' + enc(page) : ''}`);
    if (answer.status === 404) throw new ListGone();
    const body = ok(answer, 'read tasks');
    out.push(...(body?.items || []));
    page = body?.nextPageToken || '';
  } while (page);
  return out;
}

// All of a table's rows that match, however many: the database gives at most so many
// (1,000) at a time. key: a column that's different in each.
// deno-lint-ignore no-explicit-any
async function readAll<T>(key: string, query: () => any): Promise<T[]> {
  const out: T[] = [];
  let last: unknown = null;
  for (;;) {
    const { data, error, count } = await (last === null ? query() : query().gt(key, last)).order(key).limit(1000);
    if (error) throw error;
    out.push(...data);
    if (!data.length || data.length >= (count ?? 0)) return out;
    last = data[data.length - 1][key];
  }
}

async function sync(d: Deps, c: Copy, g: G, asked: boolean) {
  const db = d.db, now = new Date().toISOString();
  const stopAt = Date.now() + MAKE_FOR, enough = d.enough ?? (() => Date.now() > stopAt);

  // ---- The list, its name, and whether they can change it. Read each time, as they may
  // have been made a viewer since the last try.
  const [listRead, memberRead, copyRead] = await Promise.all([
    db.from('lists').select('title').eq('id', c.list_id).maybeSingle(),
    db.from('list_members').select('role').eq('list_id', c.list_id).eq('user_id', c.user_id).maybeSingle(),
    db.from('google_copies').select('view_only').eq('list_id', c.list_id).eq('user_id', c.user_id).maybeSingle(),
  ]);
  for (const read of [listRead, memberRead, copyRead]) if (read.error) throw read.error;
  const list = listRead.data;
  if (!list) throw new Error('no list'); // deleted meanwhile: its copies are being removed
  // Kept one way for a viewer (or someone no longer in it, whose copy is going); and once
  // more for someone just made an editor, so what they changed while a viewer isn't taken
  const role = memberRead.data?.role;
  const viewer = role !== 'owner' && role !== 'editor';
  const oneWay = viewer || !!copyRead.data?.view_only;
  const nameOf = (title: string) => (viewer ? viewName(title) : cut(title, TITLE_MAX)!); // in Google
  let tasklist = c.tasklist, title = list.title || '';
  let made = false;
  if (!tasklist) {
    tasklist = ok(await g('POST', 'users/@me/lists', { title: nameOf(title) }), 'make list').id as string;
    made = true;
    // Saved at once, so a run that stops here doesn't make another
    const title_seen = viewer ? nameOf(title) : title;
    await db.from('google_copies').update({ tasklist, title_seen }).eq('list_id', c.list_id).eq('user_id', c.user_id);
    Object.assign(c, { tasklist, title_seen });
  } else {
    const answer = await g('GET', `users/@me/lists/${enc(tasklist)}`);
    if (answer.status === 404) throw new ListGone();
    const gTitle: string = ok(answer, 'read list').title || '';
    const seen = c.title_seen ?? title;
    if (!oneWay && gTitle !== seen && title === seen) { // renamed in Google
      const { error } = await db.rpc('rename_from_copy', { l: c.list_id, u: c.user_id, title: gTitle });
      if (error?.code === 'PT403') throw new Changed('made a viewer meanwhile'); // so it's read again
      if (error) throw error;
      title = gTitle;
    } else if (gTitle !== nameOf(title)) { // renamed here (this wins if both), or one way: put back
      ok(await g('PATCH', `users/@me/lists/${enc(tasklist)}`, { title: nameOf(title) }), 'rename list');
    }
  }

  // ---- Both sides
  const [hubRows, linkRows] = await Promise.all([
    readAll<Hub>('id', () => db.from('tasks').select('id,parent,title,notes,due,deadline,status,completed,position,updated,deleted_at', { count: 'exact' }).eq('list_id', c.list_id)),
    readAll<Link>('task_id', () => db.from('google_copy_tasks').select('task_id,google_id,base', { count: 'exact' }).eq('list_id', c.list_id).eq('user_id', c.user_id)),
  ]);
  const hub = new Map<string, Hub>(hubRows.map((h) => [h.id, h]));
  const links = new Map<string, Link>(linkRows.map((l) => [l.task_id, { ...l, base: { ...l.base, deadline: l.base.deadline ?? null } }]));
  // Last matched before shared lists had deadlines, so Google's may have one that's not known here
  const untold = new Set(linkRows.filter((l) => l.base.deadline === undefined).map((l) => l.task_id));
  const before = new Map<string, Link>(linkRows.map((l) => [l.task_id, l])); // as they were
  const seen = new Map<string, string>(hubRows.map((h) => [h.id, h.updated])); // when each had last changed
  const fresh = !links.size && !c.pulled_to; // first time: everything in Google is new
  const changed: GTask[] = made ? [] : fresh
    ? await readTasks(g, tasklist, 'showCompleted=true')
    : await readTasks(g, tasklist, 'showCompleted=true&showHidden=true&showDeleted=true&updatedMin=' + enc(new Date(time(c.pulled_to) - 2000).toISOString()));
  let pulledTo = c.pulled_to;
  for (const t of changed) if (t.updated && (!pulledTo || time(t.updated) > time(pulledTo))) pulledTo = t.updated;

  // ---- Merging, in memory first
  const byGoogle = new Map<string, Link>();
  for (const l of links.values()) if (l.google_id) byGoogle.set(l.google_id, l);
  const write = new Map<string, Hub>();     // hub rows to save
  const patches = new Map<string, Record<string, unknown>>(); // google id → changes
  const deletes = new Set<string>();         // google ids
  const unlink = new Set<string>();          // task ids no longer linked
  const handled = new Set<string>();         // task ids seen to
  const fromGoogle = new Map<string, string>(); // google id → new hub id
  const setHub = (h: Hub) => { // (kept one way, the hub's never changed)
    if (oneWay) return;
    hub.set(h.id, h);
    write.set(h.id, h);
  };
  const kept = new Set<string>();            // task ids gone from Google, but changed in the hub: to be made again
  let googleChanged = false; // really, not just seen again

  function settle(l: Link, t: GTask | null, h: Hub | undefined) {
    handled.add(l.task_id);
    const base = l.base;
    const gGone = !!t && !!t.deleted; // (hidden: ticked in Google's own apps)
    const gf = t ? ofGoogle(t, base) : base;
    if (t && deadlineDay(t.deadline)) base.noDeadline = false; // it takes them after all
    if (gGone) googleChanged = true;
    if (!h) { // gone from the hub altogether (deleted over 30 days ago)
      if (!gGone && l.google_id) deletes.add(l.google_id);
      unlink.add(l.task_id);
      return;
    }
    const hf = ofHub(h), hGone = !!h.deleted_at;
    const gChanged = !same(gf, base), hChanged = !same(hf, base);
    if (gChanged || gGone) googleChanged = true;
    if (gGone && hGone) return unlink.add(l.task_id);
    if (oneWay) { // the hub's version goes back over Google's: deleted there, it's made again
      if (gGone) {
        kept.add(l.task_id);
        links.set(l.task_id, { task_id: l.task_id, google_id: null, base });
      } else if (hGone) {
        if (l.google_id) deletes.add(l.google_id);
        unlink.add(l.task_id);
      } else if (!same(hf, gf) && l.google_id) patches.set(l.google_id, patchOf(hf, gf));
      return;
    }
    if (gGone) {
      // An edit beats a delete: make it again in Google, with the subtasks that went with it
      if (hChanged || (base.parent && kept.has(base.parent))) {
        kept.add(l.task_id);
        links.set(l.task_id, { task_id: l.task_id, google_id: null, base });
        return;
      }
      setHub({ ...h, deleted_at: now });
      return unlink.add(l.task_id);
    }
    if (hGone) {
      if (gChanged) { // an edit beats a delete: back in the hub
        const merged = merge(base, gf, t?.updated, base, h.updated);
        setHub({ ...h, ...merged, deleted_at: null });
        if (!same(merged, gf) && l.google_id) patches.set(l.google_id, patchOf(merged, gf));
        return;
      }
      if (l.google_id) deletes.add(l.google_id);
      return unlink.add(l.task_id);
    }
    const merged = merge(base, gf, t?.updated, hf, h.updated);
    if (!same(merged, hf)) setHub({ ...h, ...merged });
    if (!same(merged, gf) && l.google_id) patches.set(l.google_id, patchOf(merged, gf));
  }

  // What changed in Google: parents first, so new subtasks find them
  const isSub = (id: string, parent?: string | null) => (parent || byGoogle.get(id)?.base.parent ? 1 : 0);
  changed.sort((a, b) => isSub(a.id, a.parent) - isSub(b.id, b.parent));
  for (const t of changed) {
    let l = byGoogle.get(t.id);
    if (!l && !(t.deleted || t.hidden)) {
      // One being made in Google when a run stopped: known by its title
      l = [...links.values()].find((x) => x.google_id === null && !handled.has(x.task_id) && hub.get(x.task_id)?.title === (t.title || ''));
      if (l) {
        l.google_id = t.id;
        byGoogle.set(t.id, l);
      }
    }
    if (l) {
      settle(l, t, hub.get(l.task_id));
      continue;
    }
    if (t.deleted || (t.hidden && !oneWay) || fromGoogle.has(t.id)) continue;
    bringIn(t);
  }

  // New in Google: into the hub, placed below with the order. Kept one way, deleted there
  // instead (with its subtasks, but not any of the hub's: see below).
  function bringIn(t: GTask) {
    googleChanged = true;
    if (oneWay) {
      deletes.add(t.id);
      return;
    }
    const parent = t.parent ? byGoogle.get(t.parent)?.task_id ?? fromGoogle.get(t.parent) ?? null : null;
    const f = ofGoogle(t);
    const id = newId();
    fromGoogle.set(t.id, id);
    setHub({ id, parent, ...f, position: '', updated: t.updated || now, deleted_at: null });
    const link = { task_id: id, google_id: t.id, base: { ...f, parent, pos: '' } };
    links.set(id, link);
    byGoogle.set(t.id, link);
    handled.add(id);
  }

  // What changed only in the hub
  for (const l of [...links.values()]) {
    if (handled.has(l.task_id) || !l.google_id) continue;
    const h = hub.get(l.task_id);
    if (!h || h.deleted_at || !same(ofHub(h), l.base)) settle(l, null, h);
  }

  // ---- Order. Google doesn't say when something moves, so its order is read when
  // anything changed, when someone's waiting, and every few minutes. Moving a task to
  // another list doesn't say so either: it's just gone, or there.
  // The task it's under, if that's here (or was: a deleted one is). A new subtask can reach the
  // server before its task: till that comes it's on its own in Google, and noted so, or it'd
  // look moved out there.
  const under = (h: Hub) => (h.parent && hub.has(h.parent) ? h.parent : null);
  const moved = (h: Hub, l: Link) => !!l.base.pos && (under(h) !== l.base.parent || h.position !== l.base.pos);
  const hubMoved = [...links.values()].some((l) => { const h = hub.get(l.task_id); return h && !h.deleted_at && moved(h, l); });
  const unmade = [...hub.values()].some((h) => !h.deleted_at && !links.get(h.id)?.google_id);
  const readOrder = !made && (fresh || asked || googleChanged || write.size > 0 || patches.size > 0 || deletes.size > 0 ||
    unmade || hubMoved || !c.order_seen || Date.now() - time(c.order_seen) > ORDER_EVERY);
  const open = readOrder ? await readTasks(g, tasklist, 'showCompleted=false') : [];
  if (readOrder) {
    const told = new Set(changed.map((t) => t.id)), there = new Set(open.map((t) => t.id));
    // Moved here from another list
    for (const t of open.filter((x) => !x.parent).concat(open.filter((x) => x.parent))) {
      if (!byGoogle.has(t.id) && !fromGoogle.has(t.id) && !t.deleted && !t.hidden) bringIn(t);
    }
    for (const t of open) {
      const l = byGoogle.get(t.id);
      if (l && t.deadline && untold.has(l.task_id) && !handled.has(l.task_id)) settle(l, t, hub.get(l.task_id));
    }
    // Not there any more: moved away to another list, as if deleted there. (Or ticked
    // since the changes were read, so Google's asked.)
    const away: [Link, GTask][] = [];
    for (const l of links.values()) {
      if (!l.google_id || there.has(l.google_id) || told.has(l.google_id) || unlink.has(l.task_id)) continue;
      if (l.base.status !== 'needsAction' || !l.base.pos) continue; // completed (not in open tasks), or new
      const answer = await g('GET', `lists/${enc(tasklist)}/tasks/${enc(l.google_id)}`);
      away.push([l, answer.status === 404 ? { id: l.google_id, deleted: true, updated: now } : ok(answer, 'read task')]);
    }
    away.sort(([a], [b]) => isSub('', a.base.parent) - isSub('', b.base.parent)); // subtasks go or stay with their task
    for (const [l, t] of away) settle(l, t, hub.get(l.task_id));
    // ...and the completed subtasks of those that have gone, which went too
    const gone = new Set(away.filter(([, t]) => t.deleted).map(([l]) => l.task_id));
    for (const l of [...links.values()]) {
      if (!l.google_id || told.has(l.google_id) || handled.has(l.task_id)) continue;
      if (l.base.status !== 'completed' || !l.base.parent || !gone.has(l.base.parent)) continue;
      settle(l, { id: l.google_id, deleted: true, updated: now }, hub.get(l.task_id));
    }
  }
  for (const id of unlink) links.delete(id);
  // New in the hub, or to make again: into Google, below
  const toMake = new Set<string>();
  for (const h of hub.values()) {
    if (h.deleted_at) continue;
    const l = links.get(h.id);
    if (!l) links.set(h.id, { task_id: h.id, google_id: null, base: baseOf(h, under(h)) });
    if (!links.get(h.id)!.google_id) toMake.add(h.id);
  }
  const hubOf = (googleId?: string) => (googleId ? byGoogle.get(googleId)?.task_id ?? fromGoogle.get(googleId) : undefined);
  const live = (id?: string | null) => { const h = id ? hub.get(id) : undefined; return h && !h.deleted_at ? h : undefined; };

  // Google's open tasks, by parent, in its order
  const gGroups = new Map<string, string[]>();
  if (readOrder) {
    const sorted = open.filter((t) => !t.deleted && !t.hidden && !deletes.has(t.id))
      .sort((a, b) => ((a.position || '') < (b.position || '') ? -1 : (a.position || '') > (b.position || '') ? 1 : 0));
    for (const t of sorted) {
      const id = hubOf(t.id);
      if (!live(id)) continue;
      if (oneWay && t.parent && !live(hubOf(t.parent))) continue; // under one that's going: not in place
      const parent = hubOf(t.parent) ?? '';
      gGroups.set(parent, [...(gGroups.get(parent) || []), id!]);
    }
    // Moved in Google, and not in the hub: placed in the hub between its new neighbours.
    // (Kept one way, it's moved back below, as the hub's order wins.)
    const groups = oneWay ? [] : [...gGroups.entries()].sort((a, b) => (a[0] ? 1 : 0) - (b[0] ? 1 : 0));
    for (const [parent, seq] of groups) {
      const known = seq.filter((id) => { const l = links.get(id)!; return l.base.pos && (l.base.parent || '') === parent; });
      const order = [...known].sort((a, b) => byPlace({ pos: links.get(a)!.base.pos, id: a }, { pos: links.get(b)!.base.pos, id: b }));
      const rank = new Map(order.map((id, i) => [id, i]));
      const keep = staying(known.map((id) => rank.get(id)!));
      const still = new Set(known.filter((_, i) => keep[i]));
      for (let i = 0; i < seq.length; i++) {
        const id = seq[i], h = hub.get(id)!, l = links.get(id)!;
        if (still.has(id) || (l.base.pos && moved(h, l))) continue; // in place, or the hub's move wins
        const before = i > 0 ? hub.get(seq[i - 1])!.position : '';
        const next = seq.slice(i + 1).find((x) => still.has(x));
        const parentId = parent || null;
        if (parentId && live(parentId)?.parent) continue; // Google allows one level, as does the app
        setHub({ ...h, parent: parentId, position: between(before, next ? hub.get(next)!.position : null) });
      }
    }
  }
  // New ones from Google that weren't in its open tasks (completed): at the end
  for (const id of fromGoogle.values()) {
    const h = hub.get(id)!;
    if (h.position) continue;
    const last = [...hub.values()].filter((x) => x.id !== id && (x.parent || '') === (h.parent || '') && x.position)
      .sort((a, b) => byPlace({ pos: a.position, id: a.id }, { pos: b.position, id: b.id })).pop();
    setHub({ ...h, position: between(last ? last.position : '', null) });
  }

  const siblings = (parent: string | null) => [...hub.values()].filter((x) => !x.deleted_at && (x.parent || '') === (parent || ''))
    .sort((a, b) => byPlace({ pos: a.position, id: a.id }, { pos: b.position, id: b.id }));
  // Google's apps won't show a list that has subtasks of subtasks, as when one person
  // puts A under B while another puts B under C. A goes under C too, after B.
  for (const id of [...hub.keys()]) {
    const h = live(id), up = live(h?.parent);
    if (!h || !up || !live(up.parent)) continue;
    const passed = new Set([h.id]);
    let top = up;
    while (!passed.has(top.id) && live(top.parent)) {
      passed.add(top.id);
      top = live(top.parent)!;
    }
    const parent = passed.has(top.id) ? null : top.id; // null if they're each under the other
    const after = siblings(parent).find((x) => x.id !== id && x.position > up.position);
    setHub({ ...h, parent, position: between(up.position, after ? after.position : null) });
  }
  // Positions get longer as tasks are added, and would end up too long to save: shared
  // out again before then
  for (const parent of new Set([...hub.values()].filter((h) => !h.deleted_at && h.position.length > POSITION_LONG).map((h) => h.parent))) {
    const group = siblings(parent), places = spread(group.length);
    group.forEach((h, i) => { if (h.position !== places[i]) setHub({ ...h, position: places[i] }); });
  }

  // ---- Save the hub's side, as the member
  if (write.size) {
    const rows = [...write.values()].map((h) => ({
      id: h.id, parent: h.parent, title: h.title, notes: h.notes, due: h.due, deadline: h.deadline, status: h.status,
      completed: h.completed, position: h.position || '5', deleted_at: h.deleted_at,
      seen: seen.get(h.id) ?? null,
    }));
    const { data, error } = await db.rpc('apply_copy_changes', { l: c.list_id, u: c.user_id, rows });
    if (error?.code === 'PT409') throw new Changed('changed meanwhile');
    if (error?.code === 'PT403') throw new Changed('made a viewer meanwhile'); // so it starts again, one way
    if (error) throw error;
    for (const r of (data || []) as { id: string; updated: string }[]) { const h = hub.get(r.id); if (h) h.updated = r.updated; }
  }
  // Linked at once, so a run that stops below doesn't bring them in twice
  const broughtIn = [...fromGoogle.values()].map((id) => links.get(id)).filter((l) => !!l);
  if (broughtIn.length) {
    const { error } = await db.from('google_copy_tasks').upsert(broughtIn.map((l) => ({
      list_id: c.list_id, user_id: c.user_id, task_id: l.task_id, google_id: l.google_id, base: baseOf(hub.get(l.task_id)!, under(hub.get(l.task_id)!)),
    })));
    if (error) throw error;
  }

  // Those to make are recorded first, so a run that stops halfway doesn't make them twice
  const record = async () => {
    if (!toMake.size) return;
    const { error } = await db.from('google_copy_tasks').upsert([...toMake].map((id) => ({
      list_id: c.list_id, user_id: c.user_id, task_id: id, google_id: null, base: baseOf(hub.get(id)!, under(hub.get(id)!)),
    })));
    if (error) throw error;
  };

  // ---- Then Google's
  // Deleting a task there deletes its subtasks too, so any that are staying come out first
  // (and go where they belong below)
  const out = new Set<string>(); // google ids
  for (const t of open) {
    if (!t.parent || !deletes.has(t.parent) || deletes.has(t.id) || !live(hubOf(t.id))) continue;
    const answer = await g('POST', `lists/${enc(tasklist)}/tasks/${enc(t.id)}/move`);
    if (answer.status === 404) continue;
    ok(answer, 'move task');
    out.add(t.id);
  }
  // So does a completed one, or if it's been taken out of its task in the hub: it isn't
  // put in order below, and would go when the task's deleted
  const inOpen = new Map(open.map((t) => [t.id, t]));
  let again = false;
  for (const l of links.values()) {
    const h = live(l.task_id), from = l.base.parent;
    if (!h || !l.google_id || !from || out.has(l.google_id)) continue;
    const t = inOpen.get(l.google_id), parentGoogle = before.get(from)?.google_id ?? '', goes = deletes.has(parentGoogle);
    if (!goes && (h.parent === from || !moved(h, l))) continue; // still in its task
    if (t && t.parent !== parentGoogle) continue; // taken out in Google
    if (h.status !== 'completed' && (t || !goes)) continue; // open: put in order below
    const answer = await g('POST', `lists/${enc(tasklist)}/tasks/${enc(l.google_id)}/move`);
    if (answer.status !== 404 && answer.status !== 400) {
      ok(answer, 'move task');
      continue;
    }
    deletes.add(l.google_id); // it won't move: made again instead
    l.google_id = null;
    toMake.add(l.task_id);
    again = true;
  }
  if (again) await record();
  for (const id of deletes) {
    const answer = await g('DELETE', `lists/${enc(tasklist)}/tasks/${enc(id)}`);
    if (answer.status !== 404 && answer.status !== 410) ok(answer, 'delete task');
  }
  // Google has no deadline for a repeating task (400), and doesn't say which those are. One
  // it won't take is left out there, and noted, so it isn't asked again or read as cleared.
  const asking = async (l: Link | undefined, body: Record<string, unknown>, ask: (body: Record<string, unknown>) => Promise<Answer>): Promise<Answer> => {
    const answer = await ask(body);
    if (!('deadline' in body)) return answer;
    if (l) l.base.noDeadline = answer.status === 400;
    if (answer.status !== 400) return answer;
    const { deadline: _, ...rest } = body;
    return Object.keys(rest).length ? await ask(rest) : { status: 200, body: null };
  };
  for (const [id, body] of patches) {
    if (!Object.keys(body).length) continue;
    const l = byGoogle.get(id);
    const answer = await asking(l, body, (b) => g('PATCH', `lists/${enc(tasklist)}/tasks/${enc(id)}`, b));
    if (l && (answer.status === 404 || answer.body?.deleted)) { // moved to another list, or deleted meanwhile: made again, as an edit beats a delete
      l.google_id = null;
      byGoogle.delete(id);
      toMake.add(l.task_id);
    } else ok(answer, 'change task');
  }
  await record();

  // Hub order wins: make what's new in Google, and move what's out of place, parents first
  const googleOf = (id: string | null | undefined) => (id ? links.get(id)?.google_id ?? null : null);
  const hubGroups = new Map<string, string[]>();
  for (const h of hub.values()) {
    if (h.deleted_at || !links.has(h.id)) continue;
    if (h.status === 'completed' && !toMake.has(h.id)) continue; // order matters for open tasks
    const parent = h.parent && live(h.parent) ? h.parent : '';
    hubGroups.set(parent, [...(hubGroups.get(parent) || []), h.id]);
  }
  const groups = [...hubGroups.entries()].sort((a, b) => (a[0] ? 1 : 0) - (b[0] ? 1 : 0));
  const left = new Set<string>(); // for the next run, as this one's taken long enough
  for (const [parent, ids] of groups) {
    ids.sort((a, b) => byPlace({ pos: hub.get(a)!.position, id: a }, { pos: hub.get(b)!.position, id: b }));
    const parentGoogle = parent ? googleOf(parent) : null;
    if (parent && !parentGoogle) { // not made yet, as there wasn't time
      for (const id of ids) left.add(id);
      continue;
    }
    const inGoogle = readOrder ? (gGroups.get(parent) || []).filter((id) => ids.includes(id)) : [];
    const rank = new Map(ids.map((id, i) => [id, i]));
    const keep = staying(inGoogle.map((id) => rank.get(id)!));
    const placed = new Set(inGoogle.filter((_, i) => keep[i]));
    const above: string[] = []; // those already in place there, the nearest last
    // Puts one under its parent, after the last of those. Google won't put it after one that's
    // since been ticked in its own apps, or deleted (404), so then it goes after the one above.
    const put = async (path: string, body?: unknown): Promise<Answer> => {
      const tries = Math.min(above.length, parentGoogle ? 3 : 20); // (under a task, it may be that that's gone)
      let answer: Answer = { status: 404, body: null };
      for (let i = 0; i <= tries && answer.status === 404; i++) {
        const where = [parentGoogle && 'parent=' + enc(parentGoogle), i < tries && 'previous=' + enc(above[above.length - 1 - i])];
        answer = await g('POST', path + '?' + where.filter(Boolean).join('&'), body);
        if (answer.status !== 404) above.length = i < tries ? above.length - i : 0; // the rest go after it
      }
      return answer;
    };
    for (const id of ids) {
      const h = hub.get(id)!, l = links.get(id)!;
      if (enough()) {
        left.add(id);
        continue;
      }
      if (toMake.has(id)) {
        const body = bodyOf(ofHub(h));
        let answer = await asking(l, body, (b) => put(`lists/${enc(tasklist)}/tasks`, b));
        if (answer.status === 404 && parentGoogle) answer = await asking(l, body, (b) => g('POST', `lists/${enc(tasklist)}/tasks?`, b)); // nor under one
        l.google_id = ok(answer, 'make task').id;
      } else if (readOrder && !placed.has(id) && h.status !== 'completed' && l.google_id) {
        const answer = await put(`lists/${enc(tasklist)}/tasks/${enc(l.google_id)}/move`);
        if (answer.status !== 404) ok(answer, 'move task');
      }
      if (l.google_id && h.status !== 'completed') above.push(l.google_id);
    }
  }

  // ---- What both now have
  const rows: { list_id: string; user_id: string; task_id: string; google_id: string | null; base: Base }[] = [];
  for (const l of links.values()) {
    const h = live(l.task_id);
    if (!h || !l.google_id) continue;
    const base = baseOf(h, under(h));
    if (h.deadline && l.base.noDeadline) base.noDeadline = true;
    if (left.has(l.task_id)) Object.assign(base, { parent: l.base.parent, pos: l.base.pos }); // not moved yet
    const old = before.get(l.task_id);
    if (!old || old.google_id !== l.google_id || !sameBase(old.base, base)) {
      rows.push({ list_id: c.list_id, user_id: c.user_id, task_id: l.task_id, google_id: l.google_id, base });
    }
  }
  const gone = linkRows.filter((x) => !links.has(x.task_id) || !live(x.task_id)).map((x) => x.task_id);
  for (let i = 0; i < gone.length; i += 100) { // they go in the address, which can't be too long
    const { error } = await db.from('google_copy_tasks').delete().eq('list_id', c.list_id).eq('user_id', c.user_id).in('task_id', gone.slice(i, i + 100));
    if (error) throw error;
  }
  if (rows.length) {
    const { error } = await db.from('google_copy_tasks').upsert(rows);
    if (error) throw error;
  }
  return {
    tasklist, title_seen: viewer ? nameOf(title) : title, pulled_to: pulledTo, order_seen: readOrder ? now : c.order_seen, view_only: viewer,
    ...(left.size ? { dirty: true } : {}),
  };
}

function baseOf(h: Hub, parent: string | null): Base {
  return { ...ofHub(h), parent, pos: h.position };
}

function sameBase(a: Base, b: Base): boolean {
  return same(a, b) && !!a.noDeadline === !!b.noDeadline && time(a.completed) === time(b.completed) && (a.parent || null) === (b.parent || null) && a.pos === b.pos;
}

// ---- Runs

type Claim = { l?: string | null; u?: string | null; only_dirty?: boolean; how_many?: number };

async function claim(db: SupabaseClient, args: Claim): Promise<Copy[]> {
  const { data, error } = await db.rpc('claim_copies', args);
  if (error) throw error;
  return (data || []) as Copy[];
}

// Syncs one copy, and again while it changed meanwhile.
async function syncAgain(d: Deps, c: Copy, asked: boolean): Promise<Outcome> {
  let outcome = await syncCopy(d, c, asked);
  for (let i = 0; i < 3 && outcome.state === 'on'; i++) {
    const [again] = await claim(d.db, { l: c.list_id, u: c.user_id, only_dirty: true });
    if (!again) break;
    outcome = await syncCopy(d, again);
  }
  return outcome;
}

// Someone's own copy of a list, now: waits a few seconds if another run has it.
export async function syncMine(d: Deps, list: string, user: string): Promise<Outcome | null> {
  for (let i = 0; i < 25; i++) {
    const [c] = await claim(d.db, { l: list, u: user });
    if (c) return await syncAgain(d, c, true);
    const { data } = await d.db.from('google_copies').select('wanted,state,tasklist,locked_until').eq('list_id', list).eq('user_id', user).maybeSingle();
    if (!data) return null; // not in that list
    if (!data.wanted) return { state: data.state, tasklist: data.tasklist, calls: 0 };
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { state: 'busy', tasklist: null, calls: 0 };
}

// The copies of these lists that are behind, or (lists null) any that are due, and
// Google lists waiting to be deleted. A few at a time.
export async function syncDue(d: Deps, lists: string[] | null): Promise<number> {
  const copies: Copy[] = [];
  if (lists) for (const l of lists) copies.push(...await claim(d.db, { l, only_dirty: true }));
  else copies.push(...await claim(d.db, { how_many: 50 }));
  let next = 0;
  const worker = async () => { while (next < copies.length) await syncAgain(d, copies[next++], false); };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (!lists) await removeCopies(d);
  return copies.length;
}

export async function removeCopies(d: Deps): Promise<void> {
  const { data } = await d.db.from('google_copies_to_remove').select('id,user_id,tasklist').order('id').limit(20);
  for (const r of (data || []) as { id: number; user_id: string; tasklist: string }[]) {
    try {
      const { data: sub } = await d.db.rpc('google_sub_of', { u: r.user_id });
      const token = sub ? await d.token(sub as string) : null;
      if (!token) continue; // tried again later, for a week
      const answer = await d.google('DELETE', `users/@me/lists/${enc(r.tasklist)}`, token);
      if (answer.status === 204 || answer.status === 200 || answer.status === 404) {
        await d.db.from('google_copies_to_remove').delete().eq('id', r.id);
      }
    } catch (error) { // Google busy getting the token: tried again later
      console.warn('google-copies: removing', r.id, (error as Error).message);
    }
  }
}
