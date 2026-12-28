// Telling someone a list has been shared with them (functions/_shared/invites.ts, sent by
// functions/reminders): the notification, the email, Resend, and what's sent for what the
// database hands over, with Resend and the push services only listening. Which invites the
// database hands over (Notify people, the limits, the switch) is share_notices.sql's.
// Also telling someone they've been made a list's owner (a notification alone): which are
// handed over is make_owner.sql's.
// Needs nothing else running:
//   deno test -A supabase/tests/invites.test.ts

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import {
  type ClaimedOwner, type ClaimedShare, COMPANY, type Email, googlePhoto, initial, inviteEmail, joinLink, type OwnerDeps, ownerMessage, resend, type ShareDeps, sendOwners, sendShares, shareMessage,
} from '../functions/_shared/invites.ts';
import { b64url, type Device, type Message } from '../functions/_shared/push.ts';

const LIST = 'b0000000-0000-0000-0000-000000000001';

const invite = (extra: Partial<ClaimedShare> = {}): ClaimedShare => ({
  notice: 1, list_id: LIST, email: 'sam@example.com', role: 'editor', list_title: 'Chores', by_name: 'Alex Morgan', by_email: 'alex@example.com',
  emailed: true, devices: [], ...extra,
});

Deno.test('the notification says who shared which list, and “to view” for a viewer; tapped, it opens the list', () => {
  const m = shareMessage(invite());
  assertEquals({ ...m, tag: '' }, { title: 'Alex Morgan shared “Chores” with you', body: 'Open it in Tab & Tick.', tag: '', list: 'cloud:' + LIST });
  assert(/^shared-[0-9a-f]{8}$/.test(m.tag), m.tag); // the list's, so sharing it again replaces it
  assertEquals(shareMessage(invite({ email: 'kit@example.com', role: 'viewer' })).tag, m.tag);
  assert(shareMessage(invite({ list_id: 'another' })).tag !== m.tag);
  assertEquals(shareMessage(invite({ role: 'viewer' })).title, 'Alex Morgan shared “Chores” with you to view');
  assertEquals(shareMessage(invite({ by_name: '', list_title: '  ' })).title, 'alex@example.com shared a list with you');
  assertEquals(shareMessage(invite({ by_name: '', by_email: '' })).title, 'Someone shared “Chores” with you');
  assertEquals(shareMessage(invite({ list_title: 'x'.repeat(300) })).title.length, 'Alex Morgan shared “” with you'.length + 100);
});

