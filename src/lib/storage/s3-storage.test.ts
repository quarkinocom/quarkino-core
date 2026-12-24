import { beforeEach, describe, expect, it, vi } from "vitest";

// Capture what the adapter sends without talking to a real bucket.
const sent: Array<{ name: string; input: Record<string, unknown> }> = [];

/** What the next `send` resolves to, or throws. Reset per test. */
let nextResponse: { value?: Record<string, unknown>; error?: unknown } = {};

vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    send(command: { name: string; input: Record<string, unknown> }) {
      sent.push(command);
      if (nextResponse.error) return Promise.reject(nextResponse.error);
      return Promise.resolve(nextResponse.value ?? {});
    }
  }
  class PutObjectCommand {
    name = "PutObject";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    name = "DeleteObject";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    name = "GetObject";
    constructor(public input: Record<string, unknown>) {}
  }
  class HeadObjectCommand {
    name = "HeadObject";
    constructor(public input: Record<string, unknown>) {}
  }
  return {
    S3Client,
    PutObjectCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
  };
});

const { createS3Storage, assertMediaStorageConfigured } = await import("./s3-storage.js");
const { contentKey, sha256Hex } = await import("./keys.js");

const config = {
  endpoint: "https://eu2.contabostorage.com",
  region: "eu2",
  bucket: "test-bucket",
  accessKeyId: "key",
  secretAccessKey: "secret",
  forcePathStyle: true,
  publicBaseUrl: "https://eu2.contabostorage.com/acct:test-bucket",
};

describe("S3 media storage adapter", () => {
  beforeEach(() => {
    sent.length = 0;
    nextResponse = {};
  });

  it("puts bytes under a content-addressed key and returns it", async () => {
    const storage = createS3Storage(config);
    const body = Buffer.from("png-bytes");
    const key = await storage.put({ body, contentType: "image/png" });

    expect(key).toBe(contentKey(body, "png"));
    expect(key).toBe(`media/${sha256Hex(body)}.png`);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.name).toBe("PutObject");
    expect(sent[0]!.input).toMatchObject({
      Bucket: "test-bucket",
      Key: key,
      ContentType: "image/png",
      CacheControl: "public, max-age=31536000, immutable",
    });
  });

  it("honours an explicit key (for derived variants)", async () => {
    const storage = createS3Storage(config);
    const key = await storage.put({
      body: Buffer.from("v"),
      contentType: "image/webp",
      key: "media/abc/thumb.webp",
    });
    expect(key).toBe("media/abc/thumb.webp");
    expect(sent[0]!.input.Key).toBe("media/abc/thumb.webp");
  });

  it("deletes a key (idempotent — a single DeleteObject, no existence check)", async () => {
    const storage = createS3Storage(config);
    await storage.delete("media/whatever.png");
    await storage.delete("media/missing.png");
    expect(sent.map((s) => s.name)).toEqual(["DeleteObject", "DeleteObject"]);
    expect(sent[0]!.input).toMatchObject({ Bucket: "test-bucket", Key: "media/whatever.png" });
  });

  it("builds the public url from the base url + key", () => {
    const storage = createS3Storage(config);
    expect(storage.publicUrl("media/x.png")).toBe(
      "https://eu2.contabostorage.com/acct:test-bucket/media/x.png",
    );
  });

  it("asserts all S3 vars are present in production", () => {
    const full = {
      S3_ENDPOINT: "e",
      S3_REGION: "r",
      S3_BUCKET: "b",
      S3_ACCESS_KEY_ID: "k",
      S3_SECRET_ACCESS_KEY: "s",
      S3_PUBLIC_BASE_URL: "u",
    };
    expect(() => assertMediaStorageConfigured(full)).not.toThrow();
    expect(() => assertMediaStorageConfigured({ ...full, S3_BUCKET: "" })).toThrow(/S3_BUCKET/);
    expect(() => assertMediaStorageConfigured({})).toThrow(/Missing required S3 configuration/);
  });
});

/**
 * `headObject` — "is it there, and how big" without fetching the bytes (M60
 * T60.1 AC 3).
 *
 * The distinction under test is between an ANSWER and a FAILURE. "No object" is
 * the ordinary outcome of a grant nobody used, and it must be `null`; a
 * credential problem or a network fault must still throw, because a driver that
 * flattened both into "absent" would let the T60.5 sweep read an outage as a
 * bucket full of nothing and close every grant in it.
 */
describe("headObject maps a missing key to null and nothing else", () => {
  beforeEach(() => {
    sent.length = 0;
    nextResponse = {};
  });

  it("asks HeadObject for the bucket and key, and reports what storage said", async () => {
    nextResponse = {
      value: { ContentLength: 4321, ContentType: "image/png", ETag: '"abc"' },
    };
    const head = await createS3Storage(config).headObject("media/x.png");

    expect(sent.at(-1)).toMatchObject({
      name: "HeadObject",
      input: { Bucket: "test-bucket", Key: "media/x.png" },
    });
    expect(head).toEqual({ contentLength: 4321, contentType: "image/png", etag: '"abc"' });
  });

  it("AC 3: a 404 is null, by status and by either error name", async () => {
    const storage = createS3Storage(config);
    for (const error of [
      { $metadata: { httpStatusCode: 404 } },
      Object.assign(new Error("not found"), { name: "NotFound" }),
      Object.assign(new Error("no such key"), { name: "NoSuchKey" }),
    ]) {
      nextResponse = { error };
      // Both spellings and the bare status, because the SDK uses different ones
      // for HeadObject (no response body to carry a code) and GetObject.
      expect(await storage.headObject("media/gone.png")).toBeNull();
    }
  });

  it("🔴 getObject rejects a missing object with the one typed 404, and nothing else (#192)", async () => {
    const storage = createS3Storage(config);
    const gone = Object.assign(new Error("no such key"), { name: "NoSuchKey" });
    nextResponse = { error: gone };
    await expect(storage.getObject("media/gone.png")).rejects.toMatchObject({
      name: "StoredObjectMissingError",
      statusCode: 404,
      storageKey: "media/gone.png",
      cause: gone,
    });
    const denied = Object.assign(new Error("denied"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    nextResponse = { error: denied };
    await expect(storage.getObject("media/x.png")).rejects.toBe(denied);
  });

  it("🔒 anything that is not a 404 still throws", async () => {
    nextResponse = {
      error: Object.assign(new Error("invalid credentials"), {
        name: "InvalidAccessKeyId",
        $metadata: { httpStatusCode: 403 },
      }),
    };
    await expect(createS3Storage(config).headObject("media/x.png")).rejects.toThrow(
      /invalid credentials/,
    );
  });
});
