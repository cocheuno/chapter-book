create unique index if not exists payments_intent_uq on payments (stripe_payment_intent_id) where kind = 'charge' and stripe_payment_intent_id is not null;
