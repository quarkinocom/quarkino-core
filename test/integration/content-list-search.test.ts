import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { listPublishedEntries } from "../../src/services/content/content-read.service.js";
import { listEntries } from "../../src/repositories/content/entry.repository.js";

// T17.2 — the content list `?q` upgraded from ILIKE to ranked FTS (public list
// + admin listEntries). Field/body matches, relevance order, compose-with-filter,
// prefix, injection-safety, published-only scope.

async function articleType() {
  const body = await prisma.contentFieldDefinition.create({
    data: { key: "body", label: "body", type: "TEXTAREA" },
  });
  const category = await prisma.contentFieldDefinition.create({
    data: { key: "category", label: "category", type: "TEXT" },
  });
  return prisma.contentType.create({
    data: {
      key: "article",
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
      searchable: true,
      fields: {
        create: [
          { fieldId: body.id, sortOrder: 0 },
          { fieldId: category.id, sortOrder: 1 },
        ],
      },
    },
  });
}

async function seed(typeId: string) {
  const mk = (slug: string, title: string, data: Prisma.InputJsonObject, published = true) =>
    prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title,
        slug,
        status: published ? "PUBLISHED" : "DRAFT",
        publishedAt: published ? new Date() : null,
        data,
      },
    });
  await mk("titled", "Zircon guide", { body: "nothing special", category: "guides" });
  await mk("bodied", "A plain title", { body: "the zircon is deep", category: "gems" });
  await mk("neither", "Unrelated", { body: "unrelated text", category: "gems" });
  await mk("draft", "Zircon draft", { body: "zircon zircon", category: "guides" }, false);
}

describe("content list ?q FTS (T17.2)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("AC1: matches a term in a field/body, not just the title", async () => {
    const type = await articleType();
    await seed(type.id);
    const { entries } = await listPublishedEntries("article", { q: "zircon" });
    const slugs = entries.map((e) => e.slug);
    expect(slugs).toContain("titled"); // title match
    expect(slugs).toContain("bodied"); // field/body match (ILIKE-on-title would miss)
    expect(slugs).not.toContain("neither");
  });

  it("AC2: ranks a title match above a field-only match", async () => {
    const type = await articleType();
    await seed(type.id);
    const { entries } = await listPublishedEntries("article", { q: "zircon" });
    expect(entries[0]?.slug).toBe("titled"); // weight A beats weight C
  });

  it("AC3: composes with a field filter (AND-ed)", async () => {
    const type = await articleType();
    await seed(type.id);
    const filter = JSON.stringify({ field: "category", op: "eq", value: "gems" });
    const { entries } = await listPublishedEntries("article", { q: "zircon", filter });
    expect(entries.map((e) => e.slug)).toEqual(["bodied"]); // zircon AND category=gems
  });

  it("AC5: prefix-matches the last token (as-you-type)", async () => {
    const type = await articleType();
    await seed(type.id);
    const { entries } = await listPublishedEntries("article", { q: "zirc" });
    expect(entries.map((e) => e.slug).sort()).toEqual(["bodied", "titled"]);
  });

  it("AC6: an injection-y / nonsense q is safe and returns no matches", async () => {
    const type = await articleType();
    await seed(type.id);
    const evil = await listPublishedEntries("article", { q: "') DROP TABLE entries; --" });
    // "drop"/"table"/"entries" are not in the content → empty, and no error/injection.
    expect(evil.entries).toHaveLength(0);
    expect(await prisma.entry.count()).toBe(4);

    const punct = await listPublishedEntries("article", { q: "!!!" });
    // punctuation-only → treated as no q → browse (all published).
    expect(punct.entries.length).toBe(3);
  });

  it("AC7: the public list never returns drafts via ?q", async () => {
    const type = await articleType();
    await seed(type.id);
    const { entries } = await listPublishedEntries("article", { q: "zircon" });
    expect(entries.map((e) => e.slug)).not.toContain("draft");
  });

  it("admin listEntries ?q uses FTS (finds a body match, all statuses)", async () => {
    const type = await articleType();
    await seed(type.id);
    const { items } = await listEntries({
      contentTypeId: type.id,
      q: "zircon",
      searchLocales: ["en"],
    });
    const slugs = items.map((e) => e.slug);
    expect(slugs).toContain("bodied"); // body match — ILIKE on title/slug would miss
    expect(slugs).toContain("draft"); // admin sees drafts
    // Ranked by relevance: the body-only match ("bodied", weight C) ranks last,
    // below the title matches ("draft" has title + body, "titled" has title).
    expect(slugs[slugs.length - 1]).toBe("bodied");
  });
});
