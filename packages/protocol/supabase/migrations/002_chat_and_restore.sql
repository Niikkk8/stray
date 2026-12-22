-- Stray 0.2: chat between friends, and getting your cat back after a reinstall or on another PC.
--
-- It adds tables, functions and two triggers in schema `stray`, and takes away one thing: the right to write
-- to stray.pets and stray.friendships directly, and to read the latter (see "a hole in 001"). It alters and drops no table, column,
-- function or policy of 001_friends.sql and deletes no existing row. 0.1.0 apps keep working: they only ever
-- called the functions.
-- Idempotent: run it as a whole, after 001, in the SQL editor. Rollback at the end.
-- test/sql.test.ts runs 001 and 002 on a local Postgres (PGlite) and checks every rule below.
--
-- What is stored, and for how long:
--   cat_keys       SHA-256 of a recovery key, one per cat. The key itself never reaches the database at rest.
--   cat_moves      user ids whose cat moved to another sign-in, so the old PC can say so.
--   chat_messages  a message, until the friend's app has picked it up; 7 days at most. Not encrypted
--                  beyond what the database does, so whoever runs the project can read a waiting message.
--   chat_log       when somebody sent a message (no text, no recipient), for one day: the rate limit.
--   chat_prefs     a row for people who switched chat off.
--   restore_log    when somebody tried a recovery key, for one day.
-- Old rows go the next time anyone uses chat or a key: there is no scheduled job.
--
-- Row level security is on for all of them with no policy and no grant: only the functions touch them.

-- ---------------------------------------------------------------- tables

create table if not exists stray.cat_keys (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  key_hash   text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now()
);

create table if not exists stray.cat_moves (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  moved_at timestamptz not null default now()
);

create table if not exists stray.restore_log (
  user_id uuid not null references auth.users (id) on delete cascade,
  at      timestamptz not null default now()
);
create index if not exists restore_log_user on stray.restore_log (user_id, at);

create table if not exists stray.chat_prefs (
  user_id uuid primary key references auth.users (id) on delete cascade,
  enabled boolean not null
);

create table if not exists stray.chat_messages (
  id         bigint generated always as identity primary key,
  sender     uuid not null references auth.users (id) on delete cascade,
  recipient  uuid not null references auth.users (id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 200),
  -- the sign this message answers; the same list as src/whitelists.ts
  about      text check (about = any (array['break','lunch','water','ping','call','gg','heart','bed'])),
  created_at timestamptz not null default now(),
  check (sender <> recipient)
);
create index if not exists chat_messages_recipient on stray.chat_messages (recipient, id);
create index if not exists chat_messages_sender on stray.chat_messages (sender, recipient);
create index if not exists chat_messages_age on stray.chat_messages (created_at);

create table if not exists stray.chat_log (
  sender uuid not null references auth.users (id) on delete cascade,
  at     timestamptz not null default now()
);
create index if not exists chat_log_sender on stray.chat_log (sender, at);

alter table stray.cat_keys enable row level security;
alter table stray.cat_moves enable row level security;
alter table stray.restore_log enable row level security;
alter table stray.chat_prefs enable row level security;
alter table stray.chat_messages enable row level security;
alter table stray.chat_log enable row level security;
revoke all on stray.cat_keys, stray.cat_moves, stray.restore_log, stray.chat_prefs, stray.chat_messages,
  stray.chat_log from public, anon, authenticated;

-- ---------------------------------------------------------------- a hole in 001

-- 001 let a signed-in user update a request addressed to them, and did not check that `requester` stayed the
-- same: with two accounts, someone could turn a request from the one into an accepted friendship with anybody
-- whose user id they had seen. Reading the table also told a blocked person who had blocked them, which
-- friends_overview() hides. Everything goes through the functions, so nobody needs these grants.
-- 001 hands them out again: if it is ever run again, run this file after it.
revoke select, insert, update, delete on stray.friendships from authenticated;
revoke insert, update on stray.pets from authenticated;

-- ---------------------------------------------------------------- chat

