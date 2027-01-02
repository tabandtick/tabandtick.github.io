// Logging out: forgets the refresh token, unless something of yours still needs it (see
// _shared/sign_out.ts). It isn't cancelled at Google, as that would also cancel other
// access given to the same Google Cloud project (such as publishing to the Chrome Web
// Store). Anyone can remove Tab & Tick at myaccount.google.com.
// POST { forget?, device? }, with the Supabase session as Authorization  →  { ok: true, kept }
import { admin, caller, cors, reply, sessionIdOf } from '../_shared/common.ts';
import { signOut } from '../_shared/sign_out.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return reply(req, 405, { error: 'method' });
  try {
    const db = admin();
    const who = await caller(req, db);
    if (!who) return reply(req, 200, { ok: true, kept: false }); // nothing kept for them
    const body = await req.json().catch(() => ({}));
    const { kept } = await signOut(db, who.user.id, who.sub, body && typeof body === 'object' ? body : {}, sessionIdOf(req));
    return reply(req, 200, { ok: true, kept });
  } catch (error) {
    console.error('google-sign-out', error);
    return reply(req, 500, { error: 'server' });
  }
});
