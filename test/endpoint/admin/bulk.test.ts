import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, giveSystemRole } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";
import { expectPersisted, expectRowCount } from "../../helpers/round-trip.js";
import { ADMIN_RESOURCES } from "../../../src/services/admin/admin-resources.js";

/**
 * T30.63 — the bulk-action engine (#632), the two `/admin/bulk` routes.
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-bulk.test.ts` (M21 T21.5) proves a whole batch
 * succeeding, partial success with a bad id, the 403 without the resource or
 * action capability, the 400s for an unknown resource, an unknown action, empty
 * ids and an over-cap batch, id de-duplication, `dryRun` validating without
 * mutating, the single summary audit row, the suppressed per-order customer
 * email on a bulk advance, the invalid status param, the action listing, and
 * the step-up wall for an admin whose 2FA policy requires it.
 *
 * That is nearly all of AC 3 and AC 4. This file takes what it does not reach:
 * what the audit row actually *says*, and the feature gate.
 *
 * ## A note on AC 3's wording
 *
 * The acceptance criterion asks that "a payload with one invalid id does not
 * half-apply". The documented semantics are the opposite, and deliberately so —
 * the route's own summary reads "Run a bulk action across ids (partial-success,
 * per-record results)", and the M21 suite asserts exactly that. The criterion's
 * escape clause is "per the documented semantics", so partial success is the
 * contract and the scenarios here assert it rather than contradict it.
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

// F-083: a handler that fails with a fault rather than a refusal. Off unless a
// test sets `faultFor`, so every other test runs the real handlers.
const fault = vi.hoisted(() => ({ faultFor: null as string | null }));
vi.mock("../../../src/services/admin-bulk/registry.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../../src/services/admin-bulk/registry.js")>();
  return {
    ...real,
    getBulkAction: (...args: Parameters<typeof real.getBulkAction>) => {
      const def = real.getBulkAction(...args);
      if (!def) return def;
      return {
        ...def,
        run: async (id: string, ...rest: unknown[]) => {
          if (id === fault.faultFor) {
            throw new Error('connect ECONNREFUSED 10.0.0.7:5432 password authentication for "app"');
          }
          return (def.run as (...a: unknown[]) => Promise<unknown>)(id, ...rest);
        },
      };
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");

interface BulkResult {
  processed: number;
  succeeded: number;
  failed: number;
  dryRun: boolean;
  results: { id: string; ok: boolean; error?: string; errorKey?: string }[];
}

describe("admin bulk actions (T30.63)", () => {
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

  const run = (cookie: string, resource: string, body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/bulk/${resource}`,
      headers: { cookie },
      payload: body,
    });

  async function leads(n: number): Promise<string[]> {
    const form = await prisma.form.create({
      data: { slug: `f-${Math.random().toString(36).slice(2)}`, title: "F" },
    });
    const ids: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const row = await prisma.formSubmission.create({
        data: { formId: form.id, contactEmail: `c${i}@x.co`, valuesJson: {}, status: "NEW" },
      });
      ids.push(row.id);
    }
    return ids;
  }

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/bulk/{resource} — running an action across ids", () => {
    it("🔴 S1 200 — the same change is attributable one at a time AND in bulk (#947)", async () => {
      // AC 4 asks that every applied action is audited. The summary row's own
      // comment used to say "each record was audited by its delegate" — and
      // that was the justification for the row carrying no ids. It was not
      // true: no bulk handler audits, and the services they delegate to do not
      // either. In this codebase the per-record audit is written by the
      // CONTROLLER, which the bulk path does not go through. Three leads
      // closed, two of them in a batch, left a log that could attribute one.
      //
      // The comparison stays inside the scenario rather than only in the issue,
      // because "the bulk row has ids" on its own does not show what was won.
      const cookie = await superAdmin();
      const [solo, a, b] = await leads(3);

      const single = await app.inject({
        method: "PATCH",
        url: `/admin/submissions/${solo}/status`,
        headers: { cookie },
        payload: { status: "CLOSED" },
      });
      expect(single.statusCode).toBe(200);
      const afterSingle = await prisma.auditLog.findMany();
      expect(afterSingle).toHaveLength(1);
      expect(afterSingle[0]).toMatchObject({
        action: "submission.status_change",
        targetType: "submission",
        targetId: solo,
      });

      await prisma.auditLog.deleteMany();

      const bulk = await run(cookie, "submissions", {
        action: "set_status",
        ids: [a, b],
        params: { status: "CLOSED" },
      });
      expect(bulk.statusCode).toBe(200);
      expect(bulk.json() as BulkResult).toMatchObject({ processed: 2, succeeded: 2, failed: 0 });
      await expectRowCount("formSubmission", { status: "CLOSED" }, 3);

      const afterBulk = await prisma.auditLog.findMany();
      expect(afterBulk).toHaveLength(1);
      expect(afterBulk[0]).toMatchObject({
        action: "bulk.submissions.set_status",
        // Still no single `targetId` — a batch has no one subject — but the
        // subjects are named, which is the question an audit log is kept for.
        targetId: null,
        metadata: { requested: 2, processed: 2, succeeded: 2, failed: 0, failures: [] },
      });
      expect(
        ((afterBulk[0]!.metadata as { applied: string[] }).applied ?? []).sort(),
        "the log must say WHICH records changed",
      ).toEqual([a, b].sort());
    });

    it("🔴 S1b 200 — a batch of three says which changed and which did not (#947 AC5)", async () => {
      // ≥ 3 records, per AC5, and deliberately a PARTIAL failure: the question
      // an auditor asks of a partial batch is which of the ids in `results`
      // were the ones that actually changed, and counts cannot answer it.
      const cookie = await superAdmin();
      const [a, b, c] = await leads(3);
      const ghost = "does-not-exist";

      const res = await run(cookie, "submissions", {
        action: "set_status",
        ids: [a, b, c, ghost],
        params: { status: "CLOSED" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json() as BulkResult).toMatchObject({ processed: 4, succeeded: 3, failed: 1 });

      const row = (await prisma.auditLog.findMany())[0]!;
      const metadata = row.metadata as {
        applied: string[];
        failures: { id: string; error: string | null }[];
      };
      expect(metadata.applied.sort()).toEqual([a, b, c].sort());
      // 🔴 Applied and failed are SEPARATE lists, not one list with a flag: the
      // question is "which ones actually changed", and a reader scanning a flag
      // gets that wrong once and never notices.
      expect(metadata.failures.map((failure) => failure.id)).toEqual([ghost]);
      expect(metadata.failures[0]!.error, "a failure says why").toBeTruthy();
      // The rows agree with the log — the record is of what happened, not of
      // what was asked for.
      await expectRowCount("formSubmission", { status: "CLOSED" }, 3);
    });

    it("🔴 S1c 200 — an id sent twice is recorded as sent twice (#947 AC3)", async () => {
      // A duplicate is deduplicated before the loop, so it is never attempted a
      // second time — which makes it a SKIPPED id rather than a failed one, and
      // without recording it `processed` silently disagrees with what the
      // operator submitted. The distinction AC3 asks for.
      const cookie = await superAdmin();
      const [a, b] = await leads(2);

      const res = await run(cookie, "submissions", {
        action: "set_status",
        ids: [a, b, a],
        params: { status: "CLOSED" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json() as BulkResult).toMatchObject({ processed: 2, succeeded: 2, failed: 0 });

      const metadata = (await prisma.auditLog.findMany())[0]!.metadata as {
        requested: number;
        processed: number;
        duplicates?: string[];
      };
      expect(metadata.requested, "what the operator sent").toBe(3);
      expect(metadata.processed, "what was attempted").toBe(2);
      expect(metadata.duplicates).toEqual([a]);
    });

    it("🔴 S2 200 — the response and the log agree on the per-id outcomes (#947)", async () => {
      // The information exists at the moment of the request — `results` carries
      // an entry per id with its own `ok` — and it is now written down, which
      // is what turns this from a limitation into a record.
      const cookie = await superAdmin();
      const [a, b] = await leads(2);
      const res = await run(cookie, "submissions", {
        action: "set_status",
        ids: [a, b, "does-not-exist"],
        params: { status: "CLOSED" },
      });
      const body = res.json() as BulkResult;
      expect(body).toMatchObject({ processed: 3, succeeded: 2, failed: 1 });
      expect(body.results.map((r) => r.id).sort()).toEqual([a, b, "does-not-exist"].sort());
      expect(body.results.find((r) => r.id === "does-not-exist")).toMatchObject({ ok: false });

      const metadata = (await prisma.auditLog.findMany())[0]!.metadata as {
        applied: string[];
        failures: { id: string }[];
      };
      // 🔴 The response and the row are derived from one list, so they cannot
      // disagree — asserted rather than assumed, because two producers of one
      // fact is how they start to.
      expect(metadata.applied.sort()).toEqual(
        body.results
          .filter((r) => r.ok)
          .map((r) => r.id)
          .sort(),
      );
      expect(metadata.failures.map((f) => f.id).sort()).toEqual(
        body.results
          .filter((r) => !r.ok)
          .map((r) => r.id)
          .sort(),
      );
    });

    it("🔴 F-083 200 — a fault's own text is neither shown nor stored; a refusal's sentence still is", async () => {
      const cookie = await superAdmin();
      const [a, b] = await leads(2);
      fault.faultFor = b!;
      try {
        const res = await run(cookie, "submissions", {
          action: "set_status",
          ids: [a, b, "does-not-exist"],
          params: { status: "CLOSED" },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as BulkResult & {
          results: { id: string; ok: boolean; error?: string; errorKey?: string }[];
        };
        expect(body).toMatchObject({ succeeded: 1, failed: 2 });
        const faulted = body.results.find((r) => r.id === b)!;
        expect(faulted).toEqual({
          id: b,
          ok: false,
          error: "Something went wrong.",
          errorKey: "INTERNAL_SERVER_ERROR",
        });
        // A refusal the code meant keeps its own key.
        const missing = body.results.find((r) => r.id === "does-not-exist")!;
        expect(missing.ok).toBe(false);
        expect(missing.errorKey).toBeDefined();
        expect(missing.errorKey).not.toBe("INTERNAL_SERVER_ERROR");

        // Nothing of the driver's text reached the response or the log row.
        expect(res.body).not.toMatch(/ECONNREFUSED|10\.0\.0\.7|password/);
        const rows = await prisma.auditLog.findMany();
        expect(JSON.stringify(rows.map((r) => r.metadata))).not.toMatch(
          /ECONNREFUSED|10\.0\.0\.7|password/,
        );
        // The faulted row was not changed.
        const row = await prisma.formSubmission.findUniqueOrThrow({ where: { id: b! } });
        expect(row.status).toBe("NEW");
      } finally {
        fault.faultFor = null;
      }
    });

    it("S3 400 — a batch whose feature is switched off is refused (AC1 ∩ AC4)", async () => {
      // Every bulk action may declare a feature, and `submissions` declares
      // `forms`. Switching the module off must take its bulk actions with it —
      // otherwise the one endpoint that mutates many rows at once is the one
      // that outlives the module's own gate.
      const cookie = await superAdmin();
      const [a, b] = await leads(2);
      await prisma.featureFlag.upsert({
        where: { key: "forms" },
        create: { key: "forms", enabled: false },
        update: { enabled: false },
      });
      const { bustFeatureStatesCache } =
        await import("../../../src/lib/cache/feature-flags-cache.js");
      await bustFeatureStatesCache();

      const res = await run(cookie, "submissions", {
        action: "set_status",
        ids: [a, b],
        params: { status: "CLOSED" },
      });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      // Nothing moved.
      await expectRowCount("formSubmission", { status: "CLOSED" }, 0);
      await expectRowCount("auditLog", {}, 0);
    });

    it("S4 200 — a dry run writes no rows AND no audit", async () => {
      // M21 proves a dry run does not mutate. What it does not assert is that a
      // dry run leaves no audit row — a validation pass recorded as an action is
      // a log that reports work nobody did.
      const cookie = await superAdmin();
      const [a, b] = await leads(2);
      const res = await run(cookie, "submissions", {
        action: "set_status",
        ids: [a, b],
        params: { status: "CLOSED" },
        dryRun: true,
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as BulkResult).dryRun).toBe(true);
      await expectRowCount("formSubmission", { status: "CLOSED" }, 0);
      await expectRowCount("auditLog", {}, 0);
    });

    it("S5 403 — an admin without the resource capability, and nothing moves", async () => {
      const other = await asAdminWithCapability(app, ["media:manage"] as never);
      const [a] = await leads(1);
      const res = await run(other.cookie!, "submissions", {
        action: "set_status",
        ids: [a],
        params: { status: "CLOSED" },
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted("formSubmission", { id: a }, { status: "NEW" });
      await expectRowCount("auditLog", {}, 0);
    });

    it("S6 400 — an action this resource does not declare, and nothing moves", async () => {
      const cookie = await superAdmin();
      const [a] = await leads(1);
      const res = await run(cookie, "submissions", { action: "incinerate", ids: [a] });
      expect(res.statusCode).toBe(400);
      await expectPersisted("formSubmission", { id: a }, { status: "NEW" });
    });

    it("S7 400 — more ids than the cap, refused before anything is applied", async () => {
      // The cap is 200. The assertion that matters is the second one: an
      // over-cap batch must be refused whole, not truncated and half-applied.
      const cookie = await superAdmin();
      const real = await leads(2);
      const padding = Array.from({ length: 250 }, (_, i) => `pad-${i}`);
      const res = await run(cookie, "submissions", {
        action: "set_status",
        ids: [...real, ...padding],
        params: { status: "CLOSED" },
      });
      expect(res.statusCode).toBe(400);
      await expectRowCount("formSubmission", { status: "CLOSED" }, 0);
    });

    it("S8 401 — no cookie, and nothing moves", async () => {
      const [a] = await leads(1);
      const res = await app.inject({
        method: "POST",
        url: "/admin/bulk/submissions",
        payload: { action: "set_status", ids: [a], params: { status: "CLOSED" } },
      });
      expect(res.statusCode).toBe(401);
      await expectPersisted("formSubmission", { id: a }, { status: "NEW" });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/bulk/{resource}/actions — what this admin may run", () => {
    it("S1 200 — the listing drops an action whose feature is off", async () => {
      // The read side of S3 above, and the pair matters: an action that is
      // listed and then refused is a button that fails when pressed. Both
      // predicates are asserted so the two stay in step.
      const cookie = await superAdmin();
      const before = await app.inject({
        method: "GET",
        url: "/admin/bulk/submissions/actions",
        headers: { cookie },
      });
      expect(before.statusCode).toBe(200);
      const listed = (before.json() as { actions: { action: string }[] }).actions;
      expect(listed.map((a) => a.action)).toContain("set_status");

      await prisma.featureFlag.upsert({
        where: { key: "forms" },
        create: { key: "forms", enabled: false },
        update: { enabled: false },
      });
      const { bustFeatureStatesCache } =
        await import("../../../src/lib/cache/feature-flags-cache.js");
      await bustFeatureStatesCache();

      const after = await app.inject({
        method: "GET",
        url: "/admin/bulk/submissions/actions",
        headers: { cookie },
      });
      expect(after.statusCode).toBe(200);
      expect((after.json() as { actions: { action: string }[] }).actions).toEqual([]);
    });

    it("🔴 S5 200 — every action says what its `params` takes, and the run agrees (#222)", async () => {
      await seedOrderWorkflowForTest();
      const cookie = await superAdmin();
      interface Listed {
        action: string;
        params: { key: string; required: boolean; values: string[] | null }[] | null;
      }
      const listed: [string, Listed][] = [];
      for (const resource of Object.keys(ADMIN_RESOURCES)) {
        const res = await app.inject({
          method: "GET",
          url: `/admin/bulk/${resource}/actions`,
          headers: { cookie },
        });
        for (const action of (res.json() as { actions: Listed[] }).actions) {
          listed.push([resource, action]);
        }
      }
      expect(listed.length).toBeGreaterThan(20);
      const rehearse = (resource: string, action: string, params: Record<string, unknown>) =>
        app.inject({
          method: "POST",
          url: `/admin/bulk/${resource}`,
          headers: { cookie },
          payload: { action, ids: ["nobody-has-this"], params, dryRun: true },
        });
      for (const [resource, { action, params }] of listed) {
        const name = `${resource}:${action}`;
        expect(params, `${name} describes its params`).not.toBeNull();
        // Refused without its params exactly when it says one is required.
        const bare = await rehearse(resource, action, {});
        const required = params!.some((param) => param.required);
        expect(bare.statusCode >= 400, `${name} without params: ${bare.body}`).toBe(required);
      }

      // An optional one is refused by nothing when it is not described, so the
      // verbs that keep a note are named.
      const noted = listed.filter(([, a]) => a.params!.some((param) => param.key === "note"));
      expect([...new Set(noted.map(([resource]) => resource))].sort()).toEqual([
        "case_documents",
        "cases",
        "orders",
        "ugc",
      ]);

      const status = listed.find(([resource, a]) => resource === "submissions" && a.params?.length);
      expect(status![1].params).toMatchObject([{ key: "status", type: "string", required: true }]);
      const values = status![1].params![0]!.values!;
      expect(values).toContain("NEW");
      expect((await rehearse("submissions", "set_status", { status: values[0] })).statusCode).toBe(
        200,
      );
      const lower = await rehearse("submissions", "set_status", { status: "new" });
      expect(expectError(lower, 400).key).toBe("admin.params_status_must_be_a_valid_2");
      const advance = listed.find(
        ([resource, a]) => resource === "orders" && a.action === "advance",
      );
      expect(advance![1].params![0]!.values).toContain("shipped");
      // Every way there asks for a confirmation a batch cannot give (#358).
      expect(advance![1].params![0]!.values).not.toContain("cancelled");
    });

    it("🔴 F-588: the menu's labels are in the request's language, not English constants", async () => {
      const cookie = await superAdmin();
      const get = async (lang: string) =>
        (
          (
            await app.inject({
              method: "GET",
              url: "/admin/bulk/submissions/actions",
              headers: { cookie, "accept-language": lang },
            })
          ).json() as { actions: { action: string; label: string; labelKey: string | null }[] }
        ).actions;
      const en = await get("en");
      const fa = await get("fa");
      expect(en.find((a) => a.action === "mark_read")!.label).toBe("Mark read");
      const faLabel = fa.find((a) => a.action === "mark_read")!.label;
      expect(faLabel).not.toBe("Mark read");
      expect(faLabel).toMatch(/[\u0600-\u06FF]/);
      // The key the panel may keep a word of its own by (#20 D14).
      expect(fa.find((a) => a.action === "mark_read")!.labelKey).toBe(
        "admin.bulk_label.submissions.mark_read",
      );
    });

    it("S2 400 — a resource nobody declares", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "GET",
        url: "/admin/bulk/unicorns/actions",
        headers: { cookie },
      });
      expect(res.statusCode).toBe(400);
    });

    it("S3 403 — an admin without the resource capability", async () => {
      const other = await asAdminWithCapability(app, ["media:manage"] as never);
      const res = await app.inject({
        method: "GET",
        url: "/admin/bulk/submissions/actions",
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S4 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: "/admin/bulk/submissions/actions" });
      expect(res.statusCode).toBe(401);
    });
  });
});
