import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Profile field definitions, through the wire (M35 T34.5a).
 *
 * The rules about VALUES are unit-tested next door. What this file asserts is
 * the part that only a real database can answer: that a `unique` field is a
 * constraint rather than a check that races, that a definition cannot be
 * deleted out from under the answers people gave it, and that declaring what
 * every person is asked is a different right from editing any one of them.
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
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { uniqueProfileIndexExists } =
  await import("../../../src/services/user/profile-fields/unique-index.js");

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

/**
 * An admin holding `users:manage` and NOTHING else.
 *
 * Built by hand rather than through `asAdmin`, which resolves a capability list
 * to the least-privileged SYSTEM role that holds it — and the only system role
 * holding `users:manage` is super-admin, which holds everything. A 403 test that
 * cannot fail is worse than no test.
 */
async function onlyUserAdministrator() {
  const role = await prisma.role.create({
    data: {
      key: `ops_${unique()}`,
      name: "User administrator",
      level: 40,
      capabilities: { create: { capability: "users:manage" } },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `ops-${unique()}@x.com`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

async function declare(cookie: string, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/profile-fields",
    headers: { cookie },
    payload: { key: `k_${unique()}`, type: "text", label: "A field", ...body },
  });
}

describe("POST /admin/profile-fields/ — declaring what an instance asks", () => {
  it("stores a definition and refuses a type the profile surface does not accept", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);

    const created = await declare(admin.cookie, { key: "national_id", label: "National ID" });
    expect(created.statusCode).toBe(201);
    expect(created.json().field).toMatchObject({ key: "national_id", type: "text" });

    // A profile field pointing at a content entry, or carrying an album, is a
    // different feature. The allow-list is what keeps one vocabulary safe.
    for (const type of ["reference", "album", "group", "richtext"]) {
      const refused = await declare(admin.cookie, { type });
      expect(refused.statusCode, type).toBe(400);
    }
  });

  it("refuses a duplicate key and a key that could not name an index", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    expect((await declare(admin.cookie, { key: "taken" })).statusCode).toBe(201);
    expect((await declare(admin.cookie, { key: "taken" })).statusCode).toBe(409);
    expect((await declare(admin.cookie, { key: "Taken" })).statusCode).toBe(400);
    expect((await declare(admin.cookie, { key: "a'); DROP TABLE users; --" })).statusCode).toBe(
      400,
    );
  });
});

