-- Cost and logistics for an event: a heading and the details under it, in the order an editor chose.
-- A 'tickets' row shows the prices of the tickets on sale, read from ticket_types when the page is opened.
create table if not exists event_details (
  id text primary key,
  chapter_id text not null,
  event_id text not null references events (id) on delete cascade,
  kind text not null default 'text' check (kind in ('text', 'tickets')),
  title text not null,
  body text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists event_details_event_idx on event_details (event_id, sort_order);
create unique index if not exists event_details_tickets_uq on event_details (event_id) where kind = 'tickets';
