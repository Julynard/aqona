-- Food parks (backlog C2; spec docs/superpowers/specs/2026-12-30-food-park-qr-design.md): one QR that lists the
-- counters of several shops. Only new tables, so the code before this one keeps working.
-- A park whose shop was deleted keeps its row with no workspace, so its printed address is never given to another park.
create table "park" (
  "id" text not null primary key,
  "workspace_id" text unique references "organization" ("id") on delete set null,
  "slug" text not null unique,
  "name" text not null,
  "language" text not null default 'en' check ("language" in ('en', 'fil')),
  "invite_token" text not null unique,
  "created_at" integer not null
);
-- One park per counter (primary key).
create table "park_stall" (
  "queue_id" text not null primary key references "queue" ("id") on delete cascade,
  "park_id" text not null references "park" ("id") on delete cascade,
  "position" integer not null,
  "added_at" integer not null
);
create index "park_stall_park_idx" on "park_stall" ("park_id", "position");
