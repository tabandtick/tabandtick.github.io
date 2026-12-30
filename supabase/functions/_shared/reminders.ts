// Reminders: on the day a task is due, at the time you chose (9:00 to start), each phone
// and browser you've let show them gets one. Used by functions/reminders, and the tests.
//
// Every minute the database hands over the devices whose time has come today, in each
// one's own time zone (claim_reminders, which marks them reminded). For each account,
// which tasks are due that day is read from Google Tasks then, with the server's kept
// sign-in, and sent on through push.ts. Nothing about the tasks is kept.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4';
import { deadlineDay, type Google } from './copies.ts';
import { allLists, type Ask } from './keys.ts';
import type { Device, Message, Outcome } from './push.ts';

export type Claimed = Device & { id: string; google_sub: string | null; day: string };
export type DueTask = { list: string; listTitle: string; task: string; title: string; deadline?: true };

// A task with a time of its own, due on a device now: see task_reminders
export type ClaimedTask = Device & { id: string; reminder: string; google_sub: string | null; tasklist: string; task: string; at_minute: number; day: string; days_before?: number };

// Shared tasks given to someone, to tell them of on a device of theirs: see assign_notices.
// tasks is how many the same person gave them in that list together (title is the newest's,
// and task_id its id on the server); before …_assign_notice_limits.sql there was one for
// each task, and no by_user, tasks or task_id.
export type ClaimedNotice = Device & {
  notice: number; device: string; title: string; list_title: string; by_name: string; list: string; task: string | null;
  by_user?: string | null; tasks?: number; task_id?: string;
};

export type Deps = {
  claimTimed?: (howMany: number) => Promise<ClaimedTask[]>;
  againTimed?: (pairs: { reminder: string; id: string }[]) => PromiseLike<unknown>; // not sent: try again in a minute
  dropTimed?: (reminders: string[]) => PromiseLike<unknown>; // the task is gone, or done
  timed?: (sub: string) => Promise<string[]>; // the account's tasks that have a time of their own
  elsewhere?: (sub: string) => Promise<string[]>; // the account's copies of shared tasks given to someone else, or in lists it can only view
  claimNotices?: (howMany: number) => Promise<ClaimedNotice[]>;
  claim: (howMany: number) => Promise<Claimed[]>;
  again: (ids: string[]) => PromiseLike<unknown>;  // not sent: try again in a minute
  forget: (ids: string[]) => PromiseLike<unknown>; // the device no longer takes them
  google: Google;
  token: (sub: string) => Promise<string | null>;
  forgetToken: (sub: string) => Promise<unknown>;
  send: (device: Device, message: Message) => Promise<Outcome | 'off'>; // 'off': that kind isn't set up
  until?: number; // stop claiming after this time (ms), as the function's time is limited
};

const enc = encodeURIComponent;
const ALONE = 3; // up to this many due tasks get one each; more get one for them all

