import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A policy names where its objects live (M60 T60.9, #209).
 *
 * ## How the two halves are proven, and why they are two
 *
 * T60.9's test note asks for two policies pointing at two backends in one test,
 * because a single-backend test cannot tell "per policy" from "one global
 * backend read through the policy". That is the right demand and it is met
 * here in two pieces, for a reason worth stating rather than hiding:
 *
 * - **The resolution** — that two targets produce two DIFFERENT drivers, each
 *   addressing its own bucket, and that null still produces the default — is
 *   asserted directly against `storageForTarget`, using `publicUrl`, which is
 *   pure and needs no network.
 * - **The threading** — that an upload records the policy's target on the row,
 *   and that every later reader takes its driver from that column — is asserted
 *   against the database and the call sites.
 *
 * They are separate because this suite has no second live bucket to write to,
 * and a test that pretended otherwise would be asserting a mock. What joins
 * them is that there is exactly ONE resolution function: every path calls
 * `storageForTarget(row.storageTarget)`, so proving the function distinguishes
 * targets and proving each path passes its row's column is the whole claim.
 * `test/unit/storage-reader-targets.test.ts` is the structural half of that.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaScanQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { expectError } = await import("../helpers/contract.js");
const { storageForTarget, resetMediaStorage } = await import("../../src/lib/storage/s3-storage.js");
const { TARGET_ENV_PREFIX } = await import("../../src/lib/storage/targets.js");
const { normalizeUploadPolicy } = await import("../../src/services/media/upload-policy.js");
const { setStorageRuntime } = await import("../../src/lib/storage/s3-storage.js");
const { acceptUpload } = await import("../../src/services/media/media.service.js");
const { memoryStorage } = await import("../helpers/storage.js");
const PDF = Buffer.from(
  "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
  "latin1",
);

let app: FastifyInstance;

/** One complete target block, written straight into `process.env` for the case. */
function configureTarget(name: string, opts: { isPublic: boolean; bucket?: string }): string[] {
  const upper = name.toUpperCase();
  const values: Record<string, string> = {
    ENDPOINT: "https://eu2.example.test",
    REGION: "eu2",
    BUCKET: opts.bucket ?? `bucket-${name}`,
    ACCESS_KEY_ID: "key",
    SECRET_ACCESS_KEY: "secret",
    PUBLIC_BASE_URL: `https://cdn.example.test/${name}`,
    PUBLIC: String(opts.isPublic),
  };
  const keys: string[] = [];
  for (const [suffix, value] of Object.entries(values)) {
    const key = `${TARGET_ENV_PREFIX}${upper}_${suffix}`;
    process.env[key] = value;
    keys.push(key);
  }
  return keys;
}

let configured: string[] = [];

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  configured = [
    ...configureTarget("docs", { isPublic: false }),
    ...configureTarget("cdn", { isPublic: true }),
  ];
  // The driver cache is keyed by target name and would otherwise outlive the
  // environment that built it — a case that reconfigures `docs` would get the
  // previous case's bucket.
  resetMediaStorage();
});

afterEach(() => {
  for (const key of configured) delete process.env[key];
  configured = [];
  resetMediaStorage();
});

const admin = () => asAdmin(app, ["media:manage"]);

let keySequence = 0;
const freshKey = () => `docs_${(keySequence += 1)}_${Math.floor(Math.random() * 1e6)}`;

async function createPolicy(body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/upload-policies",
    headers: { cookie: (await admin()).cookie },
    payload: { key: freshKey(), name: "Passports", maxBytes: 5_242_880, ...body },
  });
}

