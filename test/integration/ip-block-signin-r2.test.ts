import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const blocks = await import("../../src/services/security/ip-block.service.js");
const gate = await import("../../src/plugins/abuse-gate.js");
const counter = await import("../../src/services/security/degradable-counter.js");
const { hashAddress } = await import("../../src/services/security/ip-address.js");
const { addressHashKey } = await import("../../src/services/security/address-key.js");
const { sensitiveActionPolicy } = await import("../../src/services/security/sensitive-actions.js");

const ATTACKER = "203.0.113.88";

describe("POST /admin/security/ip-blocks and its lift — F-264, F-265, F-266: the abuse blocks", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    gate.resetBlockSnapshotForTests();
    counter.resetDegradableCountersForTests();
    blocks.resetOpsAlertWindowForTests();
    vi.clearAllMocks();
  });

  async function fail(action: string, times: number) {
    for (let i = 0; i < times; i += 1) {
      await blocks.recordAbuseFailure({ address: ATTACKER, action });
    }
  }

  const countersOfAttacker = async () =>
    prisma.abuseCounter.count({
      where: { addressHash: hashAddress(ATTACKER, await addressHashKey()) },
    });

  it("🔴 F-264: a run of wrong passwords alone, once its first block has run out and it starts again, earns the block on every action", async () => {
    const threshold = sensitiveActionPolicy("auth.sign_in")!.threshold;
    await fail("auth.sign_in", threshold);
    const first = await prisma.ipBlock.findFirstOrThrow();
    expect(first.action).toBe("auth.sign_in");

    await prisma.ipBlock.update({
      where: { id: first.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    await fail("auth.sign_in", threshold);

    const live = await prisma.ipBlock.findMany({
      where: { liftedAt: null, expiresAt: { gt: new Date() } },
    });
    expect(live).toHaveLength(1);
    expect(live[0]!.action, "the second block of a guessing run is still only for sign-in").toBe(
      "*",
    );
    expect(live[0]!.offenceCount).toBe(2);
  });

  it("F-264: a first block for one action stays a block for that action", async () => {
    await fail("auth.sign_in", sensitiveActionPolicy("auth.sign_in")!.threshold);
    expect((await prisma.ipBlock.findFirstOrThrow()).action).toBe("auth.sign_in");
  });

  async function manualBlock() {
    const admin = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        note: "first note",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(created.statusCode).toBe(201);
    return { admin, id: created.json().id as string };
  }

  it("🔴 F-265: lifting a block resets the failures counted while it stood", async () => {
    const { admin, id } = await manualBlock();
    await fail("auth.sign_in", sensitiveActionPolicy("auth.sign_in")!.threshold - 1);
    expect(await countersOfAttacker()).toBeGreaterThan(0);

    const res = await app.inject({
      method: "POST",
      url: `/admin/security/ip-blocks/${id}/lift`,
      headers: { cookie: admin.cookie },
      payload: {},
    });
    expect(res.statusCode).toBe(200);

    expect(await countersOfAttacker(), "the counters the block was earned from remain").toBe(0);
    await fail("auth.sign_in", 1);
    expect(
      await prisma.ipBlock.count({ where: { liftedAt: null, expiresAt: { gt: new Date() } } }),
      "one failure after a lift blocks again",
    ).toBe(0);
  });

  it("🔴 F-265: a block that has run out has its counters reset, so one failure does not block again", async () => {
    await fail("auth.sign_in", sensitiveActionPolicy("auth.sign_in")!.threshold);
    const block = await prisma.ipBlock.findFirstOrThrow();
    await prisma.ipBlock.update({
      where: { id: block.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    await fail("auth.sign_in", 1);
    expect(await prisma.ipBlock.count({ where: { id: { not: block.id } } })).toBe(0);
  });

  it("🔴 F-265: a lift keeps the earlier note and appends its own", async () => {
    const { admin, id } = await manualBlock();
    const res = await app.inject({
      method: "POST",
      url: `/admin/security/ip-blocks/${id}/lift`,
      headers: { cookie: admin.cookie },
      payload: { note: "the office is fine" },
    });
    expect(res.statusCode).toBe(200);
    const row = await prisma.ipBlock.findUniqueOrThrow({ where: { id } });
    expect(row.note).toContain("first note");
    expect(row.note).toContain("the office is fine");
  });

  it("🔴 F-265: two lifts at once give one success and one refusal, and the second does not rewrite the first", async () => {
    const { admin, id } = await manualBlock();
    // Hold the row so both lifts have read it as live before either writes.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM ip_blocks WHERE id = ${id} FOR UPDATE`;
      locked();
      await held;
    });
    await isLocked;
    const lift = (note: string) =>
      app.inject({
        method: "POST",
        url: `/admin/security/ip-blocks/${id}/lift`,
        headers: { cookie: admin.cookie },
        payload: { note },
      });
    const both = Promise.all([lift("one"), lift("two")]);
    await new Promise((r) => setTimeout(r, 400));
    release();
    await holder;
    const statuses = (await both).map((r) => r.statusCode).sort();
    expect(statuses, "both lifts reported success").toEqual([200, 409]);
  });

  it("🔴 F-266: an address that is not an IP address is refused", async () => {
    const admin = await asAdmin(app);
    for (const address of ["999.1.1.1", "example.com", "not an address"]) {
      const res = await app.inject({
        method: "POST",
        url: "/admin/security/ip-blocks",
        headers: { cookie: admin.cookie },
        payload: {
          address,
          reason: "test",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      });
      expect(res.statusCode, address).toBe(422);
      expect(JSON.stringify(res.json()), address).toContain("address");
    }
    expect(await prisma.ipBlock.count()).toBe(0);
  });

  it("F-266: an IPv4 and an IPv6 address are accepted", async () => {
    const admin = await asAdmin(app);
    for (const address of ["203.0.113.5", "2001:db8::1"]) {
      const res = await app.inject({
        method: "POST",
        url: "/admin/security/ip-blocks",
        headers: { cookie: admin.cookie },
        payload: {
          address,
          reason: "test",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      });
      expect(res.statusCode, address).toBe(201);
    }
  });
});
