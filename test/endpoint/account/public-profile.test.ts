import { randomInt } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the opt-in public profile and the directory read of it.
 *   GET /profiles/{handle}      → docs/endpoints/scenarios/profile/GET_profiles_handle.md
 *   GET /me/profile/public      → docs/endpoints/scenarios/profile/GET_me_profile_public.md
 *   PUT /me/profile/public      → docs/endpoints/scenarios/profile/PUT_me_profile_public.md
 *
 * 🔴 `GET /profiles/{handle}` declared `{ type: "object", additionalProperties: true }`
 * when this was written, so Fastify stripped NOTHING and the explicit DTO in
 * `getPublicProfile` was the only thing between the row and the wire on the one
 * route here that answers an anonymous caller. #922 closed the root, so the
 * schema is a second layer now. The leak assertions stay over the whole
 * serialised body and the exact key set rather than key by key, because the
 * failure available is still a NEW field — in the DTO or in the schema.
 *
 * The flow-level walk (pending → approved → visible, approved-only posts) is
 * `test/integration/ugc-profiles.test.ts` and is referenced, not copied.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");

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

/** A member carrying every private field the public page must not expose. */
async function member(extra: Record<string, unknown> = {}) {
  return asUser(app, { phone: `+3934${randomInt(10_000_000, 100_000_000)}`, ...extra });
}

/** An approved, public profile with the moderation trail filled in. */
async function published(userId: string, handle: string, over: Record<string, unknown> = {}) {
  return prisma.publicProfile.create({
    data: {
      userId,
      handle,
      displayName: "Jane",
      bio: "I review bags.",
      isPublic: true,
      profileStatus: "APPROVED",
      moderationNote: "looks-fine-SECRET-NOTE",
      moderatedAt: new Date(),
      ...over,
    },
  });
}

const publicRead = (handle: string, query = "") =>
  app.inject({ method: "GET", url: `/profiles/${handle}${query}` });

const mine = (cookie?: string) =>
  app.inject({
    method: "GET",
    url: "/me/profile/public",
    ...(cookie ? { headers: { cookie } } : {}),
  });

const claim = (cookie: string | undefined, body: Record<string, unknown>) =>
  app.inject({
    method: "PUT",
    url: "/me/profile/public",
    payload: body,
    ...(cookie ? { headers: { cookie } } : {}),
  });

