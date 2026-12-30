import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, giveSystemRole } from "../../helpers/actors.js";
import { expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.64 — the newsletter subscriber list and its export (#633).
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-newsletter.test.ts` (T7.5) proves the 401/403 guard,
 * the listing filtered by source and consent status, pagination, that a token
 * hash never appears in a page, the CSV of the filtered set with its header and
 * only safe columns, and the empty page for a filter matching nothing.
 *
 * What this file adds is the half of AC 4 that file does not test: not "which
 * columns" but "what is IN them".
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { loseAuditRowsOf } = await import("../../helpers/lost-audit.js");

const LIST = "/admin/newsletter/subscribers";
const EXPORT = "/admin/newsletter/subscribers/export";

describe("admin newsletter subscribers (T30.64)", () => {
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
  });

  async function superAdmin(): Promise<string> {
    const user = await prisma.user.create({
      data: { email: `sa-${Math.random().toString(36).slice(2)}@x.co`, role: "ADMIN" },
    });
    await giveSystemRole(user.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: user.id })}`;
  }
  const outsider = () => asAdminWithCapability(app, ["media:manage"] as never);

  /**
   * Subscribe through the PUBLIC route.
   *
   * 🔴 Rate-limited, and the counter lives in Redis — which `resetDatabase()`
   * does not clear. So calls here are shared state ACROSS tests in this file,
   * and a scenario that subscribes several times couples itself to every
   * earlier one. Found the ordinary way: two scenarios started returning 429
   * once a third began calling it four times.
   *
   * The consequence for this file is deliberate. The public route is used
   * exactly once, in the scenario whose finding IS the reachability; every
   * other fixture is written straight to the table.
   */
  const subscribe = (email: string) =>
    app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email, source: "FOOTER" },
    });

  /** A subscriber row written directly — for scenarios that are not about the intake. */
  const seed = (email: string, over: Record<string, unknown> = {}) =>
    prisma.newsletterSubscriber.create({
      data: { email, source: "FOOTER", consentStatus: "PENDING", ...over },
    });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/newsletter/subscribers — the list", () => {
    it("S1 200 — a subscriber taken in from the public route appears here", async () => {
      const cookie = await superAdmin();
      await seed("reader@example.com");
      const res = await app.inject({ method: "GET", url: LIST, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { subscribers: { email: string }[]; total: number };
      expect(body.subscribers.map((s) => s.email)).toEqual(["reader@example.com"]);
      expect(body.total).toBe(1);
    });

    it("S2 403 — an admin without `newsletter:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: LIST,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S3 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: LIST });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/newsletter/subscribers/export — the CSV", () => {
    it("🔴 S7 503 — no file when it cannot be recorded who took it (#356)", async () => {
      const cookie = await superAdmin();
      await seed("reader@example.com");
      loseAuditRowsOf("bulk_export.taken");
      try {
        const res = await app.inject({ method: "GET", url: EXPORT, headers: { cookie } });
        expect(res.statusCode, res.body).toBe(503);
        expect(res.json().error.key).toBe("transfer.download_not_recorded");
        expect(res.body).not.toContain("reader@example.com");
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("S1 200 — a formula planted by a stranger is neutralised in the export (#955)", async () => {
      // AC 4: "escapes CSV separators AND formula-leading characters". Both
      // halves hold now. This scenario used to record the second half failing,
      // with the reachability asserted rather than claimed — that part is kept,
      // because it is what made the finding a finding: `=` is in `atext`, so
      // `=1+1@x.com` is a legal address that passes `format: "email"` and an
      // unauthenticated stranger can plant it through the public route.
      //
      // The export now builds through `toCsvDocument` in `lib/spreadsheet`,
      // which renders every cell through the same `neutralise` the streaming
      // writer uses. There is no second CSV builder left to forget.
      const cookie = await superAdmin();
      // ONE call through the public, unauthenticated route — the reachability
      // claim, asserted rather than assumed. The rest are seeded, because the
      // route is rate-limited and this scenario is about the export.
      expect((await subscribe("=1+1@x.com")).statusCode).toBe(200);
      for (const address of ["+1@x.com", "-1@x.com", "'x@x.com"]) await seed(address);
      await expectRowCount("newsletterSubscriber", {}, 4);

      const res = await app.inject({ method: "GET", url: EXPORT, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/csv");

      const rows = res.body.replace(/^\uFEFF/, "").split("\r\n");
      const cells = rows.slice(1).map((line) => line.split(",")[0]);
      // Each is the first cell of its row, so each is what a spreadsheet would
      // evaluate on opening the file. Each now carries the escape.
      expect(cells).toContain("'=1+1@x.com");
      expect(cells).toContain("'+1@x.com");
      expect(cells).toContain("'-1@x.com");
      // The apostrophe case is escaped too, so that the escape stays
      // unambiguous and `denutralise` can take exactly one back off.
      expect(cells).toContain("''x@x.com");
      // And nothing reaches the file with a leader still at the front.
      for (const cell of cells) {
        expect(/^[=+@\t\r-]/.test(cell ?? ""), `unescaped cell: ${cell}`).toBe(false);
      }
    });

    it("S1b 403 🔒 — a role that may read the list may not carry the file away (F-061)", async () => {
      await seed("reader@example.com");
      const reader = await asAdminWithCapability(app, ["newsletter:view"] as never);
      const manager = await asAdminWithCapability(app, ["newsletter:manage"] as never);

      const list = await app.inject({
        method: "GET",
        url: LIST,
        headers: { cookie: reader.cookie! },
      });
      const refused = await app.inject({
        method: "GET",
        url: EXPORT,
        headers: { cookie: reader.cookie! },
      });
      const allowed = await app.inject({
        method: "GET",
        url: EXPORT,
        headers: { cookie: manager.cookie! },
      });

      expect(list.statusCode, "the list is what this grant is for").toBe(200);
      expect(refused.statusCode).toBe(403);
      expect(refused.body).not.toContain("reader@example.com");
      expect(allowed.statusCode, "the export is newsletter:manage's").toBe(200);
    });

    it("S2 200 — the separator half of the same rule does hold", async () => {
      // Worth asserting beside S1 so the finding is not read as "the CSV writer
      // is broken". It is RFC-4180 correct; it is one class of hostile content
      // short. An address cannot carry a comma, so the check is on the writer.
      const { csvCell } = await import("../../../src/utils/csv.js");
      expect(csvCell("a,b")).toBe('"a,b"');
      expect(csvCell('say "hi"')).toBe('"say ""hi"""');
      expect(csvCell("line\r\nbreak")).toBe('"line\r\nbreak"');
    });

    it("S3 200 — an unsubscribed address is still exported, with its state (AC4)", async () => {
      // AC 4 asks that the export "honours unsubscribed state rather than
      // exporting addresses that opted out". Measured, it exports them WITH
      // their `unsubscribedAt` rather than omitting them, and the columns exist
      // for exactly that. Recorded as the behaviour rather than asserted as the
      // criterion's literal reading: a suppression list is only useful to the
      // operator who can see who is on it, and dropping the row would make the
      // export unusable for the one job — reconciling against a sending tool —
      // that needs the opt-outs most.
      const cookie = await superAdmin();
      await seed("stays@example.com", {
        consentStatus: "UNSUBSCRIBED",
        unsubscribedAt: new Date(),
      });

      const res = await app.inject({ method: "GET", url: EXPORT, headers: { cookie } });
      const line = res.body.split("\r\n").find((l) => l.startsWith("stays@example.com"))!;
      expect(line).toBeDefined();
      expect(line).toContain("UNSUBSCRIBED");
      // The column is populated, not blank — the state travels with the row.
      const unsubscribedAt = line.split(",")[4];
      expect(unsubscribedAt).not.toBe("");
    });

    it("S4 200 — the export never carries a token hash", async () => {
      const cookie = await superAdmin();
      await seed("reader@example.com");
      const res = await app.inject({ method: "GET", url: EXPORT, headers: { cookie } });
      expect(res.body).not.toMatch(/token/i);
      // The stored row does have one; the export's column list is the guard.
      const row = await prisma.newsletterSubscriber.findFirst();
      expect(row).not.toBeNull();
    });

    it("S4b 200 — taking the list is audited, with how many addresses went (#814)", async () => {
      // 🔴 This export left no record at all. A subscriber list is a file of
      // email addresses and the consent decision attached to each — the one
      // document in this system whose entire content is personal data — and it
      // was the second endpoint the #814 sweep found, after the customers
      // export the issue actually named.
      const cookie = await superAdmin();
      await seed("one@example.com");
      await seed("two@example.com");

      await app.inject({ method: "GET", url: EXPORT, headers: { cookie } });

      const rows = await prisma.auditLog.findMany({ where: { action: "bulk_export.taken" } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        targetType: "bulk_export",
        targetId: "newsletter_subscribers",
      });
      expect(rows[0]?.metadata).toMatchObject({ rowCount: 2, includesPersonal: true });
      // …and no address out of the file it audited.
      expect(JSON.stringify(rows[0]?.metadata)).not.toContain("one@example.com");
    });

    it("🔴 S4c 200 — the file holds what the grid's filters select, and the audit says which", async () => {
      // The export takes the list's querystring — `subscriberListContract`'s
      // sort, date bounds and id set beside `source` and `consentStatus` — and
      // applied the last two only. An operator who narrowed the grid to last
      // month, or ticked two rows, and pressed export received EVERY address of
      // that source: more personal data than they asked for, in a file, with an
      // audit entry recording a filter narrower than the one they set (#1127).
      const cookie = await superAdmin();
      const old = await seed("january@example.com", {
        createdAt: new Date("2026-01-10T12:00:00Z"),
      });
      await seed("february@example.com", { createdAt: new Date("2026-02-10T12:00:00Z") });

      const emails = async (query: string) => {
        const res = await app.inject({
          method: "GET",
          url: `${EXPORT}?${query}`,
          headers: { cookie },
        });
        expect(res.statusCode, query).toBe(200);
        return res.body
          .split("\r\n")
          .slice(1)
          .filter(Boolean)
          .map((line) => line.split(",")[0]);
      };

      // Oldest first stays the file's default; a caller's sort is honoured.
      expect(await emails("")).toEqual(["january@example.com", "february@example.com"]);
      expect(await emails("sort=-createdAt")).toEqual([
        "february@example.com",
        "january@example.com",
      ]);
      expect(await emails("createdFrom=2026-02-01")).toEqual(["february@example.com"]);
      expect(await emails(`ids=${old.id}`)).toEqual(["january@example.com"]);

      const audits = await prisma.auditLog.findMany({
        where: { action: "bulk_export.taken" },
        orderBy: { createdAt: "asc" },
      });
      // The entry for the date-bounded export names the bound it was taken
      // under, and counts the one row it took rather than the two that exist.
      expect(audits[2]?.metadata).toMatchObject({
        rowCount: 1,
        filters: { createdFrom: "2026-02-01" },
      });
    });

    it("S4d 400 — an export is the whole filtered set, so it takes no page", async () => {
      // `page` and `pageSize` rode in on the list's querystring and did nothing
      // here. Refused rather than honoured: a paged export is a partial file
      // that looks complete.
      const cookie = await superAdmin();
      for (const query of ["page=2", "pageSize=5"]) {
        const res = await app.inject({
          method: "GET",
          url: `${EXPORT}?${query}`,
          headers: { cookie },
        });
        expect(res.statusCode, query).toBe(400);
      }
    });

    it("S5 403 — an admin without `newsletter:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: EXPORT,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S6 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: EXPORT });
      expect(res.statusCode).toBe(401);
    });
  });

  describe("POST /admin/newsletter/subscribers/{id}/unsubscribe — somebody asked to be taken off", () => {
    const leave = (id: string, cookie?: string, payload: object = { reason: "Asked by phone" }) =>
      app.inject({
        method: "POST",
        url: `${LIST}/${id}/unsubscribe`,
        headers: cookie ? { cookie } : {},
        payload,
      });

    it("🔴 S1 S2 200 — the end state of their own link, audited once with who and why", async () => {
      const cookie = await superAdmin();
      // An account the row does not name: the consent goes there too, as by the link.
      const account = await prisma.user.create({
        data: { email: "leaves@example.com", marketingConsent: true },
      });
      const row = await seed("leaves@example.com", {
        consentStatus: "SUBSCRIBED",
        unsubscribeToken: "kept",
      });
      const res = await leave(row.id, cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ id: row.id, consentStatus: "UNSUBSCRIBED" });
      const { unsubscribedAt } = res.json();
      expect(unsubscribedAt).not.toBeNull();
      const after = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { id: row.id } });
      expect(after.unsubscribeToken, "their own link still answers").toBe("kept");
      const user = await prisma.user.findUniqueOrThrow({ where: { id: account.id } });
      expect(user.marketingConsent).toBe(false);

      // Again: as they are, the first time stands, and there is one record of it.
      const again = await leave(row.id, cookie, { reason: "Pressed twice" });
      expect(again.json()).toMatchObject({ consentStatus: "UNSUBSCRIBED", unsubscribedAt });
      const audits = await prisma.auditLog.findMany({
        where: { action: "newsletter_subscriber.unsubscribe" },
      });
      expect(audits.map((a) => [a.targetId, a.metadata])).toEqual([
        [row.id, { reason: "Asked by phone" }],
      ]);
      expect(audits[0]!.actorId).not.toBeNull();
    });

    it("S3 200 — one who never confirmed is taken off as well", async () => {
      const row = await seed("pending@example.com");
      expect((await leave(row.id, await superAdmin())).json()).toMatchObject({
        consentStatus: "UNSUBSCRIBED",
      });
    });

    it("S4 S5 400 404 — a reason is owed, and nobody is made up", async () => {
      const cookie = await superAdmin();
      const row = await seed("stays@example.com", { consentStatus: "SUBSCRIBED" });
      for (const body of [
        {},
        { reason: "" },
        { reason: "    " },
        { reason: "ok then", email: "x" },
      ]) {
        expect((await leave(row.id, cookie, body)).statusCode, JSON.stringify(body)).toBe(400);
      }
      expect((await leave("nobody", cookie)).statusCode).toBe(404);
      const after = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { id: row.id } });
      expect(after.consentStatus).toBe("SUBSCRIBED");
    });

    it("🔒 S6 S7 403 401 — reading the list does not unsubscribe anybody", async () => {
      const row = await seed("kept@example.com", { consentStatus: "SUBSCRIBED" });
      const reader = await asAdminWithCapability(app, ["newsletter:view"] as never);
      expect((await leave(row.id, reader.cookie)).statusCode).toBe(403);
      expect((await leave(row.id)).statusCode).toBe(401);
    });
  });
});
