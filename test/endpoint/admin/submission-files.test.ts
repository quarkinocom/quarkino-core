import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { collectStream } from "../../helpers/storage.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * The files visitors attach to a lead (F-222).
 *
 * A FILE answer used to come back as a bare asset id with nowhere to open it,
 * and a private upload policy would have made it nothing at all. The lead now
 * names each file and a download that is checked on every request, so the
 * scenarios that matter are the ones where somebody must NOT get the bytes:
 * another organisation's operator, an operator without the permission, an
 * anonymous caller, a file of another lead, and a file the scan refused.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? `media/${objects.size}.bin`, body);
    return key ?? "media/0.bin";
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => {
    objects.delete(key);
  },
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asGuest } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("a small document")]);
const get = (url: string, cookie?: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers: { ...(cookie ? { cookie } : {}), ...headers } });

/** A lead that holds one FILE answer, seeded directly: the bytes are in the fake bucket. */
async function seededLead(
  organizationId: string,
  over: { scanStatus?: "CLEAN" | "FAILED" | "INFECTED" } = {},
) {
  const form = await prisma.form.create({
    data: { slug: `f-${unique()}`, title: "Apply", status: "PUBLISHED", organizationId },
  });
  const storageKey = `media/${unique()}.pdf`;
  objects.set(storageKey, PDF);
  const asset = await prisma.asset.create({
    data: {
      organizationId,
      kind: "RAW",
      storageKey,
      checksum: unique(),
      originalName: "cv.pdf",
      mimeType: "application/pdf",
      sizeBytes: PDF.length,
      isPrivate: true,
      scanStatus: over.scanStatus ?? "CLEAN",
    },
  });
  const lead = await prisma.formSubmission.create({
    data: {
      organizationId,
      formId: form.id,
      contactEmail: "lead@example.test",
      valuesJson: [{ key: "cv", label: "CV", type: "FILE", value: asset.id }],
    },
  });
  return { form, asset, lead };
}

