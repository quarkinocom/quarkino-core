import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Google's identity as one of the outside identities (M81 T81.22).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_google.md (T1 to T12).
 *
 * `google.test.ts` beside this file is the door's specification and is not
 * edited by this task: it passes as it stood. What is here is what the move
 * adds to it:
 *
 * - the copy migration, run from its own file over rows written as the release
 *   before wrote them, with every row accounted for and a second run changing
 *   nothing;
 * - that the old table is gone from a migrated database, and that a person
 *   signs in, unlinks, is merged, exported and erased without it;
 * - the registries a link owes: export, erasure, unlink.
 *
 * No call reaches Google: `verifyGoogleIdToken` is the seam, as beside.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);
const mockGoogle = vi.hoisted(() => ({ verifyGoogleIdToken: vi.fn() }));
vi.mock("../../../src/lib/google/verify-id-token.js", () => mockGoogle);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError } = await import("../../helpers/contract.js");
const { UnauthorizedError } = await import("../../../src/utils/app-error.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../../src/lib/security/totp.js");
const { buildExportBundle } = await import("../../../src/services/privacy/export-bundle.js");
const { eraseUserData } = await import("../../../src/services/privacy/erasure.service.js");
const { declaredIdentityProvider } = await import("../../../src/services/identity/registry.js");
const { identityApi } = await import("../../../src/modules/kernel/public/identities.js");
const { accountApi } = await import("../../../src/modules/kernel/public/accounts.js");