describe("GET /profiles/{handle} — the public directory read", () => {
  it("S1 200 — an approved public profile shows its display fields and nothing else (AC1)", async () => {
    const user = await member();
    await published(user.id, "janedoe");

    const res = await publicRead("janedoe");
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(body).toMatchObject({ handle: "janedoe", displayName: "Jane", bio: "I review bags." });

    // 🔴 The exact key set. This was written when the route declared
    // `additionalProperties: true` and the comment said what that cost: no
    // serialisation net, so a field added to the DTO shipped silently and a
    // key-by-key check would pass the day somebody added `email` under a new
    // name. #922 closed the root, so the schema is now the net — and this
    // assertion changes meaning rather than becoming redundant: it is what
    // makes WIDENING the schema a deliberate act, which is the half a closed
    // root does not cover. `total`/`page`/`pageSize` describe the `posts` page.
    expect(Object.keys(body).sort()).toEqual([
      "avatarUrl",
      "bio",
      "displayName",
      "handle",
      "page",
      "pageSize",
      "posts",
      "total",
    ]);
  });

  it("S2 200 🔴 — nothing private survives to an anonymous caller (AC1)", async () => {
    const user = await member();
    const profile = await published(user.id, "leakcheck");
    await prisma.address.create({
      data: {
        userId: user.id,
        address1: "12 Via Segreta",
        city: "Milano",
        zip: "20121",
        countryCode: "IT",
        firstName: "Jane",
        lastName: "Doe",
      },
    });

    const raw = (await publicRead("leakcheck")).body;

    // Everything AC1 names, plus the internal ids that would let a caller
    // correlate this handle with anything else.
    for (const [what, value] of [
      ["the email address", user.email],
      ["the phone number", user.user.phone!],
      ["the street address", "12 Via Segreta"],
      ["the postcode", "20121"],
      ["the internal user id", user.id],
      ["the profile row id", profile.id],
      ["the moderation note", "looks-fine-SECRET-NOTE"],
    ] as const) {
      expect(raw, `${what} must not reach a public profile page`).not.toContain(value);
    }
    expectNoPii((await publicRead("leakcheck")).json());
  });

  it("S3 200 — a DIFFERENT input: a profile with no display name or bio still resolves", async () => {
    const user = await member();
    await published(user.id, "sparse", { displayName: null, bio: null });
    const body = (await publicRead("sparse")).json() as Record<string, unknown>;
    expect(body).toMatchObject({ handle: "sparse", displayName: null, bio: null, avatarUrl: null });
    expect(body.posts).toEqual([]);
  });

  it("S4 404 — an unknown handle", async () => {
    expectError(await publicRead("nobody-here"), 404);
  });

  it("S5 🔴 404 — a profile the owner has hidden (AC3)", async () => {
    const user = await member();
    await published(user.id, "hidden", { isPublic: false });
    expectError(await publicRead("hidden"), 404);
  });

  it("S6 🔴 404 — a profile awaiting moderation, and one rejected (AC3)", async () => {
    const pending = await member();
    await published(pending.id, "pendingone", { profileStatus: "PENDING" });
    const rejected = await member();
    await published(rejected.id, "rejectedone", { profileStatus: "REJECTED" });

    expectError(await publicRead("pendingone"), 404);
    expectError(await publicRead("rejectedone"), 404);
  });

  it("S6b 404 🔒 — a deactivated account's page, and a deleted one's, go with the account (F-067)", async () => {
    const disabled = await member();
    await published(disabled.id, "disabledone");
    const deleted = await member();
    await published(deleted.id, "deletedone");
    const live = await member();
    await published(live.id, "liveone");

    expect((await publicRead("disabledone")).statusCode, "control: it was public").toBe(200);
    await prisma.user.update({ where: { id: disabled.id }, data: { status: "DISABLED" } });
    await prisma.user.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });

    const unknown = await publicRead("never-existed");
    for (const handle of ["disabledone", "deletedone"]) {
      const res = await publicRead(handle);
      expectError(res, 404);
      expect(res.body, `${handle} reads as an unknown handle`).toBe(unknown.body);
    }
    expect((await publicRead("liveone")).statusCode).toBe(200);
  });

  it("S7 404 🔴 — hidden and unknown are indistinguishable", async () => {
    // Otherwise the directory is an oracle for which handles exist but are
    // private, which is the one thing a hidden profile is hiding.
    const user = await member();
    await published(user.id, "hushed", { isPublic: false });

    const hidden = await publicRead("hushed");
    const unknown = await publicRead("never-existed");
    expect(hidden.statusCode).toBe(unknown.statusCode);
    expect(hidden.body).toBe(unknown.body);
  });

  it("S8 200 — the handle is matched case-insensitively (AC2)", async () => {
    const user = await member();
    await published(user.id, "casecheck");
    expect((await publicRead("CaseCheck")).statusCode).toBe(200);
    expect((await publicRead("CASECHECK")).statusCode).toBe(200);
  });

  it("S9 200 — pagination bounds on the post list", async () => {
    const user = await member();
    await published(user.id, "poster");
    const type = await prisma.contentType.create({
      data: {
        key: `t-${Math.random().toString(36).slice(2)}`,
        name: "T",
        kind: "COLLECTION",
        config: {},
      },
    });
    // Three entries: one account holds one live review of an entry (F-376).
    for (const n of [1, 2, 3]) {
      const entry = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: `A bag ${n}`,
          slug: `a-bag-${n}`,
          status: "PUBLISHED",
          data: {},
        },
      });
      await prisma.ugcPost.create({
        data: {
          kind: "REVIEW",
          entryId: entry.id,
          userId: user.id,
          rating: 5,
          status: "APPROVED",
          bodySource: `r${n}`,
          bodyHtml: `<p>r${n}</p>`,
        },
      });
    }

    const first = (await publicRead("poster", "?page=1&pageSize=2")).json() as { posts: unknown[] };
    expect(first.posts).toHaveLength(2);
    const beyond = (await publicRead("poster", "?page=99&pageSize=2")).json() as {
      posts: unknown[];
    };
    expect(beyond.posts, "past the end is an empty list, not an error").toEqual([]);
  });

  it("S10 400 — an out-of-range pageSize is refused by the schema", async () => {
    const user = await member();
    await published(user.id, "bounded");
    expectValidationError(await publicRead("bounded", "?pageSize=1000"));
  });

  it("S11 🔴 200 — a post carries no author identity either (AC1)", async () => {
    const user = await member();
    await published(user.id, "authored");
    const type = await prisma.contentType.create({
      data: {
        key: `t-${Math.random().toString(36).slice(2)}`,
        name: "T",
        kind: "COLLECTION",
        config: {},
      },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "A bag", slug: "b", status: "PUBLISHED", data: {} },
    });
    await prisma.ugcPost.create({
      data: {
        kind: "REVIEW",
        entryId: entry.id,
        userId: user.id,
        rating: 5,
        status: "APPROVED",
        bodySource: "good",
        bodyHtml: "<p>good</p>",
      },
    });

    const body = (await publicRead("authored")).json() as { posts: Record<string, unknown>[] };
    expect(body.posts).toHaveLength(1);
    // The exact per-post key set — `userId`, `status` and the moderation columns
    // all live on the row and none of them belongs on a public page.
    expect(Object.keys(body.posts[0]!).sort()).toEqual([
      "bodyHtml",
      "createdAt",
      "entryTitle",
      "id",
      "kind",
      "rating",
      "title",
    ]);
  });
});

