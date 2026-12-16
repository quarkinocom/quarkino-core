import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Starting and stopping a support session (M34 T34.1b).
 *
 * The refusals ARE the feature, so they are written first and each one is a
 * deliberate attempt rather than a happy path with a negative tacked on.
 *
 * Two gates refuse different things and both are tested on their own: the
 * permission answers "may this operator ever do this", the step-up wall answers
 * "is this operator at the keyboard right now". An unattended admin session
 * holding the permission is exactly the case the second exists for.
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
const { asUser, asBareAdmin, giveSystemRole } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { issueTokenPair } = await import("../../../src/services/auth/token.service.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { ERROR_CODES } = await import("../../../src/i18n/error-codes.js");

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

/** Read a Set-Cookie value back off a reply. */
function cookieValue(res: { headers: Record<string, unknown> }, name: string): string | null {
  const raw = res.headers["set-cookie"];
  const all = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  for (const line of all) {
    const match = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(line);
    if (match) return match[1]!;
  }
  return null;
}

/**
 * An operator who may impersonate, with a real refresh token and a fresh
 * step-up — the state a panel is actually in when it starts one.
 */
async function operator(options: { capability?: string; level?: number } = {}) {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `op_${unique()}`,
      name: "Operator",
      level: options.level ?? 80,
      capabilities: {
        create: [{ capability: options.capability ?? "impersonation:manage" }],
      },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  await invalidateUser(actor.id);

  const pair = await issueTokenPair(app, actor.id, {});
  const stepUp = await mintStepUpToken(app, actor.id);
  return {
    id: actor.id,
    /** Everything a real operator's browser holds. */
    cookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}; step_up=${stepUp.token}`,
    /** The same, with the step-up gone stale. */
    cookieWithoutStepUp: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}`,
    refreshToken: pair.refreshToken,
  };
}

const start = (cookie: string, subjectId: string) =>
  app.inject({
    method: "POST",
    url: `/admin/users/${subjectId}/impersonate`,
    headers: { cookie },
  });

