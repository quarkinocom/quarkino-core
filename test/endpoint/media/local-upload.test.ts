import { readFile, mkdtemp } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// Before the app is built, because `@fastify/rate-limit` reads the ceiling once
// at boot. Five, not the default hundred: scenario R1 has to actually trip the
// limiter, and a hundred multipart posts to prove one status code is a minute
// of wall clock for nothing. Every other scenario gets its own address (see
// `remote`), so five is a ceiling no scenario but R1 can reach.
process.env.RATE_LIMIT_MAX = "5";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { createLocalStorage, LOCAL_UPLOAD_PATH } =
  await import("../../../src/lib/storage/local-storage.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
// The catalogues themselves, not a copy of their strings: a scenario that
// asserted the English sentence would go green against a catalogue returning
// English for every locale, which is the defect #1038 is about.
const { enMedia: enMessages } = await import("../../../src/i18n/messages/en/media.js");
const { faMedia: faMessages } = await import("../../../src/i18n/messages/fa/media.js");
const { expectObjectStored, expectPersisted, expectRowCount } =
  await import("../../helpers/round-trip.js");

/**
 * `POST /media/uploads/local` — this instance standing in for a bucket (M60
 * T60.7, #50; endpoint QA T30.176, #789).
 *
 * Scenarios and the reasoning behind them:
 * `docs/endpoints/scenarios/media/POST_media_uploads_local.md`.
 *
 * ## What this endpoint is, and why it has no session
 *
 * The signed policy document IS the credential, exactly as it is on S3. Holding
 * one lets a caller write ONE object, under a key the server chose, inside
 * conditions the server set, until it expires. Requiring a session on top would
 * make the two modes disagree about who may upload, and the whole claim of the
 * mode flag is that they do not.
 *
 * That re-points three classes rather than excusing them. `unauth` here is a
 * post with no `Policy` at all and a post with a forged `Signature`; `forbidden`
 * is a holder of a real capability reaching past its edges; and `ownership` —
 * which has no owner because it has no actor — is grant A aimed at grant B's
 * key, with two real grants rather than one grant and an edited field.
 *
 * Scenario-first:
 *   LU1. the mode gate: on an instance running `direct` this path is not an
 *        endpoint that refuses — it is one that does not exist.
 *   LU2. a post that satisfies the grant is accepted and the bytes are on disk,
 *        for two different grants, and NO row is written anywhere.
 *   LU3. 🔒 a tampered key, a body under and over the range, a content type
 *        outside the prefix, an expired window, a forged signature, a missing
 *        credential and another grant's key are each refused, and nothing is
 *        written.
 *   LU4. 🔒 the refusal names the condition and nothing else — the conditions
 *        came from this server, so naming one discloses only what it handed the
 *        caller — and it says so in the reader's language.
 *   LU5. the route re-implements no condition (AC 5).
 *   R1.  the tier's 429 is the house envelope.
 */

/**
 * 🔴 The hermetic env's `JWT_SECRET` (`test/setup/hermetic-env.ts`), which is
 * what `readLocalConfigFromEnv()` signs with inside the route.
 *
 * Restated here because the grants are minted by THIS file, and asserted below
 * rather than trusted: if the two ever diverged, every refusal scenario in LU3
 * would still be 403 — on `signature`, not on the condition it is named for —
 * and this file would report a clean pass while testing one branch eight times.
 */
const SECRET = "test-jwt-secret-0000000000000000000000000000";

let app: FastifyInstance;
let root: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

const ORIGINAL_ENV = { ...process.env };

/**
 * A fresh address per TEST, not per request.
 *
 * The limiter's store is in memory under `NODE_ENV=test` and lives as long as
 * the app, which `beforeAll` builds once for the file — so counters survive
 * `resetDatabase`. With the ceiling at five, two scenarios sharing an address
 * would put the 429 on whichever one ran second, which reads exactly like
 * flake. R1 holds one address still on purpose; everything else gets its own.
 */
let remote = "";
let addressCounter = 0;

beforeEach(async () => {
  await resetDatabase();
  root = await mkdtemp(join(tmpdir(), "m60-route-"));
  process.env.MEDIA_STORAGE_MODE = "in_process";
  process.env.MEDIA_LOCAL_ROOT = root;
  addressCounter += 1;
  remote = `10.176.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`;
  vi.clearAllMocks();
});

afterEach(() => {
  // Restored rather than deleted: this worker runs other files after this one,
  // and a mode left behind would make them measure a deployment shape nobody
  // chose — which is the same failure `resolveStorageMode` refuses to make.
  process.env.MEDIA_STORAGE_MODE = ORIGINAL_ENV.MEDIA_STORAGE_MODE;
  process.env.MEDIA_LOCAL_ROOT = ORIGINAL_ENV.MEDIA_LOCAL_ROOT;
});

interface GrantOptions {
  key?: string;
  minBytes?: number;
  maxBytes?: number;
  contentTypePrefix?: string;
  expiresInSeconds?: number;
}

/** A grant from the real driver — by default a 10..1000 byte PNG under a fixed key. */
function grantFor(options: GrantOptions = {}) {
  return createLocalStorage({
    root,
    publicBaseUrl: "https://cdn.test/objects",
    uploadUrl: `http://localhost:4000${LOCAL_UPLOAD_PATH}`,
    signingSecret: SECRET,
  }).createUploadGrant({
    key: options.key ?? "media/route.png",
    minBytes: options.minBytes ?? 10,
    maxBytes: options.maxBytes ?? 1000,
    contentTypePrefix: options.contentTypePrefix ?? "image/png",
    expiresInSeconds: options.expiresInSeconds ?? 900,
  });
}

/** A multipart body with the grant's fields FIRST and the file last. */
function multipart(fields: Record<string, string>, body: Buffer, contentType = "image/png") {
  const boundary = "----m60boundary";
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
    ),
    body,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const bytes = (n: number) => Buffer.alloc(n, 0x41);

/** Post a grant's fields and a body, from this test's own address. */
function post(
  fields: Record<string, string>,
  body: Buffer,
  opts: { contentType?: string; headers?: Record<string, string> } = {},
) {
  const part = multipart(fields, body, opts.contentType);
  return app.inject({
    method: "POST",
    url: LOCAL_UPLOAD_PATH,
    remoteAddress: remote,
    ...part,
    headers: { ...part.headers, ...(opts.headers ?? {}) },
  });
}

/** `true` when nothing lives at `key` under this test's storage root. */
async function absent(key: string): Promise<boolean> {
  try {
    await readFile(join(root, key));
    return false;
  } catch {
    return true;
  }
}

describe("POST /media/uploads/local — the fixture's own credential", () => {
  it("🔴 signs with the same secret the route verifies with", async () => {
    // Without this, a divergence would turn every LU3 scenario into a
    // `signature` refusal wearing the name of the condition it meant to prove.
    expect(process.env.JWT_SECRET).toBe(SECRET);
    const grant = await grantFor();
    expect(Object.keys(grant.fields).sort()).toEqual(["Policy", "Signature", "key"]);
  });
});

describe("POST /media/uploads/local — 🔒 the mode gate", () => {
  it("answers 404 in the house envelope on an instance running direct-to-storage", async () => {
    process.env.MEDIA_STORAGE_MODE = "direct";
    const grant = await grantFor();
    const res = await post(grant.fields, bytes(100));
    // A 404 rather than a 400, a 403 or a 503: on such an instance the path is
    // not an endpoint that refuses, and answering anything else is a free
    // answer to "which shape is this deployment running", handed to a caller
    // who has proved nothing.
    expectError(res, 404, "NOT_FOUND");
    expect(await absent("media/route.png")).toBe(true);
  });
});

describe("POST /media/uploads/local — the happy path", () => {
  it("accepts a post that satisfies every condition and writes the object", async () => {
    const grant = await grantFor();
    const res = await post(grant.fields, bytes(100));

    expect(res.statusCode).toBe(204);
    expect(res.headers["x-object-key"]).toBe("media/route.png");
    // Asserted on the FILE, not on the response. A 204 says the handler
    // returned; only the bytes on disk say the upload happened.
    await expectObjectStored(root, "media/route.png", { bytes: 100 });
  });

  it("a second grant lands under ITS key, with its own range and type", async () => {
    // The second input the `happy` class asks for, and not a restatement of the
    // first: it moves the key, the range and the content type together, so a
    // handler that had hard-coded any one of them from the first scenario
    // fails here rather than in production.
    const grant = await grantFor({
      key: "media/nested/second.jpg",
      minBytes: 500,
      maxBytes: 2000,
      contentTypePrefix: "image/jpeg",
    });
    const res = await post(grant.fields, bytes(700), { contentType: "image/jpeg" });

    expect(res.statusCode).toBe(204);
    await expectObjectStored(root, "media/nested/second.jpg", { bytes: 700 });
    expect(await absent("media/route.png")).toBe(true);
  });

  it("writes NO row — the asset exists only after confirm", async () => {
    // The round-trip this endpoint owes, in its negative form, and the thing
    // that actually separates it from `POST /admin/media/uploads/{id}/confirm`:
    // it is unauthenticated and has no database at all. The grant row is
    // created here so the assertion has something that COULD change — a count
    // of zero against a table nothing ever wrote to would pass whatever the
    // handler did.
    const grant = await grantFor();
    // By key, not by the id the migration gave it: the reset restores system
    // policies by key, so a file that deleted them (the reference-data parity
    // tests do) leaves `default` under a new id for every file after it in the
    // same worker, and a literal `upl_default` failed on the foreign key.
    const policy = await prisma.uploadPolicy.findUniqueOrThrow({ where: { key: "default" } });
    const row = await prisma.uploadGrant.create({
      data: {
        organizationId: "org_root",
        uploadPolicyId: policy.id,
        storageKey: "media/route.png",
        declaredMimeType: "image/png",
        declaredSizeBytes: 100,
        originalName: "a.png",
        expiresAt: new Date(Date.now() + 900_000),
      },
    });

    expect((await post(grant.fields, bytes(100))).statusCode).toBe(204);

    await expectPersisted("uploadGrant", { id: row.id }, { status: "PENDING", confirmedAt: null });
    await expectRowCount("asset", {}, 0);
  });

  it("replay is permitted, and the second body wins", async () => {
    // Deliberate, not undefined — see the scenario document. S3 keeps no ledger
    // of redeemed policies either, and a local driver that refused a replay
    // would make the two shapes disagree about the one thing the mode flag
    // promises they agree on.
    const grant = await grantFor();
    expect((await post(grant.fields, bytes(100))).statusCode).toBe(204);
    expect((await post(grant.fields, Buffer.alloc(250, 0x42))).statusCode).toBe(204);

    await expectObjectStored(root, "media/route.png", Buffer.alloc(250, 0x42));
  });
});

describe("POST /media/uploads/local — 🔒 the driver refuses, and the route does not second-guess it", () => {
  it("refuses a post whose key field was changed, and writes nothing", async () => {
    const grant = await grantFor();
    const res = await post({ ...grant.fields, key: "media/somewhere-else.png" }, bytes(100));

    // The condition by name, not merely a 403. EVERY refusal on this endpoint
    // is a 403, so a status-only assertion cannot tell the branch it was
    // written for from the seven others — see the tripwire at the top of the
    // file, and § "What the sabotage found" in the scenario document.
    expect(expectError(res, 403, "FORBIDDEN").message).toContain("the condition key");
    expect(await absent("media/somewhere-else.png")).toBe(true);
    expect(await absent("media/route.png")).toBe(true);
  });

  it("🔒 refuses one grant's credential aimed at ANOTHER grant's key", async () => {
    // The `ownership` class, with no owner to name. Two real capabilities, both
    // minted by this server: holding one may not be turned into a write against
    // the other's object. Distinct from the scenario above — there the target
    // was a path nobody had authorised, and a handler could have refused it for
    // being unknown. Here it is a key this server itself chose.
    const mine = await grantFor({ key: "media/mine.png" });
    const theirs = await grantFor({ key: "media/theirs.png" });

    const res = await post({ ...mine.fields, key: theirs.key }, bytes(100));

    expect(expectError(res, 403, "FORBIDDEN").message).toContain("the condition key");
    expect(await absent("media/theirs.png")).toBe(true);
    expect(await absent("media/mine.png")).toBe(true);
  });

  it("refuses an over-sized body", async () => {
    const grant = await grantFor();
    const res = await post(grant.fields, bytes(1001));
    expect(expectError(res, 403, "FORBIDDEN").message).toContain("content-length-range");
    expect(await absent("media/route.png")).toBe(true);
  });

  it("refuses an under-sized body, with the same answer as an over-sized one", async () => {
    // Both directions, one condition, one message. The UX lens objected that a
    // human cannot tell which way they were wrong; that is the point — telling
    // them is telling them about their file, and the client holding the policy
    // already has the range.
    const grant = await grantFor();
    const res = await post(grant.fields, bytes(9));
    const envelope = expectError(res, 403, "FORBIDDEN");
    expect(envelope.message).toContain("content-length-range");
    expect(await absent("media/route.png")).toBe(true);
  });

  it("refuses a content type outside the grant's prefix", async () => {
    const grant = await grantFor();
    const res = await post(grant.fields, bytes(100), { contentType: "text/html" });
    const envelope = expectError(res, 403, "FORBIDDEN");
    expect(envelope.message).toContain("starts-with");
    expect(await absent("media/route.png")).toBe(true);
  });

  it("refuses a grant whose window has closed", async () => {
    const grant = await grantFor({ expiresInSeconds: -10 });
    const res = await post(grant.fields, bytes(100));
    const envelope = expectError(res, 403, "FORBIDDEN");
    expect(envelope.message).toContain("expired");
    expect(await absent("media/route.png")).toBe(true);
  });

  it("refuses a forged signature", async () => {
    const grant = await grantFor();
    // Same length as the real one, so the refusal is the comparison and not the
    // length check in front of it — `signatureMatches` returns false on a
    // length mismatch before `timingSafeEqual` ever runs.
    const forged = "x".repeat(grant.fields.Signature!.length);
    expect(forged).not.toBe(grant.fields.Signature);
    const res = await post({ ...grant.fields, Signature: forged }, bytes(100));
    // `the condition signature`, not merely `signature`: the missing-credential
    // refusal below says "missing policy or signature", and a substring check
    // for `signature` alone would not tell the two apart.
    expect(expectError(res, 403, "FORBIDDEN").message).toContain("the condition signature");
    expect(await absent("media/route.png")).toBe(true);
  });

  it("refuses a post carrying no credential at all", async () => {
    // This endpoint's `unauth`: not a missing bearer token, a missing POLICY.
    const res = await post({ key: "media/route.png" }, bytes(100));
    expect(expectError(res, 403, "FORBIDDEN").message).toContain("missing policy or signature");
    expect(await absent("media/route.png")).toBe(true);
  });

  it("refuses a multipart post carrying fields but no file", async () => {
    // The route's own guard, and the `validation` class for an endpoint that
    // declares no body schema: AJV never runs on `multipart/form-data`, so
    // there is no `details.fields` to name and the shape error is a plain 400.
    const grant = await grantFor();
    const boundary = "----m60boundary";
    const fieldsOnly = Object.entries(grant.fields)
      .map(
        ([name, value]) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      )
      .join("");
    const res = await app.inject({
      method: "POST",
      url: LOCAL_UPLOAD_PATH,
      remoteAddress: remote,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: `${fieldsOnly}--${boundary}--\r\n`,
    });
    expectError(res, 400, "BAD_REQUEST");
    expect(res.json<{ error: { message: string } }>().error.message).toContain("multipart");
    expect(await absent("media/route.png")).toBe(true);
  });

  it("answers a non-multipart post in the house envelope, in the reader's language (#1038)", async () => {
    // 🔴 This scenario used to assert the defect — 406 with the code
    // `BAD_REQUEST` and `"the request is not multipart"`, the plugin's literal
    // English string — with a note saying it becomes a 400 when #1038 lands.
    //
    // It became a 415, not the 400 the issue proposed. Both readings agreed the
    // 406 was wrong; 406 is "nothing I can produce satisfies your `Accept`",
    // which is not what happened. But 400 would have LEFT the split the issue
    // was about: `Content-Type: application/xml` on this same route is already
    // answered 415 by Fastify's own content-type check, so "send multipart"
    // would still have had two statuses depending on which wrong type a caller
    // guessed. 415 is the one sentence for the one fact, and it is the status
    // this route now declares.
    //
    // `request.file()` throws `FST_INVALID_MULTIPART_CONTENT_TYPE` before the
    // route's own `media.expected_multipart` guard is reached, so that key —
    // present in BOTH catalogues — could never reach a client. It is the message
    // now, resolved through the same catalogue as every other refusal.
    const post = (locale: string) =>
      app.inject({
        method: "POST",
        url: LOCAL_UPLOAD_PATH,
        remoteAddress: remote,
        headers: { "content-type": "application/json", "accept-language": locale },
        payload: {},
      });

    const fa = await post("fa");
    const faEnvelope = expectError(fa, 415, "UNSUPPORTED_MEDIA_TYPE");
    expect(fa.headers["content-language"]).toBe("fa");
    expect(faEnvelope.message).toBe(faMessages["media.expected_multipart"]);

    const en = await post("en");
    const enEnvelope = expectError(en, 415, "UNSUPPORTED_MEDIA_TYPE");
    expect(enEnvelope.message).toBe(enMessages["media.expected_multipart"]);
    // The two must differ, or "translated" is a claim the assertion cannot
    // distinguish from a catalogue that returns English for every locale.
    expect(faEnvelope.message).not.toBe(enEnvelope.message);
  });

  it("answers the OTHER wrong content type the same way (#1038)", async () => {
    // The assertion that makes the status choice mean something. `application/
    // json` reaches the multipart plugin — Fastify has a parser for it — and
    // `application/xml` does not, so Fastify's own content-type check refuses it
    // first. Two code paths, one fact: this endpoint does not accept that body.
    //
    // They answered 406 and 415 before, under one shared code (`BAD_REQUEST`),
    // which is the disagreement inverted — same code, different status, for the
    // same mistake. A scenario that only asserted the json case would have gone
    // green on a fix that moved it to 400 and left this one at 415.
    const res = await app.inject({
      method: "POST",
      url: LOCAL_UPLOAD_PATH,
      remoteAddress: remote,
      headers: { "content-type": "application/xml", "accept-language": "fa" },
      payload: "<upload/>",
    });
    expectError(res, 415, "UNSUPPORTED_MEDIA_TYPE");
    expect(res.headers["content-language"]).toBe("fa");
  });
});

describe("POST /media/uploads/local — 🔒 what the refusal says", () => {
  it("🔒 names the condition, not the file", async () => {
    const grant = await grantFor();
    const res = await post(grant.fields, bytes(1001));
    const envelope = expectError(res, 403, "FORBIDDEN");
    // The condition, because the server set it and the caller was handed it.
    expect(envelope.message).toContain("content-length-range");
    // Nothing about the bytes, and nothing about where they would have gone. A
    // message that described the file would make this an inspection oracle for
    // anybody holding one spent grant; one that named the root would hand out
    // the server's filesystem layout. Both halves matter — an assertion that
    // only checked the first stays green through "(got 1001 bytes)".
    const serialised = JSON.stringify(envelope);
    expect(serialised).not.toContain("1001");
    expect(serialised).not.toContain(root);
    expect(serialised).not.toContain(tmpdir());
    expectNoPii(envelope);
  });

  it("🌍 says it in the reader's language, with the condition name unchanged", async () => {
    const grant = await grantFor();
    const res = await post(grant.fields, bytes(1001), {
      headers: { "accept-language": "fa" },
    });
    const envelope = expectError(res, 403, "FORBIDDEN");
    expect(res.headers["content-language"]).toBe("fa");
    // Translated prose around an untranslated identifier: `{condition}` is a
    // token from the policy document the client is holding, and a localised
    // spelling of it would be a token that matches nothing the client has.
    expect(envelope.message).toContain("content-length-range");
    expect(envelope.message).toContain("فضای ذخیره‌سازی");
  });
});

describe("POST /media/uploads/local — AC 5: the route re-implements no condition", () => {
  it("evaluates nothing itself and calls the driver's own accept function", () => {
    // A claim about ABSENT code, so the test is structural — and weak, which is
    // written down rather than glossed: it would not catch a condition
    // re-implemented under a different spelling. What it does catch is the way
    // this actually regresses, which the operator lens found and #1034 records:
    // somebody adds "a quick size check before we buffer" at the route. That is
    // the right instinct aimed at the wrong layer, and it is D60.1's failure
    // arriving by the other door — two enforcers that drift the first time
    // either changes, while both look correct.
    const source = readFileSync(
      new URL("../../../src/controllers/media/local-upload.controller.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain("acceptLocalUpload");
    // The condition NAMES, and the two things a route would need to evaluate
    // one: the policy document itself and its expiry. None appears.
    for (const token of [
      "content-length-range",
      "starts-with",
      "expiration",
      "decodeGrantPolicy",
      "GRANT_POLICY_FIELD",
      "Date.parse",
    ]) {
      expect(source, `the route reaches for "${token}"`).not.toContain(token);
    }
    // No size comparison of its own, in any of the three spellings it would take.
    expect(source).not.toMatch(/\.length\s*[<>]/);
    expect(source).not.toMatch(/byteLength/);
    expect(source).not.toMatch(/maxBytes|minBytes/);
  });
});

describe("POST /media/uploads/local — the tier", () => {
  it("answers 429 in the house envelope past the ceiling", async () => {
    // `public-unauthenticated`, keyed by address (RATE-LIMITS.md). This file
    // sets the ceiling to five at module scope; the sixth post from one address
    // is the one that trips, and it must be the standard envelope rather than a
    // bare Fastify body.
    const grant = await grantFor();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await post(grant.fields, bytes(100))).statusCode);
    }
    expect(statuses.slice(0, 5)).toEqual([204, 204, 204, 204, 204]);
    const tripped = await post(grant.fields, bytes(100));
    expectError(tripped, 429, "RATE_LIMITED");
    expect(tripped.headers["retry-after"]).toBeDefined();
  });
});

describe("POST /media/uploads/local — 🔒 the body is read before the credential is", () => {
  it.skip("refuses an unsigned post WITHOUT consuming its body (#1034)", async () => {
    // Written as the behaviour that should hold, not the behaviour that does.
    //
    // `postLocalUpload` reads `await data.toBuffer()` — the whole file part,
    // into memory — and only then hands it to `acceptLocalUpload`, which checks
    // the signature first. So an anonymous caller holding NO credential can
    // make this instance buffer up to the multipart ceiling (`MAX_VIDEO_BYTES`,
    // 200 MB) before it is told it has none, at the `public-unauthenticated`
    // rate of `RATE_LIMIT_MAX` per minute per address.
    //
    // On the `direct` shape the provider refuses at the edge, so the two modes
    // do NOT agree here — which is the one claim the mode flag makes. Fixing it
    // means reading the policy fields before the file part (`request.parts()`)
    // and passing a per-request `fileSize` derived from the range, which is a
    // design change to a route two lanes touch. Skipped rather than rewritten:
    // a scenario rewritten until it passes is a lie that gets believed.
    const res = await post({ key: "media/route.png" }, bytes(4 * 1024 * 1024));
    expectError(res, 403, "FORBIDDEN");
  });
});
