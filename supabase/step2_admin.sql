-- =====================================================================
-- STEP 2: admin role + review queue permissions.
-- Run in the Supabase SQL editor. Safe to re-run.
-- Then make yourself an admin (last block at the bottom).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. profiles: one row per user, holding their role
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  role       text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- A signed-in user can read ONLY their own profile (so the app can tell if
-- they're an admin). There is deliberately no insert/update/delete policy:
-- nobody can change a role from the browser, including their own.
drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own"
  on public.profiles for select
  to authenticated
  using (id = auth.uid());

-- Every new signup automatically gets a 'user' profile.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Profiles for accounts that already exist.
insert into public.profiles (id)
select id from auth.users
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 2. is_admin(): used by the policies below
-- ---------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------------
-- 3. Admin permissions on deals / establishments
--    (these add to the step-1 policies; Postgres ORs them together)
-- ---------------------------------------------------------------------
drop policy if exists "deals: admin read all" on public.deals;
create policy "deals: admin read all"
  on public.deals for select
  to authenticated
  using (public.is_admin());

drop policy if exists "deals: admin update" on public.deals;
create policy "deals: admin update"
  on public.deals for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin() and status in ('pending', 'approved', 'rejected'));

drop policy if exists "deals: admin delete" on public.deals;
create policy "deals: admin delete"
  on public.deals for delete
  to authenticated
  using (public.is_admin());

drop policy if exists "establishments: admin update" on public.establishments;
create policy "establishments: admin update"
  on public.establishments for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "establishments: admin delete" on public.establishments;
create policy "establishments: admin delete"
  on public.establishments for delete
  to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- 4. Make yourself an admin.
--    Replace the email, then run ONLY this statement (after you've signed
--    up and confirmed that account in the app).
-- ---------------------------------------------------------------------
-- update public.profiles
--    set role = 'admin'
--  where id = (select id from auth.users where email = 'you@example.com');
