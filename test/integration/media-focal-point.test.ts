import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { giveSystemRole } from "../helpers/actors.js";
import { collectStream } from "../helpers/storage.js";

// The same in-memory S3 the rest of the media suite uses: the storage adapter's
// SDK import is redirected here, so the service under test runs its real path.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer; contentType?: string }>();
  // Every key this driver is asked to WRITE, in order. Hung off `globalThis`
  // because the factory is hoisted above this file's own bindings, and the
  // writes are the only place AC 4's claim is visible: a rendition rebuilt to
  // byte-identical output is indistinguishable from one that was left alone if
  // all you look at is the bytes.
  (globalThis as Record<string, unknown>).__focalPutKeys = [] as string[];
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        ((globalThis as Record<string, unknown>).__focalPutKeys as string[]).push(key);
        store.set(key, {
          body: command.input.Body as Buffer,
          contentType: command.input.ContentType as string | undefined,
        });
        return {};
      }
      if (command.__type === "get") {
        const object = store.get(key);
        if (!object) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        const { Readable } = await import("node:stream");
        return {
          Body: Readable.from(object.body),
          ContentType: object.contentType,
          ContentLength: object.body.length,
        };
      }
      if (command.__type === "delete") {
        store.delete(key);
        return {};
      }
      return {};
    }
  }
  class PutObjectCommand {
    __type = "put";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    __type = "get";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    __type = "delete";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { acceptUpload } = await import("../../src/services/media/media.service.js");
const { getMediaStorage } = await import("../../src/lib/storage/s3-storage.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * `PUT /admin/media/:id/focal-point` (M60 T60.8 AC 3, AC 4, AC 5).
 *
 * AC 1 and AC 2 — that the crop actually keeps the hotspot, and that width-only
 * renditions do not move — are asserted on PIXELS and BYTES in
 * `test/unit/focal-point-pipeline.test.ts`. This file is about the endpoint: what
 * it refuses, what it rewrites, and what it hands back.
 *
 * Scenario-first:
 *   FX1. 🌐 AC 3 — a coordinate outside 0–1 is refused, and the answer names the
 *        AXIS. Both axes, because a check written for one is exactly the bug.
 *   FX2. AC 4 — a change rebuilds the renditions that CROP and nothing else: the
 *        original's bytes and every width-only rendition's bytes are unchanged,
 *        asserted on the objects rather than on a count of writes.
 *   FX3. 🎨 AC 5 — the point is in the public asset shape, in fractions, and
 *        clearing it returns null rather than 0.5/0.5.
 *   FX4. 🔒 the endpoint is guarded, and a non-image is refused rather than
 *        silently recorded.
 */

const SOURCE = fileURLToPath(new URL("../fixtures/media/focal-source.png", import.meta.url));

/** A policy with one CROPPING rendition and one width-only, so AC 4 has both. */
async function croppingPolicy() {
  return prisma.uploadPolicy.create({
    data: {
      key: "focal_test",
      name: "Focal",
      maxBytes: 10_000_000,
      allowedKinds: ["IMAGE"],
      allowedMimeTypes: ["image/png"],
      renditionSet: { square: { width: 200, height: 200 }, card: { width: 600 } },
    },
  });
}

async function objectBytes(key: string): Promise<Buffer> {
  return collectStream((await getMediaStorage().getObject(key)).body);
}

/** The keys written to storage since the last {@link resetPutLog}. */
function putKeys(): string[] {
  return (globalThis as Record<string, unknown>).__focalPutKeys as string[];
}

function resetPutLog(): void {
  putKeys().length = 0;
}

describe("setting an image's focal point (M60 T60.8)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "focal@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  async function image() {
    await croppingPolicy();
    return acceptUpload({
      organizationId: ROOT_ORGANIZATION_ID,
      body: await readFile(SOURCE),
      contentType: "image/png",
      originalName: "subject.png",
      policyKey: "focal_test",
    });
  }

  const setPoint = (id: string, body: unknown, cookie = adminCookie) =>
    app.inject({
      method: "PUT",
      url: `/admin/media/${id}/focal-point`,
      headers: { cookie },
      payload: body as Record<string, unknown>,
    });

  describe("FX1 — 🌐 AC 3: out of range is refused, by axis", () => {
    it.each([
      ["x", { x: 1.5, y: 0.5 }],
      ["y", { x: 0.5, y: -0.2 }],
    ])("refuses a %s outside 0–1 and names that axis", async (axis, focalPoint) => {
      const asset = await image();
      const res = await setPoint(asset.id, { focalPoint });

      expect(res.statusCode).toBe(400);
      const body = res.json();
      expect(body.error.code).toBe("REQUEST_VALIDATION");
      // The AXIS, not just "invalid body". An operator dragging a marker needs
      // to be told which handle they moved off the image.
      const fields = Object.keys(body.error.details.fields as Record<string, string>);
      expect(fields.some((field) => field.endsWith(axis))).toBe(true);

      // And nothing was written: a refusal that still recorded the point would
      // leave the row disagreeing with the answer the caller was given.
      const row = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
      expect([row.focalX, row.focalY]).toEqual([null, null]);
    });

    it("refuses one axis on its own — half a hotspot is not a hotspot", async () => {
      const asset = await image();
      const res = await setPoint(asset.id, { focalPoint: { x: 0.2 } });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("FX2 — AC 4: only the renditions that crop are rebuilt", () => {
    it("rewrites the cropping rendition and leaves the original and the width-only one byte for byte", async () => {
      const asset = await image();
      const variants = asset.variants as Record<string, { key: string }>;
      const before = {
        original: await objectBytes(asset.storageKey),
        square: await objectBytes(variants.square!.key),
        card: await objectBytes(variants.card!.key),
      };

      resetPutLog();
      const res = await setPoint(asset.id, { focalPoint: { x: 0.12, y: 0.5 } });
      expect(res.statusCode).toBe(200);

      // ⚠️ The WRITES, not only the bytes, and this is the assertion AC 4 is
      // actually about. A width-only rendition rebuilt from the same original
      // produces the same bytes, so a service that regenerated all four would
      // be invisible to a byte comparison — it would just cost four encodes and
      // four storage writes per click. Measured: collapsing the `cropping`
      // filter to every rendition passes every byte assertion below and fails
      // only here.
      expect(putKeys()).toEqual([variants.square!.key]);

      // The ORIGINAL is the one that cannot be recovered if it is damaged.
      expect(await objectBytes(asset.storageKey)).toEqual(before.original);
      // A rendition with no height does not depend on the hotspot, so its bytes
      // must not move — this is the assertion that stops one operator's click
      // re-encoding every thumbnail on the instance.
      expect(await objectBytes(variants.card!.key)).toEqual(before.card);
      // And the one that does crop DID move, or nothing happened at all.
      expect(await objectBytes(variants.square!.key)).not.toEqual(before.square);
    });

    it("keeps every rendition in the row — a rebuild of the subset must not drop the rest", async () => {
      const asset = await image();
      const res = await setPoint(asset.id, { focalPoint: { x: 0.12, y: 0.5 } });

      expect(Object.keys(res.json().asset.variants).sort()).toEqual(["card", "square"]);
      const row = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
      expect(Object.keys(row.variants as Record<string, unknown>).sort()).toEqual([
        "card",
        "square",
      ]);
    });
  });

  describe("FX3 — 🎨 AC 5: the point is in the public shape", () => {
    it("comes back on the asset, and clearing it gives null rather than the centre", async () => {
      const asset = await image();
      await setPoint(asset.id, { focalPoint: { x: 0.12, y: 0.5 } });

      const read = await app.inject({
        method: "GET",
        url: `/admin/media/${asset.id}`,
        headers: { cookie: adminCookie },
      });
      // Read back through a DIFFERENT endpoint than the one that set it: the
      // response schema strips anything it does not model, so the shape has to
      // be proven where a client actually reads it.
      expect(read.json().asset.focalPoint).toEqual({ x: 0.12, y: 0.5 });

      const cleared = await setPoint(asset.id, { focalPoint: null });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().asset.focalPoint).toBeNull();
      const row = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
      expect([row.focalX, row.focalY]).toEqual([null, null]);
    });
  });

  describe("FX4 — 🔒 who may set one, and on what", () => {
    it("401 without a token, 403 for a customer", async () => {
      const asset = await image();
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `/admin/media/${asset.id}/focal-point`,
            payload: { focalPoint: { x: 0.5, y: 0.5 } },
          })
        ).statusCode,
      ).toBe(401);

      const customer = await prisma.user.create({ data: { email: "cust@example.com" } });
      const res = await setPoint(
        asset.id,
        { focalPoint: { x: 0.5, y: 0.5 } },
        `access_token=${app.jwt.sign({ userId: customer.id })}`,
      );
      expect(res.statusCode).toBe(403);
    });

    it("refuses a non-image rather than recording a hotspot nothing can use", async () => {
      const pdf = Buffer.concat([
        Buffer.from("%PDF-1.7\n"),
        Buffer.alloc(64, 0x20),
        Buffer.from("%%EOF"),
      ]);
      const doc = await acceptUpload({
        organizationId: ROOT_ORGANIZATION_ID,
        body: pdf,
        contentType: "application/pdf",
        originalName: "form.pdf",
        policyKey: "form_file",
      });

      const res = await setPoint(doc.id, { focalPoint: { x: 0.5, y: 0.5 } });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toMatch(/image/i);
    });

    it("404s for an asset that does not exist", async () => {
      const res = await setPoint("00000000-0000-0000-0000-000000000000", {
        focalPoint: { x: 0.5, y: 0.5 },
      });
      expect(res.statusCode).toBe(404);
    });
  });
});
