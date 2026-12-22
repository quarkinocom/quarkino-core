import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

/**
 * Two people with the same record open (#95).
 *
 * Each object hands out a `version` (its `updated_at`) and takes it back on a
 * change. Three claims, made for every object the panel edits as a whole form:
 *
 * 1. A save based on an older version is refused with 409
 *    `common.changed_since_read`, and what the other person saved stands.
 * 2. Two saves based on the SAME version, made at the same moment, are one
 *    save and one refusal. The moment is made exact rather than hoped for: the
 *    row is held, both saves are let in until they wait on it, then released.
 * 3. A save without a version is applied as before: the last save wins.
 */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asBareAdmin } = await import("../helpers/actors.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { projectToSisters } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  cookie = (await asAdmin(app)).cookie;
});

const unique = () => Math.random().toString(36).slice(2, 10);

type Method = "GET" | "PATCH" | "PUT" | "POST";
const call = (method: Method, url: string, payload?: Record<string, unknown>) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

function expectStale(res: LightMyRequestResponse) {
  expect(res.statusCode, res.body).toBe(409);
  expect(res.json().error.key).toBe("common.changed_since_read");
}

/**
 * Hold the row (`FOR UPDATE`) while both saves start, until they wait on a
 * lock, then let them go. Without the claim each finds its version still
 * there and both are applied.
 */
async function bothAtOnce(
  lockSql: string,
  saves: [() => Promise<LightMyRequestResponse>, () => Promise<LightMyRequestResponse>],
  /** How many wait on a lock: a grant change waits on the floor's lock before the role. */
  waiters = 2,
): Promise<number[]> {
  let pending!: Promise<LightMyRequestResponse[]>;
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(lockSql);
      pending = Promise.all(saves.map((save) => save()));
      void pending.catch(() => undefined);
      await vi.waitFor(
        async () => {
          const waiting = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          expect(waiting[0]?.n, "the saves must wait on the held row").toBeGreaterThanOrEqual(
            waiters,
          );
        },
        { timeout: 8000, interval: 20 },
      );
    },
    { timeout: 15_000 },
  );
  const answers = await pending;
  for (const res of answers) {
    if (res.statusCode !== 200) expectStale(res);
  }
  return answers.map((res) => res.statusCode).sort();
}

// ---------------------------------------------------------------------------

describe("PATCH /admin/settings/{key} — a setting saved over somebody else's (#95)", () => {
  const key = "site_tagline_95";
  beforeEach(async () => {
    await prisma.setting.create({
      data: { key, group: "general", label: key, type: "TEXT", value: "first" },
    });
  });
  const read = async () => (await call("GET", `/admin/settings/${key}`)).json().setting;
  const save = (value: string, version?: string) =>
    call("PATCH", `/admin/settings/${key}`, { value, ...(version ? { version } : {}) });

  it("🔴 refuses a save based on an older version, and keeps the newer value", async () => {
    const { version } = await read();
    expect(typeof version).toBe("string");
    expect((await save("mine", version)).statusCode).toBe(200);
    expectStale(await save("theirs", version));
    expect((await read()).value).toBe("mine");
  });

  it("🔴 of two saves of one version at the same moment, one is applied", async () => {
    const { version } = await read();
    const codes = await bothAtOnce(`SELECT 1 FROM "settings" WHERE key = '${key}' FOR UPDATE`, [
      () => save("a", version),
      () => save("b", version),
    ]);
    expect(codes).toEqual([200, 409]);
  });

  it("applies a save that names the current version, and one that names none", async () => {
    const { version } = await read();
    const res = await save("mine", version);
    expect(res.statusCode).toBe(200);
    expect(res.json().setting.version).not.toBe(version);
    expect((await save("last")).statusCode).toBe(200);
    expect((await read()).value).toBe("last");
  });
});

