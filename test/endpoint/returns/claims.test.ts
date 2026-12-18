import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { expectError, expectValidationError } from "../../helpers/contract.js";

/**
 * What a customer may do about a return, endpoint by endpoint (M40 T40.1c, T30.90).
 *
 * ## Where the rules are proved, and why they are not proved again here
 *
 * `test/integration/claims.test.ts` is 848 lines and drives the eligibility
 * rules, the reason rows, the double-claim rule and the operator queue — all of
 * it against the SERVICES. It contains no `app.inject` at all.
 *
 * That is the gap this file fills rather than duplicates. Five customer-facing
 * routes, and until this bundle two of them were reached by one test about
 * locale and three by nothing. The rules were proved; the surface that exposes
 * them was not, so nothing asserted which status code a refusal arrives as,
 * whether a refusal writes, or whether a stranger's id is distinguishable from
 * one that never existed.
 *
 * ## The class that carries the weight here is OWNERSHIP, and it is compared
 *
 * Every route takes an id the caller does not control. A 403 would confirm the
 * order or the claim exists, which is a cross-customer read by another name, and
 * "both answer 404" is not the assertion — two responses that happen to agree
 * today are not two that must. So every ownership scenario compares the body
 * against an id that never existed, byte for byte.
 */
// The evidence endpoint stores an uploaded file, so the claim scenarios need a
// bucket. In-memory, on the `form-fields.test.ts` precedent — without it every
// upload reaches for a real one and the test times out rather than failing.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer }>();
  class S3Client {
    send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, { body: command.input.Body as Buffer });
        return Promise.resolve({});
      }
      if (command.__type === "delete") {
        store.delete(key);
        return Promise.resolve({});
      }
      if (command.__type === "get") {
        const object = store.get(key);
        return Promise.resolve({
          Body: Readable.from(object?.body ?? Buffer.alloc(0)),
          ContentLength: object?.body.length ?? 0,
        });
      }
      return Promise.resolve({});
    }
  }
  class PutObjectCommand {
    __type = "put";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    __type = "get";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    __type = "delete";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});

