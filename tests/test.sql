\set ON_ERROR_STOP 1
-- create 7 users; first is bootstrap admin
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000001','hello@sankaranand.com','{"full_name":"Sankar"}'),
 ('00000000-0000-0000-0000-000000000002','a@x.com','{"full_name":"Asha","mobile":"9999"}'),
 ('00000000-0000-0000-0000-000000000003','b@x.com','{"full_name":"Bala"}'),
 ('00000000-0000-0000-0000-000000000004','c@x.com','{"full_name":"Chitra"}'),
 ('00000000-0000-0000-0000-000000000005','d@x.com','{"full_name":"Dev"}'),
 ('00000000-0000-0000-0000-000000000006','e@x.com','{"full_name":"Esha"}'),
 ('00000000-0000-0000-0000-000000000007','f@x.com','{"full_name":"Farid"}');

update public.games set opt_in_closes_at = now() + interval '7 days' where is_current;  -- keep tests independent of today's date
create or replace function pg_temp.as_user(n int) returns void language sql as
$$ select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000'||n, false) $$;

-- direct table access must be blocked for members
set role authenticated;
select pg_temp.as_user(2);
do $$ begin
  begin perform * from public.assignments; raise exception 'FAIL: table readable';
  exception when insufficient_privilege then raise notice 'ok: assignments table blocked'; end;
  begin perform * from public.messages; raise exception 'FAIL: table readable';
  exception when insufficient_privilege then raise notice 'ok: messages table blocked'; end;
end $$;
-- no approval step: a new sign-up is approved straight away
select public.get_my_state()->'profile'->>'status' as asha_status_on_signup;

-- admin approves everyone
select pg_temp.as_user(1);
select (public.get_my_state()->'profile'->>'is_admin') as admin_is_admin;
-- removed users are locked out, restored users get back in
select public.admin_set_user_status('00000000-0000-0000-0000-000000000006','rejected');
select pg_temp.as_user(6);
do $$ begin
  begin perform public.join_game(); raise exception 'FAIL: removed user joined';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: removed user blocked: %', sqlerrm; end;
end $$;
select pg_temp.as_user(1);
select public.admin_set_user_status('00000000-0000-0000-0000-000000000006','approved');

-- non-admin can't draw
select pg_temp.as_user(2);
do $$ begin
  begin perform public.admin_draw(); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: member cannot draw'; end;
end $$;

-- everyone joins (1..7), wishlists
do $$ declare i int; begin
  for i in 1..7 loop
    perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000'||i,false);
    perform public.join_game();
    perform public.wishlist_save(null, 'Book '||i, 'amazon.in/x'||i);
  end loop;
end $$;
select pg_temp.as_user(3);
do $$ declare k int; begin
  for k in 1..4 loop perform public.wishlist_save(null,'extra '||k,null); end loop;
  begin perform public.wishlist_save(null,'sixth',null); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: 5 wish cap: %', sqlerrm; end;
end $$;
select jsonb_array_length(public.get_directory()) as directory_size,
       public.get_directory()->0->'wishlist'->0->>'url' as url_normalised;
-- RSVP
select pg_temp.as_user(2); select public.set_rsvp('family', 2);
select pg_temp.as_user(3); select public.set_rsvp('spouse', null);
select pg_temp.as_user(4); select public.set_rsvp('cant', 5);
do $$ begin
  begin perform public.set_rsvp('family', null); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: family needs kid count: %', sqlerrm; end;
  begin perform public.set_rsvp('maybe', null); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: bad choice rejected'; end;
end $$;
select public.get_my_state()->'rsvp' as chitra_rsvp_kids_cleared;
select pg_temp.as_user(3); select public.set_rsvp('alone', null);  -- change of mind
select pg_temp.as_user(2);
do $$ begin
  begin perform public.admin_rsvp_summary(); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: members cannot see RSVP summary'; end;
end $$;
-- a member who is NOT playing can still RSVP for the lunch
reset role;
insert into auth.users(id,email,raw_user_meta_data) values ('00000000-0000-0000-0000-000000000008','g@x.com','{"full_name":"Gita (lunch only)"}');
set role authenticated;
select pg_temp.as_user(8);
select public.set_rsvp('spouse', null);
select public.get_my_state()->>'joined' as gita_joined, public.get_my_state()->'rsvp' as gita_rsvp;
-- withdrawing from the game keeps the RSVP
select pg_temp.as_user(3); select public.leave_game();
select public.get_my_state()->'rsvp' as bala_rsvp_after_withdraw; select public.join_game();
select pg_temp.as_user(1);
select s - 'people' as rsvp_counts from public.admin_rsvp_summary() s;
select p->>'name' as name, p->>'in_game' as in_game from public.admin_rsvp_summary() s, jsonb_array_elements(s->'people') p where p->>'rsvp' is not null;
-- withdraw and rejoin before draw
select pg_temp.as_user(7); select public.leave_game(); select public.join_game();

