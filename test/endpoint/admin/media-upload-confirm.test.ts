import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import sharp from "sharp";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

/**
 * `POST /admin/media/uploads/{id}/confirm` — redeeming the capability
 * (M30 T30.175, #788).
 *
 * ## Why this is a separate file from `media-upload-grant.test.ts`
 *
 * That file's storage double is **deliberately empty** — nothing was ever
 * posted to a grant minted there, so `headObject` answers null and every
 * confirm refuses. Its comment says why: giving that fake a plausible object
 * would let route-level cases drift into asserting pipeline behaviour against a
 * fixture that never resembles one.
 *
 * That reasoning is right and it leaves a gap: the confirm endpoint's contract
 * **when there is an object** is unasserted at the wire. This file has a double
 * that holds bytes, and asserts only what the route adds on top of the service.
 *
 * ## What is NOT here, because it already exists
 *
 * `test/integration/upload-confirm.test.ts` owns the whole of the confirm's
 * behaviour at the service level and owns it thoroughly: the asset equalling
 * the in-process path's column by column, the staging object's removal, the
 * sniffed-type refusal, idempotence, **two confirms racing producing one
 * asset**, the checksum dedupe, the two-policy separation, the missing object,
 * another organisation's grant, and both size ceilings.
 * `test/integration/upload-mode-parity.test.ts` owns the direct/in-process
 * parity. `test/endpoint/admin/media-upload-grant.test.ts` owns the mint, the
 * gate, and the confirm's 401/403/404/409.
 *
 * So the four scenarios below are the ones no existing test can make:
 *
 *   1. the 200's DTO, and that it carries no storage key — the service tests
 *      assert the `Asset` row, never the serialised body;
 *   2. the wire contract of idempotence — a retrying client gets 200 and the
 *      same asset both times, and cannot tell the calls apart by status;
 *   3. another organisation's grant refused **through the route**, which proves
 *      the controller hands the service the ACTING organisation — a service
 *      test passes the actor in directly and cannot prove the wiring;
 *   4. a grant that is no longer confirmable answers 410, the one declared
 *      status nothing reaches today.
 */
const store = vi.hoisted(() => ({
  objects: new Map<string, Buffer>(),
  deleted: [] as string[],
}));

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

// Both accessors hand back the one fake (M60 T60.9). `storageForTarget(null)`
// calls the module's own `getMediaStorage` binding, which a module mock does not
// intercept — so overriding only `getMediaStorage` would stub nothing here,
// silently, and the route would reach the real driver.
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const fake = {
    async put({ body, contentType, key }: { body: Buffer; contentType: string; key?: string }) {
      const { contentKey, extFromMimeSafe } = await import("../../../src/lib/storage/keys.js");
      const objectKey = key ?? contentKey(body, extFromMimeSafe(contentType));
      store.objects.set(objectKey, body);
      return objectKey;
    },
    putStream: ({ key }: { key: string }) => Promise.resolve(key),
    getObject: (key: string) => {
      const body = store.objects.get(key);
      if (!body) return Promise.reject(new Error(`no object at ${key}`));
      return Promise.resolve({ body: Readable.from([body]), contentType: "image/png" });
    },
    headObject: (key: string) => {
      const body = store.objects.get(key);
      return Promise.resolve(body ? { contentLength: body.length } : null);
    },
    delete: (key: string) => {
      store.deleted.push(key);
      store.objects.delete(key);
      return Promise.resolve();
    },
    publicUrl: (key: string) => `https://cdn.test/${key}`,
    createUploadGrant: (input: { key: string; expiresInSeconds: number }) =>
      Promise.resolve({
        url: "https://storage.test/bucket",
        fields: { key: input.key, Policy: "cG9saWN5", "X-Amz-Signature": "sig" },
        key: input.key,
        expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000),
      }),
  };
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

let app: FastifyInstance;
let operator: { cookie: string; id: string };

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  store.objects.clear();
  store.deleted.length = 0;
  vi.clearAllMocks();
  // `asAdminWithCapability`, not `asAdmin([...])` — the latter resolves upward
  // to a role holding more than was asked (#1014), and this file is about what
  // one right buys.
  operator = await asAdminWithCapability(app, ["media:manage"]);
});

const uid = () => Math.random().toString(36).slice(2, 10);

const png = (width = 32, height = 32): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: { r: 9, g: 140, b: 220 } } })
    .png()
    .toBuffer();

const mint = (cookie: string, over: Record<string, unknown> = {}) =>
  app.inject({
    method: "POST",
    url: "/admin/media/uploads",
    headers: { cookie },
    payload: {
      policyKey: "default",
      originalName: "hero.png",
      contentType: "image/png",
      sizeBytes: 4_096,
      ...over,
    },
  });

const confirm = (cookie: string | undefined, id: string): Promise<LightMyRequestResponse> =>
  app.inject({
    method: "POST",
    url: `/admin/media/uploads/${id}/confirm`,
    headers: cookie ? { cookie } : {},
  });

/** Mint a grant and put real bytes where it says — the state a confirm is for. */
async function uploaded(cookie: string) {
  const minted = await mint(cookie);
  expect(minted.statusCode, minted.body.slice(0, 200)).toBe(201);
  const grantId = (minted.json() as { grant: { id: string } }).grant.id;
  const row = await prisma.uploadGrant.findUniqueOrThrow({ where: { id: grantId } });
  const bytes = await png();
  store.objects.set(row.storageKey, bytes);
  return { grantId, row, bytes };
}