-- Sends one message. Answers { status } with, on success, { id }:
-- sent | bad (empty, too long, hidden characters) | not_friend (also when they blocked you) |
-- off (they switched chat off) | limit (10 a minute, 200 a day) | full (50 waiting for that friend)
create or replace function stray.send_chat(p_to uuid, p_body text, p_about text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  new_id bigint;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_body is null or char_length(p_body) not between 1 and 200 or btrim(p_body) <> p_body
     -- control, zero-width and direction characters, as in src/chat.ts
     or p_body ~ '[\u0001-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]'
     or (p_about is not null
         and p_about <> all (array['break','lunch','water','ping','call','gg','heart','bed'])) then
    return jsonb_build_object('status', 'bad');
  end if;
  if p_to is null or p_to = me or not stray.are_friends(me, p_to) then
    return jsonb_build_object('status', 'not_friend');
  end if;
  if not coalesce((select enabled from stray.chat_prefs where user_id = p_to), true) then
    return jsonb_build_object('status', 'off');
  end if;

  -- one at a time per sender, so parallel calls cannot slip past the counts
  perform pg_advisory_xact_lock(hashtextextended('stray.chat:' || me::text, 0));
  delete from stray.chat_log where at < now() - interval '1 day';
  delete from stray.chat_messages where created_at < now() - interval '7 days';
  if (select count(*) from stray.chat_log where sender = me and at > now() - interval '1 minute') >= 10
     or (select count(*) from stray.chat_log where sender = me) >= 200 then
    return jsonb_build_object('status', 'limit');
  end if;
  if (select count(*) from stray.chat_messages where sender = me and recipient = p_to) >= 50 then
    return jsonb_build_object('status', 'full');
  end if;
  insert into stray.chat_log (sender) values (me);
  insert into stray.chat_messages (sender, recipient, body, about)
  values (me, p_to, p_body, p_about) returning id into new_id;
  return jsonb_build_object('status', 'sent', 'id', new_id);
end;
$$;

-- What waits for you (oldest 100, from people who are still friends), and which of yours still wait.
create or replace function stray.chat_sync()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  delete from stray.chat_messages where created_at < now() - interval '7 days';
  return jsonb_build_object(
    'messages', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'from', m.sender, 'text', m.body, 'about', m.about,
               'at', floor(extract(epoch from m.created_at) * 1000)::bigint) order by m.id)
      from (select * from stray.chat_messages c
            where c.recipient = me and stray.are_friends(me, c.sender)
            order by c.id limit 100) m), '[]'::jsonb),
    'waiting', coalesce((
      select jsonb_agg(m.id order by m.id) from stray.chat_messages m where m.sender = me), '[]'::jsonb));
end;
$$;

-- Your app has these: delete them here. Only messages to you.
create or replace function stray.ack_chat(p_ids bigint[])
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 200 then raise exception 'too many'; end if;
  delete from stray.chat_messages where recipient = auth.uid() and id = any (p_ids);
end;
$$;

-- Off: friends are told so when they write, and nothing is kept for you. What already waited is deleted.
create or replace function stray.set_chat(p_on boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  if coalesce(p_on, true) then
    delete from stray.chat_prefs where user_id = me;
  else
    insert into stray.chat_prefs (user_id, enabled) values (me, false)
    on conflict (user_id) do update set enabled = false;
    delete from stray.chat_messages where recipient = me;
  end if;
end;
$$;

-- Unfriended or blocked: whatever still waits between the two goes.
create or replace function stray.friendship_ended()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or new.status = 'blocked' then
    delete from stray.chat_messages
    where (sender = old.requester and recipient = old.addressee)
       or (sender = old.addressee and recipient = old.requester);
  end if;
  return null;
end;
$$;
drop trigger if exists friendship_ended on stray.friendships;
create trigger friendship_ended
  after delete or update of status on stray.friendships
  for each row execute function stray.friendship_ended();

-- ---------------------------------------------------------------- your cat, back

-- home (your cat is here) | moved (it went to another sign-in) | none
create or replace function stray.cat_state()
returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when exists (select 1 from stray.pets where user_id = auth.uid()) then 'home'
    when exists (select 1 from stray.cat_moves where user_id = auth.uid()) then 'moved'
    else 'none'
  end;
$$;

-- A sign-in whose cat moved away does not quietly get a second cat, for example when its name is changed there
-- before that app has noticed. Starting over is a new sign-in.
create or replace function stray.no_second_cat()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from stray.cat_moves where user_id = new.user_id) then
    raise exception 'moved';
  end if;
  return new;
