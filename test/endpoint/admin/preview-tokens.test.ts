import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { asAdmin, asAdminWithout, type Actor } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";

/**
 * Preview links — mint, revoke and audit (M30 T30.81, #650).
 *
 * Two endpoints, and what makes them different from every other admin write on
 * this surface is that the output is a CREDENTIAL rather than a payload. The
 * preview read it unlocks takes no cookie, so the token is the whole of the
 * authentication, it lives fifteen minutes, and it can be forwarded to anybody.
 *
 * So no scenario here stops at the 201. Every mint follows its token to
 * `GET /content/{typeKey}/{slug}/preview` and asserts what comes back —
 * including the refusals, where the point is that nothing does.
 *
 * `test/integration/layout-preview-security.test.ts` owns all five acceptance
 * criteria at the service level (binding to one entry, revocation stopping a
 * link on the next request, the double revoke, the audit that omits the token,
 * and `no-store` + `noindex` per route) and
 * `test/integration/content-preview.test.ts` owns the mint/preview flow, the
 * unconfigured-secret case and the soft-deleted refusal. Neither is restated.
 * This file carries the wire contract and the status classes.
 *
 * One defect came out of it:
 *
 *   #983  an editor in one organisation can mint a WORKING preview link to
 *         another organisation's unpublished entry, and revoke theirs. Every
 *         other cross-tenant defect this round needs the actor to keep using
 *         their own session; this one produces something forwardable.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");

let app: FastifyInstance;
let editor: Actor;
let outsider: Actor;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  editor = await asAdmin(app, ["content:manage"]);
  outsider = await asAdminWithout(app, "content:manage");
});

const uid = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";

function call(
  method: "GET" | "POST",
  url: string,
  opts: { cookie?: string | undefined; headers?: Record<string, string> } = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : editor.cookie;
  return app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
  });
}

/** The storefront's preview read — no credentials, the token is the whole of it. */
const previewRead = (typeKey: string, slug: string, token: string) =>
  app.inject({
    method: "GET",
    url: `/content/${typeKey}/${slug}/preview?token=${encodeURIComponent(token)}`,
  });

/** The instance secret the signer needs; without it minting is refused. */
const configurePreview = () =>
  prisma.setting.create({
    data: {
      key: "content_preview_secret",
      group: "frontend",
      label: "preview secret",
      type: "TEXT",
      value: encryptSecret("test-preview-secret"),
    },
  });

async function routableType() {
  return prisma.contentType.create({
    data: { key: `t${uid()}`, name: "Landing", kind: "COLLECTION", isRoutable: true },
  });
}

async function draftEntry(
  contentTypeId: string,
  over: { organizationId?: string; deletedAt?: Date; status?: "DRAFT" | "PUBLISHED" } = {},
) {
  return prisma.entry.create({
    data: {
      contentTypeId,
      ...(over.organizationId ? { organizationId: over.organizationId } : {}),
      ...(over.deletedAt ? { deletedAt: over.deletedAt } : {}),
      title: "Unreleased",
      slug: `s${uid()}`,
      urlEncode: `u${uid()}`,
      status: over.status ?? "DRAFT",
      data: { secret: "NOT-YET-PUBLIC" },
    },
  });
}

const mint = (entryId: string, opts?: Parameters<typeof call>[2]) =>
  call("POST", `/admin/entries/${entryId}/preview-token`, opts);
const revoke = (entryId: string, opts?: Parameters<typeof call>[2]) =>
  call("POST", `/admin/entries/${entryId}/preview-token/revoke`, opts);
const tokenOf = (res: LightMyRequestResponse) => (res.json() as { token: string }).token;

/**
 * Rewrite the entry id inside a token, keeping the original signature.
 *
 * The payload is `base64url(JSON).hmac`, so this is what a caller who reads the
 * token and edits it would produce — which is the case AC1's second half is
 * about, and it is different from an invented token: the body is well-formed
 * and names a real entry.
 */
function repointToken(token: string, newEntryId: string, newSlug: string): string {
  const [body, signature] = token.split(".");
  const payload = JSON.parse(Buffer.from(body!, "base64url").toString("utf8")) as {
    e: string;
    s: string;
  };
  // BOTH, and the second one is the point. Rewriting only `e` leaves the token's
  // slug naming the original entry, so the read refuses on the slug comparison
  // and the signature is never consulted — a scenario that would pass with the
  // HMAC check deleted. Sabotaging `verifyPreviewToken` is what caught that.
  payload.e = newEntryId;
  payload.s = newSlug;
  return `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${signature}`;
}