Deno.test('the email: from them, by way of Tab & Tick, replies to them; who shared which list, what they can do, its link; what Tab & Tick is, and why it came', () => {
  const e = inviteEmail(invite({ notice: 42 }));
  assertEquals([e.id, e.from, e.to, e.reply_to, e.subject], ['share-42', '"Alex Morgan (via Tab & Tick)" <invites@tabandtick.com>', 'sam@example.com', 'alex@example.com', 'Alex Morgan shared “Chores” with you']);
  assertEquals(joinLink(LIST), 'https://tabandtick.com/join/#list=' + LIST); // as Copy link makes them (shared.js)
  assertEquals(e.text, [
    'Alex Morgan (alex@example.com) shared the list “Chores” with you in Tab & Tick. As an editor, you can change it too.',
    'Open it: https://tabandtick.com/join/#list=' + LIST,
    'Log in with the Google account for sam@example.com to open it.',
    'Tab & Tick is a to-do list that works with your Google Tasks: the list goes in your Google Tasks too.',
    'You got this email because Alex Morgan shared a list with sam@example.com in Tab & Tick. If you weren’t expecting it, you can ignore it.',
    'Tab & Tick: https://tabandtick.com/\nPrivacy: https://tabandtick.com/privacy/\nSupport: https://tabandtick.com/support/',
    'Tab & Tick is a trading name of STARTBOOK LTD, registered in England and Wales, company number 12743199. Registered office: 124 City Road, London EC1V 2NX.',
  ].join('\n\n') + '\n');
  assertStringIncludes(e.html, '<a href="https://tabandtick.com/join/#list=' + LIST + '"');
  assertStringIncludes(e.html, '>Open the list</a>');
  assertStringIncludes(e.html, '<strong>Alex Morgan</strong> shared a list with you</div>');
  assertStringIncludes(e.html, '>alex@example.com</div>');
  assertStringIncludes(e.html, '>Chores</td>'); // in the box, with what they can do, and the button
  assert(/>Chores<\/td>.*>As an editor, you can change it too\.<\/td>.*>Open the list<\/a>/.test(e.html), e.html);
  assertStringIncludes(e.html, 'Log in with the Google account for sam@example.com to open it.');
  assertStringIncludes(e.html, 'works with your Google Tasks');
  assertStringIncludes(e.html, 'If you weren’t expecting it, you can ignore it.');

  const viewer = inviteEmail(invite({ role: 'viewer' }));
  assertEquals(viewer.subject, 'Alex Morgan shared “Chores” with you to view');
  assertStringIncludes(viewer.text, 'It’s view only: you can see it, but not change it.');
  assertStringIncludes(viewer.html, 'It’s view only: you can see it, but not change it.');
  assertStringIncludes(viewer.html, '<strong>Alex Morgan</strong> shared a list with you to view</div>');

  // No name: their address, said once; no usable address: no reply to it
  const nameless = inviteEmail(invite({ by_name: '' }));
  assertEquals([nameless.from, nameless.subject], ['"Tab & Tick" <invites@tabandtick.com>', 'alex@example.com shared “Chores” with you']);
  assert(nameless.text.startsWith('alex@example.com shared the list “Chores”'), nameless.text);
  assertStringIncludes(nameless.html, '<strong>alex@example.com</strong> shared a list with you</div></td>'); // not said again under it
  assertStringIncludes(inviteEmail(invite({ list_title: ' ' })).html, '>Untitled list</td>');
  assertEquals('reply_to' in inviteEmail(invite({ by_email: 'not an address' })), false);
});