describe("PATCH /admin/settings/{key} — an organisation's answer saved over another's (#95)", () => {
  const key = "site_tagline_95";
  let headers: Record<string, string>;

  beforeEach(async () => {
    await prisma.setting.create({
      data: { key, group: "general", label: key, type: "TEXT", value: "instance" },
    });
    const actor = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: {
        key: `r_${unique()}`,
        name: "Ops",
        level: 60,
        capabilities: { create: [{ capability: "settings:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
    const organization = await prisma.organization.create({
      data: { key: `acme-${unique()}`, name: "Acme" },
    });
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: organization.id, roleId: role.id },
    });
    await invalidateUser(actor.id);
    headers = { cookie: actor.cookie, "x-organization": organization.key };
  });
  const as = (method: Method, payload?: Record<string, unknown>) =>
    app.inject({
      method,
      url: `/admin/settings/${key}`,
      headers,
      ...(payload ? { payload } : {}),
    });
  const read = async () => (await as("GET")).json().setting;

  it("🔴 refuses a first answer based on the instance's, once another operator answered", async () => {
    const { version, overridden } = await read();
    expect(overridden).toBe(false);
    expect((await as("PATCH", { value: "mine", version })).statusCode).toBe(200);
    expectStale(await as("PATCH", { value: "theirs", version }));
    expect((await read()).value).toBe("mine");
  });

  it("🔴 refuses a change of the answer based on an older one", async () => {
    const { version } = (await as("PATCH", { value: "one" })).json().setting;
    expect((await as("PATCH", { value: "two", version })).statusCode).toBe(200);
    expectStale(await as("PATCH", { value: "three", version }));
    expect((await read()).value).toBe("two");
  });

  it("🔴 of two first answers at the same moment, one is applied", async () => {
    const { version } = await read();
    const answers = await Promise.all([
      as("PATCH", { value: "a", version }),
      as("PATCH", { value: "b", version }),
    ]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
  });
});

describe("PATCH /admin/roles/{id} and PUT /admin/roles/{id}/capabilities — a role edited by two (#95)", () => {
  let roleId: string;
  beforeEach(async () => {
    roleId = (
      await prisma.role.create({
        data: {
          key: `editors_${unique()}`,
          name: "Editors",
          level: 30,
          capabilities: { create: [{ capability: "content:manage" }] },
        },
      })
    ).id;
  });
  const read = async () => (await call("GET", `/admin/roles/${roleId}`)).json().role;
  const grant = (capabilities: string[], version?: string) =>
    call("PUT", `/admin/roles/${roleId}/capabilities`, {
      capabilities,
      ...(version ? { version } : {}),
    });

  it("🔴 refuses an edit based on an older version", async () => {
    const { version } = await read();
    const mine = await call("PATCH", `/admin/roles/${roleId}`, { name: "Mine", version });
    expect(mine.statusCode, mine.body).toBe(200);
    expectStale(await call("PATCH", `/admin/roles/${roleId}`, { name: "Theirs", version }));
    expect((await read()).name).toBe("Mine");
  });

  it("🔴 a change of the grants moves the version, so a change based on the old grants is refused", async () => {
    const { version } = await read();
    const res = await grant(["content:manage", "media:manage"]);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().role.version).not.toBe(version);
    expectStale(await grant(["content:manage"], version));
    expect((await read()).capabilities).toContain("media:manage");
  });

  it("🔴 of two grant changes of one version at the same moment, one is applied", async () => {
    const { version } = await read();
    const codes = await bothAtOnce(
      `SELECT 1 FROM "roles" WHERE id = '${roleId}' FOR UPDATE`,
      [
        () => grant(["media:manage"], version),
        () => grant(["content:manage", "media:manage"], version),
      ],
      1,
    );
    expect(codes).toEqual([200, 409]);
  });
});

/** A content type and one entry of it, through the API. */
async function typeAndEntry(data: Record<string, unknown> = {}) {
  const type = (
    await call("POST", "/admin/content-types", {
      key: `ph-${unique()}`,
      name: "Phone",
      kind: "COLLECTION",
    })
  ).json().contentType as { id: string; version: string };
  const created = await call("POST", "/admin/entries", {
    contentTypeId: type.id,
    title: "Hello",
    slug: `p-${unique()}`,
    data,
  });
  expect(created.statusCode, created.body).toBe(201);
  return {
    type,
    entry: created.json().entry as { id: string; version: string; translationGroupId: string },
  };
}

describe("PATCH /admin/entries/{id} — an entry edited by two (#95)", () => {
  it("🔴 refuses an edit based on an older version, and keeps the newer title", async () => {
    const { entry } = await typeAndEntry();
    const url = `/admin/entries/${entry.id}`;
    const mine = await call("PATCH", url, { title: "Mine", version: entry.version });
    expect(mine.statusCode, mine.body).toBe(200);
    expectStale(await call("PATCH", url, { title: "Theirs", version: entry.version }));
    expect((await call("GET", url)).json().entry.title).toBe("Mine");
  });

  it("🔴 of two edits of one version at the same moment, one is applied", async () => {
    const { entry } = await typeAndEntry();
    const url = `/admin/entries/${entry.id}`;
    // Held from the start: the check before the write reads first, so it sees
    // the version still current and the write is what has to refuse.
    const codes = await bothAtOnce(`SELECT 1 FROM "entries" WHERE id = '${entry.id}' FOR UPDATE`, [
      () => call("PATCH", url, { title: "A", version: entry.version }),
      () => call("PATCH", url, { title: "B", version: entry.version }),
    ]);
    expect(codes).toEqual([200, 409]);
  });

  it("applies an edit without a version, as before", async () => {
    const { entry } = await typeAndEntry();
    const url = `/admin/entries/${entry.id}`;
    expect((await call("PATCH", url, { title: "One" })).statusCode).toBe(200);
    const res = await call("PATCH", url, { title: "Two" });
    expect(res.statusCode).toBe(200);
    expect(res.json().entry.version).not.toBe(entry.version);
  });

  it("🔴 a sale moves the version, so a form read before it cannot put the piece back on offer", async () => {
    const { entry } = await typeAndEntry();
    const piece = await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } });
    await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        code: `SKU-${unique()}`,
        unitOfMeasureId: piece.id,
        quantity: 0,
        availability: "sold",
        translationGroupId: entry.translationGroupId,
      },
    });
    await prisma.$transaction((tx) => projectToSisters(tx, entry.translationGroupId));
    expectStale(
      await call("PATCH", `/admin/entries/${entry.id}`, {
        title: "Edited",
        version: entry.version,
      }),
    );
  });
});