describe("PATCH /admin/profile-fields/{id} — clearing a config (#819)", () => {
  it("clears the config when the request says null, and keeps it when it says nothing", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const created = await declare(admin.cookie, {
      key: "tone",
      label: "Tone",
      type: "select",
      config: { options: [{ value: "warm", label: "Warm" }] },
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
    const id = created.json().field.id as string;

    const patch = (payload: Record<string, unknown>) =>
      app.inject({
        method: "PATCH",
        url: `/admin/profile-fields/${id}`,
        headers: { cookie: admin.cookie },
        payload,
      });

    /*
     * 🔴 Measured, not assumed: this surface does NOT have the dead end #819
     * was filed for, and the repair here is correctness-only.
     *
     * `body.config ?? existing.config` validated the STORED options against the
     * NEW type — which on form fields is a refusal with no way out, because a
     * non-FILE type rejects a config outright. Every profile field type declares
     * a permissive `configSchema` (`additionalProperties: true`), so the stale
     * options pass and nothing is refused. Retyping alone is a 200 that keeps a
     * config the new type ignores; the repair is what makes clearing it in the
     * same request mean what it says.
     */
    const alone = await patch({ type: "text" });
    expect(alone.statusCode, alone.body.slice(0, 200)).toBe(200);
    expect(
      (await prisma.profileFieldDefinition.findUniqueOrThrow({ where: { id } })).config,
      "retyping alone leaves the old type's config behind — recorded, not asserted as desirable",
    ).not.toBeNull();

    const cleared = await patch({ type: "text", config: null });
    expect(cleared.statusCode, cleared.body.slice(0, 200)).toBe(200);
    const row = await prisma.profileFieldDefinition.findUniqueOrThrow({ where: { id } });
    expect(row.type).toBe("text");
    expect(row.config).toBeNull();
  });

  it("leaves the config alone when the request does not mention it", async () => {
    // The control: `undefined` is still "unchanged". A repair that read both as
    // "clear" would pass the scenario above and empty every partial PATCH.
    const admin = await asAdmin(app, ["settings:manage"]);
    const created = await declare(admin.cookie, {
      key: "tone",
      label: "Tone",
      type: "select",
      config: { options: [{ value: "warm", label: "Warm" }] },
    });
    const id = created.json().field.id as string;

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${id}`,
      headers: { cookie: admin.cookie },
      payload: { label: "Voice" },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const row = await prisma.profileFieldDefinition.findUniqueOrThrow({ where: { id } });
    expect(row.config).not.toBeNull();
  });
});

describe("a unique profile field is a database constraint", () => {
  it("builds the index, and the database refuses the second answer", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const created = await declare(admin.cookie, {
      key: "national_id",
      label: "National ID",
      isUnique: true,
    });
    expect(created.statusCode).toBe(201);
    expect(await uniqueProfileIndexExists("national_id")).toBe(true);

    await prisma.user.create({
      data: { email: `a-${unique()}@x.com`, metadata: { national_id: "AB123" } },
    });
    // Written straight to the database, deliberately: a service-level check
    // would pass here, and the point of the flag is that it does not depend on
    // one. Two concurrent registrations both read "free" and both write.
    await expect(
      prisma.user.create({
        data: { email: `b-${unique()}@x.com`, metadata: { national_id: "AB123" } },
      }),
    ).rejects.toThrow();

    // A different answer is fine, and so is no answer at all — the index is
    // partial, so accounts that never answered do not collide with each other.
    await expect(
      prisma.user.create({
        data: { email: `c-${unique()}@x.com`, metadata: { national_id: "CD456" } },
      }),
    ).resolves.toBeTruthy();
    await prisma.user.create({ data: { email: `d-${unique()}@x.com` } });
    await expect(
      prisma.user.create({ data: { email: `e-${unique()}@x.com` } }),
    ).resolves.toBeTruthy();
  });

  it("refuses the flag when existing answers already collide, and leaves nothing behind", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    for (const n of [1, 2]) {
      await prisma.user.create({
        data: { email: `dup${n}-${unique()}@x.com`, metadata: { referral: "SAME" } },
      });
    }
    const refused = await declare(admin.cookie, { key: "referral", isUnique: true });
    expect(refused.statusCode).toBe(409);
    // The row and the index are one fact: a definition that CLAIMS to be unique
    // while nothing enforces it is worse than no definition at all.
    expect(
      await prisma.profileFieldDefinition.findUnique({ where: { key: "referral" } }),
    ).toBeNull();
  });

  it("drops the index when the flag goes off", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const created = await declare(admin.cookie, { key: "referral", isUnique: true });
    const id = created.json().field.id as string;
    expect(await uniqueProfileIndexExists("referral")).toBe(true);

    const patched = await app.inject({
      method: "PATCH",
      url: `/admin/profile-fields/${id}`,
      headers: { cookie: admin.cookie },
      payload: { isUnique: false },
    });
    expect(patched.statusCode).toBe(200);
    expect(await uniqueProfileIndexExists("referral")).toBe(false);
  });
});

describe("a definition cannot be deleted out from under the answers", () => {
  it("refuses while anybody still answers it, and deactivation keeps them", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const created = await declare(admin.cookie, { key: "national_id", label: "National ID" });
    const id = created.json().field.id as string;
    await prisma.user.create({
      data: { email: `held-${unique()}@x.com`, metadata: { national_id: "AB123" } },
    });

    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/profile-fields/${id}`,
      headers: { cookie: admin.cookie },
    });
    expect(refused.statusCode).toBe(400);
    // The values live in a shared bag where an orphan is invisible — nothing
    // lists it and nothing validates it — so "refuse" is the documented answer
    // and deactivation is the real need.
    expect(refused.json().error.message).toMatch(/still answer/i);

    const retired = await app.inject({
      method: "POST",
      url: `/admin/profile-fields/${id}/deactivate`,
      headers: { cookie: admin.cookie },
    });
    expect(retired.statusCode).toBe(200);
    expect(retired.json().field.isActive).toBe(false);
  });

  it("deletes one nobody ever answered", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const created = await declare(admin.cookie, { key: "unused" });
    const id = created.json().field.id as string;
    const deleted = await app.inject({
      method: "DELETE",
      url: `/admin/profile-fields/${id}`,
      headers: { cookie: admin.cookie },
    });
    expect(deleted.statusCode).toBe(204);
  });
});

