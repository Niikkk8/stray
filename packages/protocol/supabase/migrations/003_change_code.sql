-- Stray 0.3: change your friend code, and a lockout for wrong friend codes.
--
-- It adds one table and one function in schema `stray`, one nullable column on stray.friendships, and replaces
-- the bodies of four functions: send_friend_request (the lockout) and friends_overview (what a blocker sees) of
-- 001, restore_cat (the same rules when a cat moves) and forget_me (a lock) of 002. Same arguments, same answers, so 0.1.0 and 0.2.0 apps keep working. It drops and deletes nothing.
-- Idempotent: run it as a whole, after 002, in the SQL editor. If 001 is ever run again, run 002 and this file
-- after it: they put their own versions back. Rollback at the end.
-- test/code.test.ts runs it on a local Postgres (PGlite) and checks the rules below.
--
-- What is stored: code_log, when somebody changed their code or typed a wrong one. Never which code. Rows
-- older than a day go the next time anyone adds a friend by code or changes theirs: there is no scheduled job.

-- ---------------------------------------------------------------- tables

create table if not exists stray.code_log (
  id      bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  what    text not null check (what in ('wrong', 'change')),
  at      timestamptz not null default now()
);
create index if not exists code_log_user on stray.code_log (user_id, what, at);
create index if not exists code_log_age on stray.code_log (at);
alter table stray.code_log enable row level security;
revoke all on stray.code_log from public, anon, authenticated;

-- The code the blocker knew. Set when the blocked person changes theirs: otherwise blocking somebody would be a
-- way to follow their new code for ever.
alter table stray.friendships add column if not exists blocked_code text;

-- ---------------------------------------------------------------- helpers

-- Rows somebody else is deleting right now are left to them, so two callers never wait for each other.
create or replace function stray.purge_code_log()
returns void
language sql volatile security definer set search_path = ''
as $$
  delete from stray.code_log where id in (
    select id from stray.code_log where at < now() - interval '1 day' for update skip locked);
$$;

-- ---------------------------------------------------------------- your code

-- A new friend code for your cat; the old one leads nowhere from then on. Friends, blocks and your key stay.
-- Requests you have not answered go: whoever sent one would read the new code in their own list.
-- Answers { status: ok | limit (3 a day) | no_cat } with, on success, { code }.
create or replace function stray.change_friend_code()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  pet stray.pets;
  code text;
begin
  if me is null then raise exception 'not signed in'; end if;
  -- not while a cat moves or is deleted: those lock friendships before cats, this the other way round
  perform pg_advisory_xact_lock_shared(hashtextextended('stray.restore', 0));
  perform pg_advisory_xact_lock(hashtextextended('stray.code:' || me::text, 0));
  perform stray.purge_code_log();
  if (select count(*) from stray.code_log
      where user_id = me and what = 'change' and at > now() - interval '1 day') >= 3 then
    return jsonb_build_object('status', 'limit');
  end if;

  -- upsert_my_pet gives a code to a cat that has none, so the row is made again. Deleting it first also waits
  -- for a request to the old code that is on its way (send_friend_request holds the row).
  delete from stray.pets where user_id = me returning * into pet;
  if not found then return jsonb_build_object('status', 'no_cat'); end if;
  loop
    code := stray.upsert_my_pet(pet.pet_name, pet.appearance, pet.level);
    exit when code <> pet.friend_code;
    delete from stray.pets where user_id = me;
  end loop;

  delete from stray.friendships where addressee = me and status = 'pending';
  update stray.friendships set blocked_code = coalesce(blocked_code, pet.friend_code)
  where me in (requester, addressee) and status = 'blocked' and blocked_by <> me;
  insert into stray.code_log (user_id, what) values (me, 'change');
  return jsonb_build_object('status', 'ok', 'code', code);
end;
$$;

