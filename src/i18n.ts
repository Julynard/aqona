// Customer-facing languages (backlog D2): English or Taglish. The counter's owner picks which one customers see first
// (Settings.language); a customer can switch on their phone, and their ticket keeps it (Ticket.lang) so the
// lock-screen alert comes in the same language. Pages keep their own word lists (const WORDS); this file has the one
// thing the server writes in words itself, the alert. Wording: docs/superpowers/specs/2026-11-30-taglish-design.md.

import type { PlaceWords } from "./place-kind.ts";

export type Lang = "en" | "fil";
export const LANGS: readonly Lang[] = ["en", "fil"];
export const isLang = (v: unknown): v is Lang => v === "en" || v === "fil";

interface ServerText {
  alertTitle(no: string): string;
  /** With a window (a counter served from several): "go to Room 3" instead of "come to the counter". */
  alertBody(name: string, queueName: string, windowName?: string | null): string;
}

const EN: ServerText = {
  alertTitle: (no) => `Your order is ready · No. ${no}`,
  alertBody: (name, queueName, win) => win
    ? (name ? name + ", g" : "G") + "o to " + win + (queueName ? " at " + queueName : "") + "."
    : (name ? name + ", c" : "C") + "ome to the counter" + (queueName ? " at " + queueName : "") + ".",
};

const FIL: ServerText = {
  alertTitle: (no) => `Ready na ang order mo · No. ${no}`,
  alertBody: (name, queueName, win) => win
    ? (name ? name + ", p" : "P") + "umunta sa " + win + (queueName ? " ng " + queueName : "") + "."
    : (name ? name + ", p" : "P") + "umunta na sa counter" + (queueName ? " ng " + queueName : "") + ".",
};

// Places that aren't shops or food (clinics, offices…): "It's your turn" instead of "Your order is ready".
const EN_TURN: ServerText = { ...EN, alertTitle: (no) => `It's your turn · No. ${no}` };
const FIL_TURN: ServerText = { ...FIL, alertTitle: (no) => `Ikaw na · No. ${no}` };

export const serverText = (lang: Lang, words: PlaceWords = "food"): ServerText =>
  words === "general" ? (lang === "fil" ? FIL_TURN : EN_TURN) : (lang === "fil" ? FIL : EN);
