import { test } from "node:test";
import assert from "node:assert/strict";
import { MENU_KEY, MENU_MAX_BYTES, MENU_MAX_PHOTOS, menuUrl, newMenuKey, newMenuPhotoId, orderProblem, publicMenu, sizeProblem, workspaceOfMenuKey } from "../src/menu.ts";

test("menu keys belong to one shop and look one way", () => {
  const k = newMenuKey("ws_1", "webp");
  assert.match(k, MENU_KEY);
  assert.equal(workspaceOfMenuKey(k), "ws_1");
  assert.equal(menuUrl(k), "/" + k);
  assert.match(newMenuKey("a/b..c", "jpg"), /^menu\/abc\/[a-f0-9]{24}\.jpg$/);
  for (const bad of ["menu/../x.png", "menu/ws/0123.png", "logo/ws/0123456789abcdef01234567.png", "menu/ws/0123456789abcdef01234567.svg"])
    assert.doesNotMatch(bad, MENU_KEY, bad);
});

test("photo sizes are whole numbers from 1 to 4000", () => {
  assert.equal(sizeProblem(1600, 1200), null);
  for (const [w, h] of [[0, 10], [10, 4001], [1.5, 10], ["10", 10], [null, 10]] as const) assert.ok(sizeProblem(w, h), String([w, h]));
});

test("a new order must be the same photos, each once", () => {
  assert.equal(orderProblem(["b", "a"], ["a", "b"]), null);
  for (const bad of [["a"], ["a", "a"], ["a", "c"], ["a", "b", "c"], "a,b", null]) assert.ok(orderProblem(bad, ["a", "b"]), JSON.stringify(bad));
});

test("customers get addresses and sizes only", () => {
  assert.deepEqual(publicMenu([{ id: "x", key: "menu/ws/0123456789abcdef01234567.webp", width: 800, height: 600 }]),
    [{ url: "/menu/ws/0123456789abcdef01234567.webp", width: 800, height: 600 }]);
});

test("the limit and the server cap", () => {
  assert.equal(MENU_MAX_PHOTOS, 10);
  assert.equal(MENU_MAX_BYTES, 716_800);
});

test("photo ids are 12 hex, as the delete address expects", () => {
  assert.match(newMenuPhotoId(), /^[a-f0-9]{12}$/);
  assert.notEqual(newMenuPhotoId(), newMenuPhotoId());
});
