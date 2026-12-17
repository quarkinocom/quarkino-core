import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The admin's session and their own record (M30 T30.52, #621).
 *
 * `GET /admin/me` is the payload the panel renders its navigation from, so the
 * capability list it returns is not a description of the account — it is a
 * PROMISE about what the server will allow. S2 below is the whole reason this
 * bundle exists: it holds that promise to 79 real endpoints.
 *
 * `POST /admin/auth/login` and `GET /admin/auth/me` already had endpoint tests
 * before this bundle (`test/endpoint/auth/admin-login.test.ts` and
 * `test/endpoint/admin/me-tier.test.ts`) and are NOT duplicated here — two
 * tests of one rule disagree the day the rule changes.
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser, asDeveloper } = await import("../../helpers/actors.js");
const { expectNoPii, expectValidationError } = await import("../../helpers/contract.js");
const { permissionsForCapabilities } =
  await import("../../../src/services/authz/permission-resolver.js");
const { permissionGranted } = await import("../../../src/services/authz/catalog.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");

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

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });

/**
 * Every admin GET that declares a permission and needs no path parameter.
 *
 * Read from the LIVE spec rather than the committed `openapi.json`: the file is
 * an artefact and can be stale, and a cross-check against a stale copy would
 * pass while the running app disagreed with it.
 */
function permissionedAdminGets(): { path: string; permission: string }[] {
  const spec = app.swagger() as {
    paths: Record<string, Record<string, { "x-permission"?: string }>>;
  };
  const out: { path: string; permission: string }[] = [];
  for (const [path, ops] of Object.entries(spec.paths)) {
    if (!path.startsWith("/admin") || path.includes("{")) continue;
    const permission = ops.get?.["x-permission"];
    if (permission) out.push({ path, permission });
  }
  return out;
}

