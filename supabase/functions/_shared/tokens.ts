// Google tokens for the server's own work (the sync, and Siri): from an account's kept
// refresh token.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4';
import { extraScopes, google as googleAuth, open, seal } from './common.ts';
import { Busy } from './copies.ts';

// A Google token for that account, from its kept refresh token: the last one while it
// lasts, so each sync doesn't renew it. null if there's none, or Google won't renew it.
// The database not answering is as Google being busy: not that there's none.
export async function tokenFor(db: SupabaseClient, sub: string): Promise<string | null> {
  const { data: row, error } = await db.from('google_tokens').select('refresh_token, access_token, access_until').eq('google_sub', sub).maybeSingle();
  if (error) throw new Busy('google token: ' + error.message);
  if (!row) return null;
  if (row.access_token && row.access_until && Date.parse(row.access_until) > Date.now() + 120000) {
    try { return await open(row.access_token); } catch { /* sealed with an old key: renew */ }
  }
  const answer = await googleAuth({ grant_type: 'refresh_token', refresh_token: await open(row.refresh_token) });
  if (answer.error === 'invalid_grant' || (answer.access_token && extraScopes(answer.scope).length)) {
    await db.from('google_tokens').delete().eq('google_sub', sub); // revoked, or more than Tab & Tick's
    return null;
  }
  if (!answer.access_token) throw new Busy('google token ' + (answer.error || ''));
  if (!(answer.scope || '').split(' ').includes('https://www.googleapis.com/auth/tasks')) return null;
  await db.from('google_tokens').update({
    access_token: await seal(answer.access_token),
    access_until: new Date(Date.now() + (answer.expires_in || 3600) * 1000).toISOString(),
    last_used_at: new Date().toISOString(),
  }).eq('google_sub', sub);
  return answer.access_token;
}

// Google refused the last one: the next is renewed
export async function forgetToken(db: SupabaseClient, sub: string): Promise<void> {
  await db.from('google_tokens').update({ access_token: null, access_until: null }).eq('google_sub', sub);
}
