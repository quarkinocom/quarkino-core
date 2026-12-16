import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
const notified = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: (...args: unknown[]) => {
    notified.calls.push(args);
    return Promise.resolve();
  },
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runUploadGrantSweep, UPLOAD_SWEEP_ALERT_THRESHOLD, getUploadSweepGraceHours } =
  await import("../../src/services/media/upload-grant-sweep.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * The abandoned-upload sweep (M60 T60.5, #204).
 *
 * The only thing in this milestone that deletes bytes, which is why two of
 * these cases are about what it must NOT delete and both are sabotage-verified.
 *
 * Scenario-first:
 *   S1. an expired, unconfirmed grant past the grace window loses its object and
 *       is marked `SWEPT` (AC 1).
 *   S2. 🔴 a CONFIRMED grant is never touched — asserted on the object, not
 *       inferred from the query (AC 2).
 *   S3. 🔴 an unconfirmed grant whose key a LIVE asset holds: the grant is
 *       closed and the bytes are LEFT (AC 3). Silent data loss otherwise.
 *   S4. running twice changes nothing the second time (AC 4).
 *   S5. one object's failure does not stop the others, and is counted (AC 5).
 *   S6. an object under M42's `exports/` prefix is not considered at all (AC 6).
 *   S7. an unusually large run raises the ops alert (AC 7), and an ordinary one
 *       does not.
 *   S8. the grace window comes from the setting, clamped up to its floor.
 */

interface Bucket {
  storage: MediaStorage;
  objects: Map<string, Buffer>;
  failOn: Set<string>;
}

function bucket(): Bucket {
  const objects = new Map<string, Buffer>();
  const failOn = new Set<string>();
  const storage = {
    delete(key: string) {
      if (failOn.has(key)) return Promise.reject(new Error(`storage refused ${key}`));
      objects.delete(key);
      return Promise.resolve();
    },
    headObject(key: string) {
      const body = objects.get(key);
      return Promise.resolve(body ? { contentLength: body.length } : null);
    },
  } as unknown as MediaStorage;
  return { storage, objects, failOn };
}

let policyId: string;
let seq = 0;

beforeEach(async () => {
  await resetDatabase();
  policyId = (await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } })).id;
  notified.calls = [];
  vi.clearAllMocks();
});

const LONG_AGO = () => new Date(Date.now() - 72 * 60 * 60 * 1000);

async function grant(
  overrides: Partial<{
    storageKey: string;
    status: "PENDING" | "CONFIRMED" | "SWEPT";
    expiresAt: Date;
    assetId: string;
  }> = {},
) {
  seq += 1;
  return prisma.uploadGrant.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      uploadPolicyId: policyId,
      storageKey: overrides.storageKey ?? `uploads/staging/default/sweep-${seq}.png`,
      originalName: "abandoned.png",
      declaredMimeType: "image/png",
      declaredSizeBytes: 1_024,
      expiresAt: overrides.expiresAt ?? LONG_AGO(),
      ...(overrides.status ? { status: overrides.status } : {}),
      ...(overrides.assetId ? { assetId: overrides.assetId } : {}),
    },
  });
}

async function asset(storageKey: string) {
  seq += 1;
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey,
      mimeType: "image/png",
      sizeBytes: 1_024,
      originalName: "live.png",
      checksum: `sum-${seq}-${Math.random()}`,
    },
  });
}

