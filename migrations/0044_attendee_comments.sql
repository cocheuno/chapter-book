-- Comments and photos in the attendee app. Off for every event until an admin turns them on.
alter table attendee_apps add column if not exists comments_on boolean not null default false;

-- No session means the comment is for everyone. session_item_id is the session's site_items id.
create table if not exists attendee_comments (
  id text primary key,
  chapter_id text not null,
  event_id text not null references events (id) on delete cascade,
  attendee_id text not null references registration_attendees (id) on delete cascade,
  session_item_id text,
  body text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists attendee_comments_feed_idx
  on attendee_comments (event_id, session_item_id, created_at desc, id desc);
create index if not exists attendee_comments_attendee_idx on attendee_comments (attendee_id, created_at);

create table if not exists attendee_comment_photos (
  id text primary key,
  chapter_id text not null,
  comment_id text not null references attendee_comments (id) on delete cascade,
  sort_order integer not null default 0,
  width integer not null,
  height integer not null,
  bytes bytea not null
);
create index if not exists attendee_comment_photos_comment_idx on attendee_comment_photos (comment_id, sort_order);

create table if not exists attendee_comment_reports (
  comment_id text not null references attendee_comments (id) on delete cascade,
  attendee_id text not null references registration_attendees (id) on delete cascade,
  chapter_id text not null,
  created_at timestamptz not null default now(),
  primary key (comment_id, attendee_id)
);
