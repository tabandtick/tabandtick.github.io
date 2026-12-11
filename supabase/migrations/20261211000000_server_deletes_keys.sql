-- The server forgets an account's Siri keys when it's asked to forget the account
-- (functions/google-sign-out), which it wasn't allowed to: see …_server_reads_keys.sql.
grant delete on public.voice_keys to service_role;
