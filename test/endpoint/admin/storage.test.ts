import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";
import { memoryStorage } from "../../helpers/storage.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

/** One in-memory store per location name, so a test can see what reached which. */
const stores = vi.hoisted(() => ({
  byName: new Map<string, unknown>(),
  failPut: new Set<string>(),
}));
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/lib/storage/s3-storage.js")>();
  const of = (name: string | null) => {
    const key = name || real.envBaseLocation();
    if (!stores.byName.has(key)) stores.byName.set(key, memoryStorage(key));
    const store = stores.byName.get(key) as MediaStorage;
    if (!stores.failPut.has(key)) return store;
    return {
      ...store,
      put: () =>
        Promise.reject(
          Object.assign(new Error("Access Denied"), {
            name: "AccessDenied",
            $metadata: { httpStatusCode: 403 },
          }),
        ),
    };
  };
  return { ...real, storageForTarget: of, rawStorageFor: (name: string) => of(name) };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asOperatorIn } =
  await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { storageRuntime, resetMediaStorage } =
  await import("../../../src/lib/storage/s3-storage.js");
const { seedStorageConfig } =
  await import("../../../src/repositories/storage/storage-config.repository.js");

/**
 * The panel's storage surface (#158, decisions A, F, G).
 *
 *   S1. 🔒 refused without `storage:*`, and to a company's operator who has it.
 *   S2. a location is created; the credential is sealed, never returned, and
 *       only its fingerprint reaches the audit log; every process's runtime
 *       knows it.
 *   S3. 🔴 a name objects live at keeps its bucket: configuring `s3` in the panel
 *       with another bucket is refused, with the same bucket it is accepted.
 *   S4. 🔴 a change of bucket of a location holding objects is refused; a stale
 *       revision is a 409; a credential moves as a pair.
 *   S5. 🔴 a location holding private files cannot be declared public.
 *   S6. removal is refused while in use or holding objects, and works otherwise.
 *   S7. the connection test says which step failed, and is audited.
 *   S8. 🔴 the private location refuses a public one; set, it changes where the
 *       runtime sends private files.
 *   S9. the status read counts objects per location and reports reachability.
 */

const BASE = "/admin/storage";
const body = {
  name: "archive",
  endpoint: "https://objects.example.net",
  region: "eu-1",
  bucket: "archive-bucket",
  accessKeyId: "AKIA-EXAMPLE-ID",
  secretAccessKey: "SECRET-VALUE-123",
};

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.unstubAllEnvs();
  resetMediaStorage();
  stores.byName.clear();
  stores.failPut.clear();
  await seedStorageConfig("local");
});

const send = (
  cookie: string,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  payload?: object,
) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

async function anAsset(storageTarget: string, isPrivate = false) {
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey: `media/${Math.random()}.png`,
      mimeType: "image/png",
      sizeBytes: 4,
      originalName: "a.png",
      checksum: `sum-${Math.random()}`,
      storageTarget,
      isPrivate,
    },
  });
}

describe("GET /admin/storage/status — S1, who may", () => {
  it("🔒 refuses an operator without the storage capabilities", async () => {
    const operator = await asAdminWithout(app, "storage:status");
    expectError(await send(operator.cookie, "GET", `${BASE}/status`), 403);
    const reader = await asAdminWithCapability(app, ["storage:status"]);
    expect((await send(reader.cookie, "GET", `${BASE}/status`)).statusCode).toBe(200);
    expectError(await send(reader.cookie, "POST", `${BASE}/locations`, body), 403);
  });

  it("🔒 refuses a company's operator who holds them: storage is the instance's", async () => {
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const operator = await asOperatorIn(app, company, ["storage:status", "storage:configure"]);
    for (const [method, url, payload] of [
      ["GET", `${BASE}/status`],
      ["GET", `${BASE}/locations`],
      ["POST", `${BASE}/locations`, body],
      ["POST", `${BASE}/locations/local/test`],
      ["PUT", `${BASE}/private-location`, { location: null }],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { ...operator.headers, cookie: operator.cookie },
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().error.key).toBe("storage.instance_only");
    }
  });
});

