import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * `UploadGrant` — the row, and what the registries promised about it (M60 T60.2).
 *
 * AC 1 (every registry names it, and the leakage matrix can build one) is NOT
 * asserted here. It is asserted by RUNNING those guards — `scoped-tables`,
 * `personal-data`, `retention-policy`, `organization-leakage-matrix`,
 * `export-bundle` — because a test in this file that checked the files contained
 * a string would pass for a registry entry that was wrong. What is here is the
 * three claims those guards do not make.
 *
 * Scenario-first:
 *   UG1. `storageKey` is unique, so two grants can never target one key.
 *   UG2. a grant past the retention window is removed by the EXISTING purge —
 *        the registered job, run through the registry's own runner, not by
 *        anything this milestone wrote.
 *   UG3. 🔒 the personal-data classification is exercised in both directions: a
 *        data-subject export for the account that asked contains the grant, and
 *        one for another account does not.
 *   UG4. 🔒 the exported shape carries no storage key — a document that tells
 *        somebody what they uploaded must not become a way to fetch it.
 */
// The empty-object-then-assign shape, not `vi.hoisted(() => makeQueueMocks())`:
// `vi.hoisted` runs above this file's imports, so calling the helper inside it
// reaches a binding that is not live yet. `invoice-render.test.ts` uses the
// same shape for the same reason.
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");
const { purgeJobs, runPurgeJob } = await import("../../src/services/retention/registry.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

let policyId: string;
let counter = 0;

beforeEach(async () => {
  await resetDatabase();
  policyId = (await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } })).id;
  vi.clearAllMocks();
});

async function person(): Promise<{ id: string; email: string }> {
  counter += 1;
  const email = `grant-${counter}@example.test`;
  const user = await prisma.user.create({ data: { email } });
  return { id: user.id, email };
}

async function grant(
  requestedById: string | null,
  overrides: Partial<{ storageKey: string; createdAt: Date; declaredSizeBytes: number }> = {},
) {
  return prisma.uploadGrant.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      uploadPolicyId: policyId,
      requestedById,
      storageKey: overrides.storageKey ?? `uploads/${(counter += 1)}-${Date.now()}.png`,
      originalName: "upload.png",
      declaredMimeType: "image/png",
      declaredSizeBytes: overrides.declaredSizeBytes ?? 4096,
      expiresAt: new Date(Date.now() + 900_000),
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
    },
  });
}

describe("UG1 — one key, one grant", () => {
  it("AC 2: a second grant on the same storage key is refused by the database", async () => {
    const actor = (await person()).id;
    await grant(actor, { storageKey: "uploads/collide.png" });

    // Asserted at the DATABASE, not at a service check. Two grants on one key
    // would make "whose object is this" unanswerable exactly when the sweep
    // needs to know — and a service-level check is one a later caller can go
    // around.
    await expect(grant(actor, { storageKey: "uploads/collide.png" })).rejects.toThrow(
      /Unique constraint/i,
    );
    expect(await prisma.uploadGrant.count({ where: { storageKey: "uploads/collide.png" } })).toBe(
      1,
    );
  });
});

describe("UG2 — the existing retention sweep collects them", () => {
  it("AC 3: the registered purge job removes an old grant, and nothing new does", async () => {
    const job = purgeJobs().find((entry) => entry.model === "UploadGrant");
    // The job is REGISTERED, which is the half that makes the policy's window
    // act on anything. A purgeable table with no job grows quietly forever.
    expect(job, "no purge job is registered for UploadGrant").toBeDefined();
    expect(job!.column).toBe("createdAt");

    const actor = (await person()).id;
    const old = await grant(actor, { createdAt: new Date("2025-01-01T00:00:00Z") });
    const recent = await grant(actor);

    const result = await runPurgeJob(job!);

    expect(result.deleted).toBe(1);
    expect(await prisma.uploadGrant.findUnique({ where: { id: old.id } })).toBeNull();
    // The recent one survives, asserted on the ROW rather than on a count: a
    // purge that deleted both would still leave a count of one if it had also
    // written one, and "this row is still here" is the claim being made.
    expect(await prisma.uploadGrant.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });
});

describe("UG3/UG4 — 🔒 what a person is handed", () => {
  it("AC 4: the requester's export contains the grant; another account's does not", async () => {
    const mine = await person();
    const theirs = await person();
    await grant(mine.id, { declaredSizeBytes: 12_345 });
    await grant(theirs.id, { declaredSizeBytes: 999 });

    const bundle = await buildExportBundle(mine.id);
    const uploads = bundle.sections.uploads as { declaredSizeBytes: number }[];

    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.declaredSizeBytes).toBe(12_345);

    const other = await buildExportBundle(theirs.id);
    const theirUploads = other.sections.uploads as { declaredSizeBytes: number }[];
    expect(theirUploads).toHaveLength(1);
    expect(theirUploads[0]!.declaredSizeBytes).toBe(999);
  });

  it("🔒 UG4: the exported grant carries no storage key, at any depth", async () => {
    const mine = await person();
    const created = await grant(mine.id, { storageKey: "uploads/SECRET-KEY-DO-NOT-EXPORT.png" });

    const bundle = await buildExportBundle(mine.id);
    // Serialised and searched, not field-by-field: the way this fails is a
    // `...row` somebody adds later, and a field list would not see it.
    expect(JSON.stringify(bundle)).not.toContain("SECRET-KEY-DO-NOT-EXPORT");
    expect(created.storageKey).toContain("SECRET-KEY-DO-NOT-EXPORT");
  });

  it("🔒 an erasure detaches the person and leaves the operational record", async () => {
    const { eraseUserData } = await import("../../src/services/privacy/erasure.service.js");
    const mine = await person();
    const created = await grant(mine.id);

    await prisma.$transaction((tx) => eraseUserData(tx, { ...mine, verifiedEmail: mine.email }));

    const after = await prisma.uploadGrant.findUniqueOrThrow({ where: { id: created.id } });
    // The row survives — it is the record of a capability this server issued,
    // and the `SWEPT` marker on one is the only evidence an object was removed.
    // What goes is the link to the person.
    expect(after.requestedById).toBeNull();
    expect(after.storageKey).toBe(created.storageKey);
  });
});