describe("a policy names where its objects live (T60.9)", () => {
  it("AC 1 — two targets resolve to two drivers, each addressing its own bucket", () => {
    // The claim a single-backend test cannot make. `publicUrl` is the cheapest
    // honest witness: it is pure, it is computed from the target's OWN
    // configuration, and it is what a reader would be handed.
    const docs = storageForTarget("docs").publicUrl("media/abc.png");
    const cdn = storageForTarget("cdn").publicUrl("media/abc.png");

    expect(docs).toContain("/docs");
    expect(cdn).toContain("/cdn");
    expect(docs).not.toBe(cdn);
    // Same key, same bytes, two places — which is the entire point of the
    // column. A key is content-addressed and says nothing about location.
    expect(docs.endsWith("media/abc.png")).toBe(true);
    expect(cdn.endsWith("media/abc.png")).toBe(true);
  });

  it("AC 3 — null resolves to the default, and the same driver every time", () => {
    // Every asset and every policy that predates this task carries null. They
    // must resolve to exactly the driver they were written through, and nothing
    // moves. Identity, not equality: a second driver would be a second socket
    // pool for one bucket.
    expect(storageForTarget(null)).toBe(storageForTarget(undefined));
    expect(storageForTarget(null)).not.toBe(storageForTarget("docs"));
    // And a named target is memoised too, for the same reason.
    expect(storageForTarget("docs")).toBe(storageForTarget("docs"));
  });

  it("🔴 an unconfigured name throws rather than falling back to the default", () => {
    // The second line of defence, behind AC 2's write-time refusal. Reaching
    // here means the deployment lost a target that rows still point at.
    // Returning the default instead would put a private document in a public
    // bucket, silently — the exact failure this task exists to prevent.
    expect(() => storageForTarget("vanished")).toThrow(/No storage location named "vanished"/);
    expect(() => storageForTarget("vanished")).toThrow(/MEDIA_TARGET_VANISHED_/);
  });

  it("AC 2 — a policy naming an unconfigured target is refused at WRITE time", async () => {
    const response = await createPolicy({ storageTarget: "nowhere" });

    const envelope = expectError(response, 422, "VALIDATION_FAILED");
    // The FIELD, so a panel highlights the input rather than banner-ing the form.
    expect(envelope.details).toMatchObject({ fields: { storageTarget: expect.any(String) } });
    // Named, so the operator who made the typo can see which name is wrong.
    expect(response.body).toContain("nowhere");
    // And nothing was written: a refusal that half-created the policy would
    // leave an upload path pointing at a bucket that does not exist.
    expect(await prisma.uploadPolicy.count({ where: { storageTarget: "nowhere" } })).toBe(0);
  });

  it("AC 2 — a configured target is accepted and stored on the policy", async () => {
    const response = await createPolicy({ storageTarget: "docs" });

    expect(response.statusCode).toBe(201);
    expect(response.json().policy.storageTarget).toBe("docs");
    const row = await prisma.uploadPolicy.findFirstOrThrow({ where: { storageTarget: "docs" } });
    expect(row.storageTarget).toBe("docs");
  });

  it("an absent or empty target means the default, and is not a refusal", async () => {
    // A form whose "default" option submits an empty string is saying default.
    // Answering that with a validation error about a target named "" helps
    // nobody, and it is the shape a dashboard produces by accident.
    const absent = await createPolicy({});
    expect(absent.statusCode).toBe(201);
    expect(absent.json().policy.storageTarget).toBeNull();

    const empty = await createPolicy({ storageTarget: "" });
    expect(empty.statusCode).toBe(201);
    expect(empty.json().policy.storageTarget).toBeNull();
  });

  it("🔒 AC 4 — a private policy is refused a publicly readable bucket, naming it", async () => {
    // The leak that looks like a setting. `cdn` declares itself public, so an
    // object in it is readable by anyone holding the URL — which is precisely
    // what `isPrivate` promises will not happen.
    const response = await createPolicy({ storageTarget: "cdn", isPrivate: true });

    const envelope = expectError(response, 422, "VALIDATION_FAILED");
    expect(envelope.details).toMatchObject({ fields: { storageTarget: expect.any(String) } });
    expect(response.body).toContain("cdn");
    // A private policy on a target declared PRIVATE is fine — the refusal is
    // about the bucket, not about the combination of the two fields existing.
    const allowed = await createPolicy({ storageTarget: "docs", isPrivate: true });
    expect(allowed.statusCode).toBe(201);
  });

  it("🔒 AC 4 — the refusal holds from EITHER half of a patch", async () => {
    // The half a request-only validator misses. Each of these arrives as one
    // field, and the other half is already in the database.
    const priv = await createPolicy({ isPrivate: true });
    expect(priv.statusCode).toBe(201);
    const pointed = await app.inject({
      method: "PATCH",
      url: `/admin/upload-policies/${priv.json().policy.id}`,
      headers: { cookie: (await admin()).cookie },
      payload: { storageTarget: "cdn" },
    });
    expect(pointed.statusCode).toBe(422);

    const onCdn = await createPolicy({ storageTarget: "cdn" });
    expect(onCdn.statusCode).toBe(201);
    const madePrivate = await app.inject({
      method: "PATCH",
      url: `/admin/upload-policies/${onCdn.json().policy.id}`,
      headers: { cookie: (await admin()).cookie },
      payload: { isPrivate: true },
    });
    expect(madePrivate.statusCode).toBe(422);
  });

  it("the pair is checked by the normaliser itself, from either side", () => {
    // The same claim one layer down, because the two-sided check is the part a
    // future refactor is most likely to simplify away.
    expect(() =>
      normalizeUploadPolicy({ storageTarget: "cdn", maxBytes: 1, isPrivate: true }),
    ).toThrow();
    expect(() =>
      normalizeUploadPolicy(
        { isPrivate: true },
        {
          minFiles: 0,
          maxFiles: 1,
          minBytes: 0,
          maxBytes: 1,
          isPrivate: false,
          storageTarget: "cdn",
        },
      ),
    ).toThrow();
    // Neither half alone is a refusal.
    expect(() => normalizeUploadPolicy({ storageTarget: "cdn", maxBytes: 1 })).not.toThrow();
  });
});

