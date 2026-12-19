-- The times an interviewer says they are free. HR can only book these.
-- Run once in the Supabase SQL Editor. Running it again does no harm.
create table if not exists public.interviewer_availability (
  interviewer_id uuid not null references public.profiles(id) on delete cascade,
  day date not null,
  slot text not null check (slot ~ '^[0-2][0-9]:[0-5][0-9]$'),
  created_at timestamptz not null default now(),
  primary key (interviewer_id, day, slot)
);

alter table public.interviewer_availability enable row level security;
revoke all on public.interviewer_availability from anon, authenticated;
grant select, insert, update, delete on public.interviewer_availability to service_role;

notify pgrst, 'reload schema';
