import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

// The storage driver, faked at the boundary the milestone drew in T60.1. What
// a REAL provider does with these conditions is not asserted here and cannot
// be: it is measured in `test/integration/media-direct-upload-live.test.ts`
// against Contabo, because a fake that honours a condition proves only that the
// fake honours it. What this file asserts is everything on OUR side of that
// line — who may mint, what the conditions are built from, and what is
// recorded.
const grants = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // The one fake, handed back by BOTH accessors (M60 T60.9). Since targets
  // landed, a grant is minted through `storageForTarget(policy.storageTarget)`,
  // and `storageForTarget(null)` calls the module's own `getMediaStorage`
  // binding — which a module mock does not intercept, because the call never
  // leaves the module. Overriding only `getMediaStorage` therefore stubs
  // nothing here, silently, and the route reaches the real driver.
  const fake = {
    // Deliberately EMPTY storage: nothing was ever posted to a grant minted
    // here, so `headObject` answers null and confirm refuses. The behaviour of
    // a confirm that finds an object belongs to the integration suite, which
    // can put real bytes somewhere; giving this fake a plausible object would
    // let route-level cases drift into asserting pipeline behaviour against a
    // fixture that never resembles one.
    headObject: () => Promise.resolve(null),
    getObject: () => Promise.reject(new Error("nothing was uploaded in this suite")),
    delete: () => Promise.resolve(),
    createUploadGrant: (input: Record<string, unknown>) => {
      grants.calls.push(input);
      return Promise.resolve({
        url: "https://storage.test/bucket",
        fields: { key: input.key as string, Policy: "cG9saWN5", "X-Amz-Signature": "sig" },
        key: input.key as string,
        expiresAt: new Date(Date.now() + (input.expiresInSeconds as number) * 1000),
      });
    },
  };
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * `POST /admin/media/uploads` — minting the right to write an object (M60
 * T60.3, #202).
 *
 * The security boundary of the milestone. Everything after this endpoint
 * verifies what happened; this is where the capability is created.
 *
 * Scenario-first:
 *   G1. 🔒 the gate: a guest, a customer, and an operator without `media.create`.
 *   G2. 🔒 the key is OURS — derived server-side under the policy's prefix, and
 *       there is no request property through which a caller could suggest one.
 *   G3. the conditions handed to storage are the POLICY's, per kind.
 *   G4. a file the policy would refuse is refused BEFORE a grant is minted, with
 *       the message key the real upload gives (AC 7).
 *   G5. 🔒 an unknown policy and a caller without permission are indistinguishable
 *       to the caller (AC 4).
 *   G6. 🔒 the quota refuses with its OWN code, and the row count is what it is
 *       counted from (AC 5).
 *   G7. two requests mint two keys; no key is ever reused (AC 8).
 *   G8. 🔒 the response carries no storage key and no credential (AC 6).
 */

describe("POST /admin/media/uploads", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    grants.calls = [];
    vi.clearAllMocks();
  });

  const body = (overrides: Record<string, unknown> = {}) => ({
    policyKey: "default",
    originalName: "hero.png",
    contentType: "image/png",
    sizeBytes: 4_096,
    ...overrides,
  });

  /**
   * Write the allowance as a real Setting row.
   *
   * `upsert`, not `update`: the suite does not run the settings seed, so the row
   * does not exist and an `updateMany` would silently match nothing — leaving
   * the shipped default of 200 in force and the quota case passing for the
   * reason that it never ran. It did exactly that on the first attempt.
   */
  const setQuota = (value: number) =>
    prisma.setting.upsert({
      where: { key: "upload_grant_daily_limit_per_actor" },
      update: { value },
      create: {
        key: "upload_grant_daily_limit_per_actor",
        group: "media",
        label: "Direct-upload grants one operator may be issued per day",
        type: "NUMBER",
        value,
        isPublic: false,
      },
    });

  const post = (cookie: string | undefined, payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/admin/media/uploads",
      headers: cookie ? { cookie } : {},
      payload: payload as Record<string, unknown>,
    });

  // ---------------------------------------------------------------------------
  // G1 🔒 the gate
  // ---------------------------------------------------------------------------

  it("G1: refuses a guest and a customer", async () => {
    expect((await post(undefined, body())).statusCode).toBe(401);
    const user = await asUser(app);
    expect((await post(user.cookie, body())).statusCode).toBe(403);
  });

  it("G1: refuses an operator without `media:manage`, and mints nothing", async () => {
    const operator = await asAdminWithout(app, "media:manage");
    expectError(await post(operator.cookie, body()), 403);
    // Asserted on STORAGE and on the table, not only on the status: a refusal
    // that had already minted would be a capability handed to somebody the
    // gate rejected.
    expect(grants.calls).toHaveLength(0);
    expect(await prisma.uploadGrant.count()).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // G2 🔒 the key is ours
  // ---------------------------------------------------------------------------

  it("G2: derives the key server-side, under the policy's prefix", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    const response = await post(admin.cookie, body());

    expect(response.statusCode).toBe(201);
    const row = await prisma.uploadGrant.findFirstOrThrow();
    expect(row.storageKey).toMatch(/^uploads\/staging\/default\/[0-9a-f]{32}\.png$/);
    // NOT under `media/`, which is content-addressed: the checksum does not
    // exist yet, and an object placed there before anybody has seen its bytes
    // would break the one property that makes that prefix meaningful.
    expect(row.storageKey.startsWith("media/")).toBe(false);
  });

  it("G2 🔒: a caller cannot suggest a key — the request schema has no property for one", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    // 400 from `additionalProperties: false`, which is the point: the defence
    // is that there is nowhere to put it, not that something strips it.
    const response = await post(admin.cookie, { ...body(), key: "media/anything-i-like.png" });
    expect(response.statusCode).toBe(400);
    expect(await prisma.uploadGrant.count()).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // G3 the conditions are the policy's
  // ---------------------------------------------------------------------------

  it("G3: hands storage the policy's own range and the declared type", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    await post(admin.cookie, body());

    expect(grants.calls).toHaveLength(1);
    const call = grants.calls[0]!;
    expect(call.minBytes).toBe(policy.minBytes);
    // The IMAGE ceiling, not the outer one: a policy with a per-kind cap must
    // hand storage that cap, or the condition is looser than the rule it is
    // supposed to be enforcing.
    expect(call.maxBytes).toBeLessThanOrEqual(policy.maxBytes);
    expect(call.contentTypePrefix).toBe("image/png");
    expect(call.expiresInSeconds).toBeGreaterThan(0);
  });

  // ---------------------------------------------------------------------------
  // G4 refused before the mint (AC 7)
  // ---------------------------------------------------------------------------

  it("G4: a declared size above the policy's cap is refused BEFORE anything is minted", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    const response = await post(admin.cookie, body({ sizeBytes: 900 * 1024 * 1024 }));

    expect(response.statusCode).toBe(422);
    // Storage was never asked. A grant the provider would certainly refuse is a
    // wasted round trip dressed up as a success, and the caller would learn the
    // refusal only after uploading.
    expect(grants.calls).toHaveLength(0);
    expect(await prisma.uploadGrant.count()).toBe(0);
  });

  it("G4: a type the policy does not allow is refused before the mint", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    const response = await post(
      admin.cookie,
      body({ contentType: "application/x-msdownload", originalName: "setup.exe" }),
    );
    expect(response.statusCode).toBe(422);
    expect(grants.calls).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------
  // G5 🔒 an unknown policy tells a caller nothing
  // ---------------------------------------------------------------------------

  it("G5 🔒: an unknown policy is 404, the same shape a real one gives an unpermitted caller", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    expectError(await post(admin.cookie, body({ policyKey: "no-such-policy" })), 404);

    // And the other direction: a caller who may not upload gets 403 for a
    // policy that DOES exist, so neither answer reveals the other's fact.
    const operator = await asAdminWithout(app, "media:manage");
    expectError(await post(operator.cookie, body()), 403);
  });

  // ---------------------------------------------------------------------------
  // G6 🔒 the quota (AC 5)
  // ---------------------------------------------------------------------------

  it("G6 🔒: refuses with UPLOAD_QUOTA_EXCEEDED once the actor's allowance is spent", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    await setQuota(2);

    expect((await post(admin.cookie, body())).statusCode).toBe(201);
    expect((await post(admin.cookie, body())).statusCode).toBe(201);
    const refused = await post(admin.cookie, body());

    expect(refused.statusCode).toBe(429);
    // Its OWN code, not the limiter's: "you are going too fast" and "your
    // allowance is spent" have different remedies, and a client backing off on
    // this one would retry until the window moved.
    expect(refused.json().error.code).toBe("UPLOAD_QUOTA_EXCEEDED");
    // Counted from the ROWS: exactly two, so the refusal is not merely a
    // counter that drifted.
    expect(await prisma.uploadGrant.count()).toBe(2);
    expect(grants.calls).toHaveLength(2);
  });

  it("G6: a grant older than the window does not count against the allowance", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    await setQuota(1);
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    await prisma.uploadGrant.create({
      data: {
        organizationId: (await prisma.organization.findFirstOrThrow()).id,
        uploadPolicyId: policy.id,
        requestedById: admin.id,
        storageKey: "uploads/staging/default/aged.png",
        originalName: "aged.png",
        declaredMimeType: "image/png",
        declaredSizeBytes: 100,
        expiresAt: new Date(),
        createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
      },
    });

    // The window MOVES. A ceiling counted from all time would refuse this, and
    // an instance would silently stop accepting uploads after its first busy
    // month.
    expect((await post(admin.cookie, body())).statusCode).toBe(201);
  });

  // ---------------------------------------------------------------------------
  // G7 / G8
  // ---------------------------------------------------------------------------

  it("G7: two requests mint two distinct keys", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    await post(admin.cookie, body());
    await post(admin.cookie, body());

    const keys = (await prisma.uploadGrant.findMany()).map((row) => row.storageKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("G8 🔒: the response carries the grant, and never the storage key", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    const response = await post(admin.cookie, body());
    const row = await prisma.uploadGrant.findFirstOrThrow();

    const payload = response.json();
    expect(payload.grant.id).toBe(row.id);
    expect(payload.grant.url).toBe("https://storage.test/bucket");
    expect(payload.grant.expiresAt).toBe(row.expiresAt.toISOString());

    // The KEY is in the signed fields — it has to be, storage needs it — and
    // nowhere else. `grant.fields.key` is the one occurrence; a second would
    // mean the response had grown a way to address the object outside the
    // signature that bounds it.
    const occurrences = response.body.split(row.storageKey).length - 1;
    expect(occurrences).toBe(1);
    expect(payload.grant.fields.key).toBe(row.storageKey);
  });

  // ---------------------------------------------------------------------------
  // G9 — the confirm verb, at the route (M60 T60.4). Its behaviour is asserted
  // in `test/integration/upload-confirm.test.ts`, which can put real bytes in
  // storage; what is asserted HERE is the wiring the service cannot see — that
  // the route exists at the path the client is told, carries the same
  // permission as the mint, and answers a stranger's grant the way it answers a
  // made-up one.
  // ---------------------------------------------------------------------------

  const confirm = (cookie: string | undefined, id: string) =>
    app.inject({
      method: "POST",
      url: `/admin/media/uploads/${id}/confirm`,
      headers: cookie ? { cookie } : {},
    });

  it("G9: the confirm route is mounted, guarded, and needs the same permission as the mint", async () => {
    expect((await confirm(undefined, "whatever")).statusCode).toBe(401);
    const user = await asUser(app);
    expect((await confirm(user.cookie, "whatever")).statusCode).toBe(403);
    const operator = await asAdminWithout(app, "media:manage");
    expectError(await confirm(operator.cookie, "whatever"), 403);
  });

  it("G9 🔒: an unknown grant id is 404 — the same answer another tenant's grant gets", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    // 404 rather than 400: whether a grant id is well-formed is not something
    // the caller should be able to learn separately from whether it is theirs.
    expectError(await confirm(admin.cookie, "clh0000000000000000000000"), 404);
  });

  it("G9: a grant nobody uploaded to is refused, and the grant stays PENDING", async () => {
    const admin = await asAdmin(app, ["media:manage"]);
    await post(admin.cookie, body());
    const row = await prisma.uploadGrant.findFirstOrThrow();

    const response = await confirm(admin.cookie, row.id);

    // 409: the grant is valid and the caller may use it — there is simply
    // nothing there yet. Distinct from the 404 above, which is about the grant.
    expect(response.statusCode).toBe(409);
    expect((await prisma.uploadGrant.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      "PENDING",
    );
    expect(await prisma.asset.count()).toBe(0);
  });

  it("G8 🔒: the DTO itself carries no storage key — not only the serialised body", async () => {
    // Written after a sabotage that PASSED. Adding `storageKey` to the DTO did
    // not fail the assertion above, because `fast-json-stringify` strips any
    // property the response schema does not model — so the wire was clean while
    // the object behind it was not.
    //
    // That is a real defence and it is also a fragile one: it holds only while
    // nobody widens the response schema, and the widening and the leak would be
    // in different commits by different people. So the claim is asserted at the
    // layer that makes it, over the object the service returns.
    const admin = await asAdmin(app, ["media:manage"]);
    await post(admin.cookie, body());
    const row = await prisma.uploadGrant.findFirstOrThrow();

    const { issueUploadGrant, toGrantDto } =
      await import("../../../src/services/media/upload-grant.service.js");
    const { getMediaStorage } = await import("../../../src/lib/storage/s3-storage.js");
    const issued = await issueUploadGrant(
      { id: admin.id, organizationId: row.organizationId },
      { policyKey: "default", originalName: "b.png", contentType: "image/png", sizeBytes: 2_048 },
      getMediaStorage(),
    );

    const dto = toGrantDto(issued);
    expect(Object.keys(dto.grant).sort()).toEqual(["expiresAt", "fields", "id", "url"]);
    // `fields` legitimately carries the key; nothing else may.
    const { fields, ...rest } = dto.grant;
    expect(fields.key).toBe(issued.row.storageKey);
    expect(JSON.stringify(rest)).not.toContain(issued.row.storageKey);
  });
});
