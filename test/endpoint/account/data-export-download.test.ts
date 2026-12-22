import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * Endpoint QA — collecting a prepared data export, once (M30 T30.70).
 *   GET /me/data-export/{token}/download
 *     → docs/endpoints/scenarios/profile/GET_me_data_export_token_download.md
 *
 * Its own file rather than an addition to `data-export.test.ts`: that file
 * injects an in-memory storage into `runDataExport` and its `getObject` throws
 * on purpose, because the job never reads. This endpoint DOES read, through the
 * process-wide singleton, so this file replaces the singleton — and doing that
 * inside the other file would change the environment of sixteen tests that do
 * not need it.
 *
 * What is asserted here is the seam, not the bundle: the file is one person's
 * entire account, so who may collect it, how many times, and what the browser
 * is told to do with the bytes are the whole contract. The delivery flow — the
 * notice, the sweep, the window closing on the object — is
 * `test/integration/data-export-delivery.test.ts` and is referenced from the
 * scenario document rather than repeated.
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

// The route reads the object back through the process-wide storage singleton,
// so that is what this replaces — with a Map. Inlined rather than reaching for
// the shared helpers: a `vi.mock` factory is hoisted above the imports, and
// `objects` is `vi.hoisted`, which makes it the one binding that is safe here.
const objects = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  // One fake, reached by both accessors: since #158 every stored file is
  // read from the location its row names, through `storageForTarget`.
  const mocked: Record<string, unknown> = {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: (): MediaStorage =>
      ({
        async put({ key, body }: { key?: string; body: Buffer }) {
          objects.set(key!, body);
          return key!;
        },
        async putStream() {
          throw new Error("putStream is not part of this path");
        },
        async getObject(key: string) {
          const bytes = objects.get(key);
          if (!bytes) throw new Error(`no object at ${key}`);
          return { body: Readable.from(bytes) };
        },
        async delete(key: string) {
          objects.delete(key);
        },
        async headObject(key: string) {
          const bytes = objects.get(key);
          return bytes ? { size: bytes.length } : null;
        },
        createUploadGrant() {
          throw new Error("uploads are not part of this path");
        },
        publicUrl: (key: string) => `https://example.invalid/${key}`,
      }) as unknown as MediaStorage,
  };
  return { ...mocked, storageForTarget: mocked.getMediaStorage };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  vi.clearAllMocks();
});

let addressCounter = 0;
const freshAddress = () => {
  addressCounter += 1;
  return `10.17.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`;
};

const BUNDLE = Buffer.from(JSON.stringify({ profile: { email: "owner@example.test" } }));

/** A prepared export belonging to `userId`, with its raw link token. */
async function prepared(
  userId: string,
  over: Record<string, unknown> = {},
): Promise<{ token: string; id: string }> {
  const token = `raw-${Math.random().toString(36).slice(2)}-${userId}`;
  const objectKey = `exports/${userId}/${token}.json`;
  objects.set(objectKey, BUNDLE);
  const row = await prisma.dataExportRequest.create({
    data: {
      userId,
      status: "READY",
      objectKey,
      sizeBytes: BUNDLE.length,
      tokenHash: hashOpaqueToken(token),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      completedAt: new Date(),
      ...over,
    },
  });
  return { token, id: row.id };
}

const collect = (token: string, cookie?: string) =>
  app.inject({
    method: "GET",
    url: `/me/data-export/${token}/download`,
    remoteAddress: freshAddress(),
    ...(cookie ? { headers: { cookie } } : {}),
  });

const auditCount = (action: string) => prisma.auditLog.count({ where: { action } });