Deno.test('names and list titles are escaped in the email, and kept to one line in its headers', () => {
  const e = inviteEmail(invite({ by_name: 'Eve "<b>Boss</b>"\r\nBcc: all@example.com', list_title: '<script>alert(1)</script> & \'co\'\nSubject: hi', by_email: 'eve@example.com' }));
  assert(!/<script|<b>/.test(e.html), e.html);
  assertStringIncludes(e.html, '&lt;script&gt;alert(1)&lt;/script&gt; &amp; &#39;co&#39; Subject: hi');
  assertStringIncludes(e.html, '<strong>Eve &quot;&lt;b&gt;Boss&lt;/b&gt;&quot; Bcc: all@example.com</strong>');
  assert(!/[\r\n]/.test(e.subject) && !/[\r\n]/.test(e.from), e.subject + e.from);
  assertEquals(e.from, '"Eve bBoss/b Bcc: all@example.com (via Tab & Tick)" <invites@tabandtick.com>'); // no quotes or brackets of theirs
  assertEquals(e.subject, 'Eve "<b>Boss</b>" Bcc: all@example.com shared “<script>alert(1)</script> & \'co\' Subject: hi” with you'); // plain text: Resend encodes it
  assertStringIncludes(e.html, '<title>Eve &quot;&lt;b&gt;Boss&lt;/b&gt;&quot; Bcc: all@example.com shared “&lt;script&gt;alert(1)&lt;/script&gt; &amp; &#39;co&#39; Subject: hi” with you</title>');
  assertStringIncludes(e.html, 'You got this email because Eve &quot;&lt;b&gt;Boss&lt;/b&gt;&quot; Bcc: all@example.com shared a list with sam@example.com');

  // A name that starts with a tag or quote, a list called a script, and a picture link with
  // quotes, a tag and an ampersand in it: none of it gets out of its text or attribute
  const sly = inviteEmail(invite({
    by_name: '"><script>alert(1)</script>', list_title: '<img src=x onerror=alert(1)>"\'', email: 'sam@example.com',
    by_photo: 'https://lh3.googleusercontent.com/a/x"onerror="alert(1)\'<script>&sz=96',
  }));
  assert(!/<script|<img src=x|onerror="/.test(sly.html), sly.html);
  assertStringIncludes(sly.html, '<strong>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</strong>');
  assertStringIncludes(sly.html, '>&lt;img src=x onerror=alert(1)&gt;&quot;&#39;</td>');
  assertStringIncludes(sly.html, '<img src="https://lh3.googleusercontent.com/a/x%22onerror=%22alert(1)&#39;%3Cscript%3E&amp;sz=96" width="40" height="40" alt=""');
  // Each tag's attributes are only the email's own: every quote in it is one of a pair
  for (const tag of sly.html.match(/<[a-z][^>]*>/g)!) assert(/^<[a-z]+(\s+[a-z-]+(="[^"]*")?)*\s*>$/.test(tag), tag);
  assertEquals(sly.html.match(/<a [^>]*>/g)!.map((a) => a.match(/href="([^"]*)"/)![1]),
    ['https://tabandtick.com/join/#list=' + LIST, 'https://tabandtick.com/', 'https://tabandtick.com/privacy/', 'https://tabandtick.com/support/']);
});

Deno.test('the email shows their Google picture beside their name, only from Google’s host over https; otherwise a circle with their initial', () => {
  const photo = 'https://lh3.googleusercontent.com/a/ACg8ocK-abc_123=s96-c';
  const shown = inviteEmail(invite({ by_photo: photo }));
  assertStringIncludes(shown.html, '<img src="' + photo + '" width="40" height="40" alt="" style="display:block;width:40px;height:40px;border:0;border-radius:50%">');
  assert(/<img src="https:\/\/lh3\.googleusercontent\.com\/[^>]*><\/td><td[^>]*><div[^>]*><strong>Alex Morgan<\/strong>/.test(shown.html), 'beside the name: ' + shown.html);
  assert(!/border-radius:50%;background:#6d4bd8/.test(shown.html), 'no initial as well');
  for (const ok of [photo, 'https://lh4.googleusercontent.com/-abc/AAAA/photo.jpg', 'https://googleusercontent.com/a/x', 'HTTPS://LH3.GoogleUserContent.com/a/x']) {
    assertEquals(googlePhoto(ok), new URL(ok).href, ok);
  }

  // Anything else: not shown, and their initial in a circle instead
  for (const bad of [
    '', null, undefined, 'not a link', 'http://lh3.googleusercontent.com/a/x', 'https://example.com/me.png', 'https://lh3.googleusercontent.com.evil.example/a/x',
    'https://evilgoogleusercontent.com/a/x', 'https://lh3.googleusercontent.com@evil.example/a/x', 'https://me:pw@lh3.googleusercontent.com/a/x',
    'https://lh3.googleusercontent.com:8443/a/x', 'javascript:alert(1)//lh3.googleusercontent.com', 'data:image/png;base64,iVBORw0KGgo=',
    '//lh3.googleusercontent.com/a/x', 'https://lh3.googleusercontent.com/' + 'a'.repeat(2000),
  ]) {
    assertEquals(googlePhoto(bad), '', String(bad));
    const e = inviteEmail(invite({ by_photo: bad }));
    assertEquals(e.html.match(/<img [^>]*>/g)!.length, 1, 'only the logo: ' + bad);
    assertStringIncludes(e.html, 'border-radius:50%;background:#6d4bd8;color:#ffffff;');
    assertStringIncludes(e.html, '>A</td></tr></table></td><td');
  }
  assertEquals(inviteEmail(invite()).html.match(/<img [^>]*>/g)!.length, 1); // none from the database yet (before …_invite_photo.sql)

  // The initial: their name's first letter or digit, as a capital; their address's if no name
  assertEquals([initial('alex Morgan'), initial('"Eve"'), initial('élodie'), initial('42 Club'), initial('😀'), initial('𝒜da')], ['A', 'E', 'É', '4', '😀', '𝒜']);
  assertStringIncludes(inviteEmail(invite({ by_name: '', by_email: 'kit@example.com' })).html, '>K</td></tr></table>');
  assertStringIncludes(inviteEmail(invite({ by_name: '<b>', by_email: '' })).html, '>B</td></tr></table>');
});

Deno.test('the email has Tab & Tick’s logo, and a footer with its links and the company’s details, in the HTML and the text', () => {
  const e = inviteEmail(invite());
  assertStringIncludes(e.html, '<img src="https://tabandtick.com/icons/icon-128.png" width="40" height="40" alt="Tab &amp; Tick"'); // a PNG: Gmail shows no SVG
  assert(e.html.indexOf('icon-128.png') < e.html.indexOf('<strong>Alex Morgan'), 'at the top');
  assertStringIncludes(e.html, '<a class="tt-link" href="https://tabandtick.com/" style="color:#6d4bd8;text-decoration:none">Tab &amp; Tick</a> &middot; ' +
    '<a class="tt-link" href="https://tabandtick.com/privacy/" style="color:#6d4bd8;text-decoration:none">Privacy</a> &middot; ' +
    '<a class="tt-link" href="https://tabandtick.com/support/" style="color:#6d4bd8;text-decoration:none">Support</a>');
  assertEquals(COMPANY, 'Tab & Tick is a trading name of STARTBOOK LTD, registered in England and Wales, company number 12743199. Registered office: 124 City Road, London EC1V 2NX.');
  assertStringIncludes(e.html, '>Tab &amp; Tick is a trading name of STARTBOOK LTD, registered in England and Wales, company number 12743199. Registered office: 124 City Road, London EC1V 2NX.</p>');
  const footer = e.html.slice(e.html.indexOf('border-top:1px solid'));
  for (const part of ['You got this email because Alex Morgan shared a list with sam@example.com', 'href="https://tabandtick.com/privacy/"', 'STARTBOOK LTD']) assertStringIncludes(footer, part);
  for (const part of ['\n\nTab & Tick: https://tabandtick.com/\n', '\nPrivacy: https://tabandtick.com/privacy/\n', '\nSupport: https://tabandtick.com/support/\n', '\n\n' + COMPANY + '\n']) {
    assertStringIncludes(e.text, part);
  }
  assert(e.text.endsWith(COMPANY + '\n') && !/<|icon-128/.test(e.text), e.text); // no logo or picture in the text

  // As email apps take it: tables, styles inline, at most 520px wide (and in Outlook on
  // Windows), nothing to fetch but the pictures, and its own colours in dark mode
  assertStringIncludes(e.html, 'max-width:520px');
  assertStringIncludes(e.html, '<!--[if mso]><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="520"><tr><td><![endif]-->');
  assert(!/<link|@import|@font-face|url\(|<div style="max-width/.test(e.html), e.html);
  assertStringIncludes(e.html, '<meta name="color-scheme" content="light dark">');
  assertStringIncludes(e.html, '@media (prefers-color-scheme: dark)');
  assert(!/<body[^>]*background/.test(e.html), 'no page colour for an app to turn odd in dark mode');
});

function listening(status = 200) {
  const seen: { url: string; init: RequestInit; at: number }[] = [];
  const f = (url: string, init: RequestInit) => { seen.push({ url, init, at: Date.now() }); return Promise.resolve(Response.json(status === 200 ? { id: 'e-1' } : { message: 'no' }, { status })); };
  return { seen, f };
}

Deno.test('Resend: no key, no sender; with one, each email is posted with its own idempotency key, at most two a second', async () => {
  const { seen, f } = listening();
  assertEquals(resend(f, ''), null);
  const send = resend(f, 're_test', 200)!;
  assertEquals(await send(inviteEmail(invite({ notice: 1 }))), true);
  assertEquals(await send(inviteEmail(invite({ notice: 2, role: 'viewer' }))), true);
  assertEquals(seen.map((s) => s.url), ['https://api.resend.com/emails', 'https://api.resend.com/emails']);
  const headers = seen[0].init.headers as Record<string, string>;
  assertEquals([headers.Authorization, headers['Content-Type'], headers['Idempotency-Key'], seen[0].init.method], ['Bearer re_test', 'application/json', 'share-1', 'POST']);
  assertEquals((seen[1].init.headers as Record<string, string>)['Idempotency-Key'], 'share-2');
  const body = JSON.parse(seen[0].init.body as string);
  assertEquals(Object.keys(body).sort(), ['from', 'html', 'reply_to', 'subject', 'text', 'to']);
  assertEquals([body.from, body.to, body.reply_to, body.subject], ['"Alex Morgan (via Tab & Tick)" <invites@tabandtick.com>', ['sam@example.com'], 'alex@example.com', 'Alex Morgan shared “Chores” with you']);
  assert(seen[1].at - seen[0].at >= 190, 'spaced out: ' + (seen[1].at - seen[0].at));
  const refused = listening(429);
  assertEquals(await resend(refused.f, 're_test')!(inviteEmail(invite())), false);
});

function server(claims: ClaimedShare[][], outcomes: Record<string, string> = {}) {
  const pushed: string[] = [], forgotten: string[] = [], unsent: number[] = [], asked: [number, boolean][] = [], emails: Email[] = [];
  const d: ShareDeps = {
    claim: (n, emailing) => { asked.push([n, emailing]); return Promise.resolve(claims.shift() || []); },
    unsent: (ids) => { unsent.push(...ids); return Promise.resolve(); },
    forget: (ids) => { forgotten.push(...ids); return Promise.resolve(); },
    send: (device: Device, message: Message) => {
      pushed.push(device.kind + ' ' + device.address + ': ' + message.title);
      return Promise.resolve((outcomes[device.address] || 'sent') as 'sent');
    },
    email: (e) => { emails.push(e); return Promise.resolve(outcomes[e.to] !== 'failed'); },
  };
  return { d, pushed, forgotten, unsent, asked, emails };
}

const phone = (address: string, kind: Device['kind'] = 'ios') => ({ id: 'dev-' + address, kind, address, keys: null });

Deno.test('without Resend’s key, invites are claimed as not to be emailed, and none is; their phones are still told', async () => {
  const { d, pushed, asked, emails, unsent } = server([[invite({ emailed: false, devices: [phone('tok-sam')] }), invite({ notice: 2, email: 'pat@example.com', emailed: false })]]);
  d.email = null;
  assertEquals(await sendShares(d), { pushed: 1, emailed: 0, invites: 2 });
  assertEquals([asked, pushed, emails, unsent], [[[20, false], [20, false]], ['ios tok-sam: Alex Morgan shared “Chores” with you'], [], []]);
  // Even one claimed to be emailed (as can't happen): no key, no email, and it's marked not sent
  const odd = server([[invite({ notice: 9 })]]);
  odd.d.email = undefined;
  await sendShares(odd.d);
  assertEquals([odd.emails, odd.unsent], [[], [9]]);
});

Deno.test('with the key: each is emailed if the database says so (not, over a limit), its phones told; one Resend refused is marked not emailed; a phone that’s gone is forgotten', async () => {
  const { d, pushed, asked, emails, unsent, forgotten } = server([
    [
      invite({ notice: 1, devices: [phone('tok-sam'), phone('https://fcm.googleapis.com/sam', 'web'), phone('old', 'android')] }),
      invite({ notice: 2, email: 'kit@example.com', role: 'viewer' }),
      invite({ notice: 3, email: 'bounce@example.com' }),
      invite({ notice: 4, email: 'pat@example.com', emailed: false, devices: [phone('tok-pat')] }), // over the day's 90 emails
    ],
  ], { old: 'gone', 'bounce@example.com': 'failed' });
  assertEquals(await sendShares(d), { pushed: 3, emailed: 2, invites: 4 });
  assertEquals(asked, [[20, true], [20, true]]);
  assertEquals(pushed, ['ios tok-sam: Alex Morgan shared “Chores” with you', 'web https://fcm.googleapis.com/sam: Alex Morgan shared “Chores” with you',
    'android old: Alex Morgan shared “Chores” with you', 'ios tok-pat: Alex Morgan shared “Chores” with you']);
  assertEquals(emails.map((e) => e.to + ': ' + e.subject), ['sam@example.com: Alex Morgan shared “Chores” with you', 'kit@example.com: Alex Morgan shared “Chores” with you to view',
    'bounce@example.com: Alex Morgan shared “Chores” with you']);
  assertEquals([unsent, forgotten], [[3], ['dev-old']]);
});

Deno.test('invites are claimed until none are left, and not after the time is up; nothing claimed, nothing sent', async () => {
  const { d, pushed, emails, asked } = server([[invite({ notice: 1 })], [invite({ notice: 2, email: 'kit@example.com' })], [], [invite({ notice: 3 })]]);
  assertEquals(await sendShares(d), { pushed: 0, emailed: 2, invites: 2 });
  assertEquals([asked.length, emails.map((e) => e.id)], [3, ['share-1', 'share-2']]);
  d.until = Date.now() - 1;
  assertEquals(await sendShares(d), { pushed: 0, emailed: 0, invites: 0 });
  assertEquals([asked.length, pushed], [3, []]);
});

// ---- Being made a list's owner

const made = (extra: Partial<ClaimedOwner> = {}): ClaimedOwner => ({
  notice: 1, list_id: LIST, list_title: 'Chores', by_name: 'Alex Morgan', by_email: 'alex@example.com', devices: [], ...extra,
});

Deno.test('being made the owner: the notification says who made you the owner of which list; tapped, it opens the list', () => {
  const m = ownerMessage(made());
  assertEquals({ ...m, tag: '' }, { title: 'Alex Morgan made you the owner of “Chores”', body: 'Open it in Tab & Tick.', tag: '', list: 'cloud:' + LIST });
  assert(/^owner-[0-9a-f]{8}$/.test(m.tag), m.tag); // the list's, so being made its owner again replaces it
  assert(m.tag !== shareMessage(invite()).tag, 'not the same as its share notice');
  assert(ownerMessage(made({ list_id: 'another' })).tag !== m.tag);
  assertEquals(ownerMessage(made({ by_name: '', list_title: '  ' })).title, 'alex@example.com made you the owner of a list');
  assertEquals(ownerMessage(made({ by_name: '', by_email: '' })).title, 'Someone made you the owner of “Chores”');
  assertEquals(ownerMessage(made({ by_name: 'Eve\r\nBoss', list_title: 'x'.repeat(300) })).title, 'Eve Boss made you the owner of “' + 'x'.repeat(99) + '…”');
});

function owners(claims: ClaimedOwner[][], outcomes: Record<string, string> = {}) {
  const pushed: string[] = [], forgotten: string[] = [], asked: number[] = [];
  const d: OwnerDeps = {
    claim: (n) => { asked.push(n); return Promise.resolve(claims.shift() || []); },
    forget: (ids) => { forgotten.push(...ids); return Promise.resolve(); },
    send: (device: Device, message: Message) => {
      pushed.push(device.kind + ' ' + device.address + ': ' + message.title);
      if (outcomes[device.address] === 'throws') return Promise.reject(new Error('no'));
      return Promise.resolve((outcomes[device.address] || 'sent') as 'sent');
    },
  };
  return { d, pushed, forgotten, asked };
}

Deno.test('being made the owner: each of their phones and browsers is told, until none are left; a phone that’s gone is forgotten; nothing is emailed', async () => {
  const { d, pushed, forgotten, asked } = owners([
    [made({ notice: 1, devices: [phone('tok-sam'), phone('https://fcm.googleapis.com/sam', 'web'), phone('old', 'android')] })],
    [made({ notice: 2, list_id: 'b0000000-0000-0000-0000-000000000002', list_title: 'Garden', by_name: 'Sam', devices: [phone('tok-kit'), phone('broken')] })],
  ], { old: 'gone', broken: 'throws' });
  assertEquals(await sendOwners(d), { pushed: 3, notices: 2 });
  assertEquals(asked, [20, 20, 20]);
  assertEquals(pushed, ['ios tok-sam: Alex Morgan made you the owner of “Chores”', 'web https://fcm.googleapis.com/sam: Alex Morgan made you the owner of “Chores”',
    'android old: Alex Morgan made you the owner of “Chores”', 'ios tok-kit: Sam made you the owner of “Garden”', 'ios broken: Sam made you the owner of “Garden”']);
  assertEquals(forgotten, ['dev-old']);
  d.until = Date.now() - 1;
  assertEquals(await sendOwners(d), { pushed: 0, notices: 0 });
  assertEquals(asked.length, 3);
});

// ---- The function itself, as deployed: whether it emails follows RESEND_API_KEY, read on
// each run, so setting the secret later starts emails then, with none from before

type Handler = (req: Request) => Promise<Response>;
const calls: { name: string; body: unknown }[] = [];
let shareClaims: unknown[][] = [], ownerClaims: unknown[][] = [];
const supabase = Deno.serve({ port: 0, hostname: '127.0.0.1', onListen() {} }, async (req) => {
  const url = new URL(req.url), body = req.method === 'GET' ? null : await req.json().catch(() => null);
  const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/);
  if (rpc) {
    calls.push({ name: rpc[1], body });
    if (rpc[1] === 'reminders_key') return Response.json('key-1');
    if (rpc[1] === 'claim_share_notices') return Response.json(shareClaims.shift() || []);
    if (rpc[1] === 'claim_owner_notices') return Response.json(ownerClaims.shift() || []);
    return Response.json([]);
  }
  calls.push({ name: req.method + ' ' + url.pathname + decodeURIComponent(url.search), body });
  return new Response(null, { status: 204 });
});
Deno.env.set('SUPABASE_URL', 'http://127.0.0.1:' + supabase.addr.port);
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service');
Deno.env.delete('RESEND_API_KEY');
const vapidKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
Deno.env.set('VAPID_PUBLIC_KEY', b64url(new Uint8Array(await crypto.subtle.exportKey('raw', vapidKeys.publicKey))));
Deno.env.set('VAPID_PRIVATE_KEY', (await crypto.subtle.exportKey('jwk', vapidKeys.privateKey)).d!);
const browser = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
const browserKeys = { p256dh: b64url(new Uint8Array(await crypto.subtle.exportKey('raw', browser.publicKey))), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) };

const outside: { url: string; init: RequestInit }[] = [];
let resendStatus = 200;
const realFetch = globalThis.fetch;
globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
  const address = input instanceof Request ? input.url : String(input);
  if (address.startsWith('https://api.resend.com/')) {
    outside.push({ url: address, init: init! });
    return Promise.resolve(Response.json(resendStatus === 200 ? { id: 'e-1' } : { message: 'no' }, { status: resendStatus }));
  }
  if (address.startsWith('https://fcm.googleapis.com/')) {
    outside.push({ url: address, init: init! });
    return Promise.resolve(new Response(null, { status: 201 }));
  }
  return realFetch(input, init);
};

async function reminders(): Promise<Handler> {
  let handler: Handler | null = null;
  const serve = Deno.serve;
  Object.assign(Deno, { serve: (h: Handler) => { handler = h; } });
  await import('../functions/reminders/index.ts');
  Object.assign(Deno, { serve });
  return handler!;
}

// One run, as the cron starts it: answered at once, and done once it's asked for reminders
// at their own time, the last thing it does
async function run(handler: Handler) {
  calls.length = 0;
  outside.length = 0;
  const answer = await handler(new Request('http://localhost/functions/v1/reminders', { method: 'POST', headers: { 'x-reminders-key': 'key-1' } }));
  assertEquals(answer.status, 202);
  await answer.body?.cancel();
  for (let i = 0; i < 200 && !calls.some((c) => c.name === 'claim_task_reminders'); i++) await new Promise((done) => setTimeout(done, 10));
  return calls.filter((c) => c.name === 'claim_share_notices').map((c) => c.body);
}

Deno.test({
  name: 'the function: no key, no emails, nor any kept for later; with it, emails go; one Resend refuses is marked not emailed; then someone made an owner is told',
  sanitizeOps: false, sanitizeResources: false, // the fake Supabase stays up for the whole file
  fn: async () => {
    const handler = await reminders();
    const web = { id: 'dev-1', kind: 'web', address: 'https://fcm.googleapis.com/fcm/send/sam', keys: browserKeys };
    shareClaims = [[invite({ notice: 5, emailed: false, devices: [web] as ClaimedShare['devices'] })]];
    assertEquals(await run(handler), [{ how_many: 20, emails: false }, { how_many: 20, emails: false }]);
    assertEquals(outside.map((o) => o.url), [web.address]); // the browser is told, by its push service
    assertEquals(calls.filter((c) => c.name.startsWith('PATCH')), []);

    Deno.env.set('RESEND_API_KEY', 're_live_test');
    shareClaims = [[invite({ notice: 6, by_photo: 'https://lh3.googleusercontent.com/a/alex=s96-c' })]];
    assertEquals(await run(handler), [{ how_many: 20, emails: true }, { how_many: 20, emails: true }]);
    assertEquals(outside.map((o) => [o.url, (o.init.headers as Record<string, string>).Authorization]), [['https://api.resend.com/emails', 'Bearer re_live_test']]);
    const sent = JSON.parse(outside[0].init.body as string);
    assertEquals(sent.to, ['sam@example.com']);
    assertStringIncludes(sent.html, '<img src="https://lh3.googleusercontent.com/a/alex=s96-c"'); // the picture the database gave
    assertStringIncludes(sent.text, 'Support: https://tabandtick.com/support/');
    assertEquals(calls.filter((c) => c.name.startsWith('PATCH')), []);

    resendStatus = 500;
    shareClaims = [[invite({ notice: 7 })]];
    await run(handler);
    assertEquals(calls.filter((c) => c.name.startsWith('PATCH')), [{ name: 'PATCH /rest/v1/share_notices_sent?id=in.(7)', body: { emailed: false } }]);
    Deno.env.delete('RESEND_API_KEY');
    resendStatus = 200;

    // Someone made a list's owner: after the invites, their browser is told, and nothing's emailed
    ownerClaims = [[made({ notice: 8, devices: [web] as ClaimedOwner['devices'] })]];
    await run(handler);
    const order = calls.map((c) => c.name).filter((n) => n.startsWith('claim_'));
    assertEquals(order.indexOf('claim_owner_notices') > order.lastIndexOf('claim_share_notices') && order.indexOf('claim_owner_notices') < order.indexOf('claim_reminders'), true, order.join(' '));
    assertEquals(calls.filter((c) => c.name === 'claim_owner_notices').map((c) => c.body), [{ how_many: 20 }, { how_many: 20 }]);
    assertEquals(outside.map((o) => o.url), [web.address]);
    await supabase.shutdown();
  },
});
