-- Yi Christmas Draw: one event, one immutable draw.
-- Apply in the Supabase SQL editor or with the Supabase CLI.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default 'Yi member',
  role text not null default 'member' check (role in ('member','super_admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.game_settings (
  id integer primary key check (id = 1),
  registration_closes_at date not null default date '2026-12-26',
  event_date date not null default date '2026-12-27',
  status text not null default 'registration' check (status in ('registration','drawn','complete')),
  drawn_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.game_settings(id) values (1) on conflict (id) do nothing;

create table if not exists public.participants (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now()
);

create table if not exists public.wishlists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  url text check (url is null or char_length(url) <= 2048),
  created_at timestamptz not null default now()
);
create index if not exists wishlists_owner_idx on public.wishlists(owner_id);

create table if not exists public.pairings (
  santa_id uuid primary key references public.profiles(id) on delete cascade,
  child_id uuid not null unique references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (santa_id <> child_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists messages_sender_created_idx on public.messages(sender_id, created_at desc);
create index if not exists messages_recipient_created_idx on public.messages(recipient_id, created_at desc);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles(id, full_name)
  values (new.id, coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'Yi member'))
  on conflict (id) do update set full_name = excluded.full_name;
  return new;
end;
$$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.is_super_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.profiles p where p.id = auth.uid() and p.role = 'super_admin');
$$;

create or replace function public.is_participant()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.participants p where p.user_id = auth.uid());
$$;

alter table public.profiles enable row level security;
alter table public.game_settings enable row level security;
alter table public.participants enable row level security;
alter table public.wishlists enable row level security;
alter table public.pairings enable row level security;
alter table public.messages enable row level security;

drop policy if exists profiles_read_self_or_admin on public.profiles;
create policy profiles_read_self_or_admin on public.profiles for select to authenticated using (id = auth.uid() or public.is_super_admin());
drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid() and role = 'member');
drop policy if exists settings_read_signed_in on public.game_settings;
create policy settings_read_signed_in on public.game_settings for select to authenticated using (true);
drop policy if exists participants_read_participants on public.participants;
create policy participants_read_participants on public.participants for select to authenticated using (public.is_participant() or public.is_super_admin());
drop policy if exists wishes_read_participants on public.wishlists;
create policy wishes_read_participants on public.wishlists for select to authenticated using (public.is_participant() or public.is_super_admin());
drop policy if exists pairings_read_owner_or_admin on public.pairings;
create policy pairings_read_owner_or_admin on public.pairings for select to authenticated using (santa_id = auth.uid() or public.is_super_admin());
-- Participants call RPCs for messages. Direct table access is admin-only so sender_id
-- can never be selected by the recipient through the public Data API.
drop policy if exists messages_admin_read on public.messages;
create policy messages_admin_read on public.messages for select to authenticated using (public.is_super_admin());

revoke all on public.profiles, public.game_settings, public.participants, public.wishlists, public.pairings, public.messages from anon;
grant select on public.profiles, public.game_settings, public.participants, public.wishlists, public.pairings, public.messages to authenticated;
grant update (full_name) on public.profiles to authenticated;

