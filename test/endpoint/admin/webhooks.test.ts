import { MONEY_AMOUNT_MAX } from "../../../src/lib/money/amount-ceiling.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asAdminWithCapability, asAdminWithout, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { changedTables, tableDigests } = await import("../../helpers/table-fingerprint.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { decryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { newSecret, signingSecrets, ROTATION_OVERLAP_MS } =
  await import("../../../src/services/webhooks/signing.js");

/** The sends the routes put on the (mocked) webhook queue, by job id. */
const sentJobIds = () =>
  (queues.webhookQueue as { add: ReturnType<typeof vi.fn> }).add.mock.calls.map(
    (call) => (call[2] as { jobId: string }).jobId,
  );

type Capability = import("../../helpers/actors.js").GrantableCapability;

/**
 * Outbound webhooks at the desk (#1246 T5–T7): `/admin/webhooks`.
 *
 * Who may manage a subscription (the capability, a fresh step-up for a write,
 * and speaking for the instance), what a URL and an event list may be, and
 * that the secret is in one response and nowhere else. Every refusal is shown
 * to have written nothing. No request leaves the machine: nothing here sends.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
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
const ORDER_PLACED = "commerce.order.placed";
const NEW = { url: "https://erp.example.com/hooks/quarkino", events: [ORDER_PLACED] };

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter += 1)}`;

/** An operator with these capabilities and a fresh step-up, and the same without one. */
async function operator(capabilities: readonly Capability[] = ["webhooks:manage"]) {
  const actor = await asAdminWithCapability(app, capabilities);
  const stepUp = await mintStepUpToken(app, actor.id);
  return { ...actor, fresh: `${actor.cookie}; step_up=${stepUp.token}`, stale: actor.cookie };
}

const call = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  headers: Record<string, string> | string | undefined,
  payload?: unknown,
) =>
  app.inject({
    method,
    url,
    headers: typeof headers === "string" ? { cookie: headers } : (headers ?? {}),
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });

/** A subscription in the table, as T1 stores one. */
async function aSubscription(over: { url?: string; enabled?: boolean } = {}) {
  return prisma.webhookSubscription.create({
    data: {
      url: over.url ?? "https://existing.example.com/hooks",
      events: [ORDER_PLACED],
      enabled: over.enabled ?? true,
      secret: newSecret().sealed,
      createdById: "operator-1",
    },
  });
}

interface Route {
  name: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  payload?: unknown;
}

/** A delivery to a subscription, as the dispatcher and the sender leave one. */
async function aDelivery(
  subscriptionId: string,
  over: { status?: string; eventKey?: string; createdAt?: Date } = {},
) {
  return prisma.webhookDelivery.create({
    data: {
      subscriptionId,
      eventId: `evt-${unique()}`,
      eventKey: over.eventKey ?? ORDER_PLACED,
      payload: { orderId: "order-1" },
      occurredAt: new Date("2026-10-14T10:00:00Z"),
      status: over.status ?? "FAILED",
      attempts: over.status === "PENDING" ? 1 : 10,
      lastStatusCode: 500,
      lastError: "answered 500",
      ...(over.createdAt ? { createdAt: over.createdAt } : {}),
    },
  });
}

/** The ten routes, each as a request an operator with everything would be served. */
async function everyRoute(): Promise<{ reads: Route[]; writes: Route[] }> {
  const existing = await aSubscription();
  const spare = await aSubscription({ url: "https://spare.example.com/hooks" });
  const failed = await aDelivery(existing.id);
  return {
    reads: [
      { name: "list", method: "GET", url: BASE },
      { name: "read", method: "GET", url: `${BASE}/${existing.id}` },
      { name: "deliveries", method: "GET", url: `${BASE}/${existing.id}/deliveries` },
      { name: "events", method: "GET", url: `${BASE}/events` },
    ],
    writes: [
      { name: "create", method: "POST", url: BASE, payload: NEW },
      {
        name: "change",
        method: "PATCH",
        url: `${BASE}/${existing.id}`,
        payload: { description: "Ledger" },
      },
      { name: "delete", method: "DELETE", url: `${BASE}/${spare.id}` },
      {
        name: "resend",
        method: "POST",
        url: `${BASE}/${existing.id}/deliveries/${failed.id}/resend`,
      },
      { name: "rotate", method: "POST", url: `${BASE}/${existing.id}/rotate-secret`, payload: {} },
      { name: "test", method: "POST", url: `${BASE}/${existing.id}/test` },
    ],
  };
}

