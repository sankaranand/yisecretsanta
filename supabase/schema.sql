-- =====================================================================
-- Yi Chris Mother / Chris Child — Supabase database
-- Run this whole file once in Supabase → SQL Editor → New query → Run.
--
-- Security model: every table has Row Level Security switched ON with
-- NO policies, so the browser can never read or write tables directly.
-- All access goes through the functions below, which check who is
-- calling. That is what guarantees a member can never see who their
-- Chris Mother is: the database simply never sends it to them.
-- =====================================================================

-- ---------- Who becomes super admin automatically -------------------
create table if not exists public.bootstrap_admins (
  email text primary key
);
-- EDIT THIS if you will log in with a different email.
insert into public.bootstrap_admins(email) values ('hello@sankaranand.com')
  on conflict do nothing;

-- ---------- Tables ---------------------------------------------------
create table if not exists public.profiles (
  id              uuid primary key references auth.users(id) on delete cascade,
  email           text not null,
  full_name       text not null default '',
  mobile          text,
  status          text not null default 'approved'
                  check (status in ('pending','approved','rejected')),
  is_admin        boolean not null default false,
  blind_mode      boolean not null default true,
  admin_notified  boolean not null default false,
  created_at      timestamptz not null default now()
);

create table if not exists public.games (
  id                uuid primary key default gen_random_uuid(),
  title             text not null,
  is_current        boolean not null default false,
  status            text not null default 'open'
                    check (status in ('open','preview','drawn','complete')),
  opt_in_closes_at  timestamptz,
  draw_at           timestamptz,
  event_at          timestamptz,
  event_label       text,
  venue             text,
  budget_min        int,
  budget_max        int,
  notes             text,
  event_details     text,
  drawn_at          timestamptz,
  completed_at      timestamptz,
  created_at        timestamptz not null default now()
);
create unique index if not exists games_one_current on public.games(is_current) where is_current;

