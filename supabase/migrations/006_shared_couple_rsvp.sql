-- Run once in Supabase → SQL Editor (after 005_couples_and_preview_draw.sql).
-- Mapped couples get ONE shared lunch RSVP, so the headcount counts each
-- household once. Members not mapped to a couple are unchanged ("with spouse"
-- still counts 2). The two answers each couple already gave are merged;
-- contradictions are listed for the organisers in Admin → RSVPs.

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
alter table public.couple_rsvps enable row level security;
revoke all on public.couple_rsvps from anon, authenticated;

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

revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated;
revoke execute on function public.handle_new_user() from authenticated;

-- Merge the answers couples already gave
select public._merge_couple_rsvp(g.id, c.id) from public.games g, public.couples c where g.is_current;

-- Check: couples merged, and how many need a look
select (select count(*) from public.couple_rsvps) as couples_with_shared_rsvp,
       (select count(*) from public.couple_rsvps where note is not null) as couples_to_check;

-- People already in two couples (should be none); fix these in Admin → Draw → Couples
select p.full_name, count(*) as couples from public.couples c join public.profiles p on p.id in (c.user_a, c.user_b)
group by p.full_name having count(*) > 1;
