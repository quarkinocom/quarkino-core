import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { PaymentRefundInput } from "../../../src/services/payments/providers/types.js";

/**
 * The refund-attempt desk, through the wire (M68 T68.2, #678 — bundle T30.150).
 *
 * ## What this file is about, and it is not the happy path
 *
 * An `ERROR` attempt means the gateway never answered. D50.15 deliberately does
 * NOT release its claim — releasing money that may already be in flight is #573
 * reached by a different road — so the amount sits outside the refundable total
 * until a person reconciles against the provider's statement. The happy path is
 * two column writes. Everything interesting is the DIFFERENCE between what a
 * gateway said and what somebody established, which is why almost every case
 * below asserts `answeredAt` and `resolvedAt` together rather than one of them.
 *
 * ## The second class is separation of duties
 *
 * Issuing a refund and settling what became of one are different grants, and
 * this is where that is enforced. The capability cases BUILD both operators and
 * put them through the gate; asserting that a string is in a catalogue would
 * prove that somebody wrote the string.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../../src/services/payments/providers/registry.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

async function role(capabilities: string[]) {
  const created = await prisma.role.create({
    data: { key: `r_${unique()}`, name: "Role", level: 30 },
  });
  await prisma.roleCapability.createMany({
    data: capabilities.map((capability) => ({ roleId: created.id, capability })),
  });
  return created.id;
}

/** An admin holding exactly `capabilities`, in the root organisation. */
async function admin(capabilities: string[]) {
  const user = await prisma.user.create({
    data: { email: `ra-${unique()}@x.com`, role: "ADMIN" },
  });
  await prisma.roleAssignment.create({
    data: { userId: user.id, roleId: await role(capabilities) },
  });
  await invalidateUser(user.id);
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

/** A €100 settled order, in `organizationId`. */
async function paidOrder(organizationId = ROOT_ORGANIZATION_ID) {
  return prisma.order.create({
    data: {
      organizationId,
      orderNumber: `DEMO-RA-${unique()}`,
      email: "buyer@example.com",
      subtotalCents: 10000,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      paymentStatus: "PAID",
      paymentProviderKey: "stripe",
      paymentIntentId: `pi_${unique()}`,
      // The claim is already in the running total, exactly as `claimOrderRefund`
      // left it — an ERROR attempt holds its amount, and that is the state this
      // whole surface exists to end.
      refundedCents: 4000,
    },
  });
}

async function attempt(
  orderId: string,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string }> {
  return prisma.orderRefundAttempt.create({
    data: {
      orderId,
      outcome: "ERROR",
      amountMinor: 4000,
      currencyCode: "EUR",
      refundedBeforeMinor: 0,
      providerKey: "stripe",
      providerRef: `pi_secret_${unique()}`,
      idempotencyKey: `idem_secret_${unique()}`,
      ...overrides,
    },
    select: { id: true },
  });
}

const QUEUE = "/admin/refund-attempts/";

const get = (cookie: string, query = "") =>
  app.inject({ method: "GET", url: `${QUEUE}${query}`, headers: { cookie } });

const resolve = (cookie: string, id: string, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: `/admin/refund-attempts/${id}/resolve`,
    headers: { cookie },
    payload: body,
  });

/**
 * The resolved message, not the key.
 *
 * The envelope carries `{ error: { code, message } }` and resolves the key
 * through the catalogue, so asserting the BYTES is the only thing that
 * distinguishes "the right rule refused" from "a key that is in no catalogue
 * fell back to English by accident" — M51 shipped exactly that, with the code
 * path correct and nothing a reader would see changed.
 */
const messageOf = (res: { json: () => unknown }) =>
  (res.json() as { error?: { message?: string } }).error?.message ?? "";

const refundedCentsOf = (orderId: string) =>
  prisma.order.findUniqueOrThrow({ where: { id: orderId } }).then((o) => o.refundedCents);

/** Reading the queue is `orders.list`; resolving needs the separate grant. */
const READER = ["orders:manage"];
const RESOLVER = ["orders:manage", "order_refund_resolve:manage"];

