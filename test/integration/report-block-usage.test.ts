import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * Block type usage (M59 T59.7, #480).
 *
 * ## The first test is the unused type, deliberately
 *
 * The report exists to answer "which block types can we retire", and the only
 * row that answers it is the one for a type placed NOWHERE. A `GROUP BY` over
 * `entry_blocks` — the obvious way to count usage — cannot produce that row:
 * there is nothing to group. The report would be well-formed, every number in
 * it would be right, and it would be silent about exactly the types somebody
 * opened it to find. So that case is first, and the sabotage that turns the
 * outer join into an inner one is the one that has to fail.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks(), { transactionalEmailQueue: { add: vi.fn() } });
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { runDrillThrough } = await import("../../src/services/reports/drill-through.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { getReport } = await import("../../src/services/reports/registry.js");
const { CAPABILITIES } = await import("../../src/services/authz/capabilities.js");
const { expandAlias } = await import("../../src/services/authz/legacy-aliases.js");

const KEY = "catalog.block_usage";
const WINDOW = { from: "2026-03-01", to: "2026-03-31" };

const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
let actor: { id: string; organizationId: string; grants: string[] };
let pageType: string;

async function blockType(key: string): Promise<string> {
  const type = await prisma.contentType.create({
    data: { key: `${key}_${uid()}`, name: key, kind: "BLOCK" },
  });
  return type.id;
}

async function entry(organizationId = ROOT_ORGANIZATION_ID): Promise<string> {
  const row = await prisma.entry.create({
    data: {
      contentTypeId: pageType,
      slug: `p-${uid()}`,
      title: `Page ${uid()}`,
      status: "PUBLISHED",
      data: {},
      organizationId,
    },
  });
  return row.id;
}

/** One block placed on a page. A column is required, so each entry gets one. */
async function place(entryId: string, blockTypeId: string, times = 1) {
  const row = await prisma.entryRow.create({
    data: { parentEntryId: entryId, shape: "12", sortOrder: 0 },
  });
  const column = await prisma.entryColumn.create({
    data: { rowId: row.id, sortOrder: 0, width: 12 },
  });
  for (let i = 0; i < times; i += 1) {
    await prisma.entryBlock.create({
      data: {
        parentEntryId: entryId,
        blockTypeId,
        columnId: column.id,
        sortOrder: i,
        data: {},
      },
    });
  }
}

function run(opts: { as?: typeof actor; filters?: Record<string, unknown> } = {}) {
  return runReport(
    { key: KEY, ...WINDOW, filters: opts.filters ?? {}, refresh: "hard" },
    opts.as ?? actor,
  );
}

const row = (rows: Record<string, unknown>[], key: string) =>
  rows.find((r) => String(r.blockTypeKey).startsWith(key))!;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "inventory");
  const user = await prisma.user.create({
    data: { email: `reporter-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = {
    id: user.id,
    organizationId: ROOT_ORGANIZATION_ID,
    grants: ["content_types.report", "content_types.view"],
  };
  const type = await prisma.contentType.create({
    data: { key: `page_${uid()}`, name: "Page", kind: "COLLECTION" },
  });
  pageType = type.id;
});

describe("🔴 the unused type is the row the report exists for (AC 1)", () => {
  it("lists a block type nobody has placed, with a count of zero", async () => {
    const retired = await blockType("ancient_marquee");
    void retired;
    const used = await blockType("hero");
    await place(await entry(), used);

    const result = await run();
    // A GROUP BY over entry_blocks cannot produce this row at all.
    expect(row(result.rows, "ancient_marquee")).toMatchObject({
      uses: 0,
      entries: 0,
      deletable: "yes",
    });
    expect(row(result.rows, "hero")).toMatchObject({ uses: 1, deletable: "no" });
    expect(result.meta).toMatchObject({ blockTypes: 2, unused: 1 });
  });

  it("lists every block type when NOTHING is placed anywhere", async () => {
    await blockType("a_type");
    await blockType("b_type");
    const result = await run();
    // The empty-composition instance: three rows would be zero under a
    // usage-table scan, and this is the state a fresh install is in.
    expect(result.rows).toHaveLength(2);
    expect(result.rows.every((r) => r.uses === 0)).toBe(true);
  });

  it("shortlists the unused ones on request", async () => {
    await blockType("unused_one");
    const used = await blockType("used_one");
    await place(await entry(), used);
    const shortlist = await run({ filters: { unusedOnly: true } });
    expect(shortlist.rows.map((r) => r.deletable)).toEqual(["yes"]);
    // `meta` still describes the whole set, so the shortlist has a denominator.
    expect(shortlist.meta).toMatchObject({ blockTypes: 2, unused: 1 });
  });

  it("counts only BLOCK types — a page is not a block", async () => {
    await blockType("section");
    const result = await run();
    expect(result.rows).toHaveLength(1);
  });
});

describe("placements and entries are different questions (AC 4)", () => {
  it("tells a type used once on many pages from one used many times on one", async () => {
    const spread = await blockType("spread");
    const stacked = await blockType("stacked");
    for (let i = 0; i < 5; i += 1) await place(await entry(), spread, 1);
    await place(await entry(), stacked, 5);

    const result = await run();
    // Five placements either way, and a completely different retirement
    // conversation: five pages to edit, or one.
    expect(row(result.rows, "spread")).toMatchObject({ uses: 5, entries: 5 });
    expect(row(result.rows, "stacked")).toMatchObject({ uses: 5, entries: 1 });
  });
});

describe("what the number implies (AC 3)", () => {
  it("says in its own description that a used type cannot be deleted", () => {
    const def = getReport(KEY)!;
    // The reader meets the refusal where they meet the number, in their own words
    // and not the schema's (#362).
    expect(def.description).toMatch(/The database refuses it/);
    expect(def.description).toMatch(/cannot be deleted/);
    expect(def.columns.map((c) => c.key)).toContain("deletable");
  });

  it("refuses the deletion the report predicts", async () => {
    const used = await blockType("held");
    await place(await entry(), used);
    expect(row((await run()).rows, "held")).toMatchObject({ deletable: "no" });
    // The report's claim, checked against the database rather than restated.
    await expect(prisma.contentType.delete({ where: { id: used } })).rejects.toBeTruthy();
  });
});

describe("where it is used (AC 2)", () => {
  it("names the entries, bounded and paginated, under either measure", async () => {
    const type = await blockType("named");
    const first = await entry();
    await place(first, type, 3);
    await place(await entry(), type, 1);

    const summary = await run();
    const cell = row(summary.rows, "named");
    expect(cell).toMatchObject({ uses: 4, entries: 2 });

    const drill = await runDrillThrough(
      {
        key: KEY,
        ...WINDOW,
        cell: { blockTypeKey: cell.blockTypeKey as string },
        measure: "entries",
        at: summary.cache!.cachedAt,
        pageSize: 1,
      },
      actor,
    );
    expect(drill.reconstructed).toBe(true);
    expect(drill.total).toBe(2);
    expect(drill.records).toHaveLength(1);
    // Entry grain: the busiest page first, with its own placement count.
    expect(drill.records[0]).toMatchObject({ entryId: first, blocks: 3 });

    const byUses = await runDrillThrough(
      {
        key: KEY,
        ...WINDOW,
        cell: { blockTypeKey: cell.blockTypeKey as string },
        measure: "uses",
        at: summary.cache!.cachedAt,
      },
      actor,
    );
    // The SAME page, under the placement-grain number — served only because
    // the engine recomputed 4 and the cell claimed 4.
    expect(byUses.reconstructed).toBe(true);
    expect(byUses.records).toHaveLength(2);
  });

  it("refuses the record page to somebody who may only read the count", async () => {
    const type = await blockType("gated");
    await place(await entry(), type);
    const summary = await run();
    const cell = row(summary.rows, "gated");

    // Holds the report's own right and NOT the record right — the only check
    // this actor fails is the one under test.
    const counter = { ...actor, grants: ["content_types.report"] };
    await expect(
      runDrillThrough(
        {
          key: KEY,
          ...WINDOW,
          cell: { blockTypeKey: cell.blockTypeKey as string },
          measure: "uses",
          at: summary.cache!.cachedAt,
        },
        counter,
      ),
    ).rejects.toMatchObject({ messageKey: "auth.you_do_not_have_permission_to" });
  });
});

describe("🔒 scope and reachability", () => {
  it("counts only this organisation's placements, and still lists the type", async () => {
    const other = await prisma.organization.create({
      data: { id: `org_${uid()}`, key: `k_${uid()}`, name: "Other" },
    });
    const shared = await blockType("shared");
    await place(await entry(other.id), shared);

    const mine = await run();
    // Zero HERE, and present — which is the join direction doing its job for a
    // second reason: a tenant who has never used a type must still see it.
    expect(row(mine.rows, "shared")).toMatchObject({ uses: 0, entries: 0 });

    // The instance-wide reader sees the placement, and is the only caller who
    // can act on it: `Restrict` is refused by ANY organisation's placement.
    const global = { ...actor, grants: ["content_types.report:all_orgs"] };
    expect(row((await run({ as: global })).rows, "shared")).toMatchObject({ uses: 1 });
  });

  it("refuses an actor without the report's permission — as an unknown key would be", async () => {
    // 🔴 The catalogue's own 404 rather than a 403 (#998). `listReports`
    // publishes only what the caller's grants cover, so the set of keys they
    // may NOT run is withheld there; a refusal here that says "it exists, but
    // no" hands that set back one guess at a time.
    //
    // Which makes the premise load-bearing: the two refusals are now
    // indistinguishable, so without the line below a misspelt KEY passes this
    // test for the wrong reason.
    expect(getReport(KEY)).toBeDefined();
    await expect(run({ as: { ...actor, grants: ["inventory.report"] } })).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "report.unknown_report",
    });
  });

  it("is reachable by an operator who holds a coarse capability (#691)", () => {
    // A gate nobody can pass is indistinguishable from one that works, so the
    // permission is checked against the capability vocabulary rather than
    // assumed to be grantable.
    const holders = CAPABILITIES.filter((capability) =>
      expandAlias(capability).includes("content_types.report"),
    );
    expect(holders.length).toBeGreaterThan(0);
  });
});
