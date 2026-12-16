import { readFileSync } from "node:fs";
import { parse as parseDotenv } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createS3Storage,
  uploadUrlFor,
  type S3StorageConfig,
} from "../../src/lib/storage/s3-storage.js";
import type { MediaStorage, UploadGrant } from "../../src/lib/storage/media-storage.js";

/**
 * 🔒 The grant's conditions, enforced by REAL storage (M60 T60.3 AC 1, 2, 3).
 *
 * ## Why this file exists at all
 *
 * D60.2 says the conditions must be enforced by the provider, not by us, and
 * #202 says a mocked presign proves nothing about that. It is right. A fake
 * that refuses an over-sized post proves the fake refuses it; the question is
 * whether Contabo does, and the only instrument that answers it is Contabo.
 *
 * ## The trap this file was written around
 *
 * Every assertion below is paired with the ACCEPTED case, and asserts the S3
 * error CODE rather than "not 2xx" — because during T60.3 the first live probe
 * returned `401 {"message":"Unauthorized"}` for all six posts, valid one
 * included. `createPresignedPost` builds its URL from the bucket NAME, and
 * Contabo addresses a bucket as `<account>:<bucket>`; the gateway refused the
 * lot. A suite that only checked "the bad post was refused" would have gone
 * green against a URL that refuses everything, and would have retired the
 * milestone's most important question while measuring nothing.
 *
 * So: the discrimination is the evidence. `uploadUrlFor` carries the fix and
 * the measurement.
 *
 * ## Opting in, and why it is not automatic
 *
 * ```
 * M60_LIVE_STORAGE=1 npx vitest run test/integration/media-direct-upload-live.test.ts
 * ```
 *
 * The suite is hermetic on purpose: `vitest.config.ts` supplies dummy S3
 * configuration to every worker precisely so no test can reach a real bucket by
 * accident. This file does not undo that. It runs only on an explicit
 * `M60_LIVE_STORAGE=1`, and when it does it reads `.env` itself rather than
 * `process.env` — which the hermetic values have already shadowed. A run that
 * writes to somebody's bucket has to be asked for in words.
 *
 * Without the opt-in it skips, and it says so in a test NAME rather than in a
 * comment, so the reporter line for the run states that AC 1-3 were not
 * verified there. It is not mocked and not approximated — #202's test note says
 * to stop and say so instead, because a green AC 1 that was never enforced is
 * worse than a missing one.
 *
 * Scenario-first, all against one grant for a 10..1000-byte `image/png`:
 *   LV1. an over-sized post is refused — `EntityTooLarge`.
 *   LV2. an under-sized post is refused — `EntityTooSmall`.
 *   LV3. a post whose Content-Type the condition does not admit is refused.
 *   LV4. a post with a rewritten `key` field is refused, and nothing is written
 *        at EITHER key (AC 3).
 *   LV5. an expired grant is refused (AC 2).
 *   LV6. 🔴 the control: a compliant post is ACCEPTED, and storage holds the
 *        bytes. Without this the five above mean nothing.
 *   LV7. 🔒 the grant, serialised, carries no configured credential (AC 6, at
 *        the driver; asserted again at the endpoint in T60.3's own suite).
 */

/** S3's own field name for the base64 policy document a POST is signed over. */
const GRANT_POLICY_DOCUMENT_FIELD = "Policy";

const REQUIRED = [
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_PUBLIC_BASE_URL",
] as const;

/** `.env` as written on disk — NOT `process.env`, which the suite has replaced. */
function realConfig(): S3StorageConfig | undefined {
  let file: Record<string, string>;
  try {
    file = parseDotenv(readFileSync(".env", "utf8"));
  } catch {
    return undefined;
  }
  if (REQUIRED.some((key) => !file[key])) return undefined;
  return {
    endpoint: file.S3_ENDPOINT!,
    region: file.S3_REGION!,
    bucket: file.S3_BUCKET!,
    accessKeyId: file.S3_ACCESS_KEY_ID!,
    secretAccessKey: file.S3_SECRET_ACCESS_KEY!,
    forcePathStyle: file.S3_FORCE_PATH_STYLE !== "false",
    publicBaseUrl: file.S3_PUBLIC_BASE_URL!,
    ...(file.S3_UPLOAD_URL ? { uploadUrl: file.S3_UPLOAD_URL } : {}),
  };
}

const optedIn = process.env.M60_LIVE_STORAGE === "1";
const real = optedIn ? realConfig() : undefined;
const live = real !== undefined;

it(
  live
    ? "live storage checks are ENABLED for this run (M60 T60.3 AC 1/2/3)"
    : optedIn
      ? "🔴 live storage checks SKIPPED — M60_LIVE_STORAGE=1 but `.env` has no complete S3 configuration, so M60 T60.3 AC 1/2/3 are UNVERIFIED here"
      : "🔴 live storage checks SKIPPED — set M60_LIVE_STORAGE=1 to run them; M60 T60.3 AC 1/2/3 are UNVERIFIED in this run",
  () => {
    // Deliberately assertion-free about the bucket. Its whole job is to put the
    // state of AC 1-3 into the reporter's output, where a skipped `describe`
    // block would put nothing a reader would notice.
    expect(typeof live).toBe("boolean");
  },
);

