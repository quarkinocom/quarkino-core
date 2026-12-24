import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What support DID in one visit (M64 T64.2, #171).
 *
 * The claims here are about a BOUNDARY and about a silence.
 *
 * The boundary is R64.1: `impersonatorId` plus a timestamp separates two visits
 * an hour apart and cannot separate two five minutes apart, so the sharpest
 * case in this file is two visits by one operator to one customer, back to
 * back. If the grouping were ever inferred from time again, that is the test
 * that would say so.
 *
 * The silence is AC 3, and it is the one a test can most easily be written to
 * miss: a visit with no rows means no ACTION was recorded, and it does not mean
 * nothing happened. Nothing audits reads. The view has to say so in the
 * payload, because a client cannot infer it and everybody will assume the
 * stronger claim on its behalf.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser, asBareAdmin } = await import("../helpers/actors.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { mintStepUpToken } = await import("../../src/services/security/step-up.service.js");
const { issueTokenPair } = await import("../../src/services/auth/token.service.js");
const { listSupportVisits, supportVisit } =
  await import("../../src/services/security/support-visit.service.js");

/** The root reads every visit; what a tenant reads is `support-visits.test.ts`. */
const EVERY_VISIT = { organizationId: "org_root", orgScope: "all_orgs" } as const;

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

async function operator(capability = "impersonation:manage") {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `op_${unique()}`,
      name: "Operator",
      level: 80,
      capabilities: {
        create: [
          { capability },
          { capability: "audit:read" },
          // So the AC 6 fixture can produce an act OUTSIDE the visit that is
          // actually audited — a 403 leaves no row, and the test would then be
          // asserting on an absence it caused itself.
          { capability: "users:manage" },
        ],
      },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  await invalidateUser(actor.id);
  const pair = await issueTokenPair(app, actor.id, {});
  const stepUp = await mintStepUpToken(app, actor.id);
  return {
    id: actor.id,
    cookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}; step_up=${stepUp.token}`,
  };
}

function cookieValue(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers["set-cookie"];
  const all = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  for (const line of all) {
    const match = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(line);
    if (match) return match[1]!;
  }
  throw new Error(`no ${name} cookie`);
}

/** Start a visit through the real route and return the session cookie. */
async function startVisit(op: { id: string; cookie: string }, subjectId: string, kind = "write") {
  const res = await app.inject({
    method: "POST",
    url: `/admin/users/${subjectId}/impersonate${kind === "readonly" ? "/readonly" : ""}`,
    headers: { cookie: op.cookie },
  });
  expect(res.statusCode).toBe(200);
  const row = await prisma.auditLog.findFirstOrThrow({
    where: { action: "impersonation.start", actorId: op.id },
    orderBy: { createdAt: "desc" },
  });
  return {
    visitId: row.impersonationVisitId!,
    cookie: `access_token=${cookieValue(res, "access_token")}`,
  };
}

/* --- AC 1, AC 2: one read, every act, in order ---------------------------- */

describe("one visit's acts, in order (AC 1)", () => {
  it("returns every audited action taken during it, with target and time", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);

    // Two audited acts inside the session. `impersonation.denied` is written by
    // the denylist hook, which is a real act the reviewer must see: an attempt
    // to change the customer's credentials from a support session is exactly
    // the row somebody goes looking for.
    for (const url of ["/me/security/2fa", "/me/security/sessions"]) {
      await app.inject({ method: "POST", url, headers: { cookie: visit.cookie }, payload: {} });
    }

    const detail = await supportVisit(visit.visitId, EVERY_VISIT);
    expect(detail.visit.visitId).toBe(visit.visitId);
    expect(detail.actions.length).toBeGreaterThanOrEqual(2);
    expect(detail.total).toBe(detail.actions.length);
    // Ordered oldest first, which is the order things happened in.
    const times = detail.actions.map((a) => a.at);
    expect([...times].sort()).toEqual(times);
    expect(detail.actions.every((a) => a.action === "impersonation.denied")).toBe(true);
  });

  it("names the operator and the subject, and which KIND of visit it was", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id, "readonly");
    const detail = await supportVisit(visit.visitId, EVERY_VISIT);
    expect(detail.visit.operator?.id).toBe(op.id);
    expect(detail.visit.subject?.id).toBe(customer.id);
    expect(detail.visit.kind).toBe("readonly");
  });
});

/* --- AC 3: the silence, stated ------------------------------------------- */

describe("🔴 an empty visit does not claim nothing happened (AC 3)", () => {
  it("reports zero actions AND that reads are only counted, never kept (F-587)", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);
    // The operator READS the account and changes nothing — the ordinary
    // support visit, and the one whose review is most likely to be misread.
    const read = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: visit.cookie },
    });
    expect(read.statusCode).toBe(200);

    // The read is counted after the response has gone out (`flushVisitReads`,
    // fire-and-forget in `src/app.ts`), so the review is read once that write
    // has landed: on a loaded runner it had not, and `reads` was false.
    const detail = await vi.waitFor(
      async () => {
        const found = await supportVisit(visit.visitId, EVERY_VISIT);
        if (!found.visit.recording.reads) throw new Error("the read is not counted yet");
        return found;
      },
      { timeout: 5_000, interval: 50 },
    );
    expect(detail.actions).toEqual([]);
    expect(detail.visit.actionCount).toBe(0);
    // The whole point: the payload distinguishes "no action recorded" from
    // "nothing happened", so a panel cannot render the second by accident.
    expect(detail.visit.recording.actions).toBe(true);
    // The read above was counted (how many records), and the note says the content is not kept.
    expect(detail.visit.recording.reads).toBe(true);
    expect(detail.visit.recording.note.toLowerCase()).toContain("not");
  });
});

/* --- AC 4: a visit is the unit ------------------------------------------- */

describe("🔴 two visits do not merge (AC 4)", () => {
  it("separates two visits by one operator to one customer, minutes apart", async () => {
    // The case a timestamp heuristic cannot answer, and the reason the visit id
    // is a column rather than an inference.
    const customer = await asUser(app);
    const op = await operator();

    const first = await startVisit(op, customer.id);
    await app.inject({
      method: "POST",
      url: "/me/security/2fa",
      headers: { cookie: first.cookie },
      payload: {},
    });
    const second = await startVisit(op, customer.id);
    await app.inject({
      method: "POST",
      url: "/me/security/sessions",
      headers: { cookie: second.cookie },
      payload: {},
    });

    expect(first.visitId).not.toBe(second.visitId);
    const a = await supportVisit(first.visitId, EVERY_VISIT);
    const b = await supportVisit(second.visitId, EVERY_VISIT);
    expect(a.total).toBe(1);
    expect(b.total).toBe(1);
    expect(a.actions[0]!.id).not.toBe(b.actions[0]!.id);
  });
});

/* --- AC 6: work outside a visit stays outside ---------------------------- */

describe("an act outside any visit never appears (AC 6)", () => {
  it("excludes the same operator's ordinary admin work", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);

    // The operator's OWN act, from their own session, while a visit exists.
    await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/sessions`,
      headers: { cookie: op.cookie },
    });
    const outside = await prisma.auditLog.findFirst({
      where: { action: "user.sessions_read", actorId: op.id },
    });
    expect(outside, "the fixture must produce an act outside the visit").not.toBeNull();
    expect(outside!.impersonationVisitId).toBeNull();

    const detail = await supportVisit(visit.visitId, EVERY_VISIT);
    expect(detail.actions.map((a) => a.action)).not.toContain("user.sessions_read");
  });
});