describe("S1/S4 — what the sweep is for", () => {
  it("S1 AC 1: removes the object of an expired, unconfirmed grant and marks it SWEPT", async () => {
    const { storage, objects } = bucket();
    const abandoned = await grant();
    objects.set(abandoned.storageKey, Buffer.from("bytes nobody wants"));

    const result = await runUploadGrantSweep(storage);

    expect(result).toMatchObject({ candidates: 1, swept: 1, failed: 0 });
    expect(objects.has(abandoned.storageKey)).toBe(false);
    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: abandoned.id } })).status,
    ).toBe("SWEPT");
  });

  it("S1: a grant still inside the grace window is left alone", async () => {
    const { storage, objects } = bucket();
    // Expired as a GRANT — the upload window has closed — but only minutes ago.
    // A client that uploaded a large file and is confirming right now is doing
    // exactly what it should.
    const recent = await grant({ expiresAt: new Date(Date.now() - 60_000) });
    objects.set(recent.storageKey, Buffer.from("still in flight"));

    const result = await runUploadGrantSweep(storage);

    expect(result.candidates).toBe(0);
    expect(objects.has(recent.storageKey)).toBe(true);
    expect((await prisma.uploadGrant.findUniqueOrThrow({ where: { id: recent.id } })).status).toBe(
      "PENDING",
    );
  });

  it("S4 AC 4: a second run over the same corpus does nothing", async () => {
    const { storage, objects } = bucket();
    const abandoned = await grant();
    objects.set(abandoned.storageKey, Buffer.from("x"));

    await runUploadGrantSweep(storage);
    const second = await runUploadGrantSweep(storage);

    // Idempotent by construction: a swept grant leaves `PENDING`, and the query
    // selects only `PENDING`.
    expect(second).toMatchObject({ candidates: 0, swept: 0, failed: 0 });
  });
});

describe("S2/S3 — 🔴 what it must never delete", () => {
  it("S2 AC 2: never touches a confirmed grant's object", async () => {
    const { storage, objects } = bucket();
    const live = await asset("media/confirmed-and-live.png");
    const confirmed = await grant({
      storageKey: "uploads/staging/default/was-confirmed.png",
      status: "CONFIRMED",
      assetId: live.id,
    });
    objects.set(confirmed.storageKey, Buffer.from("confirmed"));
    objects.set(live.storageKey, Buffer.from("the asset"));

    const result = await runUploadGrantSweep(storage);

    // Asserted on the OBJECTS. "the query did not select it" is a claim about
    // the query; this is a claim about the bucket, which is what an operator
    // loses if it is wrong.
    expect(objects.has(confirmed.storageKey)).toBe(true);
    expect(objects.has(live.storageKey)).toBe(true);
    expect(result.swept).toBe(0);
    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: confirmed.id } })).status,
    ).toBe("CONFIRMED");
  });

  it("S3 AC 3: 🔴 closes an abandoned grant WITHOUT deleting bytes a live asset holds", async () => {
    const { storage, objects } = bucket();
    // The state is constructed DIRECTLY, because today's key derivation cannot
    // produce it: a staging key carries 128 bits of randomness and confirm
    // moves the asset to a content-addressed key, so an abandoned grant's key
    // is never a live asset's. That is a property of one function, and the
    // function is the kind that gets changed — T60.9 changes where objects
    // live, and any move toward minting the content key directly brings this
    // case back. The guard is here so the change is caught by a test rather
    // than by an operator missing a file.
    const shared = "media/shared-by-dedupe.png";
    const live = await asset(shared);
    const abandoned = await grant({ storageKey: shared });
    objects.set(shared, Buffer.from("bytes two records point at"));

    const result = await runUploadGrantSweep(storage);

    // 🔴 The bytes survive. This is the assertion that separates a sweep from
    // data loss: the live asset did nothing wrong and its original is its only
    // copy.
    expect(objects.has(shared)).toBe(true);
    expect(result).toMatchObject({ candidates: 1, swept: 0, skippedBecauseReferenced: 1 });
    // And the grant is CLOSED — it is genuinely abandoned, and leaving it
    // `PENDING` would make every future run reconsider it forever.
    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: abandoned.id } })).status,
    ).toBe("SWEPT");
    expect(await prisma.asset.findUniqueOrThrow({ where: { id: live.id } })).toBeTruthy();
  });
});

