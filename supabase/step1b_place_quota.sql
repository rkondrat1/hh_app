-- Adds the daily limit for restaurant-name lookups (Google Places).
-- Safe to run more than once.
insert into public.quota_config (action, per_user, global_limit, window_seconds)
values ('place', 15, 300, 86400)
on conflict (action) do nothing;
