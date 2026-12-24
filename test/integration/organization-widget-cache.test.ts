import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One organisation's dashboard tile is never served from another's cache
 * (M33 T33.5c).
 *
 * This is the half of the fix that no query looks wrong for. Every widget
 * resolver now narrows by the acting organisation, so the VALUE it computes is
 * one organisation's answer — but the cache key it is stored under decides who
 * gets handed that value back. A key of `widget:config:days` means the first
 * organisation to poll computes the number and every other one reads it out of
 * Redis, with the correct query in the source file and the leak in the cache.
 *
 * So the assertion is about the KEY, captured at the point the service writes
 * it: two organisations must never write to the same one.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/** Captures every key the service reads from or writes to. */
const cache = vi.hoisted(() => ({ written: [] as string[], read: [] as string[] }));
vi.mock("../../src/lib/cache/widget-cache.js", () => ({
  widgetCacheKey: (suffix: string) => `dash:w:${suffix}`,
  getCachedWidget: async (key: string) => {
    cache.read.push(key);
    return null; // always a miss, so the resolver runs and the key is written
  },
  setCachedWidget: async (key: string) => {
    cache.written.push(key);
  },
  DEFAULT_WIDGET_CACHE_TTL: 60,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolveSingleWidget } = await import("../../src/services/dashboard/dashboard.service.js");
const { resolveRange } = await import("../../src/services/dashboard/range.js");
const { CAPABILITIES } = await import("../../src/services/authz/capabilities.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The widgets are the modules' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

const uid = () => Math.random().toString(36).slice(2, 10);
const NOW = new Date("2024-06-15T00:00:00Z");

let orgA: string;
let orgB: string;

beforeEach(async () => {
  await resetDatabase();
  cache.written.length = 0;
  cache.read.length = 0;
  orgA = (await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } })).id;
  orgB = (await prisma.organization.create({ data: { key: `b-${uid()}`, name: "B" } })).id;
  await prisma.orderState.create({
    data: { key: "processing", name: "Processing", category: "PROCESSING", paid: true },
  });
});

/** Resolve one widget as an all-capability admin acting for `organizationId`. */
async function resolveFor(organizationId: string, key: string, grants: string[] = []) {
  return resolveSingleWidget(
    { id: "admin-1", capabilities: new Set(CAPABILITIES), organizationId, grants },
    key,
    null,
    resolveRange(30, NOW, "UTC"),
    "soft",
    NOW,
    "en",
  );
}

describe("the widget cache is per-organisation (M33 T33.5c)", () => {
  it("two organisations resolving the same widget use different cache keys", async () => {
    await resolveFor(orgA, "sales.revenue");
    await resolveFor(orgB, "sales.revenue");

    expect(cache.written).toHaveLength(2);
    const [a, b] = cache.written;
    expect(a).not.toBe(b);
    expect(a).toContain(orgA);
    expect(b).toContain(orgB);
  });

  it("the same organisation reuses its own key, so the cache still works", async () => {
    await resolveFor(orgA, "sales.revenue");
    await resolveFor(orgA, "sales.revenue");

    // Two writes (both were misses, by the mock), but to ONE key — the widget
    // is still cacheable; it is only partitioned.
    expect(new Set(cache.written).size).toBe(1);
    // And the read the second call made is the key the first call wrote.
    expect(cache.read).toContain(cache.written[0]);
  });

  it("the organisation is in the key of a widget that is not self-scoped", async () => {
    // The narrowing must not depend on a widget declaring anything about
    // itself: whether a resolver touches a scoped model is exactly the question
    // an author should not have to answer correctly for the cache to be safe.
    await resolveFor(orgA, "content.by_status");
    expect(cache.written[0]).toContain(orgA);
  });
});