vi.mock("../../../src/lib/cache/locale-cache.js", () => ({
  getCachedLocaleConfig: vi.fn(async () => null),
  setCachedLocaleConfig: vi.fn(async () => {}),
  bustLocaleConfigCache: vi.fn(async () => {}),
  LOCALE_CONFIG_TTL_SECONDS: 60,
}));
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../../helpers/fiscal.js");
const { asUser, asGuest } = await import("../../helpers/actors.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedClaimWorkflowForTest();
  await seedSellerIdentity();
  vi.clearAllMocks();
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** An id shaped like a real one that has never been issued. */
const NEVER_ISSUED = "clnever00000000000000000";

let orderSequence = 0;

/** A paid order for this customer, with `lineCount` distinct lines. */
async function orderFor(userId: string, email: string, lineCount = 1) {
  orderSequence += 1;
  const order = await makeFiscalOrder({
    number: `ORD-R${String(orderSequence).padStart(4, "0")}`,
    userId,
    email,
    lines: Array.from({ length: lineCount }, (_, index) => ({
      title: `Piece ${index + 1}`,
      reference: `P-${index}`,
      unitPriceMinor: 122_00,
      netMinor: 100_00,
      taxMinor: 22_00,
    })),
  });
  return prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
}

/** Mark an order delivered, with the event the window is measured from. */
async function deliver(orderId: string, at = new Date()) {
  await prisma.order.update({ where: { id: orderId }, data: { stateKey: "delivered" } });
  await prisma.orderEvent.create({ data: { orderId, type: "delivered", createdAt: at } });
}

/** A delivered order, which is the ordinary starting point. */
async function deliveredOrderFor(userId: string, email: string, lineCount = 1, at = new Date()) {
  const order = await orderFor(userId, email, lineCount);
  await deliver(order.id, at);
  return order;
}

function raise(cookie: string, orderId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/me/orders/${orderId}/claims`,
    headers: { cookie },
    payload,
  });
}

/**
 * The evidence refusal, asserted at the status a SERVICE-thrown
 * `ValidationError` actually carries.
 *
 * 🔴 Not `expectValidationError`, which asserts **400** — the status a
 * schema-level rejection carries. Everything below is refused by the claim
 * service after the body has parsed, which is a 422, and the helper's name does
 * not say which of the two it means.
 */
function expectEvidenceRefusal(res: { statusCode: number; body: string; json(): unknown }) {
  expectError(res as never, 422, "VALIDATION_FAILED");
  expect(
    Object.keys(
      (res.json() as { error: { details: { fields: Record<string, string> } } }).error.details
        .fields,
    ),
  ).toContain("evidence");
}

/** A one-pixel PNG, as a customer photographing damage would send. */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100" +
    "05fe02fa0000000049454e44ae426082",
  "hex",
);

function multipart(filename: string, contentType: string, bytes: Buffer) {
  const boundary = `----qcclaim${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

/**
 * Upload one evidence file through the real endpoint (#1022).
 *
 * Through the route rather than straight into the table, because the four
 * columns the citation rule reads are written by the upload and a fixture that
 * set three of them would make every scenario below pass for a reason the
 * product does not have.
 */
function uploadEvidence(cookie: string, orderId: string, bytes: Buffer = PNG) {
  const part = multipart("damage.png", "image/png", bytes);
  return app.inject({
    method: "POST",
    url: `/me/orders/${orderId}/claims/evidence`,
    headers: { ...part.headers, cookie },
    payload: part.payload,
  });
}

async function evidenceId(cookie: string, orderId: string): Promise<string> {
  const res = await uploadEvidence(cookie, orderId);
  if (res.statusCode !== 201) throw new Error(`evidence upload failed: ${res.body.slice(0, 200)}`);
  return res.json().assetId as string;
}

describe("GET /me/returns/reasons — the reasons a return may be raised under", () => {
  it("lists reasons whose rules differ, so the storefront can render each", async () => {
    const actor = await asUser(app);
    const res = await app.inject({
      method: "GET",
      url: "/me/returns/reasons",
      headers: { cookie: actor.cookie },
    });

    expect(res.statusCode).toBe(200);
    const byKey = new Map(
      (
        res.json().reasons as {
          key: string;
          deadlineDays: number | null;
          requiresEvidence: boolean;
        }[]
      ).map((reason) => [reason.key, reason]),
    );
    // Two different shapes, not one golden row: a deadline and no evidence
    // against no deadline and evidence required. A list that returned one shape
    // for everything would satisfy a single-row assertion.
    expect(byKey.get("withdrawal")).toMatchObject({ deadlineDays: 14, requiresEvidence: false });
    expect(byKey.get("authenticity")).toMatchObject({
      deadlineDays: null,
      requiresEvidence: true,
    });
  });

  it("🔴 omits a reason the owner has deactivated", async () => {
    // The reason rows are an owner's data, not a constant, so withdrawing one
    // has to take it off the storefront. A reason still offered after it was
    // deactivated is a claim a customer raises and the service then refuses.
    const actor = await asUser(app);
    await prisma.claimReason.update({ where: { key: "wrong_item" }, data: { isActive: false } });

    const res = await app.inject({
      method: "GET",
      url: "/me/returns/reasons",
      headers: { cookie: actor.cookie },
    });
    const keys = (res.json().reasons as { key: string }[]).map((reason) => reason.key);
    expect(keys).not.toContain("wrong_item");
    expect(keys, "the premise: the others are still there").toContain("withdrawal");
  });

  it("🔴 carries the customer's rules and none of the operational policy", async () => {
    // `restocks` and `refundsShipping` decide what happens to the goods and the
    // carriage after a return is accepted. They are the shop's policy, not the
    // customer's business, and publishing them would tell a claimant which
    // reason is cheapest for them to pick.
    const actor = await asUser(app);
    const res = await app.inject({
      method: "GET",
      url: "/me/returns/reasons",
      headers: { cookie: actor.cookie },
    });

    for (const reason of res.json().reasons as Record<string, unknown>[]) {
      expect(Object.keys(reason).sort()).toEqual([
        "deadlineDays",
        "key",
        "name",
        "nameKey",
        "requiresEvidence",
      ]);
    }
    // The premise: the row HAS the fields being kept back.
    const row = await prisma.claimReason.findUniqueOrThrow({ where: { key: "withdrawal" } });
    expect(row).toHaveProperty("restocks");
    expect(row).toHaveProperty("refundsShipping");
  });

  it("is never cached by a shared cache, and refuses a caller with no session", async () => {
    const actor = await asUser(app);
    const mine = await app.inject({
      method: "GET",
      url: "/me/returns/reasons",
      headers: { cookie: actor.cookie },
    });
    expect(String(mine.headers["cache-control"])).toBe("private, no-store");

    expect(asGuest().cookie).toBeUndefined();
    const guest = await app.inject({ method: "GET", url: "/me/returns/reasons" });
    expect(guest.statusCode).toBe(401);
  });
});

describe("GET /me/orders/{id}/claims — the returns I raised against this order", () => {
  it("lists this order's claims, and answers the empty set rather than a 404", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);

    const empty = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/claims`,
      headers: { cookie: actor.cookie },
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().claims).toEqual([]);

    const created = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(created.statusCode, created.body.slice(0, 250)).toBe(201);

    const listed = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/claims`,
      headers: { cookie: actor.cookie },
    });
    expect(listed.json().claims).toHaveLength(1);
    expect(listed.json().claims[0].id).toBe(created.json().claim.id);
    expect(listed.json().claims[0].orderId).toBe(order.id);
  });

  it("🔴 answers another customer's order exactly as it answers one that never existed", async () => {
    const mine = await asUser(app);
    const theirs = await asUser(app);
    const order = await deliveredOrderFor(theirs.id, theirs.email);
    await raise(theirs.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });

    const get = (id: string) =>
      app.inject({
        method: "GET",
        url: `/me/orders/${id}/claims`,
        headers: { cookie: mine.cookie },
      });

    const somebodyElses = await get(order.id);
    const neverWas = await get(NEVER_ISSUED);

    expect(somebodyElses.statusCode).toBe(404);
    expectError(somebodyElses, 404);
    expect(neverWas.body, "an order that is not mine must look like one that never was").toBe(
      somebodyElses.body,
    );
    // The premise: there WAS a claim to have leaked.
    expect(await prisma.claim.count()).toBe(1);
  });

  it("refuses a caller with no session", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const res = await app.inject({ method: "GET", url: `/me/orders/${order.id}/claims` });
    expect(res.statusCode).toBe(401);
  });
});