/* --- AC 7: a visit still running ----------------------------------------- */

describe("a running visit reads, and says it is running (AC 7)", () => {
  it("reports live with a null end until the stop is recorded", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);

    const during = await supportVisit(visit.visitId, EVERY_VISIT);
    expect(during.visit.live).toBe(true);
    expect(during.visit.endedAt).toBeNull();

    const refresh = /refresh_token=([^;]*)/.exec(op.cookie)![1]!;
    const stopped = await app.inject({
      method: "POST",
      url: "/auth/impersonate/stop",
      headers: { cookie: `${visit.cookie}; refresh_token=${refresh}` },
    });
    expect(stopped.statusCode).toBe(200);

    const after = await supportVisit(visit.visitId, EVERY_VISIT);
    expect(after.visit.live).toBe(false);
    expect(after.visit.endedAt).not.toBeNull();
    // The stop is a BOUNDARY, not an act inside the visit — counting it would
    // make every visit look like it did one thing.
    expect(after.actions.map((a) => a.action)).not.toContain("impersonation.stop");
  });
});

/* --- the list ------------------------------------------------------------ */

describe("the visit list", () => {
  it("is one row per visit, newest first, with its own count", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const first = await startVisit(op, customer.id);
    await app.inject({
      method: "POST",
      url: "/me/security/2fa",
      headers: { cookie: first.cookie },
      payload: {},
    });
    const second = await startVisit(op, customer.id);

    const page = await listSupportVisits({}, EVERY_VISIT);
    expect(page.total).toBe(2);
    expect(page.visits.map((v) => v.visitId)).toEqual([second.visitId, first.visitId]);
    expect(page.visits.find((v) => v.visitId === first.visitId)!.actionCount).toBe(1);
    expect(page.visits.find((v) => v.visitId === second.visitId)!.actionCount).toBe(0);
  });

  it("narrows by operator and by subject", async () => {
    const [one, two] = [await asUser(app), await asUser(app)];
    const op = await operator();
    const mine = await startVisit(op, one.id);
    await startVisit(op, two.id);

    const bySubject = await listSupportVisits({ subjectId: one.id }, EVERY_VISIT);
    expect(bySubject.visits.map((v) => v.visitId)).toEqual([mine.visitId]);

    const byOther = await listSupportVisits({ operatorId: "nobody" }, EVERY_VISIT);
    expect(byOther.total).toBe(0);
  });

  it("carries the recording note on every row, not only on the detail", async () => {
    // A panel that lists visits shows the action count there first, so the
    // caveat has to travel with the number rather than one click away.
    const customer = await asUser(app);
    const op = await operator();
    await startVisit(op, customer.id);
    const page = await listSupportVisits({}, EVERY_VISIT);
    expect(page.visits[0]!.recording.reads).toBe(false);
  });
});

