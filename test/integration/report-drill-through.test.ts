import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * Opening the records behind a number (M59 T59.2, #399).
 *
 * ## What every case here is really testing
 *
 * One property: **a drill-through never contradicts the number it was opened
 * from.** Everything else — the paging, the permissions, the scoping — is
 * ordinary endpoint discipline that would be worth having anyway. That one
 * property is the reason the task exists, and it is the one an implementation
 * can lose while every visible symptom stays green.
 *
 * So the suite is built around the two ways it is lost:
 *
 * 1. **The join fans out.** A drill-through written from the summary's own FROM
 *    clause returns one row per JOINED LINE rather than one per record, and a
 *    cell reading 3 opens onto 5. Both fixtures below are deliberately awkward
 *    in exactly that way — an order carrying the same product on two lines, a
 *    claim with three items — because a fixture without them passes whichever
 *    implementation you wrote.
 * 2. **The moment drifts.** The number was written at 09:14 and the records are
 *    computed now. That reads correctly in every manual test, because the
 *    tester's cache is warm and nothing has moved. It is wrong exactly when
 *    something HAS moved, which is the only occasion anybody drills through.
 *    The `moved-since` cases are the ones that matter.
 *
 * The actors carry grant STRINGS rather than roles, on `report-set.test.ts`'s
 * precedent: a case here is about the drill-through's own gate, not about which
 * system role happens to carry which capability. The one case that IS about
 * that — can an operator actually hold these permissions — asserts it directly
 * against the capability vocabulary, because a gate nobody can pass is
 * indistinguishable from one that works (#691).
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks(), { transactionalEmailQueue: { add: vi.fn() } });
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase, seedClaimWorkflowForTest } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { runDrillThrough } = await import("../../src/services/reports/drill-through.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { allReports, getReport } = await import("../../src/services/reports/registry.js");
const { CAPABILITIES } = await import("../../src/services/authz/capabilities.js");
const { expandAlias } = await import("../../src/services/authz/legacy-aliases.js");

const BEST_SELLERS = "commerce.best_sellers";
const BY_REASON = "commerce.returns_by_reason";
const WINDOW = { from: "2026-03-01", to: "2026-03-31" };

const uid = () => Math.random().toString(36).slice(2, 10);

/** Everything a drill-through of either report needs, and nothing more. */
const FULL_GRANTS = [
  "orders.report",
  "orders.view",
  "claims.view",
  "users.personal.export",
] as const;

let app: FastifyInstance;
let actor: { id: string; organizationId: string; grants: string[] };

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await seedClaimWorkflowForTest();
  // Redis outlives the truncation, so without the bump a case is served the
  // previous one's answer under the same key — and this suite's whole subject
  // is which cached answer a drill-through is bound to.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  const user = await prisma.user.create({
    data: { email: `reporter-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID, grants: [...FULL_GRANTS] };
});

function summary(key: string, filters: Record<string, unknown> = {}) {
  return runReport({ key, ...WINDOW, filters, refresh: "hard" }, actor);
}

function drill(opts: {
  key: string;
  cell: Record<string, string>;
  measure: string;
  at: string;
  filters?: Record<string, unknown>;
  page?: number;
  pageSize?: number;
  as?: typeof actor;
}) {
  return runDrillThrough(
    {
      key: opts.key,
      ...WINDOW,
      filters: opts.filters ?? {},
      cell: opts.cell,
      measure: opts.measure,
      at: opts.at,
      page: opts.page,
      pageSize: opts.pageSize,
    },
    opts.as ?? actor,
  );
}

// --- fixtures ---------------------------------------------------------------

async function product(slug: string): Promise<string> {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      slug,
      title: slug,
      status: "PUBLISHED",
      data: {},
      organizationId: ROOT_ORGANIZATION_ID,
    },
  });
  return entry.id;
}

interface LineInput {
  entryId: string;
  title: string;
  quantity: number;
  unitPriceCents: number;
  netCents: number;
}

async function order(opts: {
  lines: LineInput[];
  paidAt?: string;
  email?: string;
  organizationId?: string;
}) {
  const subtotal = opts.lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);
  return prisma.order.create({
    data: {
      organizationId: opts.organizationId ?? ROOT_ORGANIZATION_ID,
      orderNumber: `O-${uid()}`,
      email: opts.email ?? `buyer-${uid()}@x.com`,
      stateKey: "processing",
      paidAt: new Date(opts.paidAt ?? "2026-03-10T10:00:00Z"),
      currency: "EUR",
      subtotalCents: subtotal,
      totalCents: subtotal,
      netCents: subtotal,
      vatCents: 0,
      lines: {
        create: opts.lines.map((l) => ({
          productEntryId: l.entryId,
          title: l.title,
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          netCents: l.netCents,
          taxCents: 0,
        })),
      },
    },
    include: { lines: true },
  });
}

/**
 * A claim raised in the window, written directly.
 *
 * The real claim graph is exercised by `returns-reports.test.ts`; this file is
 * about a COUNT and the rows it counts. `items` matters: the summary's volume
 * aggregate LEFT JOINs `claim_items`, and a claim with three of them is what
 * turns a fan-out from a theory into a failing assertion.
 */
async function claim(opts: { reasonKey: string; raisedAt: string; items: number }) {
  await prisma.claimReason.upsert({
    where: { key: opts.reasonKey },
    update: {},
    create: { key: opts.reasonKey, name: opts.reasonKey },
  });
  const entryId = await product(`claimed-${uid()}`);
  // One line per item: `claim_items` is unique on (claim_id, order_line_id), so
  // a claim carrying three items is a claim against three lines. That is also
  // the realistic shape — and it is what makes the LEFT JOIN in the summary's
  // volume aggregate fan a single claim out to three rows.
  const placed = await order({
    lines: Array.from({ length: opts.items }, (_, i) => ({
      entryId,
      title: `Claimed ${i + 1}`,
      quantity: 1,
      unitPriceCents: 1000,
      netCents: 1000,
    })),
  });
  const created = await prisma.claim.create({
    data: {
      claimNumber: `C-${uid()}`,
      orderId: placed.id,
      email: placed.email,
      reasonKey: opts.reasonKey,
      stateKey: "raised",
      raisedAt: new Date(opts.raisedAt),
    },
  });
  for (const line of placed.lines) {
    await prisma.claimItem.create({
      data: { claimId: created.id, orderLineId: line.id, requestedQty: 1 },
    });
  }
  return created;
}

// --- AC 1: the grouping keys are declared, not guessed at -------------------

describe("a cell is identified by declared keys (AC 1)", () => {
  it("names its grouping keys and measures, and every one is a real column", () => {
    for (const key of [BEST_SELLERS, BY_REASON]) {
      const def = getReport(key)!;
      const drillThrough = def.drillThrough!;
      expect(drillThrough.keys.length).toBeGreaterThan(0);
      const columns = new Set(def.columns.map((c) => c.key));
      // The boot guard enforces this; asserting it here says WHY it matters —
      // the panel reads a cell's key values straight off the row it rendered,
      // so a key naming nothing on that row would be a field it cannot send.
      for (const name of [...drillThrough.keys, ...drillThrough.measures]) {
        expect(columns.has(name), `${key} declares "${name}", which is not one of its columns`);
      }
    }
  });

  it("publishes the declaration on the catalog, so a panel needs no second call", async () => {
    const { toCatalogItem } = await import("../../src/services/reports/registry.js");
    const item = toCatalogItem(getReport(BEST_SELLERS)!, "en");
    expect(item.drillThrough).toMatchObject({
      keys: ["entryId", "currency"],
      measures: ["orders", "netMinor"],
    });
    // Absence is the default (D59.4) — a report that offers nothing says null
    // rather than needing a field to say so.
    expect(toCatalogItem(getReport("people.customer_value")!, "en").drillThrough).toBeNull();
  });
});

// --- AC 3: the drill-through's total IS the cell's number -------------------

describe("🔴 the records reconcile with the cell (AC 3)", () => {
  it("a SUM over a joined table: one order, two lines of the same product, counted once", async () => {
    const entryId = await product("lamp");
    // The fan-out fixture. This order carries the SAME product twice, which is
    // what a per-line drill-through returns as two orders — inflating the count
    // in the flattering direction, which is why nobody reports it.
    await order({
      lines: [
        { entryId, title: "Lamp", quantity: 1, unitPriceCents: 1000, netCents: 1000 },
        { entryId, title: "Lamp", quantity: 2, unitPriceCents: 1000, netCents: 2000 },
      ],
    });
    await order({
      lines: [{ entryId, title: "Lamp", quantity: 1, unitPriceCents: 1000, netCents: 500 }],
    });

    const answer = await summary(BEST_SELLERS);
    const row = answer.rows.find((r) => r.entryId === entryId)!;
    expect(row.orders).toBe(2);
    expect(row.netMinor).toBe(3500);

    const cell = { entryId, currency: "EUR" };
    const bySum = await drill({
      key: BEST_SELLERS,
      cell,
      measure: "netMinor",
      at: answer.cache.cachedAt,
    });
    expect(bySum.reconstructed).toBe(true);
    expect(bySum.value).toBe(3500);
    // Two ORDERS, not three lines. The sum of the records is the cell.
    expect(bySum.total).toBe(2);
    expect(bySum.records.reduce((sum, r) => sum + Number(r.netMinor), 0)).toBe(3500);

    const byCount = await drill({
      key: BEST_SELLERS,
      cell,
      measure: "orders",
      at: answer.cache.cachedAt,
    });
    expect(byCount.reconstructed).toBe(true);
    expect(byCount.total).toBe(2);
    expect(byCount.value).toBe(2);
  });

  it("a COUNT over a fanned-out join: three claim items, still one claim", async () => {
    await claim({ reasonKey: "damaged", raisedAt: "2026-03-05T10:00:00Z", items: 3 });
    await claim({ reasonKey: "damaged", raisedAt: "2026-03-06T10:00:00Z", items: 1 });
    await claim({ reasonKey: "wrong_item", raisedAt: "2026-03-07T10:00:00Z", items: 2 });

    const answer = await summary(BY_REASON);
    const row = answer.rows.find((r) => r.reasonKey === "damaged")!;
    expect(row.claimsRaised).toBe(2);

    const page = await drill({
      key: BY_REASON,
      cell: { reasonKey: "damaged", currency: "EUR" },
      measure: "claimsRaised",
      at: answer.cache.cachedAt,
    });
    expect(page.reconstructed).toBe(true);
    expect(page.value).toBe(2);
    // Two claims, not the four rows a `claim_items` join would produce.
    expect(page.total).toBe(2);
    expect(page.records).toHaveLength(2);
    expect(new Set(page.records.map((r) => r.orderNumber)).size).toBe(2);
  });
});

// --- AC 4 / AC 5: bound to the summary's moment, or an honest refusal -------

describe("🔴 the records are bound to the summary's moment (AC 4, AC 5)", () => {
  it("answers as at the summary's cachedAt, not as at now", async () => {
    const entryId = await product("chair");
    await order({
      lines: [{ entryId, title: "Chair", quantity: 1, unitPriceCents: 900, netCents: 900 }],
    });

    const answer = await summary(BEST_SELLERS);
    const page = await drill({
      key: BEST_SELLERS,
      cell: { entryId, currency: "EUR" },
      measure: "orders",
      at: answer.cache.cachedAt,
    });
    expect(page.reconstructed).toBe(true);
    // The stamp is the SUMMARY's, never `new Date()`. A drill-through that
    // returned its own timestamp here would be claiming the records are current
    // — which is true, and is not what the caller asked.
    expect(page.asAt).toBe(answer.cache.cachedAt);
  });

  it("🔴 refuses rather than answering 'as at now' when the data moved since", async () => {
    const entryId = await product("desk");
    await order({
      lines: [{ entryId, title: "Desk", quantity: 1, unitPriceCents: 900, netCents: 900 }],
    });
    const answer = await summary(BEST_SELLERS);
    expect(answer.rows.find((r) => r.entryId === entryId)!.orders).toBe(1);

    // A second order lands in the same window, inside the cached answer's
    // lifetime. The operator's screen still reads 1. The records now number 2.
    await order({
      lines: [{ entryId, title: "Desk", quantity: 1, unitPriceCents: 900, netCents: 900 }],
      paidAt: "2026-03-11T10:00:00Z",
    });

    const page = await drill({
      key: BEST_SELLERS,
      cell: { entryId, currency: "EUR" },
      measure: "orders",
      at: answer.cache.cachedAt,
    });
    // The outcome this task must never produce is `reconstructed: true` with
    // two records under a cell reading one.
    expect(page.reconstructed).toBe(false);
    expect(page.reason).toBe("figures_disagree");
    expect(page.records).toEqual([]);
    expect(page.total).toBe(0);
    // The refusal still says which number it was refusing about, and when it
    // was from — without those it is unactionable.
    expect(page.value).toBe(1);
    expect(page.asAt).toBe(answer.cache.cachedAt);
  });

  it("refuses when the cached answer that figure came from is gone", async () => {
    const entryId = await product("stool");
    await order({
      lines: [{ entryId, title: "Stool", quantity: 1, unitPriceCents: 900, netCents: 900 }],
    });
    const answer = await summary(BEST_SELLERS);

    // Exactly what a backdated order does: the epoch moves, every key derived
    // from it becomes unreachable, and the answer behind that figure can no
    // longer be produced.
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");

    const page = await drill({
      key: BEST_SELLERS,
      cell: { entryId, currency: "EUR" },
      measure: "orders",
      at: answer.cache.cachedAt,
    });
    expect(page.reconstructed).toBe(false);
    expect(page.reason).toBe("summary_unavailable");
    expect(page.value).toBeNull();
  });

  it("refuses a moment it was never asked about — a caller cannot invent one", async () => {
    const entryId = await product("bench");
    await order({
      lines: [{ entryId, title: "Bench", quantity: 1, unitPriceCents: 900, netCents: 900 }],
    });
    await summary(BEST_SELLERS);

    const page = await drill({
      key: BEST_SELLERS,
      cell: { entryId, currency: "EUR" },
      measure: "orders",
      at: "2020-01-01T00:00:00.000Z",
    });
    expect(page.reconstructed).toBe(false);
    expect(page.reason).toBe("summary_unavailable");
  });
});

// --- AC 6 / AC 7: an aggregate is not a licence to read its inputs ----------

describe("🔒 reading the records needs its own right (AC 6, AC 7)", () => {
  async function bestSellerCell() {
    const entryId = await product("vase");
    await order({
      lines: [{ entryId, title: "Vase", quantity: 1, unitPriceCents: 900, netCents: 900 }],
      email: "shopper@example.com",
    });
    const answer = await summary(BEST_SELLERS);
    return { entryId, at: answer.cache.cachedAt };
  }

  it("refuses a caller who may run the report but not read the records", async () => {
    const { entryId, at } = await bestSellerCell();
    // 🔴 The personal right is HELD here, deliberately. Without it this case
    // passes whether or not the record-permission check exists — the personal
    // check refuses the same caller for a different reason, and the assertion
    // cannot tell the two apart. Verified by sabotage: deleting the record
    // check left this test green until the actor was given everything EXCEPT
    // `orders.view`.
    const reportOnly = { ...actor, grants: ["orders.report", "users.personal.export"] };
    await expect(
      drill({
        key: BEST_SELLERS,
        cell: { entryId, currency: "EUR" },
        measure: "orders",
        at,
        as: reportOnly,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("and serves the same caller once they hold it — the pair, both directions", async () => {
    const { entryId, at } = await bestSellerCell();
    const page = await drill({
      key: BEST_SELLERS,
      cell: { entryId, currency: "EUR" },
      measure: "orders",
      at,
    });
    expect(page.reconstructed).toBe(true);
    expect(page.records[0]).toMatchObject({ email: "shopper@example.com" });
  });

  it("🔒 needs the personal right the SUMMARY did not — the aggregate names nobody", async () => {
    const { entryId, at } = await bestSellerCell();
    // The report itself declares no personal column and no personal permission:
    // "which products sold" identifies nobody. Its records carry a customer's
    // address, which is a different question with a different answer.
    expect(getReport(BEST_SELLERS)!.personalColumnPermission).toBeUndefined();

    const noPersonal = { ...actor, grants: ["orders.report", "orders.view"] };
    await expect(
      drill({
        key: BEST_SELLERS,
        cell: { entryId, currency: "EUR" },
        measure: "orders",
        at,
        as: noPersonal,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("🔒 an operator can actually HOLD these rights (#691)", () => {
    // A gate no capability expands to is indistinguishable from one that works,
    // until somebody needs to pass it. Asserted against the vocabulary rather
    // than against a role, because the vocabulary is what a role is built from.
    for (const key of [BEST_SELLERS, BY_REASON]) {
      const drillThrough = getReport(key)!.drillThrough!;
      for (const permission of [
        drillThrough.recordPermission,
        ...(drillThrough.personalColumnPermission ? [drillThrough.personalColumnPermission] : []),
      ]) {
        const granter = CAPABILITIES.find((c) => expandAlias(c).includes(permission));
        expect(
          granter,
          `no capability expands to \`${permission}\` — nobody could ever drill`,
        ).toBeDefined();
      }
    }
  });

  it("🔴 an operator can hold the REPORT right without the RECORD right (#1061)", () => {
    // The question the check above does not ask, and the whole reason
    // `recordPermission` exists. "Some capability reaches it" is satisfied
    // comfortably by a permission that everybody holding the report already
    // has — and for three of the four reports declaring a drill-through, that
    // was the case: `orders:manage`, `order_desk:manage` and `claims:manage`
    // all carried `orders.report` AND `orders.view`, so the gate ran on every
    // request and could refuse nobody.
    //
    // 🔴 The same substitution as #1054 and #1073, all three filed in one
    // round: a check that a right is REACHABLE standing in for a check that a
    // separation is REAL. Reachability is the easy question to write, which is
    // why it is the one that gets written.
    //
    // Capability sets can only ADD grants, so one capability holding the
    // report without the record is enough — no combination can take a grant
    // away. That is why this is a property of the vocabulary rather than of
    // any particular role, and why it is asserted here and not with a fixture.
    const inseparable: string[] = [];
    for (const definition of allReports()) {
      const drill = definition.drillThrough;
      if (!drill) continue;
      const separates = CAPABILITIES.some(
        (capability) =>
          expandAlias(capability).includes(definition.permission) &&
          !expandAlias(capability).includes(drill.recordPermission),
      );
      if (!separates) {
        inseparable.push(`${definition.key}: ${definition.permission} → ${drill.recordPermission}`);
      }
    }
    expect(
      inseparable,
      "every capability reaching the report right also reaches the record right, so the " +
        "drill-through gate can refuse nobody. Either mint a report-shaped grant — one verb, the " +
        "`orders:report` shape — or drop the separation from the definition and the route " +
        "description, because a guarantee nobody can rely on is worse than one nobody claimed.",
    ).toEqual([]);
  });
});

