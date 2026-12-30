import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { GrantableCapability } from "../../helpers/actors.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asGuest, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { MOVEMENT_KINDS } = await import("../../../src/services/inventory/movement-kinds.js");
const { SERIAL_VERIFICATION_ENABLED_KEY } =
  await import("../../../src/services/inventory/verification.js");
const { stockLocations, stockReasons } =
  await import("../../../src/services/inventory/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");

/**
 * The stock vocabulary an operator manages, and the piece they look up
 * (M38 T38.3a, T38.2b).
 *
 * The distinction the whole surface exists to hold is that KINDS are code and
 * REASONS are data: "damaged" and "lost" must be distinguishable without a
 * deploy, and a seventh kind must not be inventable, because an unbounded kind
 * vocabulary makes "how much did we write off this quarter" unanswerable.
 */

// Letter-first: a reason key must match /^[a-z][a-z0-9_]*$/, and a bare
// base-36 fragment starts with a digit about a third of the time.
const uid = () => `k${Math.random().toString(36).slice(2, 10)}`;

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

/** An operator holding exactly the capability the inventory permissions expand from. */
const operator = () => asAdminWithCapability(app, ["settings:manage", "inventory_cost:manage"]);

const req = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  cookie?: string,
  payload?: unknown,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

const get = (url: string, cookie?: string) => req("GET", url, cookie);