describe("PATCH /admin/content-types/{id} — a type edited by two (#95)", () => {
  it("🔴 refuses an edit based on an older version", async () => {
    const { type } = await typeAndEntry();
    const url = `/admin/content-types/${type.id}`;
    const mine = await call("PATCH", url, { name: "Mine", version: type.version });
    expect(mine.statusCode, mine.body).toBe(200);
    expectStale(await call("PATCH", url, { name: "Theirs", version: type.version }));
    expect((await call("GET", url)).json().contentType.name).toBe("Mine");
  });

  it("🔴 of two edits of one version at the same moment, one is applied", async () => {
    const { type } = await typeAndEntry();
    const url = `/admin/content-types/${type.id}`;
    const codes = await bothAtOnce(
      `SELECT 1 FROM "content_types" WHERE id = '${type.id}' FOR UPDATE`,
      [
        () => call("PATCH", url, { name: "A", version: type.version }),
        () => call("PATCH", url, { name: "B", version: type.version }),
      ],
    );
    expect(codes).toEqual([200, 409]);
  });
});

describe("PUT /admin/entries/{id}/specs — a spec sheet filled by two (#95)", () => {
  async function sheet() {
    const formKey = `f-${unique()}`;
    const form = (await call("POST", "/admin/spec-forms", { key: formKey, name: formKey })).json()
      .form;
    const group = (
      await call("POST", `/admin/spec-forms/${form.id}/groups`, { name: "Main" })
    ).json().group;
    const ram = (
      await call("POST", `/admin/spec-forms/${form.id}/groups/${group.id}/keys`, {
        key: "ram",
        label: "RAM",
        type: "NUMBER",
        config: { min: 1, max: 64 },
      })
    ).json().key as { id: string };
    const { type, entry } = await typeAndEntry();
    await call("PATCH", `/admin/content-types/${type.id}`, { config: { specFormKey: formKey } });
    return { url: `/admin/entries/${entry.id}/specs`, ram: ram.id, entryId: entry.id };
  }

  it("🔴 refuses a first save once somebody saved the sheet, and a save based on an older one", async () => {
    const { url, ram } = await sheet();
    expect((await call("GET", url)).json().version).toBeNull();
    const first = await call("PUT", url, { values: { [ram]: 8 }, version: null });
    expect(first.statusCode, first.body).toBe(200);
    expectStale(await call("PUT", url, { values: { [ram]: 16 }, version: null }));

    const { version } = first.json();
    expect(typeof version).toBe("string");
    expect((await call("PUT", url, { values: { [ram]: 32 }, version })).statusCode).toBe(200);
    expectStale(await call("PUT", url, { values: { [ram]: 4 }, version }));
    expect((await call("GET", url)).json().values).toEqual({ [ram]: 32 });
  });

  it("🔴 of two first saves at the same moment, one is applied", async () => {
    const { url, ram } = await sheet();
    const answers = await Promise.all([
      call("PUT", url, { values: { [ram]: 8 }, version: null }),
      call("PUT", url, { values: { [ram]: 16 }, version: null }),
    ]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
  });

  it("🔴 of two saves of one version at the same moment, one is applied", async () => {
    const { url, ram, entryId } = await sheet();
    const { version } = (await call("PUT", url, { values: { [ram]: 8 } })).json();
    const codes = await bothAtOnce(
      `SELECT 1 FROM "entry_specs" WHERE entry_id = '${entryId}' FOR UPDATE`,
      [
        () => call("PUT", url, { values: { [ram]: 16 }, version }),
        () => call("PUT", url, { values: { [ram]: 32 }, version }),
      ],
    );
    expect(codes).toEqual([200, 409]);
  });
});
