-- Personal display preferences (e.g. whether the Documents section starts open), saved with the profile so they
-- follow a person to other devices. Small JSON object; only its owner can change it (existing profile policies).
alter table public.profiles
  add column if not exists settings jsonb not null default '{}'::jsonb;

alter table public.profiles
  add constraint profiles_settings_small check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) <= 4096);