const snapshot = () => tableDigests(prisma);

describe("GET /admin/webhooks/ — who may manage webhook subscriptions, on every route", () => {
  it("nobody signed in is 401 on every route, a customer 403, an operator without `webhooks:manage` 403, and nothing is written", async () => {
    const { reads, writes } = await everyRoute();
    const customer = await asUser(app);
    const without = await asAdminWithout(app, "webhooks:manage");
    const stepUp = await mintStepUpToken(app, without.id);
    const before = await snapshot();
    for (const route of [...reads, ...writes]) {
      expectError(await call(route.method, route.url, undefined, route.payload), 401);
      expectError(await call(route.method, route.url, customer.cookie, route.payload), 403);
      expectError(
        await call(
          route.method,
          route.url,
          `${without.cookie}; step_up=${stepUp.token}`,
          route.payload,
        ),
        403,
      );
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
  });

  it("with the capability and no fresh step-up, every write is refused and nothing is written; the reads are served", async () => {
    const { reads, writes } = await everyRoute();
    const admin = await operator();
    const before = await snapshot();
    for (const route of writes) {
      expectError(
        await call(route.method, route.url, admin.stale, route.payload),
        403,
        "STEP_UP_REQUIRED",
      );
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
    for (const route of reads) {
      expect((await call(route.method, route.url, admin.stale)).statusCode, route.name).toBe(200);
    }
    for (const route of writes) {
      const res = await call(route.method, route.url, admin.fresh, route.payload);
      expect(res.statusCode, `${route.name}: ${res.body}`).toBeLessThan(300);
    }
  });

  it("🔒 W10 — a tenant's operator holding the capability is 403 on every route, before any row is read; holding it `:all_orgs`, served", async () => {
    const organization = await prisma.organization.create({
      data: { key: `org${unique()}`, name: "Tenant" },
    });
    const { reads, writes } = await everyRoute();
    const tenant = await asOperatorIn(app, organization, ["webhooks:manage"]);
    const tenantStepUp = await mintStepUpToken(app, tenant.id);
    const headers = {
      ...tenant.headers,
      cookie: `${tenant.cookie}; step_up=${tenantStepUp.token}`,
    };
    const before = await snapshot();
    for (const route of [...reads, ...writes]) {
      const res = await call(route.method, route.url, headers, route.payload);
      const envelope = expectError(res, 403);
      expect(envelope.key, route.name).toBe("webhook.subscriptions_are_the_instances");
    }
    // Even for an id that does not exist: the answer is about the caller.
    const missing = await call("GET", `${BASE}/nope`, headers);
    expect(expectError(missing, 403).key).toBe("webhook.subscriptions_are_the_instances");
    expect(changedTables(before, await snapshot())).toEqual([]);

    const supervisor = await asOperatorIn(app, organization, ["webhooks:manage@all_orgs"]);
    const supervisorStepUp = await mintStepUpToken(app, supervisor.id);
    const served = {
      ...supervisor.headers,
      cookie: `${supervisor.cookie}; step_up=${supervisorStepUp.token}`,
    };
    for (const route of [...reads, ...writes]) {
      const res = await call(route.method, route.url, served, route.payload);
      expect(res.statusCode, `${route.name}: ${res.body}`).toBeLessThan(300);
    }
  });

  it("answers 404 on every route while the feature is off, which is its default", async () => {
    const { reads, writes } = await everyRoute();
    const admin = await operator();
    await setFeature("webhooks", false);
    for (const route of [...reads, ...writes]) {
      expect((await call(route.method, route.url, admin.fresh, route.payload)).statusCode).toBe(
        404,
      );
    }
  });
});

describe("POST /admin/webhooks/ — a subscription and its secret", () => {
  it("creating one answers its secret once, sealed in the table, and in no other answer or audit entry", async () => {
    const admin = await operator();
    const res = await call("POST", BASE, admin.fresh, {
      ...NEW,
      url: "https://erp.example.com/hooks?token=receiver-secret",
      description: "The ERP",
    });

    expect(res.statusCode, res.body).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    const { webhookSubscription, secret } = res.json() as {
      webhookSubscription: Record<string, unknown> & { id: string };
      secret: string;
    };
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(webhookSubscription).toMatchObject({
      url: "https://erp.example.com/hooks?token=receiver-secret",
      description: "The ERP",
      events: [ORDER_PLACED],
      enabled: true,
      disabledReason: null,
      failingSince: null,
      previousSecretExpiresAt: null,
    });
    const row = await prisma.webhookSubscription.findUniqueOrThrow({
      where: { id: webhookSubscription.id },
    });
    expect(row.secret).not.toContain(secret.slice(6));
    expect(decryptSecret(row.secret)).toBe(secret);
    expect(row.createdById).toBe(admin.id);

    for (const read of [
      await call("GET", BASE, admin.stale),
      await call("GET", `${BASE}/${row.id}`, admin.stale),
    ]) {
      expect(read.statusCode).toBe(200);
      expect(read.body).not.toContain(secret.slice(6));
      expect(read.body).not.toContain("whsec_");
    }
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: AuditAction.WebhookSubscriptionCreated, targetId: row.id },
    });
    expect(audit.metadata).toEqual({
      host: "erp.example.com",
      events: [ORDER_PLACED],
      enabled: true,
    });
    expect(JSON.stringify(audit)).not.toContain("receiver-secret");
    expect(JSON.stringify(audit)).not.toContain(secret.slice(6));
  });

  it.each([
    ["not a URL", "erp.example.com/hooks", "webhook.url_invalid"],
    ["credentials in it", "https://user:pass@erp.example.com/hooks", "webhook.url_invalid"],
    ["plain http", "http://erp.example.com/hooks", "webhook.url_not_https"],
    ["a loopback address", "https://127.0.0.1/hooks", "webhook.url_private"],
    ["a private address", "https://10.1.2.3/hooks", "webhook.url_private"],
    ["the metadata address", "https://169.254.169.254/latest", "webhook.url_private"],
    ["an IPv6 loopback", "https://[::1]/hooks", "webhook.url_private"],
    ["localhost", "https://localhost/hooks", "webhook.url_private"],
    ["a bare label", "https://erp/hooks", "webhook.url_private"],
    ["an internal name", "https://erp.internal/hooks", "webhook.url_private"],
  ])("🔒 W7 — refuses %s with 422 and writes nothing", async (_name, url, key) => {
    const admin = await operator();
    const existing = await aSubscription();
    const before = await snapshot();
    const made = await call("POST", BASE, admin.fresh, { ...NEW, url });
    expect(expectFieldValidationError(made, "url").key).toBe(key);
    const changed = await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, { url });
    expect(expectFieldValidationError(changed, "url").key).toBe(key);
    expect(changedTables(before, await snapshot())).toEqual([]);
  });

  it("refuses an event no unit composed here declares, and an empty or repeated list", async () => {
    const admin = await operator();
    const before = await snapshot();
    const unknown = await call("POST", BASE, admin.fresh, {
      ...NEW,
      events: [ORDER_PLACED, "probe.thing.happened"],
    });
    const envelope = expectFieldValidationError(unknown, "events");
    expect(envelope.key).toBe("webhook.event_unknown");
    expectValidationError(await call("POST", BASE, admin.fresh, { ...NEW, events: [] }), "events");
    expectValidationError(
      await call("POST", BASE, admin.fresh, { ...NEW, events: [ORDER_PLACED, ORDER_PLACED] }),
      "events",
    );
    expect(changedTables(before, await snapshot())).toEqual([]);
  });

  it("refuses an internal event as unknown: it is on the domain bus only (#182 C7)", async () => {
    const admin = await operator();
    const existing = await aSubscription();
    const before = await snapshot();
    const made = await call("POST", BASE, admin.fresh, {
      ...NEW,
      events: ["engagement.form.submitted", "kernel.form.submitted"],
    });
    expect(expectFieldValidationError(made, "events").key).toBe("webhook.event_unknown");
    const changed = await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {
      events: ["kernel.form.submitted"],
    });
    expect(expectFieldValidationError(changed, "events").key).toBe("webhook.event_unknown");
    const listed = (await call("GET", `${BASE}/events`, admin.stale)).json() as {
      events: { key: string }[];
    };
    expect(listed.events.map((entry) => entry.key)).toContain("engagement.form.submitted");
    expect(listed.events.map((entry) => entry.key)).not.toContain("kernel.form.submitted");
    expect(changedTables(before, await snapshot())).toEqual([]);
  });
});

