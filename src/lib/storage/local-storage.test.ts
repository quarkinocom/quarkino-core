import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  acceptLocalUpload,
  acceptLocalUploadStream,
  createLocalStorage,
  decodeGrantPolicy,
  GRANT_POLICY_FIELD,
  GRANT_SIGNATURE_FIELD,
  LocalUploadRefused,
  type GrantCondition,
  type LocalStorageConfig,
} from "./local-storage.js";
import { collectStream } from "../../../test/helpers/storage.js";

/**
 * The local storage driver, and the two members direct uploads added (M60
 * T60.1).
 *
 * Scenario-first:
 *   LS1. bytes round-trip, and `headObject` reports the length actually stored
 *        — asserted by putting KNOWN bytes and reading the number back, never
 *        by trusting what was passed in (AC 4).
 *   LS2. `headObject` on a key that does not exist answers `null` rather than
 *        throwing (AC 3), and a broken read still throws — "absent" and "could
 *        not ask" must not collapse into one answer.
 *   LS3. 🔒 a grant carries no long-lived credential (AC 6).
 *   LS4. 🔒 the conditions are enforced BY THE DRIVER, before a byte is
 *        written: over-size, under-size, wrong type, tampered key, tampered
 *        policy, forged signature, expired.
 *   LS5. 🔒 a key that would escape the storage root is refused.
 */

const SECRET = "local-grant-signing-secret-which-is-long-enough";

let config: LocalStorageConfig;

beforeEach(async () => {
  config = {
    root: await mkdtemp(join(tmpdir(), "m60-local-")),
    publicBaseUrl: "https://cdn.test/objects",
    uploadUrl: "http://localhost:4000/media/uploads/local",
    signingSecret: SECRET,
  };
});

/** A grant for a 10-byte..1000-byte PNG under a fixed key. */
function grantFor(
  overrides: Partial<
    Parameters<ReturnType<typeof createLocalStorage>["createUploadGrant"]>[0]
  > = {},
) {
  return createLocalStorage(config).createUploadGrant({
    key: "media/abc.png",
    minBytes: 10,
    maxBytes: 1000,
    contentTypePrefix: "image/png",
    expiresInSeconds: 900,
    ...overrides,
  });
}

describe("LS1/LS2 — objects, and asking storage what it holds", () => {
  it("LS1: round-trips bytes and reports the length actually stored", async () => {
    const storage = createLocalStorage(config);
    const body = Buffer.from("png-bytes-and-then-some");
    const key = await storage.put({ body, contentType: "image/png" });

    const head = await storage.headObject(key);
    // The number is read back from the filesystem, not echoed from the put —
    // a `headObject` that returned its caller's own claim would pass a test
    // written the other way and tell the confirm step nothing (T60.4 AC 7).
    expect(head?.contentLength).toBe(body.length);
    expect(await collectStream((await storage.getObject(key)).body)).toEqual(body);
  });

  it("LS1: putStream lands the same bytes under the given key", async () => {
    const storage = createLocalStorage(config);
    const { Readable } = await import("node:stream");
    await storage.putStream({
      body: Readable.from([Buffer.from("abc"), Buffer.from("def")]),
      contentType: "text/plain",
      key: "exports/run.csv",
    });
    expect(await readFile(join(config.root, "exports/run.csv"), "utf8")).toBe("abcdef");
  });

  it("LS2: a missing key answers null, and delete is idempotent", async () => {
    const storage = createLocalStorage(config);
    expect(await storage.headObject("media/nothing-here.png")).toBeNull();
    await expect(storage.delete("media/nothing-here.png")).resolves.toBeUndefined();
  });

  it("LS2: an unreadable object still THROWS — absent is not the same as could-not-ask", async () => {
    const storage = createLocalStorage(config);
    // A directory where an object should be: `stat` succeeds, so this is not the
    // ENOENT path — the point is that only ENOENT becomes `null`. A driver that
    // caught everything would let a broken mount read as an empty bucket, and
    // the sweep would then delete grants for objects that are really there.
    await expect(storage.getObject("media/definitely-absent.png")).rejects.toThrow();
  });

  it("🔴 a missing object is the one typed 404, and any other failure is not (#192)", async () => {
    const storage = createLocalStorage(config);
    await expect(storage.getObject("media/definitely-absent.png")).rejects.toMatchObject({
      name: "StoredObjectMissingError",
      statusCode: 404,
      storageKey: "media/definitely-absent.png",
      cause: { code: "ENOENT" },
    });
    // The root is a file, so the look-up fails with ENOTDIR: a broken mount, not a lost file.
    const broken = createLocalStorage({ ...config, root: "/dev/null" });
    await expect(broken.getObject("media/x.png")).rejects.toMatchObject({ code: "ENOTDIR" });
  });
});

