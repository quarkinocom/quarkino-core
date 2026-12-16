import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * "Would this file be accepted, and why not" (M56 T56.3, #213).
 *
 * The parity between this and the real upload is asserted in
 * `test/unit/policy-enforcement.test.ts`, where both paths can be called
 * directly. What is asserted here is what only the endpoint can be wrong
 * about: the gate, the validation, the 404, the locale, and that the answer
 * says which check it could not run.
 */

describe("POST /admin/upload-policies/:id/simulate", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const makePolicy = () =>
    prisma.uploadPolicy.create({
      data: {
        key: `simulated_${Math.floor(Math.random() * 1e9)}`,
        name: "Passport scans",
        minFiles: 0,
        maxFiles: 1,
        minBytes: 0,
        maxBytes: 2_000_000,
        allowedMimeTypes: ["image/png"],
        allowedExtensions: ["png"],
        allowedKinds: ["IMAGE"],
        isPrivate: true,
      },
    });

  const simulate = (
    cookie: string | undefined,
    id: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method: "POST",
      url: `/admin/upload-policies/${id}/simulate`,
      payload: body,
      headers: { ...(cookie ? { cookie } : {}), ...headers },
    });

  const png = { declaredMime: "image/png", originalName: "photo.png", sizeBytes: 4_096 };

  // ---------------------------------------------------------------------------
  // 🔒 The gate.
  // ---------------------------------------------------------------------------

  it("refuses a guest", async () => {
    const policy = await makePolicy();
    expect((await simulate(undefined, policy.id, png)).statusCode).toBe(401);
  });

  it("refuses a signed-in customer", async () => {
    const policy = await makePolicy();
    const user = await asUser(app);
    expect((await simulate(user.cookie, policy.id, png)).statusCode).toBe(403);
  });

  it("refuses an operator without `media:manage`", async () => {
    const policy = await makePolicy();
    const operator = await asAdminWithout(app, "media:manage");
    expectError(await simulate(operator.cookie, policy.id, png), 403);
  });

  // ---------------------------------------------------------------------------
  // The answer.
  // ---------------------------------------------------------------------------

  it("accepts a file every rule allows, and still names what it could not check", async () => {
    const policy = await makePolicy();
    const admin = await asAdmin(app, ["media:manage"]);

    const response = await simulate(admin.cookie, policy.id, png);

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.accepted).toBe(true);
    expect(body.refusal).toBeNull();
    // 🔒 On an ACCEPTED answer especially: this is where an unnamed omission
    // would be read as a guarantee.
    expect(body.checksNotEvaluated.map((check: { key: string }) => check.key)).toEqual([
      "upload.content_mismatch",
    ]);
    expect(body.checksNotEvaluated[0].message).not.toBe("upload.content_mismatch");
  });

  it("refuses with the key AND the parameters the real upload would carry", async () => {
    const policy = await makePolicy();
    const admin = await asAdmin(app, ["media:manage"]);

    const body = (await simulate(admin.cookie, policy.id, { ...png, sizeBytes: 9_000_000 })).json();

    expect(body.accepted).toBe(false);
    expect(body.refusal.key).toBe("upload.too_large");
    // The rendered sentence carries the number, and the number is the REAL
    // ceiling. A key resolved without its params reads "the file is too large"
    // with a blank where the limit should be, which is a worse answer than the
    // refusal itself — and a rounded one reads worse still, because the
    // operator believes it. This policy's 2 000 000 bytes is 1.9 MB, and it
    // used to render "2 MB": larger than the real limit, so re-exporting at
    // 1.95 MB would have been refused by the same sentence (#1026).
    expect(body.refusal.message).toContain("1.9 MB");
  });

  it("names the extension rule when that is the one that refuses", async () => {
    const policy = await makePolicy();
    const admin = await asAdmin(app, ["media:manage"]);

    const body = (
      await simulate(admin.cookie, policy.id, { ...png, originalName: "photo.jpeg" })
    ).json();

    // Which rule refused, not merely that something did: the policy also names
    // a MIME list and a kind list, and an operator asking "why not" gets a
    // different fix for each.
    expect(body.refusal.key).toBe("upload.extension_not_allowed");
  });

  // ---------------------------------------------------------------------------
  // Validation and the 404.
  // ---------------------------------------------------------------------------

  it("is a 404 for an unknown policy, and does not become a probe for which ids exist", async () => {
    const admin = await asAdmin(app, ["media:manage"]);

    const missing = await simulate(admin.cookie, "upl_does_not_exist", png);
    expectError(missing, 404);

    const real = await makePolicy();
    const forbidden = await asAdminWithout(app, "media:manage");
    // An operator who may not simulate gets 403 for a REAL id and 403 for a
    // fake one — the gate runs before the lookup, so neither answer says
    // whether the id exists.
    expect((await simulate(forbidden.cookie, real.id, png)).statusCode).toBe(
      (await simulate(forbidden.cookie, "upl_does_not_exist", png)).statusCode,
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ["a negative size", { ...png, sizeBytes: -1 }],
    ["a fractional size", { ...png, sizeBytes: 1.5 }],
    ["an empty filename", { ...png, originalName: "" }],
    ["a media type that is not one", { ...png, declaredMime: "png" }],
    ["an unknown property", { ...png, maxBytes: 10 }],
  ])("refuses %s rather than coercing it", async (_label, body) => {
    const policy = await makePolicy();
    const admin = await asAdmin(app, ["media:manage"]);

    const response = await simulate(admin.cookie, policy.id, body);

    // A negative size compared against a ceiling silently answers "yes".
    expect([400, 422]).toContain(response.statusCode);
  });

  it("🌍 answers in the negotiated locale", async () => {
    const policy = await makePolicy();
    const admin = await asAdmin(app, ["media:manage"]);

    const english = await simulate(admin.cookie, policy.id, { ...png, sizeBytes: 9_000_000 });
    const persian = await simulate(
      admin.cookie,
      policy.id,
      { ...png, sizeBytes: 9_000_000 },
      { "accept-language": "fa" },
    );

    expect(persian.headers["content-language"]).toBe("fa");
    // On the bytes: the code path being right is not the same as the operator
    // reading a different sentence.
    expect(persian.json().refusal.message).not.toBe(english.json().refusal.message);
    expect(persian.json().refusal.key).toBe(english.json().refusal.key);
  });

  it("stores nothing — asking a question is not an upload", async () => {
    const policy = await makePolicy();
    const admin = await asAdmin(app, ["media:manage"]);

    await simulate(admin.cookie, policy.id, png);

    expect(await prisma.asset.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { targetId: policy.id } })).toBe(0);
  });
});
