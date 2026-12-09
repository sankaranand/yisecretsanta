-- Run once in Supabase → SQL Editor (after 003_rsvp.sql).
-- Lets every registered member RSVP for the lunch, whether or not they play the game.
-- RSVPs already given are copied over, so nobody has to answer again.

create table if not exists public.rsvps (
  game_id     uuid not null references public.games(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  choice      text not null check (choice in ('alone','spouse','family','cant')),
  kids        int check (kids between 0 and 10),
  updated_at  timestamptz not null default now(),
  primary key (game_id, user_id)
);
alter table public.rsvps enable row level security;
revoke all on public.rsvps from anon, authenticated;

insert into public.rsvps(game_id, user_id, choice, kids, updated_at)
select game_id, user_id, rsvp, rsvp_kids, coalesce(rsvp_at, now())
from public.participants where rsvp is not null
on conflict (game_id, user_id) do nothing;

-- Everything the home screen needs, in one call.
create or replace function public.get_my_state() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  p profiles; g games; joined boolean := false; child_id uuid; has_mother boolean := false;
  result jsonb;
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
  if p_choice not in ('alone','spouse','family','cant') then raise exception 'Choose one of the options.'; end if;
  if p_choice = 'family' and (p_kids is null or p_kids < 1 or p_kids > 10) then
    raise exception 'Tell us how many kids are coming (1 to 10).';
  end if;
  insert into rsvps(game_id, user_id, choice, kids, updated_at)
  values (g.id, p.id, p_choice, case when p_choice = 'family' then p_kids end, now())
  on conflict (game_id, user_id) do update
    set choice = excluded.choice, kids = excluded.kids, updated_at = now();
end $$;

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
      'wish_count', (select count(*) from wishlist_items w where w.game_id = g.id and w.user_id = p.id))
      order by (p.status = 'pending') desc, lower(p.full_name))
    from profiles p join auth.users u on u.id = p.id
    where u.email_confirmed_at is not null or p.is_admin), '[]'::jsonb);
end $$;

-- Head count for planning the event. Counts every member who still has
-- access; in_game says whether they are also in the gift exchange.
create or replace function public.admin_rsvp_summary() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _current_game();
  return (
    with m as (
      select pr.full_name as name, r.choice, r.kids,
             exists (select 1 from participants pt where pt.game_id = g.id and pt.user_id = pr.id) as in_game
      from profiles pr
      join auth.users u on u.id = pr.id
      left join rsvps r on r.game_id = g.id and r.user_id = pr.id
      where pr.status = 'approved' and pr.full_name <> ''
        and (u.email_confirmed_at is not null or r.choice is not null)
    )
    select jsonb_build_object(
      'alone',   count(*) filter (where choice = 'alone'),
      'spouse',  count(*) filter (where choice = 'spouse'),
      'family',  count(*) filter (where choice = 'family'),
      'kids',    coalesce(sum(kids) filter (where choice = 'family'), 0),
      'cant',    count(*) filter (where choice = 'cant'),
      'pending', count(*) filter (where choice is null),
      'lunch_only', count(*) filter (where choice in ('alone','spouse','family') and not in_game),
      'people',  coalesce(jsonb_agg(jsonb_build_object('name', name, 'rsvp', choice, 'kids', kids, 'in_game', in_game)
                                    order by lower(name)), '[]'::jsonb))
    from m);
end $$;

revoke execute on function public.set_rsvp(text, int), public.admin_rsvp_summary(), public.get_my_state(), public.admin_list_users() from public, anon;
grant  execute on function public.set_rsvp(text, int), public.admin_rsvp_summary(), public.get_my_state(), public.admin_list_users() to authenticated;

-- Check: how many RSVPs were carried over
select count(*) as rsvps_carried_over from public.rsvps;
