-- Stray 0.3: a name for the person, next to the name of the cat. Optional, and yours to change or empty.
--
-- It adds one table, one trigger and two functions in schema `stray`, and replaces the body of forget_me (003).
-- friends_overview stays as it is, so 0.1.0 and 0.2.0 apps keep working. It drops and deletes nothing.
-- Idempotent: run it as a whole, after 003, in the SQL editor. If 001 to 003 are ever run again, run this file
-- after them. Rollback at the end.
-- test/person.test.ts runs it on a local Postgres (PGlite) and checks the rules below.
--
-- What is stored: people, one short name per person who typed one. Who reads it: your friends, and somebody you
-- sent a request to, so they know who asks. Not people who asked you, and nobody on either side of a block.

-- ---------------------------------------------------------------- table

-- not a column of stray.pets: changing a friend code makes that row again
create table if not exists stray.people (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  person_name text not null check (char_length(person_name) between 1 and 24)
);
alter table stray.people enable row level security; -- no policies: functions only
revoke all on stray.people from public, anon, authenticated;

-- ---------------------------------------------------------------- your name

-- Saves your name and answers what is stored. An empty one deletes it, null only asks. Control characters go;
-- what else a name may hide is cleaned by the app that shows it, as for the names of cats.
create or replace function stray.set_person_name(p_name text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  clean text := trim(left(trim(regexp_replace(p_name, '[\u0001-\u001f\u007f-\u009f]', '', 'g')), 24));
begin
  if me is null then raise exception 'not signed in'; end if;
  -- not while a cat moves or is deleted: a name written after that would stay behind
  perform pg_advisory_xact_lock_shared(hashtextextended('stray.restore', 0));
  if clean = '' then
    delete from stray.people where user_id = me;
  elsif clean is not null and exists (select 1 from stray.pets where user_id = me) then
    insert into stray.people (user_id, person_name) values (me, clean)
    on conflict (user_id) do update set person_name = excluded.person_name;
  end if;
  return (select person_name from stray.people where user_id = me);
end;
$$;

-- ---------------------------------------------------------------- the friends list

-- friends_overview with the person's name, null where there is none or it is not for you.
create or replace function stray.friends_list()
returns table (
  id bigint, kind text, user_id uuid, pet_name text, appearance jsonb, level int, friend_code text, person_name text
)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.kind, o.user_id, o.pet_name, o.appearance, o.level, o.friend_code, n.person_name
  from stray.friends_overview() o
  left join stray.people n on n.user_id = o.user_id and o.kind in ('friend', 'incoming')
  order by o.pet_name;
$$;

-- ---------------------------------------------------------------- moving and deleting a cat

-- restore_cat gives the cat's row to another sign-in. The name goes along, in place of the one that was there.
create or replace function stray.person_moves()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from stray.people where user_id = new.user_id;
  update stray.people set user_id = new.user_id where user_id = old.user_id;
  return null;
end;
$$;
create or replace trigger person_moves after update of user_id on stray.pets
  for each row when (old.user_id is distinct from new.user_id) execute function stray.person_moves();

-- As in 003, plus the name.
create or replace function stray.forget_me()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stray.restore', 0));
  delete from stray.chat_messages where me in (sender, recipient);
  delete from stray.friendships
  where me in (requester, addressee) and not (status = 'blocked' and blocked_by <> me);
  delete from stray.cat_keys where user_id = me;
  delete from stray.cat_moves where user_id = me;
  delete from stray.chat_prefs where user_id = me;
  delete from stray.people where user_id = me;
  delete from stray.pets where user_id = me;
end;
$$;

revoke execute on function stray.person_moves() from public, anon, authenticated;
revoke execute on function stray.set_person_name(text) from public, anon;
revoke execute on function stray.friends_list() from public, anon;
revoke execute on function stray.forget_me() from public, anon;
grant execute on function stray.set_person_name(text) to authenticated;
grant execute on function stray.friends_list() to authenticated;
grant execute on function stray.forget_me() to authenticated;

-- PostgREST reads the list of functions again
notify pgrst, 'reload schema';

-- ================================================================ ROLLBACK (do not run with the above)
-- By hand. First put back forget_me: run its `create or replace function` statement from 003_change_code.sql.
-- Then:
--
-- begin;
--   drop trigger if exists person_moves on stray.pets;
--   drop function if exists stray.person_moves(), stray.friends_list(), stray.set_person_name(text);
--   drop table if exists stray.people;
-- commit;