// --- AC 8: narrowing resolved here, never inherited -------------------------

describe("🔒 the organisation narrowing applies independently (AC 8)", () => {
  it("does not return another organisation's records", async () => {
    const other = await prisma.organization.create({
      data: { id: `org_${uid()}`, key: `k_${uid()}`, name: "Other" },
    });
    const entryId = await product("mirror");
    await order({
      lines: [{ entryId, title: "Mirror", quantity: 1, unitPriceCents: 900, netCents: 900 }],
    });
    await order({
      lines: [{ entryId, title: "Mirror", quantity: 1, unitPriceCents: 700, netCents: 700 }],
      organizationId: other.id,
    });

    const answer = await summary(BEST_SELLERS);
    // The summary is already narrowed — one order, the root organisation's.
    expect(answer.rows.find((r) => r.entryId === entryId)!.orders).toBe(1);

    const page = await drill({
      key: BEST_SELLERS,
      cell: { entryId, currency: "EUR" },
      measure: "orders",
      at: answer.cache.cachedAt,
    });
    // And so is the drill-through, by its own resolution rather than because
    // the summary was. Were the narrowing dropped here, the records would be
    // two and the check would refuse — which is the fail-closed direction, and
    // is why this case asserts the SUCCESS rather than only the count.
    expect(page.reconstructed).toBe(true);
    expect(page.total).toBe(1);
    expect(page.records).toHaveLength(1);
    expect(page.records[0]!.netMinor).toBe(900);
  });
});

