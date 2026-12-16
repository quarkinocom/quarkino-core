import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { grantNotOnThisPath, memoryHeadObject, memoryPutStream } from "../../helpers/storage.js";

/**
 * Asking for your own data (#547, T547.3a).
 *
 * The endpoint is small; what it is guarded by is not. A full export is the
 * largest single act of exfiltration this API can perform, so the assertions
 * here are almost all about who may ask, how often, and what the answer is
 * allowed to contain.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  dataExportQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { runDataExport } = await import("../../../src/services/privacy/data-export.service.js");
const { DATA_EXPORT_DAILY_LIMIT } = await import("../../../src/config/constants.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");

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

async function steppedUpUser(overrides: Record<string, unknown> = {}) {
  const user = await asUser(app, overrides);
  const stepUp = await mintStepUpToken(app, user.id);
  return { ...user, stepped: `${user.cookie}; step_up=${stepUp.token}` };
}

let addressCounter = 0;
const freshAddress = () => {
  addressCounter += 1;
  return `10.13.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`;
};

const ask = (cookie: string) =>
  app.inject({
    method: "POST",
    url: "/me/data-export",
    headers: { cookie },
    remoteAddress: freshAddress(),
  });

const status = (cookie: string) =>
  app.inject({ method: "GET", url: "/me/data-export", headers: { cookie } });

/** An in-memory storage, because a job like this must never need a bucket. */
function fakeStorage() {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    put: async ({ body, key }: { body: Buffer; key?: string }) => {
      const objectKey = key ?? `derived/${objects.size}`;
      objects.set(objectKey, body);
      return objectKey;
    },
    getObject: async () => {
      throw new Error("not used");
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    putStream: memoryPutStream(objects),
    createUploadGrant: grantNotOnThisPath(),
    headObject: memoryHeadObject(objects),
    publicUrl: (key: string) => `https://example.invalid/${key}`,
  };
}

describe("recent proof of identity is required to ask (AC1)", () => {
  it("refuses a session that has not re-authenticated, and enqueues nothing", async () => {
    const user = await asUser(app);

    const res = await ask(user.cookie);

    expect(res.statusCode).toBe(403);
    expect(queues.dataExportQueue.add).not.toHaveBeenCalled();
    expect(await prisma.dataExportRequest.count()).toBe(0);
  });

  it("accepts one with a step-up, so the refusal above is the WALL", async () => {
    const user = await steppedUpUser();

    const res = await ask(user.stepped);

    expect(res.statusCode).toBe(202);
    expect(res.json().request).toMatchObject({ status: "PENDING" });
    expect(queues.dataExportQueue.add).toHaveBeenCalledTimes(1);
  });

  it("does not wall the status read", async () => {
    const user = await asUser(app);
    // Making somebody re-authenticate to learn whether their export finished
    // protects nothing — the answer carries no data.
    expect((await status(user.cookie)).statusCode).toBe(200);
    expect((await status(user.cookie)).json().request).toBeNull();
  });

  it("refuses an unauthenticated caller on both", async () => {
    expect(
      (await app.inject({ method: "POST", url: "/me/data-export", remoteAddress: freshAddress() }))
        .statusCode,
    ).toBe(401);
    expect((await app.inject({ method: "GET", url: "/me/data-export" })).statusCode).toBe(401);
  });
});

describe("a support session may not ask (AC2)", () => {
  it("is on the denylist, and the refusal names both identities", async () => {
    const { isDeniedForImpersonation } =
      await import("../../../src/plugins/impersonation-denylist.js");
    // The largest act of exfiltration this API can perform is not something an
    // operator does while wearing somebody else's account.
    expect(isDeniedForImpersonation("POST", "/me/data-export")).toBe(true);
    // The read beside it stays open: a status is not data, and the denylist
    // never denies a READ.
    expect(isDeniedForImpersonation("GET", "/me/data-export")).toBe(false);
  });
});