describe("GET /me/data-export/{token}/download — collect a prepared export", () => {
  it("S1 200 round-trip 🔴 — the owner gets the bundle, and the link is spent", async () => {
    const user = await asUser(app);
    const { token, id } = await prepared(user.id);

    const res = await collect(token, user.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(BUNDLE.toString());
    // Spent BEFORE the bytes go out: a link left spendable is one somebody else
    // can use while the owner is still reading the email.
    const row = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id } });
    expect(row.collectedAt).not.toBeNull();
    expect(await auditCount("data_export.collected")).toBe(1);
  });

  it("S2 200 🔴 — the browser is told exactly what to do with one person's account", async () => {
    // Every one of these matters for a file that IS somebody's whole account:
    // an inline render would run it in the site's origin, a sniffed type would
    // let the extension decide, and a cache would leave it on a shared machine.
    const user = await asUser(app);
    const { token } = await prepared(user.id);

    const res = await collect(token, user.cookie);

    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["content-security-policy"]).toContain("sandbox");
    expect(res.headers["content-type"]).toContain("application/json");
  });

  it("S3 410 🔴 — the second use is refused, and recorded", async () => {
    const user = await asUser(app);
    const { token } = await prepared(user.id);

    expect((await collect(token, user.cookie)).statusCode).toBe(200);
    expectError(await collect(token, user.cookie), 410);

    // The replay is the interesting event: somebody is using a link that has
    // already been spent, and whether that is the owner double-clicking or not
    // is a question only the record can answer later.
    expect(await auditCount("data_export.replayed")).toBe(1);
    expect(await auditCount("data_export.collected")).toBe(1);
  });

  it("S4 404 🔴 — somebody else's link answers exactly as an unknown one does", async () => {
    // The link must not be an oracle for whose export exists. Compared status
    // AND code, because two different refusals for one token would tell the
    // caller what neither refusal was meant to.
    const owner = await asUser(app);
    const other = await asUser(app);
    const { token } = await prepared(owner.id);

    const foreign = await collect(token, other.cookie);
    const unknown = await collect("nobody-ever-issued-this", other.cookie);

    expectError(foreign, 404);
    expect(foreign.statusCode).toBe(unknown.statusCode);
    expect(foreign.json().error.code).toBe(unknown.json().error.code);
    // And it is not spent by the attempt — the owner can still collect it.
    expect((await collect(token, owner.cookie)).statusCode).toBe(200);
  });

  it("S5 401 🔴 — possession of the URL alone is not identity", async () => {
    // The link travels by email. A forwarded message, a shared inbox, a mail
    // archive: none of them is proof of who is holding it.
    const user = await asUser(app);
    const { token } = await prepared(user.id);

    expectError(await collect(token), 401, "UNAUTHORIZED");
    expectError(await collect(token, "access_token=not-a-token"), 401);
    expect(
      (await prisma.dataExportRequest.findFirstOrThrow({ where: { userId: user.id } })).collectedAt,
      "and an unauthenticated attempt spends nothing",
    ).toBeNull();
  });

  it("S6 410 — a DIFFERENT input: a link whose window has closed", async () => {
    const user = await asUser(app);
    const { token } = await prepared(user.id, { expiresAt: new Date(Date.now() - 1000) });
    expectError(await collect(token, user.cookie), 410);
  });

  it("S7 410 — a request that is not READY yet", async () => {
    // The token exists and belongs to the caller; the bundle does not. A 410
    // rather than a 404: the caller is right about what they are holding.
    const user = await asUser(app);
    const { token } = await prepared(user.id, { status: "PENDING", completedAt: null });
    expectError(await collect(token, user.cookie), 410);
  });

  it("S8 404 — a FAILED request's link, with no object behind it", async () => {
    const user = await asUser(app);
    const { token } = await prepared(user.id, {
      status: "FAILED",
      objectKey: null,
      error: "the bundle could not be built",
    });
    // No object key means there is nothing this route could ever hand over, so
    // it is indistinguishable from a link nobody issued — which is right.
    expectError(await collect(token, user.cookie), 404);
  });

  it("S9 429 — the collection ceiling is twenty an hour", async () => {
    const user = await asUser(app);
    const codes: number[] = [];
    for (let n = 0; n < 21; n += 1) {
      codes.push((await collect(`guess-${n}`, user.cookie)).statusCode);
    }
    // Guessing is the threat here — the token is the only secret — so the
    // ceiling counts every attempt, not only the successful ones.
    expect(codes.filter((c) => c === 429).length, `codes: ${codes.join(",")}`).toBeGreaterThan(0);
    expect(codes.slice(0, 20).every((c) => c === 404)).toBe(true);
  });
});