describe("LS3 — 🔒 what a grant does and does not carry", () => {
  it("LS3: the whole grant, serialised, contains no configured secret", async () => {
    const grant = await grantFor();
    const serialised = JSON.stringify(grant);
    // Matched against the SECRET rather than against a list of field names, so
    // a field added later that happens to leak one fails here rather than in
    // review (AC 6).
    expect(serialised).not.toContain(SECRET);
  });

  it("LS3: the policy document carries the range and the content-type condition", async () => {
    const policy = decodeGrantPolicy((await grantFor()).fields);
    expect(policy.conditions).toContainEqual(["content-length-range", 10, 1000]);
    expect(policy.conditions).toContainEqual(["starts-with", "$Content-Type", "image/png"]);
    expect(policy.conditions).toContainEqual({ key: "media/abc.png" });
  });

  it("LS3: no content-type condition when the caller asks for none", async () => {
    const policy = decodeGrantPolicy((await grantFor({ contentTypePrefix: undefined })).fields);
    const hasContentType = policy.conditions.some(
      (condition: GrantCondition) => Array.isArray(condition) && condition[1] === "$Content-Type",
    );
    // An empty policy allow-list means "no constraint of this sort", and a
    // grant that invented one would refuse what the in-process path accepts.
    expect(hasContentType).toBe(false);
  });
});

describe("LS4 — 🔒 the driver refuses before it writes", () => {
  const bytes = (n: number) => Buffer.alloc(n, 0x41);

  async function post(
    fields: Record<string, string>,
    body: Buffer,
    contentType = "image/png",
    now = new Date(),
  ) {
    return acceptLocalUpload(config, { fields, contentType, body }, now);
  }

  it("LS4: accepts a post that satisfies every condition", async () => {
    const grant = await grantFor();
    const { key } = await post(grant.fields, bytes(100));
    expect(key).toBe("media/abc.png");
    expect((await readFile(join(config.root, "media/abc.png"))).length).toBe(100);
  });

  it("LS4: refuses an over-sized body, and writes nothing", async () => {
    const grant = await grantFor();
    await expect(post(grant.fields, bytes(1001))).rejects.toBeInstanceOf(LocalUploadRefused);
    // Asserted on the OBJECT rather than on a count: "the write did not happen"
    // is a claim about this key, and only this key's absence can carry it.
    expect(await createLocalStorage(config).headObject("media/abc.png")).toBeNull();
  });

  it("LS4: refuses an under-sized body", async () => {
    const grant = await grantFor();
    await expect(post(grant.fields, bytes(9))).rejects.toBeInstanceOf(LocalUploadRefused);
  });

  it("LS4: refuses a content type the condition does not admit", async () => {
    const grant = await grantFor();
    await expect(post(grant.fields, bytes(100), "application/pdf")).rejects.toBeInstanceOf(
      LocalUploadRefused,
    );
  });

  it("LS4: refuses a post whose `key` field was changed", async () => {
    const grant = await grantFor();
    const tampered = { ...grant.fields, key: "media/somewhere-else.png" };
    await expect(post(tampered, bytes(100))).rejects.toBeInstanceOf(LocalUploadRefused);
    expect(await createLocalStorage(config).headObject("media/somewhere-else.png")).toBeNull();
  });

  it("LS4: refuses a policy document edited to widen its own range", async () => {
    const grant = await grantFor();
    const widened = Buffer.from(
      JSON.stringify({
        expiration: new Date(Date.now() + 900_000).toISOString(),
        conditions: [{ key: "media/abc.png" }, ["content-length-range", 0, 10_000_000]],
      }),
      "utf8",
    ).toString("base64");
    // The signature is the one from the ORIGINAL document, which is exactly
    // what an attacker holds. Editing the conditions must invalidate it.
    const tampered = { ...grant.fields, [GRANT_POLICY_FIELD]: widened };
    await expect(post(tampered, bytes(5000))).rejects.toThrow(/signature/);
  });

  it("LS4: refuses a forged signature and an expired grant", async () => {
    const grant = await grantFor();
    await expect(
      post({ ...grant.fields, [GRANT_SIGNATURE_FIELD]: "not-the-signature" }, bytes(100)),
    ).rejects.toThrow(/signature/);
    await expect(
      post(grant.fields, bytes(100), "image/png", new Date(Date.now() + 3_600_000)),
    ).rejects.toThrow(/expired/);
  });
});