describe("two ceilings, counting different things (AC3, AC4)", () => {
  it("refuses a second request while one is still pending", async () => {
    const user = await steppedUpUser();
    await ask(user.stepped);

    const second = await ask(user.stepped);

    expect(second.statusCode).toBe(409);
    // Refused rather than superseded: a double-click must not cancel the
    // export somebody is waiting for.
    expect(await prisma.dataExportRequest.count({ where: { userId: user.id } })).toBe(1);
    expect(queues.dataExportQueue.add).toHaveBeenCalledTimes(1);
  });

  it("refuses past the per-ACCOUNT daily ceiling, with a 429", async () => {
    const user = await steppedUpUser();
    // Completed requests, so the pending guard is not what is being tested.
    for (let i = 0; i < DATA_EXPORT_DAILY_LIMIT; i += 1) {
      await prisma.dataExportRequest.create({
        data: { userId: user.id, status: "READY", completedAt: new Date() },
      });
    }

    const res = await ask(user.stepped);

    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe("RATE_LIMITED");
  });

  it("counts a rolling day, not a calendar one", async () => {
    const user = await steppedUpUser();
    for (let i = 0; i < DATA_EXPORT_DAILY_LIMIT; i += 1) {
      await prisma.dataExportRequest.create({
        data: {
          userId: user.id,
          status: "READY",
          createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
        },
      });
    }

    // Yesterday's requests do not hold today's hostage.
    expect((await ask(user.stepped)).statusCode).toBe(202);
  });

  it("counts per account — one person's requests do not exhaust another's", async () => {
    const noisy = await steppedUpUser();
    const quiet = await steppedUpUser();
    for (let i = 0; i < DATA_EXPORT_DAILY_LIMIT; i += 1) {
      await prisma.dataExportRequest.create({ data: { userId: noisy.id, status: "READY" } });
    }

    expect((await ask(noisy.stepped)).statusCode).toBe(429);
    // The distinction the address-level limiter cannot make: an office router
    // is one address and a stolen session is one account.
    expect((await ask(quiet.stepped)).statusCode).toBe(202);
  });
});

describe("the job records what happened to it (AC5, AC6)", () => {
  it("builds, stores and marks the request ready", async () => {
    const user = await steppedUpUser();
    await ask(user.stepped);
    const request = await prisma.dataExportRequest.findFirstOrThrow({
      where: { userId: user.id },
    });
    const storage = fakeStorage();

    await runDataExport(request.id, storage);

    const after = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(after.status).toBe("READY");
    expect(after.objectKey).toBe(`data-exports/${request.id}.json`);
    expect(after.sizeBytes).toBeGreaterThan(0);
    // The collection credential is stored hashed, like every other one here: a
    // leaked row must not be enough to fetch somebody's whole account.
    expect(after.tokenHash).toHaveLength(64);
    expect(after.expiresAt).not.toBeNull();
    // And the file really is the bundle.
    const stored = JSON.parse(String(storage.objects.get(after.objectKey!)));
    expect(stored.subject.id).toBe(user.id);
    expect(stored.schemaVersion).toBe(1);
  });

  it("records a FAILURE rather than leaving somebody watching a spinner", async () => {
    const user = await steppedUpUser();
    await ask(user.stepped);
    const request = await prisma.dataExportRequest.findFirstOrThrow({
      where: { userId: user.id },
    });
    const broken = {
      ...fakeStorage(),
      put: async () => {
        throw new Error("the bucket said no, and mentioned sara@example.com");
      },
    };

    await expect(runDataExport(request.id, broken)).rejects.toThrow();

    const after = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(after.status).toBe("FAILED");
    expect(after.error).toBeTruthy();
    // A short reason we wrote, never the driver's message — which can quote a
    // row, an address, or the very data the export was meant to protect.
    expect(after.error).not.toContain("sara@example.com");
    expect(after.error).not.toContain("bucket said no");
  });

  it("puts an id in the job payload and nothing else (AC6)", async () => {
    const user = await steppedUpUser({ firstName: "Sara", lastName: "Ahmadi" });
    await prisma.address.create({
      data: {
        userId: user.id,
        address1: "SECRET-STREET-NAME",
        city: "Milan",
        zip: "20100",
        countryCode: "IT",
      },
    });

    await ask(user.stepped);

    const [, payload] = queues.dataExportQueue.add.mock.calls[0]!;
    expect(Object.keys(payload as object)).toEqual(["requestId"]);
    // Nothing about the person travels through the queue.
    expect(JSON.stringify(queues.dataExportQueue.add.mock.calls)).not.toContain("SECRET-STREET");
    expect(JSON.stringify(queues.dataExportQueue.add.mock.calls)).not.toContain(user.email);
  });

  it("does not rebuild a request that is already finished", async () => {
    const user = await steppedUpUser();
    const request = await prisma.dataExportRequest.create({
      data: { userId: user.id, status: "READY", objectKey: "data-exports/old.json" },
    });
    const storage = fakeStorage();

    await runDataExport(request.id, storage);

    // A retried job must not produce a second copy of somebody's account.
    expect(storage.objects.size).toBe(0);
    expect(
      (await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: request.id } })).objectKey,
    ).toBe("data-exports/old.json");
  });
});

