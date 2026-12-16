import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

// An endpoint test never reaches a real queue: a handler that enqueues is
// given a double. The job itself is tested by calling what it runs.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { asAdmin, asUser } = await import("../../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../../helpers/contract.js");
const { setFeature } = await import("../../../helpers/features.js");
const { composeUnits } = await import("../../../../src/modules/composition.js");
const { runInComposition } = await import("../../../../src/modules/composed.js");
const { defineModule } = await import("../../../../src/modules/define.js");
const { selectModules } = await import("../../../../src/modules/selection.js");
const { strategiesOf } = await import("../../../../src/services/strategies/registry.js");
const { defineNavItem } = await import("../../../../src/services/admin-nav/define.js");
const walletRepo = await import("../../../../src/repositories/wallet/wallet.repository.js");
const { meteredLookupModule } = await import("./module.js");
const { LOOKUP_PROVIDERS, defineLookupProvider } = await import("./providers.js");
const { CURRENCY_KEY, PRICE_KEY, PROVIDER_KEY } = await import("./settings.js");
const { applyLookupMigration } = await import("./storage/repository.js");
const { purgeOldLookups } = await import("./lookup.service.js");
const { LOOKUPS_PURGED } = await import("./audit.js");
const { LOOKUPS_DATASET, lookupsByStatus } = await import("./reports.js");
const { syncReferenceData } = await import("../../../../src/data/reference/sync.js");

/**
 * The reference module, used the way a project's module is: composed into an
 * instance that has the wallet and NOT the shop, and driven through its routes.
 *
 * These are the examples `docs/building-a-project.md` points at, so each case
 * is written to be read: what is set up, what is asked, and what must be true
 * afterwards in the answer AND in the database. A test that checks only the
 * status code passes against a handler that charged twice.
 */

/** A second provider, from "another module": the slot is open to one. */
const slowProvider = defineLookupProvider({
  key: "probe_slow",
  label: "Slow probe",
  find: (query) => Promise.resolve(`slow: ${query}`),
});
const probe = defineModule({
  id: "probe_lookup_provider",
  label: "Probe lookup provider",
  description: "A module that adds a provider to the reference module's slot.",
  dependsOn: ["metered_lookup"],
  contributes: { strategies: [slowProvider] },
});

const MODULES = ["wallet", meteredLookupModule, probe] as const;

let app: FastifyInstance;

beforeAll(async () => {
  // What `prisma migrate deploy` does for a project's own migration.
  await applyLookupMigration();
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await prisma.$executeRawUnsafe('DELETE FROM "metered_lookup_lookups"');
  vi.clearAllMocks();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await setFeature("wallet", true);
});

/**
 * A refusal in the module's own words: the status, the envelope, and the key a
 * client switches on. `expectError` holds the key to the list the instance
 * publishes, which carries this module's own (`error-keys.generated.ts`, handed
 * over in `module.ts`), so a key the list lacks fails here before it is compared.
 */
function expectRefusal(res: Parameters<typeof expectError>[0], status: number, key: string): void {
  expect(expectError(res, status).key).toBe(key);
}

const setting = (key: string, type: "NUMBER" | "TEXT", value: number | string) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "metered_lookup", label: key, type, value },
  });

type Person = Awaited<ReturnType<typeof asUser>>;

/** A signed-in person with a wallet holding `balanceMinor`. */
async function personWith(balanceMinor: number): Promise<{ person: Person; walletId: string }> {
  const person = await asUser(app);
  // Wallets are provisioned on the first read, as the product does it.
  const list = await app.inject({
    method: "GET",
    url: "/me/wallets",
    headers: { cookie: person.cookie },
  });
  const walletId = (list.json() as { wallets: { id: string }[] }).wallets[0]!.id;
  if (balanceMinor > 0) {
    await walletRepo.appendEntry({
      walletId,
      direction: "CREDIT",
      amountMinor: balanceMinor,
      kind: "ADMIN_ADJUST",
      reason: "test credit",
    });
  }
  return { person, walletId };
}

const lookUp = (cookie: string, payload: Record<string, unknown> = { query: "blue whale" }) =>
  app.inject({ method: "POST", url: "/me/lookups", headers: { cookie }, payload });