create table if not exists public.participants (
  game_id    uuid not null references public.games(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  joined_at  timestamptz not null default now(),
  primary key (game_id, user_id)
);

-- Lunch RSVP: open to every registered member, playing the game or not.
create table if not exists public.rsvps (
  game_id     uuid not null references public.games(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  choice      text not null check (choice in ('alone','spouse','family','cant')),
  kids        int check (kids between 0 and 10),
  updated_at  timestamptz not null default now(),
  primary key (game_id, user_id)
);

create table if not exists public.wishlist_items (
  id          uuid primary key default gen_random_uuid(),
  game_id     uuid not null references public.games(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  url         text check (url is null or (char_length(url) <= 600 and url ~* '^https?://')),
  created_at  timestamptz not null default now()
);
create index if not exists wishlist_by_user on public.wishlist_items(game_id, user_id);

-- Couples (or any two people) who must never be matched with each other,
-- in either direction. Kept across years; stored with user_a < user_b.
create table if not exists public.couples (
  id          uuid primary key default gen_random_uuid(),
  user_a      uuid not null references public.profiles(id) on delete cascade,
  user_b      uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  check (user_a < user_b),
  unique (user_a, user_b)
);

-- One shared lunch RSVP per mapped couple (both partners are members).
-- a_coming / b_coming follow couples.user_a / user_b; null = not known yet.
create table if not exists public.couple_rsvps (
  game_id      uuid not null references public.games(id) on delete cascade,
  couple_id    uuid not null references public.couples(id) on delete cascade,
  a_coming     boolean,
  b_coming     boolean,
  kids         int check (kids between 0 and 10),
  answered_by  uuid references public.profiles(id) on delete set null,
  note         text,
  updated_at   timestamptz not null default now(),
  primary key (game_id, couple_id)
);

-- giver = Chris Mother, receiver = Chris Child
create table if not exists public.assignments (
  game_id      uuid not null references public.games(id) on delete cascade,
  giver_id     uuid not null references public.profiles(id) on delete cascade,
  receiver_id  uuid not null references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (game_id, giver_id),
  unique (game_id, receiver_id),
  check (giver_id <> receiver_id)
);

-- A message always belongs to one Mother→Child pair.
-- from_giver = true  : Chris Mother wrote to her/his Chris Child
-- from_giver = false : Chris Child wrote to their Chris Mother
create table if not exists public.messages (
  id             uuid primary key default gen_random_uuid(),
  game_id        uuid not null references public.games(id) on delete cascade,
  pair_giver     uuid not null references public.profiles(id) on delete cascade,
  pair_receiver  uuid not null references public.profiles(id) on delete cascade,
  from_giver     boolean not null,
  body           text not null check (char_length(btrim(body)) between 1 and 1000),
  reported       boolean not null default false,
  reported_at    timestamptz,
  hidden         boolean not null default false,
  created_at     timestamptz not null default now()
);
create index if not exists messages_pair on public.messages(game_id, pair_giver, pair_receiver, created_at);

-- ---------- Lock every table down ------------------------------------
alter table public.bootstrap_admins enable row level security;
alter table public.profiles        enable row level security;
alter table public.games           enable row level security;
alter table public.participants    enable row level security;
alter table public.rsvps           enable row level security;
alter table public.couples         enable row level security;
alter table public.couple_rsvps    enable row level security;
alter table public.wishlist_items  enable row level security;
alter table public.assignments     enable row level security;
alter table public.messages        enable row level security;
revoke all on public.bootstrap_admins, public.profiles, public.games, public.participants, public.rsvps, public.couples, public.couple_rsvps,
              public.wishlist_items, public.assignments, public.messages
  from anon, authenticated;

-- ---------- New sign-ups get a profile -------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare boot boolean;
begin
  boot := exists (select 1 from bootstrap_admins b where lower(b.email) = lower(new.email));
  insert into profiles(id, email, full_name, mobile, status, is_admin, admin_notified)
  values (new.id, lower(new.email),
          coalesce(left(btrim(new.raw_user_meta_data->>'full_name'), 80), ''),
          nullif(left(btrim(new.raw_user_meta_data->>'mobile'), 20), ''),
          'approved',   -- no approval step: everyone with the link can register
          boot, true)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Small helpers --------------------------------------------
create or replace function public._me() returns public.profiles
language sql stable security definer set search_path = public, pg_temp as $$
  select * from profiles where id = auth.uid()
$$;

create or replace function public._require_approved() returns public.profiles
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p profiles;
begin
  select * into p from profiles where id = auth.uid();
  if p.id is null then raise exception 'Please log in first.'; end if;
  if p.status <> 'approved' then raise exception 'Your access to this app has been removed. Contact the organisers.'; end if;
  return p;
end $$;

create or replace function public._require_admin() returns public.profiles
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p profiles;
begin
  p := _require_approved();
  if not p.is_admin then raise exception 'Only super admins can do this.'; end if;
  return p;
end $$;

create or replace function public._current_game() returns public.games
language sql stable security definer set search_path = public, pg_temp as $$
  select * from games where is_current limit 1
$$;

create or replace function public._is_couple(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from couples where user_a = least(a, b) and user_b = greatest(a, b))
$$;

-- The couple a member belongs to (each member can be in at most one).
create or replace function public._couple_of(p uuid) returns public.couples
language sql stable security definer set search_path = public, pg_temp as $$
  select c.* from couples c where c.user_a = p or c.user_b = p limit 1
$$;

create or replace function public._rsvp_text(c text) returns text
language sql immutable as $$
  select case c when 'alone' then 'coming alone' when 'spouse' then 'coming with spouse'
                when 'family' then 'coming with spouse and kids' when 'cant' then 'can''t make it' else 'no answer' end
$$;

-- Turn a couple's two separate answers into one shared answer. Each person's
-- own answer decides whether they come; "with spouse" or "with kids" also
-- says the partner comes; "alone" says the partner doesn't, unless the
-- partner said they're coming. Contradictions are kept as a note for the
-- organisers. Never overwrites a shared answer that already exists.
create or replace function public._merge_couple_rsvp(p_game uuid, p_couple uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c couples; ca text; cb text; ka int; kb int; a_self boolean; b_self boolean;
        a_claim boolean; b_claim boolean; ac boolean; bc boolean; k int; note text; na text; nb text;
begin
  if exists (select 1 from couple_rsvps where game_id = p_game and couple_id = p_couple) then return; end if;
  select * into c from couples where id = p_couple;
  select choice, kids into ca, ka from rsvps where game_id = p_game and user_id = c.user_a;
  select choice, kids into cb, kb from rsvps where game_id = p_game and user_id = c.user_b;
  if ca is null and cb is null then return; end if;

  a_self  := case when ca is null then null else ca <> 'cant' end;
  b_self  := case when cb is null then null else cb <> 'cant' end;
  a_claim := case ca when 'spouse' then true when 'family' then true when 'alone' then false end;
  b_claim := case cb when 'spouse' then true when 'family' then true when 'alone' then false end;
  ac := coalesce(a_self, b_claim);
  bc := coalesce(b_self, a_claim);
  k  := nullif(greatest(case when ca = 'family' then ka end, case when cb = 'family' then kb end), 0);

  select full_name into na from profiles where id = c.user_a;
  select full_name into nb from profiles where id = c.user_b;
  if (a_claim and b_self = false) or (b_claim and a_self = false) then
    note := format('%s said "%s" but %s said "%s". Counted from each person''s own answer.',
                   na, _rsvp_text(ca), nb, _rsvp_text(cb));
  elsif ca = 'family' and cb = 'family' and ka is distinct from kb then
    note := format('%s said %s kids, %s said %s. Counted %s.', na, ka, nb, kb, k);
  end if;
  if not coalesce(ac, false) and not coalesce(bc, false) then k := null; end if;

  insert into couple_rsvps(game_id, couple_id, a_coming, b_coming, kids, answered_by, note)
  values (p_game, p_couple, ac, bc, k, null, note);
end $$;

create or replace function public._wishlist_json(p_game uuid, p_user uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'url', w.url)
                            order by w.created_at), '[]'::jsonb)
  from wishlist_items w where w.game_id = p_game and w.user_id = p_user
$$;

create or replace function public._game_json(g public.games) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when g.id is null then null else jsonb_build_object(
    'id', g.id, 'title', g.title, 'status', g.status,
    'opt_in_closes_at', g.opt_in_closes_at, 'draw_at', g.draw_at,
    'event_at', g.event_at, 'event_label', g.event_label, 'venue', g.venue,
    'budget_min', g.budget_min, 'budget_max', g.budget_max, 'notes', g.notes,
    'event_details', g.event_details,
    'drawn_at', g.drawn_at,
    'participant_count', (select count(*) from participants p where p.game_id = g.id),
    'opt_in_open', (g.status = 'open' and (g.opt_in_closes_at is null or now() <= g.opt_in_closes_at))
  ) end
$$;

-- =====================================================================
-- MEMBER FUNCTIONS
-- =====================================================================

-- Everything the home screen needs, in one call.
create or replace function public.get_my_state() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  p profiles; g games; joined boolean := false; child_id uuid; has_mother boolean := false;
  result jsonb; c couples; cr couple_rsvps; is_a boolean;
begin
  p := _me();
  if p.id is null then raise exception 'Please log in first.'; end if;
  g := _current_game();

  result := jsonb_build_object(
    'profile', jsonb_build_object('id', p.id, 'email', p.email, 'full_name', p.full_name,
               'mobile', p.mobile, 'status', p.status, 'is_admin', p.is_admin,
               'blind_mode', p.blind_mode),
    'game', _game_json(g));

  if p.status <> 'approved' or g.id is null then return result; end if;

  joined := exists (select 1 from participants where game_id = g.id and user_id = p.id);
  result := result || jsonb_build_object('joined', joined,
                                         'rsvp', (select jsonb_build_object('choice', choice, 'kids', kids)
                                                  from rsvps where game_id = g.id and user_id = p.id),
                                         'wishlist', _wishlist_json(g.id, p.id));

  -- mapped couples share one RSVP
  c := _couple_of(p.id);
  if c.id is not null then
    is_a := c.user_a = p.id;
    select * into cr from couple_rsvps where game_id = g.id and couple_id = c.id;
    result := result || jsonb_build_object('household', jsonb_build_object(
      'partner', (select full_name from profiles where id = case when is_a then c.user_b else c.user_a end),
      'answered', cr.couple_id is not null,
      'me', case when is_a then cr.a_coming else cr.b_coming end,
      'partner_coming', case when is_a then cr.b_coming else cr.a_coming end,
      'kids', cr.kids,
      'answered_by', case when cr.answered_by is null then null when cr.answered_by = p.id then 'me' else 'partner' end,
      'note', cr.note));
  end if;

  if joined and g.status in ('drawn','complete') then
    select receiver_id into child_id from assignments where game_id = g.id and giver_id = p.id;
    has_mother := exists (select 1 from assignments where game_id = g.id and receiver_id = p.id);
    if child_id is not null then
      result := result || jsonb_build_object('child', jsonb_build_object(
        'full_name', (select full_name from profiles where id = child_id),
        'wishlist', _wishlist_json(g.id, child_id)));
    end if;
    result := result || jsonb_build_object('has_mother', has_mother);
  end if;
  return result;
end $$;

create or replace function public.update_my_profile(p_full_name text, p_mobile text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Please log in first.'; end if;
  if char_length(btrim(coalesce(p_full_name,''))) < 2 then raise exception 'Please enter your name.'; end if;
  update profiles set full_name = left(btrim(p_full_name), 80),
                      mobile = nullif(left(btrim(coalesce(p_mobile,'')), 20), '')
  where id = auth.uid();
end $$;

create or replace function public.join_game() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p profiles; g games;
begin
  p := _require_approved();
  g := _current_game();
  if g.id is null then raise exception 'There is no game running right now.'; end if;
  if g.status <> 'open' then raise exception 'Entries are closed: the draw is being done.'; end if;
  if g.opt_in_closes_at is not null and now() > g.opt_in_closes_at then
    raise exception 'Entries closed on %.', to_char(g.opt_in_closes_at at time zone 'Asia/Kolkata', 'DD Mon');
  end if;
  insert into participants(game_id, user_id) values (g.id, p.id) on conflict do nothing;
end $$;

create or replace function public.leave_game() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p profiles; g games;
begin
  p := _require_approved();
  g := _current_game();
  if g.status <> 'open' then raise exception 'The draw is being done, so you can no longer withdraw. Please contact the organisers.'; end if;
  delete from participants where game_id = g.id and user_id = p.id;
end $$;

create or replace function public._require_participant(out p profiles, out g games)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  p := _require_approved();
  g := _current_game();
  if g.id is null or not exists (select 1 from participants where game_id = g.id and user_id = p.id) then
    raise exception 'Join the game first.';
  end if;
end $$;

create or replace function public.wishlist_save(p_id uuid, p_name text, p_url text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; clean_url text;
begin
  select * into r from _require_participant();
  if (r.g).status = 'complete' then raise exception 'This game is finished.'; end if;
  clean_url := nullif(btrim(coalesce(p_url,'')), '');
  if clean_url is not null and clean_url !~* '^https?://' then clean_url := 'https://' || clean_url; end if;
  if p_id is null then
    if (select count(*) from wishlist_items where game_id = (r.g).id and user_id = (r.p).id) >= 5 then
      raise exception 'You can add up to 5 wishes.';
    end if;
    insert into wishlist_items(game_id, user_id, name, url) values ((r.g).id, (r.p).id, btrim(p_name), clean_url);
  else
    update wishlist_items set name = btrim(p_name), url = clean_url
    where id = p_id and user_id = (r.p).id and game_id = (r.g).id;
    if not found then raise exception 'That wish was not found.'; end if;
  end if;
end $$;

create or replace function public.wishlist_delete(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  select * into r from _require_participant();
  if (r.g).status = 'complete' then raise exception 'This game is finished.'; end if;
  delete from wishlist_items where id = p_id and user_id = (r.p).id and game_id = (r.g).id;
end $$;

-- Participants (and admins) can browse everyone's wishlists. Names only.
create or replace function public.get_directory() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p profiles; g games;
begin
  p := _require_approved();
  g := _current_game();
  if g.id is null then return '[]'::jsonb; end if;
  if not p.is_admin and not exists (select 1 from participants where game_id = g.id and user_id = p.id) then
    raise exception 'Join the game to see everyone''s wishlists.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('key', md5(pr.id::text || g.id::text),
                                        'full_name', pr.full_name,
                                        'is_me', pr.id = p.id,
                                        'wishlist', _wishlist_json(g.id, pr.id))
                     order by lower(pr.full_name))
    from participants pt join profiles pr on pr.id = pt.user_id
    where pt.game_id = g.id), '[]'::jsonb);
end $$;

-- p_to: 'child' or 'mother'. The server works out who that is; the
-- browser never knows the Chris Mother's identity.
create or replace function public.send_message(p_to text, p_body text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; other uuid; new_id uuid;
begin
  select * into r from _require_participant();
  if (r.g).status <> 'drawn' then raise exception 'Messages are open only between the draw and the event.'; end if;
  if char_length(btrim(coalesce(p_body,''))) = 0 then raise exception 'Write a message first.'; end if;
  if char_length(p_body) > 1000 then raise exception 'Keep messages under 1000 characters.'; end if;
  if (select count(*) from messages m
      where m.created_at > now() - interval '10 minutes'
        and ((m.from_giver and m.pair_giver = (r.p).id) or (not m.from_giver and m.pair_receiver = (r.p).id))) >= 20 then
    raise exception 'You are sending messages too quickly. Try again in a few minutes.';
  end if;

  if p_to = 'child' then
    select receiver_id into other from assignments where game_id = (r.g).id and giver_id = (r.p).id;
    if other is null then raise exception 'You do not have a Chris Child yet.'; end if;
    insert into messages(game_id, pair_giver, pair_receiver, from_giver, body)
      values ((r.g).id, (r.p).id, other, true, btrim(p_body)) returning id into new_id;
  elsif p_to = 'mother' then
    select giver_id into other from assignments where game_id = (r.g).id and receiver_id = (r.p).id;
    if other is null then raise exception 'You do not have a Chris Mother yet.'; end if;
    insert into messages(game_id, pair_giver, pair_receiver, from_giver, body)
      values ((r.g).id, other, (r.p).id, false, btrim(p_body)) returning id into new_id;
  else
    raise exception 'Unknown recipient.';
  end if;
  return new_id;
end $$;

-- Two threads. Neither ever contains the Chris Mother's name or id.
create or replace function public.get_my_messages() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r record; my_child uuid; my_mother uuid;
begin
  select * into r from _require_participant();
  select receiver_id into my_child  from assignments where game_id = (r.g).id and giver_id = (r.p).id;
  select giver_id    into my_mother from assignments where game_id = (r.g).id and receiver_id = (r.p).id;
  return jsonb_build_object(
    'child', coalesce((select jsonb_agg(jsonb_build_object(
                'id', m.id, 'mine', m.from_giver, 'created_at', m.created_at,
                'body', case when m.hidden then null else m.body end,
                'hidden', m.hidden, 'reported', m.reported) order by m.created_at)
              from messages m
              where m.game_id = (r.g).id and m.pair_giver = (r.p).id and m.pair_receiver = my_child), '[]'::jsonb),
    'mother', coalesce((select jsonb_agg(jsonb_build_object(
                'id', m.id, 'mine', not m.from_giver, 'created_at', m.created_at,
                'body', case when m.hidden then null else m.body end,
                'hidden', m.hidden, 'reported', m.reported) order by m.created_at)
              from messages m
              where m.game_id = (r.g).id and m.pair_receiver = (r.p).id and m.pair_giver = my_mother), '[]'::jsonb));
end $$;

-- Only the person who RECEIVED a message can report it.
create or replace function public.report_message(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid();
begin
  perform _require_approved();
  update messages set reported = true, reported_at = now()
  where id = p_id
    and ((from_giver and pair_receiver = me) or (not from_giver and pair_giver = me));
  if not found then raise exception 'You can only report messages sent to you.'; end if;
end $$;

-- RSVP for the event. Any registered member can answer, whether or not they
-- play the game, and change it any time until the game is complete.
create or replace function public.set_rsvp(p_choice text, p_kids int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p profiles; g games;
begin
  p := _require_approved();
  g := _current_game();
  if g.id is null then raise exception 'There is no event to RSVP for.'; end if;
  if g.status = 'complete' then raise exception 'This event is over.'; end if;
  if (_couple_of(p.id)).id is not null then
    raise exception 'You and your partner share one RSVP. Reload the app to answer for both of you.';
  end if;
  if p_choice not in ('alone','spouse','family','cant') then raise exception 'Choose one of the options.'; end if;
  if p_choice = 'family' and (p_kids is null or p_kids < 1 or p_kids > 10) then
    raise exception 'Tell us how many kids are coming (1 to 10).';
  end if;
  insert into rsvps(game_id, user_id, choice, kids, updated_at)
  values (g.id, p.id, p_choice, case when p_choice = 'family' then p_kids end, now())
  on conflict (game_id, user_id) do update
    set choice = excluded.choice, kids = excluded.kids, updated_at = now();
end $$;

-- Shared RSVP for a mapped couple: either partner answers for both.
create or replace function public.set_household_rsvp(p_me boolean, p_partner boolean, p_kids int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p profiles; g games; c couples; k int;
begin
  p := _require_approved();
  g := _current_game();
  if g.id is null then raise exception 'There is no event to RSVP for.'; end if;
  if g.status = 'complete' then raise exception 'This event is over.'; end if;
  c := _couple_of(p.id);
  if c.id is null then raise exception 'You are not marked as a couple. Reload the app to RSVP.'; end if;
  if p_me is null or p_partner is null then raise exception 'Choose one of the options.'; end if;
  if p_kids is not null and (p_kids < 0 or p_kids > 10) then raise exception 'Kids must be between 0 and 10.'; end if;
  k := case when (p_me or p_partner) then nullif(p_kids, 0) end;
  insert into couple_rsvps(game_id, couple_id, a_coming, b_coming, kids, answered_by, note, updated_at)
  values (g.id, c.id,
          case when c.user_a = p.id then p_me else p_partner end,
          case when c.user_a = p.id then p_partner else p_me end,
          k, p.id, null, now())
  on conflict (game_id, couple_id) do update
    set a_coming = excluded.a_coming, b_coming = excluded.b_coming, kids = excluded.kids,
        answered_by = excluded.answered_by, note = null, updated_at = now();
end $$;

-- =====================================================================
-- ADMIN FUNCTIONS
-- =====================================================================

create or replace function public.admin_list_users() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _current_game();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'email', p.email, 'full_name', p.full_name, 'mobile', p.mobile,
      'status', p.status, 'is_admin', p.is_admin, 'created_at', p.created_at,
      'joined', exists (select 1 from participants pt where pt.game_id = g.id and pt.user_id = p.id),
      'rsvp', (select r.choice from rsvps r where r.game_id = g.id and r.user_id = p.id),
      'rsvp_kids', (select r.kids from rsvps r where r.game_id = g.id and r.user_id = p.id),
      'household', (select jsonb_build_object(
                        'partner', pp.full_name, 'answered', cr.couple_id is not null,
                        'me', case when c.user_a = p.id then cr.a_coming else cr.b_coming end,
                        'partner_coming', case when c.user_a = p.id then cr.b_coming else cr.a_coming end,
                        'kids', cr.kids)
                    from couples c
                    join profiles pp on pp.id = case when c.user_a = p.id then c.user_b else c.user_a end
                    left join couple_rsvps cr on cr.couple_id = c.id and cr.game_id = g.id
                    where c.user_a = p.id or c.user_b = p.id limit 1),
      'wish_count', (select count(*) from wishlist_items w where w.game_id = g.id and w.user_id = p.id))
      order by (p.status = 'pending') desc, lower(p.full_name))
    from profiles p join auth.users u on u.id = p.id
    where u.email_confirmed_at is not null or p.is_admin), '[]'::jsonb);
end $$;

create or replace function public.admin_set_user_status(p_user uuid, p_status text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me profiles; g games;
begin
  me := _require_admin();
  if p_status not in ('approved','rejected','pending') then raise exception 'Unknown status.'; end if;
  if p_user = me.id then raise exception 'You cannot change your own status.'; end if;
  g := _current_game();
  if p_status <> 'approved' and g.status <> 'open'
     and exists (select 1 from participants where game_id = g.id and user_id = p_user) then
    raise exception 'This person is in the draw. Use "Remove from game" first.';
  end if;
  update profiles set status = p_status,
                      is_admin = case when p_status = 'approved' then is_admin else false end
  where id = p_user;
  if p_status <> 'approved' and g.status = 'open' then
    delete from participants where game_id = g.id and user_id = p_user;
  end if;
end $$;

create or replace function public.admin_set_admin(p_user uuid, p_is_admin boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me profiles;
begin
  me := _require_admin();
  if not p_is_admin and p_user = me.id then raise exception 'Ask another super admin to remove you.'; end if;
  update profiles set is_admin = p_is_admin, blind_mode = true
  where id = p_user and status = 'approved';
  if not found then raise exception 'Approve this person first.'; end if;
end $$;

create or replace function public.admin_set_blind_mode(p_on boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me profiles;
begin
  me := _require_admin();
  update profiles set blind_mode = p_on where id = me.id;
end $$;

create or replace function public.admin_update_game(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _current_game();
  if g.id is null then raise exception 'No current game.'; end if;
  update games set
    title            = coalesce(nullif(btrim(p->>'title'), ''), title),
    opt_in_closes_at = (p->>'opt_in_closes_at')::timestamptz,
    draw_at          = (p->>'draw_at')::timestamptz,
    event_at         = (p->>'event_at')::timestamptz,
    event_label      = nullif(btrim(p->>'event_label'), ''),
    venue            = nullif(btrim(p->>'venue'), ''),
    budget_min       = (nullif(p->>'budget_min',''))::int,
    budget_max       = (nullif(p->>'budget_max',''))::int,
    notes            = nullif(btrim(p->>'notes'), ''),
    event_details    = nullif(btrim(p->>'event_details'), '')
  where id = g.id;
end $$;

-- The draw, step 1: prepare a PREVIEW. Everyone is placed in ONE shuffled
-- circle (A→B→C→…→A): nobody gets themselves, no two people get each other,
-- and no couple is matched in either direction. Members see nothing until
-- the admin releases it. Calling it again reshuffles.
create or replace function public.admin_draw() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games; base uuid[]; ids uuid[]; keys text[]; n int; i int; tries int := 0; ok boolean;
begin
  perform _require_admin();
  select * into g from games where is_current for update;
  if g.status not in ('open','preview') then raise exception 'The draw has already been released.'; end if;
  delete from assignments where game_id = g.id;

  -- anyone no longer approved is dropped before drawing
  delete from participants pt using profiles pr
  where pt.game_id = g.id and pr.id = pt.user_id and pr.status <> 'approved';

  select array_agg(user_id) into base from participants where game_id = g.id;
  n := coalesce(array_length(base, 1), 0);
  if n < 3 then raise exception 'At least 3 participants are needed for the draw (currently %).', n; end if;

  select coalesce(array_agg(c.user_a::text || c.user_b::text), '{}') into keys
  from couples c
  where c.user_a = any(base) and c.user_b = any(base);

  loop
    tries := tries + 1;
    select array_agg(x order by random()) into ids from unnest(base) x;
    ok := true;
    if array_length(keys, 1) is not null then
      for i in 1..n loop
        if least(ids[i], ids[(i % n) + 1])::text || greatest(ids[i], ids[(i % n) + 1])::text = any(keys) then
          ok := false; exit;
        end if;
      end loop;
    end if;
    exit when ok;
    if tries >= 20000 then
      raise exception 'Couldn''t find a draw that keeps every couple apart. With % participants and % couples there may be no possible draw; check the couples list.', n, array_length(keys, 1);
    end if;
  end loop;

  for i in 1..n loop
    insert into assignments(game_id, giver_id, receiver_id)
    values (g.id, ids[i], ids[(i % n) + 1]);
  end loop;

  update games set status = 'preview', drawn_at = null where id = g.id;
  return n;
end $$;

-- The draw, step 2: release the preview to members (they can now see their
-- Chris Child, and the app emails them).
create or replace function public.admin_release_draw() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games; n int;
begin
  perform _require_admin();
  select * into g from games where is_current for update;
  if g.status <> 'preview' then raise exception 'Prepare a draw first.'; end if;
  select count(*) into n from assignments where game_id = g.id;
  if n <> (select count(*) from participants where game_id = g.id) or n < 3 then
    raise exception 'The preview is out of date (someone joined or left). Reshuffle and check it again.';
  end if;
  update games set status = 'drawn', drawn_at = now() where id = g.id;
  return n;
end $$;

-- Throw a preview away and reopen entries.
create or replace function public.admin_discard_draw() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  select * into g from games where is_current for update;
  if g.status <> 'preview' then raise exception 'There is no preview to discard.'; end if;
  delete from assignments where game_id = g.id;
  update games set status = 'open' where id = g.id;
end $$;

-- Safety net for a mistaken click: only possible before anyone has messaged.
create or replace function public.admin_undo_draw() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  select * into g from games where is_current for update;
  if g.status <> 'drawn' then raise exception 'There is no draw to undo.'; end if;
  if exists (select 1 from messages where game_id = g.id) then
    raise exception 'Messages have already been sent, so the draw can no longer be undone.';
  end if;
  delete from assignments where game_id = g.id;
  update games set status = 'open', drawn_at = null where id = g.id;
end $$;

-- Drop-out after the draw: the leaver's Chris Mother takes over the
-- leaver's Chris Child. Nobody else's pairing changes, unless that would
-- match a couple; then one other pair is swapped to keep them apart.
-- During a preview, removing someone discards the preview.
create or replace function public.admin_remove_participant(p_user uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games; m uuid; c uuid; x uuid; y uuid;
begin
  perform _require_admin();
  select * into g from games where is_current for update;
  if g.status = 'complete' then raise exception 'This game is finished.'; end if;
  if g.status = 'preview' then
    delete from assignments where game_id = g.id;
    update games set status = 'open' where id = g.id;
  end if;
  if g.status = 'drawn' then
    if (select count(*) from participants where game_id = g.id) <= 3 then
      raise exception 'Only 3 people are left in the game, so nobody else can be removed.';
    end if;
    select giver_id    into m from assignments where game_id = g.id and receiver_id = p_user;
    select receiver_id into c from assignments where game_id = g.id and giver_id = p_user;
    delete from assignments where game_id = g.id and (giver_id = p_user or receiver_id = p_user);
    if m is not null and c is not null and m <> c then
      if _is_couple(m, c) then
        select a.giver_id, a.receiver_id into x, y
        from assignments a
        where a.game_id = g.id and a.giver_id not in (m, c) and a.receiver_id not in (m, c)
          and not _is_couple(m, a.receiver_id) and not _is_couple(a.giver_id, c)
          and not exists (select 1 from assignments b where b.game_id = g.id and b.giver_id = a.receiver_id and b.receiver_id = m)
          and not exists (select 1 from assignments b where b.game_id = g.id and b.giver_id = c and b.receiver_id = a.giver_id)
        order by random() limit 1;
      end if;
      if x is not null then
        update assignments set receiver_id = c where game_id = g.id and giver_id = x;
        insert into assignments(game_id, giver_id, receiver_id) values (g.id, m, y);
      else
        insert into assignments(game_id, giver_id, receiver_id) values (g.id, m, c);
      end if;
    end if;
  end if;
  delete from participants where game_id = g.id and user_id = p_user;
end $$;

-- Full pairing list, for the preview and the event-day reveal. In blind
-- mode, an admin who is playing sees every pairing except who their own
-- Chris Mother is. Sorted by Chris Child so the hidden row gives nothing away.
create or replace function public.admin_pairings() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare me profiles; g games; masked boolean;
begin
  me := _require_admin();
  g := _current_game();
  masked := me.blind_mode and exists (select 1 from participants where game_id = g.id and user_id = me.id);
  return jsonb_build_object(
    'blind', masked,
    'status', g.status,
    'checks', jsonb_build_object(
      'participants', (select count(*) from participants where game_id = g.id),
      'assigned',     (select count(*) from assignments where game_id = g.id),
      'couples',      (select count(*) from couples c
                        where exists (select 1 from participants p where p.game_id = g.id and p.user_id = c.user_a)
                          and exists (select 1 from participants p where p.game_id = g.id and p.user_id = c.user_b)),
      'couple_matches', (select count(*) from assignments a where a.game_id = g.id and _is_couple(a.giver_id, a.receiver_id)),
      'mutual',       (select count(*) from assignments a join assignments b
                        on b.game_id = a.game_id and b.giver_id = a.receiver_id and b.receiver_id = a.giver_id
                        where a.game_id = g.id) / 2),
    'pairs', coalesce((
      select jsonb_agg(jsonb_build_object(
               'mother', case when masked and a.receiver_id = me.id then null else gv.full_name end,
               'child', rc.full_name,
               'messages', (select count(*) from messages m where m.game_id = g.id
                              and m.pair_giver = a.giver_id and m.pair_receiver = a.receiver_id))
             order by lower(rc.full_name))
      from assignments a join profiles gv on gv.id = a.giver_id join profiles rc on rc.id = a.receiver_id
      where a.game_id = g.id), '[]'::jsonb));
end $$;

-- Couples: two people who must never be matched with each other.
create or replace function public.admin_list_couples() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _current_game();
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id,
             'a', least(pa.full_name, pb.full_name), 'b', greatest(pa.full_name, pb.full_name),
             'both_playing', exists (select 1 from participants p where p.game_id = g.id and p.user_id = c.user_a)
                         and exists (select 1 from participants p where p.game_id = g.id and p.user_id = c.user_b))
           order by lower(least(pa.full_name, pb.full_name)))
    from couples c join profiles pa on pa.id = c.user_a join profiles pb on pb.id = c.user_b), '[]'::jsonb);
end $$;

create or replace function public.admin_add_couple(p_a uuid, p_b uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare new_id uuid; g games;
begin
  perform _require_admin();
  if p_a is null or p_b is null or p_a = p_b then raise exception 'Choose two different people.'; end if;
  if (select count(*) from profiles where id in (p_a, p_b) and status = 'approved') <> 2 then
    raise exception 'Both people must be registered members.';
  end if;
  if _is_couple(p_a, p_b) then raise exception 'These two are already marked as a couple.'; end if;
  if (_couple_of(p_a)).id is not null then
    raise exception '% is already in a couple. Remove that couple first.', (select full_name from profiles where id = p_a);
  end if;
  if (_couple_of(p_b)).id is not null then
    raise exception '% is already in a couple. Remove that couple first.', (select full_name from profiles where id = p_b);
  end if;
  insert into couples(user_a, user_b) values (least(p_a, p_b), greatest(p_a, p_b)) returning id into new_id;
  g := _current_game();
  if g.id is not null then perform _merge_couple_rsvp(g.id, new_id); end if;
end $$;

create or replace function public.admin_delete_couple(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _require_admin();
  delete from couples where id = p_id;
end $$;

-- Only messages a member has reported reach the organisers.
create or replace function public.admin_reported_messages() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare me profiles; g games; blind boolean;
begin
  me := _require_admin();
  g := _current_game();
  blind := me.blind_mode and exists (select 1 from participants where game_id = g.id and user_id = me.id);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'body', m.body, 'hidden', m.hidden, 'created_at', m.created_at,
      'reported_at', m.reported_at,
      'direction', case when m.from_giver then 'Chris Mother → Chris Child' else 'Chris Child → Chris Mother' end,
      'sender',    case when blind and (m.pair_receiver = me.id) then 'Hidden (blind mode)'
                        when m.from_giver then gv.full_name else rc.full_name end,
      'recipient', case when blind and (m.pair_receiver = me.id) then 'Hidden (blind mode)'
                        when m.from_giver then rc.full_name else gv.full_name end)
      order by m.reported_at desc)
    from messages m join profiles gv on gv.id = m.pair_giver join profiles rc on rc.id = m.pair_receiver
    where m.game_id = g.id and m.reported), '[]'::jsonb);