describe("PATCH /admin/webhooks/{id} — changing a subscription", () => {
  it("changing one answers it as it stands; switching it on again forgets why it was off and since when it failed", async () => {
    const admin = await operator();
    const existing = await aSubscription({ enabled: false });
    await prisma.webhookSubscription.update({
      where: { id: existing.id },
      data: {
        disabledReason: "failing",
        disabledAt: new Date("2026-10-10T00:00:00Z"),
        failingSince: new Date("2026-10-07T00:00:00Z"),
      },
    });
    const res = await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {
      enabled: true,
      events: [ORDER_PLACED, "content.entry.published"],
      url: "https://moved.example.com/hooks",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().webhookSubscription).toMatchObject({
      enabled: true,
      disabledReason: null,
      disabledAt: null,
      failingSince: null,
      url: "https://moved.example.com/hooks",
      events: [ORDER_PLACED, "content.entry.published"],
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: AuditAction.WebhookSubscriptionUpdated, targetId: existing.id },
    });
    expect(audit.metadata).toMatchObject({
      host: "moved.example.com",
      changed: ["enabled", "events", "url"],
    });
    // The secret is not touched by a change.
    const row = await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: existing.id } });
    expect(row.secret).toBe(existing.secret);

    expectError(await call("PATCH", `${BASE}/nope`, admin.fresh, { enabled: true }), 404);
    expectValidationError(await call("PATCH", `${BASE}/${existing.id}`, admin.fresh, {}));
  });
});