async function reason(
  cookie: string,
  body: Partial<{
    kind: string;
    key: string;
    name: string;
    sortOrder: number;
    isActive: boolean;
  }> = {},
) {
  const res = await req("POST", "/admin/inventory/reasons", cookie, {
    kind: "written_off",
    key: `water_damage_${uid()}`,
    name: "Water damage",
    ...body,
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  return res.json().reason as { id: string; key: string; kind: string };
}

/** A physical piece, built directly — `receiveItem` needs a ledger location and a currency. */
async function piece(
  opts: { serial: string; organizationId?: string; cost?: number } = { serial: "SN-1" },
) {
  const organizationId = opts.organizationId ?? ROOT_ORGANIZATION_ID;
  const unit = await prisma.productUnit.create({
    data: {
      organizationId,
      translationGroupId: `grp-${uid()}`,
      unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
        .id,
    },
  });
  return prisma.inventoryItem.create({
    data: {
      productUnitId: unit.id,
      organizationId,
      serial: opts.serial,
      acquiredAt: new Date("2025-06-01T00:00:00.000Z"),
      acquisitionCostMinor: opts.cost ?? 12_345,
      condition: "unworn",
      note: "bought at auction",
    },
  });
}

describe("GET /admin/inventory/kinds — the six that are code", () => {
  it("S1 200 — each kind carries its key, its sign and what it means", async () => {
    const admin = await operator();
    const res = await get("/admin/inventory/kinds", admin.cookie);
    expect(res.statusCode).toBe(200);
    const kinds = res.json().kinds as { key: string; sign: string; meaning: string }[];
    expect(kinds).toHaveLength(MOVEMENT_KINDS.length);
    for (const kind of kinds) {
      expect(Object.keys(kind).sort()).toEqual([
        "key",
        "label",
        "labelKey",
        "meaning",
        "meaningKey",
        "sign",
      ]);
      expect(kind.meaning.length).toBeGreaterThan(20);
    }
  });

  it("#212: the kinds and the shipped reasons are in the reader's language, a renamed one in its own", async () => {
    const admin = await operator();
    const read = async (url: string) =>
      (await req("GET", url, admin.cookie, undefined, { "accept-language": "fa" })).json();
    const { kinds } = await read("/admin/inventory/kinds");
    for (const kind of kinds) {
      expect(kind.meaning, kind.key).toMatch(/[\u0600-\u06FF]/);
      expect(kind.label, kind.key).toMatch(/[\u0600-\u06FF]/);
    }
    expect(kinds[1]).toMatchObject({
      key: "sold_out",
      label: "فروش",
      labelKey: "inventory.movement_kind.sold_out.label",
    });

    await syncReference(stockReasons);
    const lost = await prisma.stockReason.findUniqueOrThrow({ where: { key: "lost" } });
    const renamed = await req("PATCH", `/admin/inventory/reasons/${lost.id}`, admin.cookie, {
      name: "Gone",
    });
    expect(renamed.json().reason).toMatchObject({ name: "Gone", label: "Gone", labelKey: null });
    const { reasons } = await read("/admin/inventory/reasons");
    const byKey = (key: string) => reasons.find((r: { key: string }) => r.key === key);
    expect(byKey("lost")).toMatchObject({ name: "Gone", label: "Gone", labelKey: null });
    // The stored name is untouched: a form sends that one back.
    expect(byKey("stolen")).toMatchObject({
      name: "Stolen",
      label: "دزدیده‌شده",
      labelKey: "inventory.reason_label.stolen",
    });
  });

  it("S2 200 — adjustment is the ONLY kind that may go either way", async () => {
    // Asserted as a property rather than as a count: the count is wrong the day
    // a seventh kind is added on purpose, and the property is not. A kind whose
    // quantity may contradict its name is how a ledger becomes a second set of
    // books.
    const admin = await operator();
    const kinds = (await get("/admin/inventory/kinds", admin.cookie)).json().kinds as {
      key: string;
      sign: string;
    }[];
    for (const kind of kinds) expect(["in", "out", "either"]).toContain(kind.sign);
    expect(kinds.filter((kind) => kind.sign === "either").map((kind) => kind.key)).toEqual([
      "adjustment",
    ]);
  });

  it("S3 200 — every seeded reason is filed under one of these keys", async () => {
    // The only place the two halves of the vocabulary are compared to each
    // other. Nothing else would fail loudly if a kind were renamed and the rows
    // filed under the old spelling stayed behind.
    const admin = await operator();
    const keys = (
      (await get("/admin/inventory/kinds", admin.cookie)).json().kinds as {
        key: string;
      }[]
    ).map((kind) => kind.key);
    const reasons = (
      await get("/admin/inventory/reasons?includeInactive=true", admin.cookie)
    ).json().reasons as { kind: string; key: string }[];
    expect(reasons.length).toBeGreaterThan(0);
    for (const row of reasons) {
      expect(keys, `reason ${row.key} is filed under ${row.kind}`).toContain(row.kind);
    }
  });

  it("S4 200 — nothing about a kind depends on the instance", async () => {
    const admin = await operator();
    const first = await get("/admin/inventory/kinds", admin.cookie);
    await reason(admin.cookie!);
    const second = await get("/admin/inventory/kinds", admin.cookie);
    expect(second.body).toBe(first.body);
  });

  it("S5 404 🔒 — there is no way to add a seventh, because no handler exists", async () => {
    // The acceptance criterion is about routes that are NOT there, and it cannot
    // be asserted by calling this endpoint. A route that exists and refuses is
    // one permission change from existing and accepting; a route that does not
    // exist needs somebody to write it.
    const admin = await operator();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      for (const url of ["/admin/inventory/kinds", "/admin/inventory/kinds/stock_in"]) {
        const res = await req(method, url, admin.cookie, {
          key: "invented",
          sign: "in",
          meaning: "x",
        });
        expect(res.statusCode, `${method} ${url}`).toBe(404);
      }
    }
  });

  it("S6 403 then 401 — the capability, then the session", async () => {
    const withoutIt = await asAdminWithout(app, "settings:manage");
    const customer = await asUser(app);
    expectError(await get("/admin/inventory/kinds", withoutIt.cookie), 403, "FORBIDDEN");
    expect((await get("/admin/inventory/kinds", customer.cookie)).statusCode).toBe(403);
    expectError(await get("/admin/inventory/kinds", asGuest().cookie), 401, "UNAUTHORIZED");
  });
});

describe("GET /admin/inventory/reasons — the vocabulary an operator manages", () => {
  it("S1 200 — the seeded vocabulary, with everything a picker needs", async () => {
    const admin = await operator();
    const res = await get("/admin/inventory/reasons", admin.cookie);
    expect(res.statusCode).toBe(200);
    const reasons = res.json().reasons as Record<string, unknown>[];
    expect(reasons.length).toBeGreaterThan(0);
    expect(Object.keys(reasons[0]!).sort()).toEqual([
      "id",
      "isActive",
      "isSystem",
      "key",
      "kind",
      "label",
      "labelKey",
      "name",
      "sortOrder",
    ]);
  });

  it("S2 200 — a deactivated reason leaves the picker and stays readable", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!);
    await req("PATCH", `/admin/inventory/reasons/${made.id}`, admin.cookie, { isActive: false });

    const active = (await get("/admin/inventory/reasons", admin.cookie)).json().reasons as {
      id: string;
    }[];
    expect(active.map((row) => row.id)).not.toContain(made.id);
    const all = (await get("/admin/inventory/reasons?includeInactive=true", admin.cookie)).json()
      .reasons as { id: string }[];
    expect(all.map((row) => row.id)).toContain(made.id);
  });

  it("S3 200 — filtered to one kind, and every row confirms it", async () => {
    const admin = await operator();
    await reason(admin.cookie!, { kind: "written_off" });
    const res = await get("/admin/inventory/reasons?kind=written_off", admin.cookie);
    const reasons = res.json().reasons as { kind: string }[];
    expect(reasons.length).toBeGreaterThan(0);
    for (const row of reasons) expect(row.kind).toBe("written_off");
  });

  it("S4 200 — a filter naming a kind nobody declared is an empty list, not an error", async () => {
    // The other half of the rule the create enforces: a filter NARROWS what the
    // caller may already see, so an unknown value narrowing to nothing is right
    // — while a WRITE naming an undeclared kind would put a row in the table no
    // report could group.
    const admin = await operator();
    const res = await get("/admin/inventory/reasons?kind=invented", admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().reasons).toEqual([]);
  });

  it("S5 200 — grouped by kind, ordered inside a kind by sortOrder", async () => {
    const admin = await operator();
    const prefix = uid();
    for (const [n, sortOrder] of [2, 0, 1].entries()) {
      await reason(admin.cookie!, {
        kind: "written_off",
        key: `${prefix}_r${n}`,
        name: `R${n}`,
        sortOrder,
      });
    }
    const mine = (
      (await get("/admin/inventory/reasons?kind=written_off", admin.cookie)).json().reasons as {
        key: string;
        sortOrder: number;
      }[]
    ).filter((row) => row.key.startsWith(prefix));
    expect(mine.map((row) => row.sortOrder)).toEqual([0, 1, 2]);
  });

  it("S6 400 — the querystring is closed", async () => {
    const admin = await operator();
    expectValidationError(await get("/admin/inventory/reasons?nope=1", admin.cookie), "nope");
    expectValidationError(
      await get(`/admin/inventory/reasons?kind=${"x".repeat(33)}`, admin.cookie),
      "kind",
    );
  });

  it("S7 403 then 401 — the capability, then the session", async () => {
    const withoutIt = await asAdminWithout(app, "settings:manage");
    const customer = await asUser(app);
    expectError(await get("/admin/inventory/reasons", withoutIt.cookie), 403, "FORBIDDEN");
    expect((await get("/admin/inventory/reasons", customer.cookie)).statusCode).toBe(403);
    expectError(await get("/admin/inventory/reasons", asGuest().cookie), 401, "UNAUTHORIZED");
  });

  it("S8 200 — the declared fields only", async () => {
    const admin = await operator();
    const res = await get("/admin/inventory/reasons", admin.cookie);
    expectNoPii(res.json());
    expect(res.body).not.toContain("createdAt");
    expect(res.body).not.toContain(admin.email);
  });
});

