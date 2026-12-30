import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { expectError } = await import("../helpers/contract.js");
const { purgeJobs, runPurgeJob } = await import("../../src/services/retention/registry.js");
const { isSecretEnvelope } = await import("../../src/lib/crypto/secret-box.js");
const { IDEMPOTENCY_STALE_AFTER_MS } =
  await import("../../src/services/idempotency/idempotency-store.js");

/**
 * `Idempotency-Key` (M80 T80.8): a write that must not happen twice.
 *
 * The routes here are the test's own, so that what is counted is the handler
 * and nothing a real route does around it: each one counts its runs, and one
 * of them waits on a latch the test holds, which is how two requests are made
 * to overlap for certain and not by luck.
 */

let app: FastifyInstance;

/** How many times each test route's handler ran. */
const runs = { write: 0, required: 0, flaky: 0, secret: 0 };
/** While set, the `write` handler waits on it before answering. */
let latch: Promise<void> | null = null;
/** Resolved by the `write` handler when it has started. */
let started: (() => void) | null = null;

beforeAll(async () => {
  app = await buildApp();

  app.post<{ Params: { slot: string }; Body: Record<string, unknown> }>(
    "/_idem/write/:slot",
    { onRequest: app.authenticate, config: { idempotency: { required: false } } },
    async (request, reply) => {
      runs.write += 1;
      const run = runs.write;
      started?.();
      if (latch) await latch;
      return reply.code(201).send({ run, slot: request.params.slot, echo: request.body });
    },
  );
  app.post(
    "/_idem/required",
    { onRequest: app.authenticate, config: { idempotency: { required: true } } },
    async () => {
      runs.required += 1;
      return { run: runs.required };
    },
  );
  app.post(
    "/_idem/flaky",
    { onRequest: app.authenticate, config: { idempotency: { required: false } } },
    async () => {
      runs.flaky += 1;
      if (runs.flaky === 1) throw new Error("the first attempt breaks");
      return { run: runs.flaky };
    },
  );
  app.post(
    "/_idem/secret",
    { onRequest: app.authenticate, config: { idempotency: { required: false, sensitive: true } } },
    async () => {
      runs.secret += 1;
      return { clientSecret: "pi_test_secret_do_not_store_me" };
    },
  );

  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  runs.write = 0;
  runs.required = 0;
  runs.flaky = 0;
  runs.secret = 0;
  latch = null;
  started = null;
});

const KEY = "0b1f6a52-6f0c-4b7e-9a53-2f8f6f0f3c11";
const OTHER_KEY = "7d3c0a9e-1a2b-4c3d-8e4f-5a6b7c8d9e0f";

function post(cookie: string, url: string, key: string | undefined, payload: object = { a: 1 }) {
  return app.inject({
    method: "POST",
    url,
    headers: { cookie, ...(key === undefined ? {} : { "idempotency-key": key }) },
    payload,
  });
}

