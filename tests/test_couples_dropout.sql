\set ON_ERROR_STOP 1
-- Realistic group: 20 participants with 4 couples. 40 rounds of: draw → release →
-- force a drop-out whose Chris Mother and Chris Child are a couple → check → reset.
update public.games set opt_in_closes_at = now() + interval '7 days' where is_current;
insert into auth.users(id, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-0000000001' || lpad(i::text, 2, '0'))::uuid, 'u'||i||'@x.com',
       jsonb_build_object('full_name', 'Member '||i)
from generate_series(1, 20) i;
update public.profiles set is_admin = true where email = 'u1@x.com';
insert into public.participants(game_id, user_id) select g.id, p.id from public.games g, public.profiles p where g.is_current;
insert into public.couples(user_a, user_b)
select least(a, b), greatest(a, b) from (values
  ('00000000-0000-0000-0000-000000000102'::uuid, '00000000-0000-0000-0000-000000000103'::uuid),
  ('00000000-0000-0000-0000-000000000104', '00000000-0000-0000-0000-000000000105'),
  ('00000000-0000-0000-0000-000000000106', '00000000-0000-0000-0000-000000000107'),
  ('00000000-0000-0000-0000-000000000108', '00000000-0000-0000-0000-000000000109')) v(a, b);

do $$
declare r int; L uuid; m uuid; c uuid; fixed int := 0; swapped int;
begin
  for r in 1..40 loop
    perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000101', true);
    perform public.admin_draw(); perform public.admin_release_draw();
    select a1.receiver_id, a1.giver_id, a2.receiver_id into L, m, c
      from assignments a1 join assignments a2 on a2.giver_id = a1.receiver_id
      where a1.receiver_id <> '00000000-0000-0000-0000-000000000101' and not public._is_couple(a1.giver_id, a2.receiver_id)
      order by random() limit 1;
    insert into couples(user_a, user_b) values (least(m, c), greatest(m, c));
    perform public.admin_remove_participant(L);
    if exists (select 1 from assignments a where public._is_couple(a.giver_id, a.receiver_id)) then raise exception 'FAIL round %: couple matched', r; end if;
    if exists (select 1 from assignments a join assignments b on a.giver_id = b.receiver_id and a.receiver_id = b.giver_id) then raise exception 'FAIL round %: mutual', r; end if;
    if (select count(distinct receiver_id) from assignments) <> 19 or (select count(distinct giver_id) from assignments) <> 19 then raise exception 'FAIL round %: counts', r; end if;
    fixed := fixed + 1;
    -- reset for next round
    delete from couples where user_a = least(m, c) and user_b = greatest(m, c);
    perform public.admin_undo_draw();
    insert into participants(game_id, user_id) select id, L from games where is_current;
  end loop;
  raise notice 'ok: 40/40 drop-outs in a group of 20 kept couples apart, no mutual pairs, everyone still gives and receives once';
end $$;