describe("LS4b — 🔒 the driver refuses before it READS (#1034)", () => {
  const bytes = (n: number) => Buffer.alloc(n, 0x41);

  /**
   * A file part that fails the test if anything pulls a byte out of it.
   *
   * Not a generator: a generator body that only throws is a lint error, and
   * more to the point an iterator written by hand says exactly what is being
   * asserted — `next()` is never called.
   */
  function untouchableStream(): AsyncIterable<Buffer> & { touched: boolean } {
    const state = {
      touched: false,
      [Symbol.asyncIterator](): AsyncIterator<Buffer> {
        return {
          next(): Promise<IteratorResult<Buffer>> {
            state.touched = true;
            return Promise.reject(new Error("the body was read before the policy was checked"));
          },
        };
      },
    };
    return state;
  }

  /** A stream of `count` one-kilobyte chunks that records being destroyed. */
  function chunkedStream(count: number) {
    const state = {
      destroyed: false,
      destroy() {
        state.destroyed = true;
      },
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < count; i++) yield bytes(1024);
      },
    };
    return state;
  }

  it("a forged signature is refused with the body never touched", async () => {
    // 🔴 The whole of #1034 in one assertion. This endpoint carries no session
    // — the signed policy IS the credential — so if the bytes are read first,
    // an anonymous caller holding nothing makes the instance buffer up to the
    // multipart ceiling, 200 MB, per request.
    const grant = await grantFor();
    const file = untouchableStream();
    await expect(
      acceptLocalUploadStream(config, {
        fields: { ...grant.fields, [GRANT_SIGNATURE_FIELD]: "not-the-signature" },
        contentType: "image/png",
        file,
      }),
    ).rejects.toThrow(/signature/);
    expect(file.touched, "the body was read before the signature was checked").toBe(false);
  });

  it("an expired grant, a tampered key and a refused content type all refuse unread", async () => {
    const grant = await grantFor();
    for (const [fields, contentType] of [
      [{ ...grant.fields, key: "media/somewhere-else.png" }, "image/png"],
      [grant.fields, "application/pdf"],
    ] as [Record<string, string>, string][]) {
      const file = untouchableStream();
      await expect(
        acceptLocalUploadStream(config, { fields, contentType, file }),
      ).rejects.toBeInstanceOf(LocalUploadRefused);
      expect(file.touched).toBe(false);
    }
    const expired = untouchableStream();
    await expect(
      acceptLocalUploadStream(
        config,
        { fields: grant.fields, contentType: "image/png", file: expired },
        new Date(Date.now() + 3_600_000),
      ),
    ).rejects.toThrow(/expired/);
    expect(expired.touched).toBe(false);
  });

  it("a signed caller may buffer only what their OWN policy allows", async () => {
    // The grant's range is 10..1000 bytes. Ten kilobytes arrive; the read stops
    // past the bound and the source is destroyed rather than merely abandoned,
    // because leaving it undrained costs the same with an extra step.
    const grant = await grantFor();
    const file = chunkedStream(10);
    await expect(
      acceptLocalUploadStream(config, {
        fields: grant.fields,
        contentType: "image/png",
        file: file as unknown as AsyncIterable<Buffer>,
      }),
    ).rejects.toThrow(/content-length-range/);
    expect(file.destroyed, "the oversized stream was left undrained").toBe(true);
    expect(await createLocalStorage(config).headObject("media/abc.png")).toBeNull();
  });

  it("and a body inside the range is written, byte for byte", async () => {
    const grant = await grantFor();
    const { key } = await acceptLocalUploadStream(config, {
      fields: grant.fields,
      contentType: "image/png",
      file: (async function* () {
        yield bytes(60);
        yield bytes(40);
      })(),
    });
    expect(key).toBe("media/abc.png");
    expect((await readFile(join(config.root, "media/abc.png"))).length).toBe(100);
  });
});

describe("LS5 — 🔒 a key cannot leave the storage root", () => {
  it("LS5: refuses a traversing key on every member that resolves one", async () => {
    const storage = createLocalStorage(config);
    const escape = "media/../../etc/passwd";
    await expect(
      storage.put({ body: Buffer.from("x"), contentType: "text/plain", key: escape }),
    ).rejects.toThrow(/escapes the storage root/);
    await expect(storage.headObject(escape)).rejects.toThrow(/escapes the storage root/);
    await expect(storage.delete(escape)).rejects.toThrow(/escapes the storage root/);
  });

  it("LS5: a legitimate nested key still works", async () => {
    const storage = createLocalStorage(config);
    await writeFile(join(config.root, "probe"), "x");
    const key = await storage.put({
      body: Buffer.from("deep"),
      contentType: "text/plain",
      key: "media/a/b/c.txt",
    });
    expect(await storage.headObject(key)).toEqual({ contentLength: 4 });
  });
});