/** An editor of an unrelated organisation — no root standing, no membership elsewhere. */
async function editorOfAnotherTenant() {
  const key = `org${uid()}`;
  const org = await prisma.organization.create({ data: { key, name: key } });
  const role = await prisma.role.create({ data: { key: `r${uid()}`, name: "R", level: 30 } });
  await prisma.roleCapability.create({ data: { roleId: role.id, capability: "content:manage" } });
  const user = await prisma.user.create({ data: { email: `x-${uid()}@x.test`, role: "ADMIN" } });
  await prisma.membership.create({
    data: { userId: user.id, organizationId: org.id, status: "ACTIVE", roleId: role.id },
  });
  await invalidateUser(user.id);
  return {
    org,
    headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}`, "x-organization": key },
  };
}

describe("POST /admin/entries/{id}/preview-token — a credential, not a payload", () => {
  it("mints a link for a draft, and the link works with no credentials at all", async () => {
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);

    const res = await mint(entry.id);
    expect(res.statusCode).toBe(201);
    const body = res.json() as { token: string; expiresInSeconds: number; url: string | null };
    expect(body.expiresInSeconds).toBe(900);
    expect(typeof body.token).toBe("string");

    // The 201 proves a string was signed. Only this proves what the string opens.
    const read = await previewRead(type.key, entry.slug, body.token);
    expect(read.statusCode).toBe(200);
    expect((read.json() as { entry: { fields: { secret: string } } }).entry.fields.secret).toBe(
      "NOT-YET-PUBLIC",
    );
  });

  it("mints for a published entry too — preview is not only for drafts", async () => {
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id, { status: "PUBLISHED" });
    expect((await mint(entry.id)).statusCode).toBe(201);
  });

  it("🔴 records the delegation and never the credential", async () => {
    // The audit log has a wider readership than the people who may mint, so a
    // row carrying the token would be a second place the credential lives. The
    // assertion is over the whole serialised set rather than key by key,
    // because a credential can be nested anywhere in a JSON column.
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);
    const token = tokenOf(await mint(entry.id));

    const audits = await prisma.auditLog.findMany({
      where: { targetId: entry.id },
      select: { action: true, actorId: true, metadata: true },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "entry.preview_token_minted",
      actorId: editor.id,
      metadata: { status: "DRAFT", expiresInSeconds: 900, generation: 0 },
    });
    expect(JSON.stringify(audits)).not.toContain(token);
    // And not a prefix of it either — a truncated credential is still one.
    expect(JSON.stringify(audits)).not.toContain(token.slice(0, 24));
  });

  it("🔴 answers the preview read with no-store and noindex, per route", async () => {
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);
    const read = await previewRead(type.key, entry.slug, tokenOf(await mint(entry.id)));
    expect(read.headers["cache-control"]).toBe("private, no-store");
    expect(read.headers["x-robots-tag"]).toBe("noindex, nofollow");
  });

  it("🔴 binds the token to one entry: another entry's slug is refused", async () => {
    await configurePreview();
    const type = await routableType();
    const mine = await draftEntry(type.id);
    const other = await draftEntry(type.id);
    const token = tokenOf(await mint(mine.id));

    const crossed = await previewRead(type.key, other.slug, token);
    expect(crossed.statusCode).toBeGreaterThanOrEqual(400);
    expect(crossed.body).not.toContain("NOT-YET-PUBLIC");
  });

  it("🔴 refuses a token from another TYPE whose entry shares the slug", async () => {
    // The slug comparison above cannot catch this: the token's slug matches the
    // URL's, and the two entries are told apart only by the type in the path.
    // Found by sabotage — deleting `entry.id !== claims.entryId` changed nothing
    // in any other scenario here, which reads as a redundant guard until you
    // notice a slug is unique per TYPE and the token does not carry one.
    await configurePreview();
    const typeA = await routableType();
    const typeB = await routableType();
    const slug = `shared${uid()}`;
    const inA = await prisma.entry.create({
      data: {
        contentTypeId: typeA.id,
        title: "A",
        slug,
        urlEncode: `a${uid()}`,
        status: "DRAFT",
        data: { secret: "NOT-YET-PUBLIC" },
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: typeB.id,
        title: "B",
        slug,
        urlEncode: `b${uid()}`,
        status: "DRAFT",
        data: { secret: "NOT-YET-PUBLIC" },
      },
    });

    const token = tokenOf(await mint(inA.id));
    const crossed = await previewRead(typeB.key, slug, token);
    expect(crossed.statusCode).toBeGreaterThanOrEqual(400);
    expect(crossed.body).not.toContain("NOT-YET-PUBLIC");
  });

  it("🔴 breaks on the signature when the token is rewritten to name another entry", async () => {
    // Different from an invented token: the body is well-formed and names a real
    // entry AND its real slug, so every consistency check inside the payload
    // passes and the signature is the only thing left standing. A system that
    // resolved the id before verifying would hand over the other entry.
    await configurePreview();
    const type = await routableType();
    const mine = await draftEntry(type.id);
    const other = await draftEntry(type.id);
    const repointed = repointToken(tokenOf(await mint(mine.id)), other.id, other.slug);

    const res = await previewRead(type.key, other.slug, repointed);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).not.toContain("NOT-YET-PUBLIC");
  });

  it("refuses to mint when no preview secret is configured", async () => {
    const type = await routableType();
    const entry = await draftEntry(type.id);
    const envelope = expectError(await mint(entry.id), 400, "BAD_REQUEST");
    expect(envelope.message).toMatch(/preview/i);
  });

  it("answers 404 for an entry that does not exist", async () => {
    await configurePreview();
    expectError(await mint(MISSING), 404, "NOT_FOUND");
  });

  it("mints for a soft-deleted entry, and the link is dead on arrival", async () => {
    // Pinned rather than filed. `includeDeleted: true` is how the service gives
    // a definite answer instead of mistaking a deleted row for a missing one,
    // and nothing checks `deletedAt` afterwards — so the cost is one wasted
    // token and no disclosure.
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id, { deletedAt: new Date() });
    const res = await mint(entry.id);
    expect(res.statusCode).toBe(201);
    expectError(await previewRead(type.key, entry.slug, tokenOf(res)), 404, "NOT_FOUND");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);
    expectError(await mint(entry.id, { cookie: undefined }), 401);
    expectError(await mint(entry.id, { cookie: "access_token=garbage" }), 401);
    expectError(await mint(entry.id, { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses to mint a link to another organisation's draft", async () => {
    await configurePreview();
    const stranger = await editorOfAnotherTenant();
    const beta = await prisma.organization.create({ data: { key: `beta${uid()}`, name: "Beta" } });
    const type = await routableType();
    const entry = await draftEntry(type.id, { organizationId: beta.id });

    const res = await mint(entry.id, { cookie: undefined, headers: stranger.headers });
    expectError(res, 404, "NOT_FOUND");
    // Today this is 201 and the token that comes back opens beta's unpublished
    // fields from a request carrying no cookie at all.
    expect(await prisma.auditLog.count({ where: { targetId: entry.id } })).toBe(0);
  });
});

describe("POST /admin/entries/{id}/preview-token/revoke — the generation moves", () => {
  it("🔴 stops an outstanding link on the next request", async () => {
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);
    const token = tokenOf(await mint(entry.id));
    expect((await previewRead(type.key, entry.slug, token)).statusCode).toBe(200);

    const res = await revoke(entry.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ generation: 1 });

    // Not at its expiry — on the very next request.
    const after = await previewRead(type.key, entry.slug, token);
    expect(after.statusCode).toBeGreaterThanOrEqual(400);
    expect(after.body).not.toContain("NOT-YET-PUBLIC");
  });

  it("🔴 bumps rather than sets, so two revokes cannot cancel each other out", async () => {
    // A set-to-a-value implementation passes a single-caller test and fails
    // this one, which is the whole of AC3.
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);
    await mint(entry.id);

    expect((await revoke(entry.id)).json()).toEqual({ generation: 1 });
    expect((await revoke(entry.id)).json()).toEqual({ generation: 2 });
    await expectPersisted("entry", { id: entry.id }, { previewTokenVersion: 2 });
  });

  it("🔴 leaves every other entry's links working", async () => {
    // Without this second entry the scenario would pass against an
    // implementation that rotated the shared secret — which would revoke every
    // link in the instance to take back one.
    await configurePreview();
    const type = await routableType();
    const mine = await draftEntry(type.id);
    const other = await draftEntry(type.id);
    const mineToken = tokenOf(await mint(mine.id));
    const otherToken = tokenOf(await mint(other.id));

    await revoke(mine.id);

    expect((await previewRead(type.key, mine.slug, mineToken)).statusCode).toBeGreaterThanOrEqual(
      400,
    );
    expect((await previewRead(type.key, other.slug, otherToken)).statusCode).toBe(200);
  });

  it("audits the revocation with the actor and the new generation", async () => {
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);
    await revoke(entry.id);
    const audits = await prisma.auditLog.findMany({
      where: { targetId: entry.id, action: "entry.preview_tokens_revoked" },
      select: { actorId: true, metadata: true },
    });
    expect(audits).toEqual([{ actorId: editor.id, metadata: { generation: 1 } }]);
  });

  it("succeeds for an entry nobody has minted for", async () => {
    // Nothing to refuse: the operation is "make outstanding links invalid", and
    // an entry with none satisfies it. A 404 would be wrong and a 409 meaningless.
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);
    const res = await revoke(entry.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ generation: 1 });
  });

  it("answers 404 for an entry that does not exist", async () => {
    await configurePreview();
    expectError(await revoke(MISSING), 404, "NOT_FOUND");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    await configurePreview();
    const type = await routableType();
    const entry = await draftEntry(type.id);
    expectError(await revoke(entry.id, { cookie: undefined }), 401);
    expectError(await revoke(entry.id, { cookie: "access_token=garbage" }), 401);
    expectError(await revoke(entry.id, { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses to revoke another organisation's links", async () => {
    await configurePreview();
    const stranger = await editorOfAnotherTenant();
    const beta = await prisma.organization.create({ data: { key: `beta${uid()}`, name: "Beta" } });
    const type = await routableType();
    const entry = await draftEntry(type.id, { organizationId: beta.id });

    expectError(
      await revoke(entry.id, { cookie: undefined, headers: stranger.headers }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("entry", { id: entry.id }, { previewTokenVersion: 0 });
  });
});
