import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * POST /admin/entries/{id}/publish, round 2 of #14: F-615, F-616. Both findings were
 * fixed before this round (the route declares 400; the reference refusal answers message
 * keys with parameters), so these tests pin what is already true.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { pageType, entryOf } = await import("../../helpers/editorial-r2.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

describe("POST /admin/entries/{id}/publish — F-615: the 400 it answers is declared", () => {
  it("F-615: the published contract lists 400 for the publish route", async () => {
    const doc = app.swagger() as unknown as {
      paths: Record<string, Record<string, { responses: object }>>;
    };
    expect(Object.keys(doc.paths["/admin/entries/{id}/publish"]!.post!.responses)).toContain("400");
  });
});

describe("POST /admin/entries/{id}/publish — F-616: a refused reference is a message key with parameters", () => {
  it("F-616: the per-field reason is keyed, named with the title, and translated", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const draft = await entryOf(type.id, { title: "Unfinished hub" });
    const entry = await entryOf(type.id);
    await prisma.entryReference.create({
      data: { fromEntryId: entry.id, toEntryId: draft.id, fieldKey: "target", sortOrder: 0 },
    });
    const publish = (language: string) =>
      app.inject({
        method: "POST",
        url: `/admin/entries/${entry.id}/publish`,
        headers: { cookie: admin.cookie, "accept-language": language },
      });
    const en = await publish("en");
    expect(en.statusCode, en.body.slice(0, 300)).toBe(422);
    const details = en.json().error.details;
    expect(details.fieldKeys.target).toBe("reference.entries_not_published");
    expect(details.fields.target).toBe("Not published yet: Unfinished hub.");
    const fa = await publish("fa");
    expect(fa.json().error.details.fields.target).toContain("Unfinished hub");
    expect(fa.json().error.details.fields.target).not.toContain("Not published");
    // Nothing was published by either refusal.
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe(
      "DRAFT",
    );
  });
});
