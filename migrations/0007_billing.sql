-- One row per auto-renew agreement with a payment provider (PayMongo, or the simulated test provider).
create table "billing_subscription" (
  "id" text not null primary key,
  "workspace_id" text not null references "organization" ("id") on delete cascade,
  "provider" text not null check ("provider" in ('paymongo', 'simulated')),
  "provider_ref" text not null,
  "plan" text not null check ("plan" in ('pro', 'max')),
  "cycle" text not null check ("cycle" in ('month', 'year')),
  "status" text not null check ("status" in ('pending', 'active', 'past_due', 'canceled', 'ended')),
  "cancel_at_period_end" integer not null default 0,
  "starts_at" integer not null,
  "created_by" text not null,
  "created_at" integer not null,
  "updated_at" integer not null
);
create unique index "billing_subscription_ref_idx" on "billing_subscription" ("provider", "provider_ref");
create index "billing_subscription_ws_idx" on "billing_subscription" ("workspace_id");
-- Every event a provider sends, stored once by its id before it's handled (repeats are ignored).
create table "billing_event" (
  "provider" text not null,
  "id" text not null,
  "type" text not null,
  "received_at" integer not null,
  "raw" text not null,
  primary key ("provider", "id")
);
