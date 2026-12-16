import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M28 T28.4 — Entry translation admin: create (clone/blank), the group
 * availability resource, link/unlink sisters, and link-at-creation via
 * `translationOf`. Enabled locales default to en + fa (no settings rows).
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const svc = await import("../../src/services/content/entry-translation.service.js");
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function statusOf(fn: () => Promise<unknown>): Promise<number> {
  try {
    await fn();
    return 200;
  } catch (e) {
    return (e as { statusCode?: number }).statusCode ?? 500;
  }
}

async function makeType(key: string) {
  return prisma.contentType.create({ data: { key, name: key, kind: "COLLECTION" } });
}

async function makeEntry(
  typeId: string,
  locale: string,
  slug: string,
  data: Prisma.InputJsonObject = {},
  groupId?: string,
) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: `T-${slug}`,
      slug,
      urlEncode: `${slug}-${locale}`,
      locale,
      data,
      ...(groupId ? { translationGroupId: groupId } : {}),
    },
  });
}

describe("Entry translation admin (M28 T28.4)", () => {
  beforeEach(async () => resetDatabase());
  afterAll(async () => resetDatabase());

  it("clones a translation into the same group as a DRAFT with copied data (AC1)", async () => {
    const type = await makeType("blog");
    const admin = await prisma.user.create({ data: { email: "author1@example.test" } });
    const source = await makeEntry(type.id, "en", "hello", { greeting: "hello" });

    const fa = await svc.createTranslation(
      source.id,
      { locale: "fa", mode: "clone" },
      admin.id,
      rootAccess(),
    );
    expect(fa.locale).toBe("fa");
    expect(fa.status).toBe("DRAFT");
    expect(fa.translationGroupId).toBe(source.translationGroupId);
    expect(fa.data).toEqual({ greeting: "hello" });

    const group = await svc.getTranslationGroup(source.id, rootAccess());
    expect(group.entries.map((e) => e.locale).sort()).toEqual(["en", "fa"]);
    expect(group.missingLocales).toEqual([]); // en + fa both present
  });

  it("blank mode starts empty (AC3)", async () => {
    const type = await makeType("blog");
    const admin = await prisma.user.create({ data: { email: "author2@example.test" } });
    const source = await makeEntry(type.id, "en", "hi", { greeting: "hi" });
    const fa = await svc.createTranslation(
      source.id,
      { locale: "fa", mode: "blank" },
      admin.id,
      rootAccess(),
    );
    expect(fa.data).toEqual({});
  });

  it("rejects a second translation in the same locale with 409 (AC2)", async () => {
    const type = await makeType("blog");
    const admin = await prisma.user.create({ data: { email: "author3@example.test" } });
    const source = await makeEntry(type.id, "en", "x");
    await svc.createTranslation(source.id, { locale: "fa" }, admin.id, rootAccess());
    expect(
      await statusOf(() =>
        svc.createTranslation(source.id, { locale: "fa" }, admin.id, rootAccess()),
      ),
    ).toBe(409);
  });

  it("reports missing locales for a lone entry", async () => {
    const type = await makeType("blog");
    const en = await makeEntry(type.id, "en", "solo");
    const group = await svc.getTranslationGroup(en.id, rootAccess());
    expect(group.entries).toHaveLength(1);
    expect(group.missingLocales).toEqual(["fa"]);
  });

  it("links two singleton entries into one group; rejects same-locale (409) + cross-type (422) (AC4)", async () => {
    const type = await makeType("blog");
    const en = await makeEntry(type.id, "en", "a");
    const fa = await makeEntry(type.id, "fa", "b");
    expect(en.translationGroupId).not.toBe(fa.translationGroupId);

    const group = await svc.linkAsSisters(en.id, fa.id, "admin", rootAccess());
    expect(group.entries.map((e) => e.locale).sort()).toEqual(["en", "fa"]);

    // Same locale → 409.
    const en2 = await makeEntry(type.id, "en", "c");
    expect(await statusOf(() => svc.linkAsSisters(en.id, en2.id, "admin", rootAccess()))).toBe(409);

    // Cross content type → 422.
    const other = await makeType("news");
    const otherFa = await makeEntry(other.id, "fa", "d");
    expect(await statusOf(() => svc.linkAsSisters(en.id, otherFa.id, "admin", rootAccess()))).toBe(
      422,
    );
  });

  it("re-linking already-grouped sisters is a no-op success", async () => {
    const type = await makeType("blog");
    const en = await makeEntry(type.id, "en", "a");
    const fa = await makeEntry(type.id, "fa", "b");
    await svc.linkAsSisters(en.id, fa.id, "admin", rootAccess());
    const group = await svc.linkAsSisters(en.id, fa.id, "admin", rootAccess());
    expect(group.entries).toHaveLength(2);
  });

  it("unlinks an entry into a fresh singleton group, leaving siblings grouped (AC5)", async () => {
    const type = await makeType("blog");
    const en = await makeEntry(type.id, "en", "a");
    const fa = await makeEntry(type.id, "fa", "b");
    const de = await makeEntry(type.id, "de", "c");
    await svc.linkAsSisters(en.id, fa.id, "admin", rootAccess());
    await svc.linkAsSisters(en.id, de.id, "admin", rootAccess());

    const unlinked = await svc.unlinkTranslation(fa.id, "admin", rootAccess());
    expect(unlinked.translationGroupId).not.toBe(en.translationGroupId);
    // en + de remain grouped.
    const group = await svc.getTranslationGroup(en.id, rootAccess());
    expect(group.entries.map((e) => e.locale).sort()).toEqual(["de", "en"]);
  });

  it("creates an entry directly into a source's group via translationOf (D4)", async () => {
    const type = await makeType("blog");
    const author = await prisma.user.create({ data: { email: "a@example.test" } });
    const en = await makeEntry(type.id, "en", "about");

    const fa = await createEntryForAdmin(
      {
        contentTypeId: type.id,
        title: "درباره",
        slug: "about-fa",
        data: {},
        locale: "fa",
        translationOf: en.id,
      },
      author.id,
      rootAccess(),
    );
    expect(fa.translationGroupId).toBe(en.translationGroupId);
  });

  it("translationOf rejects a locale already in the group (409) and a cross-type source (422)", async () => {
    const type = await makeType("blog");
    const other = await makeType("news");
    const author = await prisma.user.create({ data: { email: "b@example.test" } });
    const en = await makeEntry(type.id, "en", "p");

    // A fa sister already exists → 409.
    await makeEntry(type.id, "fa", "p-fa", {}, en.translationGroupId);
    expect(
      await statusOf(() =>
        createEntryForAdmin(
          {
            contentTypeId: type.id,
            title: "x",
            slug: "x",
            data: {},
            locale: "fa",
            translationOf: en.id,
          },
          author.id,
          rootAccess(),
        ),
      ),
    ).toBe(409);

    // Source of a different content type → 422.
    expect(
      await statusOf(() =>
        createEntryForAdmin(
          {
            contentTypeId: other.id,
            title: "y",
            slug: "y",
            data: {},
            locale: "fa",
            translationOf: en.id,
          },
          author.id,
          rootAccess(),
        ),
      ),
    ).toBe(422);
  });
});
