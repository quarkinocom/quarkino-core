import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";

// In-memory S3 so a token download streams real bytes.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer; contentType?: string }>();
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, {
          body: command.input.Body as Buffer,
          contentType: command.input.ContentType as string,
        });
        return {};
      }
      if (command.__type === "get") {
        const object = store.get(key);
        if (!object) {
          const e = new Error("NoSuchKey");
          e.name = "NoSuchKey";
          throw e;
        }
        const { Readable } = await import("node:stream");
        return { Body: Readable.from(object.body), ContentType: object.contentType };
      }
      return {};
    }
  }
  const cmd = (t: string) =>
    class {
      __type = t;
      constructor(public input: Record<string, unknown>) {}
    };
  return {
    S3Client,
    PutObjectCommand: cmd("put"),
    GetObjectCommand: cmd("get"),
    DeleteObjectCommand: cmd("delete"),
  };
});

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// Mock notify() so we can read the emailed download link (and assert it fired).
const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: notifyMock }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { verifyLeadGrant } = await import("../../src/services/content/album-lead.service.js");

// T18.5 — the lead gate: a single-use, IP-bound, unforgeable download grant.

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----boundary" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe("album lead gate (T18.5)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    notifyMock.mockClear();
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    const adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const file = multipart("report.pdf", "application/pdf", Buffer.from("%PDF report"));
    const up = await app.inject({
      method: "POST",
      url: "/admin/media",
      headers: { cookie: adminCookie, ...file.headers },
      payload: file.payload,
    });
    const assetId = up.json().asset.id;

    const lead = await prisma.contentFieldDefinition.create({
      data: {
        key: "gated",
        label: "gated",
        type: "ALBUM",
        config: { assetKind: "RAW", access: "lead" },
      },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "guide",
        name: "Guide",
        kind: "COLLECTION",
        isRoutable: true,
        fields: { create: [{ fieldId: lead.id, sortOrder: 0 }] },
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Report",
        slug: "report",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: { gated: [{ assetId, title: "The report" }] },
      },
    });
  });

  const submit = (body: InjectBody, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: "/content/guide/report/albums/gated/lead",
      payload: body,
      headers,
    });

  /** The tokenized link the user event carried (notify is mocked). */
  function emailedLink(): string {
    const call = notifyMock.mock.calls.find((c) => c[0] === "content.gated_download");
    return (call?.[1] as { downloadUrl: string }).downloadUrl;
  }

  it("AC1: a valid submit records a lead + grant and fires both notifications", async () => {
    const res = await submit({ email: "Lead@Example.com", consent: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    const grant = await prisma.downloadGrant.findFirst();
    expect(grant).toBeTruthy();
    expect(grant!.email).toBe("lead@example.com"); // normalised
    expect(grant!.tokenHash).toHaveLength(64); // sha256 hex, never the raw token
    expect(grant!.usedAt).toBeNull();
    expect(grant!.requestIp).toBeTruthy();

    const events = notifyMock.mock.calls.map((c) => c[0]);
    expect(events).toContain("content.gated_download");
    expect(events).toContain("content.gated_download_ops");
  });

  it("AC2: the emailed link downloads exactly once — a second use is 410", async () => {
    await submit({ email: "a@b.com", consent: true });
    const link = emailedLink();
    const path = link.replace("http://localhost:4000", "");

    const first = await app.inject({ method: "GET", url: path });
    expect(first.statusCode).toBe(200);
    expect(first.headers["content-disposition"]).toContain("attachment");

    const second = await app.inject({ method: "GET", url: path });
    expect(second.statusCode).toBe(410);
  });

  it("#927 — an unservable file leaves the link UNSPENT, and it still works after", async () => {
    await submit({ email: "a@b.com", consent: true });
    const path = emailedLink().replace("http://localhost:4000", "");

    /*
     * 🔴 The gate spent the grant first and continued afterwards, so a download
     * that ended in an error burned the link on the way: the customer was left
     * with neither the file nor the link, and nothing they could do about it.
     *
     * The unservable condition here is a storage object that is not there — the
     * in-memory S3 above throws `NoSuchKey`, which is what the real client does.
     */
    const asset = await prisma.asset.findFirstOrThrow();
    const realKey = asset.storageKey;
    await prisma.asset.update({
      where: { id: asset.id },
      data: { storageKey: `${realKey}.missing` },
    });

    const failed = await app.inject({ method: "GET", url: path });
    expect(failed.statusCode).not.toBe(200);
    expect(
      (await prisma.downloadGrant.findFirstOrThrow()).usedAt,
      "the link must survive a failure it did not cause",
    ).toBeNull();

    // 🔴 And it is genuinely still usable — an unspent row is only half the
    // claim, since a grant can be unspent and still refused for some other
    // reason the first attempt introduced.
    await prisma.asset.update({ where: { id: asset.id }, data: { storageKey: realKey } });
    const retried = await app.inject({ method: "GET", url: path });
    expect(retried.statusCode, "the second attempt is the point of the fix").toBe(200);
    expect((await prisma.downloadGrant.findFirstOrThrow()).usedAt).not.toBeNull();
  });

  it("#927 AC3 — two CONCURRENT spends of one link burn exactly one use", async () => {
    await submit({ email: "a@b.com", consent: true });
    const token = new URL(emailedLink()).searchParams.get("token")!;
    const entry = await prisma.entry.findFirstOrThrow({ where: { slug: "report" } });
    const input = { entryId: entry.id, fieldKey: "gated", index: 0, token, ip: "127.0.0.1" };

    /*
     * 🔴 Deterministic, and the first version of this scenario was not.
     *
     * Two `app.inject`s under `Promise.all` DO race — measured: with the atomic
     * check removed they answer [200, 200] — but only when the interleaving
     * happens to be tight. When they serialise instead, the loser is refused by
     * the `grant.usedAt` check rather than by the conditional UPDATE, and the
     * scenario passes whether or not the UPDATE is atomic. A sabotage caught
     * that: removing `if (!consumed) throw` left the HTTP version green.
     *
     * So the interleaving is FORCED rather than hoped for. Both verifications
     * complete first — both therefore saw `usedAt: null` — and only then do the
     * two spends run. That is precisely the window the reordering opened, and
     * the only thing standing in it is the conditional UPDATE.
     */
    const [spendA, spendB] = await Promise.all([verifyLeadGrant(input), verifyLeadGrant(input)]);
    const results = await Promise.allSettled([spendA(), spendB()]);

    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const rejected = results.find((r) => r.status === "rejected");
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({ statusCode: 410 });

    const grants = await prisma.downloadGrant.findMany();
    expect(grants).toHaveLength(1);
    expect(grants[0]!.usedAt).not.toBeNull();
  });

  it("#927 AC3 — and a double-clicked link is served once over HTTP", async () => {
    await submit({ email: "a@b.com", consent: true });
    const path = emailedLink().replace("http://localhost:4000", "");

    // The end-to-end shape of the same claim. It cannot DISCRIMINATE on its own
    // — see the scenario above — but it is what a user actually does, and it
    // would catch a spend that never happened at all.
    const [a, b] = await Promise.all([
      app.inject({ method: "GET", url: path }),
      app.inject({ method: "GET", url: path }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 410]);
    expect((await prisma.downloadGrant.findFirstOrThrow()).usedAt).not.toBeNull();
  });

  it("AC3: IP binding — a download from a different IP is 403", async () => {
    await submit({ email: "a@b.com", consent: true }); // recorded from 127.0.0.1
    const path = emailedLink().replace("http://localhost:4000", "");
    const other = await app.inject({ method: "GET", url: path, remoteAddress: "203.0.113.9" });
    expect(other.statusCode).toBe(403);
  });

  it("AC4: a forged/expired token is 403; a token for another item is 403", async () => {
    await submit({ email: "a@b.com", consent: true });
    const path = emailedLink().replace("http://localhost:4000", "");
    // forged token
    const forged = path.replace(/token=[^&]+/, "token=deadbeef");
    expect((await app.inject({ method: "GET", url: forged })).statusCode).toBe(403);

    // expired grant (inserted directly with a past expiry + known token)
    const entry = await prisma.entry.findFirstOrThrow();
    const raw = "expired-raw-token";
    await prisma.downloadGrant.create({
      data: {
        entryId: entry.id,
        fieldKey: "gated",
        itemIndex: 0,
        email: "x@y.com",
        tokenHash: createHash("sha256").update(raw).digest("hex"),
        requestIp: "127.0.0.1",
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    const expired = await app.inject({
      method: "GET",
      url: `/content/guide/report/albums/gated/0/download?token=${raw}`,
    });
    expect(expired.statusCode).toBe(403);
  });

  it("AC5: missing consent or a bad email is rejected; a non-lead path 404s", async () => {
    expect((await submit({ email: "a@b.com" })).statusCode).toBe(400); // consent required by schema
    expect((await submit({ email: "not-an-email", consent: true })).statusCode).toBe(400);
    // posting the lead form to a slug that doesn't exist → 404
    const missing = await app.inject({
      method: "POST",
      url: "/content/guide/ghost/albums/gated/lead",
      payload: { email: "a@b.com", consent: true },
    });
    expect(missing.statusCode).toBe(404);
  });
});