describe("DELETE /admin/webhooks/{id} — deleting a subscription", () => {
  it("deleting one deletes its log with it, says so in the audit log, and a second delete is 404", async () => {
    const admin = await operator();
    const existing = await aSubscription();
    await prisma.webhookDelivery.create({
      data: {
        subscriptionId: existing.id,
        eventId: "evt-1",
        eventKey: ORDER_PLACED,
        payload: {},
        occurredAt: new Date(),
      },
    });
    const res = await call("DELETE", `${BASE}/${existing.id}`, admin.fresh);
    expect(res.statusCode, res.body).toBe(204);
    expect(await prisma.webhookSubscription.count()).toBe(0);
    expect(await prisma.webhookDelivery.count()).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { action: AuditAction.WebhookSubscriptionDeleted, targetId: existing.id },
      }),
    ).toBe(1);
    expectError(await call("DELETE", `${BASE}/${existing.id}`, admin.fresh), 404);
    expectError(await call("GET", `${BASE}/${existing.id}`, admin.stale), 404);
  });
});

describe("GET /admin/webhooks/{id} — the list, and one of it", () => {
  it("reads one as it stands, without its secret", async () => {
    const admin = await operator();
    const existing = await aSubscription();
    const res = await call("GET", `${BASE}/${existing.id}`, admin.stale);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().webhookSubscription).toMatchObject({
      id: existing.id,
      url: existing.url,
      events: [ORDER_PLACED],
      enabled: true,
      lastSuccessAt: null,
    });
    expect(Object.keys(res.json().webhookSubscription)).not.toContain("secret");
    expectError(await call("GET", `${BASE}/nope`, admin.stale), 404);
  });

  it("lists them newest first, paginated", async () => {
    const admin = await operator();
    const older = await aSubscription({ url: "https://a.example.com/hooks" });
    await prisma.webhookSubscription.update({
      where: { id: older.id },
      data: { createdAt: new Date("2026-01-01T00:00:00Z") },
    });
    const newer = await aSubscription({ url: "https://b.example.com/hooks" });
    const res = await call("GET", `${BASE}?pageSize=1`, admin.stale);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(res.json().webhookSubscriptions.map((row: { id: string }) => row.id)).toEqual([
      newer.id,
    ]);
  });
});

