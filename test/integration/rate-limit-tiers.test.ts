// Low enough that the four ceiling-following tiers can be reached in a handful
// of requests. The actors are built by signing a token rather than by calling
// the API (see `test/helpers/actors.ts`), so setup spends none of this budget.
process.env.RATE_LIMIT_MAX = "3";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import type { InjectOptions } from "light-my-request";

/**
 * A 429 from every tier, and the same 429 from every tier (#26 AC7, M49 T49.8).
 *
 * Asserted once per TIER rather than once per endpoint. 623 endpoints share five
 * policies, so a per-endpoint sweep would be 623 tests proving the same five
 * things and would still miss the one that matters — that the five agree with
 * each other on what a refusal looks like.
 *
 * F-3 said `Retry-After` appeared nowhere in `src/` and was unasserted. It does
 * now, and this is what keeps it there: a client that cannot tell how long to
 * wait retries immediately, which is how a limit turns into a hot loop.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/**
 * What the limiter's own `onRoute` hook added to each route: a list is read once
 * the app is built, since a list that two routes share goes on growing.
 */
const limited = vi.hoisted(() => ({
  limiters: new Set<unknown>(),
  routes: [] as { name: string; onRequest: () => unknown[] }[],
}));
vi.mock("@fastify/rate-limit", async (importOriginal) => {
  const { default: library } = await importOriginal<typeof import("@fastify/rate-limit")>();
  const { default: fp } = await import("fastify-plugin");
  const listOf = (hooks: unknown): unknown[] => (hooks === undefined ? [] : [hooks].flat());
  return {
    default: fp(async (fastify: FastifyInstance, options: object) => {
      const before = new WeakMap<object, unknown[]>();
      fastify.addHook("onRoute", (route) => {
        before.set(route, [...listOf(route.onRequest)]);
      });
      await fastify.register(library, options);
      fastify.addHook("onRoute", (route) => {
        const had = before.get(route)!;
        for (const hook of listOf(route.onRequest))
          if (!had.includes(hook)) limited.limiters.add(hook);
        const list = route.onRequest;
        limited.routes.push({
          name: `${String(route.method)} ${route.url}`,
          onRequest: () => listOf(list),
        });
      });
    }),
  };
});

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asUser } = await import("../helpers/actors.js");

let app: FastifyInstance;