-- As in 001, plus: 10 wrong codes in an hour and nothing is looked up for you any more until the first of them
-- is an hour old. A right code gets the same answer then. A code of somebody who blocked you counts as wrong,
-- like it reads: otherwise the count would tell. Answers: sent | accepted | already | not_found | self |
-- limit (also the 20 requests a day of 001)
create or replace function stray.send_friend_request(p_code text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  other uuid;
  f stray.friendships;
begin
  if me is null then raise exception 'not signed in'; end if;
  -- one at a time per person, so parallel calls cannot slip past the count
  -- not while a cat moves or is deleted: those lock friendships before cats, this the other way round
  perform pg_advisory_xact_lock_shared(hashtextextended('stray.restore', 0));
  perform pg_advisory_xact_lock(hashtextextended('stray.code:' || me::text, 0));
  perform stray.purge_code_log();
  if (select count(*) from stray.code_log
      where user_id = me and what = 'wrong' and at > now() - interval '1 hour') >= 10 then
    return 'limit';
  end if;

  -- for share: the code cannot be changed between here and the insert
  select user_id into other from stray.pets
  where friend_code = lower(regexp_replace(trim(p_code), '[\s_-]+', '-', 'g')) for share;
  if other = me then return 'self'; end if;
  if other is not null then
    select * into f from stray.friendships
    where least(requester, addressee) = least(me, other)
      and greatest(requester, addressee) = greatest(me, other);
  end if;
  if other is null or f.status = 'blocked' then
    insert into stray.code_log (user_id, what) values (me, 'wrong');
    return 'not_found';
  end if;
  if f.status = 'accepted' then return 'already'; end if;
  if f.requester = other then
    -- still pending: they may have blocked you a moment ago
    update stray.friendships set status = 'accepted' where id = f.id and status = 'pending';
    return case when found then 'accepted' else 'not_found' end;
  end if;
  if f.requester = me then return 'already'; end if;

  begin
    insert into stray.friendships (requester, addressee) values (me, other);
  exception when sqlstate 'P0001' then
    return 'limit';
  end;
  return 'sent';
end;
$$;

-- As in 001, except that a blocked person's code is the one you knew.
create or replace function stray.friends_overview()
returns table (
  id bigint, kind text, user_id uuid, pet_name text, appearance jsonb, level int, friend_code text
)
language sql stable security definer set search_path = ''
as $$
  select f.id,
         case
           when f.status = 'accepted' then 'friend'
           when f.status = 'blocked' then 'blocked'
           when f.addressee = auth.uid() then 'incoming'
           else 'outgoing'
         end,
         p.user_id, p.pet_name, p.appearance, p.level,
         case when f.status = 'blocked' then coalesce(f.blocked_code, p.friend_code) else p.friend_code end
  from stray.friendships f
  join stray.pets p
    on p.user_id = case when f.requester = auth.uid() then f.addressee else f.requester end
  where auth.uid() in (f.requester, f.addressee)
    and (f.status <> 'blocked' or f.blocked_by = auth.uid())
  order by p.pet_name;
$$;

-- ---------------------------------------------------------------- moving and deleting a cat

-- As in 002, plus what comes first after `if old <> me`.
create or replace function stray.restore_cat(p_key text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  old uuid;
  pet stray.pets;
  twice record;
  gone uuid;
  stays uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stray.restore', 0));
  delete from stray.restore_log where at < now() - interval '1 day';
  if (select count(*) from stray.restore_log where user_id = me and at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('status', 'limit');
  end if;
  insert into stray.restore_log (user_id) values (me);

  select user_id into old from stray.cat_keys
  where key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex');
  if old is null then return jsonb_build_object('status', 'not_found'); end if;

  if old <> me then
    -- the cat that was here goes and another code takes its place: as in change_friend_code, nobody who asked
    -- it or blocked it reads the new code
    delete from stray.friendships where addressee = me and status = 'pending';
    update stray.friendships set blocked_code = coalesce(blocked_code,
      (select friend_code from stray.pets where user_id = me))
    where me in (requester, addressee) and status = 'blocked' and blocked_by <> me;
    delete from stray.friendships
    where least(requester, addressee) = least(me, old) and greatest(requester, addressee) = greatest(me, old);
    -- someone both cats know: one row can stay. Their block on either cat comes first, then a block by
    -- either cat, then a friendship, then a request; on a tie the restored cat's row.
    for twice in
      select case when o.requester = old then o.addressee else o.requester end as other,
             o.id as old_id, n.id as my_id,
             (case when o.status = 'blocked' and o.blocked_by <> old then 3 when o.status = 'blocked' then 2
                   when o.status = 'accepted' then 1 else 0 end)
             >= (case when n.status = 'blocked' and n.blocked_by <> me then 3 when n.status = 'blocked' then 2
                      when n.status = 'accepted' then 1 else 0 end) as keep_old
      from stray.friendships o join stray.friendships n
        on old in (o.requester, o.addressee) and me in (n.requester, n.addressee)
       and (case when o.requester = old then o.addressee else o.requester end)
         = (case when n.requester = me then n.addressee else n.requester end)
    loop
      gone := case when twice.keep_old then me else old end;
      stays := case when twice.keep_old then old else me end;
      -- still friends: what waits goes along, before the trigger on the deleted row takes it
      if exists (select 1 from stray.friendships
                 where id = case when twice.keep_old then twice.old_id else twice.my_id end
                   and status = 'accepted') then
        update stray.chat_messages set sender = stays where sender = gone and recipient = twice.other;
        update stray.chat_messages set recipient = stays where recipient = gone and sender = twice.other;
      end if;
      delete from stray.friendships where id = case when twice.keep_old then twice.my_id else twice.old_id end;
    end loop;
    update stray.friendships set
      requester  = case when requester = old then me else requester end,
      addressee  = case when addressee = old then me else addressee end,
      blocked_by = case when blocked_by = old then me else blocked_by end
    where old in (requester, addressee);

    update stray.friend_request_log set requester = me where requester = old;
    update stray.chat_log set sender = me where sender = old;
    update stray.chat_messages set
      sender    = case when sender = old then me else sender end,
      recipient = case when recipient = old then me else recipient end
    where old in (sender, recipient);
    delete from stray.chat_prefs where user_id = me;
    update stray.chat_prefs set user_id = me where user_id = old;

    delete from stray.pets where user_id = me;
    update stray.pets set user_id = me where user_id = old;
    delete from stray.cat_keys where user_id = me;
    update stray.cat_keys set user_id = me where user_id = old;
    delete from stray.cat_moves where user_id = me;
    insert into stray.cat_moves (user_id) values (old)
    on conflict (user_id) do update set moved_at = now();
  end if;

  select * into pet from stray.pets where user_id = me;
  return jsonb_build_object('status', 'ok', 'code', pet.friend_code, 'name', pet.pet_name,
    'appearance', pet.appearance);
end;
$$;

-- As in 002, plus the lock.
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
  delete from stray.pets where user_id = me;
end;
$$;

revoke execute on function stray.purge_code_log() from public, anon, authenticated;
revoke execute on function stray.change_friend_code() from public, anon;
revoke execute on function stray.send_friend_request(text) from public, anon;
revoke execute on function stray.friends_overview() from public, anon;
revoke execute on function stray.restore_cat(text) from public, anon;
revoke execute on function stray.forget_me() from public, anon;
grant execute on function stray.change_friend_code() to authenticated;
grant execute on function stray.send_friend_request(text) to authenticated;
grant execute on function stray.friends_overview() to authenticated;
grant execute on function stray.restore_cat(text) to authenticated;
grant execute on function stray.forget_me() to authenticated;

-- PostgREST reads the list of functions again
notify pgrst, 'reload schema';

-- ================================================================ ROLLBACK (do not run with the above)
-- By hand, in this order. First put back the four functions: run the `create or replace function`
-- statements of send_friend_request and friends_overview from 001_friends.sql and of restore_cat and forget_me
-- from 002_chat_and_restore.sql, nothing else from them. Then:
--
-- begin;
--   drop function if exists stray.change_friend_code(), stray.purge_code_log();
--   drop table if exists stray.code_log;
--   alter table stray.friendships drop column if exists blocked_code;
-- commit;
-- Codes that were changed stay changed.
