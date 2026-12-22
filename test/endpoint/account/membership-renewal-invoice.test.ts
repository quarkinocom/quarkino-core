import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * The invoice of a renewal, opened by the member it was issued to (F-159).
 *
 * A renewal has no order and the document routes hang off an order, so the
 * member was shown an invoice number they could not open. The same render
 * lifecycle as an order's document, reached through the membership.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const objects = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  // One fake, reached by both accessors: since #158 every stored file is
  // read from the location its row names, through `storageForTarget`.
  const mocked: Record<string, unknown> = {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: (): MediaStorage => ({
      async put({ key, body }) {
        objects.set(key!, body as Buffer);
        return key!;
      },
      async putStream() {
        throw new Error("putStream is not part of this path");
      },
      async getObject(key) {
        const bytes = objects.get(key);
        if (!bytes) throw new Error(`no object at ${key}`);
        return { body: Readable.from(bytes) };
      },
      async delete(key) {
        objects.delete(key);
      },
      publicUrl(key) {
        return `memory://${key}`;
      },
      createUploadGrant: () =>
        Promise.reject(new Error("createUploadGrant is not part of this path")),
      headObject: (key: string) => {
        const bytes = objects.get(key);
        return Promise.resolve(bytes ? { contentLength: bytes.length } : null);
      },
    }),
  };
  return { ...mocked, storageForTarget: mocked.getMediaStorage };
});

const { buildApp } = await import("../../../src/app.js");
const { buildRenewalWorld, NOW, removeFakeGateway } =
  await import("../../helpers/renewal-world.js");
const { prisma } = await import("../../helpers/db.js");
const { seedSellerIdentity } = await import("../../helpers/fiscal.js");
const { attemptRenewal } = await import("../../../src/services/membership/renewal.service.js");
const { requestDocumentRender, runDocumentRender } =
  await import("../../../src/services/invoice/render.service.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  removeFakeGateway();
  await app.close();
});

async function paidRenewal() {
  const world = await buildRenewalWorld();
  await seedSellerIdentity();
  objects.clear();
  vi.clearAllMocks();
  await attemptRenewal(world.subscriptionId, NOW);
  const cycle = await prisma.subscriptionCycle.findFirstOrThrow({
    where: { subscriptionId: world.subscriptionId },
    include: { document: true },
  });
  return {
    world,
    cycle,
    document: cycle.document!,
    cookie: `access_token=${app.jwt.sign({ userId: world.userId })}`,
  };
}

const url = (subscriptionId: string, cycleNumber: number) =>
  `/me/memberships/${subscriptionId}/renewals/${cycleNumber}/invoice`;

describe("GET /me/memberships/{id}/renewals/{cycleNumber}/invoice — F-159: a renewal's invoice, as a PDF", () => {
  let ctx: Awaited<ReturnType<typeof paidRenewal>>;
  beforeEach(async () => {
    ctx = await paidRenewal();
  });

  it("S1 🔴 200 — the member opens the invoice of a renewal, with its number as the file name", async () => {
    const { render } = await requestDocumentRender(ctx.document.id, "en");
    await runDocumentRender({ renderId: render.id });

    const res = await app.inject({
      method: "GET",
      url: url(ctx.world.subscriptionId, ctx.cycle.cycleNumber),
      headers: { cookie: ctx.cookie },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="${ctx.document.documentNumber}.pdf"`,
    );
    expect(res.rawPayload.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("S2 202 — a render still in flight is a retryable state, not an error", async () => {
    const res = await app.inject({
      method: "GET",
      url: url(ctx.world.subscriptionId, ctx.cycle.cycleNumber),
      headers: { cookie: ctx.cookie },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ render: { status: "PENDING" } });
  }, 15_000);

  it("S3 🔒 404 — another account's membership, a cycle that does not exist and an unpaid one are the same refusal", async () => {
    const stranger = await prisma.user.create({ data: { email: "stranger@example.com" } });
    const strangerCookie = `access_token=${app.jwt.sign({ userId: stranger.id })}`;
    const other = await app.inject({
      method: "GET",
      url: url(ctx.world.subscriptionId, ctx.cycle.cycleNumber),
      headers: { cookie: strangerCookie },
    });
    const missing = await app.inject({
      method: "GET",
      url: url(ctx.world.subscriptionId, 99),
      headers: { cookie: ctx.cookie },
    });
    await prisma.subscriptionCycle.update({
      where: { id: ctx.cycle.id },
      data: { status: "OPEN", documentId: null },
    });
    const unpaid = await app.inject({
      method: "GET",
      url: url(ctx.world.subscriptionId, ctx.cycle.cycleNumber),
      headers: { cookie: ctx.cookie },
    });

    expect([other.statusCode, missing.statusCode, unpaid.statusCode]).toEqual([404, 404, 404]);
    expect(other.json()).toEqual(missing.json());
    expect(other.json()).toEqual(unpaid.json());
    expect(await prisma.legalDocumentRender.count(), "a refused request queued work").toBe(0);
  });

  it("S4 401 — without a session", async () => {
    const res = await app.inject({
      method: "GET",
      url: url(ctx.world.subscriptionId, ctx.cycle.cycleNumber),
    });
    expect(res.statusCode).toBe(401);
  });

  it("S5 400 — a cycle number that is not a number", async () => {
    const res = await app.inject({
      method: "GET",
      url: url(ctx.world.subscriptionId, 0).replace("/0/", "/abc/"),
      headers: { cookie: ctx.cookie },
    });
    expect(res.statusCode).toBe(400);
  });
});
