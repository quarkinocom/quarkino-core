import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { grantNotOnThisPath } from "../../helpers/storage.js";

/**
 * What an erasure actually removes (#548, M34 follow-up T547.1b).
 *
 * The rule this file exists to enforce is not "these tables are emptied" — that
 * is a list, and a list is what failed. It is: **whatever the map says, the
 * database agrees with.** So the assertions are derived from
 * `personal-data.ts`, iterated at test time. A model added to the map and not
 * wired into the erasure fails here without anybody writing a new case.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * Object storage is mocked, and that is the point rather than a convenience.
 *
 * The erasure removes a person's stored data exports (#547), and with a real
 * client that is a network call — so without this the suite's verdict depends
 * on whether a bucket happens to be reachable from wherever it runs. It timed
 * out exactly that way once.
 */
// In memory, so a test can see which stored files an erasure removed (F-172).
const storedFiles = vi.hoisted(() => new Set<string>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  // One fake, reached by both accessors: since #158 every stored file is
  // read from the location its row names, through `storageForTarget`.
  const mocked: Record<string, unknown> = {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: () => ({
      put: async ({ key }: { key?: string }) => {
        storedFiles.add(key ?? "unused");
        return key ?? "unused";
      },
      putStream: async () => "unused",
      getObject: async () => {
        throw new Error("unused");
      },
      delete: async (key: string) => {
        storedFiles.delete(key);
      },
      // Inlined rather than the shared helper: this is a `vi.mock` factory, which
      // is hoisted above the imports, so it must not reach for one.
      createUploadGrant: () =>
        Promise.reject(new Error("createUploadGrant is not part of this path")),
      headObject: async (key: string) => (storedFiles.has(key) ? { contentLength: 2 } : null),
      publicUrl: (key: string) => key,
    }),
  };
  return { ...mocked, storageForTarget: mocked.getMediaStorage };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser, asAdmin } = await import("../../helpers/actors.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");
const { personalData } = await import("../../../src/services/privacy/personal-data.js");
const { delegateName, whereForSubject, tombstoneEmail, deletionOrder } =
  await import("../../../src/services/privacy/erasure.service.js");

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

const client = prisma as unknown as Record<
  string,
  { count(args: { where: unknown }): Promise<number> }
>;

/**
 * Rows this model still holds for the subject, asked exactly as the erasure asks
 * — INCLUDING its `eraseOnly` narrowing (#689).
 *
 * A model may hold rows that name the person and are not theirs: `SavedView`'s
 * scope enum says a ROLE or ALL view belongs to the team rather than to whoever
 * created it. The sweep below asserts the map's promise was kept, so it has to
 * ask the same question the map answers — otherwise it would demand the erasure
 * delete rows the map explicitly spares, and the only way to pass would be to
 * take a colleague's shared workspace away.
 */
const remaining = (
  model: string,
  subject: { id: string; email: string; verifiedEmail: string | null },
) => {
  const entry = personalData()[model];
  const only = entry && entry.holds === "personal" ? entry.eraseOnly?.where : undefined;
  const where = whereForSubject(model, subject);
  return client[delegateName(model)]!.count({
    where: only ? { AND: [where, only] } : where,
  });
};

/**
 * A customer with a row in as many personal tables as a fixture can reach.
 *
 * Deliberately wide rather than deliberately minimal: an erasure test with a
 * bare user proves that nothing was there to remove.
 */
let fixtureCounter = 0;

