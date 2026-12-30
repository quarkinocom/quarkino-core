import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, giveSystemRole } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";
import { expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.64 — the security surfaces (#633): four IP-block routes plus the two logs.
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/abuse-control.test.ts` proves the automatic side in depth:
 * a block cannot be stored with no expiry even out of band, nor targeting both
 * an address and a range or neither; blocking after repeated failures against
 * one action; failures distributed under every individual threshold; a busy but
 * honest address left alone; escalation for a repeat offender; the decay
 * window; one ops alert per campaign; no raw address in the alert or in any
 * table; refusal before any database query; and neither the reason nor the
 * expiry disclosed to the blocked caller.
 *
 * `test/integration/admin-login-attempts.test.ts` (M20 T20.2) proves the log
 * records success, bad-password and unknown-account outcomes, that the last two
 * are indistinguishable to the caller, and that the log is exposed to
 * `audit:read` only, paginated and filterable. That is AC 3.
 *
 * This file takes the four MANUAL endpoints, which those files reach only
 * through the service, and the page-size bound AC 3 asks for by name.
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

const BASE = "/admin/security";
const soon = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

describe("admin security observability (T30.64)", () => {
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

  const block = (cookie: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `${BASE}/ip-blocks`, headers: { cookie }, payload: body });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/security/ip-blocks — blocking by hand", () => {
    it("S1 201 — the round-trip: an address is stored HASHED, never in the clear", async () => {
      // The privacy property of this table, and the reason it is asserted on the
      // write endpoint rather than left to the service test: an address is
      // personal data and the column that holds it is a hash. A row carrying the
      // dotted quad would be invisible in the response, which returns neither.
      const cookie = await superAdmin();
      const res = await block(cookie, {
        address: "203.0.113.7",
        reason: "manual test block",
        expiresAt: soon(),
      });
      expect(res.statusCode).toBe(201);

      const row = await prisma.ipBlock.findFirst();
      expect(row).not.toBeNull();
      expect(row!.addressHash).not.toBeNull();
      expect(row!.addressHash).not.toContain("203.0.113.7");
      expect(row!.cidr).toBeNull();
      expect(row!.createdByKind).toBe("OPERATOR");
      // And nothing anywhere in the response body either.
      expect(res.body).not.toContain("203.0.113.7");
    });

    it("🔴 #349 409 — one's own address and a very wide range are asked about once more", async () => {
      const cookie = await superAdmin();
      const common = { reason: "test", expiresAt: soon() };
      // `inject` speaks from 127.0.0.1.
      for (const [target, reasons] of [
        [{ address: "127.0.0.1" }, ["own_address"]],
        [{ address: "::ffff:127.0.0.1" }, ["own_address"]],
        [{ cidr: "127.0.0.0/24" }, ["own_address"]],
        [{ cidr: "0.0.0.0/0" }, ["own_address", "very_wide"]],
        [{ cidr: "203.0.0.0/15" }, ["very_wide"]],
        [{ cidr: "2001:db8::/31" }, ["very_wide"]],
      ] as const) {
        const res = await block(cookie, { ...common, ...target });
        expect(res.statusCode, JSON.stringify(target)).toBe(409);
        expect(res.json().error).toMatchObject({
          key: "ip_block.must_confirm",
          details: { reasons },
        });
      }
      expect(await prisma.ipBlock.count()).toBe(0);

      expect((await block(cookie, { ...common, cidr: "203.0.0.0/16" })).statusCode).toBe(201);
      expect((await block(cookie, { ...common, cidr: "2001:db8::/32" })).statusCode).toBe(201);
      const wide = await block(cookie, { ...common, cidr: "203.0.0.0/15", confirm: true });
      expect(wide.statusCode, wide.body).toBe(201);
    });

    it("S2 201 — a CIDR is stored in the CLEAR, and that is the deliberate asymmetry", async () => {
      // `ip-address.ts` states it: a hash cannot be range-matched, so hashing a
      // CIDR would make range blocks impossible, and a range identifies a
      // NETWORK rather than a person. Asserted so the asymmetry reads as a
      // decision rather than an oversight in the next audit.
      const cookie = await superAdmin();
      const res = await block(cookie, {
        cidr: "203.0.113.0/24",
        reason: "noisy network",
        expiresAt: soon(),
      });
      expect(res.statusCode).toBe(201);
      await expectPersisted("ipBlock", { cidr: "203.0.113.0/24" }, { addressHash: null });
    });

    it("S3 201 — a host address in a CIDR is normalised to its network", async () => {
      // `203.0.113.9/24` and `203.0.113.0/24` are the same range. An operator
      // types the address they saw in a log; without the normalisation they get
      // a block that matches nothing and nobody goes looking for it.
      const cookie = await superAdmin();
      const res = await block(cookie, {
        cidr: "203.0.113.9/24",
        reason: "typed from a log line",
        expiresAt: soon(),
      });
      expect(res.statusCode).toBe(201);
      const row = await prisma.ipBlock.findFirst();
      // The stored string is what the operator typed; the MATCHING is what is
      // normalised. Asserted through the parser so the scenario measures the
      // property rather than the storage detail.
      const { parseCidr } = await import("../../../src/services/security/ip-address.js");
      expect(parseCidr(row!.cidr!)!.network).toBe(parseCidr("203.0.113.0/24")!.network);
    });

    it("S4 422 — both an address and a range, or neither", async () => {
      const cookie = await superAdmin();
      const both = await block(cookie, {
        address: "203.0.113.7",
        cidr: "203.0.113.0/24",
        reason: "r",
        expiresAt: soon(),
      });
      expect(both.statusCode).toBe(422);
      const neither = await block(cookie, { reason: "r", expiresAt: soon() });
      expect(neither.statusCode).toBe(422);
      await expectRowCount("ipBlock", {}, 0);
    });

    it("S5 422 — a malformed range is refused rather than stored matching nothing", async () => {
      const cookie = await superAdmin();
      for (const cidr of ["203.0.113.0/", "203.0.113.0/33", "not-an-address/24"]) {
        const res = await block(cookie, { cidr, reason: "r", expiresAt: soon() });
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
      }
      await expectRowCount("ipBlock", {}, 0);
    });

    it("S6 201 — an explicit `/0` is accepted once it is confirmed (#349)", async () => {
      // An empty prefix is refused as a typo. A written `/0` still asks for
      // `security.edit` and an expiry, so it is a time-bounded emergency lever.
      const cookie = await superAdmin();
      const res = await block(cookie, {
        cidr: "0.0.0.0/0",
        reason: "emergency",
        expiresAt: soon(),
        confirm: true,
      });
      expect(res.statusCode).toBe(201);
      await expectPersisted("ipBlock", { cidr: "0.0.0.0/0" }, {});
    });

    it("S7 422 — an expiry in the past, and there is no permanent block", async () => {
      const cookie = await superAdmin();
      const past = await block(cookie, {
        address: "203.0.113.7",
        reason: "r",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      });
      expect(past.statusCode).toBe(422);
      const missing = await block(cookie, { address: "203.0.113.7", reason: "r" });
      expect(missing.statusCode).toBe(400);
      await expectRowCount("ipBlock", {}, 0);
    });

    it("S8 403 — an admin without `security:manage`, and nothing is written", async () => {
      const other = await outsider();
      const res = await block(other.cookie!, {
        address: "203.0.113.7",
        reason: "r",
        expiresAt: soon(),
      });
      expect(res.statusCode).toBe(403);
      await expectRowCount("ipBlock", {}, 0);
    });

    it("S9 401 — no cookie, and nothing is written", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/ip-blocks`,
        payload: { address: "203.0.113.7", reason: "r", expiresAt: soon() },
      });
      expect(res.statusCode).toBe(401);
      await expectRowCount("ipBlock", {}, 0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/security/ip-blocks — the active list", () => {
    it("S1 200 — the list carries the reason and the expiry, and no raw address", async () => {
      const cookie = await superAdmin();
      await block(cookie, { address: "203.0.113.7", reason: "brute force", expiresAt: soon() });
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/ip-blocks`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain("brute force");
      // The whole serialised body — the hash is what is stored, so a leak would
      // have to come from somewhere other than the column.
      expect(res.body).not.toContain("203.0.113.7");
    });

    it("S2 403 — an admin without `security:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/ip-blocks`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S3 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}/ip-blocks` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/security/ip-blocks/{id}/lift — lifting one", () => {
    it("S1 200 — the round-trip: the block stops being active", async () => {
      const cookie = await superAdmin();
      const created = await block(cookie, {
        address: "203.0.113.7",
        reason: "r",
        expiresAt: soon(),
      });
      const id = (created.json() as { id: string }).id;

      const res = await app.inject({
        method: "POST",
        url: `${BASE}/ip-blocks/${id}/lift`,
        headers: { cookie },
        payload: { note: "false positive" },
      });
      expect(res.statusCode).toBe(200);

      // Lifted, not deleted: the row is the evidence that it happened.
      const row = await prisma.ipBlock.findUnique({ where: { id } });
      expect(row).not.toBeNull();
      expect(row!.liftedAt).not.toBeNull();

      const list = await app.inject({
        method: "GET",
        url: `${BASE}/ip-blocks`,
        headers: { cookie },
      });
      expect(list.body).not.toContain(id);
    });

    it("S2 404 — an id that is not a block", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/ip-blocks/00000000-0000-4000-8000-000000000000/lift`,
        headers: { cookie },
        payload: {},
      });
      expectError(res, 404);
    });

    it("S3 403 — an admin without `security:manage`, and the block survives", async () => {
      const cookie = await superAdmin();
      const created = await block(cookie, {
        address: "203.0.113.7",
        reason: "r",
        expiresAt: soon(),
      });
      const id = (created.json() as { id: string }).id;
      const other = await outsider();
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/ip-blocks/${id}/lift`,
        headers: { cookie: other.cookie! },
        payload: {},
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted("ipBlock", { id }, { liftedAt: null });
    });

    it("S4 401 — no cookie, and the block survives", async () => {
      const cookie = await superAdmin();
      const created = await block(cookie, {
        address: "203.0.113.7",
        reason: "r",
        expiresAt: soon(),
      });
      const id = (created.json() as { id: string }).id;
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/ip-blocks/${id}/lift`,
        payload: {},
      });
      expect(res.statusCode).toBe(401);
      await expectPersisted("ipBlock", { id }, { liftedAt: null });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/security/ip-blocks/overview — how many and the trend", () => {
    it("S1 200 — the count reflects the rows, and a lifted block is not active", async () => {
      const cookie = await superAdmin();
      const a = await block(cookie, { address: "203.0.113.7", reason: "r", expiresAt: soon() });
      await block(cookie, { address: "203.0.113.8", reason: "r", expiresAt: soon() });

      const before = await app.inject({
        method: "GET",
        url: `${BASE}/ip-blocks/overview`,
        headers: { cookie },
      });
      expect(before.statusCode).toBe(200);
      expect((before.json() as { active: number }).active).toBe(2);

      await app.inject({
        method: "POST",
        url: `${BASE}/ip-blocks/${(a.json() as { id: string }).id}/lift`,
        headers: { cookie },
        payload: {},
      });
      const after = await app.inject({
        method: "GET",
        url: `${BASE}/ip-blocks/overview`,
        headers: { cookie },
      });
      expect((after.json() as { active: number }).active).toBe(1);
    });

    it("🔴 S5 200 — thirty days of the instance's own calendar day, with zeros, split by who (#222)", async () => {
      const cookie = await superAdmin();
      await prisma.setting.upsert({
        where: { key: "reports_timezone" },
        create: {
          key: "reports_timezone",
          group: "commerce",
          label: "z",
          type: "SELECT",
          value: "Asia/Tehran",
        },
        update: { value: "Asia/Tehran" },
      });
      const dayMs = 86_400_000;
      const tehranDay = (at: Date) =>
        new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran" }).format(at);
      const today = tehranDay(new Date());
      const daysAgo = (days: number) =>
        new Date(Date.parse(`${today}T12:00:00Z`) - days * dayMs).toISOString().slice(0, 10);
      const made = (createdAt: Date, createdByKind: string) =>
        prisma.ipBlock.create({
          data: { addressHash: "h", reason: "r", createdByKind, createdAt, expiresAt: soon() },
        });
      // 21:00 UTC is already the next day in Tehran.
      await made(new Date(`${daysAgo(5)}T21:00:00Z`), "SYSTEM");
      await made(new Date(`${daysAgo(4)}T10:00:00Z`), "SYSTEM");
      await made(new Date(`${daysAgo(4)}T10:00:00Z`), "OPERATOR");
      await made(new Date(`${daysAgo(29)}T10:00:00Z`), "OPERATOR");
      // The day before the first one shown.
      await made(new Date(`${daysAgo(30)}T10:00:00Z`), "SYSTEM");

      const body = (
        await app.inject({ method: "GET", url: `${BASE}/ip-blocks/overview`, headers: { cookie } })
      ).json() as {
        timeZone: string;
        daily: { date: string; automatic: number; manual: number }[];
      };
      expect(body.timeZone).toBe("Asia/Tehran");
      expect(body.daily.map((day) => day.date)).toEqual(
        Array.from({ length: 30 }, (_, index) => daysAgo(29 - index)),
      );
      expect(body.daily.filter((day) => day.automatic + day.manual > 0)).toEqual([
        { date: daysAgo(29), automatic: 0, manual: 1 },
        { date: daysAgo(4), automatic: 2, manual: 1 },
      ]);
    });

    it("S2 403 — an admin without `security:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/ip-blocks/overview`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S3 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}/ip-blocks/overview` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/security/login-attempts — the sign-in log", () => {
    it("S1 200 — the page size is BOUNDED, however large the request asks for (AC3)", async () => {
      // AC 3 asks for a bounded page size by name. It is bounded twice, and the
      // outer bound is the stronger one — worth measuring rather than assuming
      // the usual clamp.
      //
      // The QUERY SCHEMA refuses an out-of-range `pageSize` with a 400. Only a
      // value inside the schema's range reaches `resolvePage`, whose clamp is
      // then the belt to that braces. A refusal beats a silent clamp here: a
      // caller who asked for 100,000 rows and received 100 with a 200 has no
      // way to know their request was not honoured, and will page through the
      // log believing they have seen it all.
      const cookie = await superAdmin();
      // From `common.schemas.js`, which is where the constant is DEFINED —
      // `utils/pagination.js` imports it without re-exporting, so reading it
      // from there yields `undefined` and the request carries the literal
      // string. That produced a 400 that looked exactly like the refusal this
      // scenario is about.
      const { PAGE_SIZE_MAX } = await import("../../../src/models/common.schemas.js");

      const refused = await app.inject({
        method: "GET",
        url: `${BASE}/login-attempts?pageSize=100000`,
        headers: { cookie },
      });
      expect(refused.statusCode).toBe(400);

      const accepted = await app.inject({
        method: "GET",
        url: `${BASE}/login-attempts?pageSize=${PAGE_SIZE_MAX}`,
        headers: { cookie },
      });
      expect(accepted.statusCode).toBe(200);
      expect((accepted.json() as { pageSize: number }).pageSize).toBe(PAGE_SIZE_MAX);
      // This route restates `maximum: 100` and `default: 20` rather than using
      // the shared constants. They agree today; the duplication is the kind
      // #531 was about, and it is recorded in the scenario document.
    });

    it("S2 403 — an admin without the capability", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/login-attempts`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S3 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}/login-attempts` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/security/sensitive-actions — the declared policies", () => {
    it("S1 200 — the declared actions and whether the counters are DEGRADED", async () => {
      // The degraded flag is the one piece of state that changes what every
      // threshold on the page means, per the route's own description. A page
      // that omitted it would show thresholds that are not in force.
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/sensitive-actions`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { actions: unknown[]; countersDegraded?: boolean };
      expect(Array.isArray(body.actions)).toBe(true);
      expect(body.actions.length).toBeGreaterThan(0);
      // `countersDegraded`, not `degraded` — the name says WHICH thing is
      // degraded, which matters on a page whose every number is a counter
      // threshold.
      expect(typeof body.countersDegraded).toBe("boolean");
    });

    it("🔴 S4 200 — each action is named in the reader's language, with its key (#368)", async () => {
      const cookie = await superAdmin();
      const named = async (locale: string) => {
        const res = await app.inject({
          method: "GET",
          url: `${BASE}/sensitive-actions`,
          headers: { cookie, "accept-language": locale },
        });
        return res.json().actions as { key: string; label: string; labelKey: string }[];
      };
      const [fa, en] = [await named("fa"), await named("en")];
      for (const { key, label, labelKey } of fa) {
        expect(labelKey).toBe(`ip_block.sensitive_action.${key}`);
        expect(label, key).toMatch(/[\u0600-\u06FF]/);
      }
      expect(en.find(({ key }) => key === "auth.sign_in")!.label).toBe("Sign in");
    });

    it("S2 403 — an admin without the capability", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/sensitive-actions`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S3 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}/sensitive-actions` });
      expect(res.statusCode).toBe(401);
    });
  });
});