create or replace function public.member_directory()
returns table(id uuid, full_name text, role text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.role from public.profiles p
  join public.participants pa on pa.user_id = p.id
  where exists(select 1 from public.participants me where me.user_id = auth.uid())
     or public.is_super_admin()
  order by p.full_name;
$$;

create or replace function public.directory_wishlists()
returns table(id uuid, owner_id uuid, title text, url text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select w.id, w.owner_id, w.title, w.url, w.created_at from public.wishlists w
  where (exists(select 1 from public.participants me where me.user_id = auth.uid()) or public.is_super_admin())
    and exists(select 1 from public.participants p where p.user_id = w.owner_id)
  order by w.created_at;
$$;

create or replace function public.set_participation(wants_in boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare game_status text;
begin
  if auth.uid() is null then raise exception 'Sign in to join the draw.'; end if;
  if wants_in and (now() at time zone 'Asia/Kolkata')::date < date '2026-12-06' then raise exception 'Opt-in opens on December 6.'; end if;
  select status into game_status from public.game_settings where id = 1 for update;
  if game_status <> 'registration' then raise exception 'The draw has started. Participation is locked.'; end if;
  if wants_in then
    insert into public.participants(user_id) values(auth.uid()) on conflict (user_id) do nothing;
  else
    delete from public.participants where user_id = auth.uid();
    delete from public.wishlists where owner_id = auth.uid();
  end if;
end;
$$;

create or replace function public.add_wishlist_item(item_title text, item_url text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare new_id uuid; item_count integer; game_status text;
begin
  select status into game_status from public.game_settings where id = 1 for update;
  if game_status <> 'registration' then raise exception 'Wishlists are locked because the draw has started.'; end if;
  if not exists(select 1 from public.participants where user_id = auth.uid()) then raise exception 'Join the draw before adding gift ideas.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));
  select count(*) into item_count from public.wishlists where owner_id = auth.uid();
  if item_count >= 5 then raise exception 'You can add up to five gift ideas.'; end if;
  if item_url is not null and item_url !~* '^https?://' then raise exception 'Use a valid http or https link.'; end if;
  insert into public.wishlists(owner_id,title,url) values(auth.uid(),trim(item_title),nullif(trim(item_url),'')) returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.remove_wishlist_item(item_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare game_status text;
begin
  select status into game_status from public.game_settings where id = 1 for update;
  if game_status <> 'registration' then raise exception 'Wishlists are locked because the draw has started.'; end if;
  delete from public.wishlists where id = item_id and owner_id = auth.uid();
end;
$$;

create or replace function public.my_child()
returns table(id uuid, full_name text)
language sql stable security definer set search_path = '' as $$
  select child.id, child.full_name
  from public.pairings pair join public.profiles child on child.id = pair.child_id
  where pair.santa_id = auth.uid();
$$;

create or replace function public.send_anonymous_message(destination text, message_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare recipient uuid; new_id uuid;
begin
  if (select status from public.game_settings where id = 1) not in ('drawn','complete') then raise exception 'Messages open after the draw.'; end if;
  if not exists(select 1 from public.participants where user_id = auth.uid()) then raise exception 'Only participants can send messages.'; end if;
  if char_length(trim(message_body)) not between 1 and 1000 then raise exception 'Messages must be between 1 and 1000 characters.'; end if;
  if destination = 'child' then
    select child_id into recipient from public.pairings where santa_id = auth.uid();
  elsif destination = 'santa' then
    select santa_id into recipient from public.pairings where child_id = auth.uid();
  else raise exception 'Choose a valid message destination.';
  end if;
  if recipient is null then raise exception 'No assignment is available.'; end if;
  insert into public.messages(sender_id,recipient_id,body) values(auth.uid(),recipient,trim(message_body)) returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.my_messages()
returns table(id uuid, body text, created_at timestamptz, incoming boolean, kind text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.body, m.created_at, (m.recipient_id = auth.uid()) as incoming,
    case when m.recipient_id = auth.uid() then 'incoming'
      when exists(select 1 from public.pairings p where p.santa_id = auth.uid() and p.child_id = m.recipient_id) then 'child'
      else 'santa' end as kind
  from public.messages m where m.sender_id = auth.uid() or m.recipient_id = auth.uid()
  order by m.created_at desc;
$$;

create or replace function public.update_game_dates(close_date date, gathering_date date)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_admin() then raise exception 'Super admin access required.'; end if;
  update public.game_settings set registration_closes_at = coalesce(close_date,registration_closes_at),
    event_date = coalesce(gathering_date,event_date), updated_at = now() where id = 1;
end;
$$;

create or replace function public.admin_pairing_list()
returns table(santa_name text, child_name text)
language sql stable security definer set search_path = '' as $$
  select santa.full_name, child.full_name from public.pairings pair
  join public.profiles santa on santa.id=pair.santa_id
  join public.profiles child on child.id=pair.child_id
  where public.is_super_admin() order by santa.full_name;
$$;

create or replace function public.admin_message_list()
returns table(id uuid, sender_name text, recipient_name text, body text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.id,sender.full_name,recipient.full_name,m.body,m.created_at
  from public.messages m join public.profiles sender on sender.id=m.sender_id
  join public.profiles recipient on recipient.id=m.recipient_id
  where public.is_super_admin() order by m.created_at desc;
$$;

create or replace function public.start_game_draw()
returns integer language plpgsql security definer set search_path = '' as $$
declare people uuid[]; total integer; i integer;
begin
  if not public.is_super_admin() then raise exception 'Super admin access required.'; end if;
  perform 1 from public.game_settings where id = 1 for update;
  if (select status from public.game_settings where id = 1) <> 'registration' then raise exception 'The draw has already started.'; end if;
  select array_agg(user_id order by extensions.gen_random_bytes(16)), count(*) into people,total from public.participants;
  if total < 2 then raise exception 'At least two members must join before the draw.'; end if;
  -- A single cycle makes a complete one-to-one assignment with no one drawing themselves.
  for i in 1..total loop
    insert into public.pairings(santa_id,child_id) values(people[i],people[(i % total)+1]);
  end loop;
  update public.game_settings set status = 'drawn', drawn_at = now(), updated_at = now() where id = 1;
  return total;
end;
$$;

create or replace function public.complete_game()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_admin() then raise exception 'Super admin access required.'; end if;
  update public.game_settings set status = 'complete', completed_at = now(), updated_at = now() where id = 1 and status = 'drawn';
  if not found then raise exception 'Only a drawn game can be marked complete.'; end if;
end;
$$;

create or replace function public.admin_user_list()
returns table(id uuid, full_name text, email text, role text)
language sql stable security definer set search_path = '' as $$
  select p.id,p.full_name,u.email,p.role from public.profiles p join auth.users u on u.id=p.id
  where public.is_super_admin() and u.email_confirmed_at is not null order by p.full_name;
$$;

create or replace function public.promote_super_admin(target_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_admin() then raise exception 'Super admin access required.'; end if;
  if not exists(select 1 from auth.users where id=target_user and email_confirmed_at is not null) then raise exception 'Only a verified account can be promoted.'; end if;
  update public.profiles set role='super_admin', updated_at=now() where id=target_user;
end;
$$;

revoke execute on function public.is_super_admin() from public, anon;
revoke execute on function public.is_participant() from public, anon;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.member_directory() from public, anon;
revoke execute on function public.directory_wishlists() from public, anon;
revoke execute on function public.set_participation(boolean) from public, anon;
revoke execute on function public.add_wishlist_item(text,text) from public, anon;
revoke execute on function public.remove_wishlist_item(uuid) from public, anon;
revoke execute on function public.my_child() from public, anon;
revoke execute on function public.send_anonymous_message(text,text) from public, anon;
revoke execute on function public.my_messages() from public, anon;
revoke execute on function public.update_game_dates(date,date) from public, anon;
revoke execute on function public.start_game_draw() from public, anon;
revoke execute on function public.complete_game() from public, anon;
revoke execute on function public.admin_user_list() from public, anon;
revoke execute on function public.promote_super_admin(uuid) from public, anon;
revoke execute on function public.admin_pairing_list() from public, anon;
revoke execute on function public.admin_message_list() from public, anon;
grant execute on function public.is_super_admin() to authenticated;
grant execute on function public.is_participant() to authenticated;
grant execute on function public.member_directory() to authenticated;
grant execute on function public.directory_wishlists() to authenticated;
grant execute on function public.set_participation(boolean) to authenticated;
grant execute on function public.add_wishlist_item(text,text) to authenticated;
grant execute on function public.remove_wishlist_item(uuid) to authenticated;
grant execute on function public.my_child() to authenticated;
grant execute on function public.send_anonymous_message(text,text) to authenticated;
grant execute on function public.my_messages() to authenticated;
grant execute on function public.update_game_dates(date,date) to authenticated;
grant execute on function public.start_game_draw() to authenticated;
grant execute on function public.complete_game() to authenticated;
grant execute on function public.admin_user_list() to authenticated;
grant execute on function public.promote_super_admin(uuid) to authenticated;
grant execute on function public.admin_pairing_list() to authenticated;
grant execute on function public.admin_message_list() to authenticated;

-- Bootstrap the first super admin only after creating and verifying the account.
-- Replace the email below in the Supabase SQL editor; do not commit a real address.
-- update public.profiles p set role='super_admin'
-- from auth.users u where u.id=p.id and u.email='YOUR_EMAIL_ADDRESS';
