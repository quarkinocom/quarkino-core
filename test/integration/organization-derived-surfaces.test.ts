import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The derived surfaces disclose nothing across organisations (M33 T33.5c).
 *
 * The leakage matrix next door proves the LISTS. This proves the things that
 * disclose without returning a row: a revenue total, a status count, a search
 * result count, a report's sums. Those are the subtle ones — a tile reading
 * "€4,200" or a search saying "3 results" is a true statement about rows the
 * viewer may not read, and no list endpoint anywhere returned them.
 *
 * Every case asserts a NUMBER, not the absence of a row, and every case has a
 * counterfactual: the same read from B's side must see B's figure, so a test
 * that passes because the query returned nothing at all cannot pass here.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const commerce = await import("../../src/repositories/dashboard/dashboard-commerce.repository.js");
const ops = await import("../../src/repositories/dashboard/dashboard-ops.repository.js");
const { taxReport } = await import("../../src/services/reports/tax-report.service.js");
const { adminSearch } = await import("../../src/services/admin-search/admin-search.service.js");
const { entitySource } = await import("../../src/services/i18n/translatable-registry.js");
const deskSearch = await import("../../src/services/helpdesk/search/desk-search.service.js");
// The search providers and the translatable types are the modules' (M76 D76.4,
// T76.2): this file calls the services with no app, so it composes them.
const { composeFirstParty } = await import("../helpers/composition.js");
await composeFirstParty();

const uid = () => Math.random().toString(36).slice(2, 10);

let orgA: string;
let orgB: string;
let typeId: string;

const SINCE = new Date("2020-01-01T00:00:00Z");
const UNTIL = new Date("2030-01-01T00:00:00Z");

/** One paid order worth `cents`, in `organizationId`. */
async function paidOrder(organizationId: string, cents: number) {
  return prisma.order.create({
    data: {
      organizationId,
      orderNumber: `O-${uid()}`,
      email: `o-${uid()}@x.com`,
      stateKey: "processing",
      paidAt: new Date("2024-06-01T00:00:00Z"),
      currency: "EUR",
      subtotalCents: cents,
      totalCents: cents,
      netCents: cents,
      vatCents: 0,
    },
  });
}

async function publishedEntry(organizationId: string) {
  return prisma.entry.create({
    data: {
      organizationId,
      contentTypeId: typeId,
      title: `E-${uid()}`,
      slug: `e-${uid()}`,
      urlEncode: `e-${uid()}`,
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
    },
  });
}

beforeEach(async () => {
  await resetDatabase();
  orgA = (await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } })).id;
  orgB = (await prisma.organization.create({ data: { key: `b-${uid()}`, name: "B" } })).id;
  typeId = (
    await prisma.contentType.create({
      data: { key: `t-${uid()}`, name: "T", kind: "COLLECTION" },
    })
  ).id;
  // The revenue aggregates resolve which states count from the workflow, so a
  // state in a revenue CATEGORY has to exist or every total is legitimately 0
  // and the test proves nothing.
  await prisma.orderState.create({
    data: { key: "processing", name: "Processing", category: "PROCESSING", paid: true },
  });
});

describe("dashboard aggregates cover one organisation only (AC1)", () => {
  it("revenue: A's total is A's money, and B's is B's", async () => {
    await paidOrder(orgA, 1000);
    await paidOrder(orgB, 7777);

    expect(await commerce.revenueByCurrency(SINCE, UNTIL, orgA)).toEqual(new Map([["EUR", 1000]]));
    // The counterfactual. Without it, a narrowing bug that returned zero for
    // everyone would pass the assertion above.
    expect(await commerce.revenueByCurrency(SINCE, UNTIL, orgB)).toEqual(new Map([["EUR", 7777]]));
  });

  it("revenue per day: the raw-SQL aggregate narrows too", async () => {
    await paidOrder(orgA, 1000);
    await paidOrder(orgB, 7777);

    const a = await commerce.revenuePerDayByCurrency(SINCE, UNTIL, orgA, "UTC");
    const b = await commerce.revenuePerDayByCurrency(SINCE, UNTIL, orgB, "UTC");
    expect([...a.get("EUR")!.values()]).toEqual([1000]);
    expect([...b.get("EUR")!.values()]).toEqual([7777]);
  });

  it("order counts by status count only the acting organisation's orders", async () => {
    await paidOrder(orgA, 1);
    await paidOrder(orgB, 1);
    await paidOrder(orgB, 1);

    const a = await commerce.ordersByStatus(orgA);
    const b = await commerce.ordersByStatus(orgB);
    expect(a.find((r) => r.status === "processing")?.count).toBe(1);
    expect(b.find((r) => r.status === "processing")?.count).toBe(2);
  });

  it("recent orders and pending fulfilment never name another organisation's order", async () => {
    const mine = await paidOrder(orgA, 1);
    const theirs = await paidOrder(orgB, 1);

    const rows = await commerce.recentOrders(50, orgA);
    const numbers = rows.map((r) => r.orderNumber);
    expect(numbers).toContain(mine.orderNumber);
    expect(numbers).not.toContain(theirs.orderNumber);
    expect(await commerce.pendingFulfillmentOrders(orgA)).toBe(1);
    expect(await commerce.pendingFulfillmentOrders(orgB)).toBe(1);
  });

  it("content status counts cover one organisation", async () => {
    await publishedEntry(orgA);
    await publishedEntry(orgB);
    await publishedEntry(orgB);

    expect((await ops.contentByStatus(new Date(), orgA)).published).toBe(1);
    expect((await ops.contentByStatus(new Date(), orgB)).published).toBe(2);
    expect(await ops.recentPublished(50, orgA)).toHaveLength(1);
  });
});