describe("the refund-attempt desk (T30.150, #678)", () => {
  describe("GET /admin/refund-attempts/ — a surface nobody can find is one nobody uses", () => {
    it("returns every ERROR attempt, oldest first", async () => {
      const operator = await admin(READER);
      const order = await paidOrder();
      const older = await attempt(order.id, { claimedAt: new Date("2026-01-01T00:00:00Z") });
      const newer = await attempt(order.id, { claimedAt: new Date("2026-02-01T00:00:00Z") });

      const res = await get(operator.cookie);
      expect(res.statusCode).toBe(200);
      const body = res.json() as { attempts: { id: string }[]; total: number };
      expect(body.total).toBe(2);
      // Oldest first: a queue is worked from the top and what has been sitting
      // longest is what is at risk.
      expect(body.attempts.map((a) => a.id)).toEqual([older.id, newer.id]);
    });

    it("🔴 the second page is read, and the total stays the queue's", async () => {
      const operator = await admin(READER);
      const order = await paidOrder();
      const ids: string[] = [];
      for (const day of ["01", "02", "03"]) {
        const row = await attempt(order.id, { claimedAt: new Date(`2026-01-${day}T00:00:00Z`) });
        ids.push(row.id);
      }
      const res = await get(operator.cookie, "?page=2&pageSize=2");
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as { attempts: { id: string }[]; total: number; page: number };
      expect([body.attempts.map((a) => a.id), body.total, body.page]).toEqual([[ids[2]], 3, 2]);
    });

    it("EXCLUDES a fresh PENDING attempt when no staleness threshold is given", async () => {
      // The case that separates this design from "return everything unanswered".
      // A refund claimed seconds ago is a call still in flight, and offering it
      // for resolution invites an operator to settle something that is about to
      // answer for itself.
      const operator = await admin(READER);
      const order = await paidOrder();
      const stuck = await attempt(order.id, { outcome: "ERROR" });
      await attempt(order.id, { outcome: "PENDING", claimedAt: new Date() });

      const body = (await get(operator.cookie)).json() as { attempts: { id: string }[] };
      expect(body.attempts.map((a) => a.id)).toEqual([stuck.id]);
    });

    it("includes a PENDING attempt once it is older than the threshold", async () => {
      const operator = await admin(READER);
      const order = await paidOrder();
      const old = await attempt(order.id, {
        outcome: "PENDING",
        claimedAt: new Date(Date.now() - 60 * 60_000),
      });
      const fresh = await attempt(order.id, { outcome: "PENDING", claimedAt: new Date() });

      const body = (await get(operator.cookie, "?stalePendingMinutes=30")).json() as {
        attempts: { id: string }[];
      };
      const ids = body.attempts.map((a) => a.id);
      expect(ids).toContain(old.id);
      // And the threshold is a real boundary rather than a switch that lets
      // every PENDING row through once it is given a number.
      expect(ids).not.toContain(fresh.id);
    });

    it("shows a PENDING attempt no call can still answer without being asked for it (#254)", async () => {
      const operator = await admin(READER);
      const old = await attempt((await paidOrder()).id, {
        outcome: "PENDING",
        claimedAt: new Date(Date.now() - 16 * 60_000),
      });
      const body = (await get(operator.cookie)).json() as { attempts: { id: string }[] };
      expect(body.attempts.map((a) => a.id)).toEqual([old.id]);
    });

    it("never offers an attempt that was already answered", async () => {
      const operator = await admin(READER);
      const order = await paidOrder();
      await attempt(order.id, { outcome: "SUCCEEDED", answeredAt: new Date() });
      await attempt(order.id, { outcome: "FAILED", answeredAt: new Date() });

      const body = (await get(operator.cookie)).json() as { total: number };
      expect(body.total).toBe(0);
    });

    it("🔒 carries the gateway's refund reference and none of the shop's own tokens", async () => {
      const operator = await admin(READER);
      const order = await paidOrder();
      await attempt(order.id, {
        providerRef: "pi_secret_payment_ref",
        idempotencyKey: "idem_secret_key",
      });

      const res = await get(operator.cookie);
      const serialised = JSON.stringify(res.json());
      // What we SENT is our arrangement with the gateway; what it CALLED its own
      // refund is the thing an operator quotes back to it (#677 AC 7).
      expect(serialised).not.toContain("pi_secret_payment_ref");
      expect(serialised).not.toContain("idem_secret_key");
      expect(serialised).toContain("refundRef");
    });
  });

  describe("POST /admin/refund-attempts/{id}/resolve — recording what a person established", () => {
    it("FAILED releases the claim and refundedCents falls by exactly the amount", async () => {
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id);

      const res = await resolve(operator.cookie, row.id, {
        outcome: "FAILED",
        note: "Provider statement for 3 Sep shows no refund against this payment.",
      });

      expect(res.statusCode).toBe(200);
      expect(await refundedCentsOf(order.id)).toBe(0);
    });

    it("SUCCEEDED leaves refundedCents ALONE, and the row becomes terminal", async () => {
      // Asserted as its own case because "the operator confirmed it" reads like
      // something that ought to move a number. It must not: the claim was right
      // all along and `refundedCents` already carries it. A resolution that
      // incremented here would double-count the money that actually left.
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id);

      const res = await resolve(operator.cookie, row.id, {
        outcome: "SUCCEEDED",
        note: "Provider statement for 3 Sep lists the refund; reference re_9 captured.",
      });

      expect(res.statusCode).toBe(200);
      expect(await refundedCentsOf(order.id)).toBe(4000);
      const stored = await prisma.orderRefundAttempt.findUniqueOrThrow({ where: { id: row.id } });
      expect(stored.outcome).toBe("SUCCEEDED");
    });

    it("🔴 AC 3 — records who, when and on what evidence, and leaves answeredAt NULL", async () => {
      // The load-bearing case of the file. `answeredAt` means the gateway told
      // us; `resolvedAt` means a person decided. A human reconstruction that
      // read as the provider's own answer would be worse than the gap it
      // closes, and a later aggregate over "attempts the gateway answered"
      // would silently include it.
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id);

      await resolve(operator.cookie, row.id, {
        outcome: "FAILED",
        note: "Called the provider; no refund was ever created for this intent.",
      });

      const stored = await prisma.orderRefundAttempt.findUniqueOrThrow({ where: { id: row.id } });
      expect(stored.resolvedByActorId).toBe(operator.id);
      expect(stored.resolutionNote).toBe(
        "Called the provider; no refund was ever created for this intent.",
      );
      expect(stored.resolvedAt).not.toBeNull();
      expect(stored.answeredAt).toBeNull();
    });

    it("🔴 F-040: the decision is in the audit log, with its amount and its reason", async () => {
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id);

      await resolve(operator.cookie, row.id, { outcome: "FAILED", note: "Never created there." });

      const rows = await prisma.auditLog.findMany({ where: { action: "refund_attempt.resolve" } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorId: operator.id,
        targetType: "refund_attempt",
        targetId: row.id,
        metadata: {
          orderId: order.id,
          outcome: "FAILED",
          amountMinor: 4000,
          currency: "EUR",
          reason: "Never created there.",
        },
      });
    });

    it("records an operator-entered reference as OPERATOR, never as GATEWAY (#677 AC 6)", async () => {
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id);

      await resolve(operator.cookie, row.id, {
        outcome: "SUCCEEDED",
        note: "Provider gave the reference over the phone.",
        refundRef: "re_typed_by_a_person",
      });

      const stored = await prisma.orderRefundAttempt.findUniqueOrThrow({ where: { id: row.id } });
      expect(stored.refundRef).toBe("re_typed_by_a_person");
      // The distinction the column exists for: what a person copied off a
      // statement was not machine-read, and a reconciliation that treats the
      // two alike has no way to know which of its joins it should trust.
      expect(stored.refundRefSource).toBe("OPERATOR");
    });

    it("refuses a blank note rather than storing a decision with no evidence", async () => {
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id);

      const res = await resolve(operator.cookie, row.id, { outcome: "FAILED", note: "   " });

      expect(res.statusCode).toBe(422);
      expect(messageOf(res)).toContain("Say what you found out and where");
      // And nothing moved. A refused resolution that had already released the
      // claim would be the money-losing half of this endpoint firing on the
      // validation path.
      expect(await refundedCentsOf(order.id)).toBe(4000);
    });
  });

  describe("AC 4 — an escape hatch for the indeterminate case, not a rewrite of history", () => {
    it("refuses an already-terminal attempt BY MESSAGE KEY, not merely by status", async () => {
      // A 409 alone cannot be told from "no such attempt", and the commonest way
      // to meet this is a colleague having resolved the same row a moment ago.
      // Two rules that reject the same input for different reasons are
      // indistinguishable to a status code.
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id, { outcome: "SUCCEEDED", answeredAt: new Date() });

      const res = await resolve(operator.cookie, row.id, {
        outcome: "FAILED",
        note: "Trying to restate a refund the gateway already answered.",
      });

      expect(res.statusCode).toBe(409);
      // Names the outcome it was already settled as. The interpolated parameter
      // is asserted deliberately: it proves the key reached the catalogue rather
      // than falling through to a generic conflict message, and it is the one
      // fact the second operator actually needs.
      expect(messageOf(res)).toContain("already settled as SUCCEEDED");
      expect(await refundedCentsOf(order.id)).toBe(4000);
    });

    it("refuses a FAILED attempt too — both terminal outcomes, not just the successful one", async () => {
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id, { outcome: "FAILED", answeredAt: new Date() });

      const res = await resolve(operator.cookie, row.id, {
        outcome: "SUCCEEDED",
        note: "Trying to restate a refusal.",
      });

      expect(res.statusCode).toBe(409);
      expect(messageOf(res)).toContain("already settled as FAILED");
    });
  });

  describe("🔒 AC 5 — issuing a refund and settling one are different grants", () => {
    it("refuses an operator who may refund but not resolve, at the route gate", async () => {
      // `orders:manage` is the grant that issues the refund in the first place.
      // The operator is BUILT and put through the gate — asserting that a string
      // is in a catalogue would prove only that somebody wrote the string.
      const operator = await admin(READER);
      const order = await paidOrder();
      const row = await attempt(order.id);

      const res = await resolve(operator.cookie, row.id, {
        outcome: "FAILED",
        note: "Should never be recorded.",
      });

      expect(res.statusCode).toBe(403);
      // Refused at the GATE, so nothing was read and nothing decided: the money
      // is untouched and the row is exactly as it was.
      expect(await refundedCentsOf(order.id)).toBe(4000);
      const stored = await prisma.orderRefundAttempt.findUniqueOrThrow({ where: { id: row.id } });
      expect(stored.outcome).toBe("ERROR");
      expect(stored.resolvedAt).toBeNull();
    });

    it("allows one who holds the resolution capability — so the refusal above is the GRANT, not the route", async () => {
      // The other half, and it is not decoration. Without it, a route that
      // refused everybody would pass the case above, and "separation of duties"
      // would be indistinguishable from "this endpoint is broken".
      const operator = await admin(RESOLVER);
      const order = await paidOrder();
      const row = await attempt(order.id);

      const res = await resolve(operator.cookie, row.id, {
        outcome: "FAILED",
        note: "Provider confirms no refund was created.",
      });

      expect(res.statusCode).toBe(200);
    });

    it("🔴 #254: a PENDING attempt holds the order until it is decided, and then lets it go", async () => {
      await seedOrderWorkflowForTest();
      const sent: PaymentRefundInput[] = [];
      addTestPaymentProvider({
        key: "fake",
        label: "Fake gateway",
        startPayment: () =>
          Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
        refund: (input) => {
          sent.push(input);
          return Promise.resolve({ kind: "gateway" as const, ref: "re_1" });
        },
      });
      try {
        const operator = await admin([...RESOLVER, "orders:refund"]);
        const order = await paidOrder();
        await prisma.order.update({
          where: { id: order.id },
          // The process died with the whole amount claimed: nothing is left.
          data: { stateKey: "paid", paymentProviderKey: "fake", refundedCents: 10000 },
        });
        const died = await attempt(order.id, {
          outcome: "PENDING",
          amountMinor: 10000,
          providerKey: "fake",
        });
        const press = () =>
          app.inject({
            method: "POST",
            url: `/admin/orders/${order.id}/refund`,
            headers: { cookie: operator.cookie },
          });
        const now = () => prisma.order.findUniqueOrThrow({ where: { id: order.id } });
        const keyOf = (res: { json: () => unknown }) =>
          (res.json() as { error?: { key?: string } }).error?.key;

        const early = await press();
        expect([early.statusCode, keyOf(early)]).toEqual([
          409,
          "refund_resolution.attempt_in_flight",
        ]);
        const tooSoon = await resolve(operator.cookie, died.id, { outcome: "FAILED", note: "x" });
        expect([tooSoon.statusCode, keyOf(tooSoon)]).toEqual([
          409,
          "refund_resolution.attempt_in_flight",
        ]);

        await prisma.orderRefundAttempt.update({
          where: { id: died.id },
          data: { claimedAt: new Date(Date.now() - 16 * 60_000) },
        });
        const late = await press();
        expect([late.statusCode, keyOf(late)]).toEqual([
          409,
          "refund_resolution.attempt_unanswered",
        ]);
        expect([(await now()).stateKey, (await now()).refundedCents]).toEqual(["paid", 10000]);
        expect(sent).toHaveLength(0);

        const decided = await resolve(operator.cookie, died.id, {
          outcome: "FAILED",
          note: "not on the statement",
        });
        expect([decided.statusCode, decided.body]).toEqual([200, decided.body]);
        const again = await press();
        expect([again.statusCode, again.body]).toEqual([200, again.body]);
        expect(sent.map((call) => call.amountMinor)).toEqual([10000]);
        expect([(await now()).stateKey, (await now()).refundedCents]).toEqual(["refunded", 10000]);
      } finally {
        removeTestPaymentProvider("fake");
      }
    });

    it("a guest reaches neither endpoint", async () => {
      expect((await app.inject({ method: "GET", url: QUEUE })).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/admin/refund-attempts/whatever/resolve",
            payload: { outcome: "FAILED", note: "x" },
          })
        ).statusCode,
      ).toBe(401);
    });
  });

  describe("🔒 the organisation boundary — and nothing else checks it", () => {
    /**
     * `OrderRefundAttempt` is `scoped("Order")`, so it carries no organisation
     * column of its own. Both organisation guards derive their model sets from
     * `scopingColumns()`, which yields only models that DO — so neither
     * examines a read of this model at all (#688). These two cases are the only
     * thing standing between this surface and #679's defect.
     *
     * ⚠️ THE CORPUS IS ASSERTED BEFORE THE VERDICT. A leak test whose fixture
     * silently built one organisation, or one attempt, returns exactly the same
     * green as one that built two and found no leak — forever. Confirming the
     * instrument could have produced a positive is the whole difference.
     */
    async function twoOrganisations() {
      const other = await prisma.organization.create({
        data: { key: `other-${unique()}`, name: "Other company" },
      });
      const mine = await paidOrder(ROOT_ORGANIZATION_ID);
      const theirs = await paidOrder(other.id);
      const myAttempt = await attempt(mine.id);
      const theirAttempt = await attempt(theirs.id);

      // --- the corpus, asserted --------------------------------------------
      expect(other.id).not.toBe(ROOT_ORGANIZATION_ID);
      expect(mine.organizationId).toBe(ROOT_ORGANIZATION_ID);
      expect(theirs.organizationId).toBe(other.id);
      expect(myAttempt.id).not.toBe(theirAttempt.id);
      // Both rows really exist and really are attempts this queue would return
      // if it did not narrow — otherwise "the other organisation's row is
      // absent" is satisfied by there being no row.
      const visible = await prisma.orderRefundAttempt.count({ where: { outcome: "ERROR" } });
      expect(visible).toBe(2);

      return { myAttempt, theirAttempt, theirs };
    }

    it("the queue returns this organisation's attempts and not another's", async () => {
      const operator = await admin(READER);
      const { myAttempt, theirAttempt } = await twoOrganisations();

      const body = (await get(operator.cookie)).json() as {
        attempts: { id: string }[];
        total: number;
      };

      expect(body.attempts.map((a) => a.id)).toEqual([myAttempt.id]);
      expect(body.attempts.map((a) => a.id)).not.toContain(theirAttempt.id);
      // The total is narrowed too. A page that hides the row while the count
      // still reports it tells the caller the row exists, which is the half of
      // a leak that survives a naive fix.
      expect(body.total).toBe(1);
    });

    it("resolving another organisation's attempt is 404, and its money does not move", async () => {
      const operator = await admin(RESOLVER);
      const { theirAttempt, theirs } = await twoOrganisations();

      const res = await resolve(operator.cookie, theirAttempt.id, {
        outcome: "FAILED",
        note: "Reaching across an organisation boundary.",
      });

      // 404 rather than 403: an operator outside the organisation must not learn
      // that the attempt exists, which a "you may not touch that" would tell
      // them.
      expect(res.statusCode).toBe(404);
      expect(messageOf(res)).toContain("no such refund attempt");
      expect(await refundedCentsOf(theirs.id)).toBe(4000);
    });
  });
});
