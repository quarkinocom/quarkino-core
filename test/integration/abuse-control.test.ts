import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asGuest, asUser } = await import("../helpers/actors.js");
const blocks = await import("../../src/services/security/ip-block.service.js");
const gate = await import("../../src/plugins/abuse-gate.js");
const counter = await import("../../src/services/security/degradable-counter.js");
const { hashAddress } = await import("../../src/services/security/ip-address.js");
const { addressHashKey, ADDRESS_HASH_KEY, resetAddressHashKeyForTests } =
  await import("../../src/services/security/address-key.js");
const { CROSS_ACTION_THRESHOLD, sensitiveActionPolicy } =
  await import("../../src/services/security/sensitive-actions.js");

/**
 * Persistent abuse control (M47 T47.3a–d).
 *
 * The assertion that carries the whole group is the CROSS-ACTION one: an
 * attacker staying just under every individual threshold has done nothing that
 * any existing control can see, and that is the gap the milestone exists to
 * close. Everything else here is about making the control survivable — because
 * false positives are certain, not possible.
 */

const ATTACKER = "203.0.113.77";

describe("abuse control", () => {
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

  /** Drive `n` failures against one action, from one address. */
  async function fail(action: string, times: number, address = ATTACKER) {
    let lastBlockId: string | null = null;
    for (let i = 0; i < times; i += 1) {
      lastBlockId = (await blocks.recordAbuseFailure({ address, action })) ?? lastBlockId;
    }
    return lastBlockId;
  }

  const liveBlocks = () =>
    prisma.ipBlock.findMany({ where: { liftedAt: null, expiresAt: { gt: new Date() } } });

  // ---------------------------------------------------------------------------
  // T47.3a AC2 — a block without an expiry is impossible at the DATABASE level.
  // ---------------------------------------------------------------------------

  it("cannot store a block with no expiry, even out of band (AC2)", async () => {
    // Not "the service refuses one" — the COLUMN refuses one. A permanent block
    // is a support ticket that arrives months later with no context.
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO ip_blocks (id, address_hash, reason, expires_at, updated_at)
         VALUES ('b1', 'abc', 'test', NULL, NOW())`,
      ),
    ).rejects.toThrow();
  });

  it("cannot store a block targeting both an address and a range, or neither", async () => {
    for (const [hash, cidr] of [
      ["'abc'", "'203.0.113.0/24'"],
      ["NULL", "NULL"],
    ]) {
      await expect(
        prisma.$executeRawUnsafe(
          `INSERT INTO ip_blocks (id, address_hash, cidr, reason, expires_at, updated_at)
           VALUES ('b-${hash}-${cidr}', ${hash}, ${cidr}, 'test', NOW() + interval '1 hour', NOW())`,
        ),
      ).rejects.toThrow();
    }
  });

  // ---------------------------------------------------------------------------
  // T47.3b AC1 — crossing one action's threshold.
  // ---------------------------------------------------------------------------

  it("blocks after repeated failures against one action (AC1)", async () => {
    const policy = sensitiveActionPolicy("commerce.payment_attempt")!;
    await fail("commerce.payment_attempt", policy.threshold - 1);
    expect(await liveBlocks()).toHaveLength(0);

    await fail("commerce.payment_attempt", 1);
    const live = await liveBlocks();
    expect(live).toHaveLength(1);
    expect(live[0]!.action).toBe("commerce.payment_attempt");
    expect(live[0]!.createdByKind).toBe("SYSTEM");
    // The first step of the schedule, not a number from nowhere.
    const minutes = Math.round((live[0]!.expiresAt.getTime() - Date.now()) / 60_000);
    expect(minutes).toBeGreaterThanOrEqual(policy.escalation.minutes[0]! - 1);
    expect(minutes).toBeLessThanOrEqual(policy.escalation.minutes[0]!);
  });

  it("🔴 #84: failures crossing the threshold together create one block, not one each", async () => {
    const policy = sensitiveActionPolicy("commerce.payment_attempt")!;
    await fail("commerce.payment_attempt", policy.threshold - 1);

    // Every one of these sees the threshold crossed. Without a lock each also
    // sees no block yet, and each writes one: a duplicate that the next block
    // would count as an extra offence.
    const created = await Promise.all(
      Array.from({ length: 6 }, () =>
        blocks.recordAbuseFailure({ address: ATTACKER, action: "commerce.payment_attempt" }),
      ),
    );

    expect(created.filter((id) => id !== null)).toHaveLength(1);
    const all = await prisma.ipBlock.findMany();
    expect(all).toHaveLength(1);
    expect(all[0]!.offenceCount).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // T47.3b AC2 — THE POINT OF THE TASK. Distributed just under every single
  // threshold, and still caught.
  // ---------------------------------------------------------------------------

  it("catches failures distributed under every individual threshold (AC2)", async () => {
    // Deliberately construct the attack: for each action, stop ONE short of its
    // own threshold. Nothing here trips an individual policy, and no existing
    // control in the codebase can see it at all.
    let total = 0;
    for (const key of [
      "auth.sign_in",
      "auth.otp_request",
      "auth.otp_verify",
      "auth.password_reset",
      "commerce.payment_attempt",
    ]) {
      const policy = sensitiveActionPolicy(key)!;
      const under = policy.threshold - 1;
      await fail(key, under);
      total += under;
    }
    expect(total).toBeGreaterThanOrEqual(CROSS_ACTION_THRESHOLD);

    const live = await liveBlocks();
    expect(live).toHaveLength(1);
    // A cross-action trip blocks EVERYTHING, because the evidence is that the
    // address is hostile rather than that one endpoint is being abused.
    expect(live[0]!.action).toBe("*");
    expect(live[0]!.reason).toBe("abuse.cross_action");
  });

  it("does not block an address that is merely busy", async () => {
    // Well under every threshold and under the aggregate: a busy office must
    // not be a blocked office.
    await fail("auth.sign_in", 3);
    await fail("engagement.form_submission", 5);
    expect(await liveBlocks()).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------
  // T47.3b AC3 — escalation, and AC4 — decay.
  // ---------------------------------------------------------------------------

  it("escalates the duration for a repeat offender (AC3)", async () => {
    const policy = sensitiveActionPolicy("commerce.payment_attempt")!;
    await fail("commerce.payment_attempt", policy.threshold);
    const first = (await liveBlocks())[0]!;

    // The block expires and the attacker comes back. The offence count is
    // carried forward from the EXPIRED row, which is what makes escalation
    // survive waiting it out.
    await prisma.ipBlock.update({
      where: { id: first.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    await fail("commerce.payment_attempt", policy.threshold);

    const second = (await liveBlocks())[0]!;
    expect(second.offenceCount).toBe(2);
    const minutes = Math.round((second.expiresAt.getTime() - Date.now()) / 60_000);
    expect(minutes).toBeGreaterThan(policy.escalation.minutes[0]!);
  });

  it("does not count failures beyond the decay window (AC4)", async () => {
    const policy = sensitiveActionPolicy("commerce.payment_attempt")!;
    await fail("commerce.payment_attempt", policy.threshold - 1);

    // Age every counter past the window. A legitimate user who mistyped a
    // password last month must not be one mistake away from a block.
    await prisma.abuseCounter.updateMany({
      data: { windowStart: new Date(Date.now() - 48 * 60 * 60_000) },
    });

    await fail("commerce.payment_attempt", 1);
    expect(await liveBlocks()).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------
  // T47.3b AC6 — a campaign is ONE alert.
  // ---------------------------------------------------------------------------

  it("tells ops once about a campaign, not once per block (AC6)", async () => {
    const policy = sensitiveActionPolicy("commerce.payment_attempt")!;
    for (let i = 0; i < 12; i += 1) {
      const address = `198.51.100.${i}`;
      await fail("commerce.payment_attempt", policy.threshold, address);
    }

    expect((await liveBlocks()).length).toBeGreaterThan(5);
    // A thousand alerts about a thousand blocks is not a thousand times as
    // useful — it is an inbox nobody reads during the incident.
    const alerts = mockNotify.notify.mock.calls.filter(
      (call) => call[0] === "security.ip_block.created",
    );
    expect(alerts).toHaveLength(1);
    // …and the magnitude is not lost: the suppressed count travels in the next one.
    expect(blocks.suppressedOpsAlerts()).toBeGreaterThan(0);
  });

  it("never puts a raw address in the ops alert", async () => {
    const policy = sensitiveActionPolicy("commerce.payment_attempt")!;
    await fail("commerce.payment_attempt", policy.threshold);
    const payload = JSON.stringify(mockNotify.notify.mock.calls);
    expect(payload).not.toContain(ATTACKER);
    expect(payload).toContain(hashAddress(ATTACKER, await addressHashKey()));
  });

  describe("one IPv6 client is its /64 (#352)", () => {
    const ACTION = "commerce.payment_attempt";
    const { threshold } = sensitiveActionPolicy(ACTION)!;
    const inside = (n: number) => `2001:db8:1:2::${(n + 1).toString(16)}`;
    const NEVER_SEEN = "2001:DB8:1:2:aaaa:bbbb:cccc:dddd";
    const OUTSIDE = "2001:db8:1:3::1";
    const exact = async (address: string) => hashAddress(address, await addressHashKey());
    const refused = async (address: string) =>
      blocks.isBlocked(await blocks.activeBlocks(), address, ACTION, await addressHashKey());
    const block = (addressHash: string, expiresAt: Date) =>
      prisma.ipBlock.create({ data: { addressHash, reason: "abuse.threshold", expiresAt } });
    const soon = () => new Date(Date.now() + 3_600_000);

    it("🔴 a client that changes address for every failure is counted and banned as one", async () => {
      for (let n = 0; n < threshold; n += 1) await fail(ACTION, 1, inside(n));
      expect(await liveBlocks()).toHaveLength(1);
      expect(await refused(inside(0))).toBe(true);
      expect(await refused(NEVER_SEEN)).toBe(true);
      expect(await refused(OUTSIDE)).toBe(false);
    });

    it("🔴 the gate refuses it from an address it never used", async () => {
      for (let n = 0; n < CROSS_ACTION_THRESHOLD; n += 1) {
        await fail(n % 2 ? "auth.sign_in" : ACTION, 1, inside(n));
      }
      // Whatever tripped first, make it a block of everything.
      await prisma.ipBlock.updateMany({ data: { action: "*" } });
      gate.resetBlockSnapshotForTests();
      const from = (remoteAddress: string) =>
        app.inject({ method: "GET", url: "/seo/canonical?path=/x", remoteAddress });
      expect((await from(NEVER_SEEN)).statusCode).toBe(429);
      expect((await from(OUTSIDE)).statusCode).not.toBe(429);
    });

    it("a ban stored by the whole address holds to its end, for that address, and is an offence", async () => {
      const old = await block(await exact(inside(0)), soon());
      expect(await refused(inside(0))).toBe(true);
      expect(await refused(inside(1))).toBe(false);

      await prisma.ipBlock.update({
        where: { id: old.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect(await refused(inside(0))).toBe(false);
      await fail(ACTION, threshold, inside(0));
      expect(await liveBlocks()).toEqual([expect.objectContaining({ offenceCount: 2 })]);
    });

    it("IPv4 is as before: an address, and its neighbour is somebody else", async () => {
      for (let n = 0; n < threshold; n += 1) await fail(ACTION, 1, `198.51.100.${n + 1}`);
      expect(await liveBlocks()).toHaveLength(0);
      await fail(ACTION, threshold);
      expect(await liveBlocks()).toEqual([
        expect.objectContaining({ addressHash: await exact(ATTACKER) }),
      ]);
      expect(await refused(`::ffff:${ATTACKER}`)).toBe(true);
      expect(await refused("203.0.113.78")).toBe(false);
    });
  });

  it("stores no raw address anywhere in the tables (AC5)", async () => {
    const policy = sensitiveActionPolicy("commerce.payment_attempt")!;
    await fail("commerce.payment_attempt", policy.threshold);

    const dump = JSON.stringify({
      blocks: await prisma.ipBlock.findMany(),
      counters: await prisma.abuseCounter.findMany(),
    });
    // The precedent keeps bare addresses indefinitely in two tables. This keeps
    // a key and an expiry.
    expect(dump).not.toContain(ATTACKER);
    expect(dump).toContain(hashAddress(ATTACKER, await addressHashKey()));
  });

  // ---------------------------------------------------------------------------
  // T47.3c — the gate. Cheap, early, and saying nothing.
  // ---------------------------------------------------------------------------

  it("refuses a blocked address before any database query (AC1)", async () => {
    const admin = await asAdmin(app);
    await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    gate.resetBlockSnapshotForTests();
    // Warm the snapshot, so the refusal itself does no query.
    await gate.blockSnapshot();

    const queries: unknown[] = [];
    const spy = vi.spyOn(prisma, "$queryRaw");
    const userSpy = vi.spyOn(prisma.user, "findUnique");

    const res = await app.inject({
      method: "GET",
      url: "/content/anything",
      remoteAddress: ATTACKER,
    });

    expect(res.statusCode).toBe(429);
    // Nothing was looked up: not the user, not anything else. A blocked request
    // that costs a query is an amplifier.
    expect(userSpy).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
    expect(queries).toEqual([]);
  });

  it("discloses neither the reason nor the expiry (AC4)", async () => {
    const admin = await asAdmin(app);
    await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "credential stuffing from a datacentre range",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    gate.resetBlockSnapshotForTests();

    const res = await app.inject({
      method: "GET",
      url: "/content/anything",
      remoteAddress: ATTACKER,
    });
    // A message naming the threshold tells an attacker how to stay under it;
    // one naming the expiry tells them when to come back.
    expect(res.body).not.toContain("credential stuffing");
    expect(res.body).not.toMatch(/expire|until|minute|hour/i);
    // It is also the SAME code an ordinary rate limit returns, so a blocked
    // address cannot tell it is blocked rather than merely going too fast.
    expect(res.json().error.code).toBe("RATE_LIMITED");
  });

  it("refuses in the language the request asked in, and costs no query doing it (#685)", async () => {
    const admin = await asAdmin(app);
    await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    gate.resetBlockSnapshotForTests();
    await gate.blockSnapshot();

    // 🔒 `fa` is DISABLED on this instance, and the refusal is still in Farsi.
    //
    // That is the whole decision, stated as the one observable difference
    // between the two implementations. `resolveRequestLocale` validates against
    // the enabled set — which costs a settings read, and AC1 above is that a
    // refusal costs no query — so under it a disabled locale falls back to the
    // default and this assertion fails. `languageOfHeader` reads the CATALOGUE,
    // which is in memory.
    //
    // Counting queries cannot tell the two apart: the locale plugin negotiates
    // on the way out for `Content-Language` whatever the gate did, so both
    // implementations produce the same number of settings reads per response.
    // The first version of this test counted, and a sabotage that put the
    // lookup back passed it.
    await prisma.setting.create({
      data: {
        key: "i18n_active_locales",
        group: "i18n",
        label: "Enabled locales",
        type: "TEXT",
        value: "en",
      },
    });
    const { bustLocaleConfigCache } = await import("../../src/lib/cache/locale-cache.js");
    await bustLocaleConfigCache();

    const fa = await app.inject({
      method: "GET",
      url: "/content/anything",
      remoteAddress: ATTACKER,
      headers: { "accept-language": "fa-IR,fa;q=0.9,en;q=0.5" },
    });
    const en = await app.inject({
      method: "GET",
      url: "/content/anything",
      remoteAddress: ATTACKER,
    });

    expect([fa.statusCode, en.statusCode]).toEqual([429, 429]);
    // The pair is the point: the same refusal in two languages, so a resolver
    // that always answered `fa` fails as loudly as one that always answers `en`
    // — which is what this endpoint did, invisibly, until #685.
    expect(fa.json().error.message).not.toBe(en.json().error.message);
    expect(en.json().error.message).toBe("Too many requests.");
  });

  it("leaves an unblocked address entirely alone (AC2)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/health",
      remoteAddress: "198.51.100.200",
    });
    expect(res.statusCode).toBeLessThan(400);
  });

  it("never blocks a session that has already proved itself (T47.3b AC5)", async () => {
    // The rule that prevents a self-inflicted outage: an office behind one
    // address where one person mistypes their password must not lose the
    // building.
    const customer = await asUser(app);
    const admin = await asAdmin(app);
    await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    gate.resetBlockSnapshotForTests();

    const guest = await app.inject({
      method: "GET",
      url: "/me",
      remoteAddress: ATTACKER,
    });
    expect(guest.statusCode).toBe(429);

    const authenticated = await app.inject({
      method: "GET",
      url: "/me",
      headers: { cookie: customer.cookie },
      remoteAddress: ATTACKER,
    });
    expect(authenticated.statusCode).not.toBe(429);
  });

  /** A manual `*` block on the attacker's address, with the snapshot reloaded. */
  async function blockAttacker() {
    const admin = await asAdmin(app);
    await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    gate.resetBlockSnapshotForTests();
  }

  const signIn = (headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: "/auth/password",
      headers,
      payload: { identifier: "someone@example.com", password: "not-the-password" },
      remoteAddress: ATTACKER,
    });

  it("🔴 F-002: a made-up session cookie does not lift a block on the sign-in door", async () => {
    await blockAttacker();

    expect((await signIn({ cookie: "access_token=forged" })).statusCode).toBe(429);
    expect((await signIn({ cookie: "refresh_token=forged" })).statusCode).toBe(429);
    expect((await signIn({ authorization: "Bearer forged" })).statusCode).toBe(429);
  });

  it("F-002: a session whose token verifies still passes a blocked address", async () => {
    const customer = await asUser(app);
    await blockAttacker();

    const res = await app.inject({
      method: "GET",
      url: "/me",
      headers: { cookie: customer.cookie },
      remoteAddress: ATTACKER,
    });
    expect(res.statusCode).not.toBe(429);
  });

  it("F-002: the session renewal passes on its refresh credential, which the gate cannot verify", async () => {
    await blockAttacker();

    const res = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: "refresh_token=whatever" },
      remoteAddress: ATTACKER,
    });
    // Past the gate: the refresh itself refuses a token it does not know.
    expect(res.statusCode).toBe(401);
  });

  it("🔴 F-001: a block on signing in refuses the sign-in doors, signed in or not, and nothing else", async () => {
    const customer = await asUser(app);
    await fail("auth.sign_in", sensitiveActionPolicy("auth.sign_in")!.threshold);
    expect((await liveBlocks()).map((block) => block.action)).toEqual(["auth.sign_in"]);
    gate.resetBlockSnapshotForTests();

    expect((await signIn()).statusCode).toBe(429);
    expect((await signIn({ cookie: customer.cookie })).statusCode).toBe(429);
    const admin = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "someone@example.com", password: "not-the-password" },
      remoteAddress: ATTACKER,
    });
    expect(admin.statusCode).toBe(429);

    // The address is not hostile everywhere: one action is blocked, not the building.
    const elsewhere = await app.inject({ method: "GET", url: "/health", remoteAddress: ATTACKER });
    expect(elsewhere.statusCode).toBeLessThan(400);
  });

  it("F-001: a route that names an undeclared sensitive action fails the boot", () => {
    expect(() =>
      gate.assertAbuseActionsDeclared("/x", { abuseActions: ["auth.sign_inn"] }),
    ).toThrow(/undeclared sensitive action "auth.sign_inn"/);
    expect(() =>
      gate.assertAbuseActionsDeclared("/x", { abuseActions: ["auth.sign_in"] }),
    ).not.toThrow();
  });

  it("blocks a whole range, including at its boundaries (T47.3a AC6)", async () => {
    const admin = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        cidr: "203.0.113.0/24",
        reason: "datacentre range",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(created.statusCode).toBe(201);
    gate.resetBlockSnapshotForTests();

    for (const address of ["203.0.113.0", "203.0.113.255", "203.0.113.128"]) {
      const res = await app.inject({ method: "GET", url: "/health", remoteAddress: address });
      expect(res.statusCode, address).toBe(429);
    }
    const outside = await app.inject({
      method: "GET",
      url: "/health",
      remoteAddress: "203.0.114.1",
    });
    expect(outside.statusCode).not.toBe(429);
  });

  // ---------------------------------------------------------------------------
  // T47.3d — the operator surface, which is built around LIFTING.
  // ---------------------------------------------------------------------------

  it("shows an operator the full context of a block (AC1)", async () => {
    const admin = await asAdmin(app);
    await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        action: "auth.sign_in",
        reason: "credential stuffing",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        note: "reported by the payment processor",
      },
    });

    const res = await app.inject({
      method: "GET",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const row = res.json().ipBlocks[0];
    expect(row.action).toBe("auth.sign_in");
    expect(row.reason).toBe("credential stuffing");
    expect(row.createdByKind).toBe("OPERATOR");
    expect(row.createdById).toBe(admin.id);
    expect(row.expiresAt).toBeTruthy();
    // The HASH, never the address: an operator can correlate rows without the
    // list becoming an address book. Keyed with the address key (#1277) — the
    // same one `recordAbuseFailure` and the gate resolve, so all three agree —
    // and NOT with the session key.
    expect(row.addressHash).toBe(hashAddress(ATTACKER, await addressHashKey()));
    expect(row.addressHash).not.toBe(hashAddress(ATTACKER, app.config.JWT_SECRET));
    expect(JSON.stringify(row)).not.toContain(ATTACKER);
  });

  it("🔴 keeps a manual block through a rotation of the session key (#1277)", async () => {
    const admin = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "incident",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(created.statusCode).toBe(201);

    // The first response to a suspected leak: a new JWT_SECRET, a restart.
    // Before #1277 the address hashes were keyed with it, so the block row
    // stayed and matched nobody.
    const original = process.env.JWT_SECRET;
    process.env.JWT_SECRET = `${original ?? ""}-rotated-for-1277`.padEnd(40, "x");
    const rotated = await buildApp();
    try {
      await rotated.ready();
      expect(rotated.config.JWT_SECRET).not.toBe(app.config.JWT_SECRET);
      gate.resetBlockSnapshotForTests();
      const res = await rotated.inject({
        method: "GET",
        url: "/content/anything",
        remoteAddress: ATTACKER,
      });
      expect(res.statusCode).toBe(429);
    } finally {
      process.env.JWT_SECRET = original;
      await rotated.close();
    }
  });

  it("keys addresses with an instance secret of their own, minted once and kept (#1277)", async () => {
    // A cold process on a database that has never seen the key mints it.
    resetAddressHashKeyForTests();
    const key = await addressHashKey();
    expect(key.length).toBeGreaterThanOrEqual(32);
    expect(key).not.toBe(app.config.JWT_SECRET);

    // Stored sealed, like every provisioned secret, and re-read rather than
    // re-minted: a process that starts later hashes the same way.
    const row = await prisma.setting.findUniqueOrThrow({ where: { key: ADDRESS_HASH_KEY } });
    expect(row.value).not.toContain(key);
    resetAddressHashKeyForTests();
    expect(await addressHashKey()).toBe(key);
  });

  it("refuses a manual block with no expiry (AC3)", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: { address: ATTACKER, reason: "test" },
    });
    expect(res.statusCode).toBe(400);

    const past = await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        expiresAt: new Date(Date.now() - 1_000).toISOString(),
      },
    });
    expect(past.statusCode).toBe(422);
  });

  it("a lift invalidates the cached block set rather than waiting it out (AC2)", async () => {
    const admin = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    gate.resetBlockSnapshotForTests();
    expect(
      (await app.inject({ method: "GET", url: "/health", remoteAddress: ATTACKER })).statusCode,
    ).toBe(429);

    // The snapshot is now warm and holds the block. Keep the array itself: a
    // warm read hands back the same array, so a DIFFERENT array is proof the
    // set was reloaded.
    const warm = await gate.blockSnapshot();
    const blockId = created.json().id as string;
    expect(warm.some((block) => block.id === blockId)).toBe(true);

    const lifted = await app.inject({
      method: "POST",
      url: `/admin/security/ip-blocks/${created.json().id}/lift`,
      headers: { cookie: admin.cookie },
      payload: {},
    });
    expect(lifted.statusCode).toBe(200);

    // The MECHANISM first, so a regression is named by it rather than by the
    // status code downstream: the lift invalidated the snapshot, so this read
    // reloaded (a different array) and the block is no longer in the set. This
    // replaces an `elapsed < BLOCK_CACHE_TTL_MS` assertion (#663), which asked
    // whether the runner had been quick rather than whether the code was right.
    const reloaded = await gate.blockSnapshot();
    expect(reloaded, "the lift did not invalidate the cached block set").not.toBe(warm);
    expect(
      reloaded.some((block) => block.id === blockId),
      "the lifted block is still in the refreshed set",
    ).toBe(false);

    // And the consequence the person affected actually experiences: the very
    // NEXT request, not the end of the cache window. A block that takes an hour
    // to lift is, to them, a block that was not lifted.
    const after = await app.inject({ method: "GET", url: "/health", remoteAddress: ATTACKER });
    expect(after.statusCode).not.toBe(429);
  });

  it("keeps the lifted row, so the escalation history is not rewritten", async () => {
    const admin = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await app.inject({
      method: "POST",
      url: `/admin/security/ip-blocks/${created.json().id}/lift`,
      headers: { cookie: admin.cookie },
      payload: { note: "false positive, shared office address" },
    });

    const row = await prisma.ipBlock.findUnique({ where: { id: created.json().id } });
    expect(row).not.toBeNull();
    expect(row!.liftedAt).not.toBeNull();
    expect(row!.liftedById).toBe(admin.id);
    // An act of mercy must not reset the count that makes a real repeat
    // offender's next block longer.
    expect(row!.offenceCount).toBe(1);
  });

  it("audits both the block and the lift with the actor (AC4)", async () => {
    const admin = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/security/ip-blocks",
      headers: { cookie: admin.cookie },
      payload: {
        address: ATTACKER,
        reason: "test",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    await app.inject({
      method: "POST",
      url: `/admin/security/ip-blocks/${created.json().id}/lift`,
      headers: { cookie: admin.cookie },
      payload: {},
    });

    const rows = await prisma.auditLog.findMany({
      where: { targetType: "ip_block" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((r) => r.action)).toEqual(["ip_block.create", "ip_block.lift"]);
    expect(rows.every((r) => r.actorId === admin.id)).toBe(true);
    // And the audit log does not become the address book either.
    expect(JSON.stringify(rows)).not.toContain(ATTACKER);
  });

  it("shows how many blocks are active and whether that is unusual (AC6)", async () => {
    const admin = await asAdmin(app);
    const policy = sensitiveActionPolicy("commerce.payment_attempt")!;
    for (let i = 0; i < 3; i += 1) {
      await fail("commerce.payment_attempt", policy.threshold, `198.51.100.${i}`);
    }

    const res = await app.inject({
      method: "GET",
      url: "/admin/security/ip-blocks/overview",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.active).toBe(3);
    expect(body.createdToday).toBe(3);
    expect(body.automaticThisWeek).toBe(3);
    expect(body.weeklyDailyAverage).toBeGreaterThan(0);
  });

  it("shows the declared policies, and whether the counters are degraded", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/security/sensitive-actions",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.actions.length).toBeGreaterThanOrEqual(7);
    expect(body.crossActionThreshold).toBe(CROSS_ACTION_THRESHOLD);
    expect(typeof body.countersDegraded).toBe("boolean");
  });

  it("refuses a guest and a customer on the block surface", async () => {
    const customer = await asUser(app);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/security/ip-blocks",
          headers: asGuest().cookie ? { cookie: asGuest().cookie! } : {},
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/security/ip-blocks",
          headers: { cookie: customer.cookie },
        })
      ).statusCode,
    ).toBe(403);
  });
});