end $$;

create or replace function public.admin_hide_message(p_id uuid, p_hidden boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _require_admin();
  update messages set hidden = p_hidden where id = p_id and reported;
end $$;

create or replace function public.admin_complete_game() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  select * into g from games where is_current for update;
  if g.status <> 'drawn' then raise exception 'Do the draw before marking the game complete.'; end if;
  update games set status = 'complete', completed_at = now() where id = g.id;
end $$;

-- Start next year's game. Members opt in and write wishlists again.
create or replace function public.admin_new_game(p_title text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _current_game();
  if g.id is not null and g.status <> 'complete' then
    raise exception 'Mark the current game complete first.';
  end if;
  update games set is_current = false where is_current;
  insert into games(title, is_current, event_label, budget_min, budget_max)
  values (coalesce(nullif(btrim(p_title), ''), 'Chris Mother Chris Child'), true,
          g.event_label, g.budget_min, g.budget_max);
end $$;


-- Head count for planning the event. Members in a mapped couple are counted
-- once per household from their shared answer; everyone else from their own
-- answer ("with spouse" = 2 people, as their spouse comes as a family guest).
create or replace function public.admin_rsvp_summary() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _current_game();
  return (
    with members as (
      select pr.id, pr.full_name as name,
             exists (select 1 from participants pt where pt.game_id = g.id and pt.user_id = pr.id) as in_game,
             (select c.id from couples c where c.user_a = pr.id or c.user_b = pr.id limit 1) as couple_id
      from profiles pr join auth.users u on u.id = pr.id
      where pr.status = 'approved' and pr.full_name <> '' and u.email_confirmed_at is not null
    ),
    singles as (
      select m.name, m.in_game, r.choice, r.kids
      from members m left join rsvps r on r.game_id = g.id and r.user_id = m.id
      where m.couple_id is null
         or not exists (select 1 from members m2 where m2.couple_id = m.couple_id and m2.id <> m.id)
    ),
    households as (
      select c.id, ma.name as a, mb.name as b, ma.in_game as a_in_game, mb.in_game as b_in_game,
             cr.a_coming, cr.b_coming, cr.kids, cr.note,
             (coalesce(cr.a_coming, false)::int + coalesce(cr.b_coming, false)::int) as adults
      from couples c
      join members ma on ma.id = c.user_a
      join members mb on mb.id = c.user_b
      left join couple_rsvps cr on cr.couple_id = c.id and cr.game_id = g.id
    ),
    hh as (
      select *, case
          when a_coming is null or b_coming is null then 'waiting'
          when a_coming and b_coming and coalesce(kids, 0) > 0 then 'both_kids'
          when a_coming and b_coming then 'both'
          when adults = 1 then 'one'
          else 'neither' end as kind
      from households
    )
    select jsonb_build_object(
      'singles', (select jsonb_build_object(
          'alone',  count(*) filter (where choice = 'alone'),
          'spouse', count(*) filter (where choice = 'spouse'),
          'family', count(*) filter (where choice = 'family'),
          'kids',   coalesce(sum(kids) filter (where choice = 'family'), 0),
          'cant',   count(*) filter (where choice = 'cant'),
          'pending', count(*) filter (where choice is null)) from singles),
      'couples', (select jsonb_build_object(
          'both',      count(*) filter (where kind = 'both'),
          'both_kids', count(*) filter (where kind = 'both_kids'),
          'kids',      coalesce(sum(kids) filter (where kind = 'both_kids'), 0),
          'one',       count(*) filter (where kind = 'one'),
          'neither',   count(*) filter (where kind = 'neither'),
          'waiting',   count(*) filter (where kind = 'waiting'),
          'waiting_people', coalesce(sum(adults + case when adults > 0 then coalesce(kids, 0) else 0 end) filter (where kind = 'waiting'), 0)) from hh),
      'adults', (select coalesce(sum(case choice when 'alone' then 1 when 'spouse' then 2 when 'family' then 2 else 0 end), 0) from singles)
              + (select coalesce(sum(adults), 0) from hh),
      'kids',   (select coalesce(sum(kids) filter (where choice = 'family'), 0) from singles)
              + (select coalesce(sum(case when adults > 0 then coalesce(kids, 0) else 0 end), 0) from hh),
      'single_people', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'rsvp', choice, 'kids', kids, 'in_game', in_game)
                                  order by lower(name)) from singles), '[]'::jsonb),
      'households', coalesce((select jsonb_agg(jsonb_build_object('a', a, 'b', b, 'a_coming', a_coming, 'b_coming', b_coming,
                                  'kids', kids, 'note', note, 'kind', kind, 'a_in_game', a_in_game, 'b_in_game', b_in_game)
                                  order by lower(least(a, b))) from hh), '[]'::jsonb),
      'flags', coalesce((select jsonb_agg(jsonb_build_object('a', a, 'b', b, 'note', note)) from hh where note is not null), '[]'::jsonb)
    ));
end $$;

-- ---------- Function permissions ------------------------------------
revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated;
-- internal helpers are not part of the API
revoke execute on function public.handle_new_user() from authenticated;

-- ---------- First game ----------------------------------------------
insert into public.games (title, is_current, status, opt_in_closes_at, draw_at, event_at,
                          event_label, venue, event_details, budget_min, budget_max)
select 'Chris Mother Chris Child 2026', true, 'open',
       '2026-12-10 23:59:00+05:30', '2026-12-11 10:00:00+05:30', '2026-12-27 11:00:00+05:30',
       'Christmas lunch', 'Café des Arts',
       'Join us for fun games, fellowship and a lavish lunch. Unwrap your gift and find out who your Chris Mother is!',
       1000, 10000
where not exists (select 1 from public.games);
