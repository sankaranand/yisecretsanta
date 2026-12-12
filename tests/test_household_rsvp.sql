\set ON_ERROR_STOP 1
-- Shared couple RSVP: every combination of two partners' earlier answers,
-- the shared answer itself, and the household-aware headcount.
update public.games set opt_in_closes_at = now() + interval '7 days' where is_current;
insert into auth.users(id, email, raw_user_meta_data)
values ('00000000-0000-0000-0000-00000000a000', 'admin@x.com', '{"full_name":"Admin"}');
update public.profiles set is_admin = true where email = 'admin@x.com';

-- expected result for each pair of answers (family: A says 2 kids, B says 3 kids)
create temp table expect(ca text, cb text, a_coming boolean, b_coming boolean, kids int, conflict boolean, merged boolean);
insert into expect values
 (null,'alone',  false,true, null,false,true), (null,'spouse', true,true, null,false,true),
 (null,'family', true,true, 3,false,true),     (null,'cant',   null,false,null,false,true),
 ('alone',null,  true,false,null,false,true),  ('alone','alone', true,true, null,false,true),
 ('alone','spouse',true,true,null,false,true), ('alone','family',true,true, 3,false,true),
 ('alone','cant', true,false,null,false,true),
 ('spouse',null, true,true, null,false,true),  ('spouse','alone',true,true, null,false,true),
 ('spouse','spouse',true,true,null,false,true),('spouse','family',true,true,3,false,true),
 ('spouse','cant',true,false,null,true,true),
 ('family',null, true,true, 2,false,true),     ('family','alone',true,true, 2,false,true),
 ('family','spouse',true,true,2,false,true),   ('family','family',true,true,3,true,true),
 ('family','cant',true,false,2,true,true),
 ('cant',null,   false,null,null,false,true),  ('cant','alone', false,true, null,false,true),
 ('cant','spouse',false,true,null,true,true),  ('cant','family',false,true,3,true,true),
 ('cant','cant', false,false,null,false,true),
 (null,null,     null,null,null,false,false);

do $$
declare e record; i int := 0; a uuid; b uuid; r record; bad int := 0; cid uuid;
begin
  for e in select * from expect loop
    i := i + 1;
    a := ('00000000-0000-0000-0000-0000000a' || lpad(i::text, 4, '0'))::uuid;
    b := ('00000000-0000-0000-0000-0000000b' || lpad(i::text, 4, '0'))::uuid;
    insert into auth.users(id, email, raw_user_meta_data) values
      (a, 'a'||i||'@x.com', jsonb_build_object('full_name', 'A'||i)),
      (b, 'b'||i||'@x.com', jsonb_build_object('full_name', 'B'||i));
    if e.ca is not null then insert into rsvps(game_id, user_id, choice, kids) select id, a, e.ca, case when e.ca = 'family' then 2 end from games where is_current; end if;
    if e.cb is not null then insert into rsvps(game_id, user_id, choice, kids) select id, b, e.cb, case when e.cb = 'family' then 3 end from games where is_current; end if;
    -- mapping the couple merges their answers
    perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a000', true);
    perform public.admin_add_couple(a, b);
    select id into cid from couples where user_a = least(a, b) and user_b = greatest(a, b);
    select case when c.user_a = a then cr.a_coming else cr.b_coming end as ac,
           case when c.user_a = a then cr.b_coming else cr.a_coming end as bc,
           cr.kids, cr.note, cr.couple_id is not null as merged
      into r
      from couples c left join couple_rsvps cr on cr.couple_id = c.id where c.id = cid;
    if r.merged is distinct from e.merged or r.ac is distinct from e.a_coming or r.bc is distinct from e.b_coming
       or r.kids is distinct from e.kids or (r.note is not null) is distinct from e.conflict then
      bad := bad + 1;
      raise notice 'MISMATCH % + %: got (%,%,kids %,note %) expected (%,%,kids %,conflict %)',
        coalesce(e.ca,'—'), coalesce(e.cb,'—'), r.ac, r.bc, r.kids, r.note is not null, e.a_coming, e.b_coming, e.kids, e.conflict;
    end if;
  end loop;
  if bad > 0 then raise exception 'FAIL % of 25 combinations wrong', bad; end if;
  raise notice 'ok: all 25 answer combinations merge as expected';
end $$;

-- a sample note
select note from couple_rsvps where note like '%said "coming with spouse"%' limit 1;

-- shared answer: one partner answers, the other sees it; individual RSVP is refused for coupled members
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000a0006', false);  -- A6 (alone + alone)
select public.set_household_rsvp(true, true, 2);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000b0006', false);  -- partner B6
select public.get_my_state()->'household' as partner_sees;
do $$ begin
  begin perform public.set_rsvp('alone', null); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: coupled member cannot send a separate RSVP'; end;
end $$;
-- a single member (no couple) keeps the normal RSVP; "with spouse" = family guest
reset role;
insert into auth.users(id, email, raw_user_meta_data) values ('00000000-0000-0000-0000-00000000c001', 'single@x.com', '{"full_name":"Single With Guest"}');
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000c001', false);
select public.set_rsvp('spouse', null);
select public.get_my_state() ? 'household' as single_has_household;

-- one couple per person
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a000', false);
do $$ begin
  begin perform public.admin_add_couple('00000000-0000-0000-0000-0000000a0006', '00000000-0000-0000-0000-00000000c001'); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: one couple per person: %', sqlerrm; end;
end $$;

-- headcount: compare the summary with an independent count
reset role;
do $$
declare s jsonb; n_adults int; n_kids int;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a000', true);
  s := public.admin_rsvp_summary();
  -- independent count: singles from rsvps of people with no couple, couples from couple_rsvps
  select coalesce(sum(case r.choice when 'alone' then 1 when 'spouse' then 2 when 'family' then 2 else 0 end), 0),
         coalesce(sum(case when r.choice = 'family' then r.kids else 0 end), 0)
    into n_adults, n_kids
    from rsvps r where not exists (select 1 from couples c where r.user_id in (c.user_a, c.user_b));
  n_adults := n_adults + (select coalesce(sum(coalesce(a_coming, false)::int + coalesce(b_coming, false)::int), 0) from couple_rsvps);
  n_kids := n_kids + (select coalesce(sum(case when coalesce(cr.a_coming, false) or coalesce(cr.b_coming, false) then coalesce(cr.kids, 0) else 0 end), 0) from couple_rsvps cr);
  if (s->>'adults')::int <> n_adults or (s->>'kids')::int <> n_kids then
    raise exception 'FAIL headcount: summary % adults % kids, expected % / %', s->>'adults', s->>'kids', n_adults, n_kids;
  end if;
  raise notice 'ok: headcount % adults + % kids matches an independent count (% couples, % flagged)', n_adults, n_kids,
    jsonb_array_length(s->'households'), jsonb_array_length(s->'flags');
  -- the single member with a non-member spouse counts 2 and is not flagged
  if not exists (select 1 from jsonb_array_elements(s->'single_people') x where x->>'name' = 'Single With Guest' and x->>'rsvp' = 'spouse') then
    raise exception 'FAIL single member missing';
  end if;
  raise notice 'ok: single member "with spouse" counted as 2, not flagged';
end $$;