function nextDay(day: string): string {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// The open tasks due that day (YYYY-MM-DD), in every list, or null if Google couldn't
// be asked. Google keeps a task's date as midnight UTC. Then those whose deadline is that
// day: Google can't be asked for those alone, so each list's open tasks are asked for by
// id and deadline only, and just the ones it's the day for are read, for their titles.
export async function dueTasks(ask: Ask, day: string): Promise<DueTask[] | null> {
  const all = await allLists(ask);
  if (!('lists' in all)) return null;
  const due: DueTask[] = [];
  for (const list of all.lists) {
    let page = '';
    do {
      const answer = await ask('GET', 'lists/' + enc(list.id) + '/tasks?maxResults=100&showCompleted=false&showHidden=false&showAssigned=true' +
        '&dueMin=' + enc(day + 'T00:00:00.000Z') + '&dueMax=' + enc(nextDay(day) + 'T00:00:00.000Z') + (page ? '&pageToken=' + enc(page) : ''));
      if (answer.status === 404) break; // deleted meanwhile
      if (answer.status !== 200) return null;
      for (const t of answer.body?.items || []) {
        const title = (t.title || '').trim();
        if (title && t.status !== 'completed' && (t.due || '').slice(0, 10) === day) due.push({ list: list.id, listTitle: list.title, task: t.id, title });
      }
      page = answer.body?.nextPageToken || '';
    } while (page);
    const have = new Set(due.map((t) => t.task));
    do {
      const answer = await ask('GET', 'lists/' + enc(list.id) + '/tasks?maxResults=100&showCompleted=false&showHidden=false&showAssigned=true' +
        '&fields=' + enc('items(id,deadline),nextPageToken') + (page ? '&pageToken=' + enc(page) : ''));
      if (answer.status === 404) break;
      if (answer.status !== 200) return null;
      for (const t of answer.body?.items || []) {
        if (deadlineDay(t.deadline) !== day || have.has(t.id)) continue;
        const one = await ask('GET', 'lists/' + enc(list.id) + '/tasks/' + enc(t.id) + '?fields=' + enc('id,title,status'));
        if (one.status === 404) continue;
        if (one.status !== 200) return null;
        const title = (one.body?.title || '').trim();
        if (title && one.body?.status !== 'completed') due.push({ list: list.id, listTitle: list.title, task: t.id, title, deadline: true });
      }
      page = answer.body?.nextPageToken || '';
    } while (page);
  }
  return due;
}

// What to send for them: one each, or, for more than a few, one that names them
export function messagesFor(due: DueTask[], day: string): Message[] {
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  if (due.length <= ALONE) {
    return due.map((t) => ({ title: cut(t.title, 200), body: (t.deadline ? 'Deadline today' : 'Due today') + (t.listTitle ? ' · ' + cut(t.listTitle, 100) : ''), tag: 'task-' + t.task, list: t.list, task: t.task }));
  }
  const named = due.slice(0, 3).map((t) => cut(t.title, 60)).join(', ');
  const lists = new Set(due.map((t) => t.list));
  return [{
    title: due.length + ' tasks due today',
    body: named + ' and ' + (due.length - 3) + ' more',
    tag: 'due-' + day,
    list: lists.size === 1 ? due[0].list : undefined,
  }];
}

// Sends what's due to every device whose time has come, until there are none
export async function sendDue(d: Deps): Promise<{ sent: number; devices: number }> {
  let sent = 0, devices = 0;
  for (;;) {
    if (d.until && Date.now() > d.until) break;
    const claimed = await d.claim(50);
    if (!claimed.length) break;
    devices += claimed.length;
    // Each account's tasks are read once for all its devices on the same day
    const groups = new Map<string, Claimed[]>();
    for (const c of claimed) {
      const key = (c.google_sub || '') + ' ' + c.day;
      groups.set(key, [...(groups.get(key) || []), c]);
    }
    for (const group of groups.values()) {
      const { google_sub: sub, day } = group[0];
      if (!sub) continue; // no Google account: nothing to read
      const due = await read(d, sub, day).catch((error) => { console.error('reminders read', error); return undefined; });
      if (due === undefined) { await d.again(group.map((c) => c.id)); continue; } // Google busy
      if (due === null) continue; // no permission: logging in again gives it back
      // A task with a time of its own is reminded of then, not now (its deadline still is).
      // A shared one given to someone else is theirs to be reminded of; nobody is reminded
      // of those in a list they can only view.
      const own = new Set(d.timed ? await d.timed(sub).catch(() => [] as string[]) : []);
      const theirs = new Set(d.elsewhere ? await d.elsewhere(sub).catch(() => [] as string[]) : []);
      const messages = messagesFor(due.filter((t) => !theirs.has(t.task) && (t.deadline || !own.has(t.task))), day);
      const gone: string[] = [], retry: string[] = [];
      for (const device of group) {
        let fails = 0;
        for (const message of messages) {
          const outcome = await d.send(device, message).catch((error) => { console.error('reminders send', error); return 'failed' as const; });
          if (outcome === 'gone') { gone.push(device.id); break; }
          if (outcome === 'failed') fails++;
          if (outcome === 'sent') sent++;
        }
        if (messages.length && fails === messages.length) retry.push(device.id);
      }
      if (gone.length) await d.forget(gone);
      if (retry.length) await d.again(retry);
    }
  }
  return { sent, devices };
}

// Sends the reminders of tasks with a time of their own, whose time has come. Each task
// is read from Google Tasks first: only one still open and due that day is reminded of,
// or, for one to be reminded of days before (…_remind_days_before.sql), due that many days
// on. One that's gone or done loses its time.
export async function sendTimed(d: Deps): Promise<{ sent: number; devices: number }> {
  let sent = 0, devices = 0;
  if (!d.claimTimed) return { sent, devices };
  const time = (minute: number) => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
  for (;;) {
    if (d.until && Date.now() > d.until) break;
    const claimed = await d.claimTimed(50);
    if (!claimed.length) break;
    devices += claimed.length;
    const groups = new Map<string, ClaimedTask[]>();
    for (const c of claimed) {
      const key = c.reminder + ' ' + c.day;
      groups.set(key, [...(groups.get(key) || []), c]);
    }
    const asks = new Map<string, Ask | null>();
    for (const group of groups.values()) {
      const { google_sub: sub, day, tasklist, task, reminder, at_minute } = group[0];
      const before = group[0].days_before || 0, dueDay = daysOn(day, before);
      const pairs = group.map((c) => ({ reminder, id: c.id }));
      if (!sub) continue;
      if (!asks.has(sub)) asks.set(sub, await asker(d, sub));
      const ask = asks.get(sub);
      if (!ask) continue; // no permission: logging in again gives it back
      const answer = await ask('GET', 'lists/' + enc(tasklist) + '/tasks/' + enc(task) + '?fields=' + enc('id,title,status,due,deleted,hidden'))
        .catch((error) => { console.error('reminders read', error); return null; });
      if (!answer || (answer.status !== 200 && answer.status !== 404)) {
        if (answer && (answer.status === 401 || answer.status === 403)) continue;
        await d.againTimed?.(pairs); // Google busy
        continue;
      }
      const t = answer.status === 200 ? answer.body : null;
      if (!t || t.deleted || t.hidden || t.status === 'completed') { await d.dropTimed?.([reminder]); continue; }
      const title = (t.title || '').trim();
      if (!title || (t.due || '').slice(0, 10) !== dueDay) continue; // due another day: not today
      const body = before === 0 ? 'Due today at ' + time(at_minute) : before === 1 ? 'Due tomorrow' : 'Due ' + dayName(dueDay);
      const message: Message = { title: title.length > 200 ? title.slice(0, 199) + '…' : title, body, tag: 'task-' + task, list: tasklist, task };
      const gone: string[] = [], retry: { reminder: string; id: string }[] = [];
      for (const device of group) {
        const outcome = await d.send(device, message).catch((error) => { console.error('reminders send', error); return 'failed' as const; });
        if (outcome === 'gone') gone.push(device.id);
        if (outcome === 'failed') retry.push({ reminder, id: device.id });
        if (outcome === 'sent') sent++;
      }
      if (gone.length) await d.forget(gone);
      if (retry.length) await d.againTimed?.(retry);
    }
  }
  return { sent, devices };
}

// The day that many days after another (2026-12-31 and 1: 2027-01-01)
export function daysOn(day: string, days: number): string {
  if (!days) return day;
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// A day as in a reminder: "Thursday 31 December"
export function dayName(day: string): string {
  const d = new Date(day + 'T00:00:00Z');
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return days[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + months[d.getUTCMonth()];
}

// The same short name for the same thing (FNV-1a), for a push's tag: push services keep
// tags short (a browser's Topic is at most 32 letters). invites.ts uses it too.
export function short(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

// What to send for a claimed notice: "Wash up", "Assigned to you by Alex · Chores"; for
// several given together, "Wash up and 11 more", opening the list. Its tag is the task's,
// so the same task given again replaces it rather than piling up; for several, the newest
// task's with the list's and the giver's, so a later lot shows too rather than quietly
// taking the place of one not yet seen (the database tells each person once a minute at most).
export function noticeMessage(c: ClaimedNotice): Message {
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const title = (c.title || '').trim() || 'A task';
  const by = (c.by_name || '').trim().split(/\s+/)[0];
  const more = Math.max((c.tasks || 1) - 1, 0);
  return {
    title: more ? cut(title, 150) + ' and ' + more + ' more' : cut(title, 200),
    body: 'Assigned to you' + (by ? ' by ' + cut(by, 60) : '') + (c.list_title ? ' · ' + cut(c.list_title, 100) : ''),
    tag: 'assigned-' + short((more ? c.list + ' by ' + (c.by_user || c.by_name || '') + ' ' : 'task ') + (c.task_id || c.task || c.notice)),
    list: c.list, task: more ? undefined : c.task || undefined,
  };
}

// Tells each person given tasks in a shared list, on each of their devices. The database
// tells each person at most once a minute, and puts tasks given together as one
// (claim_assign_notices). One that couldn't be sent is dropped, not tried again, as was
// decided: the task shows as theirs in Tab & Tick all the same.
export async function sendNotices(d: Deps): Promise<{ sent: number; devices: number }> {
  let sent = 0, devices = 0;
  if (!d.claimNotices) return { sent, devices };
  for (;;) {
    if (d.until && Date.now() > d.until) break;
    const claimed = await d.claimNotices(20);
    if (!claimed.length) break; // nothing more to send: the claim goes on past any it can't
    devices += claimed.length;
    const gone = new Set<string>();
    for (const c of claimed) {
      if (gone.has(c.device)) continue;
      const outcome = await d.send({ kind: c.kind, address: c.address, keys: c.keys }, noticeMessage(c)).catch((error) => { console.error('notices send', error); return 'failed' as const; });
      if (outcome === 'gone') gone.add(c.device);
      if (outcome === 'sent') sent++;
    }
    if (gone.size) await d.forget([...gone]);
  }
  return { sent, devices };
}

// Asks Google as that account, with a new token once if the kept one was revoked and
// allowed again: null if the server hasn't its permission
async function asker(d: Deps, sub: string): Promise<Ask | null> {
  let token = await d.token(sub), renewed = false;
  if (!token) return null;
  return async (method, path, body) => {
    const answer = await d.google(method, path, token!, body);
    if (answer.status !== 401 || renewed) return answer;
    renewed = true;
    await d.forgetToken(sub);
    const another = await d.token(sub);
    if (!another) return answer;
    token = another;
    return await d.google(method, path, token, body);
  };
}

// That account's tasks due that day: null if the server hasn't its permission, and an
// error if Google couldn't be asked
async function read(d: Deps, sub: string, day: string): Promise<DueTask[] | null> {
  const ask = await asker(d, sub);
  if (!ask) return null;
  const due = await dueTasks(ask, day);
  if (due === null) {
    const check = await ask('GET', 'users/@me/lists?maxResults=1');
    if (check.status === 401 || check.status === 403) return null;
    throw new Error('google ' + check.status);
  }
  return due;
}

// ---- A request from a signed-in page (functions/reminders):
//   { device: { kind, address, keys?, zone } }  this phone or browser takes reminders
//   { forget: { kind, address } }               not any more, for this account
//   { on: true|false, at: minutes after midnight }  the account's choice
//   { assigned: true|false }   whether to be told when someone assigns you a task, apart
//                              from reminders (…_assign_notices_switch.sql); a page from
//                              before it doesn't send it, and changes nothing of it
//   { shared: true|false }     whether to be told when someone shares a list with you
//                              (…_share_notices.sql: only on phones and browsers; the
//                              email to your address goes whatever this is), likewise
// Each answers { on, at, assigned, shared, allowed }: allowed is whether the server has the
// account's permission to read its tasks, without which it can't know what's due.
// (Being told needs no such permission, nor a phone or browser of its own: it goes to
// those that take reminders.)

const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[\w-]+\.notify\.windows\.com)$/;

function validAddress(kind: string, address: unknown): address is string {
  if (typeof address !== 'string' || address.length > 4096) return false;
  if (kind === 'web') {
    try {
      const url = new URL(address);
      return url.protocol === 'https:' && PUSH_HOSTS.test(url.hostname); // only browsers' push services
    } catch { return false; }
  }
  if (kind === 'ios') return /^[0-9a-f]{64,200}$/i.test(address);
  return kind === 'android' && /^[\w:.-]{20,4096}$/.test(address);
}

function validZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length > 64) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
}

const B64URL = /^[\w-]{10,200}$/;

export async function reminderRequest(db: SupabaseClient, user: string, body: any): Promise<{ status: number; body: unknown }> {
  const fail = (status: number, error: string) => ({ status, body: { error } });
  if (!body || typeof body !== 'object') return fail(400, 'asked');

  if (body.device) {
    const { kind, address, keys, zone } = body.device;
    if (!['web', 'ios', 'android'].includes(kind) || !validAddress(kind, address) || !validZone(zone)) return fail(400, 'asked');
    if (kind === 'web' && !(keys && B64URL.test(keys.p256dh) && B64URL.test(keys.auth))) return fail(400, 'asked');
    const { error } = await db.from('reminder_devices').upsert({
      user_id: user, kind, address, keys: kind === 'web' ? { p256dh: keys.p256dh, auth: keys.auth } : null,
      time_zone: zone, last_seen_at: new Date().toISOString(),
    }, { onConflict: 'user_id,kind,address' });
    if (error) throw error;
  }
  if (body.forget) {
    const { kind, address } = body.forget;
    if (typeof kind !== 'string' || typeof address !== 'string') return fail(400, 'asked');
    const { error } = await db.from('reminder_devices').delete().eq('user_id', user).eq('kind', kind).eq('address', address);
    if (error) throw error;
  }
  if (body.on !== undefined || body.at !== undefined || body.assigned !== undefined || body.shared !== undefined) {
    if ((body.on !== undefined && typeof body.on !== 'boolean') ||
      (body.at !== undefined && !(Number.isInteger(body.at) && body.at >= 0 && body.at < 1440)) ||
      (body.assigned !== undefined && typeof body.assigned !== 'boolean') ||
      (body.shared !== undefined && typeof body.shared !== 'boolean')) return fail(400, 'asked');
    const change: Record<string, unknown> = { user_id: user, updated_at: new Date().toISOString() };
    if (body.on !== undefined) change.turned_on = body.on;
    if (body.at !== undefined) change.at_minute = body.at;
    if (body.assigned !== undefined) change.tell_assigned = body.assigned;
    if (body.shared !== undefined) change.tell_shared = body.shared;
    const { error } = await db.from('reminder_settings').upsert(change, { onConflict: 'user_id' });
    if (error) throw error;
  }
  const { data, error } = await db.from('reminder_settings').select('turned_on, at_minute, tell_assigned, tell_shared').eq('user_id', user).maybeSingle();
  if (error) throw error;
  // Whether the server can read the account's tasks, to know what's due
  const { data: sub } = await db.rpc('google_sub_of', { u: user });
  const kept = sub ? await db.from('google_tokens').select('google_sub').eq('google_sub', sub).maybeSingle() : { data: null, error: null };
  if (kept.error) throw kept.error;
  return { status: 200, body: {
    on: data ? data.turned_on : true, at: data ? data.at_minute : 540, assigned: data ? data.tell_assigned : true, shared: data ? data.tell_shared : true,
    allowed: !!kept.data,
  } };
}
