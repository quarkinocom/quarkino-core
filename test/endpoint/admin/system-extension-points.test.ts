import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { asAdmin, asDeveloper, asGuest } = await import("../../helpers/actors.js");
const { slotCatalogue } = await import("../../../src/modules/composition.js");
const { firstPartyComposition } = await import("../../../src/modules/first-party-units.js");

/**
 * The first-party catalogue: the kernel's slots and those its modules declare
 * (M76 D76.8). An instance lists it whatever it runs: a module that is off is
 * still known, and its slots are listed empty.
 */
const CATALOGUE = slotCatalogue(firstPartyComposition()).map((info) => info.slot);

/**
 * GET /admin/system/extension-points — what the running app composed (M74
 * T74.5 AC6, IDEA-72.1 #1199).
 * Scenarios: docs/endpoints/scenarios/admin-system/GET_admin_system_extension_points.md
 *
 * Two apps: every module, and content alone. The first shows the endpoint
 * can see commerce's and engagement's entries; the second that it reports
 * what THIS app composed, with neither of theirs.
 */

interface Slot {
  slot: string;
  status: "open" | "planned";
  entries: { key: string; owner: string }[] | null;
}

let all: FastifyInstance;
let contentOnly: FastifyInstance;
beforeAll(async () => {
  all = await buildApp({ modules: "all" });
  contentOnly = await buildApp({ modules: ["content"] });
  await Promise.all([all.ready(), contentOnly.ready()]);
});
afterAll(async () => Promise.all([all.close(), contentOnly.close()]));

async function slotsOf(app: FastifyInstance): Promise<Slot[]> {
  const { cookie } = await asDeveloper(app);
  const res = await app.inject({
    method: "GET",
    url: "/admin/system/extension-points",
    headers: { cookie },
  });
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  return res.json().slots as Slot[];
}

const owners = (slots: Slot[]) =>
  new Set(slots.flatMap((slot) => (slot.entries ?? []).map((e) => e.owner)));

describe("GET /admin/system/extension-points", () => {
  it("S1 lists every slot of the catalogue, with entries for an open one and none for a planned one", async () => {
    const slots = await slotsOf(all);
    expect(slots.map((slot) => slot.slot)).toEqual(CATALOGUE);
    for (const slot of slots) {
      if (slot.status === "open") expect(Array.isArray(slot.entries), slot.slot).toBe(true);
      else expect(slot.entries, slot.slot).toBeNull();
    }
    const byName = new Map(slots.map((slot) => [slot.slot, slot]));
    expect(byName.get("referenceData")!.entries!.length).toBeGreaterThan(0);
    expect(byName.get("recipes")!.entries!.length).toBeGreaterThan(0);
    const seen = owners(slots);
    for (const owner of ["kernel", "content", "commerce", "engagement"]) {
      expect(seen.has(owner), owner).toBe(true);
    }
  });

  it("S2 reports what this app composed: a disabled module's entries are absent (AC6)", async () => {
    const slots = await slotsOf(contentOnly);
    expect(slots.map((slot) => slot.slot)).toEqual(CATALOGUE);
    const seen = owners(slots);
    expect(seen.has("commerce")).toBe(false);
    expect(seen.has("engagement")).toBe(false);
    expect(seen.has("content")).toBe(true);
    expect(seen.has("kernel")).toBe(true);
  });

  it("S4 lists the catalogue: every point of every kind, with its stability and version (M76 T76.7)", async () => {
    const pointsOf = async (app: FastifyInstance) => {
      const { cookie } = await asDeveloper(app);
      const res = await app.inject({
        method: "GET",
        url: "/admin/system/extension-points",
        headers: { cookie },
      });
      return res.json().points as {
        id: string;
        kind: string;
        owner: string;
        stability: string;
        since: string;
        deprecatedIn: string | null;
        replacement: string | null;
      }[];
    };
    const points = await pointsOf(all);
    expect([...new Set(points.map((point) => point.kind))].sort()).toEqual([
      "decoratable",
      "event",
      "filter",
      "slot",
      "strategy",
    ]);
    expect(points.find((point) => point.id === "commerce.order.placed")).toEqual({
      id: "commerce.order.placed",
      kind: "event",
      owner: "commerce",
      stability: "experimental",
      since: "1.0.0",
      deprecatedIn: null,
      replacement: null,
    });
    const open = (await slotsOf(all)).filter((slot) => slot.status === "open");
    expect(points.filter((point) => point.kind === "slot")).toHaveLength(open.length);
    // What a module may be written against is what the instance knows, enabled or not.
    expect((await pointsOf(contentOnly)).map((point) => point.id)).toEqual(
      points.map((point) => point.id),
    );
  });

  it("🔒 S3 refuses a guest, an ordinary admin and a super_admin (AC6, AC2)", async () => {
    const url = "/admin/system/extension-points";
    const as = async (cookie?: string) =>
      (await all.inject({ method: "GET", url, headers: cookie ? { cookie } : {} })).statusCode;
    expect(await as(asGuest().cookie)).toBe(401);
    expect(await as((await asAdmin(all, ["settings:manage"])).cookie)).toBe(403);
    expect(await as((await asAdmin(all)).cookie)).toBe(403);
  });
});