describe("GET /admin/webhooks/{id}/deliveries — what was sent to a subscription", () => {
  it("lists one subscription's deliveries newest first, by status and by event, and never their payload", async () => {
    const admin = await operator();
    const existing = await aSubscription();
    const other = await aSubscription({ url: "https://other.example.com/hooks" });
    const older = await aDelivery(existing.id, {
      status: "DELIVERED",
      createdAt: new Date("2026-10-01T00:00:00Z"),
    });
    const newer = await aDelivery(existing.id, { status: "FAILED" });
    const test = await aDelivery(existing.id, { status: "PENDING", eventKey: "webhook.test" });
    await aDelivery(other.id);

    const res = await call("GET", `${BASE}/${existing.id}/deliveries`, admin.stale);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { webhookDeliveries: Array<Record<string, unknown>>; total: number };
    expect(body.total).toBe(3);
    expect(body.webhookDeliveries.map((row) => row.id)).toEqual([test.id, newer.id, older.id]);
    expect(body.webhookDeliveries[1]).toMatchObject({
      eventId: newer.eventId,
      eventKey: ORDER_PLACED,
      status: "FAILED",
      attempts: 10,
      resends: 0,
      lastStatusCode: 500,
      lastError: "answered 500",
    });
    expect(res.body).not.toContain("order-1");

    const failed = await call(
      "GET",
      `${BASE}/${existing.id}/deliveries?status=FAILED`,
      admin.stale,
    );
    expect(failed.json().webhookDeliveries.map((row: { id: string }) => row.id)).toEqual([
      newer.id,
    ]);
    const tests = await call(
      "GET",
      `${BASE}/${existing.id}/deliveries?eventKey=webhook.test`,
      admin.stale,
    );
    expect(tests.json().webhookDeliveries.map((row: { id: string }) => row.id)).toEqual([test.id]);
    expectValidationError(
      await call("GET", `${BASE}/${existing.id}/deliveries?status=LOST`, admin.stale),
    );
    expectError(await call("GET", `${BASE}/nope/deliveries`, admin.stale), 404);
  });
});

describe("POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend — sending a delivery again", () => {
  it("puts a failed delivery back for a new round under a job of its own, says so in the audit log, and refuses a second while it is pending", async () => {
    const admin = await operator();
    const existing = await aSubscription();
    const failed = await aDelivery(existing.id);
    const url = `${BASE}/${existing.id}/deliveries/${failed.id}/resend`;

    const res = await call("POST", url, admin.fresh);
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json().webhookDelivery).toMatchObject({
      id: failed.id,
      eventId: failed.eventId,
      status: "PENDING",
      attempts: 0,
      resends: 1,
      deliveredAt: null,
    });
    expect(sentJobIds()).toEqual([`webhook-${failed.id}-r1`]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: AuditAction.WebhookDeliveryResent, targetId: existing.id },
    });
    expect(audit.metadata).toEqual({
      host: "existing.example.com",
      deliveryId: failed.id,
      eventId: failed.eventId,
      eventKey: ORDER_PLACED,
      resends: 1,
    });

    const before = await snapshot();
    const again = await call("POST", url, admin.fresh);
    expect(expectError(again, 409).key).toBe("webhook.delivery_pending");
    expect(changedTables(before, await snapshot())).toEqual([]);
    expect(sentJobIds()).toHaveLength(1);
  });

  it("is 404 for a delivery of another subscription and 409 while the subscription is off, writing nothing and sending nothing", async () => {
    const admin = await operator();
    const existing = await aSubscription();
    const off = await aSubscription({ url: "https://off.example.com/hooks", enabled: false });
    const theirs = await aDelivery(off.id, { status: "DELIVERED" });
    const before = await snapshot();
    const wrongParent = await call(
      "POST",
      `${BASE}/${existing.id}/deliveries/${theirs.id}/resend`,
      admin.fresh,
    );
    expect(expectError(wrongParent, 404).key).toBe("webhook.delivery_not_found");
    const switchedOff = await call(
      "POST",
      `${BASE}/${off.id}/deliveries/${theirs.id}/resend`,
      admin.fresh,
    );
    expect(expectError(switchedOff, 409).key).toBe("webhook.subscription_disabled");
    expectError(
      await call("POST", `${BASE}/nope/deliveries/${theirs.id}/resend`, admin.fresh),
      404,
    );
    expectValidationError(
      await call("POST", `${BASE}/${off.id}/deliveries/${"x".repeat(65)}/resend`, admin.fresh),
    );
    expect(changedTables(before, await snapshot())).toEqual([]);
    expect(sentJobIds()).toEqual([]);
  });
});