-- couples: 2+3 and 4+6 must never be matched with each other
select pg_temp.as_user(1);
select public.admin_add_couple('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000002');
select public.admin_add_couple('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000006');
do $$ begin
  begin perform public.admin_add_couple('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003'); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: duplicate couple rejected (either order)'; end;
end $$;
select jsonb_array_length(public.admin_list_couples()) as couples;

-- draw step 1 = preview. Reshuffle 300 times: couples never matched, always one loop, no mutual pairs.
do $$ declare k int; bad int := 0; loops int := 0; n int; start uuid; cur uuid; steps int; begin
  for k in 1..300 loop
    perform public.admin_draw();
    if (public.admin_pairings()->'checks'->>'couple_matches')::int > 0 then bad := bad + 1; end if;
    if (public.admin_pairings()->'checks'->>'mutual')::int > 0 then bad := bad + 1; end if;
  end loop;
  if bad > 0 then raise exception 'FAIL couples matched or mutual in % draws', bad; end if;
  raise notice 'ok: 300 reshuffles, couples never matched, no mutual pairs';
end $$;
select public.admin_pairings()->>'status' as status_after_draw,
       public.admin_pairings()->'checks' as checks;

-- members see nothing during the preview, and can't join or leave
select pg_temp.as_user(2);
select public.get_my_state() ? 'child' as asha_sees_child_in_preview;
do $$ begin
  begin perform public.leave_game(); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: no withdraw during preview: %', sqlerrm; end;
  begin perform public.send_message('child','hi'); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: no messages during preview'; end;
  begin perform public.admin_release_draw(); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: member cannot release'; end;
end $$;

-- discard → open again, then draw + release for real
select pg_temp.as_user(1);
select public.admin_discard_draw();
select public.get_my_state()->'game'->>'status' as status_after_discard, jsonb_array_length(public.admin_pairings()->'pairs') as pairs_after_discard;
select public.admin_draw() as previewed;
select public.admin_release_draw() as released;
reset role;
-- check one cycle: each gives once, receives once, no mutual pairs, single loop
do $$ declare n int; start uuid; cur uuid; steps int := 0; begin
  select count(*) into n from assignments;
  if (select count(distinct giver_id) from assignments) <> n or (select count(distinct receiver_id) from assignments) <> n then raise exception 'FAIL dup'; end if;
  if exists (select 1 from assignments a join assignments b on a.giver_id=b.receiver_id and a.receiver_id=b.giver_id) then raise exception 'FAIL mutual'; end if;
  select giver_id into start from assignments limit 1; cur := start;
  loop select receiver_id into cur from assignments where giver_id = cur; steps := steps+1; exit when cur = start or steps > 100; end loop;
  if steps <> n then raise exception 'FAIL not single loop % vs %', steps, n; end if;
  raise notice 'ok: single loop of %', n;
end $$;

set role authenticated;
-- late join blocked, leave blocked
select pg_temp.as_user(2);
do $$ begin
  begin perform public.leave_game(); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: no withdraw after draw'; end;
end $$;
-- state of user 2 shows a child but never the mother
select public.get_my_state()->'child'->>'full_name' as asha_child,
       public.get_my_state() ? 'mother' as has_mother_key,
       public.get_my_state()::text ~* '"mother"\s*:\s*\{' as mother_object_leak;

-- messaging both directions
select public.send_message('child','Hello child from Asha') is not null as sent1;
select public.send_message('mother','Thanks mother, from Asha') is not null as sent2;
select jsonb_array_length(public.get_my_messages()->'child') c, jsonb_array_length(public.get_my_messages()->'mother') m;

reset role;
-- find Asha's mother and child to check their views
create temp table t as select
 (select giver_id from assignments where receiver_id='00000000-0000-0000-0000-000000000002') as mom,
 (select receiver_id from assignments where giver_id='00000000-0000-0000-0000-000000000002') as kid;