describe("the answer is a state, and it is the caller's own (AC7)", () => {
  it("carries no bundle, no token and no object key", async () => {
    const user = await steppedUpUser();
    await ask(user.stepped);
    const request = await prisma.dataExportRequest.findFirstOrThrow({
      where: { userId: user.id },
    });
    await runDataExport(request.id, fakeStorage());

    const res = await status(user.stepped);

    const body = JSON.stringify(res.json());
    expect(res.json().request).toMatchObject({ status: "READY" });
    expect(body).not.toContain("objectKey");
    expect(body).not.toContain("data-exports/");
    expect(body).not.toContain("tokenHash");
  });

  it("reports the caller's own request and nobody else's", async () => {
    const mine = await steppedUpUser();
    const theirs = await steppedUpUser();
    await ask(theirs.stepped);

    const res = await status(mine.stepped);

    // There is no id in the route to get wrong, which is what makes this hold.
    expect(res.json().request).toBeNull();
    expect(JSON.stringify(res.json())).not.toContain(theirs.id);
  });

  it("reads a lapsed request as EXPIRED without a sweep having run", async () => {
    const user = await steppedUpUser();
    const request = await prisma.dataExportRequest.create({
      data: {
        userId: user.id,
        status: "READY",
        objectKey: "data-exports/old.json",
        expiresAt: new Date(Date.now() - 1000),
      },
    });

    const res = await status(user.stepped);

    // The same rule #150 settled for grants: expiry applies at read time, so
    // nothing looks collectable in the window before a sweep notices.
    expect(res.json().request).toMatchObject({ id: request.id, status: "EXPIRED" });
  });
});

/**
 * ─── The endpoint contract (M30 T30.70) ──────────────────────────────────────
 *
 * The blocks above cover all four of #639's criteria against #547 T547.3a, and
 * none of it is repeated. They are titled by criterion, so
 * `_meta/conventions.test.ts` — which reads a file's endpoints out of its
 * `describe` titles by splitting on an em dash — registered both endpoints as
 * covering nothing.
 *
 * The third endpoint of the bundle, `GET /me/data-export/{token}/download`, is
 * `data-export-download.test.ts`: it needs the storage singleton replaced, and
 * doing that here would change the environment of sixteen tests that inject
 * their own.
 */

const REQUEST_KEYS = [
  "completedAt",
  "error",
  "expiresAt",
  "id",
  "requestedAt",
  "sizeBytes",
  "status",
];

