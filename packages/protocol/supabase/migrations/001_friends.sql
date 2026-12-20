-- DRAFT, NOT APPLIED. It has not been run against any database; apply it by hand to a scratch project
-- first and test the row level security and the Realtime policies before relying on them.
--
-- Stray friends, adapted from AgentPet's 001_friends.sql (MIT, github.com/hsanjebri/agentpet, see NOTICE).
-- Differences: `appearance jsonb` replaces `skin`, checked for shape; the friend code is two words and
-- two digits (otter-comet-42) instead of a name and 4 characters; everything lives in its own schema.
-- What is stored: per user the cat name, its look (whitelisted ids), level and a friend code, plus who is
-- friends with whom. Anonymous sign-in only. The app only ever has the anon key.
--
-- ISOLATION: the design is meant to share a Supabase project with other apps, so
--   * every table, function, index, trigger, policy and grant is in schema `stray`;
--   * nothing is created, altered or dropped in `public` or `auth`;
--   * the only objects outside `stray` are two policies on `realtime.messages` (a table shared by every
--     app on the project), both named `stray_...` and limited to topics that start with `pet:`, so they
--     grant nothing for any other topic;
--   * foreign keys point at auth.users(id) with on delete cascade, which only adds a dependency from our
--     tables;
--   * no realtime publication entries are needed: Stray uses Broadcast and Presence only, not Postgres
--     Changes. Do not add stray tables to supabase_realtime;
--   * the file is idempotent: schema, table and index "if not exists", functions "create or replace",
--     policies and trigger dropped by name then recreated. Run it as a whole, once, in the SQL editor.
--
-- DASHBOARD SETTINGS (not in this file; each affects the whole project):
--   1. Authentication > Sign In / Providers > enable "Allow anonymous sign-ins". Anyone can then get an
--      `authenticated` JWT with no email, so any other table or function on the project must keep its own
--      grants tight. The per-IP limit for anonymous sign-ins is 30 an hour (changeable); turn on CAPTCHA
--      if abused. Anonymous users are rows in auth.users and count toward the database size.
--   2. Project Settings > API > "Exposed schemas": add `stray`. Needed only if the client calls stray
--      tables or functions through supabase-js (.schema('stray')). Grants are below.
--   3. Realtime > Settings: turn off "Allow public access" so channels must be private. The client must
--      join with config { private: true }. The policies on realtime.messages are in the realtime section.
--   4. Free-plan limits are per project: database 500 MB, Realtime 200 concurrent connections and 100
--      messages a second, 256 KB broadcast payload. Free projects pause after about a week of low activity.
--
-- ROLLBACK: see the marked section at the end of this file. It removes only the `stray` schema and the
-- two stray_ policies on realtime.messages.
--
-- Supabase documentation this draft was written against (read 18 Dec 2026):
--   anonymous sign-ins:                 https://supabase.com/docs/guides/auth/auth-anonymous
--   exposed schemas and custom grants:  https://supabase.com/docs/guides/api/using-custom-schemas
--   private channels and policies:      https://supabase.com/docs/guides/realtime/authorization
--   Realtime limits:                    https://supabase.com/docs/guides/realtime/limits
--   Not confirmed by those pages: whether "Exposed schemas" is project-wide (assumed yes), and that no
--   extra role step is needed.

create schema if not exists stray;

-- Only the roles the app uses may see the schema. anon (not signed in) gets nothing.
revoke all on schema stray from public, anon;
grant usage on schema stray to authenticated;

-- ---------------------------------------------------------------- appearance shape
-- Keep these lists identical to src/whitelists.ts (a test compares them).

