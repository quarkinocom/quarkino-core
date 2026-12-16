import { createHmac, timingSafeEqual } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
// What the operators are told, kept rather than sent.
const told = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<typeof import("../../src/services/notifications/notify.js")>()),
  notify: told.notify,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { asAdminWithCapability } = await import("../helpers/actors.js");
const { mintStepUpToken } = await import("../../src/services/security/step-up.service.js");
const { emit } = await import("../../src/services/events/emit.js");
const { dispatchPending } = await import("../../src/services/events/dispatch.js");
const { ORDER_PLACED } = await import("../../src/modules/commerce/public/events.js");
const { sendWebhookDelivery, SUBSCRIPTION_DISABLED_EVENT } =
  await import("../../src/services/webhooks/deliveries.js");
type Fetch = typeof import("../../src/lib/http/safe-fetch.js").safeFetch;

/**
 * Outbound webhooks end to end (#1246 T8), as `docs/webhooks.md` tells a
 * receiver they behave.
 *
 * An operator subscribes at the desk; an order is stated in a transaction;
 * the dispatcher makes the delivery; the sender posts it. The receiver here
 * is written from the page and nothing else: it verifies each request with
 * the page's own algorithm (not the instance's `verifyWebhook`) and checks
 * each body against the API document's `webhooks`, the contract the page
 * points to. Then a rotation and a re-send carry two signatures, one per
 * secret, under the same `webhook-id`, and a test event answered 410 switches
 * the subscription off. No request leaves the machine: the way out is the
 * receiver below.
 */

let app: FastifyInstance;
let envelopeOf: (key: string) => ReturnType<Ajv2020["compile"]>;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  const document = app.swagger() as unknown as {
    webhooks: Record<
      string,
      { post: { requestBody: { content: { "application/json": { schema: object } } } } }
    >;
  };
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats.default(ajv);
  envelopeOf = (key) =>
    ajv.compile(document.webhooks[key]!.post.requestBody.content["application/json"].schema);
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  vi.clearAllMocks();
  await resetDatabase();
  await setFeature("webhooks", true);
});

const BASE = "/admin/webhooks";
const RECEIVER = "https://erp.example.com/hooks/quarkino";