const balance = async (walletId: string) => {
  const summary = await walletRepo.getWalletSummary(walletId);
  return { settled: summary?.settledMinor, held: summary?.heldMinor };
};

const rows = () =>
  prisma.$queryRawUnsafe<{ status: string; price_minor: number; answer: string | null }[]>(
    'SELECT "status", "price_minor", "answer" FROM "metered_lookup_lookups" ORDER BY "created_at"',
  );

describe("POST /me/lookups — a call that costs something", () => {
  it("🔴 charges the price once when the provider answers, and records what it was for", async () => {
    const { person, walletId } = await personWith(2_000);

    const res = await lookUp(person.cookie);

    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const { lookup } = res.json() as { lookup: { id: string; status: string; answer: string } };
    expect(lookup).toMatchObject({
      status: "DONE",
      answer: "echo: blue whale",
      priceMinor: 500,
      currencyCode: "EUR",
    });
    // The money: taken, and nothing left held.
    expect(await balance(walletId)).toEqual({ settled: 1_500, held: 0 });
    // The ledger says what the debit was for: the module's kind, its record.
    const entry = await prisma.walletLedgerEntry.findFirstOrThrow({
      where: { walletId, direction: "DEBIT" },
    });
    expect(entry).toMatchObject({
      amountMinor: 500,
      kindKey: "LOOKUP_FEE",
      referenceType: "metered_lookup",
      referenceId: lookup.id,
    });
    expect(await rows()).toEqual([
      { status: "DONE", price_minor: 500, answer: "echo: blue whale" },
    ]);
    // And the person is told, once, about this lookup.
    expect(notifyMock.notify).toHaveBeenCalledWith(
      "metered_lookup.completed",
      { query: "blue whale", answer: "echo: blue whale" },
      expect.objectContaining({ dedupeKey: `metered-lookup:${lookup.id}` }),
    );
  });

  it("🔴 a provider that fails costs nothing: the hold is released and the row says FAILED", async () => {
    const { person, walletId } = await personWith(2_000);
    await setting(PROVIDER_KEY, "TEXT", "unreachable");

    expectRefusal(await lookUp(person.cookie), 503, "metered_lookup.provider_failed");

    expect(await balance(walletId), "a failed lookup was charged, or left held").toEqual({
      settled: 2_000,
      held: 0,
    });
    expect(await prisma.walletLedgerEntry.count({ where: { walletId, direction: "DEBIT" } })).toBe(
      0,
    );
    expect((await rows()).map((row) => row.status)).toEqual(["FAILED"]);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("🔴 too little in the wallet is the wallet's own 409, and the provider is never asked", async () => {
    const asked = vi.fn();
    const { person, walletId } = await personWith(100);
    await setting(PROVIDER_KEY, "TEXT", "probe_slow");
    vi.spyOn(slowProvider.implementation, "find").mockImplementation(async (query) => {
      asked(query);
      return "never";
    });

    const envelope = expectError(await lookUp(person.cookie), 409);

    expect(envelope.key).toBe("wallet.insufficient_funds");
    expect(asked).not.toHaveBeenCalled();
    expect(await balance(walletId)).toEqual({ settled: 100, held: 0 });
    expect((await rows()).map((row) => row.status)).toEqual(["FAILED"]);
    vi.restoreAllMocks();
  });

  it("the price is the setting's at the moment of the call, and 0 charges nothing", async () => {
    const { person, walletId } = await personWith(2_000);

    await setting(PRICE_KEY, "NUMBER", 120);
    expect((await lookUp(person.cookie)).statusCode).toBe(201);
    expect(await balance(walletId)).toEqual({ settled: 1_880, held: 0 });

    await setting(PRICE_KEY, "NUMBER", 0);
    expect((await lookUp(person.cookie)).statusCode).toBe(201);
    expect(await balance(walletId)).toEqual({ settled: 1_880, held: 0 });
    expect((await rows()).map((row) => row.price_minor)).toEqual([120, 0]);
  });

  it("is answered by the provider the setting names, one another module brought included", async () => {
    const { person } = await personWith(2_000);
    await setting(PROVIDER_KEY, "TEXT", "probe_slow");
    const res = await lookUp(person.cookie);
    expect(res.json().lookup.answer).toBe("slow: blue whale");

    // A key no composed module declares: refused before anything is written.
    await setting(PROVIDER_KEY, "TEXT", "nobody");
    expectRefusal(await lookUp(person.cookie), 503, "metered_lookup.provider_missing");
    expect(await rows()).toHaveLength(1);
  });

  it("refuses a body that is not exactly a query, and a caller who is not signed in", async () => {
    const { person } = await personWith(2_000);
    expectValidationError(await lookUp(person.cookie, {}), "query");
    expectValidationError(await lookUp(person.cookie, { query: "" }), "query");
    expectValidationError(await lookUp(person.cookie, { query: "x".repeat(201) }), "query");
    // A stray property: a caller cannot name the price, or whose lookup it is.
    expectValidationError(await lookUp(person.cookie, { query: "a", priceMinor: 0 }));
    expectError(
      await app.inject({ method: "POST", url: "/me/lookups", payload: { query: "a" } }),
      401,
    );
    expect(await rows()).toEqual([]);
  });

  it("answers 404 on every route while its feature is off", async () => {
    const { person } = await personWith(2_000);
    await setFeature("metered_lookup", false);
    expectError(await lookUp(person.cookie), 404);
    expectError(await app.inject({ method: "GET", url: "/lookups/price" }), 404);
    expect(await rows()).toEqual([]);
  });
});

describe("GET /me/lookups — a person's own, by cursor", () => {
  const list = (cookie: string, query = "") =>
    app.inject({ method: "GET", url: `/me/lookups${query}`, headers: { cookie } });

  it("pages newest first, never repeats or skips a row, and ends with a null cursor", async () => {
    const { person } = await personWith(10_000);
    for (const query of ["one", "two", "three", "four", "five"]) {
      await lookUp(person.cookie, { query });
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await list(person.cookie, `?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      expect(res.statusCode).toBe(200);
      const page = res.json() as { items: { query: string }[]; nextCursor: string | null };
      seen.push(...page.items.map((item) => item.query));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);

    expect(seen).toEqual(["five", "four", "three", "two", "one"]);
    expect(pages).toBe(3);
  });

  it("🔴 shows a person their own lookups and nobody else's", async () => {
    const mine = await personWith(2_000);
    const theirs = await personWith(2_000);
    await lookUp(mine.person.cookie, { query: "mine" });
    await lookUp(theirs.person.cookie, { query: "theirs" });

    const page = (await list(mine.person.cookie)).json() as { items: { query: string }[] };
    expect(page.items.map((item) => item.query)).toEqual(["mine"]);
    // The owner is the session's: the row carries no `userId` to a customer.
    expect(JSON.stringify(page)).not.toContain(theirs.person.id);
  });

  it("refuses a cursor it did not cut, a limit over the bound, and no session", async () => {
    const { person } = await personWith(0);
    expectError(await list(person.cookie, "?cursor=made-up"), 400);
    expectError(await list(person.cookie, "?limit=1000"), 400);
    expectError(await app.inject({ method: "GET", url: "/me/lookups" }), 401);
  });
});

describe("the panel: a list, its capability, and its place in the sidebar", () => {
  const all = (cookie: string) =>
    app.inject({ method: "GET", url: "/admin/lookups", headers: { cookie } });
  const nav = (cookie: string) =>
    app.inject({ method: "GET", url: "/admin/navigation", headers: { cookie } });

  // A capability reaches the roles its declaration names when the system roles
  // are synced: on install and on every upgrade. A test does that step itself.
  beforeEach(async () => {
    await syncReferenceData(prisma, { modules: [...MODULES], only: ["authz.system-roles"] });
  });

  it("🔴 lists every person's lookups to a role holding the module's capability, and to no other", async () => {
    const { person } = await personWith(2_000);
    await lookUp(person.cookie);
    const holder = await asAdmin(app); // super_admin: `grantedTo` gave it the capability
    const other = await asAdmin(app, ["users:manage"]);

    const res = await all(holder.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([
      expect.objectContaining({ query: "blue whale", userId: person.id, status: "DONE" }),
    ]);
    expectError(await all(other.cookie), 403);
    expectError(await all(person.cookie), 403);
    expectError(await app.inject({ method: "GET", url: "/admin/lookups" }), 401);
  });

  it("🔴 is in the navigation answer of a role holding the capability, and not of one without (AC4)", async () => {
    const holder = await asAdmin(app);
    const other = await asAdmin(app, ["users:manage"]);

    expect((await nav(holder.cookie)).body).toContain("people.lookups");
    const without = await nav(other.cookie);
    expect(without.statusCode).toBe(200);
    expect(without.body).not.toContain("people.lookups");

    // And a screen whose routes answer 404 is not offered either.
    await setFeature("metered_lookup", false);
    expect((await nav(holder.cookie)).body).not.toContain("people.lookups");
  });

  it("a sidebar item guarded by a capability no composed unit declares stops the boot", () => {
    const orphan = defineModule({
      id: "probe_orphan_nav",
      label: "Probe",
      description: "A module whose screen names a capability nobody declares.",
      contributes: {
        navItems: [
          defineNavItem({
            group: "people",
            item: {
              key: "people.orphans",
              label: "Orphans",
              icon: "search",
              path: "/people/orphans",
              capability: "orphans:manage" as never,
            },
          }),
        ],
      },
    });
    expect(() => composeUnits(selectModules([orphan]).units)).toThrow(
      /people\.orphans[\s\S]*orphans:manage[\s\S]*no unit composed here declares/,
    );
  });
});

describe("what the module adds to the composition", () => {
  const composition = composeUnits(selectModules([...MODULES]).units);

  it("declares its slot with the providers it ships, open to another module's", () => {
    // The slot by its id, written out: this file is the slot's `contractTest`,
    // and a slot is held to a test that names it
    // (`test/contract/extension-point-catalogue.test.ts`). A project's module
    // is held to that too, by the project gate.
    expect(LOOKUP_PROVIDERS.id).toBe("metered_lookup.lookup.provider");
    const keys = runInComposition(composition, () =>
      strategiesOf(LOOKUP_PROVIDERS)
        .map((entry) => entry.key)
        .sort(),
    );
    expect(keys).toEqual(["echo", "pieces", "probe_slow", "unreachable"]);
  });

  it("is composed without the shop: its only module dependency is the wallet", () => {
    expect(meteredLookupModule.dependsOn).toEqual(["wallet"]);
    expect(selectModules([...MODULES]).units.map((unit) => unit.id)).not.toContain("commerce");
  });

  it("serves the price to anybody, from the setting", async () => {
    await setting(PRICE_KEY, "NUMBER", 250);
    await setting(CURRENCY_KEY, "TEXT", "EUR");
    const res = await app.inject({ method: "GET", url: "/lookups/price" });
    expect(res.json()).toEqual({ priceMinor: 250, currencyCode: "EUR" });
  });
});

describe("its settings, as reference data", () => {
  const sync = () =>
    syncReferenceData(prisma, { modules: [...MODULES], only: ["metered-lookup.settings"] });

  it("🔴 corrects the label on a sync, keeps the operator's value, and records the correction", async () => {
    await sync();
    await prisma.setting.update({
      where: { key: PRICE_KEY },
      data: { label: "Old wording", value: 900 },
    });

    await sync();

    const row = await prisma.setting.findUniqueOrThrow({ where: { key: PRICE_KEY } });
    expect(row.label).toBe("Price of one lookup (minor units; 0 is free)");
    expect(row.value).toBe(900);
    // A setting is history-tracked: what the sync changed is on the record,
    // with what it was before, as an operator's own edit would be.
    const records = await prisma.changeRecord.findMany({
      where: { targetType: "setting", targetId: PRICE_KEY },
      include: { fields: true },
    });
    expect(records).toEqual([
      expect.objectContaining({
        operation: "UPDATE",
        actorKind: "SYSTEM",
        fields: [
          expect.objectContaining({
            field: "label",
            oldValue: "Old wording",
            newValue: "Price of one lookup (minor units; 0 is free)",
          }),
        ],
      }),
    ]);
  });
});

describe("the daily purge", () => {
  it("deletes lookups older than the retention, and leaves the rest", async () => {
    const { person } = await personWith(2_000);
    await lookUp(person.cookie, { query: "old" });
    await lookUp(person.cookie, { query: "new" });
    await prisma.$executeRawUnsafe(
      `UPDATE "metered_lookup_lookups" SET "created_at" = NOW() - INTERVAL '91 days' WHERE "query" = 'old'`,
    );

    expect(await purgeOldLookups()).toBe(1);
    const page = (
      await app.inject({ method: "GET", url: "/me/lookups", headers: { cookie: person.cookie } })
    ).json() as { items: { query: string }[] };
    expect(page.items.map((item) => item.query)).toEqual(["new"]);
  });

  it("🔴 records the purge under the action the module declared, and an operator finds it by that name", async () => {
    const { person } = await personWith(2_000);
    await lookUp(person.cookie, { query: "old" });
    await prisma.$executeRawUnsafe(
      `UPDATE "metered_lookup_lookups" SET "created_at" = NOW() - INTERVAL '91 days'`,
    );
    expect(await purgeOldLookups()).toBe(1);

    const rows = await prisma.auditLog.findMany({ where: { action: LOOKUPS_PURGED.key } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      targetType: "metered_lookup",
      targetId: "purge-old-lookups",
      actorId: null,
    });
    expect(rows[0]!.metadata).toMatchObject({ purged: 1 });

    const operator = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: `/admin/audit-logs?action=${LOOKUPS_PURGED.key}`,
      headers: { cookie: operator.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json().logs as { action: string }[]).map((log) => log.action)).toEqual([
      "metered_lookup.lookups.purged",
    ]);
  });

  it("a purge that deleted nothing records nothing", async () => {
    expect(await purgeOldLookups()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: LOOKUPS_PURGED.key } })).toBe(0);
  });
});

describe("a report of the module's own, on a dataset of its own", () => {
  // A period that is over, so its answer is cached until the dataset says it changed.
  const lastMonth = () => {
    const now = new Date();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
    return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
  };
  const report = async (cookie: string) => {
    const { from, to } = lastMonth();
    const res = await app.inject({
      method: "GET",
      url: `/admin/reports/${lookupsByStatus.key}?from=${from}&to=${to}`,
      headers: { cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as {
      rows: { status: string; lookups: number }[];
      cache: { cached: boolean; periodClosed: boolean };
    };
  };
  /** A lookup, moved into the middle of last month: what a late-arriving row is. */
  const lookUpLastMonth = async (cookie: string, query: string) => {
    await lookUp(cookie, { query });
    const { from } = lastMonth();
    await prisma.$executeRawUnsafe(
      `UPDATE "metered_lookup_lookups" SET "created_at" = '${from}T12:00:00Z'::timestamptz + INTERVAL '9 days' WHERE "query" = '${query}'`,
    );
  };

  it("is listed under the module's own category and cached by the module's own dataset", async () => {
    const operator = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/reports",
      headers: { cookie: operator.cookie },
    });
    const listed = (res.json().reports as { key: string; category: string }[]).find(
      (item) => item.key === lookupsByStatus.key,
    );
    expect(listed?.category).toBe("metered_lookup.lookups");
    expect(lookupsByStatus.cachePolicy.dataset).toBe(LOOKUPS_DATASET.key);
    expect(LOOKUPS_DATASET.invalidation).toEqual({
      kind: "epoch",
      bumpedBy: ["insertLookup", "completeLookup", "purgeLookupsBefore"],
    });
  });

  it("🔴 a closed period is cached, and a lookup written afterwards retires it", async () => {
    const operator = await asAdmin(app);
    const { person } = await personWith(2_000);
    await lookUpLastMonth(person.cookie, "first");

    const first = await report(operator.cookie);
    expect(first.cache).toMatchObject({ cached: false, periodClosed: true });
    expect(first.rows).toEqual([{ status: "DONE", lookups: 1 }]);
    expect((await report(operator.cookie)).cache.cached).toBe(true);

    // `insertLookup` and `completeLookup` each bump the dataset, so the answer
    // for a period that is over is computed again and counts the new row.
    await lookUpLastMonth(person.cookie, "second");
    const after = await report(operator.cookie);
    expect(after.cache.cached).toBe(false);
    expect(after.rows).toEqual([{ status: "DONE", lookups: 2 }]);
  });
});
