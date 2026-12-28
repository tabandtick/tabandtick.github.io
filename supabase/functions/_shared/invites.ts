// Telling someone a list has been shared with them (…_share_notices.sql): an email to the
// address, through Resend, and, if they use Tab & Tick, a notification on the phones and
// browsers that take their reminders. Also telling someone they've been made a list's owner
// (…_make_owner.sql): a notification alone. Used by functions/reminders, and the tests.
//
// The database hands over the invites to tell of now, within its limits, and says which
// to email: none until the function has Resend's key, and then none are kept to send
// later. One that couldn't be sent isn't tried again, as with tasks given to someone: the
// list is shared all the same, and its link still opens it.
import type { Device, Message, Outcome } from './push.ts';
import { short } from './reminders.ts';

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// An invite to tell of (claim_share_notices): devices are the person's phones and
// browsers, if they use Tab & Tick; emailed, whether to email them too
export type ClaimedShare = {
  notice: number; list_id: string; email: string; role: string; list_title: string; by_name: string; by_email: string;
  emailed: boolean; devices: (Device & { id: string })[] | null;
};

// One email, as Resend takes it (id: so the same one is never sent twice)
export type Email = { id: string; from: string; to: string; reply_to?: string; subject: string; text: string; html: string };

export type ShareDeps = {
  claim: (howMany: number, emails: boolean) => Promise<ClaimedShare[]>;
  unsent: (notices: number[]) => PromiseLike<unknown>;  // not emailed after all
  forget: (devices: string[]) => PromiseLike<unknown>;  // the device no longer takes them
  send: (device: Device, message: Message) => Promise<Outcome | 'off'>;
  email?: ((email: Email) => Promise<boolean>) | null;  // none without Resend's key
  until?: number; // stop claiming after this time (ms)
};

export const SITE = 'https://tabandtick.com/';
const FROM = 'invites@tabandtick.com';