describe("who may start a support session (M34 T34.1b)", () => {
  it("refuses an operator without the permission, even with a fresh step-up", async () => {
    const actor = await operator({ capability: "users:manage" });
    const customer = await asUser(app);

    const res = await start(actor.cookie, customer.id);
    expect(res.statusCode).toBe(403);
    expect(cookieValue(res, "access_token")).toBeNull();
  });

  it("refuses an operator whose step-up has gone stale, WITH the challenge", async () => {
    const actor = await operator();
    const customer = await asUser(app);

    const res = await start(actor.cookieWithoutStepUp, customer.id);

    // 403, but a step-up challenge rather than "you may not" — the difference
    // between "re-authenticate" and "give up", and the client renders each
    // differently.
    expect(res.statusCode).toBe(403);
    expect((res.json() as { error: { code: string } }).error.code).toBe("STEP_UP_REQUIRED");
  });

  it("refuses an account ranked at or above the operator", async () => {
    const actor = await operator({ level: 40 });
    const peer = await asBareAdmin(app);
    const peerRole = await prisma.role.create({
      data: { key: `p_${unique()}`, name: "Peer", level: 40 },
    });
    await prisma.roleAssignment.create({ data: { userId: peer.id, roleId: peerRole.id } });

    const res = await start(actor.cookie, peer.id);
    expect(res.statusCode).toBe(403);
  });

  it("always refuses the install tier, however high the operator ranks", async () => {
    const actor = await operator({ level: 200 });
    const developer = await asBareAdmin(app);
    await giveSystemRole(developer.id, "developer");

    const res = await start(actor.cookie, developer.id);
    expect(res.statusCode).toBe(403);
  });

  it("404s an account that does not exist, in the ordinary shape", async () => {
    const actor = await operator();
    const res = await start(actor.cookie, "usr_no_such_person");
    expect(res.statusCode).toBe(404);
  });

  it("404s an ERASED account — a tombstone is not somebody you can be", async () => {
    const actor = await operator();
    const gone = await asUser(app);
    await prisma.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

    expect((await start(actor.cookie, gone.id)).statusCode).toBe(404);
  });

  it("is closed to a guest", async () => {
    const customer = await asUser(app);
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${customer.id}/impersonate`,
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("the session it hands back (M34 T34.1b)", () => {
  it("acts as the customer, names the subject, and is bounded", async () => {
    const actor = await operator();
    const customer = await asUser(app, { firstName: "Nima", lastName: "Sadeghi" });

    const res = await start(actor.cookie, customer.id);
    const body = res.json() as { subject: { id: string; displayName: string }; expiresAt: string };

    expect(res.statusCode).toBe(200);
    expect(body.subject.id).toBe(customer.id);
    expect(body.subject.displayName).toBe("Nima Sadeghi");
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    // The token never travels in the body — it is a credential, and a body is
    // somewhere a client might log.
    expect(res.body).not.toContain("eyJ");

    const token = cookieValue(res, "access_token")!;
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${token}` },
    });
    const meBody = me.json() as { user: { id: string }; impersonated: boolean };
    expect(meBody.user.id).toBe(customer.id);
    expect(meBody.impersonated).toBe(true);
  });

  it("cannot reach the admin area at all", async () => {
    const actor = await operator();
    // The sharp case: the SUBJECT is an admin ranked below the operator, so
    // without the refusal the session would carry real panel access.
    const junior = await asBareAdmin(app);
    await giveSystemRole(junior.id, "editor");

    const started = await start(actor.cookie, junior.id);
    expect(started.statusCode).toBe(200);
    const token = cookieValue(started, "access_token")!;

    const res = await app.inject({
      method: "GET",
      url: "/admin/entries?page=1&pageSize=1",
      headers: { cookie: `access_token=${token}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain("support session");
  });

  it("records the start against the operator, naming the subject", async () => {
    const actor = await operator();
    const customer = await asUser(app);
    await start(actor.cookie, customer.id);

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "impersonation.start" },
    });
    expect(entry.actorId).toBe(actor.id);
    expect(entry.targetId).toBe(customer.id);
  });
});

describe("stopping (M34 T34.1b)", () => {
  async function started() {
    const actor = await operator();
    const customer = await asUser(app);
    const res = await start(actor.cookie, customer.id);
    expect(res.statusCode).toBe(200);
    return { actor, customer, token: cookieValue(res, "access_token")! };
  }

  it("kills the impersonation token and returns the operator to their own session", async () => {
    const { actor, token } = await started();

    const stop = await app.inject({
      method: "POST",
      url: "/auth/impersonate/stop",
      headers: { cookie: `access_token=${token}; refresh_token=${actor.refreshToken}` },
    });
    expect(stop.statusCode).toBe(200);

    // The impersonation token is DEAD, not merely un-cookied: presenting the
    // very same token fails.
    const after = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${token}` },
    });
    expect(after.statusCode).toBe(401);

    // And the operator has their own session back, in one call.
    const restored = cookieValue(stop, "access_token")!;
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${restored}` },
    });
    expect((me.json() as { user: { id: string }; impersonated: boolean }).user.id).toBe(actor.id);
    expect((me.json() as { impersonated: boolean }).impersonated).toBe(false);
  });

  it("records the stop", async () => {
    const { actor, customer, token } = await started();
    await app.inject({
      method: "POST",
      url: "/auth/impersonate/stop",
      headers: { cookie: `access_token=${token}; refresh_token=${actor.refreshToken}` },
    });

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "impersonation.stop" },
    });
    // Stop is made from INSIDE the visit, so it reads the way everything else
    // that happened there does: the customer's request, the operator
    // answerable. Only START is the operator's own act.
    expect(entry.actorId).toBe(customer.id);
    expect(entry.impersonatorId).toBe(actor.id);
  });

  it("refuses on an ordinary session — there is nothing to stop", async () => {
    const customer = await asUser(app);
    const res = await app.inject({
      method: "POST",
      url: "/auth/impersonate/stop",
      headers: { cookie: customer.cookie },
    });
    expect(res.statusCode).toBe(409);
  });
});

/**
 * ─── The endpoint contract (M30 T30.69) ──────────────────────────────────────
 *
 * The blocks above, plus `impersonation-session.test.ts`,
 * `impersonation-audit.test.ts`, `impersonation-denylist.test.ts` and
 * `read-only-impersonation.test.ts`, cover every one of #638's eight criteria
 * against M34 T34.1 and M64 T64.1. None of it is repeated here.
 *
 * 🔴 All of it is titled by acceptance criterion, and `_meta/conventions.test.ts`
 * reads a file's endpoints out of its `describe` titles by splitting on an em
 * dash — so five files and roughly fifty tests registered as covering NOTHING,
 * and the bundle's "Current state" counted all three endpoints as reached.
 *
 * What follows is the endpoint-shaped block, carrying what the criterion blocks
 * do not ask. The sharp one is the second describe: every privilege refusal in
 * this suite is asserted against the WRITING door, and the read-only door is a
 * separate route with a separate grant.
 */

const startReadOnly = (cookie: string, subjectId: string) =>
  app.inject({
    method: "POST",
    url: `/admin/users/${subjectId}/impersonate/readonly`,
    headers: { cookie },
  });

const stop = (cookie?: string) =>
  app.inject({
    method: "POST",
    url: "/auth/impersonate/stop",
    ...(cookie ? { headers: { cookie } } : {}),
  });

/** An admin ranked above the operator's own account is what AC 2 turns on. */
async function adminAtLevel(level: number) {
  const person = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: { key: `lvl_${unique()}`, name: `Level ${level}`, level },
  });
  await prisma.roleAssignment.create({ data: { userId: person.id, roleId: role.id } });
  await invalidateUser(person.id);
  return person;
}

describe("POST /admin/users/{id}/impersonate — start a support session", () => {
  it("S1 200 — the answer names the subject and when the visit dies, and nothing else", async () => {
    const actor = await operator();
    const customer = await asUser(app);

    const res = await start(actor.cookie, customer.id);

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["expiresAt", "subject"]);
    expect(body.subject.id).toBe(customer.id);
    // A bounded visit, and the client has to be able to warn before it lapses.
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expectNoPii(body);
  });

  it("S2 200 — a DIFFERENT input: the subject is an admin ranked below the operator", async () => {
    const actor = await operator({ level: 90 });
    const junior = await adminAtLevel(10);

    expect((await start(actor.cookie, junior.id)).statusCode).toBe(200);
  });

  it("S3 403 🔴 — an operator cannot impersonate themselves", async () => {
    // Equal rank, and "at or above" is the rule — so this is the boundary case
    // of AC 2 with the one target every operator can always name. A session
    // resolving as yourself but attributed as a support visit would be a way to
    // write your own acts into somebody else's column.
    const actor = await operator();
    expect((await start(actor.cookie, actor.id)).statusCode).toBe(403);
  });

  it("S4 403 🔴 — a support session cannot start another one", async () => {
    // Chained visits would launder the trail: the second row would name the
    // subject of the first as the operator. It is refused because the whole
    // admin surface is, which is the general guard doing a specific job — and
    // that is worth pinning here, where somebody looking for THIS refusal will
    // look, rather than only in the denylist suite.
    const actor = await operator();
    const customer = await asUser(app);
    const victim = await asUser(app);
    const started = await start(actor.cookie, customer.id);
    const inside = `access_token=${cookieValue(started, "access_token")}`;

    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${victim.id}/impersonate`,
      headers: { cookie: inside },
    });
    expect(res.statusCode).toBe(403);
    expect(
      await prisma.auditLog.count({ where: { action: "impersonation.start" } }),
      "and nothing was recorded for the attempt",
    ).toBe(1);
  });

  it("S5 401 — a garbage token is refused like no token at all", async () => {
    const customer = await asUser(app);
    for (const cookie of [undefined, "access_token=not-a-token"]) {
      const res = await app.inject({
        method: "POST",
        url: `/admin/users/${customer.id}/impersonate`,
        ...(cookie ? { headers: { cookie } } : {}),
      });
      expect(res.statusCode, `cookie: ${cookie}`).toBe(401);
    }
  });

  it("S7 200 round-trip 🔴 — the answer, the token and the audit row agree on the end", async () => {
    const actor = await operator();
    const customer = await asUser(app);

    const res = await start(actor.cookie, customer.id);

    await assertExpiryAgrees(res, cookieValue(res, "access_token")!);
  });

  it("S6 400 — the id is bounded by the params schema", async () => {
    const actor = await operator();
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${"x".repeat(65)}/impersonate`,
      headers: { cookie: actor.cookie },
    });
    // 400, not 404: a length no id can have is a malformed request, and
    // answering 404 would make the schema decorative.
    expectValidationError(res, "id");
  });
});

/**
 * Three sources have to agree about when a visit ends: the answer the client
 * counts down from, the token that actually stops working, and the row a
 * reviewer reads afterwards. Any two agreeing is not enough — a client whose
 * countdown outlives the token strands an operator mid-task, and a row that
 * disagrees with the token misdescribes how long somebody had access.
 */
async function assertExpiryAgrees(res: { json: () => { expiresAt: string } }, token: string) {
  const claimed = new Date(res.json().expiresAt).getTime();
  const decoded = app.jwt.verify(token) as { exp: number };
  expect(Math.abs(decoded.exp * 1000 - claimed), "the token's own expiry").toBeLessThan(2000);
  const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "impersonation.start" } });
  expect((row.metadata as { expiresAt?: string }).expiresAt, "the audit row").toBe(
    res.json().expiresAt,
  );
  expect(row.impersonationVisitId, "the row that OPENS a visit names it").toBeTruthy();
}

describe("POST /admin/users/{id}/impersonate/readonly — start a read-only one", () => {
  it("S1 200 — the same answer shape as the writing door", async () => {
    const actor = await operator();
    const customer = await asUser(app);

    const res = await startReadOnly(actor.cookie, customer.id);

    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json()).sort()).toEqual(["expiresAt", "subject"]);
    expect(res.json().subject.id).toBe(customer.id);
  });

  it("S7 200 round-trip — the same three sources agree on this door too", async () => {
    const actor = await operator();
    const customer = await asUser(app);

    const res = await startReadOnly(actor.cookie, customer.id);

    await assertExpiryAgrees(res, cookieValue(res, "access_token")!);
  });

  it("S2 403 🔴 — the privilege guard is on THIS door too (AC 2)", async () => {
    // Every rank refusal in this suite is asserted against the writing route.
    // The read-only route is a separate registration with a separate grant, and
    // "the safe visit" is exactly the wording under which somebody would later
    // argue the guard is unnecessary. Equal rank counts.
    const actor = await operator({ level: 40 });
    const peer = await adminAtLevel(40);
    const senior = await adminAtLevel(70);

    expect((await startReadOnly(actor.cookie, peer.id)).statusCode).toBe(403);
    expect((await startReadOnly(actor.cookie, senior.id)).statusCode).toBe(403);
  });

  it("S3 403 🔴 — and the install tier is refused here too, however high the operator", async () => {
    const actor = await operator({ level: 200 });
    const developer = await asBareAdmin(app);
    await giveSystemRole(developer.id, "developer");

    expect((await startReadOnly(actor.cookie, developer.id)).statusCode).toBe(403);
  });

  it("S4 403 — a stale step-up is answered with the challenge, not a flat refusal", async () => {
    // 're-authenticate' and 'you may not' are different answers, and the
    // read-only door owes the same distinction as the writing one (AC 1).
    const actor = await operator();
    const customer = await asUser(app);

    const res = await startReadOnly(actor.cookieWithoutStepUp, customer.id);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe(ERROR_CODES.STEP_UP_REQUIRED);
  });

  it("S5 404 — an unknown subject answers exactly as the writing door does", async () => {
    // Otherwise the pair of routes is an oracle: two different answers for one
    // id tells the caller something neither answer was meant to.
    const actor = await operator();
    const writing = await start(actor.cookie, "usr_no_such_person");
    const readOnly = await startReadOnly(actor.cookie, "usr_no_such_person");

    expect(readOnly.statusCode).toBe(404);
    expect(readOnly.statusCode).toBe(writing.statusCode);
    expect(readOnly.json().error.code).toBe(writing.json().error.code);
  });

  it("S6 401 — closed to a guest", async () => {
    const customer = await asUser(app);
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${customer.id}/impersonate/readonly`,
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("POST /auth/impersonate/stop — hand the operator back their session", () => {
  it("S1 200 round-trip 🔴 — the token is dead afterwards, not merely uncookied", async () => {
    // AC 5. A stop that only cleared the cookie would leave a live token in
    // whatever else is holding it, and the caller is the one thing that
    // certainly still has it.
    const actor = await operator();
    const customer = await asUser(app);
    const started = await start(actor.cookie, customer.id);
    const token = cookieValue(started, "access_token")!;

    const res = await stop(`access_token=${token}; refresh_token=${actor.refreshToken}`);
    expect(res.statusCode).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${token}` },
    });
    expect(after.statusCode, "the same token, presented again").toBe(401);
  });

  it("S2 200 — and the operator is back as themselves in that one call", async () => {
    const actor = await operator();
    const customer = await asUser(app);
    const started = await start(actor.cookie, customer.id);
    const token = cookieValue(started, "access_token")!;

    const res = await stop(`access_token=${token}; refresh_token=${actor.refreshToken}`);
    const returned = cookieValue(res, "access_token")!;

    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${returned}` },
    });
    expect(me.json().user.id).toBe(actor.id);
    expect(me.json().impersonated, "and it is an ordinary session, not another visit").toBe(false);
  });

  it("S3 401 🔴 — a DIFFERENT input: stopping twice", async () => {
    const actor = await operator();
    const customer = await asUser(app);
    const started = await start(actor.cookie, customer.id);
    const token = cookieValue(started, "access_token")!;
    const cookie = `access_token=${token}; refresh_token=${actor.refreshToken}`;

    expect((await stop(cookie)).statusCode).toBe(200);
    // Not a 409 "nothing to stop": the token itself is gone, so the second call
    // never gets far enough to ask. The failure is authentication, and that is
    // the honest answer — the caller is holding a dead credential.
    expect((await stop(cookie)).statusCode).toBe(401);
  });

  it("S4 401 — no credentials at all", async () => {
    expectError(await stop(), 401);
  });

  it("S5 200 — the answer carries no token material", async () => {
    const actor = await operator();
    const customer = await asUser(app);
    const started = await start(actor.cookie, customer.id);
    const token = cookieValue(started, "access_token")!;

    const res = await stop(`access_token=${token}; refresh_token=${actor.refreshToken}`);
    expect(Object.keys(res.json())).toEqual(["message"]);
    expect(res.body).not.toContain(actor.refreshToken);
    expectNoPii(res.json());
  });
});