describe("POST /admin/webhooks/{id}/rotate-secret — a new secret", () => {
  it("answers the new secret once, keeps the old one signing for a day, and puts neither in the audit log", async () => {
    const admin = await operator();
    const made = await call("POST", BASE, admin.fresh, NEW);
    const { webhookSubscription, secret: first } = made.json() as {
      webhookSubscription: { id: string };
      secret: string;
    };
    const url = `${BASE}/${webhookSubscription.id}/rotate-secret`;

    const res = await call("POST", url, admin.fresh, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const { secret, webhookSubscription: rotated } = res.json() as {
      secret: string;
      webhookSubscription: { previousSecretExpiresAt: string };
    };
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(secret).not.toBe(first);
    const overlapEnds = Date.parse(rotated.previousSecretExpiresAt);
    expect(Math.abs(overlapEnds - (Date.now() + ROTATION_OVERLAP_MS))).toBeLessThan(60_000);

    const row = await prisma.webhookSubscription.findUniqueOrThrow({
      where: { id: webhookSubscription.id },
    });
    expect(signingSecrets(row)).toEqual([secret, first]);
    expect(signingSecrets(row, new Date(overlapEnds + 1))).toEqual([secret]);

    const read = await call("GET", `${BASE}/${webhookSubscription.id}`, admin.stale);
    expect(read.body).not.toContain("whsec_");
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: AuditAction.WebhookSecretRotated, targetId: webhookSubscription.id },
    });
    expect(audit.metadata).toEqual({ host: "erp.example.com", expirePrevious: false });
    expect(JSON.stringify(audit)).not.toContain(secret.slice(6));
    expect(JSON.stringify(audit)).not.toContain(first.slice(6));

    // A secret that leaked: the one before stops signing at once.
    const leaked = await call("POST", url, admin.fresh, { expirePrevious: true });
    expect(leaked.statusCode, leaked.body).toBe(200);
    expect(leaked.json().webhookSubscription.previousSecretExpiresAt).toBeNull();
    const after = await prisma.webhookSubscription.findUniqueOrThrow({
      where: { id: webhookSubscription.id },
    });
    expect(signingSecrets(after)).toEqual([leaked.json().secret]);
    expectError(await call("POST", `${BASE}/nope/rotate-secret`, admin.fresh, {}), 404);
    // The body is an object: `{}` for the defaults.
    expectValidationError(await call("POST", url, admin.fresh));
  });

  it("refuses a rotation that read a secret another rotation replaced meanwhile, and writes nothing over it", async () => {
    const admin = await operator();
    const existing = await aSubscription();
    const meanwhile = newSecret().sealed;
    // The other rotation lands between this one's read and its write.
    const read = prisma.webhookSubscription.findUnique.bind(prisma.webhookSubscription);
    const spy = vi.spyOn(prisma.webhookSubscription, "findUnique").mockImplementationOnce((async (
      args: Parameters<typeof read>[0],
    ) => {
      const stored = await read(args);
      await prisma.$executeRaw`UPDATE webhook_subscriptions SET secret = ${meanwhile} WHERE id = ${existing.id}`;
      return stored;
    }) as never);
    try {
      const res = await call("POST", `${BASE}/${existing.id}/rotate-secret`, admin.fresh, {});
      expect(expectError(res, 409).key).toBe("webhook.secret_rotated_meanwhile");
    } finally {
      spy.mockRestore();
    }
    const row = await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: existing.id } });
    expect(row.secret).toBe(meanwhile);
    expect(row.previousSecret).toBeNull();
    expect(
      await prisma.auditLog.count({ where: { action: AuditAction.WebhookSecretRotated } }),
    ).toBe(0);
  });
});

describe("POST /admin/webhooks/{id}/test — a test event", () => {
  it("makes a delivery of `webhook.test` naming the subscription and nothing else, sends it, and audits it; refused while the subscription is off", async () => {
    const admin = await operator();
    const existing = await aSubscription();
    const res = await call("POST", `${BASE}/${existing.id}/test`, admin.fresh);
    expect(res.statusCode, res.body).toBe(202);
    const { webhookDelivery } = res.json() as {
      webhookDelivery: { id: string; eventId: string; eventKey: string; status: string };
    };
    expect(webhookDelivery).toMatchObject({ eventKey: "webhook.test", status: "PENDING" });
    const row = await prisma.webhookDelivery.findUniqueOrThrow({
      where: { id: webhookDelivery.id },
    });
    expect(row.subscriptionId).toBe(existing.id);
    expect(row.payload).toEqual({ subscriptionId: existing.id });
    expect(sentJobIds()).toEqual([`webhook-${row.id}`]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: AuditAction.WebhookTestSent, targetId: existing.id },
    });
    expect(audit.metadata).toEqual({
      host: "existing.example.com",
      deliveryId: row.id,
      eventId: row.eventId,
    });

    // Each test is an event of its own.
    const second = await call("POST", `${BASE}/${existing.id}/test`, admin.fresh);
    expect(second.json().webhookDelivery.eventId).not.toBe(webhookDelivery.eventId);

    const off = await aSubscription({ url: "https://off.example.com/hooks", enabled: false });
    const before = await snapshot();
    const refused = await call("POST", `${BASE}/${off.id}/test`, admin.fresh);
    expect(expectError(refused, 409).key).toBe("webhook.subscription_disabled");
    expectError(await call("POST", `${BASE}/nope/test`, admin.fresh), 404);
    expectValidationError(await call("POST", `${BASE}/${"x".repeat(65)}/test`, admin.fresh));
    expect(changedTables(before, await snapshot())).toEqual([]);
    expect(sentJobIds()).toHaveLength(2);
  });
});