describe("S5/S6 — failure, and the corpus", () => {
  it("S5 AC 5: one object's failure does not stop the others, and is counted", async () => {
    const { storage, objects, failOn } = bucket();
    const stubborn = await grant({ storageKey: "uploads/staging/default/stubborn.png" });
    const ordinary = await grant({ storageKey: "uploads/staging/default/ordinary.png" });
    objects.set(stubborn.storageKey, Buffer.from("a"));
    objects.set(ordinary.storageKey, Buffer.from("b"));
    failOn.add(stubborn.storageKey);

    const result = await runUploadGrantSweep(storage);

    expect(result).toMatchObject({ candidates: 2, swept: 1, failed: 1 });
    expect(objects.has(ordinary.storageKey)).toBe(false);
    expect(objects.has(stubborn.storageKey)).toBe(true);
    // The failed grant stays PENDING so the next run retries it. Marking it
    // SWEPT would leave the object in the bucket with nothing left pointing at
    // it — which is precisely the state this sweep exists to prevent.
    expect(
      (await prisma.uploadGrant.findUniqueOrThrow({ where: { id: stubborn.id } })).status,
    ).toBe("PENDING");
  });

  it("S6 AC 6: an object under `exports/` is not considered — the corpus is grants", async () => {
    const { storage, objects } = bucket();
    // M42's transfer engine writes files here that are deliberately not assets
    // (D42.5). Anything reasoning from "objects with no asset row" would call
    // this an orphan and delete somebody's export.
    objects.set("exports/run-2026-09-05.csv", Buffer.from("id,name\n1,a\n"));
    const abandoned = await grant();
    objects.set(abandoned.storageKey, Buffer.from("x"));

    const result = await runUploadGrantSweep(storage);

    expect(objects.has("exports/run-2026-09-05.csv")).toBe(true);
    // One candidate, not two: the export was never a candidate, because the
    // sweep never looks at the bucket.
    expect(result.candidates).toBe(1);
  });
});

describe("S7/S8 — telling somebody, and the window", () => {
  it("S7 AC 7: an ordinary run raises no alert", async () => {
    const { storage, objects } = bucket();
    const one = await grant();
    objects.set(one.storageKey, Buffer.from("x"));

    await runUploadGrantSweep(storage);

    expect(notified.calls).toHaveLength(0);
  });

  it("S7 AC 7: an unusually large run raises the ops alert with its numbers", async () => {
    const { storage, objects } = bucket();
    for (let i = 0; i < UPLOAD_SWEEP_ALERT_THRESHOLD; i += 1) {
      const row = await grant({ storageKey: `uploads/staging/default/bulk-${i}.png` });
      objects.set(row.storageKey, Buffer.from("x"));
    }

    const result = await runUploadGrantSweep(storage);

    expect(result.swept).toBe(UPLOAD_SWEEP_ALERT_THRESHOLD);
    expect(notified.calls).toHaveLength(1);
    const [key, variables] = notified.calls[0] as [string, Record<string, string>];
    expect(key).toBe("ops.upload_sweep.large");
    // The NUMBERS, not only the fact. An alert that makes the reader open a
    // dashboard to learn anything is an alert that gets muted.
    expect(variables.swept).toBe(String(UPLOAD_SWEEP_ALERT_THRESHOLD));
    expect(variables.threshold).toBe(String(UPLOAD_SWEEP_ALERT_THRESHOLD));
  });

  it("S8: the window is read from the setting, and clamped UP to its floor", async () => {
    const write = (value: number) =>
      prisma.setting.upsert({
        where: { key: "upload_grant_sweep_grace_hours" },
        update: { value },
        create: {
          key: "upload_grant_sweep_grace_hours",
          group: "media",
          label: "Hours past expiry before an unconfirmed upload's object is removed",
          type: "NUMBER",
          value,
          isPublic: false,
        },
      });

    await write(48);
    expect(await getUploadSweepGraceHours()).toBe(48);

    // Zero would mean "delete an upload the moment its grant expires", which is
    // deleting files that are still being confirmed. A misconfigured window
    // makes the sweep more cautious, never less.
    await write(0);
    expect(await getUploadSweepGraceHours()).toBe(24);
    await write(-5);
    expect(await getUploadSweepGraceHours()).toBe(24);
  });
});
