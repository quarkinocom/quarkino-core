import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M28 T28.5 — public entry reads: the availability resource (D6), fetch-by-
 * url-key (D5), and the D2 contract — a missing-locale read is NEVER served in
 * another language; it 404s with `availableLocales` so the front decides.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const read = await import("../../src/services/content/content-read.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function makeType(key: string) {
  return prisma.contentType.create({ data: { key, name: key, kind: "COLLECTION" } });
}

async function makeEntry(
  typeId: string,
  locale: string,
  slug: string,
  urlEncode: string,
  status: "DRAFT" | "PUBLISHED",
  groupId?: string,
) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: `T-${slug}`,
      slug,
      urlEncode,
      locale,
      status,
      publishedAt: status === "PUBLISHED" ? new Date() : null,
      data: {},
      ...(groupId ? { translationGroupId: groupId } : {}),
    },
  });
}

async function caught(fn: () => Promise<unknown>): Promise<{ status: number; details: unknown }> {
  try {
    await fn();
    return { status: 200, details: undefined };
  } catch (e) {
    const err = e as { statusCode?: number; details?: unknown };
    return { status: err.statusCode ?? 500, details: err.details };
  }
}

describe("public entry locale reads (M28 T28.5)", () => {
  beforeEach(async () => resetDatabase());
  afterAll(async () => resetDatabase());

  it("exposes availableLocales (published sisters) with direction (AC1)", async () => {
    const type = await makeType("blog");
    const en = await makeEntry(type.id, "en", "hello", "Hello", "PUBLISHED");
    await makeEntry(
      type.id,
      "fa",
      "salam",
      "%D8%B3%D9%84%D8%A7%D9%85",
      "PUBLISHED",
      en.translationGroupId,
    );

    const entry = await read.getPublishedEntry("blog", "hello", "en");
    expect(entry.locale).toBe("en");
    expect(entry.urlEncode).toBe("Hello");
    const locales = entry.availableLocales.map((a) => a.locale).sort();
    expect(locales).toEqual(["en", "fa"]);
    const fa = entry.availableLocales.find((a) => a.locale === "fa");
    expect(fa).toMatchObject({ urlEncode: "%D8%B3%D9%84%D8%A7%D9%85", direction: "rtl" });
  });

  it("fetches by url-key within a locale (AC/D5)", async () => {
    const type = await makeType("blog");
    await makeEntry(type.id, "en", "hello", "Hello", "PUBLISHED");
    const entry = await read.getPublishedEntryByUrl("blog", "Hello", "en");
    expect(entry.slug).toBe("hello");
  });

  it("⭐ NEVER serves another locale — missing-locale read is 404 + availableLocales (D2/AC2)", async () => {
    const type = await makeType("blog");
    await makeEntry(type.id, "en", "hello", "Hello", "PUBLISHED"); // only en

    const res = await caught(() => read.getPublishedEntryByUrl("blog", "Hello", "fa"));
    expect(res.status).toBe(404);
    const available = (res.details as { availableLocales?: { locale: string }[] }).availableLocales;
    expect(available?.map((a) => a.locale)).toEqual(["en"]);
  });

  it("a whole missing group is a plain 404 (empty availability) (AC3)", async () => {
    await makeType("blog");
    const res = await caught(() => read.getPublishedEntryByUrl("blog", "nope", "en"));
    expect(res.status).toBe(404);
    expect(
      (res.details as { availableLocales?: unknown[] } | undefined)?.availableLocales,
    ).toBeUndefined();
  });

  it("does not leak a DRAFT sister — draft excluded from availability + not fetchable (AC4)", async () => {
    const type = await makeType("blog");
    const en = await makeEntry(type.id, "en", "hello", "Hello", "PUBLISHED");
    await makeEntry(type.id, "fa", "salam", "Salam", "DRAFT", en.translationGroupId);

    // The published en read advertises only en (draft fa hidden).
    const entry = await read.getPublishedEntry("blog", "hello", "en");
    expect(entry.availableLocales.map((a) => a.locale)).toEqual(["en"]);

    // Fetching the draft fa by its url-key is a plain 404 (no availability leak).
    const res = await caught(() => read.getPublishedEntryByUrl("blog", "Salam", "fa"));
    expect(res.status).toBe(404);
    expect(
      (res.details as { availableLocales?: unknown[] } | undefined)?.availableLocales,
    ).toBeUndefined();
  });
});