describe("POST /admin/media/uploads/{id}/confirm — the capability redeemed", () => {
  it("🔴 answers the asset the in-process path would have made, and no storage key", async () => {
    const { grantId, row } = await uploaded(operator.cookie);

    const res = await confirm(operator.cookie, grantId);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const body = res.json() as { asset: Record<string, unknown> };
    expect(body.asset).toMatchObject({
      kind: "IMAGE",
      mimeType: "image/png",
      width: 32,
      height: 32,
    });

    // The row the grant's organisation owns — the fifth upload door (#755).
    const asset = await prisma.asset.findUniqueOrThrow({
      where: { id: body.asset.id as string },
    });
    expect(asset.organizationId).toBe(row.organizationId);
    expect(asset.storageKey).not.toBe(row.storageKey);

    // 🔴 NEITHER key may travel, and there are two of them.
    //
    // The first version of this asserted only the grant's STAGING key and was
    // blind: a sabotage that put `asset.storageKey` into the DTO *and* into the
    // response schema left it green, because after a confirm the asset lives at
    // a CONTENT-ADDRESSED key that is not the staging one. The assertion named
    // a string the leak did not contain.
    //
    // So both are named. The serialised body is the right layer to assert at —
    // the service suites check the `Asset` row and never the wire — and the
    // grant suite's own note says why the wire alone is not enough either:
    // `fast-json-stringify` strips whatever the response schema does not model,
    // so a leak in the mapper is invisible until somebody widens the schema,
    // and the two changes would be in different commits by different people.
    const serialised = JSON.stringify(body);
    expect(serialised).not.toContain(row.storageKey);
    expect(serialised).not.toContain(asset.storageKey);
    // The proxied URL is what a client gets; a raw bucket URL is not.
    expect(body.asset.url as string).not.toContain("cdn.test");
    expectNoPii(body);
  });

  it("🔴 is idempotent at the wire: 200 and the same asset, twice", async () => {
    // A client that lost the first response must not be told its upload failed,
    // and must not be able to tell the two calls apart by status — which is why
    // the second is a 200 and not a 201 or a 409.
    const { grantId } = await uploaded(operator.cookie);

    const first = await confirm(operator.cookie, grantId);
    const second = await confirm(operator.cookie, grantId);

    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    const firstId = (first.json() as { asset: { id: string } }).asset.id;
    const secondId = (second.json() as { asset: { id: string } }).asset.id;
    expect(secondId).toBe(firstId);
    expect(await prisma.asset.count()).toBe(1);
  });

  it("🔴 refuses another organisation's grant with the answer a made-up id gives", async () => {
    // The service narrows by the organisation it is handed. Only a route-level
    // scenario can show that the CONTROLLER hands it the acting one — and the
    // controller's comment says this is the one place the acting organisation
    // decides who is billed rather than who may read.
    const key = `org${uid()}`;
    const org = await prisma.organization.create({ data: { key, name: key } });
    const role = await prisma.role.create({ data: { key: `r${uid()}`, name: "R", level: 30 } });
    await prisma.roleCapability.create({ data: { roleId: role.id, capability: "media:manage" } });
    const user = await prisma.user.create({ data: { email: `x-${uid()}@x.test`, role: "ADMIN" } });
    await prisma.membership.create({
      data: { userId: user.id, organizationId: org.id, status: "ACTIVE", roleId: role.id },
    });
    await invalidateUser(user.id);
    const theirCookie = `access_token=${app.jwt.sign({ userId: user.id })}`;

    // They mint and upload in their own organisation.
    const minted = await app.inject({
      method: "POST",
      url: "/admin/media/uploads",
      headers: { cookie: theirCookie, "x-organization": key },
      payload: {
        policyKey: "default",
        originalName: "theirs.png",
        contentType: "image/png",
        sizeBytes: 4_096,
      },
    });
    expect(minted.statusCode).toBe(201);
    const theirGrantId = (minted.json() as { grant: { id: string } }).grant.id;
    const theirRow = await prisma.uploadGrant.findUniqueOrThrow({ where: { id: theirGrantId } });
    expect(theirRow.organizationId).toBe(org.id);
    store.objects.set(theirRow.storageKey, await png());

    const stolen = await confirm(operator.cookie, theirGrantId);
    const madeUp = await confirm(operator.cookie, "clh0000000000000000000000");

    expectError(stolen, 404, "NOT_FOUND");
    // Indistinguishable, which is the point: a different answer would tell one
    // tenant that another tenant's grant exists.
    expect(stolen.json()).toEqual(madeUp.json());
    // And the object is untouched — no asset, and the grant still PENDING.
    expect(await prisma.asset.count()).toBe(0);
    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: theirGrantId } })).status,
    ).toBe("PENDING");
    expect(store.objects.has(theirRow.storageKey)).toBe(true);
  });

  it("🔴 answers 410 for a grant that is no longer confirmable", async () => {
    // `PENDING` is the only confirmable state. EXPIRED, SWEPT and REJECTED are
    // gone rather than missing, and the declared 410 is the only status on this
    // route that nothing else in the suite reaches.
    const { grantId, row } = await uploaded(operator.cookie);
    await prisma.uploadGrant.update({ where: { id: grantId }, data: { status: "EXPIRED" } });

    expectError(await confirm(operator.cookie, grantId), 410);
    expect(await prisma.asset.count()).toBe(0);
    // The refusal reads the state; it does not clean up behind it.
    expect(store.objects.has(row.storageKey)).toBe(true);
  });
});