async function populatedCustomer() {
  fixtureCounter += 1;
  const user = await asUser(app, {
    phone: `+3933311${String(100000 + fixtureCounter).slice(-5)}`,
    username: `sara.ahmadi.${fixtureCounter}`,
  });
  // A test account proved its address (`asUser`), so its guest rows are reached by it.
  const subject = { id: user.id, email: user.email, verifiedEmail: user.email };

  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword("a-perfectly-good-passphrase"),
      passwordChangedAt: new Date(),
      preferences: { "notifications.order_updates": false },
      metadata: { favouriteColour: "blue" },
      marketingConsent: true,
      marketingConsentUpdatedAt: new Date(),
      pendingEmail: "moving.house@example.com",
      pendingEmailTokenHash: hashOpaqueToken(`a-pending-change-token-${fixtureCounter}`),
      pendingEmailExpiresAt: new Date(Date.now() + 3_600_000),
      pendingPhone: `+39340${String(5_000_000 + fixtureCounter).slice(0, 7)}`,
      pendingPhoneCodeHash: hashOpaqueToken(`a-pending-phone-code-${fixtureCounter}`),
      pendingPhoneExpiresAt: new Date(Date.now() + 3_600_000),
      emailVerificationTokenHash: hashOpaqueToken(`a-verification-token-${fixtureCounter}`),
      emailVerificationExpiresAt: new Date(Date.now() + 3_600_000),
      twoFactorSecret: "encrypted-secret",
      twoFactorPendingSecret: "encrypted-pending",
      twoFactorEnabledAt: new Date(),
    },
  });

  await prisma.address.create({
    data: {
      userId: user.id,
      firstName: "Sara",
      lastName: "Ahmadi",
      address1: "1 Via Roma",
      city: "Milan",
      zip: "20100",
      countryCode: "IT",
    },
  });
  await prisma.publicProfile.create({
    data: { userId: user.id, handle: `sara-${Date.now()}`, displayName: "Sara", bio: "hello" },
  });
  await prisma.passwordHistory.create({
    data: { userId: user.id, hash: await hashPassword("an-older-passphrase") },
  });
  await prisma.recoveryCode.create({ data: { userId: user.id, codeHash: "hashed-code" } });
  await prisma.trustedDevice.create({
    data: {
      userId: user.id,
      tokenHash: hashOpaqueToken(`a-trusted-device-${fixtureCounter}`),
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  await prisma.savedView.create({
    data: { ownerId: user.id, resource: "orders", name: "Mine", query: {} },
  });
  await prisma.userRelation.count(); // touch the delegate so a rename fails loudly
  await prisma.otpToken.create({
    data: {
      email: user.email,
      codeHash: "hashed",
      expiresAt: new Date(Date.now() + 300_000),
    },
  });
  await prisma.newsletterSubscriber.create({
    data: { email: user.email, userId: user.id, consentStatus: "SUBSCRIBED" },
  });

  // M41: the send log, and a browser they registered for push. Both are new
  // shapes in this fixture — the delivery is DETACHED (it survives as a
  // business record with the person taken out of it) and the subscription is
  // DELETED (it is a live capability to reach a device).
  await prisma.notificationDelivery.create({
    data: {
      eventKey: "order.confirmation",
      channelType: "EMAIL_SMTP",
      channelKind: "email",
      audience: "USER",
      recipient: user.email,
      userId: user.id,
      status: "SENT",
      dedupeKey: `erasure-fixture-${fixtureCounter}`,
    },
  });
  await prisma.pushSubscription.create({
    data: {
      userId: user.id,
      endpoint: `https://push.example.invalid/${fixtureCounter}`,
      p256dh: "encrypted-p256dh",
      auth: "encrypted-auth",
      label: "Sara's laptop",
    },
  });

  return { user, subject };
}

async function erase(subjectId: string) {
  const admin = await asAdmin(app, []);
  const res = await app.inject({
    method: "DELETE",
    url: `/admin/users/${subjectId}`,
    headers: { cookie: admin.cookie },
  });
  expect(res.statusCode).toBe(204);
}

describe("the account row keeps nothing that names or reaches the person (AC1)", () => {
  it("scrubs every column the map lists, including the ones M34 added", async () => {
    const { user, subject } = await populatedCustomer();

    await erase(user.id);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.email).toBe(tombstoneEmail(user.id));
    expect(row.deletedAt).not.toBeNull();
    expect(row.status).toBe("DISABLED");
    // The five M34 added, which fell outside the hand-written list. This is the
    // regression #548 was filed for.
    expect(row.pendingEmail).toBeNull();
    expect(row.pendingEmailTokenHash).toBeNull();
    expect(row.pendingEmailExpiresAt).toBeNull();
    // \u{1F534} And the three #1086 added, for the same reason as the three above:
    // a pending NUMBER is a live routable one, and a tombstone that still
    // reaches somebody is not a tombstone.
    expect(row.pendingPhone).toBeNull();
    expect(row.pendingPhoneCodeHash).toBeNull();
    expect(row.pendingPhoneExpiresAt).toBeNull();
    expect(row.username).toBeNull();
    expect(row.preferences).toBeNull();
    // And the rest of the list, so this is not a five-column fix.
    expect(row.firstName).toBeNull();
    expect(row.phone).toBeNull();
    expect(row.metadata).toBeNull();
    expect(row.passwordHash).toBeNull();
    expect(row.passwordChangedAt).toBeNull();
    expect(row.twoFactorSecret).toBeNull();
    expect(row.twoFactorPendingSecret).toBeNull();
    expect(row.emailVerificationTokenHash).toBeNull();
    expect(row.marketingConsent).toBe(false);
    expect(subject.email).not.toBe(row.email);
  });

  it("checks every scrubbed column from the map, not from this file's memory", async () => {
    const { user } = await populatedCustomer();
    await erase(user.id);

    const entry = personalData().User!;
    if (entry.holds !== "personal") throw new Error("User must be classified as personal");
    const row = (await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
    })) as unknown as Record<string, unknown>;

    const survivors = (entry.columns ?? []).filter((column: string) => row[column] !== null);
    expect(
      survivors,
      `the map says these columns are nulled by an erasure and they are not:\n  ${survivors.join("\n  ")}`,
    ).toEqual([]);
  });
});