end;
$$;
drop trigger if exists no_second_cat on stray.pets;
create trigger no_second_cat
  before insert on stray.pets
  for each row execute function stray.no_second_cat();

-- Stores the hash of your recovery key, replacing the one before (which stops working).
create or replace function stray.set_recovery_key(p_hash text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from stray.pets where user_id = me) then raise exception 'no cat'; end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'bad hash'; end if;
  insert into stray.cat_keys (user_id, key_hash) values (me, p_hash)
  on conflict (user_id) do update set key_hash = excluded.key_hash, updated_at = now();
end;
$$;

-- Moves the cat that belongs to this key to whoever is asking: friend code, name, look, friends, blocks
-- and waiting messages. The sign-in that had it is left without a cat. The key is the only proof there is:
-- a friend code or a user id gets nobody anything. Friends made by the cat it replaces are kept.
-- Answers { status: ok | not_found | limit } with, on success, { code, name, appearance }.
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

-- "Delete all my data": your cat, code, key, friendships and messages. A block someone else put on you stays.
create or replace function stray.forget_me()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  delete from stray.chat_messages where me in (sender, recipient);
  delete from stray.friendships
  where me in (requester, addressee) and not (status = 'blocked' and blocked_by <> me);
  delete from stray.cat_keys where user_id = me;
  delete from stray.cat_moves where user_id = me;
  delete from stray.chat_prefs where user_id = me;
  delete from stray.pets where user_id = me;
end;
$$;

revoke execute on function stray.send_chat(uuid, text, text) from public, anon;
revoke execute on function stray.chat_sync() from public, anon;
revoke execute on function stray.ack_chat(bigint[]) from public, anon;
revoke execute on function stray.set_chat(boolean) from public, anon;
revoke execute on function stray.friendship_ended() from public, anon, authenticated;
revoke execute on function stray.no_second_cat() from public, anon, authenticated;
revoke execute on function stray.cat_state() from public, anon;
revoke execute on function stray.set_recovery_key(text) from public, anon;
revoke execute on function stray.restore_cat(text) from public, anon;
revoke execute on function stray.forget_me() from public, anon;
grant execute on function stray.send_chat(uuid, text, text) to authenticated;
grant execute on function stray.chat_sync() to authenticated;
grant execute on function stray.ack_chat(bigint[]) to authenticated;
grant execute on function stray.set_chat(boolean) to authenticated;
grant execute on function stray.cat_state() to authenticated;
grant execute on function stray.set_recovery_key(text) to authenticated;
grant execute on function stray.restore_cat(text) to authenticated;
grant execute on function stray.forget_me() to authenticated;

-- PostgREST reads the list of functions again
notify pgrst, 'reload schema';

-- ================================================================ ROLLBACK (do not run with the above)
-- Removes what this file added, with any message still waiting. The direct table grants stay revoked: they were a hole.
-- By hand:
--
-- begin;
--   drop trigger if exists friendship_ended on stray.friendships;
--   drop trigger if exists no_second_cat on stray.pets;
--   drop function if exists stray.friendship_ended(), stray.no_second_cat(), stray.send_chat(uuid, text, text), stray.chat_sync(),
--     stray.ack_chat(bigint[]), stray.set_chat(boolean), stray.cat_state(), stray.set_recovery_key(text),
--     stray.restore_cat(text), stray.forget_me();
--   drop table if exists stray.chat_messages, stray.chat_log, stray.chat_prefs, stray.restore_log,
--     stray.cat_moves, stray.cat_keys;
-- commit;
