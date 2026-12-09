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

-- draw
select pg_temp.as_user(1);
select public.admin_draw() as drawn;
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
select public.admin_pairings()->>'blind' as blind, jsonb_array_length(public.admin_pairings()->'pairs') as pairs_visible;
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
  if steps <> n or n <> 6 then raise exception 'FAIL after removal % %', steps, n; end if;
  raise notice 'ok: still single loop of % after drop-out', n;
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
