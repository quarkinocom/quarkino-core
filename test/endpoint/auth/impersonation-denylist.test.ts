import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What a support session may never do, through the wire (M34 T34.1c).
 *
 * The meta-rule next door proves no route was FORGOTTEN. This proves the hook
 * actually refuses — and it asserts **per action**, not once, because "the
 * denylist works" is a claim about each entry rather than about the mechanism.
 *
 * Every case is written twice: once as the impersonated session (refused) and
 * once as the genuine customer (allowed). A denylist that refused everybody
 * would pass the first half and break the product.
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
const { issueImpersonationToken } =
  await import("../../../src/services/auth/impersonation.service.js");
const { markImpersonationsStopped } = await import("../../../src/lib/cache/impersonation-cache.js");
const { DENIED_PREFIXES, DENIED_ROUTES } =
  await import("../../../src/plugins/impersonation-denylist.js");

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

/** A customer, plus a support session acting as them. */
async function visit() {
  const customer = await asUser(app);
  const operator = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `op_${unique()}`,
      name: "Operator",
      level: 80,
      capabilities: { create: [{ capability: "impersonation:manage" }] },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: operator.id, roleId: role.id } });
  await invalidateUser(operator.id);
  // Clear any marker a recycled id might carry, so the session starts live.
  await markImpersonationsStopped(operator.id, new Date(Date.now() - 60_000));

  const token = issueImpersonationToken(app, customer.id, operator.id);
  return { customer, operator, supportCookie: `access_token=${token.accessToken}` };
}

interface DeniedAction {
  name: string;
  method: "POST" | "PATCH" | "PUT" | "DELETE";
  url: string;
  payload?: object;
}

/**
 * Every action only the account holder should be able to take.
 *
 * ## The population is the PRODUCT's, not a copy of it (#1068)
 *
 * This file exists to prove the hook actually refuses, per action — "the
 * denylist works" is a claim about each entry rather than about the mechanism.
 * Its list used to be a hand-written copy of `DENIED_ROUTES`, and nothing
 * joined the two: the product named eight routes and the test drove four of
 * them. Half the named denials were never exercised at all, and adding a ninth
 * would have changed nothing here.
 *
 * So the named half is DERIVED from `DENIED_ROUTES`. What stays local is the
 * data a request needs and a rule cannot know — a body, or a concrete id for a
 * `:param` — and a missing entry fails the suite rather than dropping the row.
 *
 * The PREFIX half stays written out, because `/me/security` is one line in the
 * product and nine endpoints in practice; the assertion below is that every one
 * of them really is under a declared prefix, so the list cannot drift into
 * covering something the hook does not.
 */
interface RequestShape {
  payload?: object;
  /** A concrete URL where the declared one carries a `:param`. */
  url?: string;
}

/** What each NAMED route needs to be a real request. Keyed `METHOD url`. */
const NAMED_REQUEST: Readonly<Record<string, RequestShape>> = {
  "PATCH /me/profile": { payload: { firstName: "Whoever" } },
  "POST /me/profile/email": { payload: { email: "someone-else@example.test" } },
  "DELETE /me/profile/email": {},
  "PUT /me/profile/public": { payload: { displayName: "Someone Else" } },
  "POST /me/data-export": {},
  "POST /auth/logout": {},
  "POST /auth/logout-all": {},
  "POST /admin/users/:id/impersonate": { url: "/admin/users/usr_whoever/impersonate" },
};

/**
 * The named routes this suite can actually drive, and the ones it cannot.
 *
 * Deliberately NOT a throw while the module is being built. A rule that fails
 * at import collects zero tests, and a suite reporting "no tests" reads as a
 * broken file rather than as a finding — which is the failure
 * `measurement-cross-check` is about and which this file's first version
 * reproduced.
 */
const NAMED: readonly DeniedAction[] = DENIED_ROUTES.filter(
  (route) => `${route.method} ${route.url}` in NAMED_REQUEST,
).map((route) => {
  const key = `${route.method} ${route.url}`;
  const shape = NAMED_REQUEST[key]!;
  return {
    name: key,
    method: route.method as DeniedAction["method"],
    url: shape.url ?? route.url,
    ...(shape.payload ? { payload: shape.payload } : {}),
  };
});

/** Declared by the product and driven by nothing here — the #1068 defect itself. */
const UNDRIVEN: readonly string[] = DENIED_ROUTES.filter(
  (route) => !(`${route.method} ${route.url}` in NAMED_REQUEST),
).map((route) => `${route.method} ${route.url}`);

/** The endpoints the `/me/security` PREFIX covers, written out one by one. */
const UNDER_PREFIX: readonly DeniedAction[] = [
  { name: "start enrolling a second factor", method: "POST", url: "/me/security/2fa/setup" },
  {
    name: "enable a second factor",
    method: "POST",
    url: "/me/security/2fa/enable",
    payload: { code: "000000" },
  },
  {
    name: "DISABLE a second factor",
    method: "POST",
    url: "/me/security/2fa/disable",
    payload: { code: "000000" },
  },
  {
    name: "regenerate recovery codes",
    method: "POST",
    url: "/me/security/2fa/recovery-codes/regenerate",
    payload: { code: "000000" },
  },
  {
    name: "begin registering a passkey",
    method: "POST",
    url: "/me/security/webauthn/register/options",
  },
  { name: "remove a passkey", method: "DELETE", url: "/me/security/webauthn/pk_1" },
  {
    name: "re-authenticate AS the customer",
    method: "POST",
    url: "/me/security/step-up",
    payload: { password: "whatever" },
  },
  {
    name: "end the customer's other sessions",
    method: "POST",
    url: "/me/security/sessions/revoke-others",
  },
  { name: "revoke a trusted device", method: "DELETE", url: "/me/security/trusted-devices/td_1" },
  // F-010: the identity the account signs in and recovers with, beyond /me/security.
  { name: "remove a sign-in identity", method: "DELETE", url: "/me/identities/google" },
  {
    name: "confirm a phone change",
    method: "POST",
    url: "/me/profile/phone/confirm",
    payload: { code: "000000" },
  },
  { name: "ask for a code to the phone", method: "POST", url: "/me/profile/phone/code" },
  { name: "cancel a phone change", method: "DELETE", url: "/me/profile/phone" },
];

