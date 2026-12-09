// The home-screen widget in Tab & Tick's iPhone and Android app: one of your lists, and
// ticking its tasks off, with the app's own key. See _shared/widget.ts.
import { admin, later } from '../_shared/common.ts';
import { google } from '../_shared/copies.ts';
import { forgetToken, tokenFor } from '../_shared/tokens.ts';
import { widgetRequest } from '../_shared/widget.ts';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  try {
    const db = admin();
    const key = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    const body = req.method === 'POST' ? await req.json().catch(() => null) : null;
    const answer = await widgetRequest(db, {
      google,
      token: (sub) => tokenFor(db, sub),
      forgetToken: (sub) => forgetToken(db, sub),
      wake: async (lists) => { await db.rpc('wake_copies', { l: lists }); },
      later,
    }, key, req.method, new URL(req.url).searchParams, body);
    return json(answer.status, answer.body);
  } catch (error) {
    console.error('widget', error);
    return json(503, { error: 'busy' });
  }
});
