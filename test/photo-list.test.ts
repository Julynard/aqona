import { test } from "node:test";
import assert from "node:assert/strict";
import { MENU_LIST, PROMO_LIST, newPhotoKey, orderProblem, photoKeyRe, workspaceOfPhotoKey } from "../src/photo-list.ts";
import { MENU_KEY } from "../src/menu.ts";
import { limitsFor } from "../src/plans.ts";

test("promo keys are their own and can't pass as menu keys", () => {
  const k = newPhotoKey(PROMO_LIST, "ws_1", "webp");
  assert.match(k, photoKeyRe(PROMO_LIST));
  assert.match(k, /^promo\/ws_1\/[a-f0-9]{24}\.webp$/);
  assert.doesNotMatch(k, photoKeyRe(MENU_LIST));
  assert.doesNotMatch(k, MENU_KEY);
  assert.equal(workspaceOfPhotoKey(k), "ws_1");
  assert.doesNotMatch(newPhotoKey(MENU_LIST, "ws_1", "png"), photoKeyRe(PROMO_LIST));
});

test("each list says its own changed message", () => {
  assert.equal(orderProblem(PROMO_LIST, ["a"], ["a", "b"]), "The promos changed. Reload.");
  assert.equal(orderProblem(MENU_LIST, ["a"], ["a", "b"]), "The menu changed. Reload.");
  assert.equal(orderProblem(PROMO_LIST, ["b", "a"], ["a", "b"]), null);
});

test("promo limits by plan", () => {
  assert.equal(limitsFor("free").promos, 1);
  assert.equal(limitsFor("pro").promos, 3);
  assert.equal(limitsFor("max").promos, 3);
  assert.equal(limitsFor("something-else").promos, 1);
});
