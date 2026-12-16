import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { Readable } from "node:stream";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

// In-memory S3 (the media service stores the uploaded file, and since M42
// T42.1g the submissions export reads its generated file back through the same
// client).
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer; contentType?: string }>();
  class S3Client {
    send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, { body: command.input.Body as Buffer });
        return Promise.resolve({});
      }
      if (command.__type === "delete") {
        store.delete(key);
        return Promise.resolve({});
      }
      if (command.__type === "get") {
        // The generated export is read back through this client. Returning an
        // empty object made the download a 500 rather than a file — the
        // response was well-formed and had no body.
        const object = store.get(key);
        return Promise.resolve({
          Body: Readable.from(object?.body ?? Buffer.alloc(0)),
          ContentLength: object?.body.length ?? 0,
        });
      }
      return Promise.resolve({});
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

// The SHARED queue doubles. This file used to list `transactionalEmailQueue`
// alone — a queue that has not existed for some time — which was harmless only
// while nothing this test reaches enqueued anything. Since M42 T42.1g the
// submissions export does, and an unmocked queue export is `undefined` at the
// call site rather than a type error.
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T3.8 — form FILE field (two-step upload) + CSV export.

async function pngBytes() {
  return sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#333"/></svg>',
    ),
  )
    .png()
    .toBuffer();
}

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----boundary" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

async function fileForm() {
  const file = await prisma.formFieldDefinition.create({
    data: { key: "attachment", label: "Attachment", type: "FILE" },
  });
  const email = await prisma.formFieldDefinition.create({
    data: { key: "email", label: "Email", type: "EMAIL", requiredByDefault: true },
  });
  return prisma.form.create({
    data: {
      slug: "apply",
      title: "Apply",
      status: "PUBLISHED",
      ackHeadline: "Thanks",
      ackBody: "Received.",
      fields: {
        create: [
          { fieldId: email.id, sortOrder: 0, required: true },
          { fieldId: file.id, sortOrder: 1, required: true },
        ],
      },
    },
  });
}

describe("form FILE field + CSV export (T3.8)", () => {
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
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const upload = (contentType: string, buffer: Buffer, filename = "f") => {
    const file = multipart(filename, contentType, buffer);
    return app.inject({
      method: "POST",
      url: "/forms/apply/upload/attachment",
      headers: file.headers,
      payload: file.payload,
    });
  };

  it("AC2 rejects a disallowed file type on the FILE field (422)", async () => {
    await fileForm();
    const res = await upload("text/plain", Buffer.from("nope"), "x.txt");
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("MEDIA_UNSUPPORTED");
  });

  it("AC1 uploads a valid file then stores its asset ref on submit", async () => {
    await fileForm();
    const up = await upload("image/png", await pngBytes(), "a.png");
    expect(up.statusCode).toBe(201);
    const assetId = up.json().assetId;
    expect(assetId).toBeTruthy();

    const submit = await app.inject({
      method: "POST",
      url: "/forms/apply/submissions",
      payload: { values: { email: "buyer@x.com", attachment: assetId } },
    });
    expect(submit.statusCode).toBe(201);

    const submission = await prisma.formSubmission.findFirst();
    const values = submission!.valuesJson as { key: string; value: unknown }[];
    expect(values.find((v) => v.key === "attachment")?.value).toBe(assetId);
  });

  it("rejects a submit whose FILE value isn't a real asset (422, field-scoped)", async () => {
    await fileForm();
    const submit = await app.inject({
      method: "POST",
      url: "/forms/apply/submissions",
      payload: { values: { email: "buyer@x.com", attachment: "does-not-exist" } },
    });
    expect(submit.statusCode).toBe(422);
    expect(submit.json().error.details.fields.attachment).toMatch(/not found/i);
  });

  it("AC3 exports submissions as CSV (admin-only)", async () => {
    const form = await fileForm();
    const up = await upload("image/png", await pngBytes(), "a.png");
    await app.inject({
      method: "POST",
      url: "/forms/apply/submissions",
      payload: { values: { email: "buyer@x.com", attachment: up.json().assetId } },
    });

    // admin-only
    expect(
      (await app.inject({ method: "GET", url: `/admin/forms/${form.id}/submissions/export` }))
        .statusCode,
    ).toBe(401);

    const res = await app.inject({
      method: "GET",
      url: `/admin/forms/${form.id}/submissions/export`,
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    const csv = res.body;
    expect(csv).toContain("Submitted at,Status,Name,Email,Phone,Email,Attachment");
    expect(csv).toContain("buyer@x.com");
    expect(csv).toContain(up.json().assetId);
  });
});
