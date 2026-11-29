-- Days a Free counter passed its 300 tickets a day (src/ticket-allowance.ts). Customers are never turned away; this
-- only lets Aqona's admins see which shops outgrow Free. One row per counter per day (Manila date).
create table "ticket_allowance_day" (
  "queue_id" text not null,
  "day" text not null,
  "workspace_id" text not null,
  "at" integer not null,
  primary key ("queue_id", "day")
);
create index "ticket_allowance_day_ws_idx" on "ticket_allowance_day" ("workspace_id", "day");
