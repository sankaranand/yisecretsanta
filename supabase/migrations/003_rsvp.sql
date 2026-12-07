-- Run once in Supabase → SQL Editor (after 002_no_approval.sql).
-- Adds RSVP for the Christmas lunch and an invitation text for the event.

alter table public.participants add column if not exists rsvp text check (rsvp in ('alone','spouse','family','cant'));
alter table public.participants add column if not exists rsvp_kids int check (rsvp_kids between 0 and 10);
alter table public.participants add column if not exists rsvp_at timestamptz;
alter table public.games add column if not exists event_details text;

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
                                         'rsvp', (select jsonb_build_object('choice', rsvp, 'kids', rsvp_kids)
                                                  from participants where game_id = g.id and user_id = p.id),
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

-- RSVP for the event. Participants can change it any time until the game is complete.
create or replace function public.set_rsvp(p_choice text, p_kids int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  select * into r from _require_participant();
  if (r.g).status = 'complete' then raise exception 'This game is finished.'; end if;
  if p_choice not in ('alone','spouse','family','cant') then raise exception 'Choose one of the options.'; end if;
  if p_choice = 'family' and (p_kids is null or p_kids < 1 or p_kids > 10) then
    raise exception 'Tell us how many kids are coming (1 to 10).';
  end if;
  update participants set rsvp = p_choice,
                          rsvp_kids = case when p_choice = 'family' then p_kids else null end,
                          rsvp_at = now()
  where game_id = (r.g).id and user_id = (r.p).id;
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
      'rsvp', (select pt.rsvp from participants pt where pt.game_id = g.id and pt.user_id = p.id),
      'rsvp_kids', (select pt.rsvp_kids from participants pt where pt.game_id = g.id and pt.user_id = p.id),
      'wish_count', (select count(*) from wishlist_items w where w.game_id = g.id and w.user_id = p.id))
      order by (p.status = 'pending') desc, lower(p.full_name))
    from profiles p join auth.users u on u.id = p.id
    where u.email_confirmed_at is not null or p.is_admin), '[]'::jsonb);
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

-- Head count for planning the event.
create or replace function public.admin_rsvp_summary() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _current_game();
  return jsonb_build_object(
    'alone',   (select count(*) from participants where game_id = g.id and rsvp = 'alone'),
    'spouse',  (select count(*) from participants where game_id = g.id and rsvp = 'spouse'),
    'family',  (select count(*) from participants where game_id = g.id and rsvp = 'family'),
    'kids',    (select coalesce(sum(rsvp_kids), 0) from participants where game_id = g.id and rsvp = 'family'),
    'cant',    (select count(*) from participants where game_id = g.id and rsvp = 'cant'),
    'pending', (select count(*) from participants where game_id = g.id and rsvp is null),
    'people',  coalesce((select jsonb_agg(jsonb_build_object('name', pr.full_name, 'rsvp', pt.rsvp, 'kids', pt.rsvp_kids)
                          order by lower(pr.full_name))
                         from participants pt join profiles pr on pr.id = pt.user_id where pt.game_id = g.id), '[]'::jsonb));
end $$;

revoke execute on function public.set_rsvp(text, int), public.admin_rsvp_summary() from public, anon;
grant  execute on function public.set_rsvp(text, int), public.admin_rsvp_summary() to authenticated;

-- The event: 27 Dec, 11 am, Café des Arts (all editable later in Admin → Settings)
update public.games set
  event_at = '2026-12-27 11:00:00+05:30',
  event_label = 'Christmas lunch',
  venue = 'Café des Arts',
  event_details = 'Join us for fun games, fellowship and a lavish lunch. Unwrap your gift and find out who your Chris Mother is!'
where is_current;
