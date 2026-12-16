import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The onboarding surface resolves locale through the EXISTING i18n path, and
 * has none of its own (M62b T62.7 AC 1).
 *
 * ## Why this is a source-shape test and not a behavioural one
 *
 * A second locale resolution written beside the first would agree with it on
 * the day it was written. That is the whole problem: the two drift later — a
 * regional tag, a pseudo-locale, a per-user preference added to one and not the
 * other — and no assertion about today's output can see it coming. What can be
 * asserted now is that there is only one resolution in the path, so the AC is
 * written as the absence of the second.
 *
 * The corpus is read off the filesystem rather than listed, so a THIRD file
 * added to the onboarding surface is checked without anybody remembering to add
 * it here.
 */

const SERVICE = join(
  process.cwd(),
  "src",
  "services",
  "content",
  "onboarding",
  "onboarding.service.ts",
);
const ROUTES = join(process.cwd(), "src", "routes", "content", "me-onboarding.routes.ts");

const read = (path: string) => readFileSync(path, "utf8");

describe("the onboarding surface's locale path (T62.7 AC 1)", () => {
  it("resolves a step's translation through the shared entry repository", () => {
    const src = read(SERVICE);
    expect(src).toMatch(
      /import\s*\{[^}]*findSisterInLocale[^}]*\}\s*from\s*"\.\.\/\.\.\/\.\.\/repositories\/content\/entry\.repository\.js"/,
    );
    expect(src).toMatch(/findSisterInLocale\(/);
  });

  it("never queries entries itself", () => {
    // A hand-written `prisma.entry.findFirst({ where: { translationGroupId, locale } })`
    // IS the second resolution, whatever it is called. Content reads go through
    // the repository that already knows about soft deletes, publication status
    // and per-entry visibility — three things a local query silently drops.
    expect(read(SERVICE)).not.toMatch(/prisma\.entry\b/);
  });

  it("negotiates the request locale with the shared negotiator, not by hand", () => {
    const src = read(ROUTES);
    expect(src).toMatch(/resolveRequestLocale\(request\)/);
    // The three inputs `resolveRequestLocale` already weighs, in order. A route
    // reading any of them itself has started a second negotiation.
    expect(src).not.toMatch(/accept-language/i);
    expect(src).not.toMatch(/request\.query/);
    expect(src).not.toMatch(/preferredLocale|panelLocale|userLocale/);
  });

  it("declares no locale fallback of its own", () => {
    // The fallback is the default-locale row the spine already holds. A literal
    // locale code in the service would be a second answer to "what if this is
    // not translated" — the shape that makes the two resolutions drift.
    const body = read(SERVICE)
      .replace(/\/\*\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(body).not.toMatch(/["'](en|fa|en-US|fa-IR)["']/);
    expect(body).not.toMatch(/FALLBACK_LOCALE/);
  });
});