describe("GET /admin/me — the payload the panel renders its navigation from", () => {
  it("S1 200 — identity, roles, capabilities and the organisation the request acted as", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const res = await get("/admin/me", admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ id: admin.id, email: admin.email, role: "ADMIN" });
    expect(Array.isArray(body.roles)).toBe(true);
    expect(body.capabilities).toContain("settings:manage");
    // The set is an answer ABOUT a context (T33.4b), so the context comes with it.
    expect(body.organization).toMatchObject({ isRoot: true });
  });

  it.each([
    ["support", ["cases:manage"]],
    ["editor", ["content:manage"]],
  ])("🔴 S2 — the capability list is a promise the server keeps (%s)", async (_label, seed) => {
    // Written through real requests rather than against SYSTEM_ROLES:
    // comparing the payload to a declaration cannot see the case where the
    // panel and the guard have stopped reading the same declaration, which is
    // the case that matters. M67 shipped a mis-wired permission that answered
    // 403 to everybody, super-admin included, and nothing noticed.
    //
    // 🔴 Three roles, not one, and that is not thoroughness for its own sake.
    // A super-admin holds 37 of the 39 capabilities, so nearly every
    // prediction is "grant" and the LISTED-BUT-NOT-ENFORCED half of the
    // criterion is never exercised. `support` holds four, which inverts it.
    // Measured: sabotaging the payload to over-claim was a no-op against a
    // super-admin and is caught immediately against `support`.
    const admin = await asAdmin(app, seed as never);
    const claimed: string[] = (await get("/admin/me", admin.cookie)).json().capabilities;
    const held = permissionsForCapabilities(claimed as never);
    // The same promise in the vocabulary the operations publish (#1465 A3): a
    // client that asks `permissions` predicts what the expansion predicts.
    const published: string[] = (await get("/admin/me", admin.cookie)).json().permissions;
    expect([...published].sort()).toEqual([...held].sort());

    // 🔴 A route behind a feature flag is IN THE SPEC and NOT MOUNTED, so it
    // answers Fastify's own 404 before any guard runs — `/admin/wallets/` is
    // one. Comparing that against an authorisation prediction measures the
    // feature flag, not the promise. A path that 404s for a DEVELOPER 404s for
    // everyone, so it carries no authorisation answer at all; excluded by
    // measurement rather than by a hand-kept list that would rot.
    const privileged = await asDeveloper(app);
    const routes: { path: string; permission: string }[] = [];
    for (const route of permissionedAdminGets()) {
      if ((await get(route.path, privileged.cookie)).statusCode !== 404) routes.push(route);
    }
    expect(routes.length).toBeGreaterThan(40);

    const wrong: string[] = [];
    let denied = 0;
    let granted = 0;
    for (const { path, permission } of routes) {
      const predictedGrant = permissionGranted(held, permission);
      const status = (await get(path, admin.cookie)).statusCode;
      if (predictedGrant) granted += 1;
      else denied += 1;
      // Asymmetric on purpose. A predicted deny MUST be 403. A predicted
      // grant must merely not be 403 — it may 404 or 400 for reasons that
      // have nothing to do with authorisation, and demanding 200 would fail
      // for the wrong reason the first time a fixture is absent.
      if (!predictedGrant && status !== 403) {
        wrong.push(`${path} requires ${permission}, not held, but answered ${status}`);
      }
      if (predictedGrant && status === 403) {
        wrong.push(`${path} requires ${permission}, held, but answered 403`);
      }
    }
    // Both halves of the criterion must actually be reachable for this actor,
    // or the row proves only the half it happened to cover.
    expect(
      granted,
      "no endpoint was predicted grantable — this row proves nothing",
    ).toBeGreaterThan(0);
    expect(denied, "no endpoint was predicted deniable — this row proves nothing").toBeGreaterThan(
      0,
    );
    expect(
      wrong,
      `GET /admin/me promised something the guards do not do:\n${wrong.join("\n")}`,
    ).toEqual([]);
  });

  it("🔴 S2b — a super-admin is refused nothing that is mounted and permissioned", async () => {
    // The other half, and the only half a super-admin can prove: holding 37 of
    // the 39 capabilities, it is predicted grantable everywhere, so the deny
    // side is unreachable for it and the parametrised rows above exclude it.
    //
    // This is M67's exact failure. A mis-wired permission there made the margin
    // report answer 403 to EVERYBODY, super-admin included, and nothing noticed
    // until somebody opened the screen. One 403 here is that defect.
    //
    // `asAdmin(app)` with nothing named, because a super-admin is what this
    // test is about. It used to ask for ["settings:manage"] and get one by
    // side effect of the role resolution (#1014) — the comment above already
    // knew it was getting 37 capabilities; only the code did not say so.
    const admin = await asAdmin(app);
    const refused: string[] = [];
    for (const { path, permission } of permissionedAdminGets()) {
      const status = (await get(path, admin.cookie)).statusCode;
      // 404 is a feature-gated route that is not mounted, not a refusal.
      if (status === 403) refused.push(`${path} (requires ${permission})`);
    }
    expect(refused, `a super-admin was refused:\n${refused.join("\n")}`).toEqual([]);
  });

  it("🔴 S3 — the most-fetched admin payload carries no credential material", async () => {
    const admin = await asDeveloper(app);
    expectNoPii((await get("/admin/me", admin.cookie)).json());
  });

  it("S4 200 — reading your own capability set requires no capability", async () => {
    // Deliberate: a panel that cannot ask what it may do cannot render at all.
    const narrow = await asAdmin(app, []);
    expect((await get("/admin/me", narrow.cookie)).statusCode).toBe(200);
  });

  it("S5 401 — no cookie, and a garbage token", async () => {
    expect((await get("/admin/me")).statusCode).toBe(401);
    expect((await get("/admin/me", "access_token=not-a-real-token")).statusCode).toBe(401);
  });

  it("S6 403 — a CUSTOMER's valid session is not an admin session", async () => {
    const customer = await asUser(app);
    expect((await get("/admin/me", customer.cookie)).statusCode).toBe(403);
  });
});

/**
 * 🔴 `asAdmin` creates an admin with NO password — `passwordHash` is null.
 *
 * Both password scenarios below were first written without noticing, and passed:
 * a wrong current password and a null hash both fail `verifyPassword`, so the
 * refusal was real and proved nothing about the check. Seed one.
 */