describe("POST /admin/inventory/reasons — water damage without a deploy", () => {
  it("S1 201 — an operator reason, active and theirs", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `flood_${uid()}` });
    await expectPersisted(
      "stockReason",
      { id: made.id },
      {
        kind: "written_off",
        name: "Water damage",
        isSystem: false,
        isActive: true,
        sortOrder: 0,
      },
    );
  });

  it("S2 422 — a kind no MOVEMENT_KINDS entry declares", async () => {
    const admin = await operator();
    const before = await prisma.stockReason.count();
    const res = await req("POST", "/admin/inventory/reasons", admin.cookie, {
      kind: "invented",
      key: `x_${uid()}`,
      name: "X",
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toEqual(["kind"]);
    expect(await prisma.stockReason.count()).toBe(before);
  });

  it("S3 422 — a key is a machine key, not a label", async () => {
    const admin = await operator();
    for (const key of ["Water-Damage", "1st_try", "water damage", "_leading"]) {
      const res = await req("POST", "/admin/inventory/reasons", admin.cookie, {
        kind: "written_off",
        key,
        name: "X",
      });
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(Object.keys(envelope.details?.fields ?? {}), `key: ${key}`).toEqual(["key"]);
    }
  });

  it("S4 409 — the key is unique across the vocabulary, not within a kind", async () => {
    // `damaged` under two kinds would be two meanings sharing one word in every
    // export that groups by reason.
    const admin = await operator();
    const key = `shared_${uid()}`;
    await reason(admin.cookie!, { kind: "written_off", key });
    const clash = await req("POST", "/admin/inventory/reasons", admin.cookie, {
      kind: "adjustment",
      key,
      name: "Same word, other kind",
    });
    expectError(clash, 409, "CONFLICT");
  });

  it("S5 201 — a reason may be created already retired, for an import", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, {
      key: `historic_${uid()}`,
      isActive: false,
      sortOrder: 5,
    });
    await expectPersisted("stockReason", { id: made.id }, { isActive: false, sortOrder: 5 });
  });

  it("S6 400 — the body shape is refused before any of the rules", async () => {
    const admin = await operator();
    expectValidationError(await req("POST", "/admin/inventory/reasons", admin.cookie, {}), "kind");
    expectValidationError(
      await req("POST", "/admin/inventory/reasons", admin.cookie, {
        kind: "written_off",
        key: `n_${uid()}`,
        name: "x".repeat(121),
      }),
      "name",
    );
    expectValidationError(
      await req("POST", "/admin/inventory/reasons", admin.cookie, {
        kind: "written_off",
        key: `n_${uid()}`,
        name: "N",
        nope: 1,
      }),
      "nope",
    );
    // 🔴 `isSystem` is guarded twice: the schema refuses the field, and the
    // service hard-codes false. Breaking either alone leaves this green, so the
    // sabotage that proves it has to ADD `isSystem` to the body schema.
    expectValidationError(
      await req("POST", "/admin/inventory/reasons", admin.cookie, {
        kind: "written_off",
        key: `n_${uid()}`,
        name: "N",
        isSystem: true,
      }),
      "isSystem",
    );
  });

  it("S7 201 — the write reaches the picker", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { kind: "written_off", key: `picker_${uid()}` });
    const listed = (await get("/admin/inventory/reasons?kind=written_off", admin.cookie)).json()
      .reasons as { id: string }[];
    expect(listed.map((row) => row.id)).toContain(made.id);
  });

  it("S8 201 — audited with the actor, the key and the kind", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `audited_${uid()}` });
    const rows = await prisma.auditLog.findMany({ where: { targetId: made.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actorId).toBe(admin.id);
    expect(rows[0]!.metadata).toEqual({ key: made.key, kind: "written_off" });
  });

  it("S9 403 then 401 🔴 — settings:manage is the only capability that reaches this (#1033)", async () => {
    // The route asks for `inventory.config` and its comment contrasts that with
    // `settings.manage`. Expanding every capability in the catalogue finds
    // exactly one that reaches `inventory.config`, and it is `settings:manage` —
    // so the separation the comment describes does not exist. This asserts what
    // is true rather than what AC6 asks for. #1033.
    const withIt = await operator();
    expect(
      (
        await req("POST", "/admin/inventory/reasons", withIt.cookie, {
          kind: "written_off",
          key: `granted_${uid()}`,
          name: "Granted",
        })
      ).statusCode,
    ).toBe(201);

    const withoutIt = await asAdminWithout(app, "settings:manage");
    const customer = await asUser(app);
    const body = { kind: "written_off", key: `refused_${uid()}`, name: "Refused" };
    expectError(
      await req("POST", "/admin/inventory/reasons", withoutIt.cookie, body),
      403,
      "FORBIDDEN",
    );
    expect((await req("POST", "/admin/inventory/reasons", customer.cookie, body)).statusCode).toBe(
      403,
    );
    const guest = expectError(
      await req("POST", "/admin/inventory/reasons", undefined, { nonsense: true }),
      401,
      "UNAUTHORIZED",
    );
    expect(guest.details?.fields).toBeUndefined();
  });

  it("S10 201 — the created body carries no credential field and no full address", async () => {
    const admin = await operator();
    const res = await req("POST", "/admin/inventory/reasons", admin.cookie, {
      kind: "written_off",
      key: `clean_${uid()}`,
      name: "Clean",
    });
    expectNoPii(res.json());
    expect(res.body).not.toContain(admin.email);
  });
});

