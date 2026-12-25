import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { buildComposedPageFixture, normalizePagePayload } =
  await import("../helpers/page-fixture.js");
const { bustPages, pageKey } = await import("../../src/lib/cache/content-page-cache.js");

/**
 * The composed page M46's rows and columns left unchanged (M46 T46.1c AC1).
 *
 * A composed page that reflows after a model change is a production incident
 * on the storefront, so the payload is held to the one captured before the
 * layout tables existed.
 *
 * The migration's backfill, which moved existing flat compositions into rows,
 * was a transformation of rows a fresh install never has; its cases (AC2, AC4,
 * AC5, and the round trip) went with it at the squash (M73 T73.6, D73.6).
 *
 * Re-captured once since, for one key added on purpose: the composed page's
 * `entry` carries `updatedAt`, the row's own last write, as every public entry
 * does since that field was added. Nothing else in the payload moved.
 */

/** The composed-page payload captured on `main` before M46 changed the model. */
const FIXTURE = "test/fixtures/page-payload-pre-m46.json";

describe("the composed page, before and after M46", () => {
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
    vi.clearAllMocks();
    // `resetDatabase` truncates tables; the composed-page cache lives in Redis
    // and survives it, so a page assembled by an earlier test file is still
    // there under the same key. Busting it is what makes this file's reading of
    // the fixture a fresh assembly rather than somebody else's leftovers.
    await bustPages([pageKey("landing", "home", "en")]);
    await buildComposedPageFixture();
  });

  it("AC1: the composed page is identical to the payload captured before the change", async () => {
    const res = await app.inject({ method: "GET", url: "/content/landing/home/page" });
    expect(res.statusCode).toBe(200);
    const actual = normalizePagePayload(res.json());
    // A deliberate contract change to the composed page — a field ADDED by a
    // later milestone — is regenerated here rather than hand-edited into the
    // JSON, on the `one-of-one-golden-master.test.ts` precedent. Awkward on
    // purpose: accepting a diff is a reviewable act, and a fixture updated
    // because it was red manufactures confidence.
    if (process.env.UPDATE_PRE_M46_FIXTURE === "1") {
      writeFileSync(FIXTURE, `${JSON.stringify(actual, null, 2)}\n`);
    }
    const expected = JSON.parse(readFileSync(FIXTURE, "utf8"));
    expect(actual).toEqual(expected);
  });
});
