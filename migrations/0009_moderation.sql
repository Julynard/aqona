-- Abuse protection (backlog D1). No foreign keys to "organization": reports and the switch history stay as a
-- record if a shop is deleted. Nothing about a reporter is stored (no name, email, phone or address).
create table "shop_report" (
  "id" text not null primary key,
  "workspace_id" text not null,
  "queue_id" text not null,
  "reason" text not null check ("reason" in ('fake', 'offensive', 'spam', 'other')),
  "details" text not null default '',
  "created_at" integer not null,
  "handled_at" integer,
  "handled_by" text
);
create index "shop_report_open_idx" on "shop_report" ("handled_at", "created_at");
create index "shop_report_ws_idx" on "shop_report" ("workspace_id", "handled_at");
-- Shops Aqona turned off (one row while off). Read with every queue address lookup (src/queues.ts).
create table "shop_block" (
  "workspace_id" text not null primary key,
  "reason" text not null,
  "blocked_by" text not null,
  "blocked_at" integer not null
);
-- Every time a shop was turned off or back on, by whom and why.
create table "shop_block_event" (
  "id" text not null primary key,
  "workspace_id" text not null,
  "action" text not null check ("action" in ('off', 'on')),
  "reason" text not null default '',
  "by" text not null,
  "at" integer not null
);
create index "shop_block_event_ws_idx" on "shop_block_event" ("workspace_id", "at");