describe("GET /me/profile/public — my own public profile, whatever its state", () => {
  it("S1 200 — null before opting in", async () => {
    const user = await member();
    const res = await mine(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ profile: null });
  });

  it("S2 200 🔴 — the owner still reads it while it is hidden (AC3)", async () => {
    const user = await member();
    await published(user.id, "ownerhidden", { isPublic: false });

    expectError(await publicRead("ownerhidden"), 404);
    const res = await mine(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({ handle: "ownerhidden", isPublic: false });
  });

  it("S3 200 🔴 — a DIFFERENT input: pending, and the owner is told so (AC3)", async () => {
    // The moderation state is exactly what the owner needs and the public must
    // not have. `profileStatus` here, absent from `/profiles/{handle}`.
    const user = await member();
    await published(user.id, "ownerpending", { profileStatus: "PENDING" });

    expectError(await publicRead("ownerpending"), 404);
    expect((await mine(user.cookie)).json().profile).toMatchObject({
      handle: "ownerpending",
      profileStatus: "PENDING",
    });
  });

  it("S4 401 — no credentials", async () => {
    expectError(await mine(undefined), 401, "UNAUTHORIZED");
  });

  it("S5 🔴 200 — one account never reads another's profile here", async () => {
    const alice = await member();
    const bob = await member();
    await published(bob.id, "bobshandle");

    expect((await mine(alice.cookie)).json()).toEqual({ profile: null });
  });

  it("S6 200 — the owner's view carries no moderation note and no ids", async () => {
    const user = await member();
    await published(user.id, "ownerkeys");
    const body = (await mine(user.cookie)).json() as { profile: Record<string, unknown> };
    expect(Object.keys(body.profile).sort()).toEqual([
      "avatarAssetId",
      "avatarUrl",
      "bio",
      "displayName",
      "handle",
      "isPublic",
      "profileStatus",
    ]);
    expect(JSON.stringify(body)).not.toContain("looks-fine-SECRET-NOTE");
  });
});

