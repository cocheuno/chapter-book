-- Private messages in the attendee app. Off for every event until an admin turns them on.
alter table attendee_apps add column if not exists messages_on boolean not null default false;

-- One row for an attendee who turned messages on, which also made their app link private.
-- A new link from staff clears opened_at. Messages from before opened_at are never shown to its holder.
create table if not exists attendee_inboxes (
  attendee_id text primary key references registration_attendees (id) on delete cascade,
  chapter_id text not null,
  opened_at timestamptz,
  stopped_at timestamptz
);

create table if not exists attendee_messages (
  id text primary key,
  chapter_id text not null,
  event_id text not null references events (id) on delete cascade,
  from_attendee_id text not null references registration_attendees (id) on delete cascade,
  to_attendee_id text not null references registration_attendees (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists attendee_messages_from_idx on attendee_messages (from_attendee_id, to_attendee_id, created_at);
create index if not exists attendee_messages_to_idx on attendee_messages (to_attendee_id, from_attendee_id, created_at);

create table if not exists attendee_message_blocks (
  attendee_id text not null references registration_attendees (id) on delete cascade,
  blocked_attendee_id text not null references registration_attendees (id) on delete cascade,
  chapter_id text not null,
  created_at timestamptz not null default now(),
  primary key (attendee_id, blocked_attendee_id)
);

-- Staff may read the two people's messages from from_at to created_at while closed_at is null.
create table if not exists attendee_message_reports (
  id text primary key,
  chapter_id text not null,
  event_id text not null references events (id) on delete cascade,
  attendee_id text not null references registration_attendees (id) on delete cascade,
  about_attendee_id text not null references registration_attendees (id) on delete cascade,
  from_at timestamptz not null,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create unique index if not exists attendee_message_reports_open_idx
  on attendee_message_reports (attendee_id, about_attendee_id) where closed_at is null;
create index if not exists attendee_message_reports_event_idx on attendee_message_reports (event_id, created_at);
