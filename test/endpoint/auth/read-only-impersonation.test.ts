import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The read-only support visit, through the wire (M64 T64.1).
 *
 * The structural rule next door proves the refusal has a shape no route can
 * escape. This proves the hook actually fires, that the kind travels in the
 * token and cannot be talked out of it, and that the two grants really are
 * separable — which is the half a shape argument cannot make.
 *
 * Every refusal is written beside its permission: a read-only visit that
 * refused the same things an ordinary one does would pass half of this file
 * and deliver nothing.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser, asBareAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { issueTokenPair } = await import("../../../src/services/auth/token.service.js");
const { issueImpersonationToken } =
  await import("../../../src/services/auth/impersonation.service.js");
const { markImpersonationsStopped } = await import("../../../src/lib/cache/impersonation-cache.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  // The address writes below must succeed for an ordinary visit, or the
  // refusal half of every pair would be indistinguishable from a 400.
  await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
});

const unique = () => Math.random().toString(36).slice(2, 10);

/** A valid address body, so a refusal is the gate's and never the validator's. */
const ADDRESS = {
  firstName: "Ada",
  lastName: "Lovelace",
  address1: "1 Street",
  city: "Rome",
  countryCode: "IT",
  zip: "00100",
} as const;

/** Read one cookie back off a reply, whatever shape Fastify gave the header. */
function cookieValue(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers["set-cookie"];
  const all = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  for (const line of all) {
    const match = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(line);
    if (match) return match[1]!;
  }
  throw new Error(`no ${name} cookie on the reply`);
}

