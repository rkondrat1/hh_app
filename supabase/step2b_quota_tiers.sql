-- =====================================================================
-- STEP 2b: separate daily limits for admins, and reset limits to
-- launch-ready values (replaces any numbers you raised while testing).
-- Safe to re-run.
-- =====================================================================

alter table public.quota_config
  add column if not exists admin_per_user integer;

-- Make sure every action has a row (harmless if they already exist).
insert into public.quota_config (action, per_user, admin_per_user, global_limit, window_seconds) values
  ('scan',    15, 300,  300, 86400),
  ('convert', 15, 300,  300, 86400),
  ('geocode', 40, 600, 1000, 86400),
  ('place',   15, 300,  300, 86400),
  ('submit',   5, 300,  200, 86400)
on conflict (action) do nothing;

-- per_user       = what a normal signed-in user gets per day
-- admin_per_user = what an admin gets per day
-- (global_limit and window_seconds are left as they are)
update public.quota_config q
   set per_user = v.per_user,
       admin_per_user = v.admin_per_user
  from (values
    ('scan',    15, 300),
    ('convert', 15, 300),
    ('geocode', 40, 600),
    ('place',   15, 300),
    ('submit',   5, 300)
  ) as v(action, per_user, admin_per_user)
 where q.action = v.action;

-- Any custom action rows you added yourself: give admins 10x a normal user.
update public.quota_config set admin_per_user = per_user * 10 where admin_per_user is null;
alter table public.quota_config alter column admin_per_user set not null;

-- Same function as before, now tier-aware:
--  * the per-user cap depends on whether the caller is an admin
--  * admin calls do NOT count toward the shared global cap, so loading a big
--    batch of deals can never lock regular users out
create or replace function public.consume_quota(p_action text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  uid      uuid := auth.uid();
  cfg      public.quota_config%rowtype;
  w        timestamptz;
  n        integer;
  admin    boolean;
  user_cap integer;
begin
  if uid is null then return false; end if;

  select * into cfg from public.quota_config where action = p_action;
  if not found then return false; end if;

  admin    := public.is_admin();
  user_cap := case when admin then cfg.admin_per_user else cfg.per_user end;

  w := to_timestamp(floor(extract(epoch from now()) / cfg.window_seconds) * cfg.window_seconds);

  insert into public.quota_hits (scope, window_start, hits)
  values (p_action || ':' || uid::text, w, 1)
  on conflict (scope, window_start) do update set hits = public.quota_hits.hits + 1
  returning hits into n;
  if n > user_cap then return false; end if;

  if not admin then
    insert into public.quota_hits (scope, window_start, hits)
    values (p_action || ':global', w, 1)
    on conflict (scope, window_start) do update set hits = public.quota_hits.hits + 1
    returning hits into n;
    if n > cfg.global_limit then return false; end if;
  end if;

  if random() < 0.01 then
    delete from public.quota_hits where window_start < now() - interval '3 days';
  end if;

  return true;
end;
$$;
revoke all on function public.consume_quota(text) from public;
grant execute on function public.consume_quota(text) to authenticated;

-- Fresh start for today's counters (optional, but handy after testing).
delete from public.quota_hits;