describe("POST /me/orders/{id}/claims — raising a return against specific lines", () => {
  it("raises one, leaves the order alone, and shows it back with what was asked", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email, 2);

    const res = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1, reason: "Changed my mind" }],
      note: "Please collect on a weekday",
    });
    expect(res.statusCode, res.body.slice(0, 250)).toBe(201);

    // The round trip, in the row rather than the response.
    const claim = await prisma.claim.findFirstOrThrow({
      where: { orderId: order.id },
      include: { items: true },
    });
    expect(claim.userId).toBe(actor.id);
    expect(claim.reasonKey).toBe("withdrawal");
    expect(claim.note).toBe("Please collect on a weekday");
    expect(claim.items).toHaveLength(1);
    expect(claim.items[0]!.orderLineId).toBe(order.lines[0]!.id);
    expect(claim.items[0]!.requestedQty).toBe(1);
    expect(claim.items[0]!.claimedReason).toBe("Changed my mind");
    // The order is untouched: a return is a claim ABOUT an order, not a change to it.
    const untouched = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(untouched.stateKey).toBe("delivered");
  });

  it("🔴 freezes the deadline onto the claim, so shortening the reason cannot re-litigate it", async () => {
    // AC2's second half, and the one the integration suite does not carry. The
    // window is data an owner edits without a deploy, so a claim already
    // accepted under a fourteen-day rule must not become late because somebody
    // set the rule to two days afterwards.
    const actor = await asUser(app);
    const delivered = new Date(Date.now() - 3 * DAY_MS);
    const order = await deliveredOrderFor(actor.id, actor.email, 1, delivered);

    const created = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(created.statusCode).toBe(201);
    const frozen = created.json().claim.deadlineAt as string;
    expect(frozen, "a reason with a window writes one onto the claim").toBeTruthy();
    // Measured from the DELIVERY event, not from the order date or from now.
    expect(new Date(frozen).getTime()).toBe(delivered.getTime() + 14 * DAY_MS);

    await prisma.claimReason.update({ where: { key: "withdrawal" }, data: { deadlineDays: 1 } });

    const read = await app.inject({
      method: "GET",
      url: `/me/returns/${created.json().claim.id}`,
      headers: { cookie: actor.cookie },
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().claim.deadlineAt, "the claim keeps the window it was raised under").toBe(
      frozen,
    );
  });

  it("🔴 refuses a windowed reason before delivery, and accepts an unwindowed one", async () => {
    // AC3, both halves in one test because either alone is satisfied by a
    // service that answers the same thing to everything. A piece does not
    // become authentic because a fortnight passed, and it does not need to have
    // been delivered for its authenticity to be in question.
    const actor = await asUser(app);
    const undelivered = await orderFor(actor.id, actor.email);
    // Paid and not yet delivered: an unwindowed reason still needs a sale
    // (#9: F-127), and this is the order it is meant for.
    await prisma.order.update({
      where: { id: undelivered.id },
      data: { stateKey: "paid", paymentStatus: "PAID" },
    });

    const windowed = await raise(actor.cookie, undelivered.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: undelivered.lines[0]!.id, quantity: 1 }],
    });
    expect(windowed.statusCode).toBe(409);
    expect(windowed.body).toContain("deliver");
    expect(await prisma.claim.count(), "a refusal writes nothing").toBe(0);

    const unwindowed = await raise(actor.cookie, undelivered.id, {
      reasonKey: "authenticity",
      items: [{ orderLineId: undelivered.lines[0]!.id, quantity: 1 }],
      // Real evidence since #1022 — the ids are resolved and owner-checked, so
      // a string would be refused before the eligibility rule is reached.
      evidenceAssetIds: [await evidenceId(actor.cookie, undelivered.id)],
    });
    expect(unwindowed.statusCode, unwindowed.body.slice(0, 250)).toBe(201);
    expect(unwindowed.json().claim.deadlineAt, "no deadline at all, not a computed one").toBeNull();
  });

  it("🔴 refuses a claim raised after the window, naming the days it allowed", async () => {
    // The storefront renders the refusal, so the number has to travel with it.
    const actor = await asUser(app);
    const order = await deliveredOrderFor(
      actor.id,
      actor.email,
      1,
      new Date(Date.now() - 15 * DAY_MS),
    );

    const res = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(res.statusCode).toBe(409);
    expect(res.body, "the deadline is a parameter of the refusal").toContain("14");
    expect(await prisma.claim.count()).toBe(0);

    // The control: one day inside the window is accepted, so the refusal above
    // is about the date rather than about the reason being unusable.
    const inTime = await deliveredOrderFor(
      actor.id,
      actor.email,
      1,
      new Date(Date.now() - 13 * DAY_MS),
    );
    const accepted = await raise(actor.cookie, inTime.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: inTime.lines[0]!.id, quantity: 1 }],
    });
    expect(accepted.statusCode).toBe(201);
  });

  it("🔴 refuses a reason that requires evidence when none is attached, before writing", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);

    const res = await raise(actor.cookie, order.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(res.statusCode).toBe(422);
    expect(await prisma.claim.count(), "nothing was written").toBe(0);
    expect(await prisma.claimItem.count()).toBe(0);
  });

  it("🔴 refuses the same line twice, naming the item; a cancelled claim frees it again", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const line = order.lines[0]!;

    const first = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: line.id, quantity: 1 }],
    });
    expect(first.statusCode).toBe(201);

    const second = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: line.id, quantity: 1 }],
    });
    expect(second.statusCode).toBe(409);
    // NAMED, because "that item is already coming back" is actionable and
    // "conflict" is not — an order of forty lines needs to say which.
    expect(second.body).toContain(line.title);
    expect(await prisma.claim.count()).toBe(1);

    const cancelled = await app.inject({
      method: "POST",
      url: `/me/returns/${first.json().claim.id}/cancel`,
      headers: { cookie: actor.cookie },
      payload: { confirm: true },
    });
    expect(cancelled.statusCode, cancelled.body.slice(0, 250)).toBe(200);

    const third = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: line.id, quantity: 1 }],
    });
    expect(third.statusCode, "a withdrawn claim does not hold the item hostage").toBe(201);
    expect(await prisma.claim.count()).toBe(2);
  });

  it("🔴 refuses more than the ordered quantity of a line", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    expect(order.lines[0]!.quantity, "the premise: one was ordered").toBe(1);

    const res = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 2 }],
    });
    expect(res.statusCode).toBe(422);
    expect(await prisma.claim.count()).toBe(0);
  });

  it.each([
    ["no reasonKey", { items: [{ orderLineId: "x", quantity: 1 }] }],
    ["no items at all", { reasonKey: "withdrawal" }],
    ["an empty item list", { reasonKey: "withdrawal", items: [] }],
    ["a quantity of zero", { reasonKey: "withdrawal", items: [{ orderLineId: "x", quantity: 0 }] }],
    [
      "a field the body does not declare",
      { reasonKey: "withdrawal", items: [{ orderLineId: "x", quantity: 1 }], userId: "someone" },
    ],
    [
      "a note past the bound",
      {
        reasonKey: "withdrawal",
        items: [{ orderLineId: "x", quantity: 1 }],
        note: "n".repeat(2001),
      },
    ],
  ])("refuses %s, naming the field", async (_label, payload) => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const res = await raise(actor.cookie, order.id, payload);
    expectValidationError(res);
    expect(await prisma.claim.count()).toBe(0);
  });

  it("refuses an unknown reason and a line that is not on this order, writing nothing", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const elsewhere = await deliveredOrderFor(actor.id, actor.email);

    const unknownReason = await raise(actor.cookie, order.id, {
      reasonKey: "no_such_reason",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(unknownReason.statusCode).toBe(404);

    const foreignLine = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: elsewhere.lines[0]!.id, quantity: 1 }],
    });
    expect(foreignLine.statusCode).toBe(404);
    expect(await prisma.claim.count()).toBe(0);
  });

  it("🔴 answers another customer's order exactly as it answers one that never existed", async () => {
    const mine = await asUser(app);
    const theirs = await asUser(app);
    const order = await deliveredOrderFor(theirs.id, theirs.email);

    const body = {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    };
    const somebodyElses = await raise(mine.cookie, order.id, body);
    const neverWas = await raise(mine.cookie, NEVER_ISSUED, body);

    expect(somebodyElses.statusCode).toBe(404);
    expect(neverWas.body, "holding a real line id for it changes nothing").toBe(somebodyElses.body);
    expect(await prisma.claim.count()).toBe(0);
  });

  it("refuses a caller with no session", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/claims`,
      payload: {
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      },
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.claim.count()).toBe(0);
  });
});

describe("POST /me/orders/{id}/claims — the evidence a reason demands is resolved, owned and stored", () => {
  // 🔴 This block used to pin the DEFECT (#1022): "accepts any string as
  // evidence, stores none of it, and keeps no link to an asset". It was right
  // to write it — the behaviour was reproducible from the repository rather
  // than only from the issue — and it goes green by the fix not existing, so it
  // is REWRITTEN here rather than deleted. E2 is the same request, inverted.
  //
  // The requirement was enforced by COUNTING the ids. They were never resolved,
  // never checked against the caller and never stored, so forty characters of
  // nothing satisfied a rule three reasons depend on, and the photographs an
  // inspector opens an authenticity claim to look at existed for exactly as
  // long as the request did.
  //
  // 🔴 And there was no door. No customer-facing endpoint accepted an upload at
  // all, so the requirement could only ever be satisfied with a string — which
  // is why the repair is an endpoint AND a check, not a check alone.

  it("E1 201 🔴 — an uploaded file is cited, stored against the claim, and answered back", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const assetId = await evidenceId(actor.cookie, order.id);

    const res = await raise(actor.cookie, order.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      evidenceAssetIds: [assetId],
    });
    expect(res.statusCode, res.body.slice(0, 250)).toBe(201);
    expect(res.json().claim.evidenceAssetIds).toEqual([assetId]);

    // Stored, which is the half the issue is named for — and stored where the
    // attachment registry says a claim's media lives, not in a column of its
    // own.
    const claimId = res.json().claim.id as string;
    const rows = await prisma.attachment.findMany({
      where: { ownerType: "claim", ownerId: claimId, group: "evidence" },
    });
    expect(rows.map((row) => row.assetId)).toEqual([assetId]);

    // And the read gives it back, so the inspector's screen has something.
    const read = await app.inject({
      method: "GET",
      url: `/me/returns/${claimId}`,
      headers: { cookie: actor.cookie },
    });
    expect(read.json().claim.evidenceAssetIds).toEqual([assetId]);
  });

  it("E2 422 🔴 — forty characters of nothing no longer satisfies the requirement", async () => {
    // The before-picture, inverted. This exact request answered 201.
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);

    const res = await raise(actor.cookie, order.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      evidenceAssetIds: ["x".repeat(40)],
    });
    expectEvidenceRefusal(res);
    expect(await prisma.claim.count(), "a refusal writes nothing").toBe(0);
  });

  it("E3 422 — the empty-list refusal that always worked still works", async () => {
    // The rule that DID hold, asserted beside the ones that did not, so a
    // repair cannot quietly trade one for the other.
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);

    const res = await raise(actor.cookie, order.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      evidenceAssetIds: [],
    });
    expectEvidenceRefusal(res);
  });

  it("E4 422 🔴 — another customer's evidence cannot be cited, and says nothing about it", async () => {
    const stranger = await asUser(app);
    const strangerOrder = await deliveredOrderFor(stranger.id, stranger.email);
    const theirs = await evidenceId(stranger.cookie, strangerOrder.id);

    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const res = await raise(actor.cookie, order.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      evidenceAssetIds: [theirs],
    });
    expectEvidenceRefusal(res);

    // 🔒 Byte for byte the answer an id that never existed gets. A refusal that
    // distinguished them would tell a caller holding a guessed id that the file
    // is there.
    const invented = await raise(actor.cookie, order.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      evidenceAssetIds: [NEVER_ISSUED],
    });
    expect(invented.body).toBe(res.body);
  });

  it("E5 422 🔴 — nor evidence this customer uploaded against a DIFFERENT order", async () => {
    // The actor is identical on both sides, so only the intent can refuse it.
    const actor = await asUser(app);
    const elsewhere = await deliveredOrderFor(actor.id, actor.email);
    const here = await deliveredOrderFor(actor.id, actor.email);
    const wrongOrder = await evidenceId(actor.cookie, elsewhere.id);

    const res = await raise(actor.cookie, here.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: here.lines[0]!.id, quantity: 1 }],
      evidenceAssetIds: [wrongOrder],
    });
    expectEvidenceRefusal(res);
  });

  it("E6 422 🔴 — a file is cited once; the claim that used it keeps it", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email, 2);
    const assetId = await evidenceId(actor.cookie, order.id);

    const first = await raise(actor.cookie, order.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      evidenceAssetIds: [assetId],
    });
    expect(first.statusCode, first.body.slice(0, 200)).toBe(201);

    const second = await raise(actor.cookie, order.id, {
      reasonKey: "damaged",
      items: [{ orderLineId: order.lines[1]!.id, quantity: 1 }],
      evidenceAssetIds: [assetId],
    });
    expectEvidenceRefusal(second);
    expect(await prisma.claim.count(), "and the first claim stands").toBe(1);
    expect(
      await prisma.attachment.count({ where: { assetId } }),
      "still filed against exactly one claim",
    ).toBe(1);
  });

  it("E7 201 🔴 — a reason that needs none still STORES what is volunteered", async () => {
    // Decided rather than inherited: a customer who photographs a withdrawal is
    // being helpful, and refusing the file would be a surprise. It goes through
    // exactly the same checks — the difference is only whether it is demanded.
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const assetId = await evidenceId(actor.cookie, order.id);

    const res = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      evidenceAssetIds: [assetId],
    });
    expect(res.statusCode, res.body.slice(0, 250)).toBe(201);
    expect(res.json().claim.evidenceAssetIds).toEqual([assetId]);
  });

  it("E8 201 🔴 — an unevidenced claim reads back an EMPTY list, not a missing field", async () => {
    // What every claim raised before this looks like: no evidence, and the
    // read says so rather than omitting the property and leaving a client to
    // guess whether the return has photographs nobody can see.
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const res = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(res.json().claim.evidenceAssetIds).toEqual([]);
  });
});

describe("POST /me/orders/{id}/claims/evidence — the door the evidence comes through", () => {
  it("U1 201 🔴 — answers an id and nothing that locates the file", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);

    const res = await uploadEvidence(actor.cookie, order.id);
    expect(res.statusCode, res.body.slice(0, 250)).toBe(201);
    expect(Object.keys(res.json()).sort()).toEqual(["assetId", "mimeType", "originalName"]);

    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: res.json().assetId } });
    // 🔒 Private, because a damage photograph is of somebody's purchase and
    // usually of their home. The public proxy refuses a private asset, so the
    // id in the answer is not a way to fetch it.
    expect(asset.isPrivate).toBe(true);
    expect(res.body, "no storage key, no bucket").not.toContain(asset.storageKey);
    expect(asset.uploadIntent, "stamped for THIS order, and nothing else").toBe(
      `claim_evidence:${order.id}`,
    );
    expect(asset.uploadIntentUsedAt, "and unspent until a claim cites it").toBeNull();
  });

  it("U2 404 🔴 — somebody else's order is the same answer as an order that never existed", async () => {
    const stranger = await asUser(app);
    const theirs = await deliveredOrderFor(stranger.id, stranger.email);

    const actor = await asUser(app);
    const onTheirs = await uploadEvidence(actor.cookie, theirs.id);
    const onNothing = await uploadEvidence(actor.cookie, NEVER_ISSUED);
    expectError(onTheirs, 404);
    expect(onTheirs.body).toBe(onNothing.body);
    expect(await prisma.asset.count(), "and a refusal stores nothing").toBe(0);
  });

  it("U3 401 — an anonymous caller cannot upload evidence at all", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const part = multipart("damage.png", "image/png", PNG);
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/claims/evidence`,
      headers: part.headers,
      payload: part.payload,
    });
    expectError(res, 401);
    expect(await prisma.asset.count()).toBe(0);
  });

  it("U4 422 — the policy refuses a type it does not allow, before anything is stored", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const part = multipart("notes.txt", "text/plain", Buffer.from("not a photograph"));
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/claims/evidence`,
      headers: { ...part.headers, cookie: actor.cookie },
      payload: part.payload,
    });
    expectError(res, 422);
    expect(await prisma.asset.count()).toBe(0);
  });

  it("U5 400 — a multipart body with no file part", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const boundary = "----qcnofile";
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/claims/evidence`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        cookie: actor.cookie,
      },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nno file\r\n--${boundary}--\r\n`,
      ),
    });
    expectError(res, 400);
  });
});

describe("GET /me/returns/{id} — one of my returns", () => {
  it("returns the claim with the items and the frozen line value", async () => {
    const actor = await asUser(app);
    const order = await deliveredOrderFor(actor.id, actor.email);
    const created = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(created.statusCode).toBe(201);

    const res = await app.inject({
      method: "GET",
      url: `/me/returns/${created.json().claim.id}`,
      headers: { cookie: actor.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().claim).toMatchObject({
      id: created.json().claim.id,
      orderId: order.id,
      reasonKey: "withdrawal",
      stateKey: "raised",
    });
    expect(res.json().claim.items).toHaveLength(1);
    // Frozen from the line at raise time, so an edit to the order afterwards
    // cannot move what this claim is worth.
    expect(res.json().claim.items[0].lineGrossMinor).toBe(122_00);
    expect(String(res.headers["cache-control"])).toBe("private, no-store");
  });

  it("🔴 answers another customer's claim exactly as it answers an id that never existed", async () => {
    const mine = await asUser(app);
    const theirs = await asUser(app);
    const order = await deliveredOrderFor(theirs.id, theirs.email);
    const created = await raise(theirs.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(created.statusCode).toBe(201);

    const get = (id: string) =>
      app.inject({ method: "GET", url: `/me/returns/${id}`, headers: { cookie: mine.cookie } });

    const somebodyElses = await get(created.json().claim.id);
    const neverWas = await get(NEVER_ISSUED);

    expect(somebodyElses.statusCode).toBe(404);
    expect(neverWas.body).toBe(somebodyElses.body);
  });

  it("refuses an id past the declared bound, and a caller with no session", async () => {
    const actor = await asUser(app);
    const long = await app.inject({
      method: "GET",
      url: `/me/returns/${"x".repeat(41)}`,
      headers: { cookie: actor.cookie },
    });
    expectValidationError(long);

    const guest = await app.inject({ method: "GET", url: `/me/returns/${NEVER_ISSUED}` });
    expect(guest.statusCode).toBe(401);
  });
});

describe("POST /me/returns/{id}/cancel — withdrawing a return I raised", () => {
  /** A claim in the raised state, belonging to this actor. */
  async function raisedClaim(actor: { cookie: string; id: string; email: string }) {
    const order = await deliveredOrderFor(actor.id, actor.email);
    const created = await raise(actor.cookie, order.id, {
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(created.statusCode, created.body.slice(0, 250)).toBe(201);
    return created.json().claim.id as string;
  }

  it("🔴 withdraws a raised claim, and the row says so", async () => {
    const actor = await asUser(app);
    const claimId = await raisedClaim(actor);

    const res = await app.inject({
      method: "POST",
      url: `/me/returns/${claimId}/cancel`,
      headers: { cookie: actor.cookie },
      payload: { confirm: true, note: "Found it after all" },
    });
    expect(res.statusCode, res.body.slice(0, 250)).toBe(200);
    expect(res.json().claim.stateKey).toBe("cancelled");

    const row = await prisma.claim.findUniqueOrThrow({ where: { id: claimId } });
    expect(row.stateKey).toBe("cancelled");
    expect(row.resolvedAt, "a withdrawal resolves it").not.toBeNull();
  });

  it("🔴 refuses a withdrawal once the goods are with us, naming the state it reached", async () => {
    // AC7. Once we hold the goods, finishing the decision is ours — and the
    // refusal has to say which state it moved to, because "no" without a reason
    // sends the customer to support.
    const actor = await asUser(app);
    const claimId = await raisedClaim(actor);
    await prisma.claim.update({ where: { id: claimId }, data: { stateKey: "received" } });

    const res = await app.inject({
      method: "POST",
      url: `/me/returns/${claimId}/cancel`,
      headers: { cookie: actor.cookie },
      payload: { confirm: true },
    });
    expectError(res, 409);
    expect(res.body, "the refusal names the state").toContain("received");

    const row = await prisma.claim.findUniqueOrThrow({ where: { id: claimId } });
    expect(row.stateKey, "and the refused attempt moved nothing").toBe("received");
  });

  it("🔴 refuses an unconfirmed withdrawal, which the schema's `confirm` alone does not decide", async () => {
    // `confirm` is required by the body schema, so omitting it is a 400. Sending
    // `false` satisfies the schema and must still be refused — the guard on the
    // transition is what decides, and a test that only omitted the field would
    // exercise the schema and report the guard as covered.
    const actor = await asUser(app);
    const claimId = await raisedClaim(actor);

    const omitted = await app.inject({
      method: "POST",
      url: `/me/returns/${claimId}/cancel`,
      headers: { cookie: actor.cookie },
      payload: {},
    });
    expectValidationError(omitted);

    const declined = await app.inject({
      method: "POST",
      url: `/me/returns/${claimId}/cancel`,
      headers: { cookie: actor.cookie },
      payload: { confirm: false },
    });
    expect(declined.statusCode).not.toBe(200);

    const row = await prisma.claim.findUniqueOrThrow({ where: { id: claimId } });
    expect(row.stateKey, "neither attempt withdrew it").toBe("raised");
  });

  it("🔴 checks ownership BEFORE the transition, so a stranger cannot probe a claim's state", async () => {
    // The sharp one. If the transition ran first, a stranger would get 409
    // "already received" for a claim that has moved and 404 for one that has
    // not — which is a state oracle over somebody else's return. Both of the
    // other customer's claims must answer exactly what an id that never existed
    // answers.
    const mine = await asUser(app);
    const theirs = await asUser(app);
    const raisedId = await raisedClaim(theirs);
    const movedId = await raisedClaim(theirs);
    await prisma.claim.update({ where: { id: movedId }, data: { stateKey: "received" } });

    const send = (id: string) =>
      app.inject({
        method: "POST",
        url: `/me/returns/${id}/cancel`,
        headers: { cookie: mine.cookie },
        payload: { confirm: true },
      });

    const stillRaised = await send(raisedId);
    const alreadyMoved = await send(movedId);
    const neverWas = await send(NEVER_ISSUED);

    expect(stillRaised.statusCode).toBe(404);
    expect(alreadyMoved.statusCode, "not a 409, which would reveal the state").toBe(404);
    expect(alreadyMoved.body, "and not a different 404 either").toBe(stillRaised.body);
    expect(neverWas.body).toBe(stillRaised.body);

    // Neither claim moved.
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: raisedId } })).stateKey).toBe(
      "raised",
    );
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: movedId } })).stateKey).toBe(
      "received",
    );
  });

  it("refuses a caller with no session", async () => {
    const actor = await asUser(app);
    const claimId = await raisedClaim(actor);
    const res = await app.inject({
      method: "POST",
      url: `/me/returns/${claimId}/cancel`,
      payload: { confirm: true },
    });
    expect(res.statusCode).toBe(401);
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claimId } })).stateKey).toBe(
      "raised",
    );
  });
});