const DENIED: readonly DeniedAction[] = [...UNDER_PREFIX, ...NAMED];

describe("the suite's population is the product's (#1068)", () => {
  it("drives every route DENIED_ROUTES names", () => {
    // The assertion #1068 is: the product named eight and this file drove four.
    // A ninth arriving in the product has to arrive here too, with the body or
    // the concrete id a request needs, or it fails HERE with its own name.
    expect(
      UNDRIVEN,
      "named in DENIED_ROUTES and driven by nothing. Add an entry to NAMED_REQUEST — a named " +
        "denial nobody drives is a denial nobody has checked.",
    ).toEqual([]);
  });

  it("every prefix case really is under a declared prefix", () => {
    const stray = UNDER_PREFIX.filter(
      (action) =>
        !DENIED_PREFIXES.some(
          (prefix) => action.url === prefix || action.url.startsWith(`${prefix}/`),
        ),
    );
    expect(
      stray.map((a) => a.url),
      "listed here but not covered by the hook",
    ).toEqual([]);
  });

  it("is driving more than the mechanism — every named route AND every prefix one", () => {
    expect(DENIED.length).toBe(UNDER_PREFIX.length + DENIED_ROUTES.length);
  });
});

describe("a support session cannot touch a credential (M34 T34.1c)", () => {
  for (const action of DENIED) {
    it(`refuses: ${action.name}`, async () => {
      const { supportCookie } = await visit();
      const res = await app.inject({
        method: action.method,
        url: action.url,
        headers: { cookie: supportCookie },
        ...(action.payload ? { payload: action.payload } : {}),
      });

      expect(res.statusCode, `${action.method} ${action.url}`).toBe(403);
      expect(res.body).toContain("support session");
    });
  }

  it("🔴 F-011: refuses a visit that sends its token as Bearer, as it refuses the cookie", async () => {
    const { supportCookie } = await visit();
    const token = /access_token=([^;]+)/.exec(supportCookie)![1]!;
    for (const action of [UNDER_PREFIX[2]!, UNDER_PREFIX[UNDER_PREFIX.length - 3]!]) {
      const res = await app.inject({
        method: action.method,
        url: action.url,
        headers: { authorization: `Bearer ${token}` },
        ...(action.payload ? { payload: action.payload } : {}),
      });
      expect(res.statusCode, `${action.method} ${action.url}`).toBe(403);
      expect(res.body).toContain("support session");
    }
  });

  it("refuses BEFORE the body is validated — the refusal is not a hint", async () => {
    const { supportCookie } = await visit();
    // A body that would fail validation on its own. A 422 here would mean the
    // request had already been read and parsed, and would tell an operator
    // whether their payload was well-formed.
    const res = await app.inject({
      method: "POST",
      url: "/me/security/2fa/enable",
      headers: { cookie: supportCookie },
      payload: { nonsense: true },
    });
    expect(res.statusCode).toBe(403);
  });

  it("records the attempt with BOTH identities", async () => {
    const { customer, operator, supportCookie } = await visit();
    await app.inject({
      method: "POST",
      url: "/me/security/2fa/disable",
      headers: { cookie: supportCookie },
      payload: { code: "000000" },
    });

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "impersonation.denied" },
    });
    // A refusal that left no trace would be the quietest possible record of
    // somebody reaching for a customer's credentials. Both identities, in the
    // shape every row inside a visit uses: the account the request resolved as,
    // and the operator answerable for it.
    expect(entry.actorId).toBe(customer.id);
    expect(entry.impersonatorId).toBe(operator.id);
    expect(entry.targetId).toBe(customer.id);
    expect(entry.metadata).toMatchObject({ route: "/me/security/2fa/disable" });
  });
});

describe("the denylist applies ONLY to impersonation (M34 T34.1c)", () => {
  it("lets the genuine customer through every one of them", async () => {
    const customer = await asUser(app);
    const reached: string[] = [];
    for (const action of DENIED) {
      const res = await app.inject({
        method: action.method,
        url: action.url,
        headers: { cookie: customer.cookie },
        ...(action.payload ? { payload: action.payload } : {}),
      });
      // Whatever each route decides — 200, 400, 404, 422 — it must not be the
      // denylist's 403. A denylist that refused everybody would pass the suite
      // above and break the product.
      if (res.statusCode === 403 && res.body.includes("support session")) {
        reached.push(`${action.method} ${action.url}`);
      }
    }
    expect(reached).toEqual([]);
  });

  it("lets a support session READ what the customer sees", async () => {
    const { supportCookie } = await visit();
    for (const url of ["/auth/me", "/me/profile", "/me/security/sessions?page=1&pageSize=5"]) {
      const res = await app.inject({ method: "GET", url, headers: { cookie: supportCookie } });
      expect(res.statusCode, url).toBe(200);
    }
  });
});