beforeAll(async () => {
  await resetDatabase();
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app?.close());

/**
 * Send the same request until it is refused, and return the refusal.
 *
 * `attempts` is a ceiling, not a count: the tiers do not all have the same
 * budget, and `metered` is 30/hour rather than the deployment ceiling on
 * purpose. Throwing rather than returning the last response means a tier that
 * never refuses fails as "never triggered" instead of as a confusing assertion
 * about a 200.
 */
async function burst(name: string, attempts: number, opts: InjectOptions) {
  let last: LightMyRequestResponse | undefined;
  for (let i = 0; i < attempts; i += 1) {
    last = await app.inject(opts);
    if (last.statusCode === 429) return last;
  }
  throw new Error(
    `${name}: never refused in ${attempts} requests — last status ${last?.statusCode}`,
  );
}

/** Everything AC7 asks of a refusal, whichever tier produced it. */
function expectStandardRefusal(res: LightMyRequestResponse, name: string) {
  expect(res.statusCode, name).toBe(429);
  const body = res.json() as { error?: { code?: string; message?: string } };
  // The project's envelope, not the limiter library's own shape — #683 is what
  // made these two the same thing, and this is the assertion that keeps them so
  // for every tier rather than only for the one that was tested.
  expect(body.error?.code, name).toBe("RATE_LIMITED");
  expect(typeof body.error?.message, name).toBe("string");
  expect(res.headers["retry-after"], `${name} must say how long to wait`).toBeDefined();
  expect(Number(res.headers["retry-after"]), name).toBeGreaterThan(0);
}

describe("every tier refuses the same way (#26 AC7)", () => {
  it("public-unauthenticated — keyed by address", async () => {
    const res = await burst("public-unauthenticated", 8, {
      method: "GET",
      url: "/health",
      remoteAddress: "203.0.113.20",
    });
    expectStandardRefusal(res, "public-unauthenticated");
  });

  it("authenticated-read — keyed by the account", async () => {
    const user = await asUser(app);
    const res = await burst("authenticated-read", 8, {
      method: "GET",
      url: "/auth/me",
      headers: { cookie: user.cookie },
      // A DIFFERENT address each time would not help an attacker here, and
      // proving that is the point: the same address is used for the public case
      // above, so a shared counter would have been reached there already.
      remoteAddress: "203.0.113.21",
    });
    expectStandardRefusal(res, "authenticated-read");
  });

  it("authenticated-write — keyed by the account", async () => {
    const user = await asUser(app);
    const res = await burst("authenticated-write", 8, {
      method: "POST",
      url: "/me/addresses/",
      headers: { cookie: user.cookie },
      // Deliberately invalid. The limiter runs at `onRequest`, before the body
      // is parsed, so a refused request costs the same as an accepted one —
      // which is the property that makes limiting worth doing at all.
      payload: {},
      remoteAddress: "203.0.113.22",
    });
    expectStandardRefusal(res, "authenticated-write");
  });

  it("webhook — keyed by address, and generous on purpose", async () => {
    const res = await burst("webhook", 8, {
      method: "POST",
      url: "/webhooks/stripe",
      headers: { "content-type": "application/json" },
      payload: {},
      remoteAddress: "203.0.113.23",
    });
    expectStandardRefusal(res, "webhook");
  });

  it("🔒 metered — stricter than the ceiling, and unmoved by it", async () => {
    // `RATE_LIMIT_MAX` is 3 in this file. If metered followed the ceiling this
    // would refuse on the fourth request; it must survive thirty. That is the
    // assertion, not a detail of the fixture: a benchmark raising a throughput
    // knob must not also raise how many exports an hour an account may run.
    const admin = await asAdmin(app);
    const request: InjectOptions = {
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: admin.cookie },
      payload: {},
      remoteAddress: "203.0.113.24",
    };
    for (let i = 0; i < 30; i += 1) {
      const res = await app.inject(request);
      expect(res.statusCode, `metered refused early, at request ${i + 1}`).not.toBe(429);
    }
    expectStandardRefusal(await app.inject(request), "metered");
  });

  it("🔒 one account's spending does not refuse another's", async () => {
    // The substance of #26. Before this milestone every endpoint counted
    // against the address alone, so two colleagues behind one NAT shared a
    // bucket and the first one to work quickly throttled the second.
    const busy = await asUser(app);
    const quiet = await asUser(app);
    const shared = "203.0.113.25";
    await burst("authenticated-read", 8, {
      method: "GET",
      url: "/auth/me",
      headers: { cookie: busy.cookie },
      remoteAddress: shared,
    });
    const other = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: quiet.cookie },
      remoteAddress: shared,
    });
    expect(other.statusCode, "the second account shares the address, not the bucket").toBe(200);
  });
});

describe("a route's limiter is its own (#222)", () => {
  it("🔒 routes that share a guard's array do not run each other's limiters", async () => {
    // `/admin/users` keeps its guards in arrays, and one of its routes is metered.
    // The limiter was pushed onto the shared array, so an edit was counted by the
    // limiter of every route beside it, and the last of them named the ceiling.
    const admin = await asAdmin(app, ["users:manage"]);
    const headers = { cookie: admin.cookie };
    const limitOf = async (method: "GET" | "PATCH", url: string) =>
      (await app.inject({ method, url, headers, payload: {} })).headers["x-ratelimit-limit"];
    expect(await limitOf("PATCH", `/admin/users/${admin.id}/email`)).toBe("30");
    expect(await limitOf("PATCH", `/admin/users/${admin.id}`)).toBe("3");
  });

  it("🔒 every route of the app runs one limiter at most", () => {
    // By the lists as they ended up, not as each was when its route was added.
    const counted = limited.routes.map(({ name, onRequest }) => ({
      name,
      limiters: onRequest().filter((hook) => limited.limiters.has(hook)).length,
    }));
    expect(counted.filter(({ limiters }) => limiters === 1).length).toBeGreaterThan(900);
    expect(counted.filter(({ limiters }) => limiters > 1)).toEqual([]);
  });
});