/** A migration's statements (the copy's, unless another is named), read from its file and run as they are. */
function copyStatements(migration = "_google_identities_into_external_identities"): string[] {
  const folder = readdirSync("prisma/migrations").find((name) => name.endsWith(migration))!;
  const sql = readFileSync(join("prisma/migrations", folder, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  // Statements are separated by a blank line in the file; the `DO` block holds
  // semicolons of its own, so a split on `;` would cut it in pieces.
  return sql
    .split(/;\s*\n\s*\n/)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

async function runCopy(): Promise<void> {
  for (const statement of copyStatements()) await prisma.$executeRawUnsafe(statement);
}

/** Whether the database has the old table. The last migration drops it. */
const oldTableExists = async () => {
  const [row] = await prisma.$queryRaw<{ found: boolean }[]>`
    SELECT to_regclass('google_identities') IS NOT NULL AS found`;
  return row!.found;
};

/** The old table as the baseline made it, for the tests that run a migration over its rows. */
async function createOldTable(): Promise<void> {
  expect(await oldTableExists(), "the migrated database still has google_identities").toBe(false);
  const baseline = readFileSync("prisma/migrations/00000000000000_baseline/migration.sql", "utf8");
  const statements = baseline
    .split(";\n")
    .filter((statement) => /^(CREATE|ALTER) .*"google_identities"/m.test(statement));
  expect(statements, "the table, its two unique indexes and its key").toHaveLength(4);
  for (const statement of statements) await prisma.$executeRawUnsafe(statement);
}

/** The old table, asked in SQL: the client has no model for it. */
const oldRows = () =>
  prisma.$queryRaw<{ id: string; user_id: string; google_sub: string; email: string }[]>`
    SELECT id, user_id, google_sub, email FROM google_identities ORDER BY google_sub`;

const at = (day: number) => new Date(Date.UTC(2026, 5, day, 9, 30, 0));

/** A link as the release before wrote it: a row of `google_identities` and nothing else. */
async function linkedBefore(
  sub: string,
  account: { email: string },
  google: { email?: string; picture?: string; linked?: Date; seen?: Date } = {},
) {
  const user = await prisma.user.create({
    data: { email: account.email, role: "CUSTOMER", emailVerifiedAt: at(1) },
  });
  const row = { id: `old-${sub}` };
  await prisma.$executeRaw`
    INSERT INTO google_identities (id, user_id, google_sub, email, picture, created_at, updated_at)
    VALUES (${row.id}, ${user.id}, ${sub}, ${google.email ?? account.email},
            ${google.picture ?? null}, ${google.linked ?? at(2)}, ${google.seen ?? at(3)})`;
  return { user, row };
}

const googleLinks = () =>
  prisma.externalIdentity.findMany({ where: { provider: "google" }, orderBy: { subject: "asc" } });

describe("POST /auth/google — the link is an outside identity (M81 T81.22)", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.29.${Math.floor(ipCounter / 250)}.${++ipCounter % 250}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;
  const signIn = () =>
    app.inject({
      method: "POST",
      url: "/auth/google",
      payload: { idToken: "tok" },
      remoteAddress: ip(),
    });
  const google = (payload: Record<string, unknown>) =>
    mockGoogle.verifyGoogleIdToken.mockResolvedValue(payload);
  const badToken = async () => {
    mockGoogle.verifyGoogleIdToken.mockRejectedValue(
      new UnauthorizedError({ messageKey: "auth.invalid_or_expired_google_credential" }),
    );
    return signIn();
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("the kernel declares `google` as a module declares a provider, and it makes no account by a subject alone", async () => {
    expect(declaredIdentityProvider("google")).toMatchObject({
      key: "google",
      label: "Google",
      labelKey: "identity.google",
      createsAccounts: false,
    });
    // A module naming a Google subject nobody has seen gets no account for it:
    // an account is made by the door, by the address Google verified.
    await expect(identityApi.signIn({ provider: "google", subject: "never-seen" })).rejects.toThrow(
      expect.objectContaining({ messageKey: "identity.account_creation_closed" }),
    );
    expect(await prisma.user.count()).toBe(0);
  });

  describe("the migrations of the old table, over rows an older release wrote", () => {
    beforeEach(createOldTable);
    afterEach(async () => {
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "google_identities"`);
    });

    it("T1 AC2 — every row is copied once, with its own id, its account, its subject, what Google said and its two moments; a second run changes nothing", async () => {
      const a = await linkedBefore(
        "sub-a",
        { email: "a@example.com" },
        { picture: "https://p/a.png" },
      );
      const b = await linkedBefore("sub-b", { email: "b@example.com" });
      // The account's address moved on since the link was made: what Google
      // said then is kept as it was said.
      const c = await linkedBefore(
        "sub-c",
        { email: "c-now@example.com" },
        { email: "c-then@example.com", linked: at(5), seen: at(9) },
      );
      // And an identity of another provider on one of the accounts, which the
      // copy neither touches nor is refused by.
      await prisma.externalIdentity.create({
        data: { userId: a.user.id, provider: "other", subject: "sub-a", verifiedAt: at(4) },
      });
      expect(await oldRows()).toHaveLength(3);
      expect(await googleLinks()).toEqual([]);

      await runCopy();

      const copied = await googleLinks();
      expect(copied).toHaveLength((await oldRows()).length);
      expect(
        copied.map((row) => ({
          id: row.id,
          userId: row.userId,
          subject: row.subject,
          profile: row.profile,
          verifiedAt: row.verifiedAt,
          lastSeenAt: row.lastSeenAt,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        })),
      ).toEqual([
        {
          id: a.row.id,
          userId: a.user.id,
          subject: "sub-a",
          profile: { email: "a@example.com", picture: "https://p/a.png" },
          verifiedAt: at(2),
          lastSeenAt: at(3),
          createdAt: at(2),
          updatedAt: at(3),
        },
        {
          id: b.row.id,
          userId: b.user.id,
          subject: "sub-b",
          // No picture was kept, and none is invented: not a null, no key.
          profile: { email: "b@example.com" },
          verifiedAt: at(2),
          lastSeenAt: at(3),
          createdAt: at(2),
          updatedAt: at(3),
        },
        {
          id: c.row.id,
          userId: c.user.id,
          subject: "sub-c",
          profile: { email: "c-then@example.com" },
          verifiedAt: at(5),
          lastSeenAt: at(9),
          createdAt: at(5),
          updatedAt: at(9),
        },
      ]);

      // AC2: the upgrade run twice. One row per Google identity, the same rows.
      await runCopy();
      expect(await googleLinks()).toEqual(copied);
      expect(await prisma.externalIdentity.count()).toBe(4);
      // Expand only: the table the release before reads is as it was.
      expect(await oldRows()).toHaveLength(3);
      expect((await oldRows())[2]).toEqual({
        id: c.row.id,
        user_id: c.user.id,
        google_sub: "sub-c",
        email: "c-then@example.com",
      });
    });

    it("T2 — a row the copy cannot place fails the migration with the count, and what it copied stays", async () => {
      await linkedBefore("sub-fine", { email: "fine@example.com" });
      const stuck = await linkedBefore("sub-stuck", { email: "stuck@example.com" });
      // Nothing writes this before the release: the account already has a
      // `google` identity under another subject, so the unique index on
      // (account, provider) skips its row.
      await prisma.externalIdentity.create({
        data: {
          userId: stuck.user.id,
          provider: "google",
          subject: "sub-other",
          verifiedAt: at(4),
        },
      });

      await expect(runCopy()).rejects.toThrow(/1 row\(s\) have no copy in external_identities/);

      expect((await googleLinks()).map((row) => row.subject)).toEqual(["sub-fine", "sub-other"]);
      expect(await oldRows()).toHaveLength(2);
    });

    it("the file is one insert, the check that accounts for every row, and an ANALYZE", () => {
      const statements = copyStatements();
      expect(statements.map((statement) => statement.split(/\s+/)[0])).toEqual([
        "INSERT",
        "DO",
        "ANALYZE",
      ]);
      // Nothing that changes or removes the old table: this half only expands.
      expect(statements.join("\n")).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|TRUNCATE)\b/);
    });

    it("🔴 T14 — the migration that empties the old table leaves every link as it is, and brings back none a person removed", async () => {
      await linkedBefore("sub-kept", { email: "kept@example.com" });
      await linkedBefore("sub-removed", { email: "removed@example.com" });
      await runCopy();
      // Removed since: the old row stayed, for nothing has touched that table since 1.0.0-rc.2.
      await prisma.externalIdentity.deleteMany({ where: { subject: "sub-removed" } });
      const links = await googleLinks();
      expect(await oldRows()).toHaveLength(2);

      for (const statement of copyStatements("_google_identities_emptied"))
        await prisma.$executeRawUnsafe(statement);

      expect(await oldRows()).toEqual([]);
      expect(await googleLinks()).toEqual(links);
      expect(links.map((link) => link.subject)).toEqual(["sub-kept"]);
    });

    it("🔴 T15 — the last migration drops the table and nothing else, and can be run twice", async () => {
      await linkedBefore("sub-kept", { email: "kept@example.com" });
      await runCopy();
      const links = await googleLinks();
      expect(await oldTableExists()).toBe(true);

      for (let run = 0; run < 2; run++)
        for (const statement of copyStatements("_google_identities_dropped"))
          await prisma.$executeRawUnsafe(statement);

      expect(await oldTableExists()).toBe(false);
      expect(await googleLinks()).toEqual(links);
      expect(await prisma.user.count()).toBe(1);
    });
  });

  describe("signing in after the upgrade", () => {
    it("🔴 T3 AC1 — an account linked before the upgrade signs in to the same account, by its subject and with no step of its own", async () => {
      // The address on the account is no longer the one Google reports, so the
      // only thing that can find this account is the subject.
      const user = await prisma.user.create({
        data: { email: "now@example.com", role: "CUSTOMER", emailVerifiedAt: at(1) },
      });
      // The row as the copy left it (T1).
      await prisma.externalIdentity.create({
        data: {
          userId: user.id,
          provider: "google",
          subject: "sub-before",
          profile: { email: "google@example.com" },
          verifiedAt: at(2),
          lastSeenAt: at(3),
        },
      });
      google({ sub: "sub-before", email: "google@example.com", picture: "https://p/new.png" });

      const res = await signIn();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ isNewUser: false, user: { email: "now@example.com" } });
      expect(cookie(res, "access_token")).toBeTruthy();
      expect(await prisma.user.count()).toBe(1);
      expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(1);
      const [link] = await googleLinks();
      expect(await googleLinks()).toHaveLength(1);
      // What Google says of the person is refreshed at the sign-in, as the old
      // door refreshed its snapshot; when the link was made is not.
      expect(link).toMatchObject({
        userId: user.id,
        profile: { email: "google@example.com", picture: "https://p/new.png" },
        verifiedAt: at(2),
      });
      expect(link!.lastSeenAt!.getTime()).toBeGreaterThan(at(3).getTime());
    });

    it("🔴 T5 AC3 — a link made after the upgrade is a row of `external_identities`, and a returning sign-in leaves one row there", async () => {
      google({ sub: "sub-new", email: "new@example.com", picture: "https://p/n.png" });

      const first = await signIn();
      expect(first.json().isNewUser).toBe(true);
      const user = await prisma.user.findUniqueOrThrow({ where: { email: "new@example.com" } });

      expect(await googleLinks()).toMatchObject([{ userId: user.id, subject: "sub-new" }]);

      const again = await signIn();
      expect(again.json()).toMatchObject({ isNewUser: false, user: { id: user.id } });
      expect(await prisma.externalIdentity.count()).toBe(1);
      expect(await prisma.user.count()).toBe(1);
    });

    it("T5b — a first Google sign-in is audited as a link on a new account, and a link to an existing one as that", async () => {
      google({ sub: "sub-audit-new", email: "audit-new@example.com" });
      await signIn();
      await prisma.user.create({ data: { email: "audit-old@example.com", role: "CUSTOMER" } });
      google({ sub: "sub-audit-old", email: "audit-old@example.com" });
      await signIn();

      const rows = await prisma.auditLog.findMany({
        where: { action: "identity.linked" },
        orderBy: { createdAt: "asc" },
      });
      expect(rows.map((row) => row.metadata)).toEqual([
        { provider: "google", newAccount: true },
        { provider: "google", newAccount: false },
      ]);
    });

    it("T6 AC4 — a Google account whose address belongs to another account is linked to it and signed in, answering what the door answered", async () => {
      const existing = await prisma.user.create({
        data: { email: "shared@example.com", role: "CUSTOMER", firstName: "Sara" },
      });
      google({
        sub: "sub-shared",
        email: "Shared@Example.com",
        givenName: "Ignored",
        familyName: "Ng",
      });

      const res = await signIn();

      expect(res.statusCode).toBe(200);
      const body = res.json() as { user: Record<string, unknown>; isNewUser: boolean };
      // The answer's own keys, so that a field the move added or dropped fails here.
      expect(Object.keys(body).sort()).toEqual(["isNewUser", "user"]);
      expect(body.isNewUser).toBe(false);
      // A name the account has is kept; one it lacks is taken from Google.
      expect(body.user).toMatchObject({
        id: existing.id,
        email: "shared@example.com",
        firstName: "Sara",
        lastName: "Ng",
      });
      expect(await prisma.user.count()).toBe(1);
      expect(await googleLinks()).toMatchObject([
        { userId: existing.id, subject: "sub-shared", profile: { email: "Shared@Example.com" } },
      ]);
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: existing.id } })).emailVerifiedAt,
      ).not.toBeNull();
    });

    it("🔴 T7 — an address whose account already has ANOTHER Google account linked is not signed in, is answered as a bad token is, and nothing is linked", async () => {
      google({ sub: "sub-first", email: "one@example.com" });
      expect((await signIn()).statusCode).toBe(200);
      const user = await prisma.user.findUniqueOrThrow({ where: { email: "one@example.com" } });
      const sessions = await prisma.refreshToken.count({ where: { userId: user.id } });

      // A second Google account reporting the same address.
      google({ sub: "sub-second", email: "one@example.com" });
      const res = await signIn();

      expectError(res, 401);
      expect(cookie(res, "access_token")).toBeFalsy();
      const bad = await badToken();
      expect(res.statusCode).toBe(bad.statusCode);
      expect(res.json()).toEqual(bad.json());
      expect((await googleLinks()).map((row) => row.subject)).toEqual(["sub-first"]);
      expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(sessions);

      // The control: the first Google account still signs in.
      google({ sub: "sub-first", email: "one@example.com" });
      expect((await signIn()).statusCode).toBe(200);
    });

    it("🔴 T8 — a deactivated account is refused by its subject as it is by its address, indistinguishably from a bad token (#835)", async () => {
      google({ sub: "sub-banned", email: "banned@example.com" });
      expect((await signIn()).statusCode).toBe(200);
      const user = await prisma.user.findUniqueOrThrow({ where: { email: "banned@example.com" } });
      const seen = (await googleLinks())[0]!.lastSeenAt;
      await prisma.user.update({ where: { id: user.id }, data: { status: "DISABLED" } });
      await prisma.refreshToken.deleteMany({ where: { userId: user.id } });

      const res = await signIn();

      expectError(res, 401);
      expect(cookie(res, "access_token")).toBeFalsy();
      expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);
      // A refused sign-in writes nothing about the account it refused.
      expect((await googleLinks())[0]!.lastSeenAt).toEqual(seen);
      const bad = await badToken();
      expect(res.statusCode).toBe(bad.statusCode);
      expect(res.json()).toEqual(bad.json());

      // The control: the same subject, the account open again.
      await prisma.user.update({ where: { id: user.id }, data: { status: "ACTIVE" } });
      google({ sub: "sub-banned", email: "banned@example.com" });
      expect((await signIn()).statusCode).toBe(200);
    });

    it("🔴 T9 — an account found by its subject is still asked for its second factor (#834)", async () => {
      // `google.test.ts` S7 reaches the fork through the address. This is the
      // other way into the same function: a link that already exists.
      google({ sub: "sub-2fa", email: "twofa@example.com" });
      expect((await signIn()).statusCode).toBe(200);
      const user = await prisma.user.findUniqueOrThrow({ where: { email: "twofa@example.com" } });
      await prisma.user.update({
        where: { id: user.id },
        data: {
          twoFactorEnabledAt: new Date(),
          twoFactorSecret: encryptSecret(generateTotpSecret()),
        },
      });
      const sessions = await prisma.refreshToken.count({ where: { userId: user.id } });

      const res = await signIn();

      expect(res.json()).toMatchObject({ twoFactorRequired: true });
      expect(res.json().challengeToken).toBeTruthy();
      expect(cookie(res, "access_token"), "step one is not a sign-in").toBeFalsy();
      expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(sessions);
    });
  });

  describe("what a link owes the registries", () => {
    it("T10 AC5 — the export shows the Google link where it showed one before and among the identities, and an erasure deletes it", async () => {
      google({ sub: "sub-export", email: "export@example.com" });
      await signIn();
      const user = await prisma.user.findUniqueOrThrow({ where: { email: "export@example.com" } });

      const bundle = await buildExportBundle(user.id);
      const methods = (bundle.sections.signIn as { methods: Record<string, unknown>[] }).methods;
      const line = methods.find((method) => method.method === "google");
      // The line `signIn` carried when the link was a `GoogleIdentity`: its four keys.
      expect(line).toEqual({
        method: "google",
        enabled: true,
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        email: "export@example.com",
      });
      expect(bundle.sections.identities).toMatchObject([
        { provider: "google", subject: "sub-export", profile: { email: "export@example.com" } },
      ]);

      await prisma.$transaction((tx) =>
        eraseUserData(tx, { id: user.id, email: user.email, verifiedEmail: user.email }),
      );

      expect(await prisma.externalIdentity.count()).toBe(0);
    });

    it("T10b — an account with no Google link has no `google` line in its export", async () => {
      const user = await prisma.user.create({ data: { email: "plain@example.com" } });
      await prisma.externalIdentity.create({
        data: { userId: user.id, provider: "other", subject: "x", verifiedAt: new Date() },
      });
      const bundle = await buildExportBundle(user.id);
      const methods = (bundle.sections.signIn as { methods: Record<string, unknown>[] }).methods;
      expect(methods.map((method) => method.method)).toEqual(["password"]);
    });

    it("T11 — a person reads the link among their identities and removes it, and the address still signs them in", async () => {
      google({ sub: "sub-unlink", email: "unlink@example.com" });
      const session = `access_token=${cookie(await signIn(), "access_token")}`;

      const list = await app.inject({
        method: "GET",
        url: "/me/identities",
        headers: { cookie: session },
      });
      expect(list.statusCode).toBe(200);
      expect(JSON.stringify(list.json())).toContain('"provider":"google"');
      // Never a subject on a screen, for Google as for any provider.
      expect(list.body).not.toContain("sub-unlink");

      const removed = await app.inject({
        method: "DELETE",
        url: "/me/identities/google",
        headers: { cookie: session },
      });
      expect(removed.statusCode).toBeLessThan(300);
      expect(await prisma.externalIdentity.count()).toBe(0);

      // Unlinking is not a ban: the address is still the account's, and Google
      // still vouches for it, so the next sign-in links again. One account.
      const back = await signIn();
      expect(back.json()).toMatchObject({ isNewUser: false });
      expect(await prisma.user.count()).toBe(1);
      expect(await googleLinks()).toHaveLength(1);
    });

    it("T12 — a merge moves the link to the survivor, and names `google` once", async () => {
      google({ sub: "sub-merge", email: "from@example.com" });
      await signIn();
      const from = await prisma.user.findUniqueOrThrow({ where: { email: "from@example.com" } });
      const into = await prisma.user.create({
        data: { email: "into@example.com", role: "CUSTOMER", emailVerifiedAt: new Date() },
      });

      await accountApi.absorb({
        fromUserId: from.id,
        intoUserId: into.id,
        actor: { kind: "admin", userId: "operator-1" },
        reason: "the person asked",
      });

      expect(await googleLinks()).toMatchObject([{ userId: into.id, subject: "sub-merge" }]);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "user.absorbed" } });
      expect(JSON.stringify(audit.metadata).match(/"google"/g)).toHaveLength(1);

      // Signing in through the link reaches the survivor.
      const res = await signIn();
      expect(res.json()).toMatchObject({ isNewUser: false, user: { id: into.id } });
    });

    it("🔴 T13 — the migrated database has no `google_identities`, and nothing asks for it: a person signs in, unlinks, is merged, exported and erased", async () => {
      expect(await oldTableExists(), "the table is still in the migrated database").toBe(false);

      google({ sub: "sub-from", email: "from@example.com" });
      await signIn();
      const from = await prisma.user.findUniqueOrThrow({ where: { email: "from@example.com" } });
      google({ sub: "sub-into", email: "into@example.com" });
      const session = `access_token=${cookie(await signIn(), "access_token")}`;
      const into = await prisma.user.findUniqueOrThrow({ where: { email: "into@example.com" } });
      const removed = await app.inject({
        method: "DELETE",
        url: "/me/identities/google",
        headers: { cookie: session },
      });
      expect(removed.statusCode).toBeLessThan(300);

      await accountApi.absorb({
        fromUserId: from.id,
        intoUserId: into.id,
        actor: { kind: "admin", userId: "operator-1" },
        reason: "the person asked",
      });
      expect(await googleLinks()).toMatchObject([{ userId: into.id, subject: "sub-from" }]);

      expect((await buildExportBundle(into.id)).sections.identities).toHaveLength(1);
      await prisma.$transaction((tx) =>
        eraseUserData(tx, { id: into.id, email: into.email, verifiedEmail: into.email }),
      );
      expect(await prisma.externalIdentity.count()).toBe(0);
    });
  });
});