describe("every model the map says to delete really is emptied (AC2, AC4)", () => {
  it("leaves no row anywhere the map promised to clear", async () => {
    const { user, subject } = await populatedCustomer();

    await erase(user.id);

    const survivors: string[] = [];
    for (const [model, entry] of Object.entries(personalData())) {
      if (entry.holds !== "personal" || entry.erase !== "delete") continue;
      const count = await remaining(model, subject);
      if (count > 0) survivors.push(`${model} (${count})`);
    }
    expect(
      survivors,
      "the map says an erasure deletes these and the database still has rows. Either wire the " +
        `model into the erasure or change what the map claims:\n  ${survivors.join("\n  ")}`,
    ).toEqual([]);
  });

  it("really had rows to delete — otherwise the sweep above proves nothing", async () => {
    const { subject } = await populatedCustomer();
    // The fixture must actually populate a decent share of the deleted set, or
    // an erasure that did nothing at all would pass the test above.
    const populated: string[] = [];
    for (const [model, entry] of Object.entries(personalData())) {
      if (entry.holds !== "personal" || entry.erase !== "delete") continue;
      if ((await remaining(model, subject)) > 0) populated.push(model);
    }
    expect(populated.length).toBeGreaterThan(6);
    // Named, because these are the ones #548 found surviving.
    for (const model of ["PublicProfile", "PasswordHistory", "RecoveryCode", "TrustedDevice"]) {
      expect(populated, model).toContain(model);
    }
  });

  it("finds the rows that carry an address and no account at all", async () => {
    const { user, subject } = await populatedCustomer();
    // A one-time code is keyed by address; an erasure following `userId` alone
    // walks straight past it.
    expect(await remaining("OtpToken", subject)).toBeGreaterThan(0);
    expect(await remaining("NewsletterSubscriber", subject)).toBeGreaterThan(0);

    await erase(user.id);

    expect(await remaining("OtpToken", subject)).toBe(0);
    expect(await remaining("NewsletterSubscriber", subject)).toBe(0);
  });
});

describe("what survives, survives on purpose (AC3)", () => {
  /**
   * Exercising the REAL path rather than reasoning about the classification.
   *
   * M40 found two defects in this machinery that every per-task test passed: a
   * NOT NULL column filed under `columns` rolls the whole erasure back, and the
   * detach pass ignoring `deletionOrder` left children untouched while
   * reporting success. Both were only visible by running an erasure against
   * somebody who HAD the rows and looking at the rows afterwards.
   */
  it("detaches the send log and deletes the push device (M41)", async () => {
    const { user, subject } = await populatedCustomer();
    const before = await prisma.notificationDelivery.findFirstOrThrow({
      where: { userId: user.id },
    });

    await erase(user.id);

    // The delivery SURVIVES — "we sent this on that date" is the answer to a
    // dispute about whether somebody was told, and it is not the erasing
    // person's alone to remove.
    const after = await prisma.notificationDelivery.findUniqueOrThrow({
      where: { id: before.id },
    });
    expect(after.status).toBe("SENT");
    expect(after.eventKey).toBe("order.confirmation");
    // …with the person taken out of it, on BOTH routes into the row: the
    // address it was sent to, and the account it was later linked to.
    expect(after.recipient).not.toBe(subject.email);
    expect(after.recipient).not.toContain("@example.com");
    expect(after.userId).toBeNull();

    // The push subscription GOES: a scrubbed one is either a dead row nothing
    // can use or a live capability with the owner's name taken off it.
    expect(await prisma.pushSubscription.count({ where: { userId: user.id } })).toBe(0);
  });

  it("keeps the account row as a tombstone rather than deleting it", async () => {
    const { user } = await populatedCustomer();
    await erase(user.id);
    // Every retained business record still points at something.
    expect(await prisma.user.count({ where: { id: user.id } })).toBe(1);
  });

  it("does not touch a model the map retains", async () => {
    const { user, subject } = await populatedCustomer();
    const admin = await asAdmin(app, []);
    // An audit row about this person, which is the retained case with a reason.
    const before = await prisma.auditLog.count({ where: { actorId: user.id } });
    await prisma.auditLog.create({
      data: { actorId: user.id, action: "user.test", targetType: "User", targetId: user.id },
    });

    await app.inject({
      method: "DELETE",
      url: `/admin/users/${user.id}`,
      headers: { cookie: admin.cookie },
    });

    expect(await prisma.auditLog.count({ where: { actorId: user.id } })).toBe(before + 1);
    expect(await remaining("AuditLog", subject)).toBeGreaterThan(0);
  });
});