describe("GET /admin/storage/locations — S1, no credential", () => {
  it("🔒 answers 401 on every storage route without a session", async () => {
    for (const [method, url] of [
      ["GET", `${BASE}/status`],
      ["GET", `${BASE}/locations`],
      ["POST", `${BASE}/locations`],
      ["PATCH", `${BASE}/locations/archive`],
      ["DELETE", `${BASE}/locations/archive`],
      ["POST", `${BASE}/locations/archive/test`],
      ["PUT", `${BASE}/private-location`],
    ] as const) {
      const res = await app.inject({ method, url, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe("POST /admin/storage/locations — S2, a location is configured", () => {
  it("seals the credential, never returns it, audits a fingerprint, and reaches the runtime", async () => {
    const admin = await asAdmin(app);
    const res = await send(admin.cookie, "POST", `${BASE}/locations`, body);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.body).not.toContain(body.secretAccessKey);
    expect(res.body).not.toContain(body.accessKeyId);
    const { location } = res.json();
    expect(location).toMatchObject({ name: "archive", credentialsSet: true, revision: 1 });

    const row = await prisma.storageLocation.findUniqueOrThrow({ where: { name: "archive" } });
    expect(row.credentialsSealed).not.toContain(body.secretAccessKey);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "storage_location.created" },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain(body.secretAccessKey);
    expect(JSON.stringify(audit.metadata)).not.toContain(body.accessKeyId);
    expect(audit.metadata).toMatchObject({
      credentialsFingerprint: location.credentialsFingerprint,
    });

    expect(storageRuntime().panelLocations.get("archive")?.config.bucket).toBe("archive-bucket");
    const list = await send(admin.cookie, "GET", `${BASE}/locations`);
    expect(list.body).not.toContain(body.secretAccessKey);
    expect(list.json().locations.map((l: { name: string }) => l.name)).toEqual(["archive"]);
  });

  it("🔴 a new location is private unless declared public (#178, decision 4)", async () => {
    const admin = await asAdmin(app);
    const res = await send(admin.cookie, "POST", `${BASE}/locations`, body);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().location.isPublicBucket).toBe(false);
    const row = await prisma.storageLocation.findUniqueOrThrow({ where: { name: "archive" } });
    expect(row.isPublicBucket).toBe(false);
    expect(storageRuntime().panelLocations.get("archive")?.isPublicBucket).toBe(false);

    const declared = await send(admin.cookie, "POST", `${BASE}/locations`, {
      ...body,
      name: "cdn",
      isPublicBucket: true,
    });
    expect(declared.statusCode, declared.body).toBe(201);
    expect(declared.json().location.isPublicBucket).toBe(true);
  });

  it("refuses `local`, a malformed name, a duplicate and an endpoint that is not a store", async () => {
    const admin = await asAdmin(app);
    expectError(
      await send(admin.cookie, "POST", `${BASE}/locations`, { ...body, name: "local" }),
      400,
    );
    expectError(
      await send(admin.cookie, "POST", `${BASE}/locations`, { ...body, name: "Bad-Name" }),
      400,
    );
    expect((await send(admin.cookie, "POST", `${BASE}/locations`, body)).statusCode).toBe(201);
    expectError(await send(admin.cookie, "POST", `${BASE}/locations`, body), 409);
    for (const endpoint of [
      "ftp://objects.example.net",
      "https://user:pw@objects.example.net",
      "http://169.254.169.254",
    ]) {
      const res = await send(admin.cookie, "POST", `${BASE}/locations`, {
        ...body,
        name: "other",
        endpoint,
      });
      expect(res.statusCode, endpoint).toBe(400);
      expect(res.json().error.key).toBe("storage.endpoint_invalid");
    }
    // A URL a browser follows (#939): the public prefix and the upload URL.
    // A space is percent-encoded by `new URL`, so only the shared link
    // validator, reading what was typed, refuses it.
    for (const field of ["publicBaseUrl", "uploadUrl"]) {
      for (const value of [
        "javascript:alert(1)",
        "https://cdn.example.net/?next=x",
        "https://cdn.example.net/my media",
      ]) {
        const res = await send(admin.cookie, "POST", `${BASE}/locations`, {
          ...body,
          name: "other",
          [field]: value,
        });
        expect(res.statusCode, `${field} ${value}`).toBe(400);
        expect(res.json().error.key).toBe("storage.endpoint_invalid");
      }
    }
    // And a valid one is kept as typed: its path, no slash added.
    const kept = await send(admin.cookie, "POST", `${BASE}/locations`, {
      ...body,
      name: "cdn",
      publicBaseUrl: "https://cdn.example.net/media",
      uploadUrl: "https://upload.example.net",
    });
    expect(kept.statusCode, kept.body).toBe(201);
    expect(kept.json().location).toMatchObject({
      publicBaseUrl: "https://cdn.example.net/media",
      uploadUrl: "https://upload.example.net",
    });
  });
});

describe("PATCH /admin/storage/locations/{name} — S3/S4, a location that holds objects keeps its bucket", () => {
  it("🔴 configures `s3` in the panel only with the environment's endpoint and bucket", async () => {
    vi.stubEnv("S3_ENDPOINT", "https://env.example.net");
    vi.stubEnv("S3_BUCKET", "env-bucket");
    await anAsset("s3");
    const admin = await asAdmin(app);
    const elsewhere = await send(admin.cookie, "POST", `${BASE}/locations`, {
      ...body,
      name: "s3",
    });
    expect(elsewhere.statusCode).toBe(409);
    expect(elsewhere.json().error.key).toBe("storage.location_holds_objects");
    const same = await send(admin.cookie, "POST", `${BASE}/locations`, {
      ...body,
      name: "s3",
      endpoint: "https://env.example.net",
      bucket: "env-bucket",
    });
    expect(same.statusCode, same.body).toBe(201);
  });

  it("🔴 refuses a new bucket for a location holding objects; a stale revision is a 409", async () => {
    const admin = await asAdmin(app);
    await send(admin.cookie, "POST", `${BASE}/locations`, body);
    const url = `${BASE}/locations/archive`;
    expect(
      (await send(admin.cookie, "PATCH", url, { revision: 1, region: "eu-2" })).json().location
        .revision,
    ).toBe(2);
    const stale = await send(admin.cookie, "PATCH", url, { revision: 1, region: "eu-3" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.key).toBe("common.changed_since_read");

    await anAsset("archive");
    const moved = await send(admin.cookie, "PATCH", url, { revision: 2, bucket: "other" });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error.key).toBe("storage.location_holds_objects");

    const half = await send(admin.cookie, "PATCH", url, { revision: 2, accessKeyId: "NEW" });
    expect(half.statusCode).toBe(400);
    expect(half.json().error.key).toBe("storage.credentials_pair");
    const rotated = await send(admin.cookie, "PATCH", url, {
      revision: 2,
      accessKeyId: "NEW",
      secretAccessKey: "NEW-SECRET",
    });
    expect(rotated.statusCode).toBe(200);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "storage_location.updated" },
      orderBy: { createdAt: "desc" },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain("NEW-SECRET");
  });

  it("validates a browser URL on a change too, and answers 404 for an unknown name", async () => {
    const admin = await asAdmin(app);
    await send(admin.cookie, "POST", `${BASE}/locations`, body);
    const url = `${BASE}/locations/archive`;
    const bad = await send(admin.cookie, "PATCH", url, {
      revision: 1,
      uploadUrl: "https://up.example.net/a b",
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.key).toBe("storage.endpoint_invalid");
    const good = await send(admin.cookie, "PATCH", url, {
      revision: 1,
      publicBaseUrl: "https://cdn.example.net/files",
    });
    expect(good.statusCode, good.body).toBe(200);
    expect(good.json().location.publicBaseUrl).toBe("https://cdn.example.net/files");

    const unknown = await send(admin.cookie, "PATCH", `${BASE}/locations/nowhere`, {
      revision: 1,
      region: "x",
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.key).toBe("storage.location_not_found");
  });
});

describe("PATCH /admin/storage/locations/{name} — S5, a public location never holds private files", () => {
  it("🔴 refuses declaring public a location that holds a private file", async () => {
    const admin = await asAdmin(app);
    await send(admin.cookie, "POST", `${BASE}/locations`, body);
    await anAsset("archive", true);
    const res = await send(admin.cookie, "PATCH", `${BASE}/locations/archive`, {
      revision: 1,
      isPublicBucket: true,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("storage.location_receives_private_files");
  });

  it("🔴 refuses it while an export or another private object is there, or it is the mirror", async () => {
    const admin = await asAdmin(app);
    await send(admin.cookie, "POST", `${BASE}/locations`, body);
    const publish = () =>
      send(admin.cookie, "PATCH", `${BASE}/locations/archive`, {
        revision: 1,
        isPublicBucket: true,
      });
    const job = await prisma.transferJob.create({
      data: {
        direction: "EXPORT",
        format: "CSV",
        definitionKey: "people.customers",
        requestedById: admin.id,
        organizationId: "org_root",
        storageTarget: "archive",
        objectKey: "exports/a.csv",
      },
    });
    expect(expectError(await publish(), 409).key).toBe("storage.location_receives_private_files");

    // The file gone, the row is only a record.
    await prisma.transferJob.update({ where: { id: job.id }, data: { objectKey: null } });
    await prisma.storageConfig.upsert({
      where: { id: "instance" },
      create: { activeLocation: "local", privateLocation: "local", mirrorLocation: "archive" },
      update: { mirrorLocation: "archive" },
    });
    expect(expectError(await publish(), 409).key).toBe("storage.location_receives_private_files");
    await prisma.storageConfig.updateMany({ data: { mirrorLocation: null } });
    expect((await publish()).statusCode).toBe(200);
  });
});

describe("DELETE /admin/storage/locations/{name} — S6, removal", () => {
  it("🔴 one that was the mirror keeps copies: refused until they are given up, then audited", async () => {
    const admin = await asAdmin(app);
    await send(admin.cookie, "POST", `${BASE}/locations`, body);
    await prisma.storageConfig.updateMany({ data: { formerMirrors: ["archive", "older"] } });
    await prisma.storageWrite.create({ data: { location: "archive", key: "media/owed" } });

    const refused = await send(admin.cookie, "DELETE", `${BASE}/locations/archive`);
    expect(expectError(refused, 409).key).toBe("storage.location_keeps_copies");
    expect(await prisma.storageLocation.count({ where: { name: "archive" } })).toBe(1);

    const gone = await send(admin.cookie, "DELETE", `${BASE}/locations/archive?forgetCopies=true`);
    expect(gone.statusCode, gone.body).toBe(204);
    expect(await prisma.storageLocation.count({ where: { name: "archive" } })).toBe(0);
    const status = (await send(admin.cookie, "GET", `${BASE}/status`)).json();
    expect(status.formerMirrors).toEqual(["older"]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "storage_location.deleted" },
    });
    expect(audit.metadata).toMatchObject({ forgotCopies: true, owedRemovals: 1 });
  });

  it("is refused while a rule points at it or an object lives there, and works after", async () => {
    const admin = await asAdmin(app);
    await send(admin.cookie, "POST", `${BASE}/locations`, body);
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    await prisma.uploadPolicy.update({
      where: { id: policy.id },
      data: { storageTarget: "archive" },
    });
    const inUse = await send(admin.cookie, "DELETE", `${BASE}/locations/archive`);
    expect(inUse.statusCode).toBe(409);
    expect(inUse.json().error.key).toBe("storage.location_in_use");
    // What it is used as, in words, and as keys in `details` (#358).
    expect(inUse.json().error.message).toBe(
      '"archive" is still the target of an upload policy. Choose another location for that first.',
    );
    expect(inUse.json().error.details).toEqual({ by: ["upload_policies"] });
    await prisma.storageConfig.updateMany({
      data: { privateLocation: "archive", mirrorLocation: "archive" },
    });
    const several = await send(admin.cookie, "DELETE", `${BASE}/locations/archive`);
    expect(several.json().error.message).toContain(
      "where private files are stored, the mirror, and the target of an upload policy",
    );
    await prisma.storageConfig.updateMany({
      data: { privateLocation: null, mirrorLocation: null },
    });
    await prisma.uploadPolicy.update({ where: { id: policy.id }, data: { storageTarget: null } });

    const asset = await anAsset("archive");
    expect((await send(admin.cookie, "DELETE", `${BASE}/locations/archive`)).statusCode).toBe(409);
    await prisma.asset.delete({ where: { id: asset.id } });

    expect((await send(admin.cookie, "DELETE", `${BASE}/locations/archive`)).statusCode).toBe(204);
    expect(storageRuntime().panelLocations.has("archive")).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "storage_location.deleted" } })).toBe(1);
    const gone = await send(admin.cookie, "DELETE", `${BASE}/locations/archive`);
    expect(gone.statusCode).toBe(404);
    expect(gone.json().error.key).toBe("storage.location_not_found");
  });
});

describe("DELETE and PATCH /admin/storage/locations/{name} — a move that names it (#339)", () => {
  const row = (over: object) =>
    prisma.storageMigration.create({
      data: { source: "local", target: "archive", status: "RUNNING", ...over },
    });

  it.each([
    ["its target, queued", { status: "QUEUED" }],
    ["its target, running", {}],
    ["its source, running", { source: "archive", target: "local" }],
    [
      "its source, being cleared",
      {
        source: "archive",
        target: "local",
        status: "COMPLETED",
        sourceDeleteRequestedAt: new Date(),
      },
    ],
  ] as const)(
    "🔴 is refused while the location is %s; the rest may still change",
    async (_, over) => {
      const admin = await asAdmin(app);
      await send(admin.cookie, "POST", `${BASE}/locations`, body);
      const move = await row(over);
      const patch = (payload: object) =>
        send(admin.cookie, "PATCH", `${BASE}/locations/archive`, { revision: 1, ...payload });
      for (const refused of [
        await send(admin.cookie, "DELETE", `${BASE}/locations/archive`),
        await patch({ bucket: "elsewhere" }),
        await patch({ endpoint: "https://elsewhere.example.net" }),
        await patch({ isPublicBucket: true }),
      ]) {
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json().error.key).toBe("storage.location_in_migration");
        expect(refused.json().error.message).toContain("Wait for it to end");
      }
      expect((await patch({ region: "eu-9" })).statusCode).toBe(200);

      // Over: nothing holds it any more.
      await prisma.storageMigration.update({
        where: { id: move.id },
        data: { status: "COMPLETED", sourceDeletedAt: new Date() },
      });
      expect((await send(admin.cookie, "DELETE", `${BASE}/locations/archive`)).statusCode).toBe(
        204,
      );
    },
  );
});

