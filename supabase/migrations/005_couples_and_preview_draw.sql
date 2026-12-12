-- Run once in Supabase → SQL Editor (after 004_rsvp_for_everyone.sql).
-- Adds: couples who are never matched with each other, and a two-step draw
-- (prepare a preview → reshuffle as often as needed → release to members).
-- Safe to run whether or not the draw has already happened.

alter table public.games drop constraint if exists games_status_check;
alter table public.games add constraint games_status_check
  check (status in ('open','preview','drawn','complete'));

create table if not exists public.couples (
  id          uuid primary key default gen_random_uuid(),
  user_a      uuid not null references public.profiles(id) on delete cascade,
  user_b      uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  check (user_a < user_b),
  unique (user_a, user_b)
);
alter table public.couples enable row level security;
revoke all on public.couples from anon, authenticated;

create or replace function public._is_couple(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from couples where user_a = least(a, b) and user_b = greatest(a, b))
$$;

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
begin
  perform _require_admin();
  if p_a is null or p_b is null or p_a = p_b then raise exception 'Choose two different people.'; end if;
  if (select count(*) from profiles where id in (p_a, p_b) and status = 'approved') <> 2 then
    raise exception 'Both people must be registered members.';
  end if;
  if _is_couple(p_a, p_b) then raise exception 'These two are already marked as a couple.'; end if;
  insert into couples(user_a, user_b) values (least(p_a, p_b), greatest(p_a, p_b));
end $$;

create or replace function public.admin_delete_couple(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _require_admin();
  delete from couples where id = p_id;
end $$;

revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated;
revoke execute on function public.handle_new_user() from authenticated;

select 'ok' as couples_and_preview_draw_installed;
