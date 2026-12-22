create table if not exists public.cases (
  id text primary key,
  category text, kind text, headline text, channel text, title text,
  url text unique, date date, duration int,
  views bigint, likes bigint, comments bigint, collects bigint, shares bigint,
  thumb text, source text default 'user', created_at timestamptz default now()
);
alter table public.cases enable row level security;
create policy "public read" on public.cases for select using (true);
-- writes only via service_role (edge function), no public insert policy
