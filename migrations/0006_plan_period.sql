-- Paid time: one row per payment or gift of free time. A shop's plan is worked out from these on every request
-- (src/plan-state.ts); voided rows are kept but ignored. subscription_id points at billing_subscription (added
-- later), kept as plain text so this table never needs rebuilding. workspace_id has no foreign key on purpose:
-- payment records stay for bookkeeping when an owner deletes their account (the shop, queues and tickets go).
create table "plan_period" (
  "id" text not null primary key,
  "workspace_id" text not null,
  "plan" text not null check ("plan" in ('pro', 'max')),
  "cycle" text not null check ("cycle" in ('month', 'year', 'custom')),
  "starts_at" integer not null,
  "ends_at" integer not null,
  "amount_php" integer not null default 0,
  "method" text not null check ("method" in ('paymongo', 'simulated', 'manual', 'comp')),
  "subscription_id" text,
  "reference" text,
  "note" text,
  "recorded_by" text not null,
  "created_at" integer not null,
  "voided_at" integer,
  "voided_by" text,
  check ("ends_at" > "starts_at")
);
create index "plan_period_ws_idx" on "plan_period" ("workspace_id", "ends_at");
-- The same provider payment (or admin reference) is never recorded twice.
create unique index "plan_period_ref_idx" on "plan_period" ("method", "reference") where "reference" is not null;
-- Shops on Pro or Max from the old plan field get one year of free time from now.
insert into "plan_period" (id, workspace_id, plan, cycle, starts_at, ends_at, amount_php, method, note, recorded_by, created_at)
select lower(hex(randomblob(16))), id, plan, 'custom', strftime('%s', 'now') * 1000, strftime('%s', 'now', '+1 year') * 1000, 0, 'comp',
       'moved from the old plan field', 'migration', strftime('%s', 'now') * 1000
from "organization" where plan in ('pro', 'max');
