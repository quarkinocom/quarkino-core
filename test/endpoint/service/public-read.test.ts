// The anonymous ceiling, low, so a test can see who a request is counted against.
process.env.RATE_LIMIT_MAX = "3";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { aServiceClient } = await import("../../helpers/service-clients.js");
const { LOG_REDACT_PATHS } = await import("../../../src/config/log-redact.js");
const { PUBLIC_READ_SCOPE, SERVICE_READ_MAX } =
  await import("../../../src/services/clients/service-reader.js");

/**
 * A storefront's server reading for its visitors (#286). Every request comes
 * from its one address, so the anonymous limit, keyed by address, counted all
 * its visitors as one caller. With a service client's key in `X-Service-Key`,
 * its anonymous reads are counted against the client, higher, and still
 * counted. The key reaches nothing a visitor could not.
 *
 * `RATE_LIMIT_MAX` is 3 here: three anonymous reads a minute per route.
 */
let app: FastifyInstance;
let run = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  run += 1;
});

/** A fresh address per test, so the limiter's buckets do not leak between tests. */
const address = (n = 0) => `198.51.${100 + run}.${n + 1}`;
const read = (from: string, key?: string, url = "/settings/") =>
  app.inject({
    method: "GET",
    url,
    remoteAddress: from,
    headers: key ? { "x-service-key": key } : {},
  });
async function statuses(times: number, send: (n: number) => ReturnType<typeof read>) {
  const out: number[] = [];
  for (let n = 0; n < times; n += 1) out.push((await send(n)).statusCode);
  return out;
}
const reader = (over: Parameters<typeof aServiceClient>[0] = {}) =>
  aServiceClient({ scopes: [PUBLIC_READ_SCOPE.key], ...over });

describe("GET /settings/ — a storefront server's reads, counted against its service client (#286)", () => {
  it("K0 without a key, the fourth read from one address is refused (the control)", async () => {
    expect(await statuses(4, () => read(address()))).toEqual([200, 200, 200, 429]);
  });

  it("K1 with a key holding the scope, its reads are past the anonymous ceiling", async () => {
    const client = await reader();
    expect(new Set(await statuses(10, () => read(address(), client.secretKey)))).toEqual(
      new Set([200]),
    );
  });

  it("K2 it is still counted: the client's own rate, then 429", async () => {
    const client = await reader({ ratePerMinute: 5 });
    expect(await statuses(6, () => read(address(), client.secretKey))).toEqual([
      200, 200, 200, 200, 200, 429,
    ]);
  });

  it("K3 one key from two addresses is one bucket: the client, not where it calls from", async () => {
    const client = await reader({ ratePerMinute: 5 });
    const answers = await statuses(6, (n) => read(address(n % 2), client.secretKey));
    expect(answers.at(-1)).toBe(429);
  });

  it(`K4 without a rate of its own, ${SERVICE_READ_MAX} a minute per route`, async () => {
    const client = await reader();
    const answers = await statuses(SERVICE_READ_MAX + 1, () => read(address(), client.secretKey));
    expect(answers.slice(0, SERVICE_READ_MAX).every((status) => status === 200)).toBe(true);
    expect(answers.at(-1)).toBe(429);
  });

  it("K5 a refused key is counted by address first: junk keys cannot buy unlimited lookups", async () => {
    const answers = await statuses(4, (n) =>
      read(address(), `qsk_aaaaaaaaa${n}_${"x".repeat(43)}`),
    );
    expect(answers).toEqual([401, 401, 401, 429]);
  });

  it("K6 a key without the scope is refused, not quietly counted by address", async () => {
    const client = await aServiceClient({ scopes: [] });
    const res = await read(address(), client.secretKey);
    expect(expectError(res, 403).key).toBe("client.scope_required");
  });

  it.each([
    ["revoked", { revokedAt: new Date(Date.now() - 1000) }, 401],
    ["expired", { expiresAt: new Date(Date.now() - 1000) }, 401],
    ["of a disabled client", { status: "DISABLED" as const }, 403],
    ["from an address the client is pinned away from", { allowedIps: ["10.9.0.0/16"] }, 403],
  ])("K7 a key %s is refused", async (_what, over, status) => {
    const client = await reader(over);
    expect((await read(address(), client.secretKey)).statusCode).toBe(status);
  });

  it("K8 a route with a limit of its own does not read the header: a junk key is not even refused", async () => {
    expect((await read(address(), "not-a-key", "/auth/config")).statusCode).toBe(200);
  });

  it.each([
    ["a checkout's return from a gateway", "/checkout/return/test"],
    ["an emailed token link", "/newsletter/confirm/abc"],
  ])(
    "K12 %s is a browser's link: a valid key reads it on the address's count",
    async (_what, url) => {
      const client = await reader();
      const from = address();
      // Three anonymous reads use the address's three; the key does not buy a fourth.
      await statuses(3, () => read(from, undefined, url));
      expect((await read(from, client.secretKey, url)).statusCode).toBe(429);
    },
  );

  it("K9 a key reaches nothing a visitor could not: /me/identities is still a 401", async () => {
    const client = await reader();
    const res = await app.inject({
      method: "GET",
      url: "/me/identities",
      remoteAddress: address(),
      headers: { "x-service-key": client.secretKey },
    });
    expect(res.statusCode).toBe(401);
  });

  it("K10 a read without the header costs no key lookup", async () => {
    const lookups = vi.spyOn(prisma.serviceClientKey, "findUnique");
    expect((await read(address())).statusCode).toBe(200);
    expect(lookups).not.toHaveBeenCalled();
    lookups.mockRestore();
  });

  it("K11 the key is a secret: the header is redacted from the logs", () => {
    expect(LOG_REDACT_PATHS).toContain('req.headers["x-service-key"]');
  });
});
