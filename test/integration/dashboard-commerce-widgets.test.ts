import { beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { NO_CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { prisma, resetDatabase, seedOrderWorkflowForTest } from "../helpers/db.js";
import { getWidget } from "../../src/services/dashboard/widgets/registry.js";
import { resolveRange } from "../../src/services/dashboard/range.js";
import type {
  WidgetData,
  WidgetResolveContext,
} from "../../src/services/dashboard/widgets/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The widgets are the modules' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

const NOW = new Date("2026-08-12T12:00:00Z");

function ctx(): WidgetResolveContext {
  return {
    config: {},
    range: resolveRange(30, NOW, "UTC"),
    admin: {
      id: "a",
      capabilities: NO_CAPABILITIES,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: [],
    },
    reach: { organizationId: ROOT_ORGANIZATION_ID, orgScope: "all_orgs" },
    now: NOW,
  };
}

async function resolve(key: string): Promise<WidgetData> {
  const def = getWidget(key);
  if (!def) throw new Error(`widget ${key} not registered`);
  return def.resolve(ctx());
}

function daysAgo(n: number): Date {
  return new Date(NOW.getTime() - n * 86_400_000);
}

let orderSeq = 0;
async function order(status: string, paidAt: Date | null, totalCents: number): Promise<void> {
  orderSeq += 1;
  await prisma.order.create({
    data: {
      orderNumber: `DEMO-2026-${String(orderSeq).padStart(4, "0")}`,
      email: "buyer@x.com",
      stateKey: status,
      paidAt,
      subtotalCents: totalCents,
      totalCents,
      netCents: Math.round(totalCents / 1.22),
      vatCents: totalCents - Math.round(totalCents / 1.22),
      createdAt: paidAt ?? NOW,
    },
  });
}

beforeEach(async () => {
  await resetDatabase();
  // The state list the widgets group by is data now (M29 T29.13).
  await seedOrderWorkflowForTest();
});

async function seedOrders(): Promise<void> {
  await order("paid", daysAgo(0), 10000);
  await order("delivered", daysAgo(5), 5000);
  await order("pending_payment", null, 9999); // unpaid → excluded from revenue
  await order("refunded", daysAgo(0), 3000); // refunded → excluded
  await order("paid", daysAgo(40), 2000); // previous period
}

async function seedSubmissions(): Promise<void> {
  const form = await prisma.form.create({ data: { slug: "contact", title: "Contact us" } });
  await prisma.formSubmission.create({
    data: {
      formId: form.id,
      contactEmail: "l1@x.com",
      valuesJson: {},
      isRead: false,
      status: "NEW",
      ipAddress: "203.0.113.1",
      createdAt: daysAgo(0),
    },
  });
  await prisma.formSubmission.create({
    data: {
      formId: form.id,
      contactEmail: "l2@x.com",
      valuesJson: {},
      isRead: false,
      status: "NEW",
      createdAt: daysAgo(2),
    },
  });
  await prisma.formSubmission.create({
    data: {
      formId: form.id,
      contactEmail: "l3@x.com",
      valuesJson: {},
      isRead: true,
      status: "CLOSED", // read + not NEW
      createdAt: daysAgo(1),
    },
  });
}

describe("Sales/Orders + Leads/Forms widgets (M19 T19.5)", () => {
  it("sales.revenue sums only settled orders in range with a prior-period delta", async () => {
    await seedOrders();
    const data = await resolve("sales.revenue");
    if (data.kind !== "stat") throw new Error("expected stat");
    expect(data.value).toBe(15000); // 10000 + 5000; unpaid + refunded excluded
    expect(data.delta).toBe(13000); // 15000 - 2000 (previous period)
    expect(data.unit).toBe("minor_units");
  });

  it("orders.by_status counts every status (zeros included)", async () => {
    await seedOrders();
    const data = await resolve("orders.by_status");
    if (data.kind !== "list") throw new Error("expected list");
    const byStatus = Object.fromEntries(data.items.map((i) => [i.status, i.count]));
    expect(byStatus.paid).toBe(2);
    expect(byStatus.delivered).toBe(1);
    expect(byStatus.refunded).toBe(1);
    expect(byStatus.shipped).toBe(0); // present, zero
    // Every CONFIGURED state, not a fixed enum — the seeded workflow has eight.
    expect(Object.keys(byStatus)).toHaveLength(8);
  });

  it("sales.timeseries returns a zero-filled per-day revenue series", async () => {
    await seedOrders();
    const data = await resolve("sales.timeseries");
    if (data.kind !== "timeseries") throw new Error("expected timeseries");
    expect(data.series).toHaveLength(30);
    expect(data.series.reduce((a, b) => a + b.v, 0)).toBe(15000); // only in-range settled
  });

  it("leads.unread counts unread + reports the NEW-status count", async () => {
    await seedSubmissions();
    const data = await resolve("leads.unread");
    if (data.kind !== "stat") throw new Error("expected stat");
    expect(data.value).toBe(2); // isRead=false
    expect(data.delta).toBe(2); // status=NEW
  });

  it("forms.submissions_timeseries returns a zero-filled per-day series", async () => {
    await seedSubmissions();
    const data = await resolve("forms.submissions_timeseries");
    if (data.kind !== "timeseries") throw new Error("expected timeseries");
    expect(data.series).toHaveLength(30);
    expect(data.series.reduce((a, b) => a + b.v, 0)).toBe(3);
  });

  it("leads.recent lists newest-first with form + status + IP", async () => {
    await seedSubmissions();
    const data = await resolve("leads.recent");
    if (data.kind !== "list") throw new Error("expected list");
    expect(data.items[0]).toMatchObject({ form: "Contact us", ip: "203.0.113.1", status: "NEW" });
    expect(data.items).toHaveLength(3);
  });
});
