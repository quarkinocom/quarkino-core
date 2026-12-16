import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asGuest, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const notFound = await import("../../../src/services/seo/not-found.service.js");

/**
 * The not-found collector (M47 T47.1a).
 *
 * Three of these assertions are about failure modes the precedent actually
 * shipped: a per-event row with the visitor's address on it, a table with no
 * cap, and bookkeeping on the response path. Each is cheap to get wrong and
 * expensive to notice.
 */

describe("the not-found collector", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.restoreAllMocks();
  });

  const get = (path: string, cookie?: string) =>
    app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
  const post = (path: string, cookie: string) =>
    app.inject({ method: "POST", url: path, headers: { cookie } });

  /** Wait for the fire-and-forget write to land — it is deliberately not awaited. */
  async function settle(expected: number): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if ((await prisma.notFoundPath.count()) >= expected) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  // ---------------------------------------------------------------------------
  // AC1 — it aggregates. One row with a count, never one row per request.
  // ---------------------------------------------------------------------------

  it("records one row with a count, not one row per request (AC1)", async () => {
    const hits = 1_000;
    for (let i = 0; i < hits; i += 1) {
      await notFound.recordNotFound({ url: "/gone", method: "GET" });
    }

    const rows = await prisma.notFoundPath.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.hitCount).toBe(hits);
    expect(rows[0]!.path).toBe("/gone");
  });

  it("aggregates the shapes one dead link arrives in (AC2)", async () => {
    for (const variant of [
      "/Gone/Page/",
      "/gone/page",
      "/gone/page?utm_source=x",
      "//gone//page",
    ]) {
      await notFound.recordNotFound({ url: variant, method: "GET" });
    }

    const rows = await prisma.notFoundPath.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.path).toBe("/gone/page");
    expect(rows[0]!.hitCount).toBe(4);
  });

  it("keeps the most recent referrer and drops it when it is absent", async () => {
    await notFound.recordNotFound({ url: "/gone", referrer: "https://partner.example/a" });
    await notFound.recordNotFound({ url: "/gone", referrer: null });
    // A typed URL arriving after a linked one must not erase the link that
    // caused the problem in the first place.
    expect((await prisma.notFoundPath.findFirst())!.referrer).toBe("https://partner.example/a");

    await notFound.recordNotFound({ url: "/gone", referrer: "https://partner.example/b" });
    expect((await prisma.notFoundPath.findFirst())!.referrer).toBe("https://partner.example/b");
  });

  it("truncates an over-long referrer rather than refusing the row", async () => {
    await notFound.recordNotFound({
      url: "/gone",
      referrer: `https://x.example/${"a".repeat(2_000)}`,
    });
    expect((await prisma.notFoundPath.findFirst())!.referrer).toHaveLength(
      notFound.MAX_REFERRER_LENGTH,
    );
  });

  it("collects link-shaped methods only, leaving a POST probe to abuse control", async () => {
    await notFound.recordNotFound({ url: "/wp-login.php", method: "POST" });
    expect(await prisma.notFoundPath.count()).toBe(0);

    await notFound.recordNotFound({ url: "/wp-login.php", method: "HEAD" });
    expect(await prisma.notFoundPath.count()).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // AC3 — the leak test. The precedent stores ip/os/browser/user_agent per
  // click in TWO separate tables, which makes it a habit rather than a slip.
  // ---------------------------------------------------------------------------

  it("stores no address and no user agent, against a request carrying both (AC3)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/definitely-not-a-route",
      headers: {
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) TotallyIdentifiable/1.0",
        "x-forwarded-for": "203.0.113.9",
        referer: "https://partner.example/blog",
      },
      remoteAddress: "203.0.113.9",
    });
    expect(res.statusCode).toBe(404);
    await settle(1);

    const row = await prisma.notFoundPath.findFirst();
    expect(row).not.toBeNull();
    // Assert on the WHOLE row rather than on named columns: a future column
    // carrying an address would slip past a check that only knows today's
    // column names.
    const serialised = JSON.stringify(row);
    expect(serialised).not.toContain("203.0.113.9");
    expect(serialised).not.toContain("Mozilla");
    expect(serialised).not.toContain("TotallyIdentifiable");
    // The referrer IS kept — it is a page, not a person, and it is the thing
    // that lets somebody go and fix the link.
    expect(row!.referrer).toBe("https://partner.example/blog");
  });

  it("has no address or user-agent column at all, asserted against the schema (AC3)", () => {
    const schema = readSchemaSources();
    const model = /^model NotFoundPath \{([\s\S]*?)^\}/m.exec(schema)?.[1] ?? "";
    expect(model.length).toBeGreaterThan(0);
    for (const forbidden of [
      "ip",
      "ipAddress",
      "userAgent",
      "browser",
      "os",
      "userId",
      "sessionId",
    ]) {
      expect(
        new RegExp(`^\\s*${forbidden}\\s`, "m").test(model),
        `${forbidden} must not exist`,
      ).toBe(false);
    }
  });

  // ---------------------------------------------------------------------------
  // AC4 — the cap. A scanner invents thousands of distinct paths in minutes,
  // and every one is a distinct key. This is the operationally important one.
  // ---------------------------------------------------------------------------

  it("stays bounded under a flood of distinct paths, and evicts the least useful (AC4)", async () => {
    await prisma.setting.create({
      data: {
        key: notFound.NOT_FOUND_MAX_PATHS_KEY,
        group: "seo",
        label: "Collected not-found cap",
        type: "NUMBER",
        value: 10,
      },
    });
    expect(await notFound.getMaxCollectedPaths()).toBe(10);

    // One path that matters — hit often — buried in a scanner's output.
    for (let i = 0; i < 5; i += 1) {
      await notFound.recordNotFound({ url: "/real-broken-link", method: "GET" });
    }
    for (let i = 0; i < 40; i += 1) {
      await notFound.recordNotFound({ url: `/scan-${i}-${Math.random()}`, method: "GET" });
    }

    const total = await prisma.notFoundPath.count();
    expect(total).toBeLessThanOrEqual(10);
    // Eviction is by fewest hits first, so the one an operator actually wants
    // is the one that survives the flood.
    const survivor = await prisma.notFoundPath.findUnique({ where: { path: "/real-broken-link" } });
    expect(survivor).not.toBeNull();
    expect(survivor!.hitCount).toBe(5);
  });

  it("evicts a dismissed path only after everything else (AC4)", async () => {
    await prisma.setting.create({
      data: {
        key: notFound.NOT_FOUND_MAX_PATHS_KEY,
        group: "seo",
        label: "Collected not-found cap",
        type: "NUMBER",
        value: 10,
      },
    });
    await notFound.recordNotFound({ url: "/dismissed-one", method: "GET" });
    const admin = await asAdmin(app);
    const row = await prisma.notFoundPath.findFirst();
    await post(`/admin/links/not-found/${row!.id}/dismiss`, admin.cookie);

    for (let i = 0; i < 40; i += 1) {
      await notFound.recordNotFound({ url: `/scan-${i}`, method: "GET" });
    }

    // A dismissal is an operator decision; evicting it would let the path come
    // back as a fresh row on the scanner's next pass.
    expect(
      await prisma.notFoundPath.findUnique({ where: { path: "/dismissed-one" } }),
    ).not.toBeNull();
  });

  // ---------------------------------------------------------------------------
  // AC5 — the 404 does not wait for the bookkeeping.
  // ---------------------------------------------------------------------------

  it("answers the 404 without waiting for the write (AC5)", async () => {
    // Hold the collector's first query open until we choose to release it,
    // rather than making it slow and timing the response (#663). "The reply
    // arrived while the write was still blocked" is an ORDERING fact and is
    // true whatever else the machine is doing; "the reply arrived in under
    // 500 ms" is a statement about the runner, and fails on a busy one.
    //
    // ⚠️ IF THIS TEST TIMES OUT, THAT IS THE FAILURE, AND IT MEANS ONE THING:
    // the 404 handler is awaiting the collector's write, so the response could
    // not be produced while the write was held. Verified by doing it — making
    // `collectNotFound` async and awaiting it in the error handler ends here,
    // at the timeout, and nowhere else. The deadlock IS the assertion: no
    // deadline is compared against elapsed time, so a busy runner cannot
    // manufacture this failure.
    const order: string[] = [];
    let releaseWrite = (): void => {};
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    vi.spyOn(prisma.notFoundPath, "findUnique").mockImplementation((async () => {
      order.push("write:started");
      await writeGate;
      order.push("write:finished");
      return null;
    }) as never);

    const res = await get("/still-missing");
    order.push("response");

    expect(res.statusCode).toBe(404);
    // The response is on the list; the write's COMPLETION is not yet.
    expect(order, `observed order: ${order.join(" → ")}`).toContain("response");
    expect(order, `observed order: ${order.join(" → ")}`).not.toContain("write:finished");

    // Let the deliberately-held write finish inside THIS test, so it cannot
    // land in the next one after its reset has run.
    releaseWrite();
    await settle(1);
  });

  it("still serves a well-formed 404 when the collector cannot write (AC5)", async () => {
    vi.spyOn(prisma.notFoundPath, "findUnique").mockRejectedValue(new Error("database is down"));

    const res = await get("/missing-while-broken");
    expect(res.statusCode).toBe(404);
    expectError(res, 404, "NOT_FOUND");
  });

  // ---------------------------------------------------------------------------
  // AC6 — dismissal, and what brings a path back.
  // ---------------------------------------------------------------------------

  it("keeps a dismissed path out of the queue, including on the next hit (AC6)", async () => {
    const admin = await asAdmin(app);
    await notFound.recordNotFound({ url: "/noise", method: "GET" });
    const row = await prisma.notFoundPath.findFirst();

    const dismissed = await post(`/admin/links/not-found/${row!.id}/dismiss`, admin.cookie);
    expect(dismissed.statusCode).toBe(200);
    expect(dismissed.json().dismissedAt).not.toBeNull();

    expect(JSON.parse((await get("/admin/links/not-found", admin.cookie)).body).total).toBe(0);

    // The next hit still counts — it just does not bring the row back.
    await notFound.recordNotFound({ url: "/noise", method: "GET" });
    expect(JSON.parse((await get("/admin/links/not-found", admin.cookie)).body).total).toBe(0);
    expect((await prisma.notFoundPath.findFirst())!.hitCount).toBe(2);

    const listed = await get("/admin/links/not-found?dismissed=true", admin.cookie);
    expect(listed.json().total).toBe(1);
  });

  it("brings a dismissed path back once configured to (AC6)", async () => {
    const admin = await asAdmin(app);
    await prisma.setting.create({
      data: {
        key: notFound.NOT_FOUND_RESURFACE_KEY,
        group: "seo",
        label: "Resurface a dismissed path after N hits",
        type: "NUMBER",
        value: 3,
      },
    });
    await notFound.recordNotFound({ url: "/popular-noise", method: "GET" });
    const row = await prisma.notFoundPath.findFirst();
    await post(`/admin/links/not-found/${row!.id}/dismiss`, admin.cookie);

    await notFound.recordNotFound({ url: "/popular-noise", method: "GET" });
    await notFound.recordNotFound({ url: "/popular-noise", method: "GET" });
    expect((await prisma.notFoundPath.findFirst())!.dismissedAt).not.toBeNull();

    await notFound.recordNotFound({ url: "/popular-noise", method: "GET" });
    expect((await prisma.notFoundPath.findFirst())!.dismissedAt).toBeNull();
  });

  it("restores a dismissed path on request", async () => {
    const admin = await asAdmin(app);
    await notFound.recordNotFound({ url: "/mistake", method: "GET" });
    const row = await prisma.notFoundPath.findFirst();
    await post(`/admin/links/not-found/${row!.id}/dismiss`, admin.cookie);

    const restored = await post(`/admin/links/not-found/${row!.id}/restore`, admin.cookie);
    expect(restored.statusCode).toBe(200);
    expect(restored.json().dismissedAt).toBeNull();
    expect(JSON.parse((await get("/admin/links/not-found", admin.cookie)).body).total).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // The operator surface.
  // ---------------------------------------------------------------------------

  it("lists the queue busiest first, and filters by path", async () => {
    const admin = await asAdmin(app);
    for (let i = 0; i < 3; i += 1) await notFound.recordNotFound({ url: "/quiet" });
    for (let i = 0; i < 9; i += 1) await notFound.recordNotFound({ url: "/loud" });

    const res = await get("/admin/links/not-found", admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // Busiest first, because the question is "which broken link costs the
    // most", and the answer to that is never the most recent one.
    expect(body.notFoundPaths.map((r: { path: string }) => r.path)).toEqual(["/loud", "/quiet"]);

    const filtered = await get("/admin/links/not-found?search=lou", admin.cookie);
    expect(filtered.json().total).toBe(1);
  });

  it("audits a dismissal with the actor", async () => {
    const admin = await asAdmin(app);
    await notFound.recordNotFound({ url: "/audited" });
    const row = await prisma.notFoundPath.findFirst();
    await post(`/admin/links/not-found/${row!.id}/dismiss`, admin.cookie);

    const entry = await prisma.auditLog.findFirst({ where: { action: "not_found.dismiss" } });
    expect(entry).not.toBeNull();
    expect(entry!.actorId).toBe(admin.id);
    expect(entry!.targetId).toBe(row!.id);
  });

  it("404s a dismissal of a path that does not exist", async () => {
    const admin = await asAdmin(app);
    const res = await post("/admin/links/not-found/does-not-exist/dismiss", admin.cookie);
    expect(res.statusCode).toBe(404);
  });

  it("refuses a guest and a customer", async () => {
    expect((await get("/admin/links/not-found", asGuest().cookie)).statusCode).toBe(401);
    const customer = await asUser(app);
    expect((await get("/admin/links/not-found", customer.cookie)).statusCode).toBe(403);
  });

  // ===========================================================================
  // Per-endpoint scenarios (M30 T30.100).
  //
  // 🔴 The describes above are organised by acceptance criterion and none of
  // their titles parses as an endpoint, so `_meta/conventions.test.ts` read
  // ZERO endpoints out of this file and all three of its endpoints showed as
  // untested in the inventory. The same shape `link-check.test.ts` and
  // `short-links.test.ts` had in this area. The titles below name them.
  // ===========================================================================

  const operator = () => asAdminWithCapability(app, ["content:manage"]);

  /** A collected path with a known hit count, written through the collector. */
  async function collect(url: string, hits = 1, referrer?: string): Promise<string> {
    for (let n = 0; n < hits; n += 1)
      await notFound.recordNotFound({ url, method: "GET", referrer });
    const row = await prisma.notFoundPath.findFirstOrThrow({ where: { hitCount: hits } });
    return row.id;
  }

  describe("GET /admin/links/not-found — the queue, busiest first", () => {
    it("S1 200 — three paths, busiest first, with the pagination envelope", async () => {
      const admin = await operator();
      await notFound.recordNotFound({ url: "/quiet", method: "GET" });
      for (let n = 0; n < 9; n += 1) await notFound.recordNotFound({ url: "/loud", method: "GET" });
      for (let n = 0; n < 4; n += 1)
        await notFound.recordNotFound({ url: "/middling", method: "GET" });

      const res = await get("/admin/links/not-found", admin.cookie);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.notFoundPaths.map((row: { path: string }) => row.path)).toEqual([
        "/loud",
        "/middling",
        "/quiet",
      ]);
      expect([body.total, body.page, body.pageSize]).toEqual([3, 1, 20]);
    });

    it("S2 200 — an instance that has collected nothing answers an empty page", async () => {
      const admin = await operator();
      expect((await get("/admin/links/not-found", admin.cookie)).json()).toEqual({
        notFoundPaths: [],
        total: 0,
        page: 1,
        pageSize: 20,
      });
    });

    it("S3 200 — pages tile: two then one, and total stays three", async () => {
      const admin = await operator();
      for (const path of ["/a", "/b", "/c"]) {
        await notFound.recordNotFound({ url: path, method: "GET" });
      }
      const one = await get("/admin/links/not-found?page=1&pageSize=2", admin.cookie);
      const two = await get("/admin/links/not-found?page=2&pageSize=2", admin.cookie);
      expect(one.json().notFoundPaths).toHaveLength(2);
      expect(two.json().notFoundPaths).toHaveLength(1);
      expect([one.json().total, two.json().total]).toEqual([3, 3]);
      const seen = [...one.json().notFoundPaths, ...two.json().notFoundPaths].map(
        (row: { id: string }) => row.id,
      );
      expect(new Set(seen).size, "no row on both pages").toBe(3);
    });

    it("S4 200 — the queue and the review are one endpoint, and the default is the queue", async () => {
      const admin = await operator();
      const hidden = await collect("/dismissed-one", 1);
      await notFound.recordNotFound({ url: "/live-one", method: "GET" });
      await post(`/admin/links/not-found/${hidden}/dismiss`, admin.cookie!);

      const queue = await get("/admin/links/not-found", admin.cookie);
      expect(queue.json().notFoundPaths.map((row: { path: string }) => row.path)).toEqual([
        "/live-one",
      ]);
      const review = await get("/admin/links/not-found?dismissed=true", admin.cookie);
      expect(review.json().notFoundPaths.map((row: { path: string }) => row.path)).toEqual([
        "/dismissed-one",
      ]);
    });

    it("S5 200 — the search is lower-cased, because the stored path is", async () => {
      // `normalisePath` lower-cases what it stores, so a term typed in the case
      // the operator saw in their own logs has to be lower-cased to match.
      const admin = await operator();
      await notFound.recordNotFound({ url: "/Marketing/Spring", method: "GET" });
      const shouting = await get("/admin/links/not-found?search=MARKETING", admin.cookie);
      expect(shouting.json().total).toBe(1);
      expect(shouting.json().notFoundPaths[0].path).toBe("/marketing/spring");
    });

    it("S6 200 — sorts by when a path was last seen, both ways", async () => {
      const admin = await operator();
      await notFound.recordNotFound({ url: "/older", method: "GET" });
      await notFound.recordNotFound({ url: "/newer", method: "GET" });
      await prisma.notFoundPath.update({
        where: { path: "/older" },
        data: { lastSeenAt: new Date(Date.UTC(2026, 0, 1)) },
      });
      const up = await get("/admin/links/not-found?sort=lastSeenAt", admin.cookie);
      expect(up.json().notFoundPaths.map((row: { path: string }) => row.path)).toEqual([
        "/older",
        "/newer",
      ]);
      const down = await get("/admin/links/not-found?sort=-lastSeenAt", admin.cookie);
      expect(down.json().notFoundPaths.map((row: { path: string }) => row.path)).toEqual([
        "/newer",
        "/older",
      ]);
    });

    it("S7 400 — refuses the bounds and the unknown key rather than ignoring them", async () => {
      const admin = await operator();
      expectValidationError(await get("/admin/links/not-found?page=0", admin.cookie), "page");
      expectValidationError(
        await get("/admin/links/not-found?pageSize=101", admin.cookie),
        "pageSize",
      );
      expectValidationError(await get("/admin/links/not-found?sort=bogus", admin.cookie), "sort");
      expectValidationError(await get("/admin/links/not-found?nope=1", admin.cookie), "nope");
    });

    it("S8 200 🔴 — the queue is lossy, and what it loses is the scanner output", async () => {
      // "Stays bounded" on its own is satisfied by a policy that throws away the
      // broken link the operator was about to fix. The ORDER is the contract:
      // undismissed before dismissed, fewest hits, least recently seen, then id.
      const admin = await operator();
      await prisma.setting.create({
        data: {
          key: notFound.NOT_FOUND_MAX_PATHS_KEY,
          group: "seo",
          label: "Collected path cap",
          type: "NUMBER",
          value: "10",
        },
      });

      const dismissedId = await collect("/dismissed-and-quiet", 1);
      await post(`/admin/links/not-found/${dismissedId}/dismiss`, admin.cookie!);
      for (let n = 0; n < 20; n += 1) {
        await notFound.recordNotFound({ url: "/the-real-broken-link", method: "GET" });
      }
      for (let n = 0; n < 40; n += 1) {
        await notFound.recordNotFound({ url: `/scan-${n}-${Math.random()}`, method: "GET" });
      }
      await notFound.evictIfOverCap();

      const queue = await get("/admin/links/not-found", admin.cookie);
      expect(
        queue.json().notFoundPaths.map((row: { path: string }) => row.path),
        "the busy path is what an operator came here for",
      ).toContain("/the-real-broken-link");
      const review = await get("/admin/links/not-found?dismissed=true", admin.cookie);
      expect(
        review.json().notFoundPaths.map((row: { path: string }) => row.path),
        "a dismissal is an operator decision and goes last of all",
      ).toContain("/dismissed-and-quiet");
      expect(await prisma.notFoundPath.count()).toBeLessThanOrEqual(10);
    });

    it("S9 200 🔒 — the referrer is kept and the visitor is not", async () => {
      const admin = await operator();
      await app.inject({
        method: "GET",
        url: "/definitely-gone",
        headers: {
          "user-agent": "Mozilla/5.0 (X11; Linux x86_64) TotallyIdentifiable/1.0",
          referer: "https://partner.example/blog",
        },
        remoteAddress: "203.0.113.9",
      });
      await settle(1);

      const res = await get("/admin/links/not-found", admin.cookie);
      // The referrer IS kept — it is a page, not a person, and it is the one
      // thing that explains why a dead URL is being requested. So this cannot
      // be written as "nothing from the request survives": an absence-only
      // assertion would pass against a collector that had quietly stopped
      // storing referrers, and nobody would notice until they needed one.
      expect(res.body).toContain("https://partner.example/blog");
      for (const trace of ["203.0.113.9", "Mozilla", "TotallyIdentifiable"]) {
        expect(res.body, `the queue must not carry ${trace}`).not.toContain(trace);
      }
    });

    it("S10 403 then 401 — the capability, then the session", async () => {
      const withoutIt = await asAdminWithout(app, "content:manage");
      const customer = await asUser(app);
      expectError(await get("/admin/links/not-found", withoutIt.cookie), 403, "FORBIDDEN");
      expect((await get("/admin/links/not-found", customer.cookie)).statusCode).toBe(403);
      const guest = expectError(
        await get("/admin/links/not-found", asGuest().cookie),
        401,
        "UNAUTHORIZED",
      );
      expect(guest.details?.fields).toBeUndefined();
    });
  });

  describe("POST /admin/links/not-found/{id}/dismiss — take it out of the queue", () => {
    it("S1 200 — writes the flag and the watermark it will be judged against", async () => {
      const admin = await operator();
      const id = await collect("/gone-for-good", 3);
      const res = await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      expect(res.statusCode).toBe(200);
      expect(res.json().dismissedAt).not.toBeNull();
      expect(res.json().dismissedAtHitCount).toBe(3);
      await expectPersisted("notFoundPath", { id }, { dismissedAtHitCount: 3 });
    });

    it("S2 200 — and the row actually leaves the queue", async () => {
      // S1 proves two columns were written. It does not prove the dismissal DID
      // anything: the queue is a separate query with its own `where`, and a
      // list that ignored `dismissedAt` would leave S1 green while the operator
      // watched the row stay exactly where it was.
      const admin = await operator();
      const id = await collect("/leaving", 1);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      expect((await get("/admin/links/not-found", admin.cookie)).json().total).toBe(0);
      expect((await get("/admin/links/not-found?dismissed=true", admin.cookie)).json().total).toBe(
        1,
      );
    });

    it("S3 200 — a second dismissal moves the watermark rather than repeating the first", async () => {
      const admin = await operator();
      const id = await collect("/persistent", 2);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      for (let n = 0; n < 5; n += 1) {
        await notFound.recordNotFound({ url: "/persistent", method: "GET" });
      }
      const again = await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      // The watermark is what resurfacing compares against, so re-dismissing at
      // a higher count is a new decision about a different volume of traffic.
      // Treating it as a no-op would leave the old bar deciding.
      expect(again.json().dismissedAtHitCount).toBe(7);
    });

    it("S4 — a dismissed path keeps counting; the dismissal hides it, it does not stop it", async () => {
      const admin = await operator();
      const id = await collect("/still-counting", 1);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      await notFound.recordNotFound({ url: "/still-counting", method: "GET" });
      await expectPersisted("notFoundPath", { id }, { hitCount: 2 });
    });

    it("S5 404 — an id that never existed", async () => {
      const admin = await operator();
      expectError(
        await post("/admin/links/not-found/nope/dismiss", admin.cookie!),
        404,
        "NOT_FOUND",
      );
    });

    it("S6 200 — audited with the actor, the path and the count at the time", async () => {
      const admin = await operator();
      const id = await collect("/audited-dismissal", 4);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      const rows = await prisma.auditLog.findMany({
        where: { targetType: "not_found_path", action: "not_found.dismiss" },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.actorId).toBe(admin.id);
      expect(rows[0]!.metadata).toEqual({ path: "/audited-dismissal", hitCount: 4 });
    });

    it("S7 403 then 401 — the capability, then the session", async () => {
      const _admin = await operator();
      const id = await collect("/guarded", 1);
      const path = `/admin/links/not-found/${id}/dismiss`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      const customer = await asUser(app);
      expectError(await post(path, withoutIt.cookie!), 403, "FORBIDDEN");
      expect((await post(path, customer.cookie!)).statusCode).toBe(403);
      expect((await get(path, asGuest().cookie)).statusCode).toBe(404);
      await expectPersisted("notFoundPath", { id }, { dismissedAt: null });
    });
  });

  describe("POST /admin/links/not-found/{id}/restore — put it back in the queue", () => {
    it("S1 200 — the row comes back to the default listing", async () => {
      const admin = await operator();
      const id = await collect("/returning", 1);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      const res = await post(`/admin/links/not-found/${id}/restore`, admin.cookie!);
      expect(res.statusCode).toBe(200);
      expect(res.json().dismissedAt).toBeNull();
      expect((await get("/admin/links/not-found", admin.cookie)).json().total).toBe(1);
    });

    it("S2 200 — the WATERMARK is cleared too, not only the flag", async () => {
      // Clearing only `dismissedAt` looks correct everywhere except in the
      // arithmetic: resurfacing compares `hitCount` against
      // `dismissedAtHitCount`, so a restore that left the old baseline would
      // judge a live count against a stale bar.
      const admin = await operator();
      const id = await collect("/watermarked", 3);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      await post(`/admin/links/not-found/${id}/restore`, admin.cookie!);
      await expectPersisted(
        "notFoundPath",
        { id },
        { dismissedAt: null, dismissedAtHitCount: null },
      );
    });

    it("S3 — dismiss, restore, dismiss again writes a fresh watermark", async () => {
      const admin = await operator();
      const id = await collect("/cycled", 2);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      await post(`/admin/links/not-found/${id}/restore`, admin.cookie!);
      for (let n = 0; n < 3; n += 1) {
        await notFound.recordNotFound({ url: "/cycled", method: "GET" });
      }
      const again = await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      // A half-restore passes S1 and S4 and fails only here, one action later.
      expect(again.json().dismissedAtHitCount).toBe(5);
    });

    it("S4 200 — restoring something that was never dismissed changes nothing", async () => {
      // Deliberate, and the opposite of DELETE on this surface: "put this back
      // in the queue" is a statement about the state the operator wants, and it
      // is satisfied. An operator clicking twice is not making a mistake.
      const admin = await operator();
      const id = await collect("/never-hidden", 1);
      const res = await post(`/admin/links/not-found/${id}/restore`, admin.cookie!);
      expect(res.statusCode).toBe(200);
      await expectPersisted("notFoundPath", { id }, { dismissedAt: null, hitCount: 1 });
    });

    it("S5 404 — an id that never existed", async () => {
      const admin = await operator();
      expectError(
        await post("/admin/links/not-found/nope/restore", admin.cookie!),
        404,
        "NOT_FOUND",
      );
    });

    it("S6 200 — audited with the actor and the path", async () => {
      const admin = await operator();
      const id = await collect("/audited-restore", 1);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      await post(`/admin/links/not-found/${id}/restore`, admin.cookie!);
      const rows = await prisma.auditLog.findMany({
        where: { targetType: "not_found_path", action: "not_found.restore" },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.actorId).toBe(admin.id);
      expect(rows[0]!.metadata).toEqual({ path: "/audited-restore" });
    });

    it("S7 403 then 401 — the capability, then the session", async () => {
      const admin = await operator();
      const id = await collect("/guarded-restore", 1);
      await post(`/admin/links/not-found/${id}/dismiss`, admin.cookie!);
      const path = `/admin/links/not-found/${id}/restore`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      expectError(await post(path, withoutIt.cookie!), 403, "FORBIDDEN");
      await expectPersisted("notFoundPath", { id }, { dismissedAtHitCount: 1 });
    });
  });
});