describe("PUT /me/profile/public — claim or change my handle", () => {
  it("S1 200 round-trip — the profile is stored and comes back PENDING", async () => {
    const user = await member();
    const res = await claim(user.cookie, {
      handle: "NewHandle",
      displayName: "Jane",
      bio: "hello",
      isPublic: true,
    });

    expect(res.statusCode).toBe(200);
    // The handle is lower-cased on the way in, which is what makes the public
    // read case-insensitive without a second normalisation there.
    await expectPersisted(
      "publicProfile",
      { userId: user.id },
      { handle: "newhandle", displayName: "Jane", bio: "hello", profileStatus: "PENDING" },
    );
    // 🔴 The PUT answers with the DTO BARE; the GET of the same path wraps it
    // as `{ profile }`. Both schemas are declared since #922, so each shape is
    // pinned — but they are two shapes, and a client has to know which verb it
    // used.
    // Asserted as it is rather than as it ought to be — the point of pinning it
    // is that changing it becomes a visible decision instead of a silent one.
    expect(res.json()).toMatchObject({ handle: "newhandle", profileStatus: "PENDING" });
  });

  it("S2 200 — a DIFFERENT input: editing re-enters moderation", async () => {
    const user = await member();
    await published(user.id, "approved1");
    const res = await claim(user.cookie, { handle: "approved1", bio: "a new bio" });

    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "publicProfile",
      { userId: user.id },
      { bio: "a new bio", profileStatus: "PENDING" },
    );
    // And it drops out of the directory until it is approved again.
    expectError(await publicRead("approved1"), 404);
  });

  it("S3 409 🔴 — a handle taken by somebody else, case-insensitively (AC2)", async () => {
    const owner = await member();
    await published(owner.id, "takenhandle");
    const other = await member();

    const res = await claim(other.cookie, { handle: "TakenHandle" });
    expectError(res, 409);

    // 🔴 AC2's second half: the caller's own profile is not modified.
    expect(
      await prisma.publicProfile.count({ where: { userId: other.id } }),
      "a refused claim must not create a profile",
    ).toBe(0);
    // And the owner's is untouched.
    await expectPersisted(
      "publicProfile",
      { userId: owner.id },
      { handle: "takenhandle", profileStatus: "APPROVED" },
    );
  });

  it("S4 409 🔴 — an existing profile is left intact when a new handle is refused (AC2)", async () => {
    const owner = await member();
    await published(owner.id, "someoneelse");
    const other = await member();
    await published(other.id, "myoldhandle");

    expectError(await claim(other.cookie, { handle: "someoneelse" }), 409);
    await expectPersisted(
      "publicProfile",
      { userId: other.id },
      { handle: "myoldhandle", profileStatus: "APPROVED" },
    );
  });

  it("S5 409 — a reserved handle", async () => {
    const user = await member();
    expectError(await claim(user.cookie, { handle: "admin" }), 409);
    expect(await prisma.publicProfile.count({ where: { userId: user.id } })).toBe(0);
  });

  it("S6 400 — a malformed handle", async () => {
    const user = await member();
    // Uppercase is normalised, but punctuation and edge separators are not.
    expectError(await claim(user.cookie, { handle: "-nope-" }), 400);
    expectError(await claim(user.cookie, { handle: "no spaces" }), 400);
  });

  it("S7 400 — a body with no handle names the field", async () => {
    const user = await member();
    expectValidationError(await claim(user.cookie, { displayName: "Jane" }), "handle");
  });

  it("S8 400 — the body is closed against unknown fields", async () => {
    const user = await member();
    // `profileStatus` is the one somebody would try: self-approval.
    expectValidationError(await claim(user.cookie, { handle: "tryit", profileStatus: "APPROVED" }));
    expect(await prisma.publicProfile.count({ where: { userId: user.id } })).toBe(0);
  });

  it("S9 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(await claim(undefined, {}), 401, "UNAUTHORIZED");
    expect(envelope.details?.fields).toBeUndefined();
  });

  it("S10 200 — the response carries no credential material", async () => {
    const user = await member();
    expectNoPii((await claim(user.cookie, { handle: "cleanbody" })).json());
  });

  describe("🔒 S11 — the avatar must be the caller's own image, or a public one (#1092)", () => {
    /**
     * Existence plus `kind === "IMAGE"` is not a permission, and that is all
     * this write used to ask: any image in the instance — a case document, an
     * export, another member's upload — became anybody's avatar. Nothing was
     * DISCLOSED, because the `/media` proxy refuses to serve a private asset,
     * so what was wrong is the association the profile row records.
     *
     * §6.3 option B: the caller's own asset, or one that is not private.
     * Deliberately not the intent rule (#910, #898) — an avatar is chosen from
     * a library the member browses, not uploaded for one reference — and
     * deliberately not "own only", which would break that ordinary case.
     */
    async function asset(over: Record<string, unknown> = {}) {
      return prisma.asset.create({
        data: {
          kind: "IMAGE",
          storageKey: `media/${Math.random().toString(36).slice(2)}.webp`,
          mimeType: "image/webp",
          sizeBytes: 100,
          originalName: "a.webp",
          checksum: Math.random().toString(36).slice(2),
          ...over,
        },
      });
    }

    it("refuses somebody else's PRIVATE image, naming the field, changing nothing", async () => {
      const owner = await member();
      const other = await member();
      const theirs = await asset({ isPrivate: true, createdById: owner.id });

      const res = await claim(other.cookie, { handle: "borrower", avatarAssetId: theirs.id });

      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(envelope.details?.fields).toHaveProperty("avatarAssetId");
      expect(await prisma.publicProfile.count({ where: { userId: other.id } })).toBe(0);
    });

    it("accepts the caller's OWN private image, and any public one", async () => {
      // Both halves of option B, and the reason "own only" was not taken: an
      // avatar picked out of a shared library is the ordinary case.
      const user = await member();
      const own = await asset({ isPrivate: true, createdById: user.id });
      expect(
        (await claim(user.cookie, { handle: "ownpriv", avatarAssetId: own.id })).statusCode,
      ).toBe(200);

      const shared = await asset({ isPrivate: false, createdById: null });
      expect(
        (await claim(user.cookie, { handle: "ownpriv", avatarAssetId: shared.id })).statusCode,
      ).toBe(200);
      await expectPersisted("publicProfile", { userId: user.id }, { avatarAssetId: shared.id });
    });

    it("🔒 says the same thing for missing, wrong-kind and not-yours", async () => {
      // One message for every reason, on `asset-intent.ts`'s own precedent: a
      // refusal that distinguishes them is an oracle for which asset ids exist.
      const owner = await member();
      const other = await member();
      const privateImage = await asset({ isPrivate: true, createdById: owner.id });
      const aDocument = await asset({
        kind: "RAW",
        isPrivate: false,
        mimeType: "application/pdf",
      });

      const answers = [];
      for (const id of [privateImage.id, aDocument.id, "asset_never_existed"]) {
        const res = await claim(other.cookie, { handle: "probe", avatarAssetId: id });
        answers.push(
          `${res.statusCode} ${JSON.stringify(res.json().error.details)} ${res.json().error.message}`,
        );
      }
      expect(new Set(answers).size, `the refusals differ: ${answers.join(" | ")}`).toBe(1);
    });
  });
});
