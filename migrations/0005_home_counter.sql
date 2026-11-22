-- Which counter each staff member (or invited person) opens to, in shops with several counters.
-- They can still switch to any counter in the shop; this is only where they land.
create table "home_counter" (
  "organization_id" text not null references "organization" ("id") on delete cascade,
  -- a user id for staff, or "invite:<invitation id>" until the invite is accepted
  "who" text not null,
  "queue_id" text not null references "queue" ("id") on delete cascade,
  primary key ("organization_id", "who")
);
