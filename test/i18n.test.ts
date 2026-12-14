import { test } from "node:test";
import assert from "node:assert/strict";
import { isLang, serverText } from "../src/i18n.ts";

test("only English and Taglish are languages", () => {
  assert.equal(isLang("en"), true);
  assert.equal(isLang("fil"), true);
  for (const v of ["", "tl", "EN", null, 1, "toString"]) assert.equal(isLang(v), false, String(v));
});

test("the lock-screen alert in Taglish, and in English exactly as before", () => {
  const fil = serverText("fil"), en = serverText("en");
  assert.equal(fil.alertTitle("012"), "Ready na ang order mo · No. 012");
  assert.equal(fil.alertBody("Ana", "Ana's Milk Tea"), "Ana, pumunta na sa counter ng Ana's Milk Tea.");
  assert.equal(fil.alertBody("", "Ana's Milk Tea"), "Pumunta na sa counter ng Ana's Milk Tea.");
  assert.equal(fil.alertBody("", ""), "Pumunta na sa counter.");
  assert.equal(en.alertTitle("012"), "Your order is ready · No. 012");
  assert.equal(en.alertBody("Ana", "Ana's Milk Tea"), "Ana, come to the counter at Ana's Milk Tea.");
  assert.equal(en.alertBody("", ""), "Come to the counter.");
});

test("alertBody without a window keeps today's words", () => {
  assert.equal(serverText("en").alertBody("Ana", "Ana's Milk Tea", null), "Ana, come to the counter at Ana's Milk Tea.");
  assert.equal(serverText("fil").alertBody("", "", null), "Pumunta na sa counter.");
});