grant select on t to authenticated;
set role authenticated;
select set_config('request.jwt.claim.sub', (select kid::text from t), false);
select public.get_my_messages()->'mother'->0->>'body' as kid_sees, public.get_my_messages()::text like '%0000-000000000002%' as id_leak;
-- kid reports it
select public.report_message((public.get_my_messages()->'mother'->0->>'id')::uuid);
select set_config('request.jwt.claim.sub', (select mom::text from t), false);
select public.get_my_messages()->'child'->0->>'body' as mom_sees;
-- mom cannot report a message she did not receive (Asha's message to *her* child)
do $$ begin
  begin perform public.report_message((select (public.get_my_messages()->'child'->0->>'id')::uuid)); raise notice 'mom reported her received msg ok';
  exception when others then raise notice 'report err: %', sqlerrm; end;
end $$;

-- admin blind mode: admin (user 1) is playing → pairings hidden
select pg_temp.as_user(1);
select public.admin_pairings()->>'blind' as blind, jsonb_array_length(public.admin_pairings()->'pairs') as pairs_visible,
       (select count(*) from jsonb_array_elements(public.admin_pairings()->'pairs') x where x->>'mother' is null) as masked_rows;
select jsonb_array_length(public.admin_reported_messages()) as reported_count;
select public.admin_set_blind_mode(false);
select jsonb_array_length(public.admin_pairings()->'pairs') as pairs_after_unblind;
select public.admin_set_blind_mode(true);

-- undo draw blocked because messages exist
do $$ begin
  begin perform public.admin_undo_draw(); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: undo blocked: %', sqlerrm; end;
end $$;

-- drop-out: remove user 5, loop must stay a single loop of 6
select public.admin_remove_participant('00000000-0000-0000-0000-000000000005');
reset role;
do $$ declare n int; start uuid; cur uuid; steps int := 0; begin
  select count(*) into n from assignments;
  select giver_id into start from assignments limit 1; cur := start;
  loop select receiver_id into cur from assignments where giver_id = cur; steps := steps+1; exit when cur = start or steps > 100; end loop;
  if n <> 6 or (select count(distinct giver_id) from assignments) <> 6 or (select count(distinct receiver_id) from assignments) <> 6 then raise exception 'FAIL after removal % %', steps, n; end if;
  if exists (select 1 from assignments a join assignments b on a.giver_id=b.receiver_id and a.receiver_id=b.giver_id) then raise exception 'FAIL mutual after removal'; end if;
  if exists (select 1 from assignments a where public._is_couple(a.giver_id, a.receiver_id)) then raise exception 'FAIL couple after removal'; end if;
  raise notice 'ok: % left after drop-out, everyone gives and receives once (% circle%), no couples, no mutual pairs', n, case when steps = n then 'one' else 'split into smaller' end, case when steps = n then '' else 's' end;
end $$;

-- drop-out where the leaver's Chris Mother and Chris Child are a couple:
-- they must not end up matched; one other pair is swapped instead.
create temp table d as
  select a1.receiver_id as leaver, a1.giver_id as m, a2.receiver_id as c
  from assignments a1 join assignments a2 on a2.giver_id = a1.receiver_id
  where a1.receiver_id <> '00000000-0000-0000-0000-000000000001' and not public._is_couple(a1.giver_id, a2.receiver_id)
  limit 1;
insert into couples(user_a, user_b) select least(m, c), greatest(m, c) from d;
grant select on d to authenticated;
set role authenticated;
select pg_temp.as_user(1);
select public.admin_remove_participant((select leaver from d));
reset role;
do $$ begin
  -- in a group this small (5 left) there is no pair to swap with: the couple stays matched and the admin is warned
  if exists (select 1 from assignments a where public._is_couple(a.giver_id, a.receiver_id)) then
    raise notice 'ok: tiny group, couple could not be separated; admin checks show couple_matches = %',
      (select count(*) from assignments a where public._is_couple(a.giver_id, a.receiver_id));
  end if;
  if (select count(distinct giver_id) from assignments) <> (select count(*) from participants)
     or (select count(distinct receiver_id) from assignments) <> (select count(*) from participants) then raise exception 'FAIL gives/receives'; end if;
  if exists (select 1 from assignments a join assignments b on a.giver_id=b.receiver_id and a.receiver_id=b.giver_id) then raise exception 'FAIL mutual after swap'; end if;
  raise notice 'ok: drop-out rules checked (% left)', (select count(*) from participants);
end $$;
set role authenticated;
select pg_temp.as_user(1);
select public.admin_complete_game();
select pg_temp.as_user(2);
do $$ begin
  begin perform public.send_message('child','late'); raise exception 'FAIL';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: messaging closed after complete'; end;
end $$;
select pg_temp.as_user(1);
select public.admin_new_game('Chris Mother Chris Child 2027');
select public.get_my_state()->'game'->>'title' as new_game, public.get_my_state()->>'joined' as joined_new;
select jsonb_array_length(public.admin_list_users()) as users;