describe("a repeat is answered with the first answer", () => {
  it("AC1: two requests in parallel with one key run the handler once and get one answer", async () => {
    const user = await asUser(app);
    let release!: () => void;
    latch = new Promise<void>((resolve) => (release = resolve));
    const handlerStarted = new Promise<void>((resolve) => (started = resolve));

    const first = post(user.cookie, "/_idem/write/a", KEY);
    // The interleaving, made certain: the second request is sent only once the
    // first is INSIDE the handler, and the handler is let go only after the
    // second has found the key held.
    await handlerStarted;
    const second = post(user.cookie, "/_idem/write/a", KEY);
    await vi.waitFor(async () => {
      expect(await prisma.idempotencyRecord.count({ where: { completedAt: null } })).toBe(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    release();

    const [a, b] = await Promise.all([first, second]);
    expect(runs.write, "the handler ran more than once").toBe(1);
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(b.json()).toEqual(a.json());
    expect(a.headers["idempotent-replayed"]).toBeUndefined();
    expect(b.headers["idempotent-replayed"]).toBe("true");
  });

  it("a repeat after the answer is the same status and body, marked as a replay", async () => {
    const user = await asUser(app);
    const a = await post(user.cookie, "/_idem/write/a", KEY);
    const b = await post(user.cookie, "/_idem/write/a", KEY);
    expect(runs.write).toBe(1);
    expect(b.statusCode).toBe(a.statusCode);
    expect(b.body).toBe(a.body);
    expect(b.headers["content-type"]).toBe(a.headers["content-type"]);
    expect(b.headers["idempotent-replayed"]).toBe("true");
  });

  it("the order of a body's fields is not a different request", async () => {
    const user = await asUser(app);
    await post(user.cookie, "/_idem/write/a", KEY, { a: 1, b: { c: 2, d: 3 } });
    const again = await post(user.cookie, "/_idem/write/a", KEY, { b: { d: 3, c: 2 }, a: 1 });
    expect(again.statusCode).toBe(201);
    expect(runs.write).toBe(1);
  });

  it("no header on a route that does not require one is an ordinary request, every time", async () => {
    const user = await asUser(app);
    await post(user.cookie, "/_idem/write/a", undefined);
    await post(user.cookie, "/_idem/write/a", undefined);
    expect(runs.write).toBe(2);
    expect(await prisma.idempotencyRecord.count()).toBe(0);
  });

  it("a repeat that finds the first attempt still running after the wait is 409", async () => {
    const user = await asUser(app);
    let release!: () => void;
    latch = new Promise<void>((resolve) => (release = resolve));
    const handlerStarted = new Promise<void>((resolve) => (started = resolve));
    const first = post(user.cookie, "/_idem/write/a", KEY);
    await handlerStarted;

    const second = await post(user.cookie, "/_idem/write/a", KEY);
    expectError(second, 409, "CONFLICT");
    expect(second.json().error.key).toBe("idempotency.in_progress");
    expect(runs.write).toBe(1);

    release();
    expect((await first).statusCode).toBe(201);
  });

  it("an attempt abandoned by a process that died is taken over, not waited on for ever", async () => {
    const user = await asUser(app);
    let release!: () => void;
    latch = new Promise<void>((resolve) => (release = resolve));
    const handlerStarted = new Promise<void>((resolve) => (started = resolve));
    const first = post(user.cookie, "/_idem/write/a", KEY);
    await handlerStarted;
    // The row of an attempt that never finished, as old as one whose process died.
    await prisma.idempotencyRecord.updateMany({
      data: { createdAt: new Date(Date.now() - IDEMPOTENCY_STALE_AFTER_MS - 1_000) },
    });
    // The first attempt stays where it is, as a dead process would; the next
    // request's handler is not held.
    latch = null;
    started = null;

    const second = await post(user.cookie, "/_idem/write/a", KEY);
    expect(second.statusCode).toBe(201);
    expect(second.headers["idempotent-replayed"]).toBeUndefined();
    expect(runs.write).toBe(2);
    release();
    await first;
  });
});

describe("a key belongs to one person and one request", () => {
  it("AC2: the same key from two people is two requests, and neither reads the other's answer", async () => {
    const one = await asUser(app);
    const two = await asUser(app);
    const a = await post(one.cookie, "/_idem/write/a", KEY, { who: "one" });
    const b = await post(two.cookie, "/_idem/write/a", KEY, { who: "two" });

    expect(runs.write).toBe(2);
    expect(a.json().echo).toEqual({ who: "one" });
    expect(b.json().echo).toEqual({ who: "two" });
    expect(b.headers["idempotent-replayed"]).toBeUndefined();

    // And with the SAME body, which a fingerprint alone would not tell apart.
    const c = await post(one.cookie, "/_idem/write/b", OTHER_KEY, { same: true });
    const d = await post(two.cookie, "/_idem/write/b", OTHER_KEY, { same: true });
    expect(d.headers["idempotent-replayed"]).toBeUndefined();
    expect(d.json().run).not.toBe(c.json().run);
    expect(await prisma.idempotencyRecord.count()).toBe(4);
  });

  it("AC3: the same key with another body is 422, and the handler does not run", async () => {
    const user = await asUser(app);
    await post(user.cookie, "/_idem/write/a", KEY, { amount: 1 });
    const res = await post(user.cookie, "/_idem/write/a", KEY, { amount: 2 });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.json().error.key).toBe("idempotency.key_reused");
    expect(runs.write).toBe(1);
  });

  it("the same key on another route, or the same route with another parameter, is 422", async () => {
    const user = await asUser(app);
    await post(user.cookie, "/_idem/write/a", KEY);
    const otherParam = await post(user.cookie, "/_idem/write/b", KEY);
    expect(otherParam.statusCode).toBe(422);
    const otherRoute = await post(user.cookie, "/_idem/flaky", KEY);
    expect(otherRoute.statusCode).toBe(422);
    expect(runs.write).toBe(1);
    expect(runs.flaky).toBe(0);
  });
});

describe("what is kept, and for how long", () => {
  it("AC4: a first attempt that ended in 500 is not kept, and the retry runs the handler", async () => {
    const user = await asUser(app);
    const first = await post(user.cookie, "/_idem/flaky", KEY);
    expect(first.statusCode).toBe(500);
    expect(await prisma.idempotencyRecord.count()).toBe(0);

    const retry = await post(user.cookie, "/_idem/flaky", KEY);
    expect(retry.statusCode).toBe(200);
    expect(retry.headers["idempotent-replayed"]).toBeUndefined();
    expect(runs.flaky).toBe(2);
  });

  it("AC6: a record past its retention is removed by the sweep, and a repeat runs the handler", async () => {
    const user = await asUser(app);
    await post(user.cookie, "/_idem/write/a", KEY);
    await post(user.cookie, "/_idem/write/a", OTHER_KEY);
    // One past the default window of seven days, one inside it.
    await prisma.idempotencyRecord.updateMany({
      where: { key: KEY },
      data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000) },
    });

    const job = purgeJobs().find((candidate) => candidate.key === "idempotency_records");
    expect(job, "the retention registry has no job for the model").toBeDefined();
    const result = await runPurgeJob(job!);
    expect(result.deleted).toBe(1);
    expect((await prisma.idempotencyRecord.findMany()).map((row) => row.key)).toEqual([OTHER_KEY]);

    const again = await post(user.cookie, "/_idem/write/a", KEY);
    expect(again.headers["idempotent-replayed"]).toBeUndefined();
    expect(runs.write).toBe(3);
  });

  it("AC7: a sensitive route's answer is not readable in the table, and is replayed whole", async () => {
    const user = await asUser(app);
    const first = await post(user.cookie, "/_idem/secret", KEY);
    const row = await prisma.idempotencyRecord.findFirstOrThrow();
    expect(row.sensitive).toBe(true);
    expect(row.responseBody).not.toContain("pi_test_secret");
    expect(isSecretEnvelope(row.responseBody ?? "")).toBe(true);

    const again = await post(user.cookie, "/_idem/secret", KEY);
    expect(again.body).toBe(first.body);
    expect(again.json().clientSecret).toBe("pi_test_secret_do_not_store_me");
    expect(runs.secret).toBe(1);
  });

  it("an ordinary route's answer is stored as it was sent", async () => {
    const user = await asUser(app);
    const first = await post(user.cookie, "/_idem/write/a", KEY);
    const row = await prisma.idempotencyRecord.findFirstOrThrow();
    expect(row.responseBody).toBe(first.body);
    expect(row.statusCode).toBe(201);
    expect(row.userId).toBe(user.id);
  });

  it("the rows go with the account", async () => {
    const user = await asUser(app);
    await post(user.cookie, "/_idem/write/a", KEY);
    await prisma.user.delete({ where: { id: user.id } });
    expect(await prisma.idempotencyRecord.count()).toBe(0);
  });
});