describe("the tax report totals one organisation's money (AC1, AC5)", () => {
  it("A's report sums A's orders and B's sums B's", async () => {
    await paidOrder(orgA, 1000);
    await paidOrder(orgB, 7777);

    const a = await taxReport({
      from: SINCE,
      to: UNTIL,
      granularity: "month",
      organizationId: orgA,
    });
    const b = await taxReport({
      from: SINCE,
      to: UNTIL,
      granularity: "month",
      organizationId: orgB,
    });
    const gross = (r: { groups: { grossMinor: number }[] }) =>
      r.groups.reduce((n, g) => n + g.grossMinor, 0);
    expect(gross(a)).toBe(1000);
    expect(gross(b)).toBe(7777);
  });
});

describe("admin search discloses neither rows nor counts across organisations (AC2)", () => {
  const CAPS = new Set(["orders:manage"]) as never;
  const viewer = { roleIds: [], isSuperAdmin: true } as never;
  const SEARCHER = { userId: "searcher", locale: "en" };

  it("the result count is as narrow as the results", async () => {
    // The same searchable token in both organisations, so a provider that did
    // not narrow would match all three.
    const token = `zz${uid()}`;
    await prisma.order.create({
      data: {
        organizationId: orgA,
        orderNumber: `${token}-A`,
        email: `a@x.com`,
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    });
    for (const n of [1, 2]) {
      await prisma.order.create({
        data: {
          organizationId: orgB,
          orderNumber: `${token}-B${n}`,
          email: `b@x.com`,
          subtotalCents: 0,
          totalCents: 0,
          netCents: 0,
          vatCents: 0,
        },
      });
    }

    const a = await adminSearch({ q: token }, CAPS, viewer, orgA, SEARCHER);
    const b = await adminSearch({ q: token }, CAPS, viewer, orgB, SEARCHER);

    // The count IS the disclosure — assert it, not just the rows.
    expect(a.total).toBe(1);
    expect(b.total).toBe(2);
    const titles = a.groups.flatMap((g) => g.hits.map((h) => h.title));
    expect(titles).toEqual([`${token}-A`]);
  });
});

describe("the helpdesk's search and tiles disclose neither rows nor counts across organisations (#182 C13)", () => {
  const { deskTileCount } = deskSearch;

  /** An overseer of `organizationId` through a membership, as the helpdesk scopes one. */
  async function overseerOf(organizationId: string) {
    const role = await prisma.role.create({
      data: {
        key: `hd_${uid()}`,
        name: "Lead",
        level: 40,
        capabilities: {
          create: [
            { capability: "helpdesk:work", scope: null },
            { capability: "helpdesk:oversee", scope: null },
          ],
        },
      },
    });
    const user = await prisma.user.create({ data: { email: `op-${uid()}@x.test`, role: "ADMIN" } });
    await prisma.membership.create({ data: { userId: user.id, organizationId, roleId: role.id } });
    return user.id;
  }

  it("the search's count and the open tile are each organisation's own", async () => {
    const token = `hd${uid()}`;
    const open = (organizationId: string) =>
      prisma.helpdeskConversation.create({
        data: {
          organizationId,
          channel: "portal",
          requesterName: token,
          requesterEmail: `r-${uid()}@x.test`,
        },
      });
    await open(orgA);
    await open(orgB);
    await open(orgB);
    const [opA, opB] = [await overseerOf(orgA), await overseerOf(orgB)];
    const CAPS = new Set(["helpdesk:work", "helpdesk:oversee"]) as never;
    const viewer = { kind: "admin", roleIds: [], capabilities: CAPS } as never;
    const types = "helpdesk_conversations";

    const a = await adminSearch({ q: token, types }, CAPS, viewer, orgA, {
      userId: opA,
      locale: "en",
    });
    const b = await adminSearch({ q: token, types }, CAPS, viewer, orgB, {
      userId: opB,
      locale: "en",
    });
    expect(a.total, "the helpdesk's search counted another organisation's conversations").toBe(1);
    expect(b.total).toBe(2);
    expect(
      await deskTileCount("open", opA, orgA),
      "the helpdesk's open tile counted another organisation's conversations",
    ).toBe(1);
    expect(await deskTileCount("open", opB, orgB)).toBe(2);
    // Acting in an organisation one is not a member of reaches nothing.
    expect(await deskTileCount("open", opA, orgB)).toBe(0);
  });
});

describe("i18n coverage counts one organisation's rows (AC1)", () => {
  it("loadAll for a scoped entity type returns only the acting organisation's rows", async () => {
    await prisma.form.create({ data: { organizationId: orgA, slug: `f-${uid()}`, title: "A" } });
    await prisma.form.create({ data: { organizationId: orgB, slug: `f-${uid()}`, title: "B" } });
    await prisma.form.create({ data: { organizationId: orgB, slug: `f-${uid()}`, title: "B2" } });

    const source = entitySource("form")!;
    expect(await source.loadAll(orgA)).toHaveLength(1);
    expect(await source.loadAll(orgB)).toHaveLength(2);
  });

  it("loadOne answers 'not found' for another organisation's row, not the row", async () => {
    const mine = await prisma.form.create({
      data: { organizationId: orgA, slug: `f-${uid()}`, title: "A" },
    });
    const source = entitySource("form")!;
    expect(await source.loadOne(mine.id, orgA)).not.toBeNull();
    // Null, not a row — the same answer an id that does not exist gets, which
    // is the answer that does not confirm the row is real.
    expect(await source.loadOne(mine.id, orgB)).toBeNull();
  });
});
