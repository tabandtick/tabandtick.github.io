// Reminders on the day a task is due: see _shared/reminders.ts.
//
// POST with x-reminders-key (the cron, every minute, and at once when shared tasks are
//   given to someone not told in the last minute, a list is shared with someone, or someone
//   is made a list's owner): tells people of tasks given to them, of lists shared with them
//   and of lists made theirs (_shared/invites.ts), and sends what's due to every device
//   whose time has come. Answers at once (202).
// POST with a Tab & Tick session: this device takes reminders, or no longer does, and
//   the account's choice (on or off, and when), and whether to be told of tasks given to
//   you and of lists shared with you, each with its own switch: { on, at, assigned, shared }.
//
// Secrets, each kind sent only once set: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (browsers);
// APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY (iPhone: Apple's .p8); FIREBASE_SERVICE_ACCOUNT
// (Android: the Firebase project's service account, as JSON); RESEND_API_KEY (emails to
// people a list is shared with: Resend's sending key for tabandtick.com). Without that one,
// no invite is emailed, then or later.
import { admin, cors, later, reply, sessionUserId } from '../_shared/common.ts';
import { google } from '../_shared/copies.ts';
import { type ClaimedOwner, type ClaimedShare, type OwnerDeps, resend, sendOwners, sendShares, type ShareDeps } from '../_shared/invites.ts';
import { type Claimed, type ClaimedNotice, type ClaimedTask, type Deps, reminderRequest, sendDue, sendNotices, sendTimed } from '../_shared/reminders.ts';
import { type Device, type Message, sendAndroid, sendApple, sendWeb } from '../_shared/push.ts';
import { forgetToken, tokenFor } from '../_shared/tokens.ts';

let key: string | null = null;
const NOTICES_TIME = 20000; // ms: see sendNotices below
const SHARES_TIME = 20000;  // and sendShares
const OWNERS_TIME = 10000;  // and sendOwners

function send(device: Device, message: Message) {
  const get = (name: string) => Deno.env.get(name) || '';
  if (device.kind === 'web') {
    if (!get('VAPID_PRIVATE_KEY')) return Promise.resolve('off' as const);
    return sendWeb(fetch, { publicKey: get('VAPID_PUBLIC_KEY'), privateKey: get('VAPID_PRIVATE_KEY'), subject: 'https://tabandtick.com/support/' }, device, message);
  }
  if (device.kind === 'ios') {
    if (!get('APNS_KEY')) return Promise.resolve('off' as const);
    return sendApple(fetch, { keyId: get('APNS_KEY_ID'), teamId: get('APNS_TEAM_ID'), key: get('APNS_KEY'), topic: 'com.tabandtick.app' }, device, message);
  }
  if (!get('FIREBASE_SERVICE_ACCOUNT')) return Promise.resolve('off' as const);
  return sendAndroid(fetch, JSON.parse(get('FIREBASE_SERVICE_ACCOUNT')), device, message);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return reply(req, 405, { error: 'method' });
  try {
    const db = admin();
    const given = req.headers.get('x-reminders-key');
    if (given) {
      if (!key) key = (await db.rpc('reminders_key')).data as string | null;
      if (!key || given !== key) return reply(req, 401, { error: 'key' });
      const deps: Deps = {
        claimTimed: async (n) => {
          const { data, error } = await db.rpc('claim_task_reminders', { how_many: n });
          if (error) throw error;
          return (data || []) as ClaimedTask[];
        },
        againTimed: async (pairs) => {
          for (const p of pairs) await db.from('task_reminders_sent').delete().eq('reminder_id', p.reminder).eq('device_id', p.id);
        },
        dropTimed: (ids) => db.from('task_reminders').delete().in('id', ids),
        timed: async (sub) => {
          const { data, error } = await db.rpc('timed_tasks', { sub });
          if (error) throw error;
          return (data || []) as string[];
        },
        elsewhere: async (sub) => {
          const { data, error } = await db.rpc('assigned_elsewhere', { sub });
          if (error) throw error;
          return (data || []) as string[];
        },
        claimNotices: async (n) => {
          const { data, error } = await db.rpc('claim_assign_notices', { how_many: n });
          if (error) throw error;
          return (data || []) as ClaimedNotice[];
        },
        claim: async (n) => {
          const { data, error } = await db.rpc('claim_reminders', { how_many: n });
          if (error) throw error;
          return (data || []) as Claimed[];
        },
        again: (ids) => db.from('reminder_devices').update({ sent_on: null }).in('id', ids),
        forget: (ids) => db.from('reminder_devices').delete().in('id', ids),
        google,
        token: (sub) => tokenFor(db, sub),
        forgetToken: (sub) => forgetToken(db, sub),
        send,
        until: Date.now() + 100000,
      };
      const shares = (): ShareDeps => ({
        claim: async (n, emails) => {
          const { data, error } = await db.rpc('claim_share_notices', { how_many: n, emails });
          if (error) throw error;
          return (data || []) as ClaimedShare[];
        },
        unsent: (ids) => db.from('share_notices_sent').update({ emailed: false }).in('id', ids),
        forget: deps.forget,
        send,
        email: resend(fetch, Deno.env.get('RESEND_API_KEY') || ''),
        until: Date.now() + SHARES_TIME,
      });
      const owners = (): OwnerDeps => ({
        claim: async (n) => {
          const { data, error } = await db.rpc('claim_owner_notices', { how_many: n });
          if (error) throw error;
          return (data || []) as ClaimedOwner[];
        },
        forget: deps.forget,
        send,
        until: Date.now() + OWNERS_TIME,
      });
      // Telling people of tasks given to them, of lists shared with them, and of lists made
      // theirs, has a time of its own, so reminders on their day are never kept waiting by it
      later(sendNotices({ ...deps, until: Date.now() + NOTICES_TIME }).catch((error) => { console.error('notices', error); return { sent: 0, devices: 0 }; }).then((told) => {
        if (told.devices) console.log('assigned', told);
        return sendShares(shares()).catch((error) => { console.error('shared', error); return { pushed: 0, emailed: 0, invites: 0 }; });
      }).then((shared) => {
        if (shared.invites) console.log('shared', shared);
        return sendOwners(owners()).catch((error) => { console.error('owners', error); return { pushed: 0, notices: 0 }; });
      }).then((owned) => {
        if (owned.notices) console.log('owners', owned);
        return sendDue(deps);
      }).then(async (done) => {
        if (done.devices) console.log('reminders', done);
        const timed = await sendTimed(deps);
        if (timed.devices) console.log('reminders at their own time', timed);
      }));
      return reply(req, 202, { ok: true });
    }

    const user = await sessionUserId(req);
    if (!user) return reply(req, 401, { error: 'signed_out' });
    const answer = await reminderRequest(db, user, await req.json().catch(() => null));
    return reply(req, answer.status, answer.body);
  } catch (error) {
    console.error('reminders', error);
    return reply(req, 500, { error: 'server' });
  }
});
