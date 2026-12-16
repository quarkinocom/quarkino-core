import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What a person is handed when they ask for their data (#547, T547.2a).
 *
 * Two claims carry this file, and neither is "the fields are right".
 *
 * The first is that **nothing else gets in**: no hash, no token, no secret, no
 * other person's identifier, at any nesting depth. That is asserted by walking
 * the serialised document rather than by reading the builder, because the way
 * this fails is a `...row` somebody adds later.
 *
 * The second is that **nothing gets left out**: the classification in
 * `personal-data.ts` decides what a bundle owes, and every model it names is
 * either rendered or explicitly deferred to the task that will render it. A
 * hand-written bundle is exactly the kind that quietly forgets a table.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { hashPassword } = await import("../../src/utils/password.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");
const { buildExportBundle, EXPORT_SCHEMA_VERSION } =
  await import("../../src/services/privacy/export-bundle.js");
const { sectionOf, DEFERRED_SECTIONS } =
  await import("../../src/services/privacy/export-sections.js");
const { personalData } = await import("../../src/services/privacy/personal-data.js");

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

let counter = 0;

/**
 * A customer with something in every section this task renders.
 *
 * Every row it writes carries a MARKER unique to this fixture. That is what
 * makes "no row belonging to the other account" checkable at all: two customers
 * with the same name at the same address are indistinguishable in a serialised
 * bundle, so an unscoped query would leak one into the other's file and every
 * assertion about ids would still pass.
 */
async function furnishedCustomer(secret = "a-secret-nobody-should-see") {
  counter += 1;
  const marker = `FIXTURE-MARKER-${counter}`;
  const user = await asUser(app, {
    firstName: "Sara",
    lastName: "Ahmadi",
    phone: `+3933322${String(100000 + counter).slice(-5)}`,
    username: `sara.${counter}`,
  });

  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword("a-perfectly-good-passphrase"),
      passwordChangedAt: new Date(),
      twoFactorSecret: secret,
      twoFactorEnabledAt: new Date(),
      preferences: { "notifications.order_updates": false },
      marketingConsent: true,
      marketingConsentUpdatedAt: new Date(),
      pendingEmail: `moving-${counter}@example.com`,
      pendingEmailTokenHash: hashOpaqueToken(`pending-${counter}`),
      pendingEmailExpiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  await prisma.address.create({
    data: {
      userId: user.id,
      firstName: "Sara",
      lastName: "Ahmadi",
      address1: `1 Via Roma ${marker}`,
      city: "Milan",
      zip: "20100",
      countryCode: "IT",
    },
  });
  await prisma.customerTaxProfile.create({
    data: { userId: user.id, isBusiness: true, businessName: marker, vatId: `IT${counter}` },
  });
  await prisma.publicProfile.create({
    data: { userId: user.id, handle: `sara-${counter}`, displayName: marker, bio: "hello" },
  });
  await prisma.newsletterSubscriber.create({
    data: {
      email: user.email,
      userId: user.id,
      consentStatus: "SUBSCRIBED",
      confirmationToken: `confirm-${counter}`,
      unsubscribeToken: `unsub-${counter}`,
    },
  });
  // A Google link is an outside identity since M81 T81.22, and the export
  // reads it there: the row the old table would have held is not one it sees.
  await prisma.externalIdentity.create({
    data: {
      userId: user.id,
      provider: "google",
      subject: `sub-${counter}`,
      profile: { email: user.email },
      verifiedAt: new Date(),
    },
  });
  await prisma.webAuthnCredential.create({
    data: {
      userId: user.id,
      credentialId: `cred-${counter}`,
      publicKey: `PUBLIC-KEY-MATERIAL-${counter}`,
      label: "My laptop",
    },
  });
  await prisma.trustedDevice.create({
    data: {
      userId: user.id,
      tokenHash: hashOpaqueToken(`device-${counter}`),
      label: `Firefox ${marker}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  await prisma.userNotification.create({
    data: { userId: user.id, kind: "order", title: marker, body: "Your order is on its way" },
  });
  await prisma.savedView.create({
    data: { ownerId: user.id, resource: "orders", name: marker, query: { status: "PAID" } },
  });
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: hashOpaqueToken(`refresh-${counter}`),
      expiresAt: new Date(Date.now() + 86_400_000),
      ipAddress: "10.0.0.1",
      userAgent: "a browser",
    },
  });

  return { ...user, marker };
}

/** Every string that appears anywhere in the document, at any depth. */
function walk(value: unknown, keys: string[] = [], values: string[] = []) {
  if (value === null || value === undefined) return { keys, values };
  if (typeof value === "string") {
    values.push(value);
    return { keys, values };
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, keys, values);
    return { keys, values };
  }
  if (typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      keys.push(key);
      walk(child, keys, values);
    }
  }
  return { keys, values };
}

describe("nothing that authenticates anybody gets into the file (AC1)", () => {
  it("carries no key that looks like a credential, at any depth", async () => {
    const user = await furnishedCustomer();

    const bundle = await buildExportBundle(user.id);

    const { keys } = walk(bundle);
    // Not a spot check on the top level: the way this fails is a `...row` added
    // three levels down next year.
    const offenders = keys.filter((key) =>
      /(hash|secret|password|token|publicKey|credentialId)/i.test(key),
    );
    expect(
      [...new Set(offenders)],
      "these keys are credential-shaped and are in a file the person will email to " +
        "themselves. Pick the fields explicitly instead of spreading the row.",
    ).toEqual([]);
  });

  it("carries no credential VALUE either, however the key was named", async () => {
    const user = await furnishedCustomer("THE-2FA-SECRET-VALUE");

    const bundle = await buildExportBundle(user.id);

    const serialised = JSON.stringify(bundle);
    // A renamed key would pass the assertion above and fail this one.
    for (const material of ["THE-2FA-SECRET-VALUE", "$argon2", "PUBLIC-KEY-MATERIAL"]) {
      expect(serialised, material).not.toContain(material);
    }
    // The newsletter's own tokens are credentials for acting on a
    // subscription, not facts about it.
    expect(serialised).not.toContain("unsub-");
    expect(serialised).not.toContain("confirm-");
  });

  it("says a password and a second factor EXIST without carrying either", async () => {
    const user = await furnishedCustomer();

    const bundle = await buildExportBundle(user.id);

    // Absence is not the answer — a person is entitled to know how their
    // account can be opened.
    const signIn = bundle.sections.signIn as {
      methods: { method: string; enabled: boolean }[];
      twoFactor: { enabled: boolean };
      passkeys: { label: string }[];
    };
    expect(signIn.methods.find((m) => m.method === "password")?.enabled).toBe(true);
    expect(signIn.methods.find((m) => m.method === "google")?.enabled).toBe(true);
    expect(signIn.twoFactor.enabled).toBe(true);
    expect(signIn.passkeys[0]?.label).toBe("My laptop");
  });
});

describe("nothing about anybody else (AC2, AC5)", () => {
  it("contains no row belonging to another account", async () => {
    const mine = await furnishedCustomer();
    const theirs = await furnishedCustomer();

    const bundle = await buildExportBundle(mine.id);

    const serialised = JSON.stringify(bundle);
    expect(serialised).not.toContain(theirs.id);
    expect(serialised).not.toContain(theirs.email);
    // The marker is what actually catches an unscoped query: two customers
    // with the same name at the same address leak into each other invisibly,
    // and an assertion about ids alone would go on passing.
    expect(serialised).not.toContain(theirs.marker);
    expect(serialised).toContain(mine.id);
    expect(serialised).toContain(mine.marker);
  });

  it("names an operator's ACT without naming the operator", async () => {
    const user = await furnishedCustomer();
    const operator = await asUser(app, { firstName: "Support", lastName: "Agent" });
    await prisma.auditLog.create({
      data: {
        actorId: operator.id,
        action: "user.deactivate",
        targetType: "user",
        targetId: user.id,
      },
    });

    const bundle = await buildExportBundle(user.id);

    // The feed is inherited from T34.3a rather than rebuilt, so its rule holds
    // here: the customer learns what happened, not whose inbox to write to.
    expect(JSON.stringify(bundle)).not.toContain(operator.email);
  });
});

describe("the classification decides what a bundle owes (AC3, AC4)", () => {
  it("renders or explicitly defers every model the map says to export", async () => {
    const owed = Object.entries(personalData())
      .filter(([, e]) => e.holds === "personal" && (e.export === "full" || e.export === "summary"))
      .map(([model]) => model);

    const unaccounted = owed.filter(
      (model) => !(model in sectionOf()) && !(model in DEFERRED_SECTIONS),
    );
    expect(
      unaccounted,
      "the map says a person may have these and the bundle answers for neither rendering " +
        `nor deferring them:\n  ${unaccounted.join("\n  ")}`,
    ).toEqual([]);
    expect(owed.length).toBeGreaterThan(20);
  });

  it("never claims a section for a model the map withholds (AC4)", () => {
    const withheld = Object.entries(personalData())
      .filter(([, e]) => e.holds === "personal" && e.export === "none")
      .map(([model]) => model)
      .filter((model) => model in sectionOf());
    expect(
      withheld,
      `these are classified \`export: "none"\` and have a section anyway:\n  ${withheld.join("\n  ")}`,
    ).toEqual([]);
  });

  /**
   * The third direction, which neither check above reaches (M55 T55.1a).
   *
   * The two tests above both start from `holds: "personal"`, so between them
   * they say nothing at all about a model classified `holds: "none"`. A model
   * that holds nobody's data and is named in `sectionOf()` anyway is a leak in
   * the opposite direction from the one this file was built to catch: the
   * bundle is ONE PERSON's export, and a section built from a table that is
   * about the shop renders shop-wide rows into it.
   *
   * Green today at 67 declared sections and 0 deferred, so this is a ratchet
   * over a state that is already correct rather than a demand for new work.
   */
  it("never gives a section to a model that holds nobody's data", () => {
    const named = [...Object.keys(sectionOf()), ...Object.keys(DEFERRED_SECTIONS)];
    const classification = personalData() as unknown as Record<string, { holds: string }>;
    const impersonal = named.filter((model) => classification[model]?.holds !== "personal");
    expect(
      impersonal,
      'these are named in the export maps and are NOT classified `holds: "personal"`, so a ' +
        "person's own export would be built from a table that is not about them:\n  " +
        impersonal.join("\n  "),
    ).toEqual([]);
  });

  it("renders the refund attempts on a person's order, and none of the shop's own tokens", async () => {
    // M50 T50.3 (#667). Being named in `sectionOf()` is a DECLARATION that the
    // bundle renders the model; the bundle is hand-written, so the declaration
    // and the rendering are two different things and only this asserts the
    // second. A map entry with no rendering behind it is worse than an omission
    // — it makes the fail-closed test above pass while the person gets nothing.
    const user = await asUser(app);
    const order = await prisma.order.create({
      data: {
        orderNumber: `DEMO-EXP-${Math.random().toString(36).slice(2, 8)}`,
        userId: user.id,
        email: user.email,
        subtotalCents: 10000,
        totalCents: 10000,
        netCents: 8197,
        vatCents: 1803,
        shippingVatInclusive: true,
        giftPackaging: false,
        deliveryType: "HOME_DELIVERY",
        lines: { create: [{ productEntryId: null, title: "Bag", unitPriceCents: 10000 }] },
        refundAttempts: {
          create: [
            {
              outcome: "FAILED",
              amountMinor: 10000,
              currencyCode: "EUR",
              refundedBeforeMinor: 0,
              providerKey: "stripe",
              providerRef: "pi_secret_ref",
              failureReason: "card declined",
              idempotencyKey: "idem_secret_key",
            },
            {
              outcome: "SUCCEEDED",
              amountMinor: 10000,
              currencyCode: "EUR",
              refundedBeforeMinor: 0,
              providerKey: "stripe",
              providerRef: "pi_secret_ref_2",
              idempotencyKey: "idem_secret_key_2",
              // M68 T68.1 (#677). Seeded so the withheld-token assertion below
              // has a real value to be absent: asserting the absence of a
              // column nothing wrote passes against any implementation.
              refundRef: "re_secret_gateway_ref",
              refundRefSource: "GATEWAY",
              answeredAt: new Date(),
            },
          ],
        },
      },
    });

    const bundle = await buildExportBundle(user.id);
    const orders = bundle.sections.orders as { orderNumber: string; refundAttempts: unknown[] }[];
    const mine = orders.find((o) => o.orderNumber === order.orderNumber);

    // Both attempts, in order, and the refusal is the one that matters: "we
    // tried and the card was declined" is the answer to "where is my money",
    // and `refundedCents` alone cannot give it.
    expect(mine!.refundAttempts).toEqual([
      {
        amountMinor: 10000,
        currency: "EUR",
        outcome: "FAILED",
        failureReason: "card declined",
        claimedAt: expect.any(String),
        answeredAt: null,
      },
      {
        amountMinor: 10000,
        currency: "EUR",
        outcome: "SUCCEEDED",
        failureReason: null,
        claimedAt: expect.any(String),
        answeredAt: expect.any(String),
      },
    ]);

    // And nothing of the shop's own. The gateway references and the idempotency
    // token are the instance's arrangements with its provider, not facts about
    // this person, and a bundle is a document that leaves the building.
    //
    // `refundRef` is the newest of them (M68 T68.1, #677) and the closest call,
    // because the issue justifies the column partly by support. It stays out:
    // it is the handle the SHOP uses to ask the gateway a question. Recorded
    // here as an assertion rather than in a comment, because a disclosure
    // decision that only a comment carries is one the next renderer edit
    // reverses silently.
    const serialised = JSON.stringify(bundle);
    expect(serialised).not.toContain("pi_secret_ref");
    expect(serialised).not.toContain("idem_secret_key");
    expect(serialised).not.toContain("re_secret_gateway_ref");
    expect(serialised).not.toContain("refundRefSource");
  });

  /**
   * ⚠️ A weaker rule than it looks, and kept deliberately (#693).
   *
   * `sectionOf()` maps 69 models to 30 sections, so this iterates 30
   * deduplicated strings: `orders` alone answers for twelve models, and a
   * bundle that rendered `Order` while dropping `Claim` and `Shipment` passed
   * it every time. `export-bundle-models.test.ts` is the per-MODEL rule that
   * closes that gap by writing a row for each of the 69 and finding it again.
   *
   * This one stays because it fails FIRST and more cheaply when a whole section
   * disappears, and because a section that vanishes and a row that vanishes are
   * different defects with different fixes.
   */
  it("every section named in the map really exists in a built bundle", async () => {
    const user = await furnishedCustomer();

    const bundle = await buildExportBundle(user.id);

    const missing = [...new Set(Object.values(sectionOf()))].filter(
      (section) => !(section in bundle.sections),
    );
    expect(
      missing,
      `a model is mapped to a section the bundle does not build:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("owes nothing any more, and any future deferral names its task", () => {
    // T547.2b emptied this. The table stays, so the next model that cannot be
    // rendered yet has somewhere honest to go — an entry is a deferral on the
    // record, an absence is a model nobody decided about.
    expect(Object.keys(DEFERRED_SECTIONS)).toEqual([]);
    for (const [model, owner] of Object.entries(DEFERRED_SECTIONS)) {
      expect(owner, model).toMatch(/^T\d+\.\d\w? — .{10,}/);
    }
  });
});

describe("the document is well formed, full or empty (AC6, AC7)", () => {
  it("carries a pinned schema version", async () => {
    const user = await furnishedCustomer();
    const bundle = await buildExportBundle(user.id);
    // Changing the shape a person receives is a deliberate act, not a side
    // effect of an unrelated refactor.
    expect(bundle.schemaVersion).toBe(1);
    expect(EXPORT_SCHEMA_VERSION).toBe(1);
    expect(Date.parse(bundle.generatedAt)).not.toBeNaN();
    expect(bundle.subject).toEqual({ id: user.id, email: user.email });
  });

  it("gives an empty account empty sections rather than missing ones", async () => {
    const bare = await asUser(app);

    const bundle = await buildExportBundle(bare.id);

    for (const section of [...new Set(Object.values(sectionOf()))]) {
      expect(bundle.sections, section).toHaveProperty(section);
    }
    expect(bundle.sections.addresses).toEqual([]);
    expect(bundle.sections.taxProfile).toBeNull();
    expect(bundle.sections.publicProfile).toBeNull();
    // A preference nobody set still reads as its default — the person is
    // entitled to know what the answer currently IS.
    expect(bundle.sections.preferences).toMatchObject({ "notifications.order_updates": true });
  });

  it("refuses to build one for an account that has been erased", async () => {
    const user = await furnishedCustomer();
    await prisma.user.update({ where: { id: user.id }, data: { deletedAt: new Date() } });
    await expect(buildExportBundle(user.id)).rejects.toThrow();
  });

  /**
   * What this adds over the derived per-model guard (#693 AC 6).
   *
   * `export-bundle-models.test.ts` asks whether a row from each model ARRIVES.
   * This asks about the shape of what arrives — exactly one address rather than
   * a duplicate per query, `notifications` being an object with an `inbox`
   * rather than the array it used to be, the handle carrying the fixture's own
   * prefix. A witness search cannot see a section rendered twice, and a
   * cardinality check cannot see a model that never renders at all.
   */
  it("actually filled the sections it was given data for", async () => {
    const user = await furnishedCustomer();

    const bundle = await buildExportBundle(user.id);

    // Without this the assertions above would pass on a builder that returned
    // empty sections for everything.
    expect(bundle.sections.addresses).toHaveLength(1);
    // The section became an OBJECT in M41: the inbox is one of three things a
    // person is owed about notifications, beside what was sent to them and
    // which browsers they registered.
    const notifications = bundle.sections.notifications as { inbox: { title: string }[] };
    expect(notifications.inbox).toHaveLength(1);
    expect((bundle.sections.publicProfile as { handle: string }).handle).toContain("sara-");
    expect(notifications.inbox[0]?.title).toBe(user.marker);
    expect((bundle.sections.consents as { newsletter: unknown }).newsletter).not.toBeNull();
    expect(
      (bundle.sections.signIn as { sessions: unknown[]; trustedDevices: unknown[] }).sessions,
    ).toHaveLength(1);
    expect((bundle.sections.adminWorkspace as { savedViews: unknown[] }).savedViews).toHaveLength(
      1,
    );
  });

  /**
   * M51 T51.2a — the standing instructions, beside the messages they govern.
   *
   * The classification test above only proves the model is NAMED in a section.
   * A name with nothing behind it satisfies it, which is why this exists: it
   * writes a row and reads it back out of the bundle.
   *
   * #693 generalised exactly this technique to all 69 models in
   * `export-bundle-models.test.ts`. This one is KEPT because it goes a field
   * deeper than the general rule can: the derived guard asserts that the
   * group key reaches `channelPreferences`, and this asserts that the cadence
   * and the enabled flag arrive with it, which is the whole content of a
   * standing instruction.
   */
  it("hands back the channel preferences a person actually set", async () => {
    const user = await furnishedCustomer();
    await prisma.notificationPreference.create({
      data: {
        userId: user.id,
        groupKey: "marketing",
        channelKind: "email",
        enabled: true,
        cadence: "daily",
      },
    });

    const bundle = await buildExportBundle(user.id);

    const notifications = bundle.sections.notifications as {
      channelPreferences: { group: string; channel: string; enabled: boolean; cadence: string }[];
    };
    expect(notifications.channelPreferences).toEqual([
      expect.objectContaining({
        group: "marketing",
        channel: "email",
        enabled: true,
        cadence: "daily",
      }),
    ]);
    // And the M34 bag is still its own section: two stores, two places, so a
    // reader is never left deciding which of them the export meant.
    expect(bundle.sections.preferences).not.toBeUndefined();
  });
});
