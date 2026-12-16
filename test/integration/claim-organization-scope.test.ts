import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { raiseClaim, decideClaimItem, inspectClaimItem, listClaimQueue, requireClaim } =
  await import("../../src/services/order/claim/claim.service.js");
const { transitionClaim } =
  await import("../../src/services/order/claim/claim-transition.service.js");
await import("../../src/services/order/claim/effects.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { buildApp } = await import("../../src/app.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A claim is read inside ONE organisation (#692).
 *
 * ## What was wrong
 *
 * `Claim` is `scoped("Order")` — no organisation column of its own — and every
 * admin query against it ran with no organisation clause at all: the queue, the
 * total beside it, the read-one and the transition. Neither fail-closed
 * organisation registry examined any of them, because both derived their corpus
 * from the models carrying their own column (#688).
 *
 * ## Why these tests are at the SERVICE and not over the wire
 *
 * Because there is no wire. Both routes in `admin/claims.routes.ts` are gated
 * on `claims.list` / `claims.process`, and **no capability grants either**:
 * `claims` is declared in the permission catalogue and appears in no alias, so
 * `resolveGrants` drops the row and every request answers 403 — a super-admin's
 * included. Nothing here is exploitable today, and it is the dead gate stopping
 * it rather than the query.
 *
 * #691 opens that gate on purpose. Landing this first is the entire reason for
 * the order the two were given.
 *
 * The HTTP pair — one organisation served, another 404 — arrived with #691's
 * commit, in the last block of this file, because that is the first moment a
 * request could reach the handler at all. ⚠️ The service-level cases are NOT
 * made redundant by it and must not be deleted: they bound the QUERY, the HTTP
 * pair bounds the route in front of it, and they were written at two different
 * moments in this surface's life.
 *
 * ## The corpus comes before the verdict
 *
 * Every leak test here asks `all_orgs` FIRST and asserts that both claims come
 * back. A cross-organisation test whose fixture quietly built one organisation
 * passes forever and proves nothing — it is the same green #688 is about, one
 * level down. The `all_orgs` call is the control: it says the rows exist, that
 * the query would return both unbounded, and therefore that the narrowed answer
 * is a narrowing rather than an empty table.
 */
describe("a claim is read inside one organisation (#692)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  const uid = () => Math.random().toString(36).slice(2, 10);

  async function organization(name: string) {
    return prisma.organization.create({ data: { key: `${name}-${uid()}`, name } });
  }

  /** A delivered order in `organizationId`, with a claim raised against it. */
  async function claimIn(organizationId: string, number: string) {
    const user = await prisma.user.create({
      data: { email: `${number}-${uid()}@example.test`, firstName: "Giulia", lastName: "Rossi" },
    });
    const created = await makeFiscalOrder({
      number: `${number}-${uid()}`,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [
        {
          title: "Piece",
          reference: "P-0",
          unitPriceMinor: 122_00,
          netMinor: 100_00,
          taxMinor: 22_00,
        },
      ],
    });
    await prisma.order.update({
      where: { id: created.id },
      data: { organizationId, stateKey: "delivered" },
    });
    await prisma.orderEvent.create({
      data: { orderId: created.id, type: "delivered", createdAt: new Date() },
    });
    const order = (await findOrderById(created.id))!;
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    return { user, order, claim };
  }

  /** Alpha and Beta, one claim each. The whole file needs exactly this. */
  async function twoOrganizations() {
    const alpha = await organization("Alpha");
    const beta = await organization("Beta");
    return {
      alpha: { id: alpha.id, ...(await claimIn(alpha.id, "ORD-A")) },
      beta: { id: beta.id, ...(await claimIn(beta.id, "ORD-B")) },
      inAlpha: { organizationId: alpha.id, orgScope: "own_org" as const },
      inBeta: { organizationId: beta.id, orgScope: "own_org" as const },
      everywhere: { organizationId: alpha.id, orgScope: "all_orgs" as const },
    };
  }

  // --- the queue, and the total beside it ----------------------------------

  it("🔒 serves one organisation's queue, having first shown it would serve both", async () => {
    const { alpha, beta, inAlpha, everywhere } = await twoOrganizations();

    // THE CORPUS, asserted before any verdict: two claims exist, and this same
    // query returns both when nothing bounds it. Without this line an empty
    // fixture and a working narrowing are indistinguishable.
    const unbounded = await listClaimQueue({ ...everywhere, skip: 0, take: 50 });
    expect(unbounded.rows.map((row) => row.id).sort()).toEqual(
      [alpha.claim.id, beta.claim.id].sort(),
    );
    expect(unbounded.total).toBe(2);

    const bounded = await listClaimQueue({ ...inAlpha, skip: 0, take: 50 });
    expect(bounded.rows.map((row) => row.id)).toEqual([alpha.claim.id]);
    // The TOTAL moves with the page. A narrowed page beside a global count is
    // the leak with an extra step: it does not name the rows, it counts them,
    // and a pager built on it walks off the end into somebody else's data.
    expect(bounded.total).toBe(1);
  });

  it("🔒 a filter cannot widen the bound it is applied inside", async () => {
    const { alpha, beta, inAlpha } = await twoOrganizations();
    // Both claims are `raised` and both were raised today, so every predicate
    // here matches BOTH rows — anything returned beyond Alpha's would be the
    // filter having replaced the organisation clause rather than narrowed
    // inside it. That is why the org spread goes last in `listClaimQueue`.
    const byState = await listClaimQueue({ ...inAlpha, stateKey: "raised", skip: 0, take: 50 });
    expect(byState.rows.map((row) => row.id)).toEqual([alpha.claim.id]);

    const byReason = await listClaimQueue({
      ...inAlpha,
      reasonKey: "withdrawal",
      where: { raisedAt: { gte: new Date(Date.now() - 60_000) } },
      skip: 0,
      take: 50,
    });
    expect(byReason.rows.map((row) => row.id)).toEqual([alpha.claim.id]);
    expect(byReason.rows.map((row) => row.id)).not.toContain(beta.claim.id);
  });

  // --- the read-one, and the shape of its refusal ---------------------------

  it("🔒 answers 404 for another organisation's claim, never 403", async () => {
    const { beta, inAlpha, inBeta, everywhere } = await twoOrganizations();

    // The control: the row is there, and it is readable by somebody.
    await expect(requireClaim(beta.claim.id, everywhere)).resolves.toMatchObject({
      id: beta.claim.id,
    });
    await expect(requireClaim(beta.claim.id, inBeta)).resolves.toMatchObject({
      id: beta.claim.id,
    });

    // 404, and the status is the assertion rather than a detail of it. A 403
    // would confirm the claim exists and that somebody else holds it — an
    // enumeration oracle over other shops' returns. `findOwnedClaim` has said
    // this on the customer side since M40; the admin side is what did not.
    const refused = await requireClaim(beta.claim.id, inAlpha).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(Error);
    expect(refused).toMatchObject({ statusCode: 404 });
  });

  // --- the writes on the same claim ----------------------------------------

  it("🔒 refuses to inspect or decide another organisation's claim, and writes nothing", async () => {
    const { beta, inAlpha, inBeta } = await twoOrganizations();
    const itemId = beta.claim.items[0]!.id;

    // The control: the same call from the right organisation works, so a
    // rejection below is about the organisation and not about the fixture.
    await transitionClaim(beta.claim.id, "received", { kind: "system", reason: "t" }, {});
    await inspectClaimItem(beta.claim.id, {
      ...inBeta,
      claimItemId: itemId,
      inspectedReason: "Scuffed",
    });

    await expect(
      inspectClaimItem(beta.claim.id, {
        ...inAlpha,
        claimItemId: itemId,
        inspectedReason: "Rewritten by a stranger",
      }),
    ).rejects.toMatchObject({ statusCode: 404 });

    await expect(
      decideClaimItem(beta.claim.id, {
        ...inAlpha,
        claimItemId: itemId,
        outcome: "ACCEPTED",
        actorId: beta.user.id,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });

    // A refusal that still wrote is the failure this pair exists to catch: a
    // list that narrows and a write that does not is the leak with an extra
    // step. Both columns still say what Beta's own operator said.
    const item = await prisma.claimItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(item.inspectedReason).toBe("Scuffed");
    expect(item.outcome).toBe("PENDING");
    expect(item.decidedBy).toBeNull();
  });

  it("🔒 refuses to move another organisation's claim, before it asks about capability", async () => {
    const { alpha, beta, inAlpha, inBeta } = await twoOrganizations();

    const outsider = {
      kind: "admin" as const,
      adminUserId: alpha.user.id,
      // Holding the capability the transition requires. What refuses below is
      // the ORGANISATION, and nothing else is left to credit it to.
      //
      // This said `claims.process` until #1028 — a route-level PERMISSION in a
      // set that only ever holds capabilities. It matched only because the
      // seeded row held the same wrong kind of string: both sides of the
      // comparison were wrong and they agreed, which is the most durable way
      // for a test to be green.
      capabilities: new Set(["claims:manage"]),
      ...inAlpha,
    };
    await expect(transitionClaim(beta.claim.id, "received", outsider, {})).rejects.toMatchObject({
      statusCode: 404,
    });

    // ... and an outsider WITHOUT the capability gets the same 404, not the 403
    // `permitted` would give. The organisation is answered first, so a refusal
    // never distinguishes "not yours" from "not allowed" — which is what stops
    // it being an oracle.
    const unarmed = { ...outsider, capabilities: new Set<string>() };
    await expect(transitionClaim(beta.claim.id, "received", unarmed, {})).rejects.toMatchObject({
      statusCode: 404,
    });

    const untouched = await prisma.claim.findUniqueOrThrow({ where: { id: beta.claim.id } });
    expect(untouched.stateKey).toBe("raised");

    // The control, last: Beta's own operator moves it, so the 404s above were
    // the bound rather than a transition that never worked.
    const insider = { ...outsider, capabilities: new Set(["claims:manage"]), ...inBeta };
    const { claim: moved } = await transitionClaim(beta.claim.id, "received", insider, {});
    expect(moved.stateKey).toBe("received");
  });

  /* --- over the wire, which #691 made possible ---------------------------- */

  describe("and now through the route (#691 AC 4b)", () => {
    let app: FastifyInstance;
    beforeAll(async () => {
      app = await buildApp();
      await app.ready();
    });
    afterAll(async () => app.close());

    it("🔒 serves the acting organisation's queue and 404s another's claim", async () => {
      const { alpha, beta } = await twoOrganizations();

      // One operator, a member of both, holding `claims:manage` in each — the
      // capability that did not exist until this branch. Every difference below
      // is the acting organisation and nothing else.
      const role = await prisma.role.create({
        data: {
          key: `returns_${Math.random().toString(36).slice(2, 8)}`,
          name: "Returns",
          level: 30,
        },
      });
      await prisma.roleCapability.create({
        data: { roleId: role.id, capability: "claims:manage" },
      });
      const alphaOrg = await prisma.organization.findUniqueOrThrow({ where: { id: alpha.id } });
      const betaOrg = await prisma.organization.findUniqueOrThrow({ where: { id: beta.id } });
      const operator = await prisma.user.create({
        data: { email: `desk-${Math.random().toString(36).slice(2, 8)}@x.com`, role: "ADMIN" },
      });
      for (const organizationId of [alpha.id, beta.id]) {
        await prisma.membership.create({
          data: { userId: operator.id, organizationId, status: "ACTIVE", roleId: role.id },
        });
      }
      await invalidateUser(operator.id);
      const cookie = `access_token=${app.jwt.sign({ userId: operator.id })}`;
      const H = (key: string) => ({ cookie, "x-organization": key });

      // Not 403 — which is the whole of #691, asserted before anything else.
      const queue = await app.inject({
        method: "GET",
        url: "/admin/claims?page=1&pageSize=50",
        headers: H(alphaOrg.key),
      });
      expect([queue.statusCode, queue.body]).toEqual([200, queue.body]);

      // THE CONTROL: the same request, acting as Beta, returns Beta's claim. So
      // both exist and both are servable, and the narrowing below is a
      // narrowing rather than an empty table.
      const fromBeta = await app.inject({
        method: "GET",
        url: "/admin/claims?page=1&pageSize=50",
        headers: H(betaOrg.key),
      });
      const betaIds = (fromBeta.json() as { claims?: { id: string }[] }).claims?.map((c) => c.id);
      expect(betaIds).toEqual([beta.claim.id]);

      const alphaIds = (queue.json() as { claims?: { id: string }[] }).claims?.map((c) => c.id);
      expect(alphaIds).toEqual([alpha.claim.id]);

      // And the read-one, which is where a 403 would have been an oracle.
      const own = await app.inject({
        method: "GET",
        url: `/admin/claims/${beta.claim.id}`,
        headers: H(betaOrg.key),
      });
      expect(own.statusCode).toBe(200);
      const stranger = await app.inject({
        method: "GET",
        url: `/admin/claims/${beta.claim.id}`,
        headers: H(alphaOrg.key),
      });
      expect(stranger.statusCode).toBe(404);
    });
  });
});
