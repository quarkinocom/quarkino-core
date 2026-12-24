import { randomUUID } from "node:crypto";
import { pino, symbols, type LoggerOptions } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// The real comparison, counted: AC3 is that the work is done for a key that
// cannot be good, and the count is how a test sees work.
const compared = vi.hoisted(() => ({ calls: [] as (string | undefined)[] }));
vi.mock("../../../src/services/clients/keys.js", async (original) => {
  const real = await original<typeof import("../../../src/services/clients/keys.js")>();
  return {
    ...real,
    secretMatches: (secret: string, storedHash: string | undefined) => {
      compared.calls.push(storedHash);
      return real.secretMatches(secret, storedHash);
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { aServiceClient } = await import("../../helpers/service-clients.js");
const { mintKey } = await import("../../../src/services/clients/keys.js");
const { LOG_REDACT_CENSOR, LOG_REDACT_PATHS } = await import("../../../src/config/log-redact.js");
const { RATE_LIMIT_TIERS } = await import("../../../src/config/rate-limit-tiers.js");
const {
  PROBE_WRITTEN,
  forgetfulServiceModule,
  probeRead,
  probeWrite,
  probeWrites,
  serviceProbeModule,
  undeclaredScopeModule,
} = await import("../../fixtures/modules/service-probe/module.js");

/**
 * What a service client's key reaches (M81 T81.13, D81.11), through a module
 * from outside the core that has two `service` routes.
 *
 * How an operator makes a client and issues a key is
 * `test/endpoint/admin/service-clients.test.ts`. Here a client and its key are
 * written to the tables, and the subject is the door: who is let through it,
 * what each refusal says, and what it must not say.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [serviceProbeModule] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  compared.calls.length = 0;
  probeWrites.count = 0;
});

const whoami = (headers: Record<string, string>, remoteAddress?: string) =>
  app.inject({
    method: "GET",
    url: "/service/probe/whoami",
    headers,
    ...(remoteAddress ? { remoteAddress } : {}),
  });

const write = (headers: Record<string, string>, name = "first") =>
  app.inject({ method: "POST", url: "/service/probe/writes", headers, payload: { name } });

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

/** A response's body without what differs between any two requests. */
function stable(res: { json: () => unknown }): unknown {
  const body = structuredClone(res.json()) as { error?: Record<string, unknown> };
  for (const volatile of ["requestId", "traceId", "timestamp"]) {
    delete (body as Record<string, unknown>)[volatile];
    delete body.error?.[volatile];
  }
  return body;
}

describe("a key and a scope", () => {
  it("AC1 — a client with the scope and a key is served, and `request.client` names it and no user", async () => {
    const client = await aServiceClient({ key: "ledger-sync", scopes: [probeRead.key] });

    const res = await whoami(client.headers);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      client: { id: client.id, key: "ledger-sync", scopes: [probeRead.key] },
      hasUser: false,
    });
  });

  it("🔒 a key in `X-Service-Key` opens no `/service` route: that header is the public reads' counter only (P0-6)", async () => {
    const client = await aServiceClient({
      scopes: [probeRead.key, "kernel:public_read"],
    });
    const res = await whoami({ "x-service-key": client.secretKey });
    expectError(res, 401);
    // The premise: the same key, as a bearer, is served.
    expect((await whoami(client.headers)).statusCode).toBe(200);
  });

  it("AC2 — a route of a scope the client was not given is 403 `client.scope_required`", async () => {
    const client = await aServiceClient({ scopes: [probeRead.key] });

    const res = await write(client.headers);

    const envelope = expectError(res, 403, "FORBIDDEN");
    expect(envelope.key).toBe("client.scope_required");
    // Refused before the handler: nothing was written.
    expect(probeWrites.count).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: PROBE_WRITTEN.key } })).toBe(0);
    // The premise: the same key is served where its scope reaches.
    expect((await whoami(client.headers)).statusCode).toBe(200);
  });

  it("the key's last use is noted, and not again within the minute", async () => {
    const client = await aServiceClient({ scopes: [probeRead.key] });
    const read = () => prisma.serviceClientKey.findUniqueOrThrow({ where: { id: client.keyId } });
    expect((await read()).lastUsedAt).toBeNull();

    await whoami(client.headers);
    const first = (await read()).lastUsedAt;
    expect(first).not.toBeNull();

    await whoami(client.headers);
    expect((await read()).lastUsedAt).toEqual(first);

    // More than a minute later, the next request moves it.
    const stale = new Date(first!.getTime() - 61_000);
    await prisma.serviceClientKey.update({
      where: { id: client.keyId },
      data: { lastUsedAt: stale },
    });
    await whoami(client.headers);
    expect((await read()).lastUsedAt!.getTime()).toBeGreaterThan(stale.getTime());
  });
});

