import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KIND_LABELS, PLACE_KINDS, kindFromMetadata, parseKind, parseWordsHeader, placeWord, wordsOfKind } from "../src/place-kind.ts";

test("each kind has its word; no kind (older shops) says shop", () => {
  assert.deepEqual(PLACE_KINDS.map(placeWord), ["shop", "clinic", "office", "office", "event", "place"]);
  assert.equal(placeWord(null), "shop");
  assert.equal(placeWord(undefined), "shop");
});

test("onboarding labels, in order", () => {
  assert.deepEqual(PLACE_KINDS.map((k) => KIND_LABELS[k]), ["Shop or food", "Clinic", "Office", "Barangay or government", "Event", "Other"]);
});

test("only known kinds are accepted", () => {
  assert.equal(parseKind("clinic"), "clinic");
  assert.equal(parseKind("government"), "government");
  for (const bad of ["Clinic", "x", "", 3, null, undefined, "toString", "__proto__"]) assert.equal(parseKind(bad), null, String(bad));
});

test("the kind is read from the shop's stored details, and anything odd reads as none", () => {
  assert.equal(kindFromMetadata('{"kind":"event","a":1}'), "event");
  for (const bad of [null, undefined, "", "not json", '{"kind":"nope"}', "[]", '"clinic"', "null"]) assert.equal(kindFromMetadata(bad), null, String(bad));
});

test("the owner page's list of kinds matches this one (labels and words)", () => {
  const page = readFileSync(import.meta.dirname + "/../src/pages/app.html", "utf8");
  const list = JSON.parse(page.match(/^const KINDS = (\[.*\]);$/m)?.[1] ?? "null") as [string, string, string][];
  assert.deepEqual(list, PLACE_KINDS.map((k) => [k, KIND_LABELS[k], placeWord(k)]));
});

test("customer words: shops and older places get food words, every other kind the turn words", () => {
  assert.equal(wordsOfKind(null), "food");
  assert.equal(wordsOfKind("shop"), "food");
  for (const k of ["clinic", "office", "government", "event", "other"] as const) assert.equal(wordsOfKind(k), "general");
});

test("the words header reads food or general only", () => {
  assert.equal(parseWordsHeader("food"), "food");
  assert.equal(parseWordsHeader("general"), "general");
  for (const v of [null, "", "shop", "GENERAL", "clinic"]) assert.equal(parseWordsHeader(v), null);
});
