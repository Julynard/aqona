-- PayMongo can't start a subscription later: a plan change on it takes effect at the next renewal, so the
-- coming plan waits here until a renewal is paid at its price (src/billing/rules.ts planForRenewal).
alter table "billing_subscription" add column "next_plan" text check ("next_plan" in ('pro', 'max'));
alter table "billing_subscription" add column "next_cycle" text check ("next_cycle" in ('month', 'year'));
-- Ids a provider gave us that we reuse: PayMongo plans (one per plan, cycle and price) and customers (one per
-- owner, by user id). Only ids: the owner's name and email stay at PayMongo.
create table "billing_ref" (
  "provider" text not null,
  "kind" text not null,
  "key" text not null,
  "ref" text not null,
  "created_at" integer not null,
  primary key ("provider", "kind", "key")
);