describe("AC3 — a key that is not good", () => {
  it("revoked, expired, unknown and malformed are each 401 `client.key_invalid` with one body, and each cost the comparison", async () => {
    const revoked = await aServiceClient({ scopes: [probeRead.key], revokedAt: new Date() });
    const expired = await aServiceClient({
      scopes: [probeRead.key],
      expiresAt: new Date(Date.now() - 1_000),
    });
    const good = await aServiceClient({ scopes: [probeRead.key] });
    // A key of the right shape that was never issued, and one right prefix
    // with another key's secret.
    const unknown = mintKey().key;
    const wrongSecret = `qsk_${good.prefix}_${mintKey().key.slice(-43)}`;

    const cases: Record<string, Record<string, string>> = {
      revoked: revoked.headers,
      expired: expired.headers,
      unknown: bearer(unknown),
      "wrong secret": bearer(wrongSecret),
      malformed: bearer("qsk_not-a-key"),
      "another scheme": { authorization: "Basic dXNlcjpwYXNz" },
      "no header": {},
    };

    const bodies: unknown[] = [];
    for (const [name, headers] of Object.entries(cases)) {
      compared.calls.length = 0;
      const res = await whoami(headers);
      const envelope = expectError(res, 401, "UNAUTHORIZED");
      expect(envelope.key, name).toBe("client.key_invalid");
      // The hash and the constant-time comparison ran once, whatever was presented.
      expect(compared.calls, name).toHaveLength(1);
      bodies.push(stable(res));
    }
    for (const body of bodies) expect(body).toEqual(bodies[0]);

    // Where no row was found the comparison had no stored hash to run against,
    // and ran against the decoy; where one was, it ran against the row's.
    compared.calls.length = 0;
    await whoami(bearer(unknown));
    expect(compared.calls).toEqual([undefined]);
    compared.calls.length = 0;
    await whoami(revoked.headers);
    expect(compared.calls[0]).toMatch(/^[0-9a-f]{64}$/);

    // The premise: the good key, beside them, is served.
    expect((await whoami(good.headers)).statusCode).toBe(200);
  });

  it("a key that expires in the future is served until then", async () => {
    const client = await aServiceClient({
      scopes: [probeRead.key],
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect((await whoami(client.headers)).statusCode).toBe(200);
  });
});

describe("AC4 — a disabled client", () => {
  it("is refused on the next request with 403 `client.disabled`, and served again once enabled", async () => {
    const client = await aServiceClient({ scopes: [probeRead.key] });
    expect((await whoami(client.headers)).statusCode).toBe(200);

    await prisma.serviceClient.update({ where: { id: client.id }, data: { status: "DISABLED" } });
    const refused = await whoami(client.headers);
    expect(expectError(refused, 403, "FORBIDDEN").key).toBe("client.disabled");

    // Its key was not revoked: enabling the client brings it back.
    await prisma.serviceClient.update({ where: { id: client.id }, data: { status: "ACTIVE" } });
    expect((await whoami(client.headers)).statusCode).toBe(200);
  });

  it("🔒 says so only to a caller that proved the secret: the prefix alone is answered as an unknown key is", async () => {
    const client = await aServiceClient({ scopes: [probeRead.key], status: "DISABLED" });
    const guess = `qsk_${client.prefix}_${mintKey().key.slice(-43)}`;

    const res = await whoami(bearer(guess));

    expect(expectError(res, 401, "UNAUTHORIZED").key).toBe("client.key_invalid");
  });
});

describe("AC5 — a key is not a session, and a session is not a key", () => {
  it("a service key on `/me/…` and on `/admin/…` is 401", async () => {
    const client = await aServiceClient({ scopes: [probeRead.key, probeWrite.key] });

    const me = await app.inject({ method: "GET", url: "/me/profile", headers: client.headers });
    const admin = await app.inject({
      method: "GET",
      url: "/admin/service-clients",
      headers: client.headers,
    });

    expectError(me, 401, "UNAUTHORIZED");
    expectError(admin, 401, "UNAUTHORIZED");
    // The premise: a person's session reaches the first and an operator's the second.
    const user = await asUser(app);
    const operator = await asAdmin(app);
    expect(
      (await app.inject({ method: "GET", url: "/me/profile", headers: { cookie: user.cookie } }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/service-clients",
          headers: { cookie: operator.cookie },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("a person's session on `/service/…` is 401, by cookie and by bearer token, an operator's included", async () => {
    const user = await asUser(app);
    const operator = await asAdmin(app);
    const token = (cookie: string) => /access_token=([^;]+)/.exec(cookie)![1]!;

    for (const actor of [user, operator]) {
      const byCookie = await whoami({ cookie: actor.cookie });
      const byBearer = await whoami(bearer(token(actor.cookie)));
      expect(expectError(byCookie, 401, "UNAUTHORIZED").key).toBe("client.key_invalid");
      expect(expectError(byBearer, 401, "UNAUTHORIZED").key).toBe("client.key_invalid");
    }
  });
});

describe("AC6 — a client limited to an address range", () => {
  it("is served from inside it and 403 `client.address_not_allowed` from outside", async () => {
    const client = await aServiceClient({
      scopes: [probeRead.key],
      allowedIps: ["203.0.113.0/24", "2001:db8::/32"],
    });

    expect((await whoami(client.headers, "203.0.113.7")).statusCode).toBe(200);
    // The form a dual-stack listener reports an IPv4 caller in.
    expect((await whoami(client.headers, "::ffff:203.0.113.7")).statusCode).toBe(200);
    expect((await whoami(client.headers, "2001:db8::1")).statusCode).toBe(200);

    const outside = await whoami(client.headers, "198.51.100.7");
    expect(expectError(outside, 403, "FORBIDDEN").key).toBe("client.address_not_allowed");
  });

  it("a client with no range is served from anywhere", async () => {
    const client = await aServiceClient({ scopes: [probeRead.key] });
    expect((await whoami(client.headers, "198.51.100.7")).statusCode).toBe(200);
  });
});

describe("AC8 — the rate is the client's own", () => {
  it("a client over its rate is 429, and another client calling from the same address is not slowed", async () => {
    const slow = await aServiceClient({ scopes: [probeRead.key], ratePerMinute: 2 });
    const other = await aServiceClient({ scopes: [probeRead.key] });
    const from = "203.0.113.50";

    expect((await whoami(slow.headers, from)).statusCode).toBe(200);
    expect((await whoami(slow.headers, from)).statusCode).toBe(200);
    const third = await whoami(slow.headers, from);
    expectError(third, 429, "RATE_LIMITED");

    // Same address, another client: its own bucket, at the tier's number.
    const served = await whoami(other.headers, from);
    expect(served.statusCode).toBe(200);
    expect(served.headers["x-ratelimit-limit"]).toBe(String(RATE_LIMIT_TIERS.service.max));
    // And the first is still refused: the 429 was its own, not the address's.
    expect((await whoami(slow.headers, from)).statusCode).toBe(429);
  });
});

describe("AC9 — a write by a client", () => {
  it("is audited with the client as the actor, though the writer named none", async () => {
    const client = await aServiceClient({ scopes: [probeWrite.key] });

    const res = await write(client.headers, "alpha");

    expect(res.statusCode).toBe(201);
    const entries = await prisma.auditLog.findMany({ where: { action: PROBE_WRITTEN.key } });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorId: client.id,
      targetType: "service_probe",
      targetId: "alpha",
      impersonatorId: null,
    });
    // The actor is a client's id and no account's.
    expect(await prisma.user.count({ where: { id: client.id } })).toBe(0);
  });

  it("`Idempotency-Key` works for a client as for a person: the repeat is the first answer, and the record is the client's", async () => {
    const client = await aServiceClient({ scopes: [probeWrite.key] });
    const other = await aServiceClient({ scopes: [probeWrite.key] });
    const key = randomUUID();

    const first = await write({ ...client.headers, "idempotency-key": key }, "once");
    const repeat = await write({ ...client.headers, "idempotency-key": key }, "once");

    expect(first.statusCode).toBe(201);
    expect(repeat.statusCode).toBe(201);
    expect(repeat.headers["idempotent-replayed"]).toBe("true");
    expect(repeat.json()).toEqual(first.json());
    expect(probeWrites.count).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: PROBE_WRITTEN.key } })).toBe(1);

    const records = await prisma.idempotencyRecord.findMany({ where: { key } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ clientId: client.id, userId: null, statusCode: 201 });

    // The same key from another client is another request, and runs.
    const theirs = await write({ ...other.headers, "idempotency-key": key }, "once");
    expect(theirs.statusCode).toBe(201);
    expect(theirs.headers["idempotent-replayed"]).toBeUndefined();
    expect(probeWrites.count).toBe(2);
    expect(await prisma.idempotencyRecord.count({ where: { key } })).toBe(2);
  });

  it("the table refuses a record nobody owns, and one with two owners", async () => {
    const client = await aServiceClient();
    const user = await asUser(app);
    const row = { key: randomUUID(), requestHash: "x" };

    await expect(prisma.idempotencyRecord.create({ data: row })).rejects.toThrow(
      /idempotency_records_one_owner_check/,
    );
    await expect(
      prisma.idempotencyRecord.create({ data: { ...row, userId: user.id, clientId: client.id } }),
    ).rejects.toThrow(/idempotency_records_one_owner_check/);
  });
});

describe("🔒 DoD — the key is in no log line", () => {
  /** Every line the app writes while `run` is under way, as pino would serialise it. */
  async function linesDuring(run: () => Promise<unknown>): Promise<string[]> {
    const lines: string[] = [];
    const real = app.log as unknown as Record<symbol, unknown>;
    const memory = pino(
      {
        level: "info",
        redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR },
        // The app's own serialisers, so a line is what the app would have written.
        serializers: real[symbols.serializersSym] as NonNullable<LoggerOptions["serializers"]>,
      },
      { write: (line: string) => void lines.push(line) },
    );
    const spy = vi
      .spyOn(app.log, "child")
      .mockImplementation(((bindings: never, options: never) =>
        memory.child(bindings, options)) as never);
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
    return lines;
  }

  it("an authenticated request's lines name the client and the prefix, and hold no secret", async () => {
    const client = await aServiceClient({ key: "ledger-sync", scopes: [probeRead.key] });
    const secret = client.secretKey.slice(-43);

    const lines = await linesDuring(() => whoami(client.headers));

    // The instrument's reach: the request's own lines were captured.
    expect(lines.some((line) => line.includes("incoming request"))).toBe(true);
    const line = lines.find((entry) => entry.includes("service client authenticated"));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({
      serviceClient: "ledger-sync",
      keyPrefix: client.prefix,
    });
    for (const entry of lines) {
      expect(entry).not.toContain(secret);
      expect(entry).not.toContain(client.secretKey);
    }
  });

  it("a refused request's lines name the prefix it presented and why, and hold no secret", async () => {
    const client = await aServiceClient({ scopes: [probeRead.key], revokedAt: new Date() });
    const secret = client.secretKey.slice(-43);

    const lines = await linesDuring(() => whoami(client.headers));

    const line = lines.find((entry) => entry.includes("service key refused"));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({ keyPrefix: client.prefix, refusal: "revoked" });
    for (const entry of lines) {
      expect(entry).not.toContain(secret);
      expect(entry).not.toContain(client.secretKey);
    }
  });

  it("a malformed key is not echoed into the line at all", async () => {
    const presented = `qsk_${"x".repeat(60)}`;

    const lines = await linesDuring(() => whoami(bearer(presented)));

    const line = lines.find((entry) => entry.includes("service key refused"));
    expect(JSON.parse(line!)).toMatchObject({ keyPrefix: null, refusal: "malformed" });
    for (const entry of lines) expect(entry).not.toContain(presented);
  });
});

describe("AC12 — a service route is behind a scope, or the app does not start", () => {
  it("refuses to start with a module whose service route has no `requireScope`, naming the route", async () => {
    const broken = await buildApp({ modules: [forgetfulServiceModule] }).then(
      async (built) => {
        try {
          await built.ready();
          return null;
        } catch (error) {
          return error as Error;
        } finally {
          await built.close();
        }
      },
      (error: Error) => error,
    );

    expect(broken?.message).toMatch(/GET \/service\/probe\/open is a service route with no/);
  });

  it("refuses to start with a route behind a scope no composed unit declares", async () => {
    const built = await buildApp({ modules: [undeclaredScopeModule] });
    await expect(built.ready()).rejects.toThrow(
      /requires "service_probe:ghost", which no composed unit declares/,
    );
    await built.close();
  });

  it("an instance no module gave a service route to has no `/service` at all", async () => {
    const bare = await buildApp({ modules: ["wallet"] });
    await bare.ready();
    try {
      const client = await aServiceClient({ scopes: [probeRead.key] });
      const res = await bare.inject({
        method: "GET",
        url: "/service/probe/whoami",
        headers: client.headers,
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await bare.close();
    }
  });
});