const FIXTURE_PASSWORD = "a-known-fixture-password-1!";

/**
 * A REAL sign-in, so the session exists as a row and the access token carries
 * its id (#864). `asAdmin` mints a token directly and creates no session, which
 * is right for the permission tests above and useless for a test about ending
 * sessions.
 *
 * Each call gets its own source address: the anti-automation ceiling counts per
 * address, and two sign-ins for one account are exactly what this file needs.
 */
let signInAddress = 0;
async function signIn(email: string): Promise<string> {
  signInAddress += 1;
  const res = await app.inject({
    method: "POST",
    url: "/admin/auth/login",
    payload: { email, password: FIXTURE_PASSWORD },
    remoteAddress: `10.60.${Math.floor(signInAddress / 250)}.${signInAddress % 250}`,
  });
  expect(res.statusCode).toBe(200);
  return ["access_token", "refresh_token", "step_up"]
    .map((name) => `${name}=${res.cookies.find((c) => c.name === name)?.value ?? ""}`)
    .join("; ");
}
async function withPassword(id: string) {
  await prisma.user.update({
    where: { id },
    data: { passwordHash: await hashPassword(FIXTURE_PASSWORD) },
  });
}

/** The `notify()` calls for one event key, with their context and recipients. */
const sends = (eventKey: string) =>
  notifyMock.notify.mock.calls.filter((call) => call[0] === eventKey);

/** The raw token from the link the NEW address was sent. */
const confirmToken = (): string => {
  const [, context] = sends("account.email_change_confirm")[0]!;
  return String((context as { verifyUrl: string }).verifyUrl)
    .split("/")
    .pop()!;
};

const follow = (token: string) => app.inject({ method: "GET", url: `/auth/verify-email/${token}` });

