import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M28 T28.3 — Entry sisterhood + url-key. A fresh entry auto-gets its own
 * translation group (D4) and a title-derived url-key (D5); the repo helpers
 * resolve sisters and fetch by url-key; a same-title entry gets a suffixed key.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const repo = await import("../../src/repositories/content/entry.repository.js");
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function makeType(key: string) {
  return prisma.contentType.create({ data: { key, name: key, kind: "COLLECTION" } });
}

describe("Entry sisterhood + url-key (M28 T28.3)", () => {
  beforeEach(async () => resetDatabase());
  afterAll(async () => resetDatabase());

  it("auto-assigns a singleton translation group + derives a url-key on create (D4/D5)", async () => {
    const type = await makeType("blog");
    const author = await prisma.user.create({ data: { email: "a@example.test" } });

    const entry = await createEntryForAdmin(
      { contentTypeId: type.id, title: "Hello World", slug: "hello-world", data: {} },
      author.id,
      rootAccess(),
    );

    expect(entry.urlEncode).toBe("Hello-World");
    expect(entry.translationGroupId).toBeTruthy();
    const sisters = await repo.findSisters(entry.translationGroupId);
    expect(sisters.map((s) => s.id)).toEqual([entry.id]);
  });

  it("suffixes the url-key when a same-title entry already exists in scope", async () => {
    const type = await makeType("blog");
    const author = await prisma.user.create({ data: { email: "b@example.test" } });

    const first = await createEntryForAdmin(
      { contentTypeId: type.id, title: "Guide", slug: "guide", data: {} },
      author.id,
      rootAccess(),
    );
    const second = await createEntryForAdmin(
      { contentTypeId: type.id, title: "Guide", slug: "guide-2", data: {} },
      author.id,
      rootAccess(),
    );

    expect(first.urlEncode).toBe("Guide");
    expect(second.urlEncode).toBe("Guide-2");
  });

  it("resolves sisters across locales within a group", async () => {
    const type = await makeType("page");
    const en = await repo.createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "About",
      slug: "about",
      urlEncode: "About",
      locale: "en",
      data: {},
    });
    // fa sister joins the en entry's group (T28.4 will expose this via the API).
    const fa = await repo.createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "درباره",
      slug: "about",
      urlEncode: "%D8%AF%D8%B1%D8%A8%D8%A7%D8%B1%D9%87",
      locale: "fa",
      data: {},
      translationGroupId: en.translationGroupId,
    });

    const sisters = await repo.findSisters(en.translationGroupId);
    expect(sisters.map((s) => s.locale).sort()).toEqual(["en", "fa"]);

    const faSister = await repo.findSisterInLocale(en.translationGroupId, "fa");
    expect(faSister?.id).toBe(fa.id);
  });

  it("fetches an entry by its url-key within a (type, locale)", async () => {
    const type = await makeType("page");
    const en = await repo.createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "About",
      slug: "about",
      urlEncode: "About",
      locale: "en",
      status: "PUBLISHED",
      data: {},
    });

    const found = await repo.findEntryByUrlEncode(type.id, "About", "en", { publishedOnly: true });
    expect(found?.id).toBe(en.id);
    const miss = await repo.findEntryByUrlEncode(type.id, "nope", "en");
    expect(miss).toBeNull();
  });

  it("lists taken url-keys in a scope for collision-free generation", async () => {
    const type = await makeType("page");
    await repo.createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "A",
      slug: "a",
      urlEncode: "A",
      locale: "en",
      data: {},
    });
    await repo.createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "B",
      slug: "b",
      urlEncode: "B",
      locale: "en",
      data: {},
    });
    const keys = await repo.listUrlEncodesForType(type.id, "en");
    expect(keys.sort()).toEqual(["A", "B"]);
  });
});