describe("POST /admin/storage/locations/{name}/test — S7, test connection", () => {
  it("passes on a store that answers, names the failing step otherwise, and audits both", async () => {
    const admin = await asAdmin(app);
    const ok = await send(admin.cookie, "POST", `${BASE}/locations/local/test`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ location: "local", ok: true, put: { ok: true } });

    stores.failPut.add("local");
    const failed = (await send(admin.cookie, "POST", `${BASE}/locations/local/test`)).json();
    expect(failed.ok).toBe(false);
    expect(failed.put.error).toMatch(/AccessDenied \(403\)/);
    expect(failed.head).toEqual({ ok: false, error: null });

    const audits = await prisma.auditLog.findMany({
      where: { action: "storage_location.tested" },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.map((a) => a.metadata)).toEqual([
      { ok: true, failedAt: null },
      { ok: false, failedAt: "put" },
    ]);
    const unknown = await send(admin.cookie, "POST", `${BASE}/locations/nowhere/test`);
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.key).toBe("storage.location_not_found");
  });
});

describe("PUT /admin/storage/private-location — S8, the private location", () => {
  it("🔴 refuses a public location, and once set sends private files there", async () => {
    const admin = await asAdmin(app);
    await send(admin.cookie, "POST", `${BASE}/locations`, {
      ...body,
      name: "cdn",
      isPublicBucket: true,
    });
    const refused = await send(admin.cookie, "PUT", `${BASE}/private-location`, {
      location: "cdn",
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.key).toBe("storage.private_location_public");

    await send(admin.cookie, "POST", `${BASE}/locations`, body);
    const set = await send(admin.cookie, "PUT", `${BASE}/private-location`, {
      location: "archive",
    });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({ privateLocation: "archive", privateLocationSet: true });
    expect(storageRuntime().privateLocation).toBe("archive");
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "storage.private_location_set" },
    });
    expect(audit.metadata).toEqual({ from: null, to: "archive" });
    const unknown = await send(admin.cookie, "PUT", `${BASE}/private-location`, {
      location: "nowhere",
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.key).toBe("storage.location_not_found");
  });
});

