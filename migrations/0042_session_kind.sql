-- What a conference session is: check-in, conference, Mass, dinner or talk.
-- Null is a session saved before this existed, and it shows as a talk, as before.
alter table event_sessions add column if not exists kind_key text;