describe("PATCH /admin/inventory/reasons/{id} — the wording, the order and the picker", () => {
  it("S1 200 — renaming leaves everything else alone", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `rename_${uid()}` });
    const res = await req("PATCH", `/admin/inventory/reasons/${made.id}`, admin.cookie, {
      name: "Flood damage",
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "stockReason",
      { id: made.id },
      {
        name: "Flood damage",
        kind: made.kind,
        key: made.key,
        isSystem: false,
        isActive: true,
      },
    );
  });

  it("S2 400 — the kind and the key are refused by the SCHEMA, before the service", async () => {
    // Both are also refused by `updateStockReasonForAdmin` with a 409, and that
    // branch is unreachable from the API: the schema does not declare either
    // field, so `additionalProperties: false` answers first. The 409s are for an
    // internal caller. A test asserting 409 here would assert something the
    // endpoint cannot do.
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `immutable_${uid()}` });
    expectValidationError(
      await req("PATCH", `/admin/inventory/reasons/${made.id}`, admin.cookie, {
        kind: "adjustment",
      }),
      "kind",
    );
    expectValidationError(
      await req("PATCH", `/admin/inventory/reasons/${made.id}`, admin.cookie, { key: "other" }),
      "key",
    );
    await expectPersisted("stockReason", { id: made.id }, { kind: made.kind, key: made.key });
  });

  it("S3 200 — deactivation takes it out of the picker and leaves it readable", async () => {
    // Reading the row back would be green against an implementation that DELETED
    // it, which is exactly what AC4 exists to prevent. So this reads both
    // listings instead.
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `cycle_${uid()}` });
    await req("PATCH", `/admin/inventory/reasons/${made.id}`, admin.cookie, { isActive: false });
    const hidden = (await get("/admin/inventory/reasons", admin.cookie)).json().reasons as {
      id: string;
    }[];
    expect(hidden.map((row) => row.id)).not.toContain(made.id);
    const visible = (
      await get("/admin/inventory/reasons?includeInactive=true", admin.cookie)
    ).json().reasons as { id: string }[];
    expect(visible.map((row) => row.id)).toContain(made.id);

    await req("PATCH", `/admin/inventory/reasons/${made.id}`, admin.cookie, { isActive: true });
    const back = (await get("/admin/inventory/reasons", admin.cookie)).json().reasons as {
      id: string;
    }[];
    expect(back.map((row) => row.id)).toContain(made.id);
  });

  it("S4 200 — a SYSTEM reason may be renamed, because the wording is the operator's", async () => {
    const admin = await operator();
    const system = await prisma.stockReason.findFirstOrThrow({ where: { isSystem: true } });
    const res = await req("PATCH", `/admin/inventory/reasons/${system.id}`, admin.cookie, {
      name: "Sold to a customer",
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted("stockReason", { id: system.id }, { name: "Sold to a customer" });
  });

  it("S5 409 — and never switched off, because checkout names it in code", async () => {
    // The pair with S4. Either alone is satisfied by an implementation that got
    // the other backwards, and refusing ALL writes to a system reason is the
    // likelier mistake — it leaves an operator unable to fix a typo.
    const admin = await operator();
    const system = await prisma.stockReason.findFirstOrThrow({ where: { isSystem: true } });
    expectError(
      await req("PATCH", `/admin/inventory/reasons/${system.id}`, admin.cookie, {
        isActive: false,
      }),
      409,
      "CONFLICT",
    );
    await expectPersisted("stockReason", { id: system.id }, { isActive: true });
  });

  it("S6 200 — reordering moves it within its kind", async () => {
    const admin = await operator();
    const prefix = uid();
    const first = await reason(admin.cookie!, { key: `${prefix}_a`, sortOrder: 0 });
    const second = await reason(admin.cookie!, { key: `${prefix}_b`, sortOrder: 1 });
    await req("PATCH", `/admin/inventory/reasons/${first.id}`, admin.cookie, { sortOrder: 9 });
    const mine = (
      (await get("/admin/inventory/reasons?kind=written_off", admin.cookie)).json().reasons as {
        id: string;
        key: string;
      }[]
    ).filter((row) => row.key.startsWith(prefix));
    expect(mine.map((row) => row.id)).toEqual([second.id, first.id]);
  });

  it("S7 400 — an empty patch, an unknown key, and the bounds", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `bounds_${uid()}` });
    const path = `/admin/inventory/reasons/${made.id}`;
    expectValidationError(await req("PATCH", path, admin.cookie, {}), "_");
    expectValidationError(await req("PATCH", path, admin.cookie, { nope: 1 }), "nope");
    expectValidationError(
      await req("PATCH", path, admin.cookie, { name: "x".repeat(121) }),
      "name",
    );
    expectValidationError(await req("PATCH", path, admin.cookie, { sortOrder: -1 }), "sortOrder");
  });

  it("S8 404 — an id that never existed", async () => {
    const admin = await operator();
    expectError(
      await req("PATCH", "/admin/inventory/reasons/nope", admin.cookie, { name: "X" }),
      404,
      "NOT_FOUND",
    );
  });

  it("S9 200 — audited with the actor and the key", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `patched_${uid()}` });
    await req("PATCH", `/admin/inventory/reasons/${made.id}`, admin.cookie, { name: "Renamed" });
    const rows = await prisma.auditLog.findMany({
      where: { targetId: made.id },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(2);
    expect(rows[1]!.actorId).toBe(admin.id);
    expect(rows[1]!.metadata).toEqual({ key: made.key });
  });

  it("S10 403 then 401 — and the 401 lands before the body is looked at", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `guarded_${uid()}` });
    const path = `/admin/inventory/reasons/${made.id}`;
    const withoutIt = await asAdminWithout(app, "settings:manage");
    expectError(await req("PATCH", path, withoutIt.cookie, { name: "X" }), 403, "FORBIDDEN");
    const guest = expectError(
      await req("PATCH", path, undefined, { nonsense: true }),
      401,
      "UNAUTHORIZED",
    );
    expect(guest.details?.fields).toBeUndefined();
    await expectPersisted("stockReason", { id: made.id }, { name: "Water damage" });
  });
});

