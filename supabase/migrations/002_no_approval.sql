-- Run once in Supabase → SQL Editor if you already ran schema.sql before 7 Dec 2026.
-- Removes the approval step: new sign-ups go straight in, admins can still remove anyone.

alter table public.profiles alter column status set default 'approved';

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare boot boolean;
begin
  boot := exists (select 1 from bootstrap_admins b where lower(b.email) = lower(new.email));
  insert into profiles(id, email, full_name, mobile, status, is_admin, admin_notified)
  values (new.id, lower(new.email),
          coalesce(left(btrim(new.raw_user_meta_data->>'full_name'), 80), ''),
          nullif(left(btrim(new.raw_user_meta_data->>'mobile'), 20), ''),
          'approved', boot, true)
  on conflict (id) do nothing;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create or replace function public._require_approved() returns public.profiles
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p profiles;
begin
  select * into p from profiles where id = auth.uid();
  if p.id is null then raise exception 'Please log in first.'; end if;
  if p.status <> 'approved' then raise exception 'Your access to this app has been removed. Contact the organisers.'; end if;
  return p;
end $$;

-- let in anyone who registered while approval was still switched on
update public.profiles set status = 'approved' where status = 'pending';