describe("an enquiry keeps its shape and loses its person", () => {
  it("scrubs what was typed while the submission survives", async () => {
    const { user } = await populatedCustomer();
    const form = await prisma.form.create({
      data: { slug: `enquiry-${Date.now()}`, title: "Enquiry", status: "PUBLISHED" },
    });
    const submission = await prisma.formSubmission.create({
      data: {
        formId: form.id,
        userId: user.id,
        contactName: "Sara Ahmadi",
        contactEmail: user.email,
        contactPhone: "+393331199999",
        valuesJson: [
          { key: "message", label: "Message", type: "TEXT", value: "my passport no is X" },
        ],
        ipAddress: "10.0.0.9",
        userAgent: "a browser",
      },
    });

    await erase(user.id);

    const after = await prisma.formSubmission.findUniqueOrThrow({ where: { id: submission.id } });
    // The row survives: which form, when, what became of it.
    expect(after.formId).toBe(form.id);
    // The person does not.
    expect(after.userId).toBeNull();
    expect(after.contactName).toBeNull();
    expect(after.contactPhone).toBeNull();
    expect(after.ipAddress).toBeNull();
    expect(after.contactEmail).toBe(tombstoneEmail(user.id));
    // NOT NULL, so it becomes empty rather than null — and it must not still
    // contain what they typed.
    expect(JSON.stringify(after.valuesJson)).not.toContain("passport");
  });
});

describe("one door, and one transaction (AC5, AC6, AC7)", () => {
  it("erases through the same path whether it is one user or a bulk action", async () => {
    const admin = await asAdmin(app, []);
    const single = await populatedCustomer();
    const bulk = await populatedCustomer();

    await erase(single.user.id);
    const bulkRes = await app.inject({
      method: "POST",
      url: "/admin/bulk/users",
      headers: { cookie: admin.cookie },
      payload: { action: "delete", ids: [bulk.user.id] },
    });
    expect(bulkRes.statusCode).toBe(200);

    // The same shape, from both doors. A bulk path with its own erasure would
    // be a second definition of what "erased" means.
    const [a, b] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: single.user.id } }),
      prisma.user.findUniqueOrThrow({ where: { id: bulk.user.id } }),
    ]);
    for (const column of [
      "pendingEmail",
      "username",
      "preferences",
      "phone",
      "metadata",
    ] as const) {
      expect(a[column], column).toEqual(b[column]);
    }
    expect(await remaining("PublicProfile", bulk.subject)).toBe(0);
    expect(await remaining("PasswordHistory", bulk.subject)).toBe(0);
  });

  it("is a no-op for a person with nothing, rather than an error", async () => {
    const bare = await asUser(app);
    await erase(bare.id);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: bare.id } });
    expect(row.deletedAt).not.toBeNull();
  });
});

