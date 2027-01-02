// Logging out (functions/google-sign-out): forgets the refresh token, unless something of
// yours still needs it, which logging out of one browser shouldn't stop:
//   a shared list, whose copy in your Google Tasks the server keeps up to date
//   a Siri key, which adds tasks with it
//   reminders, while they're on, to another phone or browser (_shared/reminders.ts)
//   another phone or browser that's logged in, used in the last 30 days
//     (…_logged_in_elsewhere.sql): session is the one logging out
// The device logged out of, if it took reminders ({ kind, address }), takes them no more.
// { forget: true }, for forgetting the account, forgets the token anyway, with your Siri
// keys and every device's reminders.
type Answer = { data?: unknown; error: unknown };
// deno-lint-ignore no-explicit-any
type Db = { from(table: string): any; rpc(name: string, args: Record<string, unknown>): any };

export async function signOut(db: Db, user: string, sub: string, body: { forget?: unknown; device?: unknown }, session: string | null = null): Promise<{ kept: boolean }> {
  const check = (answer: Answer) => {
    if (answer.error) throw answer.error; // not knowing isn't having none: what they need would be deleted
    return answer;
  };
  const device = body.device as { kind?: unknown; address?: unknown } | null | undefined;
  if (device && typeof device.kind === 'string' && typeof device.address === 'string') {
    check(await db.from('reminder_devices').delete().eq('user_id', user).eq('kind', device.kind).eq('address', device.address));
  }
  if (!body.forget) {
    const [copies, keys, devices, settings, elsewhere] = (await Promise.all([
      db.from('google_copies').select('list_id').eq('user_id', user).eq('wanted', true).limit(1),
      db.from('voice_keys').select('id').eq('user_id', user).limit(1),
      db.from('reminder_devices').select('id').eq('user_id', user).limit(1),
      db.from('reminder_settings').select('turned_on').eq('user_id', user).maybeSingle(),
      db.rpc('logged_in_elsewhere', { u: user, this: session }),
    ])).map(check);
    const reminding = (devices.data as unknown[]).length > 0 && (settings.data as { turned_on?: boolean } | null)?.turned_on !== false;
    if ((copies.data as unknown[]).length || (keys.data as unknown[]).length || reminding || elsewhere.data === true) return { kept: true };
  } else {
    check(await db.from('voice_keys').delete().eq('user_id', user));
    check(await db.from('reminder_devices').delete().eq('user_id', user));
  }
  check(await db.from('google_tokens').delete().eq('google_sub', sub));
  return { kept: false };
}
