// "Hey Siri, add a task": the shortcut (siri/ on the website) sends what you said here,
// with your key, and Siri says the answer. See _shared/voice.ts.
//
// POST { text, today: 'yyyy-MM-dd' }, with Authorization: Bearer <your key>
//   →  text/plain: "Added “Milk” to Shopping." (or what went wrong, to be said)
// Keys are made in Tab & Tick (make_voice_key); only their sha256 is kept.
import { admin, later } from '../_shared/common.ts';
import { google } from '../_shared/copies.ts';
import { forgetToken, tokenFor } from '../_shared/tokens.ts';
import { SAY, voiceRequest } from '../_shared/voice.ts';

const say = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return say(405, 'POST');
  try {
    const db = admin();
    const key = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    const body = await req.json().catch(() => ({}));
    const answer = await voiceRequest(db, {
      google,
      token: (sub) => tokenFor(db, sub),
      forgetToken: (sub) => forgetToken(db, sub),
      wake: async (lists) => { await db.rpc('wake_copies', { l: lists }); },
      later,
    }, key, body);
    return say(answer.status, answer.text);
  } catch (error) {
    console.error('voice', error);
    return say(500, SAY.busy);
  }
});
