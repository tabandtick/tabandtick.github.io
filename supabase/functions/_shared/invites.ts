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
// browsers, if they use Tab & Tick; emailed, whether to email them too; by_photo, the link
// to the Google picture of whoever shared it ('' if none; missing before …_invite_photo.sql)
export type ClaimedShare = {
  notice: number; list_id: string; email: string; role: string; list_title: string; by_name: string; by_email: string;
  by_photo?: string | null; emailed: boolean; devices: (Device & { id: string })[] | null;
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

// Their Google picture's link, if it's one: https, from Google's host for pictures, as the
// list's people see it (list_people). Anything else ('' if there's none), and the email shows
// their initial instead: a name and picture can be changed by their owner (user metadata).
export function googlePhoto(s: string | null | undefined): string {
  if (!s || s.length > 2000) return '';
  let u: URL;
  try { u = new URL(s); } catch { return ''; }
  const google = u.hostname === 'googleusercontent.com' || u.hostname.endsWith('.googleusercontent.com');
  return u.protocol === 'https:' && google && !u.username && !u.password && !u.port ? u.href : '';
}

// The first letter (or digit) of a name, as a capital, for the circle shown without a picture
export function initial(name: string): string {
  const first = name.match(/[\p{L}\p{N}]/u)?.[0] || Array.from(name)[0] || '?';
  return Array.from(first.toUpperCase())[0];
}

export const COMPANY = 'Tab & Tick is a trading name of STARTBOOK LTD, registered in England and Wales, company number 12743199. ' +
  'Registered office: 124 City Road, London EC1V 2NX.'; // as the website's footer says
const LINKS = [['Tab & Tick', SITE], ['Privacy', SITE + 'privacy/'], ['Support', SITE + 'support/']];
const LOGO = SITE + 'icons/icon-128.png'; // a PNG: Gmail shows no SVG

// Colours, as the app's (style.css), and lighter ones for dark mode where the email's app
// follows it (Apple Mail; Gmail and Outlook darken it themselves): no background but the
// button's and the initial's, so none is turned an odd colour
const INK = '#1f1f1f', GREY = '#444746', LINE = '#dadce0', PURPLE = '#6d4bd8';
const DARK = '@media (prefers-color-scheme: dark) { .tt-ink { color: #e3e3e3 !important; } .tt-grey { color: #c4c7c5 !important; } ' +
  '.tt-line { border-color: #5f6368 !important; } .tt-link { color: #bea8fa !important; } }';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

// The email: Tab & Tick's logo; who shared it, with their Google picture (or their initial)
// beside their name, as in Google Docs; the list in a box, with what they can do with it and
// its button; what Tab & Tick is; and a footer saying why it came, with Tab & Tick's links
// and the company's details. From the person's name, by Tab & Tick's address, and a reply
// goes to them. Everything they chose (their name, picture, the list's name) is escaped in
// the HTML. Tables and inline styles, so Gmail, Apple Mail and Outlook all show it alike.
export function inviteEmail(c: ClaimedShare): Email {
  const name = who(c), title = plain(c.list_title, 100), to = c.email, link = joinLink(c.list_id);
  const by = EMAIL.test(c.by_email || '') ? c.by_email : '';
  const also = by && by !== name ? by : ''; // their address too, if it isn't the name already
  const sender = plain(c.by_name, 60).replace(/["\\<>]/g, '');
  const list = title ? '“' + title + '”' : 'a list';
  const can = c.role === 'viewer' ? 'It’s view only: you can see it, but not change it.' : 'As an editor, you can change it too.';
  const shared = ' shared a list with you' + (c.role === 'viewer' ? ' to view' : '');
  const why = 'You got this email because ' + name + ' shared a list with ' + to + ' in Tab & Tick. If you weren’t expecting it, you can ignore it.';
  const text = [
    name + (also ? ' (' + also + ')' : '') + ' shared ' + (title ? 'the list ' : '') + list + ' with you in Tab & Tick. ' + can,
    'Open it: ' + link,
    'Log in with the Google account for ' + to + ' to open it.',
    'Tab & Tick is a to-do list that works with your Google Tasks: the list goes in your Google Tasks too.',
    why,
    LINKS.map(([what, where]) => what + ': ' + where).join('\n'),
    COMPANY,
  ].join('\n\n') + '\n';

  const photo = googlePhoto(c.by_photo);
  const face = photo
    ? '<img src="' + escape(photo) + '" width="40" height="40" alt="" style="display:block;width:40px;height:40px;border:0;border-radius:50%">'
    : '<table ' + TABLE + '><tr><td width="40" height="40" align="center" valign="middle" bgcolor="' + PURPLE + '" style="width:40px;height:40px;border-radius:50%;' +
      'background:' + PURPLE + ';color:#ffffff;font-family:' + FONT + ';font-size:18px;font-weight:600;line-height:40px;text-align:center">' + escape(initial(name)) + '</td></tr></table>';
  const ink = (style = '') => 'class="tt-ink" style="color:' + INK + style + '"';
  const grey = (style = '') => 'class="tt-grey" style="color:' + GREY + style + '"';
  const a = (href: string, words: string) => '<a class="tt-link" href="' + escape(href) + '" style="color:' + PURPLE + ';text-decoration:none">' + escape(words) + '</a>';
  const html = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">',
    '<title>' + escape(sharedLine(c)) + '</title><style>' + DARK + '</style></head>',
    '<body style="margin:0;padding:0">',
    '<table ' + TABLE + ' width="100%"><tr><td align="center" style="padding:24px 16px">',
    '<!--[if mso]><table ' + TABLE + ' width="520"><tr><td><![endif]-->', // Outlook on Windows knows no max-width
    '<table ' + TABLE + ' width="100%" style="max-width:520px;font-family:' + FONT + ';font-size:15px;line-height:22px">',
    // Tab & Tick's logo
    '<tr><td style="padding:0 0 28px"><table ' + TABLE + '><tr>',
    '<td width="40" valign="middle"><img src="' + escape(LOGO) + '" width="40" height="40" alt="Tab &amp; Tick" style="display:block;width:40px;height:40px;border:0"></td>',
    '<td valign="middle" ' + ink(';padding-left:8px;font-family:' + FONT + ';font-size:20px;line-height:28px;font-weight:600') + '>Tab &amp; Tick</td>',
    '</tr></table></td></tr>',
    // Who shared it, with their picture
    '<tr><td style="padding:0 0 20px"><table ' + TABLE + '><tr>',
    '<td width="40" valign="middle" style="width:40px">' + face + '</td>',
    '<td valign="middle" style="padding-left:12px;font-family:' + FONT + '">',
    '<div ' + ink(';font-size:15px;line-height:20px') + '><strong>' + escape(name) + '</strong>' + escape(shared) + '</div>',
    also ? '<div ' + grey(';font-size:13px;line-height:18px') + '>' + escape(also) + '</div>' : '',
    '</td></tr></table></td></tr>',
    // The list, in a box, with its button
    '<tr><td style="padding:0 0 20px"><table ' + TABLE + ' width="100%" class="tt-line" style="border:1px solid ' + LINE + ';border-radius:12px;border-collapse:separate">',
    '<tr><td ' + ink(';padding:20px 20px 4px;font-family:' + FONT + ';font-size:18px;line-height:24px;font-weight:600') + '>' + escape(title || 'Untitled list') + '</td></tr>',
    '<tr><td ' + grey(';padding:0 20px 16px;font-family:' + FONT + ';font-size:14px;line-height:20px') + '>' + escape(can) + '</td></tr>',
    '<tr><td style="padding:0 20px 20px"><table ' + TABLE + '><tr>',
    '<td bgcolor="' + PURPLE + '" style="border-radius:20px;mso-padding-alt:10px 24px">',
    '<a href="' + escape(link) + '" style="display:inline-block;padding:10px 24px;border-radius:20px;background:' + PURPLE +
      ';color:#ffffff;font-family:' + FONT + ';font-size:15px;line-height:20px;font-weight:600;text-decoration:none">Open the list</a>',
    '</td></tr></table></td></tr>',
    '</table></td></tr>',
    // Logging in, and what Tab & Tick is
    '<tr><td ' + ink(';padding:0 0 12px;font-family:' + FONT) + '>Log in with the Google account for ' + escape(to) + ' to open it.</td></tr>',
    '<tr><td ' + grey(';padding:0 0 28px;font-family:' + FONT) + '>Tab &amp; Tick is a to-do list that works with your Google Tasks: the list goes in your Google Tasks too.</td></tr>',
    // The footer: why it came, the links, and the company
    '<tr><td class="tt-line" style="border-top:1px solid ' + LINE + ';padding:16px 0 0;font-family:' + FONT + ';font-size:12px;line-height:18px">',
    '<p ' + grey(';margin:0 0 8px') + '>' + escape(why) + '</p>',
    '<p ' + grey(';margin:0 0 8px') + '>' + LINKS.map(([what, where]) => a(where, what)).join(' &middot; ') + '</p>',
    '<p ' + grey(';margin:0') + '>' + escape(COMPANY) + '</p>',
    '</td></tr>',
    '</table>',
    '<!--[if mso]></td></tr></table><![endif]-->',
    '</td></tr></table></body></html>',
  ].join('');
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
