import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /webhooks/carrier/{providerKey}  (tier 3, machine).
 * Scenarios: docs/endpoints/scenarios/webhooks/POST_webhooks_carrier_providerKey.md
 * Depends on: none — this is an inbound surface with no outbound half yet.
 *
 * 🔴 A DECLARED SEAM WITH NO CONSUMER IS STILL A SURFACE, AND IT IS TESTED AS ONE.
 *
 * No carrier posts here yet: M29 T29.23 declared the inbound half deliberately,
 * so a real carrier can push tracking without new routing. That makes the whole
 * of this endpoint's behaviour its REFUSALS, and they are the part that has to
 * be right before anybody wires a provider to it. A verified callback is a
 * no-op today, and S6 asserts the no-op over the rows rather than trusting the
 * 202 — the day somebody implements dispatch, an assertion that only checked
 * the status would keep passing while the seam did something unreviewed.
 */
process.env.SHIPPING_WEBHOOK_SECRET = "shipsec_t30_22";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { armEnvSecrets, pendingOrder, postSigned, sign, CARRIER_SECRET, PAYMENT_SECRET } =
  await import("./_fixtures.js");

let app: FastifyInstance;
const URL = "/webhooks/carrier/manual";

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  armEnvSecrets();
});

const body = (payload: Record<string, unknown>) => JSON.stringify(payload);
const send = (raw: string, secret = CARRIER_SECRET) => postSigned(app, URL, raw, sign(raw, secret));

describe("POST /webhooks/carrier/{providerKey} — the tracking callback seam", () => {
  it("S1 202 — a verified callback is accepted", async () => {
    const res = await send(body({ trackingCode: "TRK-1", status: "in_transit" }));
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true });
  });

  it("S2 202 — a verified callback with a different shape is accepted too", async () => {
    // The second happy input is deliberately unlike the first: nothing parses
    // the payload today, and the scenario records that rather than implying a
    // schema that does not exist.
    const res = await send(body({ events: [{ code: "DELIVERED", at: "2026-01-01T00:00:00Z" }] }));
    expect(res.statusCode).toBe(202);
  });

  it("S3 404 — an unknown carrier key is refused before any secret is read", async () => {
    const raw = body({ trackingCode: "TRK-1" });
    const signed = await postSigned(
      app,
      "/webhooks/carrier/not-a-carrier",
      raw,
      sign(raw, CARRIER_SECRET),
    );
    expect(signed.statusCode).toBe(404);
    expect(signed.json()).toEqual({ error: "unknown_provider" });

    // Identical with no signature: the order of the checks means an unknown key
    // cannot be used to learn whether the surface is armed.
    const bare = await postSigned(app, "/webhooks/carrier/not-a-carrier", raw, undefined);
    expect(bare.body).toBe(signed.body);
    expect(bare.statusCode).toBe(signed.statusCode);
  });

  it("S4 503 — an unarmed surface is distinguishable from a bad signature (bundle AC 2)", async () => {
    const raw = body({ trackingCode: "TRK-1" });
    delete process.env.SHIPPING_WEBHOOK_SECRET;
    const unarmed = await postSigned(app, URL, raw, sign(raw, CARRIER_SECRET));
    armEnvSecrets();
    const forged = await postSigned(app, URL, raw, sign(raw, "not-the-secret"));

    expect(unarmed.statusCode).toBe(503);
    expect(unarmed.json()).toEqual({ error: "webhook_not_configured" });
    expect(forged.statusCode).toBe(401);
    expect(forged.json()).toEqual({ error: "invalid_signature" });
    expect(unarmed.statusCode).not.toBe(forged.statusCode);
  });

  it("S5 401 — 🔴 a valid signature over MODIFIED content is refused (bundle AC 1)", async () => {
    const raw = body({ trackingCode: "TRK-1", status: "in_transit" });
    const signature = sign(raw, CARRIER_SECRET);
    const tampered = raw.replace("in_transit", "delivered_");
    expect(tampered).not.toBe(raw);

    // The signature sent is a well-formed 64-character hex digest, so
    // `verifySignature`'s length guard passes and the refusal comes from the
    // digest comparison itself rather than from the short-circuit in front of
    // it. A test using a malformed signature would prove only the length check.
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    const res = await postSigned(app, URL, tampered, signature);
    expect(res.statusCode).toBe(401);
  });

  it("S6 202 — a verified callback changes nothing at all (the seam is declared, not wired)", async () => {
    const order = await pendingOrder();
    const before = {
      orders: await prisma.order.count(),
      events: await prisma.orderEvent.count(),
      state: (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey,
    };

    const res = await send(body({ trackingCode: "TRK-1", orderId: order.id, status: "delivered" }));
    expect(res.statusCode).toBe(202);

    // Asserted over the rows: a payload naming a real order, claiming delivery,
    // moves nothing. The day a provider is wired here this scenario is the one
    // that has to be rewritten deliberately.
    expect(await prisma.order.count()).toBe(before.orders);
    expect(await prisma.orderEvent.count()).toBe(before.events);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      before.state,
    );
    expect(mockNotify.notify.mock.calls.length).toBe(0);
  });

  it("S7 401 — the payment surface's secret does not sign this one", async () => {
    const raw = body({ trackingCode: "TRK-1" });
    expect((await postSigned(app, URL, raw, sign(raw, PAYMENT_SECRET))).statusCode).toBe(401);
    expect((await postSigned(app, URL, raw, undefined)).statusCode).toBe(401);
    expect((await postSigned(app, URL, raw, "")).statusCode).toBe(401);
  });

  it("S8 202 — an unreadable body is accepted and ignored (bundle AC 4)", async () => {
    // Nothing parses the payload, so this is really a statement about the
    // future: an unrelated provider's traffic must not 500 the endpoint, and a
    // 5xx to a carrier buys a retry storm rather than a repair.
    const junk = "<xml>not our format</xml>";
    const res = await postSigned(app, URL, junk, sign(junk, CARRIER_SECRET));
    expect(res.statusCode).toBe(202);
    const empty = await postSigned(app, URL, "", sign("", CARRIER_SECRET));
    expect(empty.statusCode).toBe(202);
  });

  it("S9 202 — a redelivery is accepted and still changes nothing (bundle AC 3)", async () => {
    const raw = body({ trackingCode: "TRK-1", status: "delivered" });
    const results = await Promise.all([send(raw), send(raw), send(raw)]);
    // Concurrent rather than sequential, on the Stripe surface's precedent
    // (#882): a sequential loop passes against implementations a race does not.
    expect(results.map((r) => r.statusCode)).toEqual([202, 202, 202]);
    expect(await prisma.orderEvent.count()).toBe(0);
  });

  it("S10 — 🔴 the comparison is constant-time, asserted at the source (bundle AC 1)", () => {
    const source = readFileSync(
      join(import.meta.dirname, "../../../src/controllers/webhooks/carrier-webhook.controller.ts"),
      "utf8",
    );
    const verifier = source.slice(source.indexOf("function verifySignature"));
    expect(verifier).toContain("timingSafeEqual");
    expect(verifier).not.toMatch(/expected\s*===\s*provided|provided\s*===\s*expected/);
  });
});