describe("DELETE /admin/inventory/reasons/{id} — retire, or refuse and say why", () => {
  /** A movement citing a reason, written directly: the ledger needs a location and a unit. */
  async function movementCiting(reasonId: string): Promise<void> {
    const item = await piece({ serial: `SN-MV-${uid()}` });
    await prisma.stockMovement.create({
      data: {
        // No `organizationId` of its own: a movement belongs to the organisation
        // its unit does, by construction (D38.3), and a second column that could
        // disagree with its parent is the failure `scoped-tables.ts` prevents.
        productUnitId: item.productUnitId,
        inventoryItemId: item.id,
        stockLocationId: (
          await prisma.stockLocation.findFirstOrThrow({
            where: { organizationId: ROOT_ORGANIZATION_ID, isDefault: true },
          })
        ).id,
        kind: "written_off",
        reasonId,
        quantity: -1,
      },
    });
  }

  it("S1 204 — an unused operator reason goes", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `unused_${uid()}` });
    const res = await req("DELETE", `/admin/inventory/reasons/${made.id}`, admin.cookie);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await expectGone("stockReason", { id: made.id });
  });

  it("S2 409 — a reason a movement cites survives, with a keyed refusal", async () => {
    // Deleting it would leave the movement saying "stock left, for a reason
    // nobody recorded", which is the state the ledger exists to make impossible.
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `used_${uid()}` });
    await movementCiting(made.id);
    expectError(
      await req("DELETE", `/admin/inventory/reasons/${made.id}`, admin.cookie),
      409,
      "CONFLICT",
    );
    await expectPersisted("stockReason", { id: made.id }, {});
  });

  it("S3 200 — and deactivation is the way forward, with the movement still explained", async () => {
    // The refusal above is only defensible because this works. A refusal that
    // leaves no way forward is a bug report waiting to happen.
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `retired_${uid()}` });
    await movementCiting(made.id);
    const res = await req("PATCH", `/admin/inventory/reasons/${made.id}`, admin.cookie, {
      isActive: false,
    });
    expect(res.statusCode).toBe(200);

    const picker = (await get("/admin/inventory/reasons", admin.cookie)).json().reasons as {
      id: string;
    }[];
    expect(picker.map((row) => row.id)).not.toContain(made.id);
    const movement = await prisma.stockMovement.findFirstOrThrow({
      where: { reasonId: made.id },
      select: { reason: { select: { key: true, isActive: true } } },
    });
    expect(movement.reason).toEqual({ key: made.key, isActive: false });
  });

  it("S4 409 — a SYSTEM reason with no movements at all is still refused", async () => {
    // `isSystem` is tested BEFORE the usage count, and a fresh instance where
    // nothing has been sold is exactly where the other order would lose one.
    const admin = await operator();
    const system = await prisma.stockReason.findFirstOrThrow({ where: { isSystem: true } });
    expect(await prisma.stockMovement.count({ where: { reasonId: system.id } })).toBe(0);
    expectError(
      await req("DELETE", `/admin/inventory/reasons/${system.id}`, admin.cookie),
      409,
      "CONFLICT",
    );
    await expectPersisted("stockReason", { id: system.id }, {});
  });

  it("S5 204 then 404 — a second delete has no row to act on", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `twice_${uid()}` });
    const path = `/admin/inventory/reasons/${made.id}`;
    expect((await req("DELETE", path, admin.cookie)).statusCode).toBe(204);
    expectError(await req("DELETE", path, admin.cookie), 404, "NOT_FOUND");
  });

  it("S6 404 — an id that never existed", async () => {
    const admin = await operator();
    expectError(
      await req("DELETE", "/admin/inventory/reasons/nope", admin.cookie),
      404,
      "NOT_FOUND",
    );
  });

  it("S7 204 — audited with the actor", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `audited_del_${uid()}` });
    await req("DELETE", `/admin/inventory/reasons/${made.id}`, admin.cookie);
    const rows = await prisma.auditLog.findMany({
      where: { targetId: made.id },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(2);
    expect(rows[1]!.actorId).toBe(admin.id);
    expect(rows[1]!.metadata).toEqual({ deleted: true });
  });

  it("S8 403 then 401 — and the row is still there afterwards", async () => {
    const admin = await operator();
    const made = await reason(admin.cookie!, { key: `guarded_del_${uid()}` });
    const path = `/admin/inventory/reasons/${made.id}`;
    const withoutIt = await asAdminWithout(app, "settings:manage");
    const customer = await asUser(app);
    expectError(await req("DELETE", path, withoutIt.cookie), 403, "FORBIDDEN");
    expect((await req("DELETE", path, customer.cookie)).statusCode).toBe(403);
    expectError(await req("DELETE", path, asGuest().cookie), 401, "UNAUTHORIZED");
    await expectPersisted("stockReason", { id: made.id }, {});
  });
});

