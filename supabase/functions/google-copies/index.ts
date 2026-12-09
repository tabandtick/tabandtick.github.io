// Keeps shared lists matched across everyone's Google Tasks: see _shared/copies.ts.
//
// POST with x-copies-key (the cron, or a trigger when a shared list changes):
//   { lists: [list ids] } syncs their copies that are behind; { lists: null } any that
//   are due, and deletes Google lists people no longer have. Answers at once (202).
// POST with a Tab & Tick session: { list } syncs your copy of that list now, and
//   answers { state, tasklist } (state: on, needs_permission, off, busy or error).
import { admin, cors, later, reply, sessionUserId } from '../_shared/common.ts';
import { type Deps, google, syncDue, syncMine } from '../_shared/copies.ts';
import { forgetToken, tokenFor } from '../_shared/tokens.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let key: string | null = null;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return reply(req, 405, { error: 'method' });
  try {
    const db = admin();
    const d: Deps = {
      db, google,
      token: (sub) => tokenFor(db, sub),
      forgetToken: (sub) => forgetToken(db, sub),
    };
    const body = await req.json().catch(() => ({}));

    const given = req.headers.get('x-copies-key');
    if (given) {
      if (!key) key = (await db.rpc('copies_key')).data as string | null;
      if (!key || given !== key) return reply(req, 401, { error: 'key' });
      const lists = Array.isArray(body.lists) ? body.lists.filter((l: unknown) => typeof l === 'string' && UUID.test(l)) : null;
      later(syncDue(d, lists));
      return reply(req, 202, { ok: true });
    }

    const user = await sessionUserId(req);
    if (!user) return reply(req, 401, { error: 'signed_out' });
    if (typeof body.list !== 'string' || !UUID.test(body.list)) return reply(req, 400, { error: 'list' });
    const outcome = await syncMine(d, body.list, user);
    if (!outcome) return reply(req, 404, { error: 'not_in_list' });
    return reply(req, 200, { state: outcome.state, tasklist: outcome.tasklist });
  } catch (error) {
    console.error('google-copies', error);
    return reply(req, 500, { error: 'server' });
  }
});