describe("the answers reach the places a definition promised", () => {
  it("validates a profile edit through the shared registry", async () => {
    const admin = await asAdmin(app, ["settings:manage", "users:manage"]);
    await declare(admin.cookie, { key: "born", type: "date", label: "Date of birth" });
    const person = await prisma.user.create({ data: { email: `p-${unique()}@x.com` } });

    const bad = await app.inject({
      method: "PATCH",
      url: `/admin/users/${person.id}`,
      headers: { cookie: admin.cookie },
      payload: { metadata: { born: "3/4/2020" } },
    });
    expect(bad.statusCode).toBe(422);

    const good = await app.inject({
      method: "PATCH",
      url: `/admin/users/${person.id}`,
      headers: { cookie: admin.cookie },
      payload: { metadata: { born: "1990-04-03" } },
    });
    expect(good.statusCode).toBe(200);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    expect(stored.metadata).toEqual({ born: "1990-04-03" });
  });

  it("makes a searchable field findable, and a plain one not", async () => {
    const admin = await asAdmin(app, ["settings:manage", "users:manage"]);
    await declare(admin.cookie, { key: "referral", label: "Referral", isSearchable: true });
    await declare(admin.cookie, { key: "nickname", label: "Nickname" });
    await prisma.user.create({
      data: {
        email: `找-${unique()}@x.com`.replace("找", "found"),
        metadata: { referral: "ZX9001", nickname: "QQ4242" },
      },
    });

    const hit = await app.inject({
      method: "GET",
      url: "/admin/search?q=ZX9001",
      headers: { cookie: admin.cookie },
    });
    expect(hit.statusCode).toBe(200);
    expect(JSON.stringify(hit.json())).toContain("found");

    // Not declared searchable, so it is not a way to find somebody.
    const miss = await app.inject({
      method: "GET",
      url: "/admin/search?q=QQ4242",
      headers: { cookie: admin.cookie },
    });
    expect(JSON.stringify(miss.json())).not.toContain("found");
  });

  it("never puts a person's answers in the user LIST", async () => {
    const admin = await asAdmin(app, ["settings:manage", "users:manage"]);
    await declare(admin.cookie, { key: "national_id", label: "National ID" });
    await prisma.user.create({
      data: { email: `l-${unique()}@x.com`, metadata: { national_id: "SECRET1" } },
    });
    const list = await app.inject({
      method: "GET",
      url: "/admin/users",
      headers: { cookie: admin.cookie },
    });
    expect(list.statusCode).toBe(200);
    // T34.5a AC6 asks that the list not degrade. It cannot: the list DTO has
    // never selected `metadata`, so profile fields add nothing to read — and
    // this is also why a national ID does not arrive in a bulk listing.
    expect(JSON.stringify(list.json())).not.toContain("SECRET1");
  });
});

