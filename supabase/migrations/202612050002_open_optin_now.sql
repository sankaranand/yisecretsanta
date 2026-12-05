-- Open participation immediately. The manual draw remains the participation cutoff.
create or replace function public.set_participation(wants_in boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare game_status text;
begin
  if auth.uid() is null then raise exception 'Sign in to join the draw.'; end if;
  select status into game_status from public.game_settings where id = 1 for update;
  if game_status <> 'registration' then raise exception 'The draw has started. Participation is locked.'; end if;
  if wants_in then
    insert into public.participants(user_id) values(auth.uid()) on conflict (user_id) do nothing;
  else
    delete from public.participants where user_id = auth.uid();
    delete from public.wishlists where owner_id = auth.uid();
  end if;
end;
$$;
