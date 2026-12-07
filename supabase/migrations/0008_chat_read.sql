-- Opening the chat marks its messages read (not comments on cards, which count as read once seen):
-- chat messages up to `chat_read_at` are read, besides everything up to `last_read_at` and the `seen` ids.
alter table public.chat_reads add column if not exists chat_read_at timestamptz;
