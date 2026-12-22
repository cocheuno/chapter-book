-- The idempotency key of a send whose answer never came, and when it was first used.
-- Null once the mail service has answered. While set, the message may have been delivered.
alter table mail_outbox add column if not exists send_key text;
alter table mail_outbox add column if not exists send_key_at timestamptz;
