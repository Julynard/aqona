-- A shop's menu photos (every plan, up to 10). The images are in the LOGOS R2 bucket under menu/.
create table "menu_photo" (
  "id" text not null primary key,
  "workspace_id" text not null references "organization" ("id") on delete cascade,
  "key" text not null,
  "position" integer not null,
  "width" integer not null,
  "height" integer not null,
  "created_at" integer not null
);
create index "menu_photo_workspace" on "menu_photo" ("workspace_id", "position");