describe("presence and obligation, per role and per surface", () => {
  /** A signed-in customer, optionally holding `roleId`. */
  async function person(roleId?: string) {
    const user = await prisma.user.create({
      data: {
        email: `c-${unique()}@x.com`,
        ...(roleId ? { roleAssignments: { create: { roleId } } } : {}),
      },
    });
    return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  async function plainRole() {
    return prisma.role.create({ data: { key: `r_${unique()}`, name: "Accountant", level: 20 } });
  }

  it("refuses a role id that is not a real role", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const refused = await declare(admin.cookie, {
      key: "vat",
      involvedRoleIds: ["role_that_never_was"],
    });
    // Postgres cannot constrain an array element, so nothing else would catch
    // it — and a typo'd id makes a field present for nobody, which looks
    // exactly like a field that was never created.
    expect(refused.statusCode).toBe(400);
  });

  it("asks a field only of the roles that were named, and requires it of the stricter one", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const accountant = await plainRole();
    const created = await declare(admin.cookie, {
      key: "vat",
      label: "VAT number",
      involvedRoleIds: [accountant.id],
      requiredRoleIds: [accountant.id],
    });
    expect(created.statusCode).toBe(201);

    // Holds the role: the question is theirs, and it is compulsory.
    const holder = await person(accountant.id);
    const missing = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: holder.cookie },
      payload: { firstName: "Sofia" },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.details.fields.vat).toMatch(/required/i);

    const answered = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: holder.cookie },
      payload: { firstName: "Sofia", metadata: { vat: "IT123" } },
    });
    expect(answered.statusCode).toBe(200);

    // Holds no role: never asked, so never blocked — and answering anyway is
    // refused rather than quietly stored.
    const outsider = await person();
    const unasked = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: outsider.cookie },
      payload: { firstName: "Marco" },
    });
    expect(unasked.statusCode).toBe(200);

    const uninvited = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: outsider.cookie },
      payload: { metadata: { vat: "IT999" } },
    });
    expect(uninvited.statusCode).toBe(422);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: outsider.id } });
    expect(stored.metadata ?? {}).not.toHaveProperty("vat");
  });

  it("gives the operator their own surface, not the customer's (AC5)", async () => {
    const admin = await asAdmin(app, ["settings:manage", "users:manage"]);
    await declare(admin.cookie, {
      key: "internal_note",
      label: "Internal note",
      surfaces: ["operator"],
    });
    const customer = await person();

    const bySubject = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: customer.cookie },
      payload: { metadata: { internal_note: "vip" } },
    });
    expect(bySubject.statusCode).toBe(422);

    const byOperator = await app.inject({
      method: "PATCH",
      url: `/admin/users/${customer.id}`,
      headers: { cookie: admin.cookie },
      payload: { metadata: { internal_note: "vip" } },
    });
    expect(byOperator.statusCode).toBe(200);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: customer.id } });
    expect(stored.metadata).toEqual({ internal_note: "vip" });
  });

  it("returns an operator-only answer to the person it is about, on their own profile (#1126)", async () => {
    // Decided, not left to fall out of the code: a surface says who WRITES an
    // answer, never who reads it. The person may read what is held about them
    // (GDPR Art. 15) and their data export carries it regardless, so a flag
    // hiding it in the UI would only hide what a request must disclose. The
    // operator is told instead, on the field's own documentation.
    const admin = await asAdmin(app, ["settings:manage", "users:manage"]);
    await declare(admin.cookie, {
      key: "internal_note",
      label: "Internal note",
      surfaces: ["operator"],
    });
    const customer = await person();
    await app.inject({
      method: "PATCH",
      url: `/admin/users/${customer.id}`,
      headers: { cookie: admin.cookie },
      payload: { metadata: { internal_note: "vip" } },
    });

    const own = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: customer.cookie },
    });
    expect(own.statusCode).toBe(200);
    expect(own.json().profile.metadata).toEqual({ internal_note: "vip" });
  });

  it("stops asking when the grant expires", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const contractor = await plainRole();
    await declare(admin.cookie, {
      key: "vat",
      label: "VAT number",
      requiredRoleIds: [contractor.id],
    });
    const holder = await person(contractor.id);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/me/profile",
          headers: { cookie: holder.cookie },
          payload: { firstName: "Sofia" },
        })
      ).statusCode,
    ).toBe(422);

    // The recorded risk: a field required of a role somebody has since lost —
    // or whose grant lapsed — must not block their next save.
    await prisma.roleAssignment.updateMany({
      where: { userId: holder.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const afterwards = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: holder.cookie },
      payload: { firstName: "Sofia" },
    });
    expect(afterwards.statusCode).toBe(200);
  });
});

describe("who may say what an instance asks", () => {
  it("lets a user administrator READ the definitions but not write them", async () => {
    const owner = await asAdmin(app, ["settings:manage"]);
    await declare(owner.cookie, { key: "national_id", label: "National ID" });

    const operator = await onlyUserAdministrator();
    const read = await app.inject({
      method: "GET",
      url: "/admin/profile-fields",
      headers: { cookie: operator.cookie },
    });
    // The editor cannot render without them.
    expect(read.statusCode).toBe(200);

    // Deciding what every person is asked is instance configuration.
    const write = await declare(operator.cookie, { key: "sneaky" });
    expect(write.statusCode).toBe(403);
  });

  it("refuses a signed-out caller", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/admin/profile-fields" });
    expect(anonymous.statusCode).toBe(401);
  });
});