describe("GET /admin/storage/status — S9, the status read", () => {
  it("names every location with its objects per kind and whether it answered", async () => {
    await anAsset("local");
    await anAsset("local");
    const admin = await asAdmin(app);
    const res = await send(admin.cookie, "GET", `${BASE}/status`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const status = res.json();
    expect(status).toMatchObject({
      activeLocation: "local",
      privateLocation: "local",
      privateLocationSet: false,
      fallbackLocation: null,
      mirrorLocation: null,
      migration: null,
    });
    const local = status.locations.find((l: { name: string }) => l.name === "local");
    expect(local).toMatchObject({ kind: "disk", isPublic: false, reachable: true });
    expect(local.objects.assets).toBe(2);
  });

  it("🔴 says of a name only rows mention that nothing configures it (#356)", async () => {
    await anAsset("gone");
    const admin = await asAdmin(app);
    const { locations } = (await send(admin.cookie, "GET", `${BASE}/status`)).json();
    const named = (name: string) =>
      locations.find((location: { name: string }) => location.name === name);
    expect(named("gone")).toMatchObject({ configured: false, reachable: false });
    expect(named("local")).toMatchObject({ configured: true, source: "environment" });
  });

  it("🔴 names the upload rules that point at each location (#222)", async () => {
    const admin = await asAdmin(app);
    await send(admin.cookie, "POST", `${BASE}/locations`, body);
    const { id, key, name } = await prisma.uploadPolicy.update({
      where: { key: "default" },
      data: { storageTarget: "archive" },
    });
    const { locations } = (await send(admin.cookie, "GET", `${BASE}/status`)).json() as {
      locations: { name: string; uploadPolicies: unknown[] }[];
    };
    const rulesAt = (at: string) => locations.find((l) => l.name === at)?.uploadPolicies;
    expect(rulesAt("archive")).toEqual([{ id, key, name }]);
    expect(rulesAt("local")).toEqual([]);
  });

  it("🔴 says a location that refuses its canary is not reachable (#178)", async () => {
    // No canary yet, and the store refuses the write: the probe answers false, and the
    // status says so rather than taking the location's word.
    stores.failPut.add("local");
    const admin = await asAdmin(app);
    const res = await send(admin.cookie, "GET", `${BASE}/status`);
    expect(res.statusCode, res.body).toBe(200);
    const local = res.json().locations.find((l: { name: string }) => l.name === "local");
    expect(local).toMatchObject({ name: "local", reachable: false });
  });
});
