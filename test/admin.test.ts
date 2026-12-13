import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN_PHOTO_LISTS, ADMIN_PHOTO_REMOVE, adminPhotoView, monthStart, signupsByDay, isMoneyReceived } from "../src/admin-api.ts";
import { MENU_LIST, PROMO_LIST } from "../src/photo-list.ts";
import { PAYMONGO_TEST_NOTE } from "../src/billing/providers.ts";

test("month start is Manila midnight on the 1st", () => {
  assert.equal(monthStart(Date.parse("2026-11-28T10:00:00Z")), Date.parse("2026-10-31T16:00:00Z"));
  // 01:00 on Dec 1 in Manila is still Nov 30 in UTC.
  assert.equal(monthStart(Date.parse("2026-11-30T17:00:00Z")), Date.parse("2026-11-30T16:00:00Z"));
  assert.equal(monthStart(Date.parse("2027-01-01T00:00:00Z")), Date.parse("2026-12-31T16:00:00Z"));
});

test("sign-ups are grouped by Manila date and zero-filled", () => {
  const at = ["2026-11-27T17:00:00Z", "2026-11-28T01:00:00Z", "2026-11-26T03:00:00Z", "2026-11-01T03:00:00Z", "not a date"];
  assert.deepEqual(signupsByDay(at, Date.parse("2026-11-28T10:00:00Z"), 3), [
    { date: "2026-11-26", count: 1 }, { date: "2026-11-27", count: 0 }, { date: "2026-11-28", count: 2 },
  ]);
  assert.equal(signupsByDay([], Date.parse("2026-11-28T10:00:00Z")).length, 30);
});

test("only real payments count as money received", () => {
  const p = { voidedAt: null, amountPhp: 299, method: "paymongo", note: null } as const;
  assert.equal(isMoneyReceived(p), true);
  assert.equal(isMoneyReceived({ ...p, method: "manual" }), true);
  assert.equal(isMoneyReceived({ ...p, note: PAYMONGO_TEST_NOTE }), false);
  assert.equal(isMoneyReceived({ ...p, method: "simulated" }), false);
  assert.equal(isMoneyReceived({ ...p, method: "comp", amountPhp: 0 }), false);
  assert.equal(isMoneyReceived({ ...p, voidedAt: 1 }), false);
});

test("admin photo removal: only the menu and promo lists, only photo-shaped ids", () => {
  const m = "/api/admin/shops/ws_1/promo/0123456789ab/remove".match(ADMIN_PHOTO_REMOVE);
  assert.deepEqual(m?.slice(1), ["ws_1", "promo", "0123456789ab"]);
  assert.equal(ADMIN_PHOTO_LISTS.menu, MENU_LIST);
  assert.equal(ADMIN_PHOTO_LISTS.promo, PROMO_LIST);
  for (const bad of ["/api/admin/shops/ws_1/logo/0123456789ab/remove", "/api/admin/shops/ws_1/menu/0123456789AB/remove",
    "/api/admin/shops/ws_1/menu/0123456789a/remove", "/api/admin/shops/ws_1/menu_photo/0123456789ab/remove", "/api/admin/shops/a/b/menu/0123456789ab/remove"]) {
    assert.equal(ADMIN_PHOTO_REMOVE.test(bad), false, bad);
  }
});

test("admin photo view: full picture and small copy (the menu's small copy is the photo itself)", () => {
  assert.deepEqual(adminPhotoView([
    { id: "a", key: "promo/ws/x.png", width: 1, height: 1, thumbKey: "promo/ws/y.webp" },
    { id: "b", key: "menu/ws/z.jpg", width: 1, height: 1, thumbKey: null },
  ]), [{ id: "a", url: "/promo/ws/x.png", thumbUrl: "/promo/ws/y.webp" }, { id: "b", url: "/menu/ws/z.jpg", thumbUrl: "/menu/ws/z.jpg" }]);
});
