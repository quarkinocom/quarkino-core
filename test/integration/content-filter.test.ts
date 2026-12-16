import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T3.6 — public content list AND/OR field filtering (parameterized jsonb SQL).

async function journalType() {
  const mk = (key: string, type: "TEXT" | "NUMBER") =>
    prisma.contentFieldDefinition.create({ data: { key, label: key, type } });
  const category = await mk("category", "TEXT");
  const tag = await mk("tag", "TEXT");
  const year = await mk("year", "NUMBER");
  return prisma.contentType.create({
    data: {
      key: "journal",
      name: "Journal",
      kind: "COLLECTION",
      isRoutable: true,
      fields: {
        create: [
          { fieldId: category.id, sortOrder: 0 },
          { fieldId: tag.id, sortOrder: 1 },
          { fieldId: year.id, sortOrder: 2 },
        ],
      },
    },
  });
}

describe("public content list filtering (T3.6)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    const type = await journalType();
    const entry = (slug: string, data: Prisma.InputJsonObject, published = true) =>
      prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: slug,
          slug,
          status: published ? "PUBLISHED" : "DRAFT",
          publishedAt: published ? new Date() : null,
          data,
        },
      });
    await entry("e1", { category: "bags", tag: "new", year: 2020 });
    await entry("e2", { category: "bags", tag: "sale", year: 2023 });
    await entry("e3", { category: "shoes", tag: "new", year: 2019 });
    await entry("draft", { category: "bags", tag: "new", year: 2021 }, false);
  });

  const list = (filter?: object, extra = "") => {
    const q = filter ? `filter=${encodeURIComponent(JSON.stringify(filter))}` : "";
    return app.inject({ method: "GET", url: `/content/journal?${q}${extra}` });
  };
  const slugs = (res: { json: () => { entries: { slug: string }[] } }) =>
    res
      .json()
      .entries.map((e) => e.slug)
      .sort();

  it("AC1 filters by a single field (published only; draft excluded)", async () => {
    const res = await list({ field: "category", op: "eq", value: "bags" });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(2);
    expect(slugs(res)).toEqual(["e1", "e2"]);
  });

  it("AC2 composes AND / OR / nested groups", async () => {
    const and = await list({
      and: [
        { field: "category", op: "eq", value: "bags" },
        { field: "year", op: "gte", value: 2023 },
      ],
    });
    expect(slugs(and)).toEqual(["e2"]);

    const or = await list({
      or: [
        { field: "category", op: "eq", value: "shoes" },
        { field: "tag", op: "eq", value: "sale" },
      ],
    });
    expect(slugs(or)).toEqual(["e2", "e3"]);
  });

  it("AC3 supports `in`, numeric range, and `contains`; unknown op → 400", async () => {
    expect(slugs(await list({ field: "category", op: "in", value: ["shoes"] }))).toEqual(["e3"]);
    expect(slugs(await list({ field: "year", op: "lt", value: 2020 }))).toEqual(["e3"]);
    expect(slugs(await list({ field: "tag", op: "contains", value: "sal" }))).toEqual(["e2"]);

    const bad = await list({ field: "category", op: "regex", value: "x" });
    expect(bad.statusCode).toBe(400);
  });

  it("AC4 a malicious value injects nothing (parameterized)", async () => {
    const res = await list({ field: "category", op: "eq", value: "bags' OR '1'='1" });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(0); // matched literally, injected nothing
  });

  it("rejects an unknown field via the whitelist (400), not a silent match", async () => {
    const res = await list({ field: "id', 'x", op: "eq", value: "x" });
    expect(res.statusCode).toBe(400);
  });

  it("AC5 keeps pagination + total correct under a filter", async () => {
    const res = await list({ field: "category", op: "eq", value: "bags" }, "&pageSize=1&page=1");
    expect(res.json().total).toBe(2);
    expect(res.json().entries).toHaveLength(1);
    expect(res.json().pageSize).toBe(1);
  });
});
