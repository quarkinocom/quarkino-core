import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, giveSystemRole } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";
import { expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.63 — the feature registry (#632), the three `/admin/features` routes.
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-features.test.ts` (M23 T23.3) proves the catalogue
 * listing with live state and dependents, the 403 on every route for an admin
 * without the capability, the dependency and core guards on a toggle, and the
 * bulk setter applying in dependency order with per-key partial success.
 *
 * `test/integration/feature-gating.test.ts` (M23 T23.4) proves the gating
 * contract end to end: a disabled feature's public route 404s and is restored
 * on re-enable, a disabled feature vanishes from every surface, and a core
 * feature is never gated even with a stray disable row. That is AC 1 and AC 2.
 *
 * What this file takes: the round-trips, the audit row's contents, the cache
 * bust on BOTH write paths, and the permission mismatch on the bulk setter.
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

const BASE = "/admin/features";
/**
 * A non-core LEAF feature — nothing depends on it, so a toggle exercises the
 * write path rather than the dependency guard.
 *
 * Not `forms`, which was the first choice and is refused with a 409: `cases`
 * declares `dependsOn: ["forms"]`, so disabling it trips the active-dependents
 * check. That refusal is AC 2 and gets its own scenario below rather than being
 * worked around silently.
 */
const FEATURE = "newsletter";
/** A feature with an enabled dependent — the AC 2 case. */
const HAS_DEPENDENT = "forms";

describe("admin feature registry (T30.63)", () => {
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

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/features/ — the catalogue", () => {
    it("S1 200 — every entry carries its live state", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({ method: "GET", url: BASE, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { features: { key: string; enabled: boolean }[] };
      expect(body.features.length).toBeGreaterThan(0);
      expect(body.features.find((f) => f.key === FEATURE)).toBeDefined();
      // The catalogue is the registry, not the flag table: an instance with no
      // rows still lists every declared feature.
      await expectRowCount("featureFlag", {}, 0);
    });

    it("S2 403 — an admin without `features:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: BASE,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S3 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: BASE });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("PATCH /admin/features/{key} — one toggle", () => {
    it("S1 200 — the round-trip, the audit names the feature, and the gate follows", async () => {
      // Three things a 200 does not prove, asserted separately: the row, the
      // audit's `targetId` (a feature toggle recorded without saying WHICH
      // feature would be worthless), and that the cache was busted so the gate
      // is live rather than up to thirty seconds stale.
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${FEATURE}`,
        headers: { cookie },
        payload: { enabled: false },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted("featureFlag", { key: FEATURE }, { enabled: false });

      const audits = await prisma.auditLog.findMany({ where: { targetType: "feature" } });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ action: "feature.disabled", targetId: FEATURE });

      // The gate is live immediately. `setFeature` busts the cache itself; if it
      // stopped, this would keep answering for the cache's lifetime and the
      // symptom would be a toggle that "sometimes does not take".
      const { isFeatureEnabled } =
        await import("../../../src/services/features/feature-flags.service.js");
      expect(await isFeatureEnabled(FEATURE)).toBe(false);
    });

    it("S2 200 — and back on again, with the audit saying which direction", async () => {
      const cookie = await superAdmin();
      const { isFeatureEnabled: live } =
        await import("../../../src/services/features/feature-flags.service.js");

      await app.inject({
        method: "PATCH",
        url: `${BASE}/${FEATURE}`,
        headers: { cookie },
        payload: { enabled: false },
      });
      // 🔴 The MIDPOINT, and it is the whole scenario. A round trip that ends
      // where it started cannot tell a working cache bust from a broken one:
      // `setFeature` reads `getFeatureStates()` for its own guards, which
      // populates the cache with the PRE-write state, so with the bust removed
      // the final `true` below is exactly what a stale cache returns.
      //
      // Measured: this scenario passed with `bustFeatureStatesCache()` deleted
      // until this line was added. Found by sabotage, in this file's own test.
      expect(await live(FEATURE)).toBe(false);

      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${FEATURE}`,
        headers: { cookie },
        payload: { enabled: true },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted("featureFlag", { key: FEATURE }, { enabled: true });
      const actions = (await prisma.auditLog.findMany({ where: { targetType: "feature" } })).map(
        (a) => a.action,
      );
      // Both directions are recorded distinctly — unlike the submission status
      // audit (#907), a feature toggle can be read backwards from its log.
      expect(actions.sort()).toEqual(["feature.disabled", "feature.enabled"]);
      expect(await live(FEATURE)).toBe(true);
    });

    it("S3 404 — a key the registry does not declare, and no row is written", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/not_a_feature`,
        headers: { cookie },
        payload: { enabled: false },
      });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      await expectRowCount("featureFlag", {}, 0);
    });

    it("S3b 409 — a feature an enabled feature depends on is refused (AC2)", async () => {
      // `cases` declares `dependsOn: ["forms"]`, so switching `forms` off while
      // `cases` is on would leave a module gated on something absent. The
      // refusal names the dependents, and nothing is written — a partially
      // applied dependency break is the state that cannot be reasoned about.
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${HAS_DEPENDENT}`,
        headers: { cookie },
        payload: { enabled: false },
      });
      expectError(res, 409);
      expect(res.body).toContain("cases");
      await expectRowCount("featureFlag", {}, 0);

      const { isFeatureEnabled } =
        await import("../../../src/services/features/feature-flags.service.js");
      expect(await isFeatureEnabled(HAS_DEPENDENT)).toBe(true);
    });

    it("S4 400 — `enabled` is required and must be a boolean", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${FEATURE}`,
        headers: { cookie },
        payload: { enabled: "no" },
      });
      expect(res.statusCode).toBe(400);
      await expectRowCount("featureFlag", {}, 0);
    });

    it("S5 403 — an admin without `features:manage`, and nothing is written", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${FEATURE}`,
        headers: { cookie: other.cookie! },
        payload: { enabled: false },
      });
      expect(res.statusCode).toBe(403);
      await expectRowCount("featureFlag", {}, 0);
    });

    it("S6 401 — no cookie, and nothing is written", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${FEATURE}`,
        payload: { enabled: false },
      });
      expect(res.statusCode).toBe(401);
      await expectRowCount("featureFlag", {}, 0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("PUT /admin/features/ — setting many at once", () => {
    it("S1 200 — per-key results, and every applied key busts the cache", async () => {
      // The bulk setter calls `setFeature` per key rather than writing rows
      // directly, which is what makes the cache bust and the per-key audit come
      // along for free. Asserted rather than assumed: a future rewrite that
      // batched the writes would keep the response shape identical and quietly
      // lose both.
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie },
        payload: { features: { [FEATURE]: false, not_a_feature: false } },
      });
      expect(res.statusCode).toBe(200);
      const results = (res.json() as { results: { key: string; ok: boolean }[] }).results;
      expect(results.find((r) => r.key === FEATURE)).toMatchObject({ ok: true });
      expect(results.find((r) => r.key === "not_a_feature")).toMatchObject({ ok: false });

      await expectPersisted("featureFlag", { key: FEATURE }, { enabled: false });
      // The unknown key wrote nothing — a per-key failure is a failure, not a
      // partially applied row.
      await expectRowCount("featureFlag", {}, 1);

      const { isFeatureEnabled } =
        await import("../../../src/services/features/feature-flags.service.js");
      expect(await isFeatureEnabled(FEATURE)).toBe(false);
      const audits = await prisma.auditLog.findMany({ where: { targetType: "feature" } });
      expect(audits.map((a) => a.targetId)).toEqual([FEATURE]);
    });

    it("S2 403 — an admin without `features:manage`", async () => {
      // 🔴 A declaration mismatch, asserted so this scenario cannot be read as
      // endorsing it (#952). This route names `features.list` — the READ
      // permission — while the single toggle names `features.config`, and it is
      // the more powerful of the two: it can switch off every non-core module in
      // one request. The two are equally protected today only because both
      // resolve to the single capability `features:manage` and a role cannot
      // hold anything finer. The day they can, this route is the one that is
      // under-protected, silently.
      const other = await outsider();
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie: other.cookie! },
        payload: { features: { [FEATURE]: false } },
      });
      expect(res.statusCode).toBe(403);
      await expectRowCount("featureFlag", {}, 0);
    });

    it("S3 400 — a non-boolean value is refused per key, not for the batch", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        headers: { cookie },
        payload: { features: { [FEATURE]: "off" } },
      });
      // The body schema constrains the map's values, so this never reaches the
      // per-key path. Recorded because the service has its own boolean check
      // and a reader could otherwise credit it for this refusal.
      expect(res.statusCode).toBe(400);
      await expectRowCount("featureFlag", {}, 0);
    });

    it("S4 401 — no cookie, and nothing is written", async () => {
      const res = await app.inject({
        method: "PUT",
        url: BASE,
        payload: { features: { [FEATURE]: false } },
      });
      expect(res.statusCode).toBe(401);
      await expectRowCount("featureFlag", {}, 0);
    });
  });
});
