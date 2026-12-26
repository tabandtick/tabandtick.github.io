// What Siri (voice.ts) and the home-screen widget (widget.ts) share: whose key a request
// came with, and their Google Tasks.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4';
import type { Answer, Google } from './copies.ts';

export type List = { id: string; title: string };

// What both use, for the key's owner
export type Deps = {
  google: Google;
  token: () => Promise<string | null>;   // their Google token, or null if there's none
  forgetToken?: () => Promise<unknown>;  // Google refused it: the next is a new one
  shared: (tasklist: string) => Promise<string | null>; // the shared list it's their copy of, if it is
  viewOnly?: (list: string) => Promise<boolean>; // whether they can only view that shared list
  wake: (lists: string[]) => Promise<unknown>; // the sync, so the others get what changed
};

// What the server gives them, for anyone
export type Server = {
  google: Google;
  token: (sub: string) => Promise<string | null>;
  forgetToken?: (sub: string) => Promise<unknown>;
  wake: (lists: string[]) => Promise<unknown>;
  later: (work: PromiseLike<unknown>) => void;
};

export type Key = { id: string; user_id: string; tasklist: string | null; app: boolean };

async function sha256(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The key (from Authorization: Bearer), or null if there's no such key. The database not
// answering is an error, not a wrong key.
export async function findKey(db: SupabaseClient, key: string): Promise<Key | null> {
  if (!/^tt_[0-9a-f]{48}$/.test(key)) return null;
  const { data, error } = await db.from('voice_keys').select('id, user_id, tasklist, app').eq('hash', await sha256(key)).maybeSingle();
  if (error) throw error;
  return data;
}

// What a key's owner needs, and notes that it's been used
export async function ownerOf(db: SupabaseClient, s: Server, key: Key): Promise<Deps> {
  const { data: sub, error } = await db.rpc('google_sub_of', { u: key.user_id });
  if (error) throw error;
  s.later(db.from('voice_keys').update({ last_used_at: new Date().toISOString() }).eq('id', key.id));
  return {
    google: s.google,
    token: () => (sub ? s.token(sub) : Promise.resolve(null)),
    forgetToken: () => (sub && s.forgetToken ? s.forgetToken(sub) : Promise.resolve()),
    shared: async (tasklist) => {
      const { data } = await db.from('google_copies').select('list_id').eq('user_id', key.user_id).eq('tasklist', tasklist).eq('wanted', true).maybeSingle();
      return data ? data.list_id : null;
    },
    // Asked before changing a shared list's copy: the database not answering is an error
    viewOnly: async (list) => {
      const { data, error } = await db.from('list_members').select('role').eq('list_id', list).eq('user_id', key.user_id).maybeSingle();
      if (error) throw error;
      return data?.role === 'viewer';
    },
    // Their own copy is what's changed: the sync only reads those marked
    wake: async (lists) => {
      await db.from('google_copies').update({ dirty: true }).in('list_id', lists).eq('user_id', key.user_id);
      await s.wake(lists);
    },
  };
}

// ---- Their Google Tasks

export type Ask = (method: string, path: string, body?: unknown) => Promise<Answer>;

// Asks Google as the key's owner; null if the server hasn't their permission. The token
// kept may since have been revoked (and Tab & Tick allowed again): if it's refused, a new
// one is tried, once.
export async function asOwner(d: Deps): Promise<Ask | null> {
  let token = await d.token();
  let renewed = false;
  if (!token) return null;
  return async (method, path, body) => {
    const answer = await d.google(method, path, token!, body);
    if (answer.status !== 401 || renewed || !d.forgetToken) return answer;
    renewed = true;
    await d.forgetToken();
    const another = await d.token();
    if (!another) return answer;
    token = another;
    return await d.google(method, path, token, body);
  };
}

// All their lists, or what Google answered instead
export async function allLists(ask: Ask): Promise<{ lists: List[] } | { failed: Answer }> {
  const lists: List[] = [];
  let page = '';
  do {
    const answer = await ask('GET', 'users/@me/lists?maxResults=100' + (page ? '&pageToken=' + encodeURIComponent(page) : ''));
    if (answer.status !== 200) return { failed: answer };
    for (const l of answer.body?.items || []) lists.push({ id: l.id, title: l.title || '' });
    page = answer.body?.nextPageToken || '';
  } while (page);
  return { lists };
}