// What reaches a header or a notification: no line breaks or other control characters,
// spaces run together, and cut to a length
function plain(s: string | null | undefined, n: number): string {
  const one = String(s || '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

export function escape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const EMAIL = /^[^\s@<>"(),;:\\[\]]+@[^\s@<>"(),;:\\[\]]+\.[^\s@<>"(),;:\\[\]]+$/;

// The list's link, as Copy link gives it (shared.js): it opens the phone apps, or the site
export function joinLink(list: string): string {
  return SITE + 'join/#list=' + encodeURIComponent(list);
}

function who(c: ClaimedShare): string {
  return plain(c.by_name, 60) || plain(c.by_email, 100) || 'Someone';
}

// "Alex Morgan shared “Chores” with you", and "… to view" for a viewer
export function sharedLine(c: ClaimedShare): string {
  const title = plain(c.list_title, 100);
  return who(c) + ' shared ' + (title ? '“' + title + '”' : 'a list') + ' with you' + (c.role === 'viewer' ? ' to view' : '');
}

// The notification: tapped, it opens the list, once they've joined it (see openFromWidget
// in tasks.js). Its tag is the list's, so the same list shared again replaces it.
export function shareMessage(c: ClaimedShare): Message {
  return { title: sharedLine(c), body: 'Open it in Tab & Tick.', tag: 'shared-' + short(c.list_id), list: 'cloud:' + c.list_id };
}

// The email: who shared which list, and what they can do with it, its link, what Tab & Tick
// is, and why it came. From the person's name, by Tab & Tick's address, and a reply goes to
// them. Everything they chose (their name, the list's) is escaped in the HTML.
export function inviteEmail(c: ClaimedShare): Email {
  const name = who(c), title = plain(c.list_title, 100), to = c.email, link = joinLink(c.list_id);
  const by = EMAIL.test(c.by_email || '') ? c.by_email : '';
  const sender = plain(c.by_name, 60).replace(/["\\<>]/g, '');
  const list = title ? '“' + title + '”' : 'a list';
  const can = c.role === 'viewer' ? 'It’s view only: you can see it, but not change it.' : 'As an editor, you can change it too.';
  const text = [
    name + (by && by !== name ? ' (' + by + ')' : '') + ' shared ' + (title ? 'the list ' : '') + list + ' with you in Tab & Tick. ' + can,
    'Open it: ' + link,
    'Log in with the Google account for ' + to + ' to open it.',
    'Tab & Tick is a to-do list that works with your Google Tasks: the list goes in your Google Tasks too.',
    'You got this email because ' + name + ' shared a list with ' + to + ' in Tab & Tick. If you weren’t expecting it, you can ignore it.',
  ].join('\n\n') + '\n';
  const p = 'margin:0 0 16px';
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>' +
    '<body style="margin:0;padding:24px 16px;background:#ffffff;color:#1f1f1f;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5">' +
    '<div style="max-width:480px;margin:0 auto">' +
    '<p style="' + p + '"><strong>' + escape(name) + '</strong>' + (by && by !== name ? ' (' + escape(by) + ')' : '') + ' shared ' + (title ? 'the list <strong>' + escape(list) + '</strong>' : 'a list') +
    ' with you in Tab &amp; Tick. ' + escape(can) + '</p>' +
    '<p style="margin:0 0 24px"><a href="' + escape(link) + '" style="display:inline-block;padding:10px 24px;border-radius:20px;background:#6d4bd8;color:#ffffff;font-weight:600;text-decoration:none">Open the list</a></p>' +
    '<p style="' + p + '">Log in with the Google account for ' + escape(to) + ' to open it.</p>' +
    '<p style="' + p + ';color:#444746">Tab &amp; Tick is a to-do list that works with your Google Tasks: the list goes in your Google Tasks too.</p>' +
    '<p style="margin:0;color:#444746;font-size:13px">You got this email because ' + escape(name) + ' shared a list with ' + escape(to) + ' in Tab &amp; Tick. If you weren’t expecting it, you can ignore it.</p>' +
    '</div></body></html>';
  return {
    id: 'share-' + c.notice, from: '"' + (sender ? sender + ' (via Tab & Tick)' : 'Tab & Tick') + '" <' + FROM + '>', to, ...(by ? { reply_to: by } : {}),
    subject: sharedLine(c), text, html,
  };
}

// Sends one through Resend's API, at most two a second (its own limit): true if Resend took
// it. None without a key.
export function resend(f: Fetch, key: string, gap = 600): ((email: Email) => Promise<boolean>) | null {
  if (!key) return null;
  let last = 0;
  return async (e) => {
    const wait = last + gap - Date.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    last = Date.now();
    const response = await f('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': e.id },
      body: JSON.stringify({ from: e.from, to: [e.to], ...(e.reply_to ? { reply_to: e.reply_to } : {}), subject: e.subject, text: e.text, html: e.html }),
    });
    if (!response.ok) console.error('invite email', response.status, await response.text().catch(() => ''));
    else await response.body?.cancel();
    return response.ok;
  };
}

// Tells everyone invited, until there's nothing more to tell
export async function sendShares(d: ShareDeps): Promise<{ pushed: number; emailed: number; invites: number }> {
  let pushed = 0, emailed = 0, invites = 0;
  for (;;) {
    if (d.until && Date.now() > d.until) break;
    const claimed = await d.claim(20, !!d.email);
    if (!claimed.length) break; // nothing more to send: the claim goes on past any it can't
    invites += claimed.length;
    const gone = new Set<string>(), unsent: number[] = [];
    for (const c of claimed) {
      const message = shareMessage(c);
      for (const device of c.devices || []) {
        if (gone.has(device.id)) continue;
        const outcome = await d.send({ kind: device.kind, address: device.address, keys: device.keys }, message)
          .catch((error) => { console.error('invite send', error); return 'failed' as const; });
        if (outcome === 'gone') gone.add(device.id);
        if (outcome === 'sent') pushed++;
      }
      if (!c.emailed) continue;
      const ok = d.email ? await d.email(inviteEmail(c)).catch((error) => { console.error('invite email', error); return false; }) : false;
      if (ok) emailed++;
      else unsent.push(c.notice);
    }
    if (gone.size) await d.forget([...gone]);
    if (unsent.length) await d.unsent(unsent);
  }
  return { pushed, emailed, invites };
}

// ---- Telling someone they've been made a list's owner (make_owner, …_make_owner.sql), on
// the phones and browsers that take their reminders. The database hands over only those
// to send (not if they've turned being told of shared lists off), each once; one that
// couldn't be sent isn't tried again, as the list is theirs all the same.

export type ClaimedOwner = {
  notice: number; list_id: string; list_title: string; by_name: string; by_email: string; devices: (Device & { id: string })[] | null;
};

export type OwnerDeps = {
  claim: (howMany: number) => Promise<ClaimedOwner[]>;
  forget: (devices: string[]) => PromiseLike<unknown>;  // the device no longer takes them
  send: (device: Device, message: Message) => Promise<Outcome | 'off'>;
  until?: number; // stop claiming after this time (ms)
};

// "Alex Morgan made you the owner of “Chores”"
export function ownerLine(c: ClaimedOwner): string {
  const title = plain(c.list_title, 100);
  const by = plain(c.by_name, 60) || plain(c.by_email, 100) || 'Someone';
  return by + ' made you the owner of ' + (title ? '“' + title + '”' : 'a list');
}

// The notification: tapped, it opens the list. Its tag is the list's, so being made its
// owner again replaces it.
export function ownerMessage(c: ClaimedOwner): Message {
  return { title: ownerLine(c), body: 'Open it in Tab & Tick.', tag: 'owner-' + short(c.list_id), list: 'cloud:' + c.list_id };
}

// Tells everyone made an owner, until there's nothing more to tell
export async function sendOwners(d: OwnerDeps): Promise<{ pushed: number; notices: number }> {
  let pushed = 0, notices = 0;
  for (;;) {
    if (d.until && Date.now() > d.until) break;
    const claimed = await d.claim(20);
    if (!claimed.length) break; // nothing more to send: the claim goes on past any it can't
    notices += claimed.length;
    const gone = new Set<string>();
    for (const c of claimed) {
      const message = ownerMessage(c);
      for (const device of c.devices || []) {
        if (gone.has(device.id)) continue;
        const outcome = await d.send({ kind: device.kind, address: device.address, keys: device.keys }, message)
          .catch((error) => { console.error('owner send', error); return 'failed' as const; });
        if (outcome === 'gone') gone.add(device.id);
        if (outcome === 'sent') pushed++;
      }
    }
    if (gone.size) await d.forget([...gone]);
  }
  return { pushed, notices };
}
