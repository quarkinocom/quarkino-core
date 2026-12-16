import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

// The queue is mocked: this suite is about what the checker DOES, and a real
// BullMQ connection would make every test depend on Redis being up.
const queues = vi.hoisted(() => ({ mocks: null as ReturnType<typeof makeQueueMocks> | null }));
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks: make } = await import("../../helpers/queue-mocks.js");
  queues.mocks = make();
  return queues.mocks;
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asGuest, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectRowCount } = await import("../../helpers/round-trip.js");
const service = await import("../../../src/services/seo/link-check.service.js");
const extraction = await import("../../../src/services/seo/link-extraction.js");
const { OutboundRefusedError } = await import("../../../src/lib/http/safe-fetch.js");
const { STOREFRONT_URL_KEY } = await import("../../../src/services/settings/storefront-url.js");

/**
 * The outbound link checker (M65 T65.5, #503) — ACs 7–12.
 *
 * The boundary it stands on has its own suites (`ip-range.test.ts`,
 * `safe-fetch.test.ts`). What this file asserts is everything the checker adds
 * on top, and two of those claims are about what a report MUST NOT say:
 *
 * - a link this server refused to follow is not a broken link (AC 11);
 * - nothing that was fetched is written down (AC 10).
 */

describe("outbound link check", () => {
  let app: FastifyInstance;
  let contentTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    vi.restoreAllMocks();
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    contentTypeId = type.id;
  });

  const makeEntry = (data: unknown, slug = "one") =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: "One",
        slug,
        urlEncode: slug,
        status: "PUBLISHED",
        data: data as never,
      },
    });

  const runOf = (id: string) => prisma.linkCheckRun.findUniqueOrThrow({ where: { id } });
  const resultsOf = (id: string) =>
    prisma.linkCheckResult.findMany({ where: { runId: id }, orderBy: { url: "asc" } });

  const startRun = async () => prisma.linkCheckRun.create({ data: { organizationId: "org_root" } });

  // ---------------------------------------------------------------------------
  // AC 7 — an operator triggers it, and it runs on the queue.
  // ---------------------------------------------------------------------------

  describe("AC 7 — operator-triggered, on the queue", () => {
    it("records the request and answers 202 rather than doing the work inline", async () => {
      const { cookie } = await asAdmin(app);
      const res = await app.inject({
        method: "POST",
        url: "/admin/links/checks",
        headers: { cookie },
      });

      // 202, not 200: the answer is "this has been asked for", and a checker
      // that fetched two hundred URLs on the request path would time out long
      // before it could say anything useful.
      expect(res.statusCode).toBe(202);
      const run = await runOf(res.json().data.id);
      expect(run.status).toBe("PENDING");
      expect(run.requestedById).not.toBeNull();
      // The work is on the queue, which is what makes it survive the request.
      expect(queues.mocks!.scheduleLinkCheck).toHaveBeenCalledWith(run.id);
    });

    it("refuses an operator without the permission", async () => {
      const { cookie } = await asUser(app);
      const res = await app.inject({
        method: "POST",
        url: "/admin/links/checks",
        headers: { cookie },
      });
      expect([401, 403]).toContain(res.statusCode);
    });

    it("reports a finished run with what it covered", async () => {
      const { cookie } = await asAdmin(app);
      const run = await startRun();
      await prisma.linkCheckResult.create({
        data: { runId: run.id, url: "https://example.com/", outcome: "BROKEN", statusCode: 404 },
      });

      const res = await app.inject({
        method: "GET",
        url: `/admin/links/checks/${run.id}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json().data;
      // 🔴 AC 9 lives here as much as in the extractor: a report that omits a
      // surface silently reads as a surface with no broken links.
      expect(body.coverage).toContain("Entry bodies only");
      expect(body.coverage).toContain("storefront");
      // The findings are their own list — a run can hold five figures of them.
      expect(body.results).toBeUndefined();
    });

    it("serves the findings as their own narrowable list", async () => {
      const { cookie } = await asAdmin(app);
      const run = await startRun();
      await prisma.linkCheckResult.createMany({
        data: [
          { runId: run.id, url: "https://a.example/", outcome: "BROKEN", statusCode: 404 },
          {
            runId: run.id,
            url: "https://b.example/",
            outcome: "REFUSED",
            reason: "outbound.address_private",
          },
          { runId: run.id, url: "https://c.example/", outcome: "REACHABLE", statusCode: 200 },
        ],
      });

      const all = await app.inject({
        method: "GET",
        url: `/admin/links/checks/${run.id}/results`,
        headers: { cookie },
      });
      expect(all.json().total).toBe(3);

      // 🔴 AC 11 reaching the operator's filter rather than stopping at the
      // database: "show me what was refused" is a question they can ask, and
      // the answer does not include the 404.
      const refused = await app.inject({
        method: "GET",
        url: `/admin/links/checks/${run.id}/results?outcome=REFUSED`,
        headers: { cookie },
      });
      expect(refused.json().results).toHaveLength(1);
      expect(refused.json().results[0].reason).toBe("outbound.address_private");
    });

    it("does not let a result list disclose another organisation's run", async () => {
      const { cookie } = await asAdmin(app);
      const other = await prisma.organization.create({
        data: { key: "other-org", name: "Other" },
      });
      const theirs = await prisma.linkCheckRun.create({
        data: { organizationId: other.id },
      });
      const res = await app.inject({
        method: "GET",
        url: `/admin/links/checks/${theirs.id}/results`,
        headers: { cookie },
      });
      // 404, not an empty list: an empty list is an answer, and answering it
      // tells the caller the id exists.
      expect(res.statusCode).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // AC 8 — sequential, with a fixed delay.
  // ---------------------------------------------------------------------------

  describe("AC 8 — sequential with a fixed delay", () => {
    it("never has two requests in flight, and pauses between them", async () => {
      await makeEntry({
        body: "See https://a.example/one and https://b.example/two and https://c.example/three",
      });
      const run = await startRun();

      let inFlight = 0;
      let peak = 0;
      const slept: number[] = [];
      const fetch = vi.fn(async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
        return { url: "x", status: 200, redirects: 0, bytesRead: 0 };
      });

      await service.checkOneRun(run.id, {
        fetch: fetch as never,
        sleep: async (ms) => {
          slept.push(ms);
          // 🔴 The sleep is recorded and NOT waited out. A test that actually
          // slept would be a test everyone is tempted to delete, and the claim
          // — "a delay happens between every pair" — is about the call, not
          // about the wall clock.
        },
      });

      expect(fetch).toHaveBeenCalledTimes(3);
      // Two hundred links to one domain arriving at once is indistinguishable
      // from an attack; one at a time is the fix that costs nothing.
      expect(peak).toBe(1);
      // Between every PAIR — two gaps for three requests, never a gap before
      // the first, which would make a one-link run needlessly slow.
      expect(slept).toEqual([service.REQUEST_DELAY_MS, service.REQUEST_DELAY_MS]);
    });

    it("asks a URL once per run however many entries cite it", async () => {
      await makeEntry({ body: "https://shared.example/x" }, "one");
      await makeEntry({ body: "also https://shared.example/x" }, "two");
      const run = await startRun();

      const fetch = vi.fn(async () => ({ url: "x", status: 200, redirects: 0, bytesRead: 0 }));
      await service.checkOneRun(run.id, { fetch: fetch as never, sleep: async () => {} });

      // The finding is about the URL. Recording it per entry is right; asking
      // twice is a second request the target did not need to receive.
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(await resultsOf(run.id)).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // AC 11 — refused by policy is not broken.
  // ---------------------------------------------------------------------------

  describe("🔴 AC 11 — refused by policy is a different fact from broken", () => {
    it("separates a policy refusal from a target that answered badly", async () => {
      await makeEntry({
        body: "internal https://intranet.example/x, dead https://gone.example/y, fine https://ok.example/z",
      });
      const run = await startRun();

      const fetch = vi.fn(async (url: string) => {
        if (url.includes("intranet"))
          throw new OutboundRefusedError("outbound.address_private", url);
        if (url.includes("gone")) return { url, status: 404, redirects: 0, bytesRead: 0 };
        return { url, status: 200, redirects: 0, bytesRead: 0 };
      });
      await service.checkOneRun(run.id, { fetch: fetch as never, sleep: async () => {} });

      const byUrl = new Map((await resultsOf(run.id)).map((r) => [r.url, r]));
      expect(byUrl.get("https://intranet.example/x")?.outcome).toBe("REFUSED");
      expect(byUrl.get("https://gone.example/y")?.outcome).toBe("BROKEN");
      expect(byUrl.get("https://ok.example/z")?.outcome).toBe("REACHABLE");

      // The refusal says WHY. "No" without a reason sends an operator to fix a
      // link that is fine, and hides that a page here points at the internal
      // network — which is the more interesting of the two findings.
      expect(byUrl.get("https://intranet.example/x")?.reason).toBe("outbound.address_private");
      // Nothing was asked, so there is no status code to invent.
      expect(byUrl.get("https://intranet.example/x")?.statusCode).toBeNull();

      const finished = await runOf(run.id);
      expect(finished.refusedCount).toBe(1);
      expect(finished.brokenCount).toBe(1);
      expect(finished.reachableCount).toBe(1);
    });

    it("counts a timeout as broken, because the target did not answer", async () => {
      await makeEntry({ body: "https://slow.example/x" });
      const run = await startRun();
      await service.checkOneRun(run.id, {
        sleep: async () => {},
        fetch: (async (url: string) => {
          throw new OutboundRefusedError("outbound.timeout", url);
        }) as never,
      });
      // The boundary raises the same error type for both, and the distinction
      // is the REASON: "did not answer" is about the target, and the address
      // refusals are about us.
      const [result] = await resultsOf(run.id);
      expect(result!.outcome).toBe("BROKEN");
      expect((await runOf(run.id)).refusedCount).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // AC 10 — the results never hold what was fetched.
  // ---------------------------------------------------------------------------

  describe("🔒 AC 10 — the fetched content is never stored", () => {
    let server: Server;
    let port: number;
    const SECRET = "this-body-must-never-be-written-down-9f3a";

    beforeAll(async () => {
      server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(`<html><body>${SECRET}</body></html>`);
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as { port: number }).port;
    });
    afterAll(async () => new Promise<void>((resolve) => server.close(() => resolve())));

    it("stores the URL and the status, and nothing the target sent", async () => {
      await makeEntry({ body: `see http://127.0.0.1:${port}/page` });
      const run = await startRun();

      // A REAL fetch of a real body, deliberately: asserting this against a
      // stubbed fetcher would prove only that a stub returns no body. The
      // boundary's range table is narrowed here for the same reason
      // `safe-fetch.test.ts` narrows it — a test server has to be reachable.
      const { DENIED_IPV4, DENIED_IPV6 } = await import("../../../src/lib/http/ip-range.js");
      const { safeFetch } = await import("../../../src/lib/http/safe-fetch.js");
      const linkLocalOnly = {
        v4: DENIED_IPV4.filter((r) => r.reason !== "outbound.address_loopback"),
        v6: DENIED_IPV6.filter((r) => r.reason !== "outbound.address_loopback"),
      };

      await service.checkOneRun(run.id, {
        sleep: async () => {},
        fetch: ((url: string) => safeFetch(url, { deniedRanges: linkLocalOnly })) as never,
      });

      const [result] = await resultsOf(run.id);
      expect(result!.outcome).toBe("REACHABLE");
      expect(result!.statusCode).toBe(200);

      // 🔴 The whole row, serialised. A body column added later — or a
      // "helpful" excerpt — fails here rather than in a privacy review a year
      // from now, when the table already holds a year of other people's pages.
      expect(JSON.stringify(result)).not.toContain(SECRET);
      expect(Object.keys(result!).sort()).toEqual(
        ["checkedAt", "entryId", "id", "outcome", "reason", "runId", "statusCode", "url"].sort(),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // AC 12 — our own storefront is not somebody else's server.
  // ---------------------------------------------------------------------------

  describe("AC 12 — our own storefront is not external", () => {
    it("marks it internal and never fetches it", async () => {
      await prisma.setting.create({
        data: {
          key: STOREFRONT_URL_KEY,
          group: "general",
          label: "Storefront URL",
          type: "URL",
          value: "https://shop.example",
        },
      });
      await makeEntry({
        body: "ours https://shop.example/about and theirs https://other.example/about",
      });
      const run = await startRun();

      const fetch = vi.fn(async (url: string) => ({
        url,
        status: 200,
        redirects: 0,
        bytesRead: 0,
      }));
      await service.checkOneRun(run.id, { fetch: fetch as never, sleep: async () => {} });

      // Fetching our own storefront would be this instance checking itself and
      // reporting the result as a finding about an editor's link.
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]![0]).toBe("https://other.example/about");

      const byUrl = new Map((await resultsOf(run.id)).map((r) => [r.url, r.outcome]));
      expect(byUrl.get("https://shop.example/about")).toBe("INTERNAL");
      expect(byUrl.get("https://other.example/about")).toBe("REACHABLE");
      expect((await runOf(run.id)).internalCount).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // AC 9 — entry bodies, and what a body actually contains.
  // ---------------------------------------------------------------------------

  describe("AC 9 — extraction from entry bodies", () => {
    it("finds URLs wherever they sit in the body's shape", () => {
      const found = extraction.extractExternalUrls({
        intro: "prose with https://a.example/one in it",
        blocks: [{ href: "https://b.example/two" }, { nested: { deep: ["https://c.example/x"] } }],
      });
      // A walk that only knew about `href` would miss most of the links an
      // editor writes, because the body's shape is per content type.
      expect(found.sort()).toEqual([
        "https://a.example/one",
        "https://b.example/two",
        "https://c.example/x",
      ]);
    });

    it("does not swallow the sentence's punctuation", () => {
      // A trailing full stop becomes part of the URL and is then reported as
      // broken forever — the kind of false positive that makes a report get
      // ignored.
      expect(extraction.extractExternalUrls({ t: "Read https://a.example/page." })).toEqual([
        "https://a.example/page",
      ]);
    });

    it("treats two links differing only after # as one request", () => {
      const found = extraction.extractExternalUrls({
        t: "https://a.example/p#one and https://a.example/p#two",
      });
      // The fragment never reaches the server. Counting them separately would
      // make a page of anchor links look like a page of external links.
      expect(found).toHaveLength(1);
    });

    it("ignores what is not an http(s) link", () => {
      expect(
        extraction.extractExternalUrls({
          t: "mailto:a@b.example, tel:+123, ftp://x.example/f, /relative/path",
        }),
      ).toEqual([]);
    });

    it("bounds what one entry can contribute", () => {
      const many = Array.from(
        { length: extraction.MAX_URLS_PER_ENTRY + 50 },
        (_, i) => `https://a.example/${i}`,
      ).join(" ");
      // One pathological body must not become the whole run.
      expect(extraction.extractExternalUrls({ t: many })).toHaveLength(
        extraction.MAX_URLS_PER_ENTRY,
      );
    });
  });

  describe("the run itself", () => {
    it("records its own failure separately from a link's", async () => {
      await makeEntry({ body: "https://a.example/x" });
      const run = await startRun();

      await expect(
        service.checkOneRun(run.id, {
          sleep: async () => {},
          fetch: (() => {
            throw new Error("redis is on fire");
          }) as never,
        }),
      ).rejects.toThrow(/redis/);

      // A run that died is not a run that found nothing broken, and an
      // operator must be able to tell those apart.
      const failed = await runOf(run.id);
      expect(failed.status).toBe("FAILED");
      expect(failed.failureReason).toContain("redis");
      expect(failed.finishedAt).not.toBeNull();
    });
  });

  // ===========================================================================
  // M30 T30.201 — the four routes AS ENDPOINTS.
  //
  // 🔴 Everything above this line is invisible to `_meta/conventions.test.ts`.
  // That registry reads a file's endpoints out of its `describe` titles, splits
  // on an em dash, and `continue`s past a file whose titles do not parse — so a
  // 465-line suite over four endpoints claimed none of them, the inventory
  // showed all four untested, and the round-trip rule for the write endpoint
  // never applied to it. The titles below are what make the file legible to it;
  // the coverage above was already there.
  //
  // What these add is the endpoint contract the service tests cannot state: the
  // envelope, `details.fields`, 401 apart from 403, the org boundary on the two
  // endpoints that did not have it, and the absence assertion read off the WIRE
  // rather than off the row.
  // ===========================================================================

  const seedRun = (data: Record<string, unknown> = {}) =>
    prisma.linkCheckRun.create({ data: { organizationId: "org_root", ...data } });

  const otherOrgRun = async () => {
    const other = await prisma.organization.create({
      data: { key: `other-${Date.now()}`, name: "Other" },
    });
    return prisma.linkCheckRun.create({ data: { organizationId: other.id } });
  };

  const get = (url: string, cookie?: string) =>
    app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });

  const ask = (cookie?: string) =>
    app.inject({
      method: "POST",
      url: "/admin/links/checks",
      ...(cookie ? { headers: { cookie } } : {}),
    });

  const ABSENT = "cmtaaaaaaaaaaaaaaaaaaaaaa";
  /** Two check dates a month apart, so a bound between them is unambiguous. */
  const JAN = new Date("2026-01-10T12:00:00Z");
  const FEB = new Date("2026-02-10T12:00:00Z");

  describe("POST /admin/links/checks — ask for a check", () => {
    it("S1 202 — the answer is that it has been asked for, and the row says so", async () => {
      const admin = await asAdmin(app);
      const res = await ask(admin.cookie);

      expect(res.statusCode).toBe(202);
      expect(res.json().data).toEqual({ id: expect.any(String), status: "PENDING" });
      const run = await runOf(res.json().data.id);
      expect(run.requestedById).toBe(admin.id);
      expect(run.status).toBe("PENDING");
      expect(queues.mocks!.scheduleLinkCheck).toHaveBeenCalledWith(run.id);
    });

    it("S2 202 — asking twice starts two runs; a check is not idempotent", async () => {
      const { cookie } = await asAdmin(app);
      const first = (await ask(cookie)).json().data.id;
      const second = (await ask(cookie)).json().data.id;
      // Deliberately not deduplicated. The value of a check is comparative —
      // "what changed since Tuesday" — so a second request is a second
      // measurement, not a repeat of the first.
      expect(second).not.toBe(first);
      await expectRowCount("linkCheckRun", {}, 2);
    });

    it("S3 202 — the request is written to the audit trail with its target", async () => {
      const admin = await asAdmin(app);
      const id = (await ask(admin.cookie)).json().data.id;
      // A job that reaches out to every address an editor has written down is
      // one somebody should be able to attribute afterwards.
      const audit = await prisma.auditLog.findFirst({ where: { targetId: id } });
      expect(audit?.actorId).toBe(admin.id);
      // The enum's stored spelling, not the TypeScript member's name — a
      // mismatch here passes a `toBeDefined` and fails the moment anybody
      // queries the trail by type.
      expect(audit?.targetType).toBe("link_check_run");
    });

    it("S4 403 — an operator who may not create one, and nothing is started", async () => {
      // 🔴 `links.create` is a PERMISSION, not a capability. Asking for an
      // actor without it returns the least-privileged role that does not list
      // it — and no role lists it, because permissions are expanded from
      // capabilities. The actor came back holding everything and the scenario
      // passed a 202 as a 403. The capability the `links` resource expands
      // from is `content:manage`.
      const { cookie } = await asAdminWithout(app, "content:manage");
      // 🔴 Separated from the 401 below on purpose. The suite above asserts
      // `[401, 403]).toContain(...)`, which passes whether the gate is the
      // session or the capability — and those are different guards that fail
      // for different reasons.
      expectError(await ask(cookie), 403, "FORBIDDEN");
      await expectRowCount("linkCheckRun", {}, 0);
      expect(queues.mocks!.scheduleLinkCheck).not.toHaveBeenCalled();
    });

    it("S5 401 and 403 — no session is not the same answer as the wrong session", async () => {
      // 🔴 The two are different guards and this endpoint answers them
      // differently: no credentials at all is 401, and a signed-in CUSTOMER is
      // 403 "Administrator access required" — they got as far as being
      // identified. The suite above asserts `[401, 403]).toContain(...)`, which
      // passes under either and would go on passing if the admin gate stopped
      // running at all.
      expectError(await ask(asGuest().cookie), 401, "UNAUTHORIZED");
      expectError(await ask("access_token=not-a-token"), 401, "UNAUTHORIZED");
      const customer = await asUser(app);
      expectError(await ask(customer.cookie), 403, "FORBIDDEN");
      await expectRowCount("linkCheckRun", {}, 0);
    });

    it("S6 202 — the acknowledgement carries an id and a status, and nothing else", async () => {
      const admin = await asAdmin(app);
      const res = await ask(admin.cookie);
      // 🔴 Two layers hold this, and either one alone is enough: the controller
      // sends a literal rather than the row, AND the response schema declares
      // only the eleven run properties. So no single sabotage can redden it —
      // leaking `requestedBy` from the controller left the suite green, because
      // the schema stripped it on the way out. It takes BOTH (sabotage 10) to
      // fail, which is what makes this assertion non-vacuous rather than
      // load-bearing: it is a second floor under a claim, not the claim's only
      // guard.
      expect(Object.keys(res.json().data).sort()).toEqual(["id", "status"]);
      expect(res.body).not.toContain(admin.id);
      expect(res.body).not.toContain("org_root");
    });
  });

  describe("GET /admin/links/checks — past checks, newest first", () => {
    it("S1 200 — newest first, with the pagination the contract requires", async () => {
      const { cookie } = await asAdmin(app);
      const older = await seedRun({ createdAt: new Date("2026-01-01T00:00:00Z") });
      const newer = await seedRun({ createdAt: new Date("2026-06-01T00:00:00Z") });

      const body = (await get("/admin/links/checks", cookie)).json();
      expect(body.runs.map((r: { id: string }) => r.id)).toEqual([newer.id, older.id]);
      expect([body.total, body.page, body.pageSize]).toEqual([2, 1, 20]);
    });

    it("S2 200 — an instance that has never run one gets an empty list, not a 404", async () => {
      const { cookie } = await asAdmin(app);
      expect((await get("/admin/links/checks", cookie)).json()).toEqual({
        runs: [],
        total: 0,
        page: 1,
        pageSize: 20,
      });
    });

    it("S3 200 — it pages, and the total counts what the page does not show", async () => {
      const { cookie } = await asAdmin(app);
      for (let i = 0; i < 3; i += 1) await seedRun();
      const first = (await get("/admin/links/checks?page=1&pageSize=2", cookie)).json();
      const second = (await get("/admin/links/checks?page=2&pageSize=2", cookie)).json();
      expect(first.runs).toHaveLength(2);
      expect(second.runs).toHaveLength(1);
      expect(second.total).toBe(3);
    });

    it("S4 400 — the paging bounds, and a query key this list does not have", async () => {
      const { cookie } = await asAdmin(app);
      expectValidationError(await get("/admin/links/checks?page=0", cookie), "page");
      expectValidationError(await get("/admin/links/checks?pageSize=101", cookie), "pageSize");
      // There is deliberately nothing to sort or filter by — a run has no
      // attribute an operator would search on — so the querystring is closed
      // and says so by refusing.
      expectError(
        await get("/admin/links/checks?outcome=BROKEN", cookie),
        400,
        "REQUEST_VALIDATION",
      );
    });

    it("S5 200 — another organisation's runs are not in the list", async () => {
      const { cookie } = await asAdmin(app);
      const mine = await seedRun();
      const theirs = await otherOrgRun();

      const res = await get("/admin/links/checks", cookie);
      expect(res.json().runs.map((r: { id: string }) => r.id)).toEqual([mine.id]);
      // Over the whole body: the id is the thing that would leak, and an
      // equality check on a list of one would pass while a second entry sat
      // under a key nobody compared.
      expect(res.body).not.toContain(theirs.id);
    });

    it("S6 200 — the wire carries the eleven declared fields, not the row", async () => {
      const admin = await asAdmin(app);
      await ask(admin.cookie);

      const res = await get("/admin/links/checks", admin.cookie);
      // 🔴 `listLinkCheckRuns` returns the Prisma rows WHOLE. What removes
      // `organizationId` and `requestedById` is the response schema declaring
      // the eleven properties it declares — so this scenario is holding a
      // schema, and the sabotage that reddens it is a schema sabotage. The same
      // assertion over a response declaring `additionalProperties: true` would
      // be holding the mapper instead, and nothing here would say which.
      expect(res.body).not.toContain(admin.id);
      expect(res.body).not.toContain("organizationId");
      expect(Object.keys(res.json().runs[0]).sort()).toEqual(
        [
          "brokenCount",
          "checkedCount",
          "createdAt",
          "failureReason",
          "finishedAt",
          "id",
          "internalCount",
          "reachableCount",
          "refusedCount",
          "startedAt",
          "status",
        ].sort(),
      );
    });

    it("S7 403 and 401 — the capability, then the session", async () => {
      const without = await asAdminWithout(app, "content:manage");
      expectError(await get("/admin/links/checks", without.cookie), 403, "FORBIDDEN");
      expectError(await get("/admin/links/checks", asGuest().cookie), 401, "UNAUTHORIZED");
    });
  });

  describe("GET /admin/links/checks/{id} — one check and what it covered", () => {
    it("S1 200 — the run, the coverage sentence, and no nested findings", async () => {
      const { cookie } = await asAdmin(app);
      const run = await seedRun({ status: "COMPLETED", brokenCount: 2, refusedCount: 1 });

      const body = (await get(`/admin/links/checks/${run.id}`, cookie)).json().data;
      expect([body.status, body.brokenCount, body.refusedCount]).toEqual(["COMPLETED", 2, 1]);
      expect(body.coverage).toContain("Entry bodies only");
      expect(body.results).toBeUndefined();
    });

    it("S2 200 — a run that DIED is not a run that found nothing", async () => {
      const { cookie } = await asAdmin(app);
      const failed = await seedRun({
        status: "FAILED",
        failureReason: "redis is on fire",
        finishedAt: new Date(),
      });
      // Both read "0 broken". Only one of them means the links are fine, and an
      // operator cannot tell them apart without this field reaching the wire.
      const body = (await get(`/admin/links/checks/${failed.id}`, cookie)).json().data;
      expect(body.status).toBe("FAILED");
      expect(body.failureReason).toContain("redis");
      expect(body.brokenCount).toBe(0);
    });

    it("S3 404 — an id that never existed, and another organisation's, indistinguishably", async () => {
      const { cookie } = await asAdmin(app);
      const theirs = await otherOrgRun();

      const stranger = await get(`/admin/links/checks/${theirs.id}`, cookie);
      const absent = await get(`/admin/links/checks/${ABSENT}`, cookie);
      expectError(stranger, 404, "NOT_FOUND");
      // The narrowing is in the WHERE. A 404 differing in code or message from
      // the never-existed one would still tell the caller the id exists.
      expect(stranger.json().error.code).toBe(absent.json().error.code);
      expect(stranger.json().error.message).toBe(absent.json().error.message);
    });

    it("S4 403 and 401 — the view capability, then the session", async () => {
      const run = await seedRun();
      const without = await asAdminWithout(app, "content:manage");
      expectError(await get(`/admin/links/checks/${run.id}`, without.cookie), 403, "FORBIDDEN");
      expectError(
        await get(`/admin/links/checks/${run.id}`, asGuest().cookie),
        401,
        "UNAUTHORIZED",
      );
    });

    it("S5 200 — the detail adds `coverage` to the eleven and nothing else", async () => {
      const admin = await asAdmin(app);
      const id = (await ask(admin.cookie)).json().data.id;
      const res = await get(`/admin/links/checks/${id}`, admin.cookie);
      expect(Object.keys(res.json().data)).toContain("coverage");
      expect(res.body).not.toContain(admin.id);
      expect(res.body).not.toContain("organizationId");
    });
  });

  describe("GET /admin/links/checks/{id}/results — what one check found", () => {
    const seedResults = (runId: string) =>
      prisma.linkCheckResult.createMany({
        data: [
          { runId, url: "https://a.example/", outcome: "BROKEN", statusCode: 404 },
          {
            runId,
            url: "https://b.example/",
            outcome: "REFUSED",
            reason: "outbound.address_private",
          },
          { runId, url: "https://c.example/", outcome: "REACHABLE", statusCode: 200 },
          { runId, url: "https://d.example/", outcome: "INTERNAL" },
        ],
      });

    it("S1 200 — every finding, with the pagination meta the contract requires", async () => {
      const { cookie } = await asAdmin(app);
      const run = await seedRun();
      await seedResults(run.id);

      const body = (await get(`/admin/links/checks/${run.id}/results`, cookie)).json();
      expect(body.results).toHaveLength(4);
      expect([body.total, body.page, body.pageSize]).toEqual([4, 1, 50]);
    });

    it("S2 200 — each outcome narrows to itself, REFUSED included", async () => {
      const { cookie } = await asAdmin(app);
      const run = await seedRun();
      await seedResults(run.id);

      for (const outcome of ["BROKEN", "REFUSED", "REACHABLE", "INTERNAL"]) {
        const body = (
          await get(`/admin/links/checks/${run.id}/results?outcome=${outcome}`, cookie)
        ).json();
        expect(body.results.map((r: { outcome: string }) => r.outcome)).toEqual([outcome]);
        expect(body.total).toBe(1);
      }
      // 🔴 The one that matters: asking for the broken links does not hand back
      // the refusals. They are different facts, and merging them sends an
      // operator to fix a link that is fine while hiding that a page here
      // points at the internal network.
      const broken = (
        await get(`/admin/links/checks/${run.id}/results?outcome=BROKEN`, cookie)
      ).json();
      expect(JSON.stringify(broken)).not.toContain("outbound.address_private");
    });

    it("S3 400 — an outcome that is not one of the four, and the paging bounds", async () => {
      const { cookie } = await asAdmin(app);
      const run = await seedRun();
      expectValidationError(
        await get(`/admin/links/checks/${run.id}/results?outcome=SUSPICIOUS`, cookie),
        "outcome",
      );
      expectValidationError(
        await get(`/admin/links/checks/${run.id}/results?page=0`, cookie),
        "page",
      );
    });

    it("S4 200 — a run with no findings answers with an empty list and its meta", async () => {
      const { cookie } = await asAdmin(app);
      const run = await seedRun({ status: "COMPLETED" });
      const body = (await get(`/admin/links/checks/${run.id}/results`, cookie)).json();
      expect(body.results).toEqual([]);
      expect(body.total).toBe(0);
    });

    it("S5 404 — an unknown run id, before any result is read", async () => {
      const { cookie } = await asAdmin(app);
      expectError(await get(`/admin/links/checks/${ABSENT}/results`, cookie), 404, "NOT_FOUND");
    });

    it("S6 403 and 401 — the view capability, then the session", async () => {
      const run = await seedRun();
      const without = await asAdminWithout(app, "content:manage");
      expectError(
        await get(`/admin/links/checks/${run.id}/results`, without.cookie),
        403,
        "FORBIDDEN",
      );
      expectError(
        await get(`/admin/links/checks/${run.id}/results`, asGuest().cookie),
        401,
        "UNAUTHORIZED",
      );
    });

    it("S7 200 — the findings are ordered by outcome and then by URL", async () => {
      const { cookie } = await asAdmin(app);
      const run = await seedRun();
      await seedResults(run.id);
      const body = (await get(`/admin/links/checks/${run.id}/results`, cookie)).json();
      // A stable order is what makes two runs comparable at all — an operator
      // diffing Tuesday against Friday is reading two of these side by side.
      expect(body.results.map((r: { url: string }) => r.url)).toEqual([
        "https://a.example/",
        "https://d.example/",
        "https://c.example/",
        "https://b.example/",
      ]);
    });

    it("🔴 S9 200 — the sort, date bound and id set the querystring declares are applied", async () => {
      // The querystring spreads `linkCheckResultListContract.queryProperties`,
      // so the document advertises `sort`, `checkedFrom`/`checkedTo`, `ids` and
      // `notIds`. The service read `outcome` and the page and dropped the rest,
      // so each of these answered all four findings in the default order.
      const { cookie } = await asAdmin(app);
      const run = await seedRun();
      await prisma.linkCheckResult.createMany({
        data: [
          { runId: run.id, url: "https://a.example/", outcome: "BROKEN", checkedAt: JAN },
          { runId: run.id, url: "https://b.example/", outcome: "REFUSED", checkedAt: JAN },
          { runId: run.id, url: "https://c.example/", outcome: "REACHABLE", checkedAt: FEB },
          { runId: run.id, url: "https://d.example/", outcome: "INTERNAL", checkedAt: FEB },
        ],
      });
      const [a] = await prisma.linkCheckResult.findMany({
        where: { runId: run.id, url: "https://a.example/" },
      });

      const urls = async (query: string) => {
        const res = await get(`/admin/links/checks/${run.id}/results?${query}`, cookie);
        expect(res.statusCode, query).toBe(200);
        const body = res.json() as { results: { url: string }[]; total: number };
        expect(body.total, `${query}: the total counts the filtered set`).toBe(body.results.length);
        return body.results.map((r) => r.url.slice(8, 9));
      };

      expect(await urls("sort=-url")).toEqual(["d", "c", "b", "a"]);
      expect(await urls("checkedFrom=2026-02-01")).toEqual(["d", "c"]);
      expect(await urls("checkedTo=2026-02-01")).toEqual(["a", "b"]);
      expect(await urls(`ids=${a!.id}`)).toEqual(["a"]);
      // And the declared filters compose with the one this screen was built for.
      expect(await urls("checkedFrom=2026-02-01&outcome=REACHABLE")).toEqual(["c"]);
    });
  });

  describe("GET /admin/links/checks/{id}/results — 🔒 nothing fetched reaches the wire", () => {
    let server: Server;
    let port: number;
    const SECRET = "this-page-body-must-never-reach-an-operator-4c1d";

    beforeAll(async () => {
      server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(`<html><body>${SECRET}</body></html>`);
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as { port: number }).port;
    });
    afterAll(async () => new Promise<void>((resolve) => server.close(() => resolve())));

    it("S8 200 — a real page is fetched and none of it is in the response", async () => {
      const { cookie } = await asAdmin(app);
      await makeEntry({ body: `see http://127.0.0.1:${port}/page` });
      const run = await startRun();

      // A real fetch of a real body, deliberately: against a stubbed fetcher
      // this would prove only that a stub returns nothing. The suite above
      // makes the same assertion about the ROW; this one makes it about the
      // serialised RESPONSE, which is a different layer — a mapper or a schema
      // added later could put an excerpt on the wire without touching the table.
      const { DENIED_IPV4, DENIED_IPV6 } = await import("../../../src/lib/http/ip-range.js");
      const { safeFetch } = await import("../../../src/lib/http/safe-fetch.js");
      const linkLocalOnly = {
        v4: DENIED_IPV4.filter((r) => r.reason !== "outbound.address_loopback"),
        v6: DENIED_IPV6.filter((r) => r.reason !== "outbound.address_loopback"),
      };
      await service.checkOneRun(run.id, {
        sleep: async () => {},
        fetch: ((url: string) => safeFetch(url, { deniedRanges: linkLocalOnly })) as never,
      });

      const res = await get(`/admin/links/checks/${run.id}/results`, cookie);
      expect(res.json().results[0].outcome).toBe("REACHABLE");
      expect(res.body).not.toContain(SECRET);
      expect(Object.keys(res.json().results[0]).sort()).toEqual(
        ["checkedAt", "entryId", "id", "outcome", "reason", "statusCode", "url"].sort(),
      );
    });
  });
});