describe("PATCH /admin/auth/me — the admin's own email, password and panel language", () => {
  const patch = (cookie: string | undefined, payload: Record<string, unknown>) =>
    app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      ...(cookie ? { headers: { cookie } } : {}),
      payload,
    });

  it("S1 200 — the panel language is stored and read back", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const res = await patch(admin.cookie, { panelLocale: "fa" });
    expect(res.statusCode).toBe(200);
    expect((await prisma.user.findUnique({ where: { id: admin.id } }))?.panelLocale).toBe("fa");
  });

  it("S2 400 — changing the password requires the current one", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const before = (await prisma.user.findUnique({ where: { id: admin.id } }))?.passwordHash;

    const wrong = await patch(admin.cookie, {
      newPassword: "a-perfectly-fine-new-password-1!",
      currentPassword: "not-the-current-one",
    });

    expect(wrong.statusCode).toBe(400);
    expect((await prisma.user.findUnique({ where: { id: admin.id } }))?.passwordHash).toBe(before);
  });

  it("S3 403 — a session alone cannot move the login address (#804)", async () => {
    // INVERTED, not deleted. This asserted the 200 and said so in its own
    // comment: "a stolen session cookie is enough to move the account's login
    // address". The session is deliberately the only thing the caller has —
    // `asAdmin` mints the cookie directly, so there is no `step_up` alongside it.
    const admin = await asAdmin(app, ["settings:manage"]);

    const res = await patch(admin.cookie, { email: "taken-over@example.test" });

    expect(res.statusCode).toBe(403);
    expect(res.json().error?.code).toBe("STEP_UP_REQUIRED");
    // The row, not the response: a refusal that still wrote is not a refusal.
    expect((await prisma.user.findUnique({ where: { id: admin.id } }))?.email).toBe(admin.email);
  });

  it("S3b 400 — a WRONG current password is refused, and names the field", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);

    const res = await patch(admin.cookie, {
      email: "taken-over@example.test",
      currentPassword: "not-the-current-one",
    });

    expect(res.statusCode).toBe(400);
    expect((await prisma.user.findUnique({ where: { id: admin.id } }))?.email).toBe(admin.email);
  });

  it("S3c 200 — the right current password moves it", async () => {
    // The counter-test. Without it, a guard that refused every email change
    // would satisfy S3 and S3b and leave the admin unable to correct a typo.
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);

    const res = await patch(admin.cookie, {
      email: "chosen-by-the-owner@example.test",
      currentPassword: FIXTURE_PASSWORD,
    });

    // F-004: proven, the change is ASKED for, not made. The link moves it.
    expect(res.statusCode).toBe(200);
    expect(res.json().admin.email).toBe(admin.email);
    expect(res.json().admin.pendingEmail).toBe("chosen-by-the-owner@example.test");
    expect(sends("account.email_change_confirm")[0]?.[2]).toMatchObject({
      user: "chosen-by-the-owner@example.test",
    });

    expect((await follow(confirmToken())).statusCode).toBe(302);
    expect((await prisma.user.findUnique({ where: { id: admin.id } }))?.email).toBe(
      "chosen-by-the-owner@example.test",
    );
  });

  it("S3d 200 — a live step-up is proof on its own, with no password in the body", async () => {
    // Minted by the product's own `mintStepUpToken` — the same call login makes
    // — rather than hand-signed here, so this proves the check accepts what the
    // product issues and not what the test can forge.
    const admin = await asAdmin(app, ["settings:manage"]);
    const stepUp = await mintStepUpToken(app, admin.id);

    const res = await patch(`${admin.cookie}; step_up=${stepUp.token}`, {
      email: "stepped-up@example.test",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().admin.pendingEmail).toBe("stepped-up@example.test");
  });

  it("🔴 S3f 200 — F-012: a step-up presented as the header is proof too", async () => {
    // A panel that keeps its own tokens is handed the step-up as a token and
    // presents it as `X-Step-Up-Token`. Read from the cookie only, it was asked
    // for a proof it had just given, for ever.
    const admin = await asAdmin(app, ["settings:manage"]);
    const stepUp = await mintStepUpToken(app, admin.id);

    const res = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: admin.cookie, "x-step-up-token": stepUp.token },
      payload: { email: "stepped-up-by-header@example.test" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().admin.pendingEmail).toBe("stepped-up-by-header@example.test");
  });

  it("🔴 S2c 400 — F-005: wrong current passwords are counted, and the lockout holds", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const tryPassword = (currentPassword: string) =>
      patch(admin.cookie, { newPassword: "a-perfectly-fine-new-password-1!", currentPassword });

    for (let i = 0; i < 5; i += 1) {
      expect((await tryPassword("not-the-current-one")).statusCode).toBe(400);
    }
    // Each wrong one is a failed attempt in the ledger, as at the door.
    const failures = await prisma.loginAttempt.count({
      where: { userId: admin.id, success: false, failureReason: "bad_password" },
    });
    expect(failures).toBe(5);

    // Now the right one is refused too, in the same words: the allowance is spent.
    const right = await tryPassword(FIXTURE_PASSWORD);
    expect(right.statusCode).toBe(400);
    expect(right.json().error.code).toBe((await tryPassword("x")).json().error.code);
    expect(
      await prisma.loginAttempt.count({ where: { userId: admin.id, failureReason: "locked" } }),
    ).toBeGreaterThan(0);
  });

  it("S3e 403 — ANOTHER admin's step-up token is not proof for this account", async () => {
    // The token carries a subject. A guard that only checked `purpose` would
    // pass every test above.
    const admin = await asAdmin(app, ["settings:manage"]);
    const other = await asAdmin(app, ["settings:manage"]);
    const stepUp = await mintStepUpToken(app, other.id);

    const res = await patch(`${admin.cookie}; step_up=${stepUp.token}`, {
      email: "taken-over@example.test",
    });

    expect(res.statusCode).toBe(403);
    expect((await prisma.user.findUnique({ where: { id: admin.id } }))?.email).toBe(admin.email);
  });

  it("S4 401 — a password change ends the account's OTHER sessions (#805)", async () => {
    // INVERTED, not deleted. It asserted the 200 and said why that was wrong in
    // its own comment: "a password change is what a person does when they
    // believe someone else has their credentials".
    //
    // 🔴 The old version signed in ONCE and called the same cookie both
    // "stolen" and the acting session, so it could not have told an
    // ends-the-others fix from an ends-nothing one. Two real sign-ins, because
    // the mechanism is per-SESSION: an actor cookie minted straight from
    // `app.jwt.sign` carries no session id (#864) and is never checked against a
    // session row at all, so this would pass on a build that revoked nothing.
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);

    const stolen = await signIn(admin.email);
    const mine = await signIn(admin.email);
    expect((await get("/admin/me", stolen)).statusCode).toBe(200); // both live to start

    const changed = await patch(mine, {
      newPassword: "an-entirely-different-password-9!",
      currentPassword: FIXTURE_PASSWORD,
    });
    expect(changed.statusCode).toBe(200);

    expect((await get("/admin/me", stolen)).statusCode).toBe(401);
  });

  it("S4b 200 — the session that changed the password is kept", async () => {
    // The counter-test, and the one that makes the feature usable: an admin who
    // signs themselves out by changing their own password learns not to change
    // it. A fix that revoked everything would satisfy S4 alone.
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const mine = await signIn(admin.email);

    expect(
      (
        await patch(mine, {
          newPassword: "an-entirely-different-password-9!",
          currentPassword: FIXTURE_PASSWORD,
        })
      ).statusCode,
    ).toBe(200);

    expect((await get("/admin/me", mine)).statusCode).toBe(200);
  });

  it("S4c — the admin is told, at the address the account held when the request arrived", async () => {
    // A single call can move the email AND the password. Notifying the new
    // address would be notifying whoever just took the account.
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const mine = await signIn(admin.email);
    notifyMock.notify.mockClear();

    const res = await patch(mine, {
      email: "moved-in-the-same-call@example.test",
      newPassword: "an-entirely-different-password-9!",
      currentPassword: FIXTURE_PASSWORD,
    });
    expect(res.statusCode).toBe(200);

    const sent = notifyMock.notify.mock.calls.find(
      (c: unknown[]) => c[0] === "account.password_changed",
    );
    expect(sent).toBeTruthy();
    expect((sent?.[2] as { user?: string })?.user).toBe(admin.email);
  });

  it("S4d — a locale-only change ends nothing and notifies nobody", async () => {
    // The revocation is keyed on the password branch, not on "this endpoint was
    // called". Without this, a fix that revoked on every PATCH would pass every
    // scenario above and sign an admin out for choosing a language.
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const other = await signIn(admin.email);
    const mine = await signIn(admin.email);
    notifyMock.notify.mockClear();

    expect((await patch(mine, { panelLocale: "fa" })).statusCode).toBe(200);

    expect((await get("/admin/me", other)).statusCode).toBe(200);
    expect(
      notifyMock.notify.mock.calls.some((c: unknown[]) => c[0] === "account.password_changed"),
    ).toBe(false);
  });

  it("S5 409 — an email already used by another account (#977's census)", async () => {
    const other = await asUser(app);
    const admin = await asAdmin(app, ["settings:manage"]);
    const stepUp = await mintStepUpToken(app, admin.id);

    // Stepped up on purpose. Since #804 the wall runs BEFORE the uniqueness
    // lookup: an unproven caller who could tell "taken" from "free" would have
    // an account-existence oracle over every address on the instance. Past the
    // wall the 409 is said before any mail goes out (F-004): nothing pending,
    // nothing sent.
    const res = await patch(`${admin.cookie}; step_up=${stepUp.token}`, { email: other.email });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CONFLICT");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(row.email).toBe(admin.email);
    expect(row.pendingEmail).toBeNull();
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  describe("🔴 F-004: the login address moves in two phases, told and audited", () => {
    const stepped = async (id: string, cookie: string) =>
      `${cookie}; step_up=${(await mintStepUpToken(app, id)).token}`;

    it("S5b — the old address is told, and the move is audited with both addresses", async () => {
      const admin = await asAdmin(app, ["settings:manage"]);
      const res = await patch(await stepped(admin.id, admin.cookie), {
        email: "moved@example.test",
      });
      expect(res.statusCode).toBe(200);

      const [told] = sends("account.email_change_requested");
      expect(told?.[2]).toMatchObject({ user: admin.email });
      expect(told?.[1]).toMatchObject({ newEmail: "moved@example.test" });
      // Nothing is audited for a request: it changes nothing yet.
      expect(await prisma.auditLog.count({ where: { action: "user.email_change" } })).toBe(0);

      expect((await follow(confirmToken())).statusCode).toBe(302);
      const row = await prisma.auditLog.findFirst({ where: { action: "user.email_change" } });
      expect(row).toMatchObject({ actorId: admin.id, targetId: admin.id });
      expect(row?.metadata).toMatchObject({ from: admin.email, to: "moved@example.test" });
    });

    it("S5c 200 — the same address is no change: 200, nothing pending, nothing sent", async () => {
      const admin = await asAdmin(app, ["settings:manage"]);
      const res = await patch(await stepped(admin.id, admin.cookie), {
        email: admin.email.toUpperCase(),
        panelLocale: "fa",
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().admin.pendingEmail).toBeNull();
      expect(notifyMock.notify).not.toHaveBeenCalled();
    });

    it("S5d 400 — a request refused for its password leaves nothing pending and sends nothing", async () => {
      const admin = await asAdmin(app, ["settings:manage"]);
      await withPassword(admin.id);
      const res = await patch(await stepped(admin.id, admin.cookie), {
        email: "never@example.test",
        currentPassword: "not-the-password",
        newPassword: "a-fresh-strong-passphrase",
      });
      expect(res.statusCode).toBe(400);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).pendingEmail).toBe(
        null,
      );
      expect(sends("account.email_change_requested")).toHaveLength(0);
      expect(sends("account.email_change_confirm")).toHaveLength(0);
    });

    it("S5e 200 — an operator with no email yet is given one the same way", async () => {
      const admin = await asAdmin(app, ["settings:manage"]);
      await prisma.user.update({
        where: { id: admin.id },
        data: { email: null, phone: "+15550001111" },
      });
      const res = await patch(await stepped(admin.id, admin.cookie), {
        email: "first@example.test",
      });
      expect(res.statusCode).toBe(200);
      expect(sends("account.email_change_requested")[0]?.[2]).toMatchObject({
        user: "+15550001111",
      });
      expect((await follow(confirmToken())).statusCode).toBe(302);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).email).toBe(
        "first@example.test",
      );
    });

    it("S5f — the admin calls it off as a customer does, and the link then moves nothing", async () => {
      const admin = await asAdmin(app, ["settings:manage"]);
      const cookie = await stepped(admin.id, admin.cookie);
      await patch(cookie, { email: "regret@example.test" });
      const token = confirmToken();

      const cancel = await app.inject({
        method: "DELETE",
        url: "/me/profile/email",
        headers: { cookie },
      });
      expect(cancel.statusCode).toBe(200);
      expect((await get("/admin/auth/me", admin.cookie)).json().admin.pendingEmail).toBeNull();

      await follow(token);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).email).toBe(
        admin.email,
      );
    });
  });

  it("S6 422 — a panel locale that is not enabled", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await patch(admin.cookie, { panelLocale: "zz" });
    expect(res.statusCode).toBe(422);
  });

  it("S7 400 — an empty body is refused, and changes nothing (#1058)", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const before = await prisma.user.findUnique({ where: { id: admin.id } });

    // `{}` names nothing to change; every PATCH body declares `minProperties: 1`
    // now, which `_conformance` enforces. It used to be a 200.
    expectValidationError(await patch(admin.cookie, {}));
    expect(await prisma.user.findUnique({ where: { id: admin.id } })).toMatchObject({
      email: before?.email,
      passwordHash: before?.passwordHash,
      updatedAt: before?.updatedAt,
    });
  });

  it("S8 401 — no cookie or a garbage token, and nothing is written", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    expect((await patch(undefined, { panelLocale: "fa" })).statusCode).toBe(401);
    expect((await patch("access_token=not-a-real-token", { panelLocale: "fa" })).statusCode).toBe(
      401,
    );
    expect((await prisma.user.findUnique({ where: { id: admin.id } }))?.panelLocale).not.toBe("fa");
  });
});