create or replace function stray.valid_appearance(a jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(
    jsonb_typeof(a) = 'object'
    and (select count(*) from jsonb_object_keys(a)) = 4
    and (a->>'coat')      = any (array['ginger','black','cream','grey','cocoa','lilac'])
    and (a->>'pattern')   = any (array['plain','tabby','tuxedo','calico','spots'])
    and (a->>'eyes')      = any (array['green','amber','blue','copper','yellow'])
    and (a->>'accessory') = any (array['none','bandana','scarf','bell','bow','crown','glasses']),
    false);
$$;

-- ---------------------------------------------------------------- tables

create table if not exists stray.pets (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  -- two words from the curated list and two digits, lower case: otter-comet-42 (about 1e8 codes)
  friend_code text not null unique check (friend_code ~ '^[a-z]{3,7}-[a-z]{3,7}-[0-9]{2}$'),
  pet_name    text not null check (char_length(pet_name) between 1 and 24),
  appearance  jsonb not null check (stray.valid_appearance(appearance)),
  level       int  not null default 1 check (level between 1 and 100000),
  updated_at  timestamptz not null default now()
);

create table if not exists stray.friendships (
  id         bigint generated always as identity primary key,
  requester  uuid not null references auth.users (id) on delete cascade,
  addressee  uuid not null references auth.users (id) on delete cascade,
  status     text not null default 'pending' check (status in ('pending', 'accepted', 'blocked')),
  blocked_by uuid references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  check (requester <> addressee)
);

-- one row per pair, whoever asked first
create unique index if not exists friendships_pair
  on stray.friendships (least(requester, addressee), greatest(requester, addressee));
create index if not exists friendships_addressee on stray.friendships (addressee);
create index if not exists friendships_requester on stray.friendships (requester);

-- every request ever sent (kept 2 days), so deleting requests cannot get around the daily limit
create table if not exists stray.friend_request_log (
  requester uuid not null references auth.users (id) on delete cascade,
  at        timestamptz not null default now()
);
create index if not exists friend_request_log_requester on stray.friend_request_log (requester, at);

alter table stray.pets enable row level security;
alter table stray.friendships enable row level security;
alter table stray.friend_request_log enable row level security; -- no policies: functions only

-- Row level security decides which rows; these grants only let the role reach the table at all.
-- friend_request_log gets no grant (only security definer functions write it).
revoke all on stray.pets, stray.friendships, stray.friend_request_log from public, anon, authenticated;
grant select, insert, update on stray.pets to authenticated;
grant select, insert, update, delete on stray.friendships to authenticated;

-- ---------------------------------------------------------------- helpers

create or replace function stray.are_friends(a uuid, b uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from stray.friendships f
    where f.status = 'accepted'
      and ((f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a))
  );
$$;

-- max 20 friend requests a day per user, however they are sent
create or replace function stray.friend_request_limit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from stray.friend_request_log where at < now() - interval '2 days';
  if (select count(*) from stray.friend_request_log
      where requester = new.requester and at > now() - interval '1 day') >= 20 then
    raise exception 'limit' using errcode = 'P0001', hint = 'max 20 friend requests a day';
  end if;
  insert into stray.friend_request_log (requester) values (new.requester);
  return new;
end;
$$;

drop trigger if exists friend_request_limit on stray.friendships;
create trigger friend_request_limit
  before insert on stray.friendships
  for each row execute function stray.friend_request_limit();

-- ---------------------------------------------------------------- row level security

-- pets: your own row (read/write), and accepted friends' rows (read)
drop policy if exists "own pet or friends' pets" on stray.pets;
create policy "own pet or friends' pets" on stray.pets
  for select to authenticated
  using (user_id = (select auth.uid()) or stray.are_friends((select auth.uid()), user_id));

drop policy if exists "insert own pet" on stray.pets;
create policy "insert own pet" on stray.pets
  for insert to authenticated with check (user_id = (select auth.uid()));

drop policy if exists "update own pet" on stray.pets;
create policy "update own pet" on stray.pets
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- friendships: see the ones you are in
drop policy if exists "see own friendships" on stray.friendships;
create policy "see own friendships" on stray.friendships
  for select to authenticated
  using ((select auth.uid()) in (requester, addressee));

-- create requests (as yourself, pending)
drop policy if exists "send requests" on stray.friendships;
create policy "send requests" on stray.friendships
  for insert to authenticated
  with check (requester = (select auth.uid()) and status = 'pending' and blocked_by is null);

-- accept or block only requests addressed to you
drop policy if exists "answer requests to you" on stray.friendships;
create policy "answer requests to you" on stray.friendships
  for update to authenticated
  using (addressee = (select auth.uid()) and status = 'pending')
  with check (
    addressee = (select auth.uid())
    and (status = 'accepted' or (status = 'blocked' and blocked_by = (select auth.uid())))
  );

-- decline / cancel / remove; a block can only be lifted by whoever blocked
drop policy if exists "remove friendships" on stray.friendships;
create policy "remove friendships" on stray.friendships
  for delete to authenticated
  using (
    (status <> 'blocked' and (select auth.uid()) in (requester, addressee))
    or blocked_by = (select auth.uid())
  );

-- ---------------------------------------------------------------- functions the app calls

-- Creates or updates your pet row; returns your friend code (made once, kept forever).
create or replace function stray.upsert_my_pet(p_name text, p_appearance jsonb, p_level int)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  code text;
  -- the same list as packages/protocol/src/words.ts; a test fails if they differ
  words constant text[] := array[
    'able', 'above', 'acorn', 'acre', 'actor', 'adobe', 'agate', 'album', 'alder', 'alley',
    'almond', 'alpine', 'amber', 'amble', 'ample', 'anchor', 'anchovy', 'angel', 'ankle',
    'antler', 'apex', 'apple', 'apricot', 'april', 'apron', 'arch', 'arctic', 'aroma', 'arrow',
    'artist', 'ash', 'aspen', 'aster', 'atlas', 'attic', 'auburn', 'aurora', 'autumn',
    'avocado', 'azure', 'bacon', 'badge', 'badger', 'bagel', 'baker', 'balance', 'ballad',
    'ballet', 'bamboo', 'banana', 'banjo', 'banner', 'barley', 'barn', 'barrel', 'basil',
    'basin', 'basket', 'batch', 'beacon', 'beagle', 'beanie', 'beaver', 'beetle', 'begonia',
    'bench', 'berg', 'bike', 'bingo', 'biplane', 'birch', 'biscuit', 'bison', 'blanket',
    'blazer', 'blossom', 'blush', 'bobcat', 'bolt', 'bonbon', 'bonnet', 'bookend', 'boomer',
    'boost', 'boot', 'border', 'bottle', 'bounce', 'bran', 'branch', 'brave', 'bravo', 'breeze',
    'brick', 'bridge', 'bright', 'bristle', 'bronco', 'brook', 'broom', 'brush', 'bubbly',
    'bucket', 'buddy', 'buffalo', 'bumble', 'bumper', 'bundle', 'bungee', 'bunker', 'bunny',
    'burlap', 'burrow', 'cabaret', 'cabbage', 'cable', 'caboose', 'cactus', 'cadet', 'cairn',
    'cake', 'calico', 'camel', 'camper', 'canary', 'candle', 'candy', 'canoe', 'canvas',
    'canyon', 'cape', 'capsule', 'captain', 'caramel', 'cargo', 'carpet', 'cart', 'carton',
    'carve', 'cashew', 'castle', 'cattail', 'cavern', 'cedar', 'celery', 'cello', 'chair',
    'chalk', 'chapel', 'charm', 'cheddar', 'cheer', 'cheese', 'cheetah', 'cherry', 'chess',
    'chilly', 'chime', 'chimney', 'chirp', 'choco', 'chowder', 'cider', 'cinder', 'circle',
    'cistern', 'citrus', 'city', 'clam', 'clever', 'cliff', 'clipper', 'cloak', 'clock',
    'cloud', 'clove', 'clover', 'clue', 'coast', 'cobalt', 'cobbler', 'cobweb', 'coconut',
    'coffee', 'coin', 'comet', 'comfy', 'condor', 'cook', 'cookie', 'cool', 'copper', 'coral',
    'cornet', 'cosmic', 'cotton', 'cousin', 'cowbell', 'cradle', 'crane', 'crater', 'crayon',
    'cricket', 'crisp', 'crouton', 'crow', 'crown', 'cruise', 'crumb', 'crunchy', 'cube',
    'cuddle', 'cuddly', 'cupcake', 'curious', 'curly', 'curtain', 'cushion', 'custard',
    'cypress', 'dahlia', 'dainty', 'daisy', 'dandy', 'dapple', 'darling', 'dasher', 'dawn',
    'dazzle', 'deck', 'delight', 'delta', 'den', 'denim', 'dewdrop', 'diamond', 'dingo',
    'dingy', 'dinner', 'dipper', 'dish', 'ditch', 'dizzy', 'dock', 'dolphin', 'domino',
    'doodle', 'dory', 'dove', 'dragon', 'drift', 'drizzle', 'drum', 'dune', 'dusk', 'dusty',
    'dynamo', 'eager', 'eagle', 'earmuff', 'earth', 'earthy', 'easel', 'ebony', 'echo',
    'eclipse', 'eddy', 'elbow', 'elder', 'elf', 'elixir', 'elk', 'elm', 'ember', 'emerald',
    'encore', 'engine', 'equal', 'ermine', 'escape', 'essay', 'evening', 'exact', 'fable',
    'fabric', 'factory', 'fairy', 'falcon', 'fancy', 'fanfare', 'farm', 'feather', 'feisty',
    'fennel', 'fern', 'ferry', 'fiddle', 'fiddler', 'field', 'fiesta', 'fig', 'film', 'finch',
    'fire', 'flag', 'flake', 'flame', 'flannel', 'flash', 'flax', 'fleet', 'flicker', 'flint',
    'flip', 'flipper', 'flock', 'floppy', 'floral', 'floss', 'fluffy', 'flurry', 'flute',
    'foam', 'fog', 'folk', 'forest', 'forge', 'fort', 'fossil', 'fox', 'freckle', 'frog',
    'frolic', 'frond', 'frost', 'frosty', 'fudge', 'funky', 'fuzzy', 'gable', 'gadget', 'gala',
    'galaxy', 'gallop', 'garden', 'garlic', 'garnet', 'gazebo', 'gecko', 'gelato', 'gem',
    'genie', 'gentle', 'gerbil', 'giant', 'giddy', 'gift', 'ginger', 'gingham', 'glacier',
    'glad', 'glen', 'glider', 'glimmer', 'glisten', 'glitter', 'globe', 'gloss', 'glow', 'goat',
    'gobble', 'goblet', 'gondola', 'goose', 'gopher', 'gourd', 'grain', 'granite', 'gravel',
    'green', 'grid', 'grin', 'grove', 'guava', 'guide', 'guitar', 'gumbo', 'gumdrop', 'gummy',
    'guppy', 'gust', 'habit', 'haiku', 'halo', 'hamlet', 'hammer', 'hammock', 'hamster',
    'handy', 'happy', 'harvest', 'hatbox', 'hatch', 'hawk', 'hazel', 'hearth', 'heather',
    'hedge', 'helmet', 'herb', 'hero', 'heron', 'hexagon', 'hiker', 'hiking', 'hill', 'hilltop',
    'hive', 'hobby', 'hoedown', 'hollow', 'homey', 'honey', 'hoop', 'hoot', 'hop', 'horizon',
    'hotel', 'hug', 'humble', 'hummus', 'hurdle', 'hurrah', 'hush', 'husky', 'iceberg',
    'icicle', 'icing', 'icy', 'idea', 'igloo', 'indigo', 'inkwell', 'inlet', 'iris', 'iron',
    'island', 'ivory', 'ivy', 'jackal', 'jacket', 'jade', 'jaguar', 'jasmine', 'jazzy', 'jelly',
    'jester', 'jetty', 'jiffy', 'jigsaw', 'jingle', 'jockey', 'joker', 'jolly', 'journey',
    'joy', 'jubilee', 'juicy', 'jumbo', 'jumper', 'junco', 'june', 'jungle', 'juniper', 'kayak',
    'kelp', 'kennel', 'kestrel', 'kettle', 'kingdom', 'kitchen', 'kite', 'kitten', 'kiwi',
    'knob', 'koala', 'koi', 'lace', 'ladder', 'lagoon', 'lake', 'lamb', 'lamplit', 'lance',
    'lanky', 'lantern', 'lariat', 'lark', 'laser', 'latch', 'laurel', 'lava', 'lawn', 'leaf',
    'leafy', 'legend', 'lemon', 'lemur', 'lentil', 'lever', 'lilac', 'lily', 'lime', 'linden',
    'linen', 'lingo', 'lion', 'lively', 'lizard', 'llama', 'loaf', 'locket', 'lodge', 'loft',
    'log', 'loon', 'loop', 'lotus', 'loyal', 'lucky', 'lullaby', 'lumber', 'lunch', 'lupine',
    'macaw', 'magic', 'magnet', 'magpie', 'mallard', 'mallow', 'mammoth', 'mango', 'map',
    'maple', 'maraca', 'marble', 'marlin', 'marsh', 'mascot', 'mask', 'mast', 'mayfly',
    'meadow', 'meerkat', 'mellow', 'melody', 'melon', 'merlin', 'merry', 'mesa', 'meteor',
    'mill', 'mimic', 'minnow', 'mint', 'mirror', 'mitten', 'mocha', 'mole', 'monkey', 'moon',
    'moonlit', 'morsel', 'mosaic', 'moss', 'motor', 'mouse', 'muddy', 'muffin', 'mug', 'mule',
    'mural', 'muse', 'muskrat', 'mustard', 'napkin', 'narwhal', 'navy', 'nebula', 'needle',
    'neon', 'nest', 'nettle', 'newsboy', 'newt', 'nickel', 'nimble', 'noble', 'noodle', 'north',
    'novel', 'nugget', 'nutcase', 'nutmeg', 'nutty', 'oasis', 'oat', 'oatcake', 'oatmeal',
    'ocean', 'ocelot', 'octopus', 'olden', 'olive', 'omelet', 'onion', 'opal', 'orange',
    'orbit', 'orchid', 'organ', 'oriole', 'osprey', 'ostrich', 'otter', 'outfit', 'outpost',
    'oval', 'oven', 'owl', 'oxford', 'pacific', 'paddle', 'paddock', 'pagoda', 'paint',
    'paisley', 'pajama', 'palace', 'palm', 'pampas', 'pancake', 'panda', 'pansy', 'panther',
    'paper', 'parade', 'parrot', 'parsley', 'party', 'pasta', 'pastry', 'pasture', 'patch',
    'patchy', 'patio', 'peach', 'peanut', 'pearl', 'pebble', 'pelican', 'pencil', 'penguin',
    'pennant', 'peony', 'pepper', 'peppery', 'perch', 'petal', 'petunia', 'pewter', 'piano',
    'pickle', 'picnic', 'pigeon', 'piglet', 'pilgrim', 'pillow', 'pilot', 'pine', 'pinto',
    'pioneer', 'pipe', 'pixel', 'pizza', 'plaid', 'plank', 'plucky', 'plume', 'plush', 'pocket',
    'poet', 'polar', 'polka', 'pollen', 'pomelo', 'pond', 'pony', 'popcorn', 'poppy', 'portal',
    'possum', 'posy', 'potato', 'potluck', 'pouch', 'prairie', 'prancer', 'pretzel', 'prism',
    'prize', 'pudding', 'puddle', 'puffin', 'pumice', 'pumpkin', 'punch', 'puppy', 'puzzle',
    'pyramid', 'quail', 'quartz', 'quick', 'quiet', 'quill', 'quilt', 'quince', 'rabbit',
    'raccoon', 'radar', 'radish', 'raft', 'rainbow', 'raisin', 'ramp', 'ranch', 'rapid',
    'ratchet', 'rattan', 'rattle', 'raven', 'reef', 'relay', 'rhubarb', 'ribbon', 'ridge',
    'ripple', 'river', 'roam', 'robin', 'robot', 'rock', 'rocket', 'rodeo', 'roof', 'rope',
    'rosette', 'rosy', 'round', 'rowboat', 'rowdy', 'royal', 'ruby', 'rudder', 'rug', 'rumble',
    'rustic', 'sable', 'safari', 'saffron', 'sage', 'sailor', 'salad', 'salmon', 'salsa',
    'sand', 'sandal', 'sandbar', 'sandy', 'sardine', 'satchel', 'satin', 'scallop', 'scarf',
    'scoop', 'scooter', 'scout', 'seagull', 'seed', 'shadow', 'sheep', 'shimmer', 'shiver',
    'shore', 'shrimp', 'shuffle', 'signal', 'silk', 'silly', 'silver', 'skate', 'sketch',
    'skiff', 'skipper', 'sky', 'skylark', 'slate', 'sled', 'sleepy', 'slipper', 'slope',
    'sloth', 'slow', 'slumber', 'smile', 'smitten', 'smoke', 'snack', 'snail', 'snappy',
    'sneaker', 'snicker', 'snorkel', 'snow', 'snowy', 'snuggle', 'soap', 'sock', 'soda', 'sofa',
    'solar', 'sonic', 'sonnet', 'sorbet', 'sound', 'soup', 'spade', 'spangle', 'spark',
    'sparkle', 'sparrow', 'spatula', 'speckle', 'spice', 'spindle', 'spiral', 'splash',
    'sponge', 'spotted', 'spring', 'sprout', 'spud', 'squash', 'squeak', 'stable', 'stack',
    'stamp', 'star', 'steam', 'stew', 'stick', 'sticker', 'stirrup', 'stone', 'stool', 'storm',
    'stove', 'straw', 'stripe', 'strudel', 'studio', 'sugar', 'summer', 'sunbeam', 'sundial',
    'sunny', 'sunrise', 'sunset', 'surfer', 'swamp', 'sweater', 'swift', 'swing', 'swirl',
    'syrup', 'tabby', 'table', 'tackle', 'tadpole', 'talon', 'tanager', 'tango', 'tapir',
    'tart', 'teacup', 'teal', 'teapot', 'teddy', 'temple', 'tempo', 'tent', 'thicket',
    'thimble', 'thistle', 'thorn', 'thread', 'thunder', 'tickle', 'tidbit', 'tiger', 'tigress',
    'timber', 'timid', 'tinker', 'tinsel', 'tiny', 'toast', 'toasty', 'toffee', 'token',
    'tomato', 'tonic', 'topaz', 'topiary', 'torch', 'toucan', 'tower', 'toy', 'trail', 'tram',
    'treat', 'tree', 'trek', 'trellis', 'trifle', 'trinket', 'trio', 'trout', 'truffle',
    'trumpet', 'trunk', 'tuba', 'tulip', 'tumble', 'tuna', 'tundra', 'turbo', 'turnip',
    'turtle', 'tweed', 'twig', 'twirl', 'twist', 'ukulele', 'umber', 'unicorn', 'unity',
    'upbeat', 'upland', 'utopia', 'valley', 'vanilla', 'vault', 'veggie', 'velvet', 'venture',
    'verdant', 'vest', 'village', 'vine', 'viola', 'violet', 'violin', 'vista', 'vivid',
    'voyage', 'wafer', 'waffle', 'wagon', 'walker', 'wallaby', 'walnut', 'walrus', 'wander',
    'wasabi', 'watch', 'wave', 'wavy', 'weasel', 'wheat', 'wheel', 'whimsy', 'whirl', 'whisk',
    'whisper', 'whistle', 'wicker', 'widget', 'wigwam', 'wild', 'wildcat', 'willow', 'window',
    'winter', 'wisp', 'wizard', 'wombat', 'wonder', 'woolly', 'worm', 'wren', 'yak', 'yam',
    'yawn', 'yellow', 'yeti', 'yodel', 'zebra', 'zen', 'zesty', 'zigzag', 'zinc', 'zipper',
    'zoom'
  ];
begin
  if me is null then raise exception 'not signed in'; end if;
  if not stray.valid_appearance(p_appearance) then raise exception 'bad appearance'; end if;
  select friend_code into code from stray.pets where user_id = me;
  if code is null then
    loop
      -- random() is uniform; floor(random() * n) has no modulo bias
      code := words[1 + floor(random() * 1024)::int] || '-' || words[1 + floor(random() * 1024)::int]
              || '-' || lpad(floor(random() * 100)::int::text, 2, '0');
      exit when not exists (select 1 from stray.pets where friend_code = code);
    end loop;
  end if;
  insert into stray.pets (user_id, friend_code, pet_name, appearance, level, updated_at)
  values (me, code, left(trim(p_name), 24), p_appearance, greatest(1, least(100000, p_level)), now())
  on conflict (user_id) do update
    set pet_name = excluded.pet_name, appearance = excluded.appearance, level = excluded.level,
        updated_at = now();
  return code;
end;
$$;

-- Sends a friend request by code. Answers: sent | accepted (they had asked you) | already |
-- not_found (also for people who blocked you: nothing is revealed) | self | limit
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
  select user_id into other from stray.pets where friend_code = lower(regexp_replace(trim(p_code), '[\s_-]+', '-', 'g'));
  if other is null then return 'not_found'; end if;
  if other = me then return 'self'; end if;

  select * into f from stray.friendships
  where least(requester, addressee) = least(me, other)
    and greatest(requester, addressee) = greatest(me, other);
  if found then
    if f.status = 'blocked' then return 'not_found'; end if;
    if f.status = 'accepted' then return 'already'; end if;
    if f.requester = other then
      update stray.friendships set status = 'accepted' where id = f.id;
      return 'accepted';
    end if;
    return 'already';
  end if;

  begin
    insert into stray.friendships (requester, addressee) values (me, other);
  exception when sqlstate 'P0001' then
    return 'limit';
  end;
  return 'sent';
end;
$$;

-- accept | decline (requests to you) / cancel (your requests) / remove (friends) /
-- block (anyone you have a row with) / unblock (only if you blocked)
create or replace function stray.respond_friend(p_id bigint, p_action text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  f stray.friendships;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into f from stray.friendships where id = p_id and me in (requester, addressee);
  if not found then raise exception 'not found'; end if;

  if p_action = 'accept' and f.addressee = me and f.status = 'pending' then
    update stray.friendships set status = 'accepted' where id = p_id;
  elsif p_action = 'decline' and f.addressee = me and f.status = 'pending' then
    delete from stray.friendships where id = p_id;
  elsif p_action = 'cancel' and f.requester = me and f.status = 'pending' then
    delete from stray.friendships where id = p_id;
  elsif p_action = 'remove' and f.status = 'accepted' then
    delete from stray.friendships where id = p_id;
  elsif p_action = 'block' and f.status <> 'blocked' then
    update stray.friendships set status = 'blocked', blocked_by = me where id = p_id;
  elsif p_action = 'unblock' and f.status = 'blocked' and f.blocked_by = me then
    delete from stray.friendships where id = p_id;
  else
    raise exception 'not allowed';
  end if;
end;
$$;

-- Everything the Friends screen shows, in one call. Blocked rows only for the blocker.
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
         p.user_id, p.pet_name, p.appearance, p.level, p.friend_code
  from stray.friendships f
  join stray.pets p
    on p.user_id = case when f.requester = auth.uid() then f.addressee else f.requester end
  where auth.uid() in (f.requester, f.addressee)
    and (f.status <> 'blocked' or f.blocked_by = auth.uid())
  order by p.pet_name;
$$;

revoke execute on function stray.valid_appearance(jsonb) from public, anon;
revoke execute on function stray.upsert_my_pet(text, jsonb, int) from public, anon;
revoke execute on function stray.send_friend_request(text) from public, anon;
revoke execute on function stray.respond_friend(bigint, text) from public, anon;
revoke execute on function stray.friends_overview() from public, anon;
revoke execute on function stray.are_friends(uuid, uuid) from public, anon;
grant execute on function stray.valid_appearance(jsonb) to authenticated;
grant execute on function stray.upsert_my_pet(text, jsonb, int) to authenticated;
grant execute on function stray.send_friend_request(text) to authenticated;
grant execute on function stray.respond_friend(bigint, text) to authenticated;
grant execute on function stray.friends_overview() to authenticated;
grant execute on function stray.are_friends(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- realtime
-- Private channels only, and the topic itself says who is speaking, so no message can be forged:
--   pet:<user id>             presence (the online dot). Only that user may write to it.
--   pet:<from id>:<to id>     visit messages one way. Only <from> may write, only the two may read.
-- Both kinds need an accepted friendship for anyone but yourself. The app takes the sender from
-- the topic it listens on, never from the payload.
-- realtime.messages is shared by the whole project. Policies are permissive (OR-ed), so these
-- two can only ADD access, and only for topics starting with 'pet:'. They never restrict or
-- widen anything for another app's topics.
-- NOTE: the table check constraint calls valid_appearance as the inserting role, hence the
-- grant to authenticated above.

create or replace function stray.may_use_pet_channel(topic text, writing boolean)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  me text := auth.uid()::text;
  parts text[] := string_to_array(topic, ':');
  other text;
begin
  if me is null or parts[1] <> 'pet' then return false; end if;
  if array_length(parts, 1) = 2 then
    if parts[2] = me then return true; end if;
    if writing then return false; end if;
    other := parts[2];
  elsif array_length(parts, 1) = 3 then
    if parts[2] = me then other := parts[3];
    elsif parts[3] = me and not writing then other := parts[2];
    else return false;
    end if;
  else
    return false;
  end if;
  return exists (
    select 1 from stray.friendships f
    where f.status = 'accepted'
      and ((f.requester = auth.uid() and f.addressee::text = other)
        or (f.addressee = auth.uid() and f.requester::text = other))
  );
end;
$$;
revoke execute on function stray.may_use_pet_channel(text, boolean) from public, anon;
grant execute on function stray.may_use_pet_channel(text, boolean) to authenticated;

drop policy if exists "stray_pet_channels_listen" on realtime.messages;
create policy "stray_pet_channels_listen" on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension in ('presence', 'broadcast')
    and (select realtime.topic()) like 'pet:%'
    and stray.may_use_pet_channel((select realtime.topic()), false)
  );

drop policy if exists "stray_pet_channels_send" on realtime.messages;
create policy "stray_pet_channels_send" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension in ('presence', 'broadcast')
    and (select realtime.topic()) like 'pet:%'
    and stray.may_use_pet_channel((select realtime.topic()), true)
  );

-- the first version of the helper let any friend write to your channel
drop function if exists stray.may_use_pet_channel(text);

-- ================================================================ ROLLBACK (do not run with the above)
-- Removes everything Stray added and nothing else. Run it on its own, by hand.
-- The two policies live on the shared realtime.messages table, so they are dropped by their
-- exact stray_ names first. Then the schema (and with it every stray table, function, index,
-- trigger and grant) goes. Nothing in public or auth is touched.
--
-- begin;
--   drop policy if exists "stray_pet_channels_listen" on realtime.messages;
--   drop policy if exists "stray_pet_channels_send" on realtime.messages;
--   drop schema if exists stray cascade;
-- commit;
-- Anonymous users already created stay in auth.users (they are not Stray's to delete).
