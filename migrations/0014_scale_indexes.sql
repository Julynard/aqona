-- Lookups that read a whole table, which gets slower with every shop. Indexes only: the old code works with them.
-- The hourly billing check asks for each subscription's own paid time, and for subscriptions by status.
create index "plan_period_subscription_idx" on "plan_period" ("subscription_id", "ends_at") where "subscription_id" is not null;
create index "billing_subscription_status_idx" on "billing_subscription" ("provider", "status");
-- Deleting a counter or an account checks these for rows that point to it.
create index "home_counter_queue_idx" on "home_counter" ("queue_id");
create index "invitation_inviterId_idx" on "invitation" ("inviterId");
-- The hourly clean-up of expired sign-ins.
create index "session_expiresAt_idx" on "session" ("expiresAt");
create index "verification_expiresAt_idx" on "verification" ("expiresAt");