describe("POST /admin/auth/logout — ending a session, including one already gone", () => {
  const logout = (cookie?: string) =>
    app.inject({
      method: "POST",
      url: "/admin/auth/logout",
      ...(cookie ? { headers: { cookie } } : {}),
    });

  it("S1 200 round-trip — the refresh token is revoked and the cookies are cleared", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const login = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: admin.email, password: FIXTURE_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const cookies = login.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    expect(await prisma.refreshToken.count({ where: { userId: admin.id, revokedAt: null } })).toBe(
      1,
    );

    const res = await logout(cookies);
    expect(res.statusCode).toBe(200);
    expect(await prisma.refreshToken.count({ where: { userId: admin.id, revokedAt: null } })).toBe(
      0,
    );
    // Cleared, not merely forgotten by the client.
    const cleared = res.cookies.filter(
      (c) => c.name === "access_token" || c.name === "refresh_token",
    );
    expect(cleared.length).toBeGreaterThan(0);
    for (const c of cleared) expect(c.value).toBe("");
  });

  it("🔴 S2 200 — a caller with NO session is signed out, not refused", async () => {
    // This is the conformance-allowlist exemption, asserted rather than trusted.
    // Requiring a valid session to sign out would strand an admin whose session
    // has already expired: the one state in which they most want the button to
    // work is the one in which it would refuse them.
    expect((await logout()).statusCode).toBe(200);
    expect((await logout("refresh_token=not-a-real-token")).statusCode).toBe(200);
  });

  it("S3 200 — signing out twice is idempotent, and revokes nothing twice", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const login = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: admin.email, password: FIXTURE_PASSWORD },
    });
    const cookies = login.cookies.map((c) => `${c.name}=${c.value}`).join("; ");

    await logout(cookies);
    const revokedAt = (await prisma.refreshToken.findFirst({ where: { userId: admin.id } }))
      ?.revokedAt;
    expect((await logout(cookies)).statusCode).toBe(200);

    // The second call must not re-stamp the row — `logout` skips an already
    // revoked token, and a moving timestamp would misdate the sign-out.
    expect(
      (await prisma.refreshToken.findFirst({ where: { userId: admin.id } }))?.revokedAt,
    ).toEqual(revokedAt);
  });

  it("🔴 S4 — signing out one session leaves the account's OTHER session alive", async () => {
    // Deliberate, and the difference from POST /auth/logout-all. Recorded here
    // because "sign out" reading as "sign out everywhere" is the assumption a
    // panel makes, and it is wrong.
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const signIn = async () => {
      const r = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: admin.email, password: FIXTURE_PASSWORD },
      });
      return r.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    };
    const laptop = await signIn();
    const phone = await signIn();

    await logout(laptop);

    expect(await prisma.refreshToken.count({ where: { userId: admin.id, revokedAt: null } })).toBe(
      1,
    );
    expect((await get("/admin/me", phone)).statusCode).toBe(200);
  });

  it("S5 🔴 200 — the access token alone, as a browser sends it, ends the session it names (#1298)", async () => {
    // The refresh cookie's path is `/auth`, so a browser does not send it to
    // `/admin/auth/logout`. Read only from that cookie, a sign-out from the
    // panel revoked nothing, and a copied refresh token stayed good.
    const admin = await asAdmin(app, ["settings:manage"]);
    await withPassword(admin.id);
    const login = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: admin.email, password: FIXTURE_PASSWORD },
    });
    const value = (name: string) => login.cookies.find((c) => c.name === name)!.value;

    const res = await logout(`access_token=${value("access_token")}`);

    expect(res.statusCode).toBe(200);
    expect(await prisma.refreshToken.count({ where: { userId: admin.id, revokedAt: null } })).toBe(
      0,
    );
    const replay = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${value("refresh_token")}` },
    });
    expect(replay.statusCode).toBe(401);
  });
});
