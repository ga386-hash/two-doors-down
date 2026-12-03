-- Run this once in Supabase > SQL Editor to turn on automatic texts.
-- It adds three columns that remember which texts were sent (so nobody gets texted twice).
alter table public.parties add column if not exists texted_at timestamptz;
alter table public.parties add column if not exists ready_texted_at timestamptz;
alter table public.parties add column if not exists text_error text;
grant execute on function public.is_host() to authenticated;