describe("GET /admin/webhooks/events — what a receiver can be sent", () => {
  interface Entry {
    key: string;
    since: string;
    stability: string;
    subscribable: boolean;
    schema: { properties: Record<string, unknown>; required: string[] };
  }

  it("lists every event composed here with its payload's schema, and the test event last, which nobody subscribes to", async () => {
    const admin = await operator();
    const res = await call("GET", `${BASE}/events`, admin.stale);
    expect(res.statusCode, res.body).toBe(200);
    const { events } = res.json() as { events: Entry[] };
    const keys = events.map((entry) => entry.key);
    expect(keys.at(-1)).toBe("webhook.test");
    expect(events.at(-1)).toMatchObject({
      subscribable: false,
      schema: { required: ["subscriptionId"] },
    });
    const placed = events.find((entry) => entry.key === ORDER_PLACED)!;
    expect(placed).toMatchObject({ since: "1.0.0", stability: "experimental", subscribable: true });
    expect(Object.keys(placed.schema.properties).sort()).toEqual(["orderId", "organizationId"]);
    expect(keys).toContain("content.entry.published");
    expect(new Set(keys).size).toBe(keys.length);

    // Every subscribable key is one a subscription may name, and the test event is not.
    const subscribable = events.filter((entry) => entry.subscribable).map((entry) => entry.key);
    const made = await call("POST", BASE, admin.fresh, { ...NEW, events: subscribable });
    expect(made.statusCode, made.body).toBe(201);
    const test = await call("POST", BASE, admin.fresh, { ...NEW, events: ["webhook.test"] });
    expect(expectFieldValidationError(test, "events").key).toBe("webhook.event_unknown");
  });

  it("the API document's `webhooks` carry the same events, each posting the envelope around its payload's schema", async () => {
    const admin = await operator();
    const { events } = (await call("GET", `${BASE}/events`, admin.stale)).json() as {
      events: Entry[];
    };
    const document = app.swagger() as unknown as {
      webhooks: Record<
        string,
        {
          post: {
            "x-stability"?: string;
            parameters: Array<{ name: string; in: string; required: boolean }>;
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    required: string[];
                    properties: { type: { const: string }; data: unknown };
                  };
                };
              };
            };
          };
        }
      >;
    };
    expect(Object.keys(document.webhooks)).toEqual(events.map((entry) => entry.key));
    for (const entry of events) {
      const post = document.webhooks[entry.key]!.post;
      const envelope = post.requestBody.content["application/json"].schema;
      expect(envelope.required, entry.key).toEqual(["type", "timestamp", "data"]);
      expect(envelope.properties.type.const).toBe(entry.key);
      // The document adds one thing: the ceiling on every money property (#86).
      const data = structuredClone(envelope.properties.data) as {
        properties?: Record<string, { maximum?: number }>;
      };
      for (const [name, property] of Object.entries(data.properties ?? {})) {
        if (name.endsWith("Minor") && property.maximum === MONEY_AMOUNT_MAX)
          delete property.maximum;
      }
      expect(data).toEqual(entry.schema);
      expect(post["x-stability"]).toBe(entry.stability === "stable" ? undefined : "experimental");
      expect(post.parameters.map((header) => [header.in, header.name, header.required])).toEqual([
        ["header", "webhook-id", true],
        ["header", "webhook-timestamp", true],
        ["header", "webhook-signature", true],
      ]);
    }
  });
});