describe("the default bucket is guarded too, and a row names a real location (#158)", () => {
  afterEach(() => {
    delete process.env.S3_PUBLIC;
  });

  it("🔒 a private policy with NO target is refused when the default bucket is public", async () => {
    // Finding 4 of the storage audit: the check used to run only when a target
    // was named, so a private policy on a public-read default bucket passed.
    process.env.S3_PUBLIC = "true";
    const response = await createPolicy({ isPrivate: true });
    const envelope = expectError(response, 422, "VALIDATION_FAILED");
    expect(envelope.details).toMatchObject({ fields: { storageTarget: expect.any(String) } });
    expect(response.body).toMatch(/s3/);
    // Naming a private place is the way out.
    expect((await createPolicy({ isPrivate: true, storageTarget: "docs" })).statusCode).toBe(201);
    // And without the declaration nothing changes for anybody.
    delete process.env.S3_PUBLIC;
    expect((await createPolicy({ isPrivate: true })).statusCode).toBe(201);
  });

  it("🔒 an upload under a private policy is refused when its location became public since", async () => {
    // The second line: the policy was accepted while the bucket was private,
    // then the bucket was declared public. Nothing private may land there.
    const storage = memoryStorage();
    process.env.S3_PUBLIC = "true";
    await expect(
      acceptUpload(
        {
          organizationId: "org_root",
          body: PDF,
          contentType: "application/pdf",
          originalName: "passport.pdf",
          policyKey: "form_file",
        },
        storage,
      ),
    ).rejects.toMatchObject({ messageKey: "media.private_on_public_location" });
    expect(storage.objects.size).toBe(0);
  });

  it("🔴 an accepted upload records the concrete location, never null", async () => {
    setStorageRuntime({ activeLocation: "s3" });
    // Bytes of this case alone (#178). A fixed file dedupes onto any row with its checksum, and
    // a row that records no location (left by a run sharing the database) answered for this
    // upload: the assertion then read a row this call never wrote.
    const body = Buffer.concat([PDF, Buffer.from(`% ${crypto.randomUUID()}\n`)]);
    const asset = await acceptUpload(
      {
        organizationId: "org_root",
        body,
        contentType: "application/pdf",
        originalName: "brochure.pdf",
      },
      memoryStorage(),
    );
    expect(asset.storageTarget).toBe("s3");
    const row = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(row.storageTarget).toBe("s3");
  });

  it("a policy may name a built-in location: private files on the disk, public ones in a bucket", async () => {
    const response = await createPolicy({ isPrivate: true, storageTarget: "local" });
    expect(response.statusCode).toBe(201);
    expect(response.json().policy.storageTarget).toBe("local");
  });
});