/** `docs/webhooks.md`'s verification, as a receiver would copy it. */
function verifiesWith(secret: string, headers: Record<string, string>, body: string): boolean {
  const id = headers["webhook-id"];
  const timestamp = Number(headers["webhook-timestamp"]);
  if (!id || !Number.isInteger(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return (headers["webhook-signature"] ?? "").split(" ").some((signature) => {
    const [version, value] = signature.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

interface Received {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** The receiver: keeps each request and answers `status`. */
function receiver(status: number) {
  const received: Received[] = [];
  const fetch: Fetch = async (url, options = {}) => {
    received.push({ url, headers: options.headers ?? {}, body: options.body ?? "" });
    return { url, status, redirects: 0, bytesRead: 0 };
  };
  return { fetch, received };
}

describe("outbound webhooks, from the desk to a receiver that follows docs/webhooks.md", () => {
  it("an order reaches the receiver signed and in the published envelope; a rotation and a re-send sign it twice under the same id; a 410 switches the subscription off", async () => {
    const actor = await asAdminWithCapability(app, ["webhooks:manage"]);
    const stepUp = await mintStepUpToken(app, actor.id);
    const cookie = `${actor.cookie}; step_up=${stepUp.token}`;
    const desk = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

    // The operator subscribes, and is shown the secret once.
    const made = await desk("POST", BASE, { url: RECEIVER, events: [ORDER_PLACED.key] });
    expect(made.statusCode, made.body).toBe(201);
    const { webhookSubscription, secret: first } = made.json() as {
      webhookSubscription: { id: string };
      secret: string;
    };

    // An order is stated with the transaction that makes it; the dispatcher
    // makes the delivery and puts its send on the queue.
    const organization = await prisma.organization.findFirstOrThrow({ select: { id: true } });
    await prisma.$transaction((tx) =>
      emit(tx, ORDER_PLACED, { orderId: "order-e2e", organizationId: organization.id }),
    );
    await dispatchPending();
    const delivery = await prisma.webhookDelivery.findFirstOrThrow({
      where: { subscriptionId: webhookSubscription.id },
    });
    const add = queues.webhookQueue.add as ReturnType<typeof vi.fn>;
    expect(add.mock.calls.map((call) => (call[2] as { jobId: string }).jobId)).toEqual([
      `webhook-${delivery.id}`,
    ]);

    // The send: one signature, by the secret the operator was shown.
    const up = receiver(200);
    expect(await sendWebhookDelivery(delivery.id, { fetch: up.fetch })).toMatchObject({
      outcome: "delivered",
    });
    const [sent] = up.received;
    expect(sent!.url).toBe(RECEIVER);
    expect(sent!.headers["webhook-signature"]!.split(" ")).toHaveLength(1);
    expect(verifiesWith(first, sent!.headers, sent!.body)).toBe(true);
    expect(verifiesWith(first, sent!.headers, `${sent!.body} `)).toBe(false);
    const body = JSON.parse(sent!.body) as { type: string; data: unknown };
    const placed = envelopeOf(ORDER_PLACED.key);
    expect(placed(body), JSON.stringify(placed.errors)).toBe(true);
    expect(body).toMatchObject({
      type: ORDER_PLACED.key,
      data: { orderId: "order-e2e", organizationId: organization.id },
    });
    expect(sent!.headers["webhook-id"]).toBe(delivery.eventId);

    // A rotation, then a re-send: two signatures, each verifying with one
    // secret, and the event's id unchanged so the receiver dedupes it.
    const rotated = await desk("POST", `${BASE}/${webhookSubscription.id}/rotate-secret`, {});
    expect(rotated.statusCode, rotated.body).toBe(200);
    const second = (rotated.json() as { secret: string }).secret;
    const resent = await desk(
      "POST",
      `${BASE}/${webhookSubscription.id}/deliveries/${delivery.id}/resend`,
    );
    expect(resent.statusCode, resent.body).toBe(202);
    expect(await sendWebhookDelivery(delivery.id, { fetch: up.fetch })).toMatchObject({
      outcome: "delivered",
    });
    const again = up.received[1]!;
    expect(again.headers["webhook-id"]).toBe(sent!.headers["webhook-id"]);
    expect(again.headers["webhook-signature"]!.split(" ")).toHaveLength(2);
    expect(verifiesWith(second, again.headers, again.body)).toBe(true);
    expect(verifiesWith(first, again.headers, again.body)).toBe(true);
    expect(
      verifiesWith(`whsec_${Buffer.alloc(32).toString("base64")}`, again.headers, again.body),
    ).toBe(false);

    // The test event, answered 410: in its own envelope, and the endpoint is
    // gone, so the subscription is switched off and the operators are told.
    const tested = await desk("POST", `${BASE}/${webhookSubscription.id}/test`);
    expect(tested.statusCode, tested.body).toBe(202);
    const testId = (tested.json() as { webhookDelivery: { id: string } }).webhookDelivery.id;
    const gone = receiver(410);
    expect(await sendWebhookDelivery(testId, { fetch: gone.fetch })).toMatchObject({
      outcome: "failed",
      statusCode: 410,
    });
    const test = gone.received[0]!;
    expect(verifiesWith(second, test.headers, test.body)).toBe(true);
    const testBody = JSON.parse(test.body) as unknown;
    const testEnvelope = envelopeOf("webhook.test");
    expect(testEnvelope(testBody), JSON.stringify(testEnvelope.errors)).toBe(true);
    expect(testBody).toMatchObject({
      type: "webhook.test",
      data: { subscriptionId: webhookSubscription.id },
    });

    const read = await desk("GET", `${BASE}/${webhookSubscription.id}`);
    expect(read.json().webhookSubscription).toMatchObject({
      enabled: false,
      disabledReason: "gone",
    });
    expect(told.notify).toHaveBeenCalledWith(
      SUBSCRIPTION_DISABLED_EVENT,
      expect.objectContaining({ subscriptionId: webhookSubscription.id, host: "erp.example.com" }),
    );
    const log = await desk("GET", `${BASE}/${webhookSubscription.id}/deliveries`);
    expect(
      (
        log.json() as {
          webhookDeliveries: Array<{ eventKey: string; status: string; resends: number }>;
        }
      ).webhookDeliveries.map((row) => [row.eventKey, row.status, row.resends]),
    ).toEqual([
      ["webhook.test", "FAILED", 0],
      [ORDER_PLACED.key, "DELIVERED", 1],
    ]);
  });
});