// --- AC 2 / AC 9: paginated, bounded, and stable across pages --------------

describe("the record page is bounded and stable (AC 2, AC 9)", () => {
  it("pages with a tiebreaker, and counts the whole set without materialising it", async () => {
    const entryId = await product("plate");
    // Five orders paid at the SAME instant. Under a bare `paid_at` ordering the
    // database is free to return them in any order, so a page boundary could
    // repeat one row and drop another — which a caller reads as the records
    // disagreeing with the count.
    for (let i = 0; i < 5; i += 1) {
      await order({
        lines: [{ entryId, title: "Plate", quantity: 1, unitPriceCents: 100, netCents: 100 }],
        paidAt: "2026-03-10T10:00:00Z",
      });
    }
    const answer = await summary(BEST_SELLERS);
    const cell = { entryId, currency: "EUR" };
    const at = answer.cache.cachedAt;

    const first = await drill({ key: BEST_SELLERS, cell, measure: "orders", at, pageSize: 2 });
    const second = await drill({
      key: BEST_SELLERS,
      cell,
      measure: "orders",
      at,
      page: 2,
      pageSize: 2,
    });
    // The total is the whole set, from the database, on every page — never the
    // length of the page.
    expect(first.total).toBe(5);
    expect(second.total).toBe(5);
    expect(first.records).toHaveLength(2);
    expect(second.records).toHaveLength(2);
    const seen = [...first.records, ...second.records].map((r) => r.orderNumber);
    expect(new Set(seen).size).toBe(4);
  });
});