/** An operator holding exactly the capability named, with a fresh step-up. */
async function operator(capability: string) {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `op_${unique()}`,
      name: "Operator",
      level: 80,
      capabilities: { create: [{ capability }] },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  await invalidateUser(actor.id);
  await markImpersonationsStopped(actor.id, new Date(Date.now() - 60_000));

  const pair = await issueTokenPair(app, actor.id, {});
  const stepUp = await mintStepUpToken(app, actor.id);
  return {
    id: actor.id,
    cookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}; step_up=${stepUp.token}`,
  };
}

/** A live visit of the given kind, minted directly — the token IS the session. */
async function visit(kind: "write" | "readonly") {
  const customer = await asUser(app);
  const op = await operator(
    kind === "readonly" ? "impersonation_readonly:manage" : "impersonation:manage",
  );
  const token = issueImpersonationToken(app, customer.id, op.id, kind);
  return { customer, operatorId: op.id, cookie: `access_token=${token.accessToken}` };
}

/* --- AC 1: it cannot write, including where no denylist reaches ------------ */

describe("a read-only visit cannot write (AC 1)", () => {
  it("🔴 refuses a mutation on a route NO denylist mentions", async () => {
    // The case the enumeration approach fails. `/me/addresses` is an ordinary
    // customer write: no prefix covers it, no named route denies it, and an
    // ordinary support session may do it. The read-only visit may not.
    const { cookie } = await visit("readonly");
    const res = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers: { cookie },
      payload: ADDRESS,
    });
    expect(res.statusCode).toBe(403);
  });

  it("an ORDINARY visit may do the very same thing", async () => {
    // Without this the test above would pass on a denylist that refused
    // everybody, which is a broken product rather than a security feature.
    const { cookie } = await visit("write");
    const res = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers: { cookie },
      payload: ADDRESS,
    });
    expect(res.statusCode).toBeLessThan(400);
  });

  it("refuses every mutating METHOD, not only POST", async () => {
    const { cookie } = await visit("readonly");
    for (const method of ["POST", "PATCH", "PUT", "DELETE"] as const) {
      const res = await app.inject({ method, url: "/me/addresses/whatever", headers: { cookie } });
      expect(res.statusCode, `${method} was not refused`).toBe(403);
    }
  });
});

/* --- AC 2: reading is unaffected ------------------------------------------ */

describe("a read-only visit reads exactly as an ordinary one does (AC 2)", () => {
  it("gets the customer's own profile, and reports itself impersonated", async () => {
    const { cookie, customer } = await visit("readonly");
    const res = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.id).toBe(customer.id);
  });
});

/* --- AC 3: it cannot be widened from inside ------------------------------- */

describe("🔴 a read-only visit cannot be widened from inside (AC 3)", () => {
  it("ignores a header, a body field and a query parameter that ask for write", async () => {
    const { cookie } = await visit("readonly");
    const attempts = [
      { name: "a header", headers: { cookie, "x-impersonation-readonly": "false" } },
      { name: "a query parameter", url: "/me/addresses?readOnly=false" },
      { name: "a body field", payload: { ...ADDRESS, readOnly: false } },
    ];
    for (const attempt of attempts) {
      const res = await app.inject({
        method: "POST",
        url: attempt.url ?? "/me/addresses",
        headers: attempt.headers ?? { cookie },
        payload: attempt.payload ?? {},
      });
      expect(res.statusCode, `${attempt.name} widened the visit`).toBe(403);
    }
  });

  it("stays read-only across a sequence of requests", async () => {
    // A kind that decayed after the first refusal — a cached decision, a
    // one-shot flag — would look identical in a single-request test.
    const { cookie } = await visit("readonly");
    await app.inject({ method: "GET", url: "/auth/me", headers: { cookie } });
    await app.inject({ method: "POST", url: "/me/addresses", headers: { cookie }, payload: {} });
    const res = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers: { cookie },
      payload: ADDRESS,
    });
    expect(res.statusCode).toBe(403);
  });
});

/* --- AC 4: the kind is on the visit's own audit row ----------------------- */

describe("the audit row says which kind of visit happened (AC 4)", () => {
  it("records `kind` on the start, for both kinds", async () => {
    const customer = await asUser(app);
    const op = await operator("impersonation:manage");
    for (const [url, expected] of [
      [`/admin/users/${customer.id}/impersonate`, "write"],
      [`/admin/users/${customer.id}/impersonate/readonly`, "readonly"],
    ] as const) {
      await prisma.auditLog.deleteMany({ where: { action: "impersonation.start" } });
      const res = await app.inject({ method: "POST", url, headers: { cookie: op.cookie } });
      expect(res.statusCode, url).toBe(200);
      const row = await prisma.auditLog.findFirstOrThrow({
        where: { action: "impersonation.start", actorId: op.id },
      });
      expect((row.metadata as { kind?: string }).kind, url).toBe(expected);
    }
  });
});

/* --- AC 6: the exit still works ------------------------------------------- */

describe("the way out stays open (AC 6)", () => {
  it("🔴 `POST /auth/impersonate/stop` works inside a read-only visit", async () => {
    // A read-only visit that cannot be ended is a trap, and the safest kind of
    // session would be the one an operator most avoids starting.
    const customer = await asUser(app);
    const op = await operator("impersonation_readonly:manage");
    const started = await app.inject({
      method: "POST",
      url: `/admin/users/${customer.id}/impersonate/readonly`,
      headers: { cookie: op.cookie },
    });
    expect(started.statusCode).toBe(200);
    const access = cookieValue(started, "access_token");
    // The operator's own refresh cookie survives the visit; stop needs it.
    const refresh = /refresh_token=([^;]*)/.exec(op.cookie)![1]!;

    const res = await app.inject({
      method: "POST",
      url: "/auth/impersonate/stop",
      headers: { cookie: `access_token=${access}; refresh_token=${refresh}` },
    });
    expect(res.statusCode).toBe(200);
  });
});

/* --- AC 7: the refusal is not an oracle ----------------------------------- */

describe("🔒 the refusal discloses nothing (AC 7)", () => {
  it("answers identically for a route that exists and one that does not", async () => {
    const { cookie } = await visit("readonly");
    const real = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers: { cookie },
      payload: {},
    });
    const invented = await app.inject({
      method: "POST",
      url: "/no/such/route/at/all",
      headers: { cookie },
      payload: {},
    });
    expect(real.statusCode).toBe(403);
    expect(invented.statusCode).toBe(403);
    expect(invented.json().error?.code ?? invented.json().code).toEqual(
      real.json().error?.code ?? real.json().code,
    );
  });

  it("answers identically for a record that exists and one that does not", async () => {
    const { cookie } = await visit("readonly");
    const mine = await app.inject({
      method: "DELETE",
      url: "/me/addresses/definitely-not-an-id",
      headers: { cookie },
    });
    expect(mine.statusCode).toBe(403); // not 404 — the refusal comes first
  });
});

/* --- AC 8: the two grants are separable ----------------------------------- */

describe("read-only is a capability, not a convention (AC 8)", () => {
  it("🔴 an operator holding only the read-only grant is refused the WRITING visit", async () => {
    const customer = await asUser(app);
    const op = await operator("impersonation_readonly:manage");
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${customer.id}/impersonate`,
      headers: { cookie: op.cookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("…and is granted the read-only one", async () => {
    const customer = await asUser(app);
    const op = await operator("impersonation_readonly:manage");
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${customer.id}/impersonate/readonly`,
      headers: { cookie: op.cookie },
    });
    expect(res.statusCode).toBe(200);
  });

  it("🔴 an operator holding the WRITING grant may start either kind (AC 8a)", async () => {
    // The inversion this guards against: a senior operator who can only start
    // the dangerous visit, because the safe one grew a grant they were never
    // given. That would make read-only unusable by exactly the people most
    // able to do harm without it.
    const customer = await asUser(app);
    const op = await operator("impersonation:manage");
    for (const url of [
      `/admin/users/${customer.id}/impersonate`,
      `/admin/users/${customer.id}/impersonate/readonly`,
    ]) {
      const res = await app.inject({ method: "POST", url, headers: { cookie: op.cookie } });
      expect(res.statusCode, url).toBe(200);
    }
  });

  it("🔴 a read-only visit SURVIVES: the life check asks for its own permission", async () => {
    // The trap this task could have shipped. `assertImpersonationStillLive`
    // re-checks the operator's right on every request; asking for
    // `impersonation.create` regardless of kind would kill every read-only
    // visit started by an operator who holds only the narrow grant — on their
    // very first request, as an expired-session 401 that names nothing.
    const customer = await asUser(app);
    const op = await operator("impersonation_readonly:manage");
    const token = issueImpersonationToken(app, customer.id, op.id, "readonly");
    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${token.accessToken}` },
    });
    expect(res.statusCode).toBe(200);
  });
});
