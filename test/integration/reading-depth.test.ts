import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../../src/app.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { asUser } from "../helpers/actors.js";
import {
  dedupeKeyFor,
  recordDepth,
  recordVisit,
} from "../../src/services/content/visit.service.js";
import {
  clampDepth,
  MAX_DWELL_SECONDS,
  MAX_SCROLL_DEPTH,
} from "../../src/services/content/visit-depth.js";

/**
 * 🔒 The reading-depth beacon (M66 T66.1, #427).
 *
 * A new inbound write surface that anonymous callers post numbers about
 * themselves to, delivered by a transport that is fire-and-forget, unordered,
 * retried by the browser and forgeable by anybody with a terminal. Every test
 * here is a consequence of that sentence.
 */

describe("reading depth", () => {
  let app: FastifyInstance;
  let entryId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  const seedContent = async () => {
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A piece",
        slug: "a-piece",
        urlEncode: "a-piece",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
    entryId = entry.id;
  };

  beforeEach(async () => {
    await resetDatabase();
    await seedContent();
  });

  const forEntry = () => ({
    entryId,
    locale: "en",
    userId: null,
    address: "203.0.113.9",
    userAgent: "M",
  });

  const seedVisit = async () => expect(await recordVisit(forEntry())).toBe(true);

  const visitRow = () =>
    prisma.entryVisit.findFirstOrThrow({ where: { entryId }, orderBy: { visitedAt: "desc" } });

  describe("🔴 AC 2 — every number is a claim, and claims are bounded", () => {
    it("clamps a dwell of a week and a scroll depth of 900%", () => {
      const bounded = clampDepth({ dwellSeconds: 604_800, scrollDepth: 900 });
      // A browser can claim anything. A number the server repeats without
      // bounding is a number an attacker chooses.
      expect(bounded.dwellSeconds).toBe(MAX_DWELL_SECONDS);
      expect(bounded.scrollDepth).toBe(MAX_SCROLL_DEPTH);
      expect(bounded.clamped).toBe(true);
    });

    it("clamps negatives up rather than storing them", () => {
      const bounded = clampDepth({ dwellSeconds: -5, scrollDepth: -100 });
      expect(bounded.dwellSeconds).toBe(0);
      expect(bounded.scrollDepth).toBe(0);
      expect(bounded.clamped).toBe(true);
    });

    it("records that clamping happened, so a series knows its own basis", async () => {
      await seedVisit();
      await recordDepth(forEntry(), { dwellSeconds: 999_999, scrollDepth: 50 });
      const row = await visitRow();
      expect(row.dwellSeconds).toBe(MAX_DWELL_SECONDS);
      // A figure computed from clamped values means something different from
      // one computed from reported values, and an analyst who cannot see the
      // difference reads the first as the second.
      expect(row.depthClamped).toBe(true);
    });

    it("leaves an honest claim unmarked", async () => {
      await seedVisit();
      await recordDepth(forEntry(), { dwellSeconds: 42, scrollDepth: 60 });
      const row = await visitRow();
      expect(row.dwellSeconds).toBe(42);
      expect(row.depthClamped).toBe(false);
    });

    it("treats a value that is not a number as NOT REPORTED, never as zero", () => {
      // "Not reported" and "reported as none" are different facts. A fold that
      // cannot tell them apart counts every silent client as a reader who
      // bounced immediately.
      for (const bad of [NaN, Infinity, null, undefined, "80"]) {
        expect(clampDepth({ scrollDepth: bad as number }).scrollDepth).toBeNull();
      }
      expect(clampDepth({ scrollDepth: 0 }).scrollDepth).toBe(0);
    });
  });

  describe("🔴 AC 3, 4, 5 — duplicated, reordered, and never additive", () => {
    it("is idempotent: the same beacon twice leaves what one left", async () => {
      await seedVisit();
      await recordDepth(forEntry(), { dwellSeconds: 30, scrollDepth: 40 });
      await recordDepth(forEntry(), { dwellSeconds: 30, scrollDepth: 40 });
      const row = await visitRow();
      // The natural implementation of "how long did they stay" is `+=`, and the
      // unload transport turns `+=` into a measurement of the reader's network.
      expect(row.dwellSeconds).toBe(30);
      expect(row.scrollDepth).toBe(40);
    });

    it("keeps the MAXIMUM reached, not the latest reported", async () => {
      await seedVisit();
      await recordDepth(forEntry(), { dwellSeconds: 10, scrollDepth: 80 });
      await recordDepth(forEntry(), { dwellSeconds: 20, scrollDepth: 30 });
      const row = await visitRow();
      // A reader who scrolls back up has still read that far.
      expect(row.scrollDepth).toBe(80);
      expect(row.dwellSeconds).toBe(20);
    });

    it("gives the same answer whatever order they arrive in", async () => {
      await seedVisit();
      await recordDepth(forEntry(), { scrollDepth: 90 });
      await recordDepth(forEntry(), { scrollDepth: 25 });
      const descending = (await visitRow()).scrollDepth;

      await resetDatabase();
      await seedContent();
      await seedVisit();
      await recordDepth(forEntry(), { scrollDepth: 25 });
      await recordDepth(forEntry(), { scrollDepth: 90 });

      // The unload transport does not guarantee ordering, so the result must
      // not depend on it.
      expect((await visitRow()).scrollDepth).toBe(descending);
      expect(descending).toBe(90);
    });
  });

  describe("🔴 a beacon never creates a visit", () => {
    it("changes nothing when there is no visit to attach to", async () => {
      expect(await recordDepth(forEntry(), { scrollDepth: 100 })).toBe(false);
      // Otherwise a client could inflate an entry's read count by posting
      // progress for a page it never opened.
      expect(await prisma.entryVisit.count({ where: { entryId } })).toBe(0);
    });

    it("writes nothing when the claim carries no usable figure", async () => {
      await seedVisit();
      expect(await recordDepth(forEntry(), {})).toBe(false);
      expect((await visitRow()).dwellSeconds).toBeNull();
    });
  });

  describe("🔒 AC 6 — no new identifier", () => {
    it("keys a signed-in reader by their account and an anonymous one by the rotating hash", async () => {
      const anonymous = await dedupeKeyFor(forEntry());
      const signedIn = await dedupeKeyFor({ ...forEntry(), userId: "user_1" });
      expect(signedIn).toBe("u:user_1");
      expect(anonymous).toMatch(/^v:/);
      // The beacon reuses the visit's own derivation. A second one here would
      // be a second way to recognise a visitor, added to a feature about
      // paragraphs.
      expect(anonymous).not.toBe(signedIn);
    });

    it("is not recorded at all for a reader with neither an account nor an address", async () => {
      expect(await dedupeKeyFor({ ...forEntry(), address: null })).toBeNull();
      expect(await recordDepth({ ...forEntry(), address: null }, { scrollDepth: 50 })).toBe(false);
    });
  });

  describe("the endpoint", () => {
    const post = (slug: string, body: unknown, cookie?: string) =>
      app.inject({
        method: "POST",
        url: `/content/article/${slug}/depth`,
        // The same address the seeded visit was keyed by: the beacon derives
        // its dedupe key from the request, exactly as the read did.
        remoteAddress: "203.0.113.9",
        ...(cookie ? { headers: { cookie } } : {}),
        payload: body as Record<string, unknown>,
      });

    it("answers 204 and records against the existing visit", async () => {
      await seedVisit();
      const res = await post("a-piece", { dwellSeconds: 12, scrollDepth: 75 });
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe("");
      expect((await visitRow()).scrollDepth).toBe(75);
    });

    it("answers 204 even when there was nothing to attach it to", async () => {
      // The distinction is deliberately not exposed: answering it would tell a
      // caller whether their earlier read was counted, which probes the dedupe
      // window and the salt behind it.
      expect((await post("a-piece", { scrollDepth: 10 })).statusCode).toBe(204);
    });

    it("🔒 AC 8 — refuses a beacon for something the caller may not read", async () => {
      expect((await post("no-such-piece", { scrollDepth: 10 })).statusCode).toBe(404);
    });

    it("refuses a body the schema does not allow", async () => {
      // 86_401 is past the schema's own ceiling; the clamp handles what the
      // schema admits, and the schema refuses what is not even plausible.
      expect((await post("a-piece", { dwellSeconds: 86_401 })).statusCode).toBe(400);
      expect((await post("a-piece", { somethingElse: 1 })).statusCode).toBe(400);
    });

    it("keys a signed-in reader's beacon by their account", async () => {
      const { cookie, id } = await asUser(app);
      expect(await recordVisit({ ...forEntry(), userId: id })).toBe(true);
      expect((await post("a-piece", { scrollDepth: 66 }, cookie)).statusCode).toBe(204);
      const row = await prisma.entryVisit.findFirstOrThrow({ where: { entryId, userId: id } });
      expect(row.scrollDepth).toBe(66);
      expect(row.dedupeKey).toBe(`u:${id}`);
    });
  });
});