describe("a stored data export does not outlive the account (#547)", () => {
  it("removes the file as well as the row", async () => {
    const { user } = await populatedCustomer();
    const removed: string[] = [];
    const storage = {
      put: async () => "unused",
      putStream: async () => "unused",
      getObject: async () => {
        throw new Error("unused");
      },
      delete: async (key: string) => {
        removed.push(key);
      },
      createUploadGrant: grantNotOnThisPath(),
      headObject: async () => null,
      publicUrl: (key: string) => key,
    };
    await prisma.dataExportRequest.create({
      data: { userId: user.id, status: "READY", objectKey: `data-exports/${user.id}.json` },
    });

    const { purgeStoredExports } =
      await import("../../../src/services/privacy/data-export.service.js");
    expect(await purgeStoredExports(user.id, storage)).toBe(1);
    await erase(user.id);

    // Both halves. A deleted row whose object survived would leave one person's
    // whole account in a bucket that nothing points at any more.
    expect(removed).toEqual([`data-exports/${user.id}.json`]);
    expect(await prisma.dataExportRequest.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe("a refused erasure leaves the stored data export where it was (F-172)", () => {
  // The storage the erasure itself resolves, so the test sees what it deletes.
  const stored = async (key: string) => {
    const { getMediaStorage } = await import("../../../src/lib/storage/s3-storage.js");
    return getMediaStorage().headObject(key);
  };
  const storeCopy = async (userId: string) => {
    const { getMediaStorage } = await import("../../../src/lib/storage/s3-storage.js");
    // The key the storage answers with, which is the one a row names.
    const key = await getMediaStorage().put({
      key: `data-exports/f172-${userId}.json`,
      body: Buffer.from("{}"),
      contentType: "application/json",
    });
    await prisma.dataExportRequest.create({ data: { userId, status: "READY", objectKey: key } });
    return key;
  };

  it("keeps the last administrator's file and its READY row", async () => {
    const { deleteUserForAdmin } = await import("../../../src/services/user/admin-user.service.js");
    const { SYSTEM_ACTOR_ID } = await import("../../../src/services/history/constants.js");
    await prisma.user.updateMany({ where: { role: "ADMIN" }, data: { role: "CUSTOMER" } });
    const admin = await prisma.user.create({
      data: { email: `last-admin-${Date.now()}@example.com`, role: "ADMIN" },
    });
    const key = await storeCopy(admin.id);
    expect(await stored(key), "the fixture stored nothing").not.toBeNull();

    await expect(deleteUserForAdmin(admin.id, SYSTEM_ACTOR_ID)).rejects.toThrow();

    expect(await stored(key), "the copy the person asked for is still theirs").not.toBeNull();
    const row = await prisma.dataExportRequest.findFirstOrThrow({ where: { userId: admin.id } });
    expect(row).toMatchObject({ status: "READY", objectKey: key });
  });

  it("and an erasure that goes through still removes the file (the control)", async () => {
    const { deleteUserForAdmin } = await import("../../../src/services/user/admin-user.service.js");
    const { SYSTEM_ACTOR_ID } = await import("../../../src/services/history/constants.js");
    const { user } = await populatedCustomer();
    const key = await storeCopy(user.id);

    await deleteUserForAdmin(user.id, SYSTEM_ACTOR_ID);

    expect(await stored(key)).toBeNull();
    expect(await prisma.dataExportRequest.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe("the order the map derives", () => {
  it("puts a child before the parent it points at", () => {
    const order = deletionOrder(["Cart", "CartLine", "Reservation", "CartCoupon"]);
    // `Reservation.cart` is SetNull, so deleting the cart first would leave the
    // reservation behind with nothing pointing at it — the case that proves
    // order matters at all.
    expect(order.indexOf("Reservation")).toBeLessThan(order.indexOf("Cart"));
    expect(order.indexOf("CartLine")).toBeLessThan(order.indexOf("Cart"));
  });

  it("builds a nested where for a grandchild", () => {
    const where = whereForSubject("CaseDownloadToken", {
      id: "u1",
      email: "a@b.test",
      verifiedEmail: "a@b.test",
    });
    // document → case → userId, which is exactly how the rows are reached.
    expect(where).toEqual({ document: { case: { userId: "u1" } } });
  });

  it("reaches a row by address where there is no account link", () => {
    expect(
      whereForSubject("DownloadGrant", { id: "u1", email: "a@b.test", verifiedEmail: "a@b.test" }),
    ).toEqual({ email: "a@b.test" });
  });

  it("🔒 never reaches a row by an address the account did not prove", () => {
    // The address is the account's, and nobody confirmed it is theirs: a row a
    // guest left under it is that guest's, and stays (F-089 for the erasure).
    const unproven = { id: "u1", email: "a@b.test", verifiedEmail: null };
    expect(whereForSubject("DownloadGrant", unproven)).toEqual({ email: { in: [] } });
    for (const model of ["Order", "NewsletterSubscriber", "StockWaitlistEntry", "FormSubmission"]) {
      expect(JSON.stringify(whereForSubject(model, unproven)), model).not.toContain("a@b.test");
    }
  });
});
