import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import { parseCsv } from "../helpers/csv.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * Saved export column sets (M57 T57.7, #376).
 *
 * ## The case to read first is not on this surface
 *
 * The CRUD is ordinary. What the task exists to get right is D57.7 — **a preset
 * is not a permission** — and the only way to see whether that holds is to cite
 * one and watch the export gate treat it exactly as it treats a hand-typed
 * list. So the load-bearing case saves a preset naming a personal column, cites
 * it as an operator without the capability, and asserts the refusal is
 * **identical** to the one naming that column by hand produces: same status,
 * same error code, asserted as a comparison between two responses rather than
 * as two expectations that happen to agree.
 *
 * The failure it guards against is an ordering one. Resolve the preset AFTER
 * the personal-column gate and everything on this page still passes, the
 * feature still works, and a preset becomes a stored bypass — created once by
 * somebody who held the capability and cited forever by somebody who does not.
 *
 * ## The second theme: a private record whose existence is not confirmed
 *
 * Somebody else's preset must be indistinguishable from an id that never
 * existed. Asserted as a comparison too, for the same reason: a later change
 * that adds a reason to one of them has to fail here.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? "media/0.bin", body);
    return key ?? "media/0.bin";
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => {
    objects.delete(key);
  },
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runExport } = await import("../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { UTF8_BOM } = await import("../../src/lib/spreadsheet/csv-writer.js");
const { getExporter } = await import("../../src/services/export/registry.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

let roleSequence = 0;

/**
 * An admin holding EXACTLY these capabilities.
 *
 * `asAdmin` would pick a system role, and the least-privileged one granting
 * `users:manage` also holds `personal_data:export` — so every "without the
 * capability" assertion made through it would pass without the capability
 * being why, which is the failure mode a separable capability is most
 * vulnerable to.
 */
async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m57_preset_role_${process.pid}_${roleSequence}`;
  const role = await prisma.role.create({
    data: {
      key,
      name: key,
      level: 50,
      sortOrder: 500,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${key}@actors.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return {
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    id: user.id,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

type Operator = Awaited<ReturnType<typeof operator>>;

async function savePreset(who: Operator, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/export-presets/",
    headers: { cookie: who.cookie },
    payload: body,
  });
}

async function requestExport(who: Operator, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: { definitionKey: "people.customers", ...body },
  });
}

/** Run an accepted export and read back the file it produced. */
async function fileFor(who: Operator, jobId: string): Promise<string[]> {
  await runExport(jobId, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
  const text = (objects.get(job.objectKey!) ?? Buffer.alloc(0)).toString("utf8");
  return parseCsv(text.slice(UTF8_BOM.length))[0] ?? [];
}

async function customer(email: string) {
  return prisma.user.create({
    data: {
      email,
      role: "CUSTOMER",
      firstName: "Given",
      lastName: "Family",
      phone: `+39${Math.floor(Math.random() * 1e9)}`,
    },
  });
}

/** Impersonal columns of the customer exporter, in the definition's own order. */
const IMPERSONAL = ["createdAt", "status", "orderCount"];

/**
 * Drop a capability from an operator's role and forget what was cached.
 *
 * The realistic way a preset could become a stored bypass: it is PRIVATE, so
 * nobody else can cite it — the only person who can is the one who saved it,
 * after their own grants have narrowed.
 */
async function revokeCapability(who: Operator, capability: Capability): Promise<void> {
  await prisma.roleCapability.deleteMany({
    where: { capability, role: { assignments: { some: { userId: who.id } } } },
  });
  await invalidateUser(who.id);
}

describe("🔒 D57.7 — a preset is a shorthand, never a permission", () => {
  it("refuses a personal column cited through a preset EXACTLY as it refuses one named by hand (AC2)", async () => {
    // Saved while holding the capability, cited after losing it. A preset is
    // private, so this is the ONLY way a stored bypass could exist — and it is
    // the realistic one: grants narrow when somebody changes role.
    const who = await operator(["users:manage", "personal_data:export"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "With email",
      columnKeys: ["createdAt", "email"],
    });
    expect(saved.statusCode).toBe(201);
    const presetId = saved.json().preset.id as string;

    await revokeCapability(who, "personal_data:export");
    await customer("subject@example.test");

    const viaPreset = await requestExport(who, { presetId });
    const byHand = await requestExport(who, { columns: ["createdAt", "email"] });

    // A comparison, not two expectations that happen to agree: if a later
    // change gives one of these its own reason, this fails.
    expect(viaPreset.statusCode).toBe(byHand.statusCode);
    expect(viaPreset.json().error.code).toBe(byHand.json().error.code);
    expect(viaPreset.statusCode).toBe(403);

    // And nothing was written. A refused request must leave no job at all —
    // a QUEUED row would be a request that looks accepted from the job list.
    expect(await prisma.transferJob.count()).toBe(0);
  });

  it("still requires a reason from an operator who DOES hold the capability (AC3)", async () => {
    const who = await operator(["users:manage", "personal_data:export"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "With email",
      columnKeys: ["createdAt", "email"],
    });
    const presetId = saved.json().preset.id as string;

    // A preset is not a way to skip the reason a disclosure requires.
    const withoutReason = await requestExport(who, { presetId });
    expect(withoutReason.statusCode).toBe(400);

    const withReason = await requestExport(who, {
      presetId,
      reason: "quarterly reconciliation with the CRM",
    });
    expect(withReason.statusCode).toBe(202);
    const job = await prisma.transferJob.findUniqueOrThrow({
      where: { id: withReason.json().job.id },
    });
    expect(job.includesPersonal).toBe(true);
    expect(job.reason).toBe("quarterly reconciliation with the CRM");
  });

  it("never lets the personal column reach the FILE, however the request is dressed up", async () => {
    // The status comparison above is the shape of the guard; this is its
    // consequence. Under the ordering bug the refusal becomes "you must state
    // a reason" — so an operator who supplies one gets the export, and the
    // email column lands in the file. Asserted on the BYTES, because a status
    // code is a claim about a decision and this is the decision's effect.
    const who = await operator(["users:manage", "personal_data:export"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "With email",
      columnKeys: ["createdAt", "email"],
    });
    await revokeCapability(who, "personal_data:export");
    await customer("must-not-appear@example.test");

    const created = await requestExport(who, {
      presetId: saved.json().preset.id,
      reason: "a reason that must not buy the column",
    });
    expect(created.statusCode).toBe(403);

    // No job, so no file. Stated separately from the status: a 403 that still
    // queued a job would be a refusal in the response and an export in fact.
    expect(await prisma.transferJob.count()).toBe(0);
    expect([...objects.values()].map((buffer) => buffer.toString("utf8")).join("")).not.toContain(
      "must-not-appear@example.test",
    );
  });

  it("lets anybody SAVE a preset naming a personal column — saving is not taking", async () => {
    // The capability question belongs at citation, every time, because the
    // answer changes as an operator's grants change. Refusing the save would
    // also mean a preset's contents depend on who typed it, which is not a
    // property anybody could reason about later.
    const who = await operator(["users:manage"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Hopeful",
      columnKeys: ["createdAt", "email"],
    });
    expect(saved.statusCode).toBe(201);
    // And citing it is still refused — the save proved nothing about the run.
    expect((await requestExport(who, { presetId: saved.json().preset.id })).statusCode).toBe(403);
  });
});

describe("🔒 AC4 — somebody else's preset does not exist", () => {
  it("is 404 on read, edit, delete and citation, identically to an id that never was", async () => {
    const owner = await operator(["users:manage"]);
    const saved = await savePreset(owner, {
      exporterKey: "people.customers",
      name: "Mine",
      columnKeys: IMPERSONAL,
    });
    const id = saved.json().preset.id as string;
    const stranger = await operator(["users:manage"]);
    const cookie = stranger.cookie;
    const ghost = "prs_does_not_exist";

    const cases: [string, string][] = [
      ["GET", `/admin/export-presets/${id}`],
      ["DELETE", `/admin/export-presets/${id}`],
    ];
    for (const [method, url] of cases) {
      const real = await app.inject({ method: method as "GET", url, headers: { cookie } });
      const missing = await app.inject({
        method: method as "GET",
        url: url.replace(id, ghost),
        headers: { cookie },
      });
      expect(real.statusCode, `${method} ${url}`).toBe(404);
      // Byte-for-byte the same answer, so the surface cannot be used to ask
      // whether an id is one somebody else holds.
      expect(real.json().error.code).toBe(missing.json().error.code);
    }

    const edited = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${id}`,
      headers: { cookie },
      payload: { name: "Taken over" },
    });
    expect(edited.statusCode).toBe(404);

    const cited = await requestExport(stranger, { presetId: id });
    expect(cited.statusCode).toBe(404);

    // And the owner's row is untouched by any of it.
    const row = await prisma.exportColumnPreset.findUniqueOrThrow({ where: { id } });
    expect(row.name).toBe("Mine");
  });

  it("does not list another operator's presets", async () => {
    const owner = await operator(["users:manage"]);
    await savePreset(owner, {
      exporterKey: "people.customers",
      name: "Mine",
      columnKeys: IMPERSONAL,
    });
    const stranger = await operator(["users:manage"]);

    const listed = await app.inject({
      method: "GET",
      url: "/admin/export-presets/",
      headers: { cookie: stranger.cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().presets).toEqual([]);
    // The row exists — the emptiness is scoping, not an empty table.
    expect(await prisma.exportColumnPreset.count()).toBe(1);
  });

  it("is 404 for an exporter this operator may not run, like a key that does not exist", async () => {
    // The catalogue answers by omission, so this surface must too: a distinct
    // refusal here would confirm exactly what the catalogue withheld.
    const who = await operator(["media:manage"]);
    const forbidden = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Nope",
      columnKeys: IMPERSONAL,
    });
    const unknown = await savePreset(who, {
      exporterKey: "does.not.exist",
      name: "Nope",
      columnKeys: ["a"],
    });
    expect(forbidden.statusCode).toBe(404);
    expect(forbidden.json().error.code).toBe(unknown.json().error.code);
  });

  it("is 401 for a guest on every route", async () => {
    for (const [method, url] of [
      ["GET", "/admin/export-presets/"],
      ["POST", "/admin/export-presets/"],
      ["GET", "/admin/export-presets/x"],
      ["PATCH", "/admin/export-presets/x"],
      ["DELETE", "/admin/export-presets/x"],
    ] as const) {
      const res = await app.inject({ method, url, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe("citing a preset", () => {
  it("writes the columns in the EXPORTER's order, not the preset's (AC1)", async () => {
    const who = await operator(["users:manage"]);
    await customer("one@example.test");
    // Deliberately reversed. A file order that followed the preset would make
    // two exports of the same three columns produce different headers.
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Backwards",
      columnKeys: [...IMPERSONAL].reverse(),
    });
    const created = await requestExport(who, { presetId: saved.json().preset.id });
    expect(created.statusCode).toBe(202);

    const definition = getExporter("people.customers")!;
    const expected = definition.columns
      .filter((column) => IMPERSONAL.includes(column.key))
      .map((column) => column.label);
    expect(await fileFor(who, created.json().job.id)).toEqual(expected);
  });

  it("records the RESOLVED columns on the job, never the preset id (AC9, AC12)", async () => {
    const who = await operator(["users:manage"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: IMPERSONAL,
    });
    const presetId = saved.json().preset.id as string;
    const created = await requestExport(who, { presetId });
    const jobId = created.json().job.id as string;

    // Deleting the preset afterwards must leave the job explainable — the same
    // reasoning `filters` already carries for a dereferenced saved view.
    await app.inject({
      method: "DELETE",
      url: `/admin/export-presets/${presetId}`,
      headers: { cookie: who.cookie },
    });

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.columnKeys).toEqual(IMPERSONAL);
    expect(JSON.stringify(job)).not.toContain(presetId);
  });

  it("refuses `presetId` and `columns` together (AC6)", async () => {
    const who = await operator(["users:manage"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: IMPERSONAL,
    });
    const res = await requestExport(who, {
      presetId: saved.json().preset.id,
      columns: ["createdAt"],
    });
    // Two answers to one question. Merging them produces a file matching
    // neither, and picking one silently is worse than saying no.
    expect(res.statusCode).toBe(400);
    expect(await prisma.transferJob.count()).toBe(0);
  });

  it("refuses a preset belonging to another exporter, naming it (AC7)", async () => {
    const who = await operator(["users:manage", "content:manage"]);
    const saved = await savePreset(who, {
      exporterKey: "catalog.prices",
      name: "Prices",
      columnKeys: ["reference"],
    });
    expect(saved.statusCode).toBe(201);

    const res = await requestExport(who, { presetId: saved.json().preset.id });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("catalog.prices");
  });

  it("refuses a preset naming a column the exporter has since dropped, naming it (AC5)", async () => {
    // Written through the database, because the creation path refuses an
    // unknown key — which is the point: the stale case is a preset that was
    // VALID when it was saved and is not now.
    const who = await operator(["users:manage"]);
    const preset = await prisma.exportColumnPreset.create({
      data: {
        ownerId: who.id,
        exporterKey: "people.customers",
        name: "Stale",
        columnKeys: ["createdAt", "columnThatWasRemoved"],
      },
    });

    const res = await requestExport(who, { presetId: preset.id });
    // Refused, never narrowed to the columns that still exist: an operator
    // handed a file missing what they asked for will act on it.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("columnThatWasRemoved");
  });

  it("refuses a preset whose stored value is not a list of column keys", async () => {
    // `columnKeys` is a `Json` column, so a fixture, a migration or a hand-edit
    // could put anything in it. It must be a keyed refusal rather than an
    // unknown column called "undefined".
    const who = await operator(["users:manage"]);
    const preset = await prisma.exportColumnPreset.create({
      data: {
        ownerId: who.id,
        exporterKey: "people.customers",
        name: "Wrong shape",
        columnKeys: { not: "a list" },
      },
    });
    expect((await requestExport(who, { presetId: preset.id })).statusCode).toBe(400);
  });

  it("leaves an export that cites no preset exactly as it was (AC17 of T57.6, restated here)", async () => {
    const who = await operator(["users:manage"]);
    await customer("plain@example.test");
    const created = await requestExport(who, {});
    expect(created.statusCode).toBe(202);
    const job = await prisma.transferJob.findUniqueOrThrow({
      where: { id: created.json().job.id },
    });
    // The default is still "what this caller may take" — not an empty
    // selection, and not the personal columns.
    expect(job.includesPersonal).toBe(false);
    expect((job.columnKeys as string[]).length).toBeGreaterThan(1);
  });
});

describe("saving, editing and naming", () => {
  it("refuses an empty column list at CREATION (AC8)", async () => {
    const who = await operator(["users:manage"]);
    // Refused by the schema before the handler: an empty file is not a smaller
    // export, and a preset that can only ever be refused is one an operator
    // has to discover by trying to use it.
    const res = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Nothing",
      columnKeys: [],
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.exportColumnPreset.count()).toBe(0);
  });

  it("refuses a column this exporter does not have, naming it", async () => {
    // `catalog.prices`, deliberately: it declares no `dynamicColumns`, so its
    // whole column set is knowable at save time and a typo can be refused
    // here rather than at the first run.
    const who = await operator(["content:manage"]);
    const res = await savePreset(who, {
      exporterKey: "catalog.prices",
      name: "Typo",
      columnKeys: ["reference", "amount_minr"],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("amount_minr");
  });

  it("does NOT refuse an unknown column on an exporter whose columns depend on the filters", async () => {
    // `people.customers` grows one column per profile question, which is not
    // knowable until a run. So the check moves to citation rather than
    // guessing here — and this case pins that the two exporters are treated
    // differently on purpose, because the asymmetry looks like a hole.
    const who = await operator(["users:manage"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Maybe dynamic",
      columnKeys: ["createdAt", "profile_something"],
    });
    expect(saved.statusCode).toBe(201);
    // And citing it is refused, naming the column — AC5's refusal, reached by
    // the other road.
    const cited = await requestExport(who, { presetId: saved.json().preset.id });
    expect(cited.statusCode).toBe(400);
    expect(cited.json().error.message).toContain("profile_something");
  });

  it("refuses the same name twice for one exporter, and allows it elsewhere", async () => {
    const who = await operator(["users:manage", "content:manage"]);
    const first = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: IMPERSONAL,
    });
    expect(first.statusCode).toBe(201);

    const duplicate = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: ["createdAt"],
    });
    expect(duplicate.statusCode).toBe(409);

    // The same name under a DIFFERENT exporter is a different preset.
    const elsewhere = await savePreset(who, {
      exporterKey: "catalog.prices",
      name: "Weekly",
      columnKeys: ["reference"],
    });
    expect(elsewhere.statusCode).toBe(201);

    // And another operator may have a "Weekly" of their own.
    const other = await operator(["users:manage"]);
    const theirs = await savePreset(other, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: IMPERSONAL,
    });
    expect(theirs.statusCode).toBe(201);
  });

  it("renames and re-columns, and lists only this exporter's when asked", async () => {
    const who = await operator(["users:manage", "content:manage"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: IMPERSONAL,
    });
    const id = saved.json().preset.id as string;
    await savePreset(who, {
      exporterKey: "catalog.prices",
      name: "Prices",
      columnKeys: ["reference"],
    });

    const patched = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${id}`,
      headers: { cookie: who.cookie },
      payload: { name: "Monthly", columnKeys: ["createdAt"] },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().preset.name).toBe("Monthly");
    expect(patched.json().preset.columnKeys).toEqual(["createdAt"]);

    const filtered = await app.inject({
      method: "GET",
      url: "/admin/export-presets/?exporterKey=people.customers",
      headers: { cookie: who.cookie },
    });
    expect(filtered.json().presets.map((p: { name: string }) => p.name)).toEqual(["Monthly"]);

    const all = await app.inject({
      method: "GET",
      url: "/admin/export-presets/",
      headers: { cookie: who.cookie },
    });
    expect(all.json().presets).toHaveLength(2);
  });

  it("refuses a blank name rather than storing an empty string", async () => {
    const who = await operator(["users:manage"]);
    const res = await savePreset(who, {
      exporterKey: "people.customers",
      name: "   ",
      columnKeys: IMPERSONAL,
    });
    expect(res.statusCode).toBe(400);
  });

  it("refuses a PATCH that changes nothing", async () => {
    const who = await operator(["users:manage"]);
    const saved = await savePreset(who, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: IMPERSONAL,
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/export-presets/${saved.json().preset.id}`,
      headers: { cookie: who.cookie },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("🔒 AC10, AC12 — it is the operator's own personal data", () => {
  it("appears in that operator's own export bundle, beside their saved views", async () => {
    const who = await operator(["users:manage"]);
    await savePreset(who, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: IMPERSONAL,
    });

    const bundle = await buildExportBundle(who.id);
    const workspace = bundle.sections.adminWorkspace as {
      exportColumnPresets: { name: string; columnKeys: unknown }[];
    };
    expect(workspace.exportColumnPresets).toHaveLength(1);
    expect(workspace.exportColumnPresets[0]!.name).toBe("Weekly");
    expect(workspace.exportColumnPresets[0]!.columnKeys).toEqual(IMPERSONAL);
  });

  it("goes when its owner does (AC12)", async () => {
    const who = await operator(["users:manage"]);
    await savePreset(who, {
      exporterKey: "people.customers",
      name: "Weekly",
      columnKeys: IMPERSONAL,
    });
    expect(await prisma.exportColumnPreset.count()).toBe(1);

    // The cascade, asserted rather than assumed: it is the whole of this
    // model's erasure story, and `personal-data.ts` says `erase: "delete"` on
    // the strength of it.
    await prisma.user.delete({ where: { id: who.id } });
    expect(await prisma.exportColumnPreset.count()).toBe(0);
  });
});