describe("POST /me/data-export — ask for a copy of everything", () => {
  it("S1 202 round-trip — the answer is a state, and the row is PENDING behind it", async () => {
    const user = await steppedUpUser();

    const res = await ask(user.stepped);

    // 202, not 201: nothing has been created that the caller can fetch yet.
    expect(res.statusCode).toBe(202);
    expect(Object.keys(res.json())).toEqual(["request"]);
    expect(Object.keys(res.json().request).sort()).toEqual(REQUEST_KEYS);
    expect(res.json().request.status).toBe("PENDING");
    const row = await prisma.dataExportRequest.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.id).toBe(res.json().request.id);
    expect(row.status).toBe("PENDING");
  });

  it("S2 429 🔴 — the account ceiling bites while the ADDRESS is untouched (AC2)", async () => {
    // The two limiters count different things, and the criterion asks for both
    // halves. The existing block proves one account's ceiling does not exhaust
    // another's; this proves the converse from the address's side — everything
    // below arrives from ONE address, so if the two were the same limiter the
    // second account would be refused too.
    const address = "10.19.7.7";
    const noisy = await steppedUpUser();
    const quiet = await steppedUpUser();
    const askFrom = (cookie: string) =>
      app.inject({
        method: "POST",
        url: "/me/data-export",
        headers: { cookie },
        remoteAddress: address,
      });

    for (let i = 0; i < DATA_EXPORT_DAILY_LIMIT; i += 1) {
      await prisma.dataExportRequest.create({ data: { userId: noisy.id, status: "READY" } });
    }

    expect((await askFrom(noisy.stepped)).statusCode).toBe(429);
    expect(
      (await askFrom(quiet.stepped)).statusCode,
      "the same address, a different account — the ceiling is per account",
    ).toBe(202);
  });

  it("S3 409 — a DIFFERENT input: asking while one is still pending", async () => {
    const user = await steppedUpUser();
    expect((await ask(user.stepped)).statusCode).toBe(202);
    // Refused, not queued and not substituted: two bundles for one person means
    // two links alive at once, and the older one is the one nobody is watching.
    const second = await ask(user.stepped);
    expect(second.statusCode).toBe(409);
    expect(await prisma.dataExportRequest.count({ where: { userId: user.id } })).toBe(1);
  });

  it("S4 401 — no credentials, and a garbage token", async () => {
    expectError(
      await app.inject({ method: "POST", url: "/me/data-export", remoteAddress: freshAddress() }),
      401,
      "UNAUTHORIZED",
    );
    expectError(
      await app.inject({
        method: "POST",
        url: "/me/data-export",
        headers: { cookie: "access_token=not-a-token" },
        remoteAddress: freshAddress(),
      }),
      401,
    );
  });

  it("S5 202 🔴 — nothing collectable is in the answer (AC3)", async () => {
    const user = await steppedUpUser();
    const res = await ask(user.stepped);
    const row = await prisma.dataExportRequest.findFirstOrThrow({ where: { userId: user.id } });

    // Asserted against the ROW's own secrets rather than against a list of key
    // names: a token that arrived under a new name would pass a key check.
    for (const secret of [row.tokenHash, row.objectKey]) {
      if (secret) expect(res.body).not.toContain(secret);
    }
    expectNoPii(res.json());
  });
});

describe("GET /me/data-export — where the request has got to", () => {
  it("S1 200 — an account that has never asked", async () => {
    const user = await steppedUpUser();
    // `null`, not a 404: the resource is "my most recent request", which always
    // exists as a question even when the answer is that there is none.
    expect((await status(user.cookie)).json()).toEqual({ request: null });
  });

  it("S2 200 — a DIFFERENT input: a request that has been prepared", async () => {
    const user = await steppedUpUser();
    await prisma.dataExportRequest.create({
      data: {
        userId: user.id,
        status: "READY",
        completedAt: new Date(),
        sizeBytes: 4096,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    const body = (await status(user.cookie)).json();
    expect(Object.keys(body.request).sort()).toEqual(REQUEST_KEYS);
    expect(body.request).toMatchObject({ status: "READY", sizeBytes: 4096 });
  });

  it("S3 200 🔴 — a FAILED request says why, in words nobody's database wrote (AC4)", async () => {
    const user = await steppedUpUser();
    await prisma.dataExportRequest.create({
      data: { userId: user.id, status: "FAILED", error: "The export could not be built." },
    });

    const body = (await status(user.cookie)).json();
    expect(body.request.status).toBe("FAILED");
    // A reason quoting a driver error would put table names and column names in
    // front of the person the export is about.
    expect(body.request.error).toBe("The export could not be built.");
    for (const leak of ["prisma", "P20", "SELECT", "relation", "constraint"]) {
      expect(body.request.error.toLowerCase()).not.toContain(leak.toLowerCase());
    }
  });

  it("S4 401 — no credentials, and a garbage token", async () => {
    expectError(await app.inject({ method: "GET", url: "/me/data-export" }), 401, "UNAUTHORIZED");
    expectError(
      await app.inject({
        method: "GET",
        url: "/me/data-export",
        headers: { cookie: "access_token=not-a-token" },
      }),
      401,
    );
  });

  it("S5 200 🔴 — no token and no object key reach the caller (AC3)", async () => {
    const user = await steppedUpUser();
    const row = await prisma.dataExportRequest.create({
      data: {
        userId: user.id,
        status: "READY",
        tokenHash: `hash-${user.id}`,
        objectKey: `exports/${user.id}/bundle.json`,
        completedAt: new Date(),
      },
    });

    const res = await status(user.cookie);
    expect(res.body).not.toContain(row.tokenHash!);
    expect(res.body).not.toContain(row.objectKey!);
    expect(Object.keys(res.json().request).sort()).toEqual(REQUEST_KEYS);
  });
});
