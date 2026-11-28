// A paid shop's own look (Pro and Max): main colour, ticket paper colour and logo.
// Status colours (Waiting, Notified, Done…) and the alarm red never change, so customers are never confused.

import { periodsOf } from "./periods.ts";
import { planState } from "./plan-state.ts";

export const DEFAULT_ACCENT = "#0B6FB8"; // Aqo Blue
export const DEFAULT_PAPER = "#CFE4F5";
const INK = "#0A2A4A";

/** Ready-made colours shown as swatches (all pass the contrast rules below). */
export const ACCENTS = ["#0B6FB8", "#0F766E", "#7C3AED", "#C2410C", "#8A5A3B"] as const;
export const PAPERS = ["#CFE4F5", "#D3EFEA", "#E9DDFB", "#F1E2D3"] as const;

/** Logos: small raster images only. SVG is refused (it can carry scripts when opened directly). */
export const LOGO_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
export const LOGO_MAX_BYTES = 512 * 1024;

export interface Branding { accent: string | null; paper: string | null; logoKey: string | null }

const HEX = /^#[0-9a-f]{6}$/;
export const normHex = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return HEX.test(s) ? s.toUpperCase() : null;
};

/** WCAG relative luminance of a #RRGGBB colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

/**
 * Why a colour can't be used, or null when it's fine.
 * Main colour: white text sits on it (buttons, the "Your order is ready" screen), so it needs 4.5:1 with white.
 * Ticket paper: dark ink text sits on it, and it must stay light enough to look like paper, so 7:1 with the ink.
 */
export function accentProblem(hex: string): string | null {
  return contrast(hex, "#FFFFFF") < 4.5 ? "That main colour is too light: white text on it would be hard to read. Pick a darker colour." : null;
}
export function paperProblem(hex: string): string | null {
  return contrast(hex, INK) < 7 ? "That ticket paper colour is too dark: the ticket text would be hard to read. Pick a lighter colour." : null;
}

export const isPaid = (plan: string | null | undefined): boolean => plan === "pro" || plan === "max";

/** The shop's saved branding (kept even while the shop is on Free). */
export async function brandingOf(db: D1Database, workspaceId: string): Promise<Branding> {
  const r = await db.prepare('select accent, paper, logo_key as logoKey from "branding" where workspace_id = ?')
    .bind(workspaceId).first<{ accent: string | null; paper: string | null; logoKey: string | null }>();
  return { accent: r?.accent ?? null, paper: r?.paper ?? null, logoKey: r?.logoKey ?? null };
}

/** The shop's branding and its plan right now (from its paid periods). Branding only shows while the shop is on a paid plan. */
export async function brandingFor(db: D1Database, workspaceId: string, now = Date.now()): Promise<{ plan: string; branding: Branding }> {
  const [periods, branding] = await Promise.all([periodsOf(db, workspaceId), brandingOf(db, workspaceId)]);
  return { plan: planState(periods, now).plan, branding };
}

export async function saveBranding(db: D1Database, workspaceId: string, b: Branding, now = Date.now()): Promise<void> {
  await db.prepare('insert into "branding" (workspace_id, accent, paper, logo_key, updated_at) values (?, ?, ?, ?, ?) on conflict (workspace_id) do update set accent = excluded.accent, paper = excluded.paper, logo_key = excluded.logo_key, updated_at = excluded.updated_at')
    .bind(workspaceId, b.accent, b.paper, b.logoKey, now).run();
}

export const logoUrl = (key: string | null): string => (key ? "/logo/" + key : "");
/** R2 keys look like "<workspace id>/<random hex>.<ext>"; anything else is not ours. */
export const LOGO_KEY = /^[A-Za-z0-9_-]{1,64}\/[a-f0-9]{24}\.(png|jpg|webp)$/;
export const newLogoKey = (workspaceId: string, ext: string): string => {
  const rnd = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${workspaceId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64)}/${rnd}.${ext}`;
};

/** What a public page gets: colours (only if paid and valid) and the logo address. */
export function pageBrand(plan: string, b: Branding): { accent: string | null; paper: string | null; logo: string } {
  if (!isPaid(plan)) return { accent: null, paper: null, logo: "" };
  const accent = b.accent && !accentProblem(b.accent) ? b.accent : null;
  const paper = b.paper && !paperProblem(b.paper) ? b.paper : null;
  return { accent, paper, logo: logoUrl(b.logoKey) };
}

/**
 * A <style> block that overrides the page's colour variables. Empty when nothing changes.
 * The Aqona wordmark keeps Aqo Blue whatever the shop's colour is.
 */
export function brandCss(brand: { accent: string | null; paper: string | null }): string {
  const vars = [brand.accent ? `--accent:${brand.accent}` : "", brand.paper ? `--paper:${brand.paper}` : ""].filter(Boolean).join(";");
  return vars ? `<style>:root{${vars}}.brand b,.wm b,.aqo{color:${DEFAULT_ACCENT}!important}</style>` : "";
}
