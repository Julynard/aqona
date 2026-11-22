-- A paid shop's own look: main colour, ticket paper colour and logo (the image itself is in the LOGOS R2 bucket).
-- Used on the customer ticket, the QR poster and the display screen while the shop is on a paid plan.
create table "branding" (
  "workspace_id" text not null primary key references "organization" ("id") on delete cascade,
  "accent" text,
  "paper" text,
  "logo_key" text,
  "updated_at" integer not null
);