describe("GET /admin/submissions/{id}/files/{assetId} — F-222: the operator opens the file", () => {
  it("🔴 F-222: a file a visitor uploaded through the real form is named on the lead and can be opened, though the policy is private", async () => {
    const operator = await asAdminWithCapability(app, ["submissions:manage"]);
    const field = await prisma.formFieldDefinition.create({
      data: { key: "cv", label: "CV", type: "FILE" },
    });
    const email = await prisma.formFieldDefinition.create({
      data: { key: "email", label: "Email", type: "EMAIL" },
    });
    const form = await prisma.form.create({
      data: {
        slug: `apply-${unique()}`,
        title: "Apply",
        status: "PUBLISHED",
        fields: {
          create: [
            { fieldId: email.id, sortOrder: 0, required: true },
            { fieldId: field.id, sortOrder: 1 },
          ],
        },
      },
    });
    const boundary = `----qc${unique()}`;
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cv.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
      ),
      PDF,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const uploaded = await app.inject({
      method: "POST",
      url: `/forms/${form.slug}/upload/cv`,
      remoteAddress: "10.4.4.4",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(uploaded.statusCode, uploaded.body.slice(0, 200)).toBe(201);
    const assetId = uploaded.json().assetId as string;
    expect(
      (await prisma.asset.findUniqueOrThrow({ where: { id: assetId } })).isPrivate,
      "a visitor's file is private by default",
    ).toBe(true);
    const sent = await app.inject({
      method: "POST",
      url: `/forms/${form.slug}/submissions`,
      remoteAddress: "10.4.4.4",
      payload: { values: { email: "v@example.test", cv: assetId } },
    });
    expect(sent.statusCode, sent.body).toBe(201);

    const lead = await prisma.formSubmission.findFirstOrThrow({ where: { formId: form.id } });
    const detail = await get(`/admin/submissions/${lead.id}`, operator.cookie);
    expect(detail.statusCode, detail.body).toBe(200);
    const value = detail.json().submission.values.find((v: { key: string }) => v.key === "cv") as {
      file: { assetId: string; name: string; downloadUrl: string };
    };
    expect(value.file, "the lead names the file and where to open it").toMatchObject({
      assetId,
      name: "cv.pdf",
    });

    const opened = await get(value.file.downloadUrl, operator.cookie);
    expect(opened.statusCode, opened.body.slice(0, 120)).toBe(200);
    expect(opened.rawPayload.equals(PDF), "the bytes the visitor sent").toBe(true);
    expect(String(opened.headers["content-disposition"])).toContain("attachment");
    expect(
      (await get(`/media/${assetId}`)).statusCode,
      "and the public proxy does not serve it",
    ).toBe(404);
    expect(
      await prisma.auditLog.count({ where: { action: "form_submission.file_downloaded" } }),
      "the opening is recorded",
    ).toBe(1);
  });

  it("🔒 another organisation's operator gets neither the lead nor its file", async () => {
    const a = await prisma.organization.create({ data: { key: `o-a-${unique()}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `o-b-${unique()}`, name: "B" } });
    const { lead, asset } = await seededLead(b.id);
    const actor = await asAdminWithCapability(app, ["submissions:manage"]);
    const role = await prisma.role.create({
      data: {
        key: `r-${unique()}`,
        name: "R",
        level: 40,
        capabilities: { create: [{ capability: "submissions:manage" }] },
      },
    });
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: a.id, status: "ACTIVE", roleId: role.id },
    });
    const as = { "x-organization": a.key };

    expectError(await get(`/admin/submissions/${lead.id}`, actor.cookie, as), 404, "NOT_FOUND");
    expectError(
      await get(`/admin/submissions/${lead.id}/files/${asset.id}`, actor.cookie, as),
      404,
      "NOT_FOUND",
    );
  });

  it("🔴 a download that cannot be recorded sends none of the file, and the next one opens", async () => {
    const { lead, asset } = await seededLead("org_root");
    const url = `/admin/submissions/${lead.id}/files/${asset.id}`;
    const operator = await asAdminWithCapability(app, ["submissions:manage"]);
    const lost = vi
      .spyOn(prisma.auditLog, "create")
      .mockRejectedValueOnce(new Error("the row is lost"));
    const res = await get(url, operator.cookie);
    lost.mockRestore();
    expect(expectError(res, 503).key).toBe("form.submission_file_not_recorded");
    expect(res.headers["content-disposition"]).toBeUndefined();
    expect((await get(url, operator.cookie)).statusCode).toBe(200);
  });

  it("🔒 an operator without the leads permission and an anonymous caller are refused", async () => {
    const { lead, asset } = await seededLead("org_root");
    const url = `/admin/submissions/${lead.id}/files/${asset.id}`;
    const without = await asAdminWithCapability(app, ["forms:manage"]);
    expectError(await get(url, without.cookie), 403, "FORBIDDEN");
    expectError(await get(url, asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(await get(url), 401, "UNAUTHORIZED");
  });

  it("🔒 a file of one lead cannot be opened through another lead's address", async () => {
    const operator = await asAdminWithCapability(app, ["submissions:manage"]);
    const mine = await seededLead("org_root");
    const theirs = await seededLead("org_root");
    expectError(
      await get(`/admin/submissions/${mine.lead.id}/files/${theirs.asset.id}`, operator.cookie),
      404,
      "NOT_FOUND",
    );
    // …and an asset that is no lead's at all, by its id alone.
    const stray = await prisma.asset.create({
      data: {
        organizationId: "org_root",
        kind: "RAW",
        storageKey: `media/${unique()}.pdf`,
        checksum: unique(),
        originalName: "stray.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
      },
    });
    expectError(
      await get(`/admin/submissions/${mine.lead.id}/files/${stray.id}`, operator.cookie),
      404,
      "NOT_FOUND",
    );
  });

  it("🔒 a file the scan did not clear is not handed over, even to an authorised operator", async () => {
    const operator = await asAdminWithCapability(app, ["submissions:manage"]);
    for (const scanStatus of ["INFECTED", "FAILED"] as const) {
      const { lead, asset } = await seededLead("org_root", { scanStatus });
      expectError(
        await get(`/admin/submissions/${lead.id}/files/${asset.id}`, operator.cookie),
        404,
        "NOT_FOUND",
      );
      // And the lead says why, before the click (#349).
      const read = await get(`/admin/submissions/${lead.id}`, operator.cookie);
      expect(read.json().submission.values[0].file).toMatchObject({
        assetId: asset.id,
        scan: { status: scanStatus, scannedAt: null, detail: null },
      });
    }
  });
});