describe("GET /admin/inventory/items/{serial} — everything about one piece", () => {
  it("S1 200 — the operator answer, provenance and all", async () => {
    const admin = await operator();
    await piece({ serial: "SN-LOOKUP" });
    const res = await get("/admin/inventory/items/SN-LOOKUP", admin.cookie);
    expect(res.statusCode).toBe(200);
    const item = res.json().item as Record<string, unknown>;
    expect(item.serial).toBe("SN-LOOKUP");
    expect(item.acquisitionCostMinor).toBe(12_345);
    expect(item.note).toBe("bought at auction");
    expect(item.condition).toBe("unworn");
  });

  it("S2 200 — a sold piece carries the orders it appears on", async () => {
    const admin = await operator();
    const item = await piece({ serial: "SN-SOLD" });
    const order = await prisma.order.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        orderNumber: `O-${uid()}`,
        email: "buyer@example.com",
        stateKey: "processing",
        currency: "EUR",
        paidAt: new Date(),
        subtotalCents: 1,
        totalCents: 1,
        netCents: 1,
        vatCents: 0,
        lines: {
          create: [
            {
              title: "A piece",
              quantity: 1,
              unitPriceCents: 1,
              netCents: 1,
              inventoryItemId: item.id,
            },
          ],
        },
      },
    });
    const res = await get("/admin/inventory/items/SN-SOLD", admin.cookie);
    const lines = res.json().item.orderLines as { order: { orderNumber: string } }[];
    expect(lines).toHaveLength(1);
    expect(lines[0]!.order.orderNumber).toBe(order.orderNumber);
  });

  it("S3 404 — a serial that does not exist; an operator may be told", async () => {
    const admin = await operator();
    expectError(await get("/admin/inventory/items/SN-NEVER", admin.cookie), 404, "NOT_FOUND");
  });

  it("S4 400 — a serial over the DECLARED bound is refused in the envelope (#1035)", async () => {
    // 🔴 This scenario used to assert 414, and the 414 was the defect: Fastify's
    // `maxParamLength` defaulted to 100 while `serialParamsSchema` declares 128,
    // so a serial between the two was refused during ROUTING — before the
    // schema, outside `setErrorHandler`, in Fastify's own body shape. The
    // declared bound was unreachable and the refusal was the one response in the
    // API a client written against the envelope could not parse. #876 set the
    // ceiling to `MAX_PATH_PARAM_LENGTH`; the schema is what answers now.
    const admin = await operator();
    expectValidationError(await get(`/admin/inventory/items/${"x".repeat(129)}`, admin.cookie));
  });

  it("S5 200 — public verification being switched off does not gate the operator lookup", async () => {
    // Two switches that look like one. An operator looking a piece up in the
    // back office is not verifying anything publicly, and an instance that never
    // turns public verification on would otherwise have no serial lookup at all.
    const admin = await operator();
    await piece({ serial: "SN-PRIVATE" });
    expect(
      await prisma.setting.findUnique({ where: { key: SERIAL_VERIFICATION_ENABLED_KEY } }),
      "the switch is off by default, and this is the state under test",
    ).toBeNull();
    expect((await get("/admin/inventory/items/SN-PRIVATE", admin.cookie)).statusCode).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/inventory/verify/SN-PRIVATE" })).statusCode,
    ).toBe(404);
  });

  it("S6 200 🔒 — the two endpoints are separate FUNCTIONS, not one with a flag", async () => {
    const admin = await operator();
    await piece({ serial: "SN-BOTH" });
    await prisma.setting.createMany({
      data: [
        {
          key: SERIAL_VERIFICATION_ENABLED_KEY,
          group: "commerce",
          label: "on",
          type: "BOOLEAN",
          value: true,
        },
        {
          key: "inventory_serial_verification_fields",
          group: "commerce",
          label: "fields",
          type: "TEXT",
          value: "state,condition,acquiredAt,productTitle,acquisitionCostMinor",
        },
      ],
    });
    const operatorAnswer = await get("/admin/inventory/items/SN-BOTH", admin.cookie);
    const publicAnswer = await app.inject({ method: "GET", url: "/inventory/verify/SN-BOTH" });

    expect(operatorAnswer.body).toContain("12345");
    expect(operatorAnswer.body).toContain("auction");
    // Every disclosable field is opted in, INCLUDING the one that is not
    // disclosable — and the public answer still carries neither the cost nor the
    // note, because the allow-list is in the code.
    expect(publicAnswer.statusCode).toBe(200);
    expect(publicAnswer.body).not.toContain("12345");
    expect(publicAnswer.body).not.toContain("auction");
  });

  it("S7 200 — each tenant is shown THEIR piece of a shared serial (#1032)", async () => {
    const admin = await operator();
    await piece({ serial: "SN-COLLIDE", cost: 1_000 });
    const org = await prisma.organization.create({
      data: { key: `acme-${uid()}`, name: "Acme" },
    });
    await syncReference(stockLocations);
    await piece({ serial: "SN-COLLIDE", organizationId: org.id, cost: 999_999 });

    // `@@unique([organizationId, serial])` makes the collision legitimate, and
    // `lookupSerialForAdmin` is `findFirst({ where: { serial } })` with no
    // organisation in it. The membership role carries the capability so the
    // request reaches the handler rather than stopping at the gate.
    const scopedRole = await prisma.role.create({
      data: {
        key: `inv_${uid()}`,
        name: "Inventory in Acme",
        level: 40,
        capabilities: {
          create: [{ capability: "settings:manage" }, { capability: "inventory_cost:manage" }],
        },
      },
    });
    await prisma.membership.create({
      data: {
        userId: admin.id,
        organizationId: org.id,
        roleId: scopedRole.id,
        status: "ACTIVE",
      },
    });

    const theirs = await req("GET", "/admin/inventory/items/SN-COLLIDE", admin.cookie, undefined, {
      "x-organization": org.key,
    });
    expect(theirs.statusCode).toBe(200);
    // THEIR piece, at THEIR cost. It used to be the root organisation's, with
    // the root organisation's acquisition cost — the field this feature goes to
    // some length to keep off the public endpoint whatever an operator
    // configures, handed to any tenant that asked. #1032.
    expect(theirs.json().item.acquisitionCostMinor).toBe(999_999);

    // And the root operator still gets the root piece, from the same serial.
    // Without this the assertion above is satisfied by a lookup that simply
    // returned the LAST row, which is the other way to be wrong here.
    const root = await req("GET", "/admin/inventory/items/SN-COLLIDE", admin.cookie);
    expect(root.statusCode).toBe(200);
    expect(root.json().item.acquisitionCostMinor).toBe(1_000);
  });

  it("S8 403 then 401 — the capability, then the session", async () => {
    await piece({ serial: "SN-GUARDED" });
    const withoutIt = await asAdminWithout(app, "settings:manage");
    const customer = await asUser(app);
    expectError(await get("/admin/inventory/items/SN-GUARDED", withoutIt.cookie), 403, "FORBIDDEN");
    expect((await get("/admin/inventory/items/SN-GUARDED", customer.cookie)).statusCode).toBe(403);
    expectError(
      await get("/admin/inventory/items/SN-GUARDED", asGuest().cookie),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S9 200 — no credential field and nobody's address", async () => {
    const admin = await operator();
    await piece({ serial: "SN-CLEAN-ADMIN" });
    const res = await get("/admin/inventory/items/SN-CLEAN-ADMIN", admin.cookie);
    expectNoPii(res.json());
    expect(res.body).not.toContain(admin.email);
  });
});

