-- ⚠️  WIPES EVERY ACCOUNT AND ALL GAME DATA. For clearing test users before launch.
-- Keeps the game itself and its settings (name, dates, venue, budget, invitation text).
-- Run in Supabase → SQL Editor. It cannot be undone.

begin;
delete from public.messages;
delete from public.assignments;
delete from public.wishlist_items;
delete from public.participants;
delete from auth.users;            -- also deletes every profile
update public.games
   set status = 'open', drawn_at = null, completed_at = null
 where is_current;
commit;

-- Check: should show 0 users and the game back to 'open'
select (select count(*) from auth.users) as users_left,
       (select status from public.games where is_current) as game_status;
