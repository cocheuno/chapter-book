-- The attendee app: a phone page for one event. Off until an admin turns it on.
create table if not exists attendee_apps (
  event_id text primary key references events (id) on delete cascade,
  chapter_id text not null,
  enabled boolean not null default false,
  directions text,
  parking text,
  map_url text,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Private app links. Each link belongs to one attendee, and only its hash is kept.
create table if not exists attendee_app_links (
  id text primary key,
  chapter_id text not null,
  attendee_id text not null references registration_attendees (id) on delete cascade,
  token_hash text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists attendee_app_links_token_uq on attendee_app_links (token_hash);
create index if not exists attendee_app_links_attendee_idx on attendee_app_links (attendee_id, created_at);

-- What an attendee chose to show other attendees. No row means they are not in the people list.
create table if not exists attendee_profiles (
  attendee_id text primary key references registration_attendees (id) on delete cascade,
  chapter_id text not null,
  event_id text not null references events (id) on delete cascade,
  listed boolean not null default false,
  about text,
  ask_about text,
  show_email boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists attendee_profiles_event_idx on attendee_profiles (event_id, listed);
