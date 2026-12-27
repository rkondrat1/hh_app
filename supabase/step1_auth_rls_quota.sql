-- =====================================================================
-- STEP 1: submissions need a login, public only sees approved deals,
-- and every costly API call is metered per user + globally.
--
-- Run this in the Supabase SQL editor AFTER you've deployed the new code
-- (the old browser-side inserts stop working the moment this runs).
-- Safe to re-run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
-- Existing rows become 'approved' (they're already live). New rows default
-- to 'pending'.
alter table public.deals
  add column if not exists status text not null default 'approved',
  add column if not exists submitted_by uuid references auth.users(id) on delete set null;

alter table public.deals alter column status set default 'pending';

alter table public.deals drop constraint if exists deals_status_check;
alter table public.deals
  add constraint deals_status_check check (status in ('pending', 'approved', 'rejected'));

alter table public.establishments
  add column if not exists submitted_by uuid references auth.users(id) on delete set null;

create index if not exists deals_status_idx on public.deals (status);

-- ---------------------------------------------------------------------
-- 2. Row Level Security: drop every old policy, then add strict ones
-- ---------------------------------------------------------------------
do $$
declare r record;
begin
  for r in
    select policyname, tablename from pg_policies
    where schemaname = 'public' and tablename in ('establishments', 'deals')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

alter table public.establishments enable row level security;
alter table public.deals          enable row level security;

-- Everyone can read establishments (an establishment with no approved deals
-- never shows up as a pin, because the map is built from deals).
create policy "establishments: public read"
  on public.establishments for select
  to anon, authenticated
  using (true);

-- Logged-in users can add an establishment, only as themselves.
-- No update / delete policy => nobody can edit or remove rows from the browser.
create policy "establishments: signed-in insert"
  on public.establishments for insert
  to authenticated
  with check (submitted_by = auth.uid());

-- Public sees approved deals only; a user can also see their own pending ones.
create policy "deals: read approved or own"
  on public.deals for select
  to anon, authenticated
  using (status = 'approved' or submitted_by = auth.uid());

-- Logged-in users can add deals, only as themselves, only as 'pending'.
create policy "deals: signed-in insert pending"
  on public.deals for insert
  to authenticated
  with check (submitted_by = auth.uid() and status = 'pending');

-- ---------------------------------------------------------------------
-- 3. Storage: deal-photos bucket
-- ---------------------------------------------------------------------
-- Hard limits enforced by Supabase itself: 2 MB, JPEG only.
-- (The browser already compresses to JPEG, ~200-400 KB.)
update storage.buckets
   set public = true,
       file_size_limit = 2097152,
       allowed_mime_types = array['image/jpeg']
 where id = 'deal-photos';

-- Remove any older policies that mention this bucket (names unknown).
do $$
declare r record;
begin
  for r in
    select policyname from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (coalesce(qual, '') ilike '%deal-photos%' or coalesce(with_check, '') ilike '%deal-photos%')
  loop
    execute format('drop policy %I on storage.objects', r.policyname);
  end loop;
end $$;

-- How many photos has this user uploaded in the last 24h? (security definer
-- so it can count every object under their folder regardless of read policy)
create or replace function public.uploads_last_day(p_uid uuid)
returns integer
language sql
security definer
set search_path = public, storage
stable
as $$
  select count(*)::int
  from storage.objects
  where bucket_id = 'deal-photos'
    and (storage.foldername(name))[1] = p_uid::text
    and created_at > now() - interval '1 day';
$$;
revoke all on function public.uploads_last_day(uuid) from public;
grant execute on function public.uploads_last_day(uuid) to authenticated;

-- Anyone can view photos (needed for the public map).
create policy "deal-photos: public read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'deal-photos');

-- Signed-in users can upload only into their own folder (<uid>/<file>.jpg),
-- max 20 photos per rolling 24h.
create policy "deal-photos: signed-in upload own folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'deal-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.uploads_last_day(auth.uid()) < 20
  );
-- No update / delete policy: uploaded photos can't be overwritten or removed
-- from the browser.

-- ---------------------------------------------------------------------
-- 4. Quotas for the paid / limited API routes
-- ---------------------------------------------------------------------
-- Edit the numbers any time with a normal UPDATE, no redeploy needed.
create table if not exists public.quota_config (
  action         text primary key,
  per_user       integer not null,   -- max calls per user per window
  global_limit   integer not null,   -- max calls across ALL users per window (circuit breaker)
  window_seconds integer not null    -- 86400 = one UTC day
);

insert into public.quota_config (action, per_user, global_limit, window_seconds) values
  ('scan',    15,  300, 86400),   -- Gemini photo scans
  ('convert', 15,  300, 86400),   -- HEIC -> JPEG conversions
  ('geocode', 40, 1000, 86400),   -- Google reverse geocoding
  ('place',   15,  300, 86400),   -- Google Places restaurant-name lookups
  ('submit',  10,  200, 86400)    -- deal submissions
on conflict (action) do nothing;

create table if not exists public.quota_hits (
  scope        text        not null,   -- '<action>:<user uuid>' or '<action>:global'
  window_start timestamptz not null,
  hits         integer     not null default 0,
  primary key (scope, window_start)
);

-- Lock both tables completely: RLS on, no policies => only the
-- security-definer function below can touch them.
alter table public.quota_config enable row level security;
alter table public.quota_hits   enable row level security;

-- Returns true if the signed-in caller may perform p_action right now.
-- Limits come from quota_config (callers can't choose their own), the user is
-- taken from the JWT (callers can't spend someone else's quota), and the
-- global counter only moves for calls that passed the per-user check, so one
-- user can burn at most their own allowance from the global budget.
create or replace function public.consume_quota(p_action text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  cfg public.quota_config%rowtype;
  w   timestamptz;
  n   integer;
begin
  if uid is null then return false; end if;

  select * into cfg from public.quota_config where action = p_action;
  if not found then return false; end if;

  w := to_timestamp(floor(extract(epoch from now()) / cfg.window_seconds) * cfg.window_seconds);

  insert into public.quota_hits (scope, window_start, hits)
  values (p_action || ':' || uid::text, w, 1)
  on conflict (scope, window_start) do update set hits = public.quota_hits.hits + 1
  returning hits into n;
  if n > cfg.per_user then return false; end if;

  insert into public.quota_hits (scope, window_start, hits)
  values (p_action || ':global', w, 1)
  on conflict (scope, window_start) do update set hits = public.quota_hits.hits + 1
  returning hits into n;
  if n > cfg.global_limit then return false; end if;

  -- Occasional housekeeping so the table doesn't grow forever.
  if random() < 0.01 then
    delete from public.quota_hits where window_start < now() - interval '3 days';
  end if;

  return true;
end;
$$;
revoke all on function public.consume_quota(text) from public;
grant execute on function public.consume_quota(text) to authenticated;