describe("the header", () => {
  it("AC5: a route that requires the key refuses a request without it, with its own key", async () => {
    const user = await asUser(app);
    const res = await post(user.cookie, "/_idem/required", undefined);
    expectError(res, 400, "BAD_REQUEST");
    expect(res.json().error.key).toBe("idempotency.key_required");
    expect(runs.required).toBe(0);
  });

  it.each([
    ["shorter than 16", "short-key"],
    ["longer than 128", "k".repeat(129)],
  ])("a key %s is 400, and the handler does not run", async (_name, key) => {
    const user = await asUser(app);
    const res = await post(user.cookie, "/_idem/write/a", key);
    expectError(res, 400, "BAD_REQUEST");
    expect(res.json().error.key).toBe("idempotency.key_invalid");
    expect(runs.write).toBe(0);
  });

  it("an unauthenticated request is 401 before any key is read or stored", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/_idem/write/a",
      headers: { "idempotency-key": KEY },
      payload: {},
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.idempotencyRecord.count()).toBe(0);
  });
});

describe("the storefront is part of the attempt", () => {
  it("one person's key, sent again on another storefront, is refused, never answered with the first shop's answer", async () => {
    const { generateStorefrontKey } =
      await import("../../src/services/organization/storefront-key.service.js");
    const organization = await prisma.organization.create({
      data: { key: `second-${Date.now()}`, name: "Second shop" },
    });
    const storefront = await prisma.storefrontKey.create({
      data: { organizationId: organization.id, key: generateStorefrontKey(), label: "second" },
    });
    const user = await asUser(app);

    const onRoot = await post(user.cookie, "/_idem/write/a", KEY);
    const onSecond = await app.inject({
      method: "POST",
      url: "/_idem/write/a",
      headers: { cookie: user.cookie, "idempotency-key": KEY, "x-storefront-key": storefront.key },
      payload: { a: 1 },
    });
    expect(onRoot.statusCode).toBe(201);
    // The record is one per person and key, so the second shop cannot have an
    // attempt of its own under it. What matters is that it is not served the
    // first shop's answer: the storefront is part of the fingerprint.
    expectError(onSecond, 422, "VALIDATION_FAILED");
    expect(onSecond.headers["idempotent-replayed"]).toBeUndefined();
    expect(runs.write).toBe(1);
  });
});