describe.skipIf(!live)("🔒 a grant's conditions, enforced by the provider", () => {
  let config: S3StorageConfig;
  let storage: MediaStorage;
  const written: string[] = [];
  const stamp = Date.now();
  const KEY = `media/m60-live-${stamp}.bin`;
  const ELSEWHERE = `media/m60-live-elsewhere-${stamp}.bin`;

  let grant: UploadGrant;

  beforeAll(async () => {
    config = real!;
    storage = createS3Storage(config);
    grant = await storage.createUploadGrant({
      key: KEY,
      minBytes: 10,
      maxBytes: 1000,
      contentTypePrefix: "image/png",
      expiresInSeconds: 900,
    });
  });

  afterAll(async () => {
    // Leave the bucket as it was found. A key that was never written deletes
    // without complaint, so both are attempted.
    for (const key of [...written, KEY, ELSEWHERE]) {
      await storage.delete(key).catch(() => undefined);
    }
  });

  /** Post a multipart body the way a browser would, and report what S3 said. */
  async function post(
    fields: Record<string, string>,
    body: Buffer,
    contentType: string,
    keyOverride?: string,
  ): Promise<{ status: number; code: string }> {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      form.append(name, keyOverride !== undefined && name === "key" ? keyOverride : value);
    }
    // After the signed fields and BEFORE the file, which is the order S3
    // evaluates: anything sent after the file part is ignored.
    form.append("Content-Type", contentType);
    form.append("file", new Blob([new Uint8Array(body)], { type: contentType }), "probe.bin");

    const response = await fetch(grant.url, { method: "POST", body: form });
    const text = await response.text();
    return { status: response.status, code: text.match(/<Code>([^<]+)<\/Code>/)?.[1] ?? "" };
  }

  const bytes = (n: number): Buffer => Buffer.alloc(n, 0x41);

  it("LV6 🔴 the control: a compliant post is ACCEPTED and the bytes are stored", async () => {
    const result = await post(grant.fields, bytes(100), "image/png");
    expect(result.status).toBe(204);
    written.push(KEY);

    // Read back through `headObject`, so what is asserted is that storage
    // holds 100 bytes under this key — not that a request returned 204.
    expect((await storage.headObject(KEY))?.contentLength).toBe(100);
  });

  it("LV1 AC 1: an over-sized post is refused by STORAGE, with EntityTooLarge", async () => {
    const result = await post(grant.fields, bytes(2000), "image/png");
    expect(result.status).toBe(400);
    // The code, not just the status: it names the condition that refused, which
    // is what makes this a measurement of `content-length-range` rather than of
    // "something went wrong".
    expect(result.code).toBe("EntityTooLarge");
  });

  it("LV2: an under-sized post is refused with EntityTooSmall", async () => {
    const result = await post(grant.fields, bytes(5), "image/png");
    expect(result.status).toBe(400);
    expect(result.code).toBe("EntityTooSmall");
  });

  it("LV3: a Content-Type the condition does not admit is refused", async () => {
    const result = await post(grant.fields, bytes(100), "application/pdf");
    expect(result.status).toBe(403);
    expect(result.code).toBe("AccessDenied");
  });

  it("LV4 AC 3: a rewritten `key` is refused, and nothing is written at either key", async () => {
    const result = await post(grant.fields, bytes(100), "image/png", ELSEWHERE);
    expect(result.status).toBe(403);
    expect(result.code).toBe("AccessDenied");

    // The claim is about the BUCKET, not about the response: a grant that let a
    // caller choose its own key would be a write primitive over the whole
    // store, and the only way to see that is to look where it would have landed.
    expect(await storage.headObject(ELSEWHERE)).toBeNull();
  });

  it("LV5 AC 2: an expired grant is refused", async () => {
    const expiring = await storage.createUploadGrant({
      key: `media/m60-live-expired-${stamp}.bin`,
      minBytes: 1,
      maxBytes: 1000,
      expiresInSeconds: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 2_500));

    const form = new FormData();
    for (const [name, value] of Object.entries(expiring.fields)) form.append(name, value);
    form.append("Content-Type", "image/png");
    form.append("file", new Blob([new Uint8Array(bytes(100))], { type: "image/png" }), "p.bin");
    const response = await fetch(expiring.url, { method: "POST", body: form });

    expect(response.status).toBe(403);
    expect(await storage.headObject(expiring.key)).toBeNull();
  }, 20_000);

  it("LV7 🔒 AC 6: the grant carries no long-lived credential", () => {
    const serialised = JSON.stringify(grant);
    // Matched against the SECRET itself rather than a list of field names, so a
    // field added later that happens to carry one fails here.
    expect(serialised).not.toContain(config.secretAccessKey);

    // The access key ID **is** in the grant, in `X-Amz-Credential`, and that is
    // SigV4 working rather than a leak: the id says which key signed, and
    // signing needs the secret, which is not here. Written as a positive
    // assertion rather than left out, because "no credential appears" is the
    // kind of claim a later reader tightens into `not.toContain(accessKeyId)`
    // — which would fail for a correct grant and be "fixed" by weakening the
    // secret check beside it.
    expect(serialised).toContain(config.accessKeyId);
    // What bounds the id's presence: the signature covers one policy document,
    // for one key, with an expiry. Holding it lets somebody do exactly what the
    // grant describes, once the conditions are met, until it expires.
    expect(grant.fields[GRANT_POLICY_DOCUMENT_FIELD]).toBeTruthy();
    expect(grant.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(grant.expiresAt.getTime()).toBeLessThan(Date.now() + 3_600_000);
  });

  it("the grant is posted to the bucket's own URL, not the SDK's", () => {
    // The regression that produced `401 Unauthorized` for every post above.
    // Pinned here rather than left implicit, because it fails silently in the
    // one direction that looks like success.
    expect(grant.url).toBe(uploadUrlFor(config) ?? grant.url);
    expect(grant.url).not.toBe(`${config.endpoint}/${config.bucket}`);
  });
});