/* --- 🔒 the gate --------------------------------------------------------- */

describe("🔒 the review is behind the audit grant (AC 5)", () => {
  it("refuses an operator who may impersonate but may not read the audit log", async () => {
    const customer = await asUser(app);
    const admin = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: {
        key: `noaudit_${unique()}`,
        name: "No audit",
        level: 80,
        capabilities: { create: [{ capability: "impersonation:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: admin.id, roleId: role.id } });
    await invalidateUser(admin.id);
    const pair = await issueTokenPair(app, admin.id, {});
    void customer;

    for (const url of ["/admin/support-visits", "/admin/support-visits/anything"]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { cookie: `access_token=${pair.accessToken}` },
      });
      expect(res.statusCode, url).toBe(403);
    }
  });

  it("serves an operator holding the audit grant", async () => {
    const customer = await asUser(app);
    const op = await operator();
    const visit = await startVisit(op, customer.id);
    const res = await app.inject({
      method: "GET",
      url: `/admin/support-visits/${visit.visitId}`,
      headers: { cookie: op.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().visit.visitId).toBe(visit.visitId);
  });

  it("404s a visit that does not exist, rather than an empty document", async () => {
    const op = await operator();
    const res = await app.inject({
      method: "GET",
      url: "/admin/support-visits/no-such-visit",
      headers: { cookie: op.cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});
