-- The server's functions for Siri and the widget (voice, widget) look up the key they're
-- sent, and note when it was used. The hosted database doesn't open a new table to the
-- server unless it's told to, which this one wasn't, so every key was refused.
grant select, update on public.voice_keys to service_role;
