// "Hey Siri, add a task": what was said, made into a task in your Google Tasks, and a
// sentence for Siri to say back. Used by functions/voice, and by the tests.
//
// "Milk to Shopping" (or "on my Shopping list", "to the shopping list"...) goes to the
// list of that name; anything else to the list chosen for Siri in Tab & Tick, or the
// first. A date at the end is read as Tab & Tick reads one typed: "Dentist tomorrow",
// "Pay rent fri", "Birthday on 5 dec".
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4';
import { allLists, asOwner, type Deps, findKey, type List, ownerOf, type Server } from './keys.ts';
import { type Answer, refused, VIEW_ONLY } from './copies.ts';

// ---- Reading what was said

// Tab & Tick's typedDate (tasks.js), here for the server. tests/voice.test.ts checks
// the two read the same.
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function isoDay(date: Date): string {
  const two = (n: number) => (n < 10 ? '0' : '') + n;
  return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate());
}

export function typedDate(text: string, now: Date): { title: string; due: string } | null {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const after = (days: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
  const weekday = '(sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?';
  // Whole names or their short forms only: "Buy 4 marbles" or "Read 3 novels" aren't dates
  const month = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
  const NUMBERS = ['a', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  // The next such day, from today: this year, or the next that has it (29 February); none
  // if it isn't a real date
  const dayOf = (day: number, name: string) => {
    const m = MONTHS.indexOf((name || '').slice(0, 3));
    if (m < 0 || day < 1 || day > 31) return null;
    for (let year = today.getFullYear(); year <= today.getFullYear() + 8; year++) {
      const d = new Date(year, m, day);
      if (d.getMonth() === m && d >= today) return d;
    }
    return null;
  };
  const rules: [RegExp, (m: RegExpMatchArray, before: string) => Date | null][] = [
    [/^(?:today|tod)$/, () => today],
    [/^(?:tomorrow|tmrw|tmr|tomorow)$/, () => after(1)],
    [/^next week$/, () => after(((8 - today.getDay()) % 7) || 7)], // Monday
    [new RegExp('^(next |this )?' + weekday + '$'), (m, before) => {
      // "sun", "sat" and "wed" are words too ("Enjoy the sun"): alone, only after on, by or due
      if (!m[1] && /^(sun|sat|wed)$/.test(m[0]) && !/^(on|by|due)$/.test(before)) return null;
      const want = WEEKDAYS.indexOf(m[2].slice(0, 3)), ahead = ((want - today.getDay() + 7) % 7) || 7;
      return after(ahead + (m[1] === 'next ' ? 7 : 0));
    }],
    [/^in (\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten) (day|days|week|weeks)$/, (m) => {
      const n = /^\d/.test(m[1]) ? +m[1] : Math.max(1, NUMBERS.indexOf(m[1]));
      return after(n * (m[2].charAt(0) === 'w' ? 7 : 1));
    }],
    [new RegExp('^(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ' + month + '$'), (m) => dayOf(+m[1], m[2])],
    [new RegExp('^' + month + ' (?:the )?(\\d{1,2})(?:st|nd|rd|th)?$'), (m) => dayOf(+m[2], m[1])],
    [/^(\d{1,2})\/(\d{1,2})$/, (m) => dayOf(+m[1], MONTHS[+m[2] - 1])], // day/month, as in the UK
  ];
  const words = text.replace(/\s+$/, '').split(/\s+/);
  for (let take = Math.min(4, words.length - 1); take >= 1; take--) { // the longest ending first
    const end = words.slice(-take).join(' ').toLowerCase(), rest = words.slice(0, -take);
    const before = (rest[rest.length - 1] || '').toLowerCase();
    for (const [re, read] of rules) {
      const m = end.match(re), date = m && read(m, before);
      if (!date) continue;
      if (/^(on|by|due)$/i.test(rest[rest.length - 1] || '') && rest.length > 1) rest.pop();
      return { title: rest.join(' '), due: isoDay(date) };
    }
  }
  return null;
}

// A list's name as said: "my Shopping list" and "shopping" are both Shopping
function plain(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^(my|the|our) /, '').replace(/ list$/, '');
}

// "Milk to Shopping": the task, and the list named, if there's one of that name. The
// last "to" first, then earlier ones, for lists like "Things to buy"; "Send a card to
// Mum" stays as it is. A shared list you can only view is named without its " (view
// only)", so Siri can say so.
function namedList(text: string, lists: List[]): { title: string; list: List } | null {
  const splits = [...text.matchAll(/\s+(?:to|on|onto|in|into)\s+/gi)].reverse();
  const viewed = (l: List) => (l.title.endsWith(VIEW_ONLY) ? plain(l.title.slice(0, -VIEW_ONLY.length)) : null);
  for (const s of splits) {
    const title = text.slice(0, s.index).trim(), want = plain(text.slice((s.index || 0) + s[0].length));
    const list = title && want ? lists.find((l) => plain(l.title) === want) || lists.find((l) => viewed(l) === want) : undefined;
    if (list) return { title, list };
  }
  return null;
}

export type Said = { title: string; due: string | null; list: List | null };

export function readSaid(said: string, lists: List[], now: Date): Said {
  let text = said.trim().replace(/^["“”']+|["“”']+$/g, '').replace(/[.!?]+$/, '').trim();
  let due: string | null = null;
  const dated = typedDate(text, now); // "Dentist to Personal tomorrow"
  if (dated && dated.title) ({ title: text, due } = dated);
  const named = namedList(text, lists);
  if (named) text = named.title.replace(/^add\s+(?=\S)/i, ''); // "Add milk to Shopping"
  if (!due) { // "Dentist tomorrow to Personal"
    const again = typedDate(text, now);
    if (again && again.title) ({ title: text, due } = again);
  }
  text = text.trim();
  return { title: text.charAt(0).toUpperCase() + text.slice(1), due, list: named ? named.list : null };
}

// ---- Adding it

export type Asked = { text?: unknown; today?: unknown; tasklist?: string | null };

// What Siri says, in every case: the shortcut speaks whatever comes back.
export const SAY = {
  nothing: 'There was nothing to add.',
  key: 'This shortcut’s key isn’t right. Make a new one in Tab & Tick, under Siri in the account menu.',
  google: 'Tab & Tick can’t reach your Google Tasks. Open Tab & Tick and log in again.',
  busy: 'Google Tasks didn’t answer. Try again in a moment.',
  viewOnly: (list: string) => 'You can only view ' + list + ', so nothing was added to it.',
};

export async function addSaid(d: Deps, asked: Asked): Promise<string> {
  const said = typeof asked.text === 'string' ? asked.text.slice(0, 2000) : '';
  if (!said.trim()) return SAY.nothing;
  const now = dayFrom(asked.today);
  const ask = await asOwner(d);
  if (!ask) return SAY.google;
  const sorry = (answer: Answer) => (refused(answer) ? SAY.google : SAY.busy);

  const all = await allLists(ask);
  if ('failed' in all) return sorry(all.failed);
  const lists = all.lists;
  const what = readSaid(said, lists, now);
  if (!what.title) return SAY.nothing;

  let list = what.list || lists.find((l) => l.id === asked.tasklist) || null;
  if (!list) { // your first list, which Google calls @default
    const first = await ask('GET', 'users/@me/lists/@default');
    if (first.status !== 200) return sorry(first);
    list = { id: first.body.id, title: first.body.title || '' };
  }
  // A shared list they can only view isn't added to (the sync would only take it out)
  const hub = await d.shared(list.id).catch(() => null);
  if (hub && d.viewOnly && await d.viewOnly(hub)) return SAY.viewOnly(list.title.endsWith(VIEW_ONLY) ? list.title.slice(0, -VIEW_ONLY.length) : list.title);
  const body: Record<string, string> = { title: what.title.slice(0, 1024) };
  if (what.due) body.due = what.due + 'T00:00:00.000Z';
  const made = await ask('POST', 'lists/' + encodeURIComponent(list.id) + '/tasks', body);
  if (made.status !== 200) return sorry(made);

  if (hub) await d.wake([hub]).catch(() => null);
  return 'Added “' + what.title + '” to ' + (list.title || 'your list') + (what.due ? ', for ' + when(what.due, now) : '') + '.';
}

// The day it is where the shortcut ran, as it says (yyyy-MM-dd); or else here
function dayFrom(today: unknown): Date {
  const m = typeof today === 'string' && today.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getMonth() === +m[2] - 1) return d;
  }
  return new Date();
}

// "today", "tomorrow", or "Friday 5 December"
function when(due: string, now: Date): string {
  const [y, m, d] = due.split('-').map(Number), day = new Date(y, m - 1, d);
  if (due === isoDay(now)) return 'today';
  if (due === isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))) return 'tomorrow';
  return day.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}

// ---- A request, as functions/voice gets it (and the tests' sync_server.ts)

// The key (from Authorization: Bearer), and the body: { text, today }
export async function voiceRequest(db: SupabaseClient, s: Server, given: string, body: Asked): Promise<{ status: number; text: string }> {
  const key = await findKey(db, given);
  if (!key) return { status: 401, text: SAY.key };
  const text = await addSaid(await ownerOf(db, s, key), { text: body.text, today: body.today, tasklist: key.tasklist });
  return { status: 200, text };
}
