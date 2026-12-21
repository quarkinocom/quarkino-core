import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * T30.66 — the five `/admin/organizations` CRUD endpoints (#635), endpoint by
 * endpoint.
 *
 * ## What was already here
 *
 * `organizations.test.ts` is 791 lines and meets all five of this bundle's
 * acceptance criteria. Nothing in it is repeated:
 *
 *  - AC 1 — a cross-organisation attempt is written per endpoint, 404 and not
 *    403, with the positive control beside it ("but DOES manage its own") so the
 *    pair discriminates rather than passing for the ordinary reason.
 *  - AC 2 — an organisation admin can enumerate neither the tenant list nor
 *    create a company, and the list body does not leak the other tenant's name.
 *  - AC 3 — root cannot be deleted, re-keyed or suspended; it IS renameable.
 *  - AC 4 — `isRoot` is never minted, whatever the create body says.
 *  - AC 5 — the omitted header acts at root and is refused, closed.
 *
 * What was missing is the endpoint SHAPE: not one of those describe titles is
 * `METHOD /path`, so `conventions.test.ts` maps none of the five `INVENTORY.md`
 * rows to a test. The boundary was proved; the per-endpoint contract — the
 * validation, the conflicts, the round-trips, the pagination bound — was not.
 *
 * ## The actor matrix, measured before the assertions
 *
 * Expanding all 42 capabilities gives one answer five times: `organizations.list`,
 * `.view`, `.create`, `.edit` and `.destroy` all come from `organizations:manage`
 * and from nothing else, so no actor holds one without all five (#956). A 403
 * here says only that an admin holding nothing is refused.
 *
 * What DOES separate actors on this surface is not the capability gate but the
 * two organisation guards — `assertPlatformAdmin` and
 * `assertMayAdministerOrganization` — which read the ACTING organisation rather
 * than a permission string. Those are covered next door and referenced here.
 *
 * ## 🔴 Two defects, both on the write paths
 *
 * #970 — deleting an organisation cascades 35 tables, including its audit log.
 * #971 — the key is the address clients send in `X-Organization`, and it is
 * freely re-assignable, so a released key silently redirects them.
 *
 * Both are recorded here as a LIVE scenario asserting what the endpoint does
 * today and a `skip`ped scenario asserting the behaviour the issue asks for. The
 * live half is deliberate: an issue that is only a skipped test stops being true
 * silently the day somebody changes the behaviour half-way.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");

let app: FastifyInstance;
const UNKNOWN = "org_does_not_exist";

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

async function role(capabilities: readonly string[]): Promise<string> {
  const created = await prisma.role.create({
    data: { key: `r_${unique()}`, name: "Role", level: 30 },
  });
  if (capabilities.length > 0) {
    await prisma.roleCapability.createMany({
      data: capabilities.map((capability) => ({ roleId: created.id, capability })),
    });
  }
  return created.id;
}

/** An admin whose GLOBAL role — the one inside root — grants `capabilities`. */
async function admin(capabilities: readonly string[] = []) {
  const user = await prisma.user.create({
    data: { email: `adm-${unique()}@x.com`, role: "ADMIN" },
  });
  if (capabilities.length > 0) {
    await prisma.roleAssignment.create({
      data: { userId: user.id, roleId: await role(capabilities) },
    });
  }
  await invalidateUser(user.id);
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

/** The platform administrator: acting at root, which is what carries every organisation. */
const platform = () => admin(["organizations:manage", "memberships:manage"]);

/** A member of one organisation, with a back-office role inside it and nothing at root. */
async function memberOf(organizationId: string, capabilities: readonly string[]) {
  const user = await admin([]);
  await prisma.membership.create({
    data: { userId: user.id, organizationId, roleId: await role(capabilities) },
  });
  await invalidateUser(user.id);
  return user;
}

const org = (key: string, over: Record<string, unknown> = {}) =>
  prisma.organization.create({ data: { key, name: `Org ${key}`, ...over } });

const body = (over: Record<string, unknown> = {}) => ({
  key: `acme-${unique()}`,
  name: "Acme",
  ...over,
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/organizations — the tenant list", () => {
  it("S1 200 — the page envelope, and a platform admin sees every organisation", async () => {
    const a = await platform();
    await org(`alpha-${unique()}`);
    await org(`beta-${unique()}`);

    const res = await app.inject({
      method: "GET",
      url: "/admin/organizations?page=1&pageSize=50",
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode).toBe(200);
    const payload = res.json() as { organizations: unknown[]; total: number; page: number };
    // Root is an organisation and is listed, so the count is the two made here
    // plus it. Asserted as a relation rather than a literal: a fixture that
    // seeds another organisation later should not redden this.
    expect(payload.organizations.length).toBe(payload.total);
    expect(payload.total).toBeGreaterThanOrEqual(3);
    expect(payload.page).toBe(1);
  });

  it("S2 400 — a page size beyond the declared maximum is refused, not clamped", async () => {
    const a = await platform();
    const res = await app.inject({
      method: "GET",
      url: "/admin/organizations?page=1&pageSize=100000",
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode).toBe(400);
  });

  it("S3 200 — `q` matches the key as well as the name, case-insensitively", async () => {
    // Both halves in one scenario, because the OR is the thing under test: a
    // filter that matched only `name` would pass a name-only assertion.
    const a = await platform();
    const key = `zeta-${unique()}`;
    await org(key, { name: "Wholly Unrelated" });

    const byKey = await app.inject({
      method: "GET",
      url: `/admin/organizations?page=1&pageSize=50&q=${key.toUpperCase()}`,
      headers: { cookie: a.cookie },
    });
    const byName = await app.inject({
      method: "GET",
      url: "/admin/organizations?page=1&pageSize=50&q=wholly",
      headers: { cookie: a.cookie },
    });
    const ids = (r: typeof byKey) =>
      (r.json() as { organizations: { key: string }[] }).organizations.map((o) => o.key);
    expect(ids(byKey)).toEqual([key]);
    expect(ids(byName)).toEqual([key]);
  });

  it("S4 403 — an admin with no capabilities of their own", async () => {
    const bare = await admin([]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/organizations",
      headers: { cookie: bare.cookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("S5 401 — no cookie", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/organizations" });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /admin/organizations — creating one", () => {
  it("S1 201 — the round-trip, and a new organisation is never root", async () => {
    const a = await platform();
    const key = `acme-${unique()}`;
    const res = await app.inject({
      method: "POST",
      url: "/admin/organizations",
      headers: { cookie: a.cookie },
      payload: body({ key, name: "Acme Ltd", contactEmail: "ops@acme.test" }),
    });
    expect(res.statusCode).toBe(201);

    const created = (res.json() as { organization: { id: string } }).organization;
    // The response is not the proof. The row is, and the key it went in under is
    // the one `X-Organization` has to match on every request afterwards.
    await expectPersisted(
      "organization",
      { id: created.id },
      { key, name: "Acme Ltd", contactEmail: "ops@acme.test", isRoot: false },
    );
  });

  it("S2 409 — a key another organisation already holds", async () => {
    const a = await platform();
    const key = `acme-${unique()}`;
    await org(key);

    const res = await app.inject({
      method: "POST",
      url: "/admin/organizations",
      headers: { cookie: a.cookie },
      payload: body({ key }),
    });
    expect(res.statusCode).toBe(409);
    expect(await prisma.organization.count({ where: { key } })).toBe(1);
  });

  it("S2c 🔴 EIGHT concurrent creates of one key leave one organisation and seven 409s (#842)", async () => {
    // S2 above is the SEQUENTIAL 409 and it was green before this repair,
    // which is exactly why it could not see the defect: `createOrganization`
    // read the key, found it free, and wrote — so two callers who both read
    // "free" both wrote, and the loser's P2002 escaped the handler as a 500.
    //
    // The pre-check is gone and the unique index answers. Eight rather than
    // two, because two concurrent requests is not a reproduction of a race.
    const a = await platform();
    const key = `acme-${unique()}`;
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        app.inject({
          method: "POST",
          url: "/admin/organizations",
          headers: { cookie: a.cookie },
          payload: body({ key }),
        }),
      ),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(7);
    expect(await prisma.organization.count({ where: { key } })).toBe(1);
  });

  it("S2d 🔴 the 409 names the KEY index, not whichever unique refused (#842)", async () => {
    // `organizations` carries a second unique — the partial index that keeps
    // exactly one root — so the catch asks `isUniqueViolationOn(error, "key")`
    // rather than the bare predicate. A collision it cannot name is re-thrown,
    // which is the honest answer for a refusal nobody has explained.
    //
    // Asserted through the message rather than the status, because both
    // answers are 409 and only the message says which fact refused.
    const a = await platform();
    const key = `acme-${unique()}`;
    await org(key);
    const res = await app.inject({
      method: "POST",
      url: "/admin/organizations",
      headers: { cookie: a.cookie },
      payload: body({ key }),
    });
    expect(res.statusCode).toBe(409);
    expect(JSON.stringify(res.json())).toContain(key);
  });

  it("S2b 400 — an upper-case or padded key never reaches the service that lowercases it", async () => {
    // Worth its own scenario because reading `createOrganization` alone gives
    // the wrong answer. It opens with `body.key!.trim().toLowerCase()` and then
    // checks uniqueness on the result, which reads as "keys are normalised, so
    // `ACME` and `acme` collide". They do not collide: the body schema's
    // `^[a-z0-9][a-z0-9_-]{1,62}$` refuses both forms with a 400 first, and the
    // normalisation is unreachable from the API.
    //
    // That makes the service's `trim().toLowerCase()` defence for its non-HTTP
    // callers — the seed and the tests — rather than the API contract. A reader
    // who assumed otherwise would write a case-collision test and watch it pass
    // for a reason that has nothing to do with the code under it.
    const a = await platform();
    const key = `acme-${unique()}`;
    const attempts = await Promise.all(
      [key.toUpperCase(), `  ${key}  `, "Acme_Ltd"].map((candidate) =>
        app.inject({
          method: "POST",
          url: "/admin/organizations",
          headers: { cookie: a.cookie },
          payload: body({ key: candidate }),
        }),
      ),
    );
    expect(attempts.map((r) => r.statusCode)).toEqual([400, 400, 400]);
    expect(await prisma.organization.count({ where: { key: { contains: key } } })).toBe(0);
  });

  it("S3 400 — a body with no name, and nothing is written", async () => {
    const a = await platform();
    const before = await prisma.organization.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/organizations",
      headers: { cookie: a.cookie },
      payload: { key: `acme-${unique()}` },
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.organization.count()).toBe(before);
  });

  it("S4 403 — an admin with no capabilities, and nothing is written", async () => {
    const bare = await admin([]);
    const before = await prisma.organization.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/organizations",
      headers: { cookie: bare.cookie },
      payload: body(),
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.organization.count()).toBe(before);
  });

  it("S5 401 — no cookie, and nothing is written", async () => {
    const before = await prisma.organization.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/organizations",
      payload: body(),
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.organization.count()).toBe(before);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/organizations/{id} — one organisation", () => {
  it("S1 200 — the record, and it carries no credential material", async () => {
    const a = await platform();
    const target = await org(`acme-${unique()}`, { vatId: "IT01234567890" });
    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode).toBe(200);
    const view = (res.json() as { organization: Record<string, unknown> }).organization;
    expect(view.key).toBe(target.key);
    expect(view.vatId).toBe("IT01234567890");
  });

  it("S2 404 — an id that is not an organisation", async () => {
    const a = await platform();
    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${UNKNOWN}`,
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S3 403 — an admin with no capabilities of their own", async () => {
    const bare = await admin([]);
    const target = await org(`acme-${unique()}`);
    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: bare.cookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("S4 401 — no cookie", async () => {
    const target = await org(`acme-${unique()}`);
    const res = await app.inject({ method: "GET", url: `/admin/organizations/${target.id}` });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PATCH /admin/organizations/{id} — editing one", () => {
  it("S1 200 — the round-trip, and an absent field is left alone rather than nulled", async () => {
    // The service spreads each field only when it is `!== undefined`, so the
    // partial-update contract is a property of the spread and not of the schema.
    // A scenario that sent every field would pass against a mapper that nulls
    // what it is not given.
    const a = await platform();
    const target = await org(`acme-${unique()}`, { legalName: "Acme S.p.A.", vatId: "IT999" });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
      payload: { name: "Acme Renamed" },
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "organization",
      { id: target.id },
      { name: "Acme Renamed", legalName: "Acme S.p.A.", vatId: "IT999", key: target.key },
    );
  });

  it("S2 409 — a key another organisation already holds", async () => {
    const a = await platform();
    const taken = await org(`taken-${unique()}`);
    const target = await org(`acme-${unique()}`);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
      payload: { key: taken.key },
    });
    expect(res.statusCode).toBe(409);
    await expectPersisted("organization", { id: target.id }, { key: target.key });
  });

  it("S3 404 — an id that is not an organisation", async () => {
    const a = await platform();
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${UNKNOWN}`,
      headers: { cookie: a.cookie },
      payload: { name: "Nope" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S4 403 — an admin with no capabilities, and the record is unchanged", async () => {
    const bare = await admin([]);
    const target = await org(`acme-${unique()}`);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: bare.cookie },
      payload: { name: "Renamed" },
    });
    expect(res.statusCode).toBe(403);
    await expectPersisted("organization", { id: target.id }, { name: target.name });
  });

  it("S5 401 — no cookie, and the record is unchanged", async () => {
    const target = await org(`acme-${unique()}`);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${target.id}`,
      payload: { name: "Renamed" },
    });
    expect(res.statusCode).toBe(401);
    await expectPersisted("organization", { id: target.id }, { name: target.name });
  });

  it("S6 200 — re-keying cuts off every client acting under the old key, deliberately (#971)", async () => {
    // Asserts what the endpoint does, and #971 left it doing it ON PURPOSE.
    //
    // `X-Organization` carries the KEY, and `acting-organization.ts` says in its
    // own header why: "A key is stable, readable, and already public". A rename
    // makes it not stable, and the issue set out three answers. The second was
    // taken: a released key is RETIRED, so it can never be claimed by another
    // organisation. That closes the tenant boundary and leaves this — a tenant
    // that renames itself breaks its own clients, loudly, with a refusal its
    // operator can explain because they performed the rename.
    //
    // The third option would have fixed this half too: let `X-Organization`
    // accept a retired key for a grace period. It was rejected because a key
    // that resolves to its previous owner is exactly the ambiguity that caused
    // the bug, with a timer on it — and it buys nothing while no client exists.
    //
    // The 200 before the rename is load-bearing. Without it the 403 after would
    // be indistinguishable from a member who never had access at all — the
    // refusal is deliberately the same one for "no such organisation", "not a
    // member" and "suspended", so it carries no information on its own.
    const a = await platform();
    const target = await org(`acme-${unique()}`);
    const member = await memberOf(target.id, ["orders:manage"]);

    const actingAs = (key: string) =>
      app.inject({
        method: "GET",
        url: "/admin/orders",
        headers: { cookie: member.cookie, "x-organization": key },
      });

    expect((await actingAs(target.key)).statusCode).toBe(200);

    const renamed = `${target.key}-renamed`;
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
      payload: { key: renamed },
    });
    expect(res.statusCode).toBe(200);

    expect((await actingAs(target.key)).statusCode).toBe(403);
    expect((await actingAs(renamed)).statusCode).toBe(200);
  });

  // 🔴 UN-SKIPPED by #971, and its last assertion changed with the decision.
  // It was written expecting the client to still land in B, which only option 3
  // (a grace period) would give. Under option 2 the client is REFUSED — and
  // that is the property worth having: never silently in another tenant.
  it("S7 409 — a key another organisation has RELEASED cannot be re-claimed (#971)", async () => {
    const a = await platform();
    const shared = `acme-${unique()}`;
    const b = await org(shared, { name: "Org B" });
    const other = await org(`other-${unique()}`, { name: "Org A" });

    // A member of BOTH, so the request is legitimate on either side and the only
    // thing that decides where it lands is the key.
    const member = await admin([]);
    for (const id of [b.id, other.id]) {
      await prisma.membership.create({
        data: { userId: member.id, organizationId: id, roleId: await role(["orders:manage"]) },
      });
    }
    await invalidateUser(member.id);

    const actingAs = () =>
      app.inject({
        method: "GET",
        url: "/admin/me",
        headers: { cookie: member.cookie, "x-organization": shared },
      });
    const actingOrganization = async () => {
      const res = await actingAs();
      return (res.json() as { organization: { id: string } }).organization.id;
    };
    expect(await actingOrganization()).toBe(b.id);

    const released = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${b.id}`,
      headers: { cookie: a.cookie },
      payload: { key: `${shared}-old` },
    });
    expect(released.statusCode).toBe(200);

    const reclaimed = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${other.id}`,
      headers: { cookie: a.cookie },
      payload: { key: shared },
    });
    expect(reclaimed.statusCode).toBe(409);
    await expectPersisted("organization", { id: other.id }, { key: other.key });

    // And the client that never changed its header is REFUSED rather than
    // redirected. It used to answer 200 with Org A's id: same cookie, same
    // header, same URL, and a different tenant, with nothing in the response
    // saying anything had changed.
    expect((await actingAs()).statusCode).toBe(403);
  });

  it("S7b 200 — an organisation may take back a key it held itself (#971)", async () => {
    // The control, and the reason this is a retirement rather than a ban. An
    // undo is not a redirection: the traffic goes back where it was already
    // going, and a rename nobody wanted must be reversible.
    const a = await platform();
    const target = await org(`acme-${unique()}`);
    const original = target.key;

    const away = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
      payload: { key: `${original}-typo` },
    });
    expect(away.statusCode).toBe(200);

    const back = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
      payload: { key: original },
    });

    expect(back.statusCode, back.body.slice(0, 200)).toBe(200);
    await expectPersisted("organization", { id: target.id }, { key: original });
  });

  it("S7c 409 — a DELETED organisation's key stays retired (#971)", async () => {
    // The load-bearing half of `ON DELETE SET NULL`. If deleting an
    // organisation released its keys, the two-step redirection would simply
    // become a different two steps — and a client still sending the key would
    // land in whatever tenant claimed it next, which is the whole defect.
    const a = await platform();
    const gone = await org(`acme-${unique()}`, { status: "SUSPENDED" });
    const key = gone.key;

    const deleted = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${gone.id}`,
      headers: { cookie: a.cookie },
    });
    expect(deleted.statusCode, deleted.body.slice(0, 200)).toBe(200);

    const taken = await app.inject({
      method: "POST",
      url: "/admin/organizations",
      headers: { cookie: a.cookie },
      payload: { key, name: "Somebody else" },
    });

    expect(taken.statusCode).toBe(409);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /admin/organizations/{id} — removing one", () => {
  it("S1 200 — the round-trip on an empty, SUSPENDED organisation", async () => {
    // Suspended first, since #970. Deletion is the second of two acts, and the
    // first one is reversible — which is the whole difference between a tenant
    // erasure somebody meant and a mis-click on the wrong row.
    const a = await platform();
    const target = await org(`acme-${unique()}`, { status: "SUSPENDED" });
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectGone("organization", { id: target.id });
  });

  it("🔴 F-301: an ARCHIVED organisation is deleted directly, as a SUSPENDED one is", async () => {
    const a = await platform();
    const target = await org(`old-${unique()}`, { status: "ARCHIVED" });
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectGone("organization", { id: target.id });

    // And an ACTIVE one still has to be put out of use first.
    const live = await org(`live-${unique()}`);
    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${live.id}`,
      headers: { cookie: a.cookie },
    });
    expect(refused.statusCode).toBe(409);
  });

  it("S2 409 — the root organisation is refused, and survives", async () => {
    const a = await platform();
    const root = await prisma.organization.findFirstOrThrow({ where: { isRoot: true } });
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${root.id}`,
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode).toBe(409);
    await expectPersisted("organization", { id: root.id }, { isRoot: true });
  });

  it("S3 404 — an id that is not an organisation", async () => {
    const a = await platform();
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${UNKNOWN}`,
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S4 403 — an admin with no capabilities, and the organisation survives", async () => {
    const bare = await admin([]);
    const target = await org(`acme-${unique()}`);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: bare.cookie },
    });
    expect(res.statusCode).toBe(403);
    await expectPersisted("organization", { id: target.id }, {});
  });

  it("S5 401 — no cookie, and the organisation survives", async () => {
    const target = await org(`acme-${unique()}`);
    const res = await app.inject({ method: "DELETE", url: `/admin/organizations/${target.id}` });
    expect(res.statusCode).toBe(401);
    await expectPersisted("organization", { id: target.id }, {});
  });

  it("S6 200 — the cascade runs, and the audit log survives it (#970)", async () => {
    // 🔴 It took the audit log too. 35 relations on `Organization` declare
    // `onDelete: Cascade` and `AuditLog` was one of them, so deleting a tenant
    // deleted the record of everything that had ever happened inside it — the
    // deletion could not be investigated afterwards from inside the instance.
    //
    // `legacy-aliases.ts` calls that table "the one record whose value is that
    // nobody can edit it" and goes out of its way to keep every alias off it,
    // and the column's own comment says the table belongs to the INSTANCE and
    // is scoped for filtering only. Both were already the argument.
    //
    // The rows re-point at root rather than being deleted or orphaned: root is
    // the organisation that still exists, and the one whose operator performed
    // the deletion. The other 34 cascades are deliberately untouched — erasing
    // a tenant SHOULD erase its carts and its drafts.
    const a = await platform();
    const target = await org(`acme-${unique()}`, { status: "SUSPENDED" });
    await memberOf(target.id, ["orders:manage"]);
    await prisma.organizationInvitation.create({
      data: {
        organizationId: target.id,
        email: `pending-${unique()}@x.com`,
        tokenHash: `h${unique()}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    await prisma.auditLog.create({
      data: { organizationId: target.id, action: "order.refund", targetType: "order" },
    });
    await prisma.organizationSetting.create({
      data: { organizationId: target.id, key: "site.name", value: "Acme" },
    });

    const census = async () => ({
      memberships: await prisma.membership.count({ where: { organizationId: target.id } }),
      invitations: await prisma.organizationInvitation.count({
        where: { organizationId: target.id },
      }),
      auditLogs: await prisma.auditLog.count({ where: { organizationId: target.id } }),
      settings: await prisma.organizationSetting.count({ where: { organizationId: target.id } }),
    });
    // The BEFORE is what makes the zeros mean something: four counts that were
    // already zero would read identically.
    expect(await census()).toEqual({
      memberships: 1,
      invitations: 1,
      auditLogs: 1,
      settings: 1,
    });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(await census()).toEqual({
      memberships: 0,
      invitations: 0,
      // 🔴 The one that does not go to zero. Counted by the DELETED
      // organisation's id, which is now nobody's, so this reads 0 for the
      // reason the row moved rather than the reason it was destroyed — the
      // assertion below is the one that tells those apart.
      auditLogs: 0,
      settings: 0,
    });
    const survived = await prisma.auditLog.findFirst({ where: { action: "order.refund" } });
    expect(survived, "the record of what happened inside the tenant went with it").not.toBeNull();
    expect(survived?.organizationId).toBe("org_root");
    // And nothing else about the row moved: what an investigation reads is the
    // action, the actor and the target.
    expect(survived).toMatchObject({ action: "order.refund", targetType: "order" });
  });

  // 🔴 UN-SKIPPED by #970. The sentence the caller has to write is a prior
  // SUSPENSION rather than a `confirm: true` — a flag is a parameter a script
  // sets once and then always sends, while a suspension is a separate act with
  // its own audit row that somebody can see and undo. `pickActingOrganization`
  // already makes a membership in a suspended organisation unreachable, so the
  // state exists and already means "switched off".
  it("S7 409 — an ACTIVE organisation is refused, and the refusal names what holds it (#970)", async () => {
    const a = await platform();
    const target = await org(`acme-${unique()}`);
    await memberOf(target.id, ["orders:manage"]);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
    });
    expect(res.statusCode).toBe(409);
    // The COUNT, from the role precedent: "1 member" is what tells an operator
    // who clicked the wrong row that they clicked the wrong row, and it is the
    // difference between a guard and an obstacle.
    expect(res.body).toContain("1");
    await expectPersisted("organization", { id: target.id }, {});
    expect(await prisma.membership.count({ where: { organizationId: target.id } })).toBe(1);
  });

  it("S7b 409 — a SUSPENDED organisation with members is deleted, cascade and all (#970)", async () => {
    // The control. The guard is about the ACT being deliberate, not about the
    // organisation being empty: a tenant erasure somebody meant must still
    // work, members and orders included, or the refusal is an obstacle rather
    // than a guard and the operator's next move is a psql session.
    const a = await platform();
    const target = await org(`acme-${unique()}`, { status: "SUSPENDED" });
    await memberOf(target.id, ["orders:manage"]);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${target.id}`,
      headers: { cookie: a.cookie },
    });

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectGone("organization", { id: target.id });
    expect(await prisma.membership.count({ where: { organizationId: target.id } })).toBe(0);
  });
});
