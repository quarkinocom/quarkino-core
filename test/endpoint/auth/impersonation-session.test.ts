import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The impersonation session (M34 T34.1a).
 *
 * The TOKEN and its lifetime only. Nothing can start one of these yet — the
 * endpoint, the guards and the denylist are T34.1b and T34.1c — which is
 * deliberate: the session TYPE is provable on its own, before anything can
 * begin one, and a defect found here is a defect found before it is reachable.
 *
 * Two properties carry it. The session resolves as the CUSTOMER while naming
 * the operator answerable for it; and it cannot become a long-lived session,
 * which is asserted twice — there is no refresh token to present, and
 * presenting the operator's own is refused.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asUser, asAdmin } = await import("../../helpers/actors.js");
const { issueImpersonationToken, isImpersonated } =
  await import("../../../src/services/auth/impersonation.service.js");
const { IMPERSONATION_TOKEN_TTL } = await import("../../../src/config/constants.js");
const { parseDurationToMs } = await import("../../../src/utils/duration.js");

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

interface Me {
  user: { id: string; email: string };
  impersonated: boolean;
  impersonator: { id: string; displayName: string; deleted: boolean } | null;
}

const me = (cookie: string) => app.inject({ method: "GET", url: "/auth/me", headers: { cookie } });

/** A customer, and an operator who will be named as answerable for the session. */
async function pair() {
  const customer = await asUser(app, { firstName: "Sara", lastName: "Ahmadi" });
  const operator = await asAdmin(app, [], { firstName: "Reza", lastName: "Kamali" });
  const token = issueImpersonationToken(app, customer.id, operator.id);
  return { customer, operator, token, cookie: `access_token=${token.accessToken}` };
}

describe("the impersonation session (M34 T34.1a)", () => {
  it("resolves as the CUSTOMER, and names the operator answerable for it", async () => {
    const { customer, operator, cookie } = await pair();

    const res = await me(cookie);
    const body = res.json() as Me;

    expect(res.statusCode).toBe(200);
    // The request IS the customer in every ordinary respect.
    expect(body.user.id).toBe(customer.id);
    expect(body.user.email).toBe(customer.email);
    // And somebody is answerable for it.
    expect(body.impersonated).toBe(true);
    expect(body.impersonator?.id).toBe(operator.id);
    expect(body.impersonator?.displayName).toBe("Reza Kamali");
  });

  it("names the operator without disclosing them — the closed actor shape and nothing else", async () => {
    const { operator, cookie } = await pair();
    const res = await me(cookie);

    expect(Object.keys((res.json() as Me).impersonator!).sort()).toEqual([
      "avatarUrl",
      "deleted",
      "displayName",
      "id",
    ]);
    // The customer is entitled to know a human is in their account. They are
    // not entitled to that human's email address.
    expect(res.body).not.toContain(operator.email);
  });

  it("reports the flag on an ORDINARY session too — absence must never mean 'no'", async () => {
    const customer = await asUser(app);
    const body = (await me(customer.cookie)).json() as Me;

    // AC5. A client that inferred "not impersonated" from a missing field would
    // render a support session as an ordinary one the day the field slipped.
    expect(body.impersonated).toBe(false);
    expect(body.impersonator).toBeNull();
    expect(Object.hasOwn(body, "impersonated")).toBe(true);
  });

  describe("it cannot become a long-lived session", () => {
    it("issues no refresh token at all — there is nothing to present", async () => {
      const { token } = await pair();
      // The strongest form of the claim: the machinery for extending the visit
      // was never handed out.
      // `visitId` joined this in M64 T64.2 and does not weaken the claim: it
      // is the visit's NAME for the audit trail, and it extends nothing.
      expect(Object.keys(token).sort()).toEqual([
        "accessToken",
        "expiresAt",
        "maxAgeSeconds",
        "visitId",
      ]);
      expect(JSON.stringify(token)).not.toContain("refresh");
    });

    it("refuses to rotate, even with the operator's own refresh cookie present", async () => {
      const { operator, cookie } = await pair();
      // The realistic shape of the attempt: the operator's browser still holds
      // their refresh cookie while the access cookie is the impersonation.
      const login = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie } });
      expect(login.statusCode).toBe(200);

      const res = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `${cookie}; refresh_token=whatever-the-operator-has` },
      });

      expect(res.statusCode).toBe(401);
      // Refused as an impersonation, not merely as a bad refresh token — the
      // distinction is what stops the visit ending in a fresh operator session.
      expect(res.body).toContain("support session");
      expect(operator.id).toBeTruthy();
    });

    it("stops authenticating once its lifetime has passed", async () => {
      const customer = await asUser(app);
      const operator = await asAdmin(app, []);
      // Signed the same way, with the clock already past it.
      const dead = app.jwt.sign(
        { userId: customer.id, impersonatorId: operator.id },
        { expiresIn: "-1s" },
      );

      const res = await me(`access_token=${dead}`);
      expect(res.statusCode).toBe(401);
    });

    it("is minted with the short, named lifetime — not the ordinary access TTL", async () => {
      const { token } = await pair();
      const expected = Math.floor(parseDurationToMs(IMPERSONATION_TOKEN_TTL) / 1000);

      expect(token.maxAgeSeconds).toBe(expected);
      // Shorter than the ordinary session, which is the point of a bounded visit.
      const ordinary = parseDurationToMs(app.config.ACCESS_TOKEN_TTL) / 1000;
      expect(token.maxAgeSeconds).toBeLessThan(ordinary);
    });
  });

  it("carries NAMES and no authorisation whatsoever (M33 T33.4d)", async () => {
    const { customer, operator, token } = await pair();
    const decoded = app.jwt.decode<Record<string, unknown>>(token.accessToken)!;

    // Three names since M64 T64.2: who the request resolves as, who is
    // answerable, and which visit this is. The third identifies the session for
    // the audit trail and is read by nothing that makes a decision.
    expect(Object.keys(decoded).sort()).toEqual([
      "exp",
      "iat",
      "impersonatorId",
      "userId",
      "visitId",
    ]);
    expect(decoded.userId).toBe(customer.id);
    expect(decoded.impersonatorId).toBe(operator.id);
    expect(typeof decoded.visitId).toBe("string");
    // A WRITING visit carries no `readOnly` at all: the claim is written only
    // as a positive restriction (M64 T64.1), so the default is the meaning
    // every token minted before it already had.
    expect(decoded).not.toHaveProperty("readOnly");
    // The rule the precedent platform broke: nothing in here says what the
    // holder MAY DO, so revoking a right lands on the next request rather than
    // whenever a token happens to expire.
    for (const forbidden of ["role", "roles", "capabilities", "permissions", "scope", "isAdmin"]) {
      expect(Object.keys(decoded)).not.toContain(forbidden);
    }
  });

  it("tells an impersonated request from an ordinary one, from the request alone", () => {
    expect(isImpersonated({ impersonatorId: "usr_1" })).toBe(true);
    expect(isImpersonated({})).toBe(false);
    expect(isImpersonated({ impersonatorId: "" })).toBe(false);
  });
});