describe("who may opt in", () => {
  it("AC8: a route with no authentication cannot opt in, and is refused when it is registered", async () => {
    const fresh = await buildApp();
    try {
      expect(() =>
        fresh.post(
          "/_idem/open",
          { config: { idempotency: { required: false } } },
          async () => ({}),
        ),
      ).toThrow(/opts in to Idempotency-Key and is not authenticated/);
    } finally {
      await fresh.close();
    }
  });

  it("a route that also serves guests opts in only by naming the guest", async () => {
    const fresh = await buildApp();
    try {
      // `authenticateOptional` alone is not an owner: a guest's repeat would
      // have nowhere to be kept, or would be kept under nobody.
      expect(() =>
        fresh.post(
          "/_idem/optional",
          { onRequest: fresh.authenticateOptional, config: { idempotency: { required: false } } },
          async () => ({}),
        ),
      ).toThrow(/opts in to Idempotency-Key and is not authenticated/);
      expect(() =>
        fresh.post(
          "/_idem/optional-named",
          {
            onRequest: fresh.authenticateOptional,
            config: { idempotency: { required: false, guestOwner: () => "a-guest" } },
          },
          async () => ({}),
        ),
      ).not.toThrow();
    } finally {
      await fresh.close();
    }
  });

  it("the shipped routes that opt in say so in the OpenAPI document, and no other does", async () => {
    const spec = app.swagger() as {
      paths: Record<string, Record<string, { parameters?: { in: string; name: string }[] }>>;
    };
    const carrying: string[] = [];
    for (const [path, operations] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        const has = (operation.parameters ?? []).some(
          (parameter) => parameter.in === "header" && parameter.name === "Idempotency-Key",
        );
        if (has && !path.startsWith("/_idem/")) carrying.push(`${method.toUpperCase()} ${path}`);
      }
    }
    expect(carrying.sort()).toEqual([
      // #172: an order's status move.
      "PATCH /admin/orders/{id}/status",
      // M81 T81.17: sending a broadcast. Required: a second send is the
      // failure the route exists to prevent, so a repeat is answered with the
      // first answer and a request with no key is refused before it runs.
      "POST /admin/broadcasts/{id}/send",
      // #172: a claim's decision and its transition, on the returns desk.
      "POST /admin/claims/{id}/decide",
      "POST /admin/claims/{id}/transition",
      // #132: a transfer between two locations.
      "POST /admin/inventory/transfers",
      // #95: a stock movement. Optional: an existing client sends none, and a
      // delivery repeated after a lost answer is counted once for one that does.
      "POST /admin/inventory/units/{id}/movements",
      // #132: the order desk, a hold and a wallet adjustment. Optional, for the
      // same reason: a desk that repeats after a lost answer is answered once.
      "POST /admin/orders/drafts",
      "POST /admin/orders/drafts/{id}/free-lines",
      "POST /admin/orders/drafts/{id}/lines",
      // #172: a line added to a placed order, and its refund.
      "POST /admin/orders/{id}/lines",
      // #79: what a card was charged above the total.
      "POST /admin/orders/{id}/payments/excess-refund",
      "POST /admin/orders/{id}/refund",
      "POST /admin/reservations/{id}/convert",
      "POST /admin/reservations/{id}/extend",
      "POST /admin/wallets/{id}/adjust",
      // The checkout. Optional, and the one route that serves guests: a
      // guest is named by a hash of the storefront's cart token.
      "POST /checkout/",
      // M81 T81.8: the start of a payment. Optional: a client that sends none
      // opens a new attempt each time, as it would have asked to.
      "POST /me/payments/",
      "POST /me/wallets/{id}/deposits",
      "POST /me/wallets/{id}/transfers",
      "PUT /admin/orders/drafts/{id}/lines/{lineId}/price",
    ]);
  });
});