describe("GET /admin/inventory/items/{serial} — what a piece cost, and whose piece (F-073)", () => {
  // `orders:manage` expands to a READ of `inventory` and nothing about cost.
  const viewer = (extra: GrantableCapability[] = []) =>
    asAdminWithCapability(app, ["orders:manage", ...extra]);

  it("🔴 F-073 — leaves the acquisition cost out for a caller holding only inventory.view", async () => {
    const admin = await viewer();
    await piece({ serial: "SN-NOCOST", cost: 777_001 });
    const res = await get("/admin/inventory/items/SN-NOCOST", admin.cookie);
    expect(res.statusCode).toBe(200);
    const item = res.json().item as Record<string, unknown>;
    // Absent, not null: a null would say "it cost nothing" or "unknown".
    expect(item).not.toHaveProperty("acquisitionCostMinor");
    expect(item).not.toHaveProperty("acquisitionCurrencyCode");
    expect(res.body).not.toContain("777001");
    // The rest of the answer is whole.
    expect(item.serial).toBe("SN-NOCOST");
    expect(item.condition).toBe("unworn");
    expect(item.note).toBe("bought at auction");
    expect(item).toHaveProperty("orderLines");
  });

  it("F-073 — gives the cost to a caller who also holds inventory_cost.view", async () => {
    const admin = await viewer(["inventory_cost:manage"]);
    await piece({ serial: "SN-COST", cost: 777_002 });
    const res = await get("/admin/inventory/items/SN-COST", admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().item.acquisitionCostMinor).toBe(777_002);
    // 🔴 And in what (#348): a supplier's bill is not always in the shop's own.
    expect(res.json().item).toHaveProperty("acquisitionCurrencyCode", null);
    await prisma.inventoryItem.updateMany({
      where: { acquisitionCostMinor: 777_002 },
      // A cost has its currency, its base amount and its rate, or none of them.
      data: {
        acquisitionCurrencyCode: "USD",
        acquisitionCostBaseMinor: 700_000,
        acquisitionRateApplied: "0.9",
      },
    });
    const billed = await get("/admin/inventory/items/SN-COST", admin.cookie);
    expect(billed.json().item.acquisitionCurrencyCode).toBe("USD");
    expect(res.json().item.note).toBe("bought at auction");
  });

  it("🔴 F-073 — an all-organisations caller is shown the acting organisation's piece of a shared serial", async () => {
    const org = await prisma.organization.create({ data: { key: `acme-${uid()}`, name: "Acme" } });
    await syncReference(stockLocations);
    await piece({ serial: "SN-SHARED", cost: 1_111 });
    await piece({ serial: "SN-SHARED", organizationId: org.id, cost: 2_222 });
    const admin = await asAdminWithCapability(app, [
      "orders:manage@all_orgs",
      "inventory_cost:manage@all_orgs",
    ]);

    // Acting at the root: the root's piece, however many rows the reach covers.
    const root = await get("/admin/inventory/items/SN-SHARED", admin.cookie);
    expect(root.statusCode).toBe(200);
    expect(root.json().item.acquisitionCostMinor).toBe(1_111);

    // Acting in the other organisation: its piece, not the first one found.
    const inside = await asOperatorIn(app, org, [
      "orders:manage@all_orgs",
      "inventory_cost:manage@all_orgs",
    ]);
    const inOrg = await req("GET", "/admin/inventory/items/SN-SHARED", inside.cookie, undefined, {
      "x-organization": org.key,
    });
    expect(inOrg.statusCode).toBe(200);
    expect(inOrg.json().item.acquisitionCostMinor).toBe(2_222);
  });

  it("🔴 F-073 — asks which organisation is meant when several hold the serial and none is the acting one", async () => {
    const [a, b, c] = await Promise.all(
      ["a", "b", "c"].map((k) =>
        prisma.organization.create({ data: { key: `org-${k}-${uid()}`, name: k } }),
      ),
    );
    await syncReference(stockLocations);
    await piece({ serial: "SN-AMBIG", organizationId: a!.id, cost: 10 });
    await piece({ serial: "SN-AMBIG", organizationId: b!.id, cost: 20 });
    const actingInC = await asOperatorIn(app, c!, [
      "orders:manage@all_orgs",
      "inventory_cost:manage@all_orgs",
    ]);

    const res = await req("GET", "/admin/inventory/items/SN-AMBIG", actingInC.cookie, undefined, {
      "x-organization": c!.key,
    });
    expectError(res, 409, "CONFLICT");
    expect(res.json().error.message).toMatch(/organisation/i);
    // Nothing of either piece is in the refusal.
    expect(res.body).not.toContain("bought at auction");
    expect(res.body).not.toMatch(/"acquisitionCostMinor"/);

    // One holder only: not ambiguous, answered as before.
    const lone = await piece({ serial: "SN-LONE", organizationId: a!.id, cost: 30 });
    const ok = await req("GET", "/admin/inventory/items/SN-LONE", actingInC.cookie, undefined, {
      "x-organization": c!.key,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().item.id).toBe(lone.id);
    // The lookup read; it wrote nothing.
    expect(await prisma.inventoryItem.count({ where: { serial: "SN-AMBIG" } })).toBe(2);
  });
});

describe("GET /admin/inventory/items/{serial}/warranty — the registration on one piece (F-215)", () => {
  const url = (serial: string) => `/admin/inventory/items/${serial}/warranty`;

  /** A registration on `itemId`, with the order that proves the purchase. */
  async function register(itemId: string, organizationId = ROOT_ORGANIZATION_ID) {
    const order = await prisma.order.create({
      data: {
        organizationId,
        orderNumber: `O-${uid()}`,
        email: "owner@example.com",
        stateKey: "processing",
        currency: "EUR",
        paidAt: new Date("2025-07-01T00:00:00.000Z"),
        subtotalCents: 1,
        totalCents: 1,
        netCents: 1,
        vatCents: 0,
      },
    });
    return prisma.warrantyRegistration.create({
      data: {
        organizationId,
        inventoryItemId: itemId,
        orderId: order.id,
        email: "owner@example.com",
        startsAt: new Date("2025-07-01T00:00:00.000Z"),
        endsAt: new Date("2027-07-01T00:00:00.000Z"),
        months: 24,
      },
    });
  }

  it("🔴 F-215 S1 200 — the shop sees the registration, equal to the row", async () => {
    const admin = await operator();
    const item = await piece({ serial: "SN-WARRANTY" });
    const row = await register(item.id);
    const res = await get(url("SN-WARRANTY"), admin.cookie);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const stored = await prisma.warrantyRegistration.findUniqueOrThrow({ where: { id: row.id } });
    expect(res.json()).toEqual({
      warranty: {
        id: stored.id,
        email: stored.email,
        orderId: stored.orderId,
        startsAt: stored.startsAt.toISOString(),
        endsAt: stored.endsAt.toISOString(),
        months: stored.months,
        registeredAt: stored.registeredAt.toISOString(),
      },
    });
  });

  it("S2 404 inventory.warranty_not_found — a piece nobody registered", async () => {
    const admin = await operator();
    await piece({ serial: "SN-UNREGISTERED" });
    const res = await get(url("SN-UNREGISTERED"), admin.cookie);
    expectError(res, 404, "NOT_FOUND");
    // The catalogue line of `inventory.warranty_not_found`: the piece IS found, the registration is not.
    expect(res.body).toContain("No warranty is registered for that piece.");
  });

  it("S3 404 — a serial nobody holds", async () => {
    const admin = await operator();
    expectError(await get(url("SN-NEVER"), admin.cookie), 404, "NOT_FOUND");
  });

  it("S4 400 — a serial over the declared bound", async () => {
    const admin = await operator();
    expectValidationError(await get(url("x".repeat(129)), admin.cookie));
  });

  it("S5 404 🔒 — another organisation's piece is the answer an unknown serial gets", async () => {
    const mine = await prisma.organization.create({ data: { key: `mine-${uid()}`, name: "Mine" } });
    const theirs = await prisma.organization.create({
      data: { key: `theirs-${uid()}`, name: "Theirs" },
    });
    await syncReference(stockLocations);
    const item = await piece({ serial: "SN-THEIRS", organizationId: theirs.id });
    await register(item.id, theirs.id);
    const actor = await asOperatorIn(app, mine, ["settings:manage"]);
    const headers = { "x-organization": mine.key };
    const foreign = await req("GET", url("SN-THEIRS"), actor.cookie, undefined, headers);
    const unknown = await req("GET", url("SN-NOBODY"), actor.cookie, undefined, headers);
    expectError(foreign, 404, "NOT_FOUND");
    expectError(unknown, 404, "NOT_FOUND");
    // Byte-identical once the serial each echoes is set aside.
    expect(foreign.body.replaceAll("SN-THEIRS", "SN-X")).toBe(
      unknown.body.replaceAll("SN-NOBODY", "SN-X"),
    );
    expect(foreign.body).not.toContain("owner@example.com");
  });

  it("S6 403 then 401 — the capability, then the session", async () => {
    const item = await piece({ serial: "SN-WGUARDED" });
    await register(item.id);
    const withoutIt = await asAdminWithout(app, "settings:manage");
    const customer = await asUser(app);
    expectError(await get(url("SN-WGUARDED"), withoutIt.cookie), 403, "FORBIDDEN");
    expect((await get(url("SN-WGUARDED"), customer.cookie)).statusCode).toBe(403);
    expectError(await get(url("SN-WGUARDED"), asGuest().cookie), 401, "UNAUTHORIZED");
  });
});
