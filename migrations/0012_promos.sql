-- A shop's promo posters (Free 1, Pro and Max up to 3; extra ones are kept but not shown after a downgrade).
-- Images in the LOGOS R2 bucket under promo/: the full poster and a small copy for the phone card.
create table "promo_photo" (
  "id" text not null primary key,
  "workspace_id" text not null references "organization" ("id") on delete cascade,
  "key" text not null,
  "thumb_key" text not null,
  "position" integer not null,
  "width" integer not null,
  "height" integer not null,
  "created_at" integer not null
);
create index "promo_photo_workspace" on "promo_photo" ("workspace_id", "position");