// --- AC 10 and the input contract ------------------------------------------

describe("a report that offers no drill-through refuses cleanly (AC 10)", () => {
  it("404s rather than needing a field to say it has none", async () => {
    // Holding the report's own right, so the 404 is about the drill-through
    // rather than about the report — a 403 here would prove nothing.
    const reader = { ...actor, grants: [...actor.grants, "users.report"] };
    await expect(
      drill({ key: "people.customer_value", cell: {}, measure: "orders", at: "x", as: reader }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(getReport("people.customer_value")!.drillThrough).toBeUndefined();
  });

  it("refuses a measure the report does not offer for drilling", async () => {
    const entryId = await product("tray");
    await order({
      lines: [{ entryId, title: "Tray", quantity: 1, unitPriceCents: 900, netCents: 900 }],
    });
    const answer = await summary(BEST_SELLERS);
    await expect(
      drill({
        key: BEST_SELLERS,
        cell: { entryId, currency: "EUR" },
        measure: "units",
        at: answer.cache.cachedAt,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("refuses an undeclared cell key rather than widening the cell", async () => {
    const entryId = await product("bowl");
    await order({
      lines: [{ entryId, title: "Bowl", quantity: 1, unitPriceCents: 900, netCents: 900 }],
    });
    const answer = await summary(BEST_SELLERS);
    await expect(
      drill({
        key: BEST_SELLERS,
        cell: { entryId, currency: "EUR", title: "Bowl" },
        measure: "orders",
        at: answer.cache.cachedAt,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("refuses an incomplete cell — half a cell selects more than the caller opened", async () => {
    const entryId = await product("cup");
    await order({
      lines: [{ entryId, title: "Cup", quantity: 1, unitPriceCents: 900, netCents: 900 }],
    });
    const answer = await summary(BEST_SELLERS);
    await expect(
      drill({
        key: BEST_SELLERS,
        cell: { entryId },
        measure: "orders",
        at: answer.cache.cachedAt,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
