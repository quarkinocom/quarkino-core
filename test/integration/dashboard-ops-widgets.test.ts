import { beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { NO_CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { prisma, resetDatabase } from "../helpers/db.js";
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

beforeEach(resetDatabase);

async function seedContent(): Promise<void> {
  const type = await prisma.contentType.create({
    data: { key: "article", name: "Article", kind: "COLLECTION" },
  });
  const mk = (title: string, status: string, extra: Record<string, unknown> = {}) =>
    prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title,
        slug: title.toLowerCase().replace(/\s+/g, "-"),
        data: {},
        status: status as never,
        ...extra,
      },
    });
  await mk("Pub A", "PUBLISHED", { publishedAt: daysAgo(0) });
  await mk("Pub B", "PUBLISHED", { publishedAt: daysAgo(3) });
  await mk("Draft C", "DRAFT");
  await mk("Archived D", "ARCHIVED");
  await mk("Scheduled E", "DRAFT", { scheduledPublishAt: new Date(NOW.getTime() + 86_400_000) });
  await mk("Deleted F", "PUBLISHED", { publishedAt: daysAgo(1), deletedAt: NOW });
}

async function seedDeliveries(): Promise<void> {
  const base = {
    eventKey: "order.confirmation",
    channelType: "EMAIL_SMTP" as const,
    audience: "USER" as const,
  };
  await prisma.notificationDelivery.create({
    data: { ...base, recipient: "a@x.com", status: "FAILED", createdAt: daysAgo(1) },
  });
  await prisma.notificationDelivery.create({
    data: { ...base, recipient: "b@x.com", status: "FAILED", createdAt: daysAgo(2) },
  });
  await prisma.notificationDelivery.create({
    data: { ...base, recipient: "c@x.com", status: "SENT", createdAt: daysAgo(1) },
  });
  await prisma.notificationDelivery.create({
    data: { ...base, recipient: "d@x.com", status: "FAILED", createdAt: daysAgo(45) }, // out of range
  });
  // M51 T51.3b — an operator's own test send, in range and FAILED. Excluded,
  // because this figure answers "how is the shop serving customers" and an
  // operator checking a template is not a customer who did not get their email.
  await prisma.notificationDelivery.create({
    data: {
      ...base,
      recipient: "ops@x.com",
      status: "FAILED",
      isTest: true,
      createdAt: daysAgo(1),
    },
  });
}

async function seedAudit(): Promise<void> {
  await prisma.auditLog.create({
    data: {
      actorId: "admin-1",
      action: "user.deactivate",
      targetType: "user",
      targetId: "u1",
      createdAt: daysAgo(1),
    },
  });
  await prisma.auditLog.create({
    data: {
      actorId: null,
      action: "system.sweep",
      targetType: "entry",
      targetId: null,
      createdAt: daysAgo(0),
    },
  });
}

describe("Content + System/Ops widgets (M19 T19.6)", () => {
  it("content.by_status counts per status incl. scheduled, excludes soft-deleted", async () => {
    await seedContent();
    const data = await resolve("content.by_status");
    if (data.kind !== "list") throw new Error("expected list");
    const by = Object.fromEntries(data.items.map((i) => [i.label, i.value]));
    expect(by.Published).toBe(2); // deleted one excluded
    expect(by.Draft).toBe(2); // Draft C + Scheduled E (a DRAFT)
    expect(by.Archived).toBe(1);
    expect(by.Scheduled).toBe(1); // future scheduledPublishAt
  });

  it("content.recent_published lists published-only, newest-first, with type", async () => {
    await seedContent();
    const data = await resolve("content.recent_published");
    if (data.kind !== "list") throw new Error("expected list");
    const titles = data.items.map((i) => i.title);
    expect(titles).toEqual(["Pub A", "Pub B"]); // deleted excluded, newest first
    expect(data.items[0]).toMatchObject({ type: "article" });
  });

  it("system.readiness reports a check per dependency (DB + Redis), reusing the M9 probe", async () => {
    const data = await resolve("system.readiness");
    if (data.kind !== "status") throw new Error("expected status");
    const names = data.checks.map((c) => c.name);
    expect(names).toEqual(["Database", "Redis"]);
    // The test DB is up, so its check is ok (Redis may or may not be present).
    expect(data.checks.find((c) => c.name === "Database")).toMatchObject({
      state: "ok",
      latencyMs: expect.any(Number),
    });
  });

  it("system.notification_failures counts FAILED deliveries in range only", async () => {
    await seedDeliveries();
    const data = await resolve("system.notification_failures");
    if (data.kind !== "stat") throw new Error("expected stat");
    // Two in-range FAILED. SENT, out-of-range and the operator's TEST SEND are
    // all excluded — and the last of those is why the seed writes one.
    expect(data.value).toBe(2);
  });

  it("activity.audit_feed returns the newest actions with actor/action/target", async () => {
    await seedAudit();
    const data = await resolve("activity.audit_feed");
    if (data.kind !== "feed") throw new Error("expected feed");
    expect(data.events).toHaveLength(2);
    expect(data.events[0]).toMatchObject({
      actor: "system",
      action: "system.sweep",
      target: "entry",
    });
    expect(data.events[1]).toMatchObject({
      actor: "admin-1",
      action: "user.deactivate",
      target: "user:u1",
    });
  });
});
