import { beforeAll, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";

// T17.5 — a perf guard: the entry + term FTS queries must be served by their GIN
// indexes, not a sequential scan. On a tiny test table the planner would pick a
// seq scan regardless, so we disable seq scans for the session and assert the
// plan still resolves via the GIN index (proving the index is usable for these
// predicates — a future change that breaks index-compatibility would seq-scan).

describe("search FTS uses the GIN index (T17.5)", () => {
  beforeAll(async () => {
    await resetDatabase();
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", searchable: true },
    });
    await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Sapphire", slug: "s", status: "PUBLISHED", data: {} },
    });
    const tax = await prisma.taxonomy.create({ data: { key: "gems", name: "Gems" } });
    await prisma.term.create({ data: { taxonomyId: tax.id, name: "Sapphire", slug: "sapphire" } });
  });

  it("entry FTS predicate uses entries_search_vector_gin_idx", async () => {
    // The SET LOCAL + EXPLAIN must run on the SAME connection → the tx client.
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
      const rows = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
        `EXPLAIN SELECT id FROM entries
         WHERE search_vector @@ to_tsquery(content_search_config('en'), 'sapphire:*')`,
      );
      return rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toMatch(/entries_search_vector_gin_idx/);
  });

  it("term FTS predicate uses terms_search_vector_gin_idx", async () => {
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
      const rows = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
        `EXPLAIN SELECT id FROM terms
         WHERE search_vector @@ to_tsquery('simple', 'sapphire:*')`,
      );
      return rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toMatch(/terms_search_vector_gin_idx/);
  });
});
