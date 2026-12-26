import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";

/**
 * The buyer's own library, end to end (M62b T62.8, #1).
 *
 * ## What this file is defending
 *
 * `POST /me/downloads/{id}/link` is a **capability mint** wearing a list's
 * clothes. It returns an unforgeable token that opens a file and outlives the
 * request, which makes two failures worth more than the rest of the surface put
 * together: reaching somebody else's entitlement, and an allowance that quietly
 * resets when a new link is minted. The second is the subtle one — every test
 * of "can I download my file" passes while `download_limit` means nothing to
 * anybody willing to click twice.
 *
 * So the load-bearing cases assert over the STORED ROW: the use count after a
 * re-issue, and the old token being dead the instant a new one exists.
 *
 * ## The album is `members`-gated on purpose
 *
 * A digital product's album is typically not public, and a buyer who paid for
 * the file is usually not a member. Two independent gates that each look
 * correct — "you are not a member" and "you bought this" — meeting on one
 * request is exactly where a purchased download stops working, so the fixture
 * puts them both in the path rather than testing the easy configuration.
 */
/**
 * Storage is faked at `getMediaStorage`, so a download streams real bytes
 * without an S3 endpoint. The file's CONTENT is not what this file is about —
 * what matters is that the request reached storage at all, which is the only
 * proof that the gate let it through rather than the assertion agreeing with a
 * stub one layer up.
 */
const objectStore = vi.hoisted(() => ({ reads: [] as string[] }));
vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/storage/s3-storage.js")>();
  const { Readable } = await import("node:stream");
  // The one fake, handed back by both accessors — see the note below.
  const fake = {
    getObject: (key: string) => {
      objectStore.reads.push(key);
      const bytes = Buffer.from("the file");
      return Promise.resolve({ body: Readable.from(bytes), contentLength: bytes.length });
    },
  };
  // Both accessors hand back the SAME fake (M60 T60.9). Since targets landed,
  // an asset's own bytes are reached through `storageForTarget(row)`, and
  // `storageForTarget(null)` calls the module's own `getMediaStorage` binding
  // — which a module mock does not intercept, because the call never leaves
  // the module. Overriding only `getMediaStorage` therefore stubs nothing on
  // an asset path, silently: the request would reach the real driver.
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const mockStripe = vi.hoisted(() => ({
  refundPaymentIntent: vi.fn().mockResolvedValue({ id: "re_1" }),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { asUser } = await import("../helpers/actors.js");
const { createOrderFromCart } = await import("../../src/services/checkout/checkout.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

interface Entitlement {
  id: string;
  title: string;
  fileName: string | null;
  orderNumber: string | null;
  expiresAt: string;
  expired: boolean;
  availableUntil: string | null;
  maxUses: number;
  usedCount: number;
  remainingUses: number;
  issueCount: number;
}
interface Library {
  downloads: Entitlement[];
  total: number;
  page: number;
  pageSize: number;
}
interface Link {
  url: string;
  expiresAt: string;
  remainingUses: number;
  issueCount: number;
}

const CONSENT = { consentAccepted: true, email: "buyer@x.com" } as const;

let seq = 0;
let typeId: string;
let albumKey: string;

describe("the buyer's library (T62.8)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyCache();
    // Guests may buy; the library is what they cannot have.
    await prisma.setting.create({
      data: {
        key: "checkout_guest_enabled",
        group: "commerce",
        label: "guest",
        type: "BOOLEAN",
        value: true,
      },
    });

    albumKey = "product_files";
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key: albumKey,
        label: "Files",
        type: "ALBUM",
        // `members`, not `public` — see the file header.
        config: { assetKind: "RAW", access: "members" },
      },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        isRoutable: true,
        fields: { create: [{ fieldId: field.id, sortOrder: 0 }] },
      },
    });
    typeId = type.id;
  });

  /** A published DIGITAL product delivering one file. */
  async function makeProduct(fileName = "guide.pdf") {
    seq += 1;
    const asset = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `k-${seq}`,
        checksum: `c-${seq}`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: fileName,
      },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: `Item ${seq}`,
        slug: `item-${seq}`,
        urlEncode: `item-${seq}`,
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {
          price_cents: 100000,
          availability: "in_stock",
          product_kind: "DIGITAL",
          [albumKey]: [{ assetId: asset.id }],
        },
      },
    });
  }

  /** A paid digital order for `userId` (null = a guest), with its grants issued. */
  async function buy(entryIds: string[], userId: string | null) {
    seq += 1;
    // One cart per account, so a second purchase needs the first one gone.
    if (userId) await prisma.cart.deleteMany({ where: { userId } });
    const cart = await prisma.cart.create({
      data: {
        token: `tok-${seq}`,
        userId,
        lines: { create: entryIds.map((id) => ({ productEntryId: id, unitPriceCents: 100000 })) },
      },
      include: { lines: true, coupons: true },
    });
    const order = await createOrderFromCart(cart, { ...CONSENT }, userId);
    await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });
    return order;
  }

  async function library(cookie: string, query = ""): Promise<Library> {
    const res = await app.inject({
      method: "GET",
      url: `/me/downloads${query}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as Library;
  }

  const mintLink = (cookie: string, id: string) =>
    app.inject({ method: "POST", url: `/me/downloads/${id}/link`, headers: { cookie } });

  const fetchFile = (url: string) =>
    app.inject({ method: "GET", url: url.replace(/^https?:\/\/[^/]+/, "") });

  // --- F-133: a guest, F-134: the window --------------------------------------

  it("🔴 F-133: a guest is mailed a link to each file they bought, and it opens", async () => {
    // The panel's default asks a file's buyer for an account; this shop does not.
    await prisma.contentType.update({
      where: { key: "product" },
      data: { config: { sale: { enabled: true, values: { require_account: false } } } },
    });
    await bustSaleRules();
    const product = await makeProduct("manual.pdf");
    const order = await buy([product.id], null);

    const mails = mockNotify.notify.mock.calls.filter(([key]) => key === "order.download_ready");
    expect(mails, "the guest was sent nothing").toHaveLength(1);
    const [, context, options] = mails[0]!;
    expect(options).toMatchObject({
      anonymous: { address: CONSENT.email, originType: "order", originId: order.id },
    });
    expect(context).toMatchObject({ orderNumber: order.orderNumber, entryTitle: product.title });
    expect((await fetchFile(context.downloadUrl)).statusCode).toBe(200);

    // Nothing is sent to an account: its files are in the library.
    mockNotify.notify.mockClear();
    await buy([(await makeProduct()).id], (await asUser(app)).id);
    expect(
      mockNotify.notify.mock.calls.filter(([key]) => key === "order.download_ready"),
    ).toHaveLength(0);
  });

  it("🔴 F-134: the window ends the purchase, and a link never moves it", async () => {
    const buyer = await asUser(app);
    await buy([(await makeProduct()).id], buyer.id);
    const [before] = (await library(buyer.cookie)).downloads;
    const link = (await mintLink(buyer.cookie, before!.id)).json() as Link;
    expect(new Date(link.expiresAt).getTime()).toBeLessThan(Date.parse(before!.availableUntil!));
    const [after] = (await library(buyer.cookie)).downloads;
    expect(after!.availableUntil, "the link moved the window").toBe(before!.availableUntil);

    // A link asked for near the end stops with the window, not after it.
    const soon = new Date(Date.now() + 60_000);
    await prisma.downloadGrant.update({
      where: { id: before!.id },
      data: { availableUntil: soon },
    });
    const late = (await mintLink(buyer.cookie, before!.id)).json() as Link;
    expect(late.expiresAt).toBe(soon.toISOString());

    await prisma.downloadGrant.update({
      where: { id: before!.id },
      data: { availableUntil: new Date(Date.now() - 1000) },
    });
    const closed = await mintLink(buyer.cookie, before!.id);
    expect(closed.statusCode, closed.body).toBe(409);
    expect(closed.json().error.key).toBe("downloads.window_closed");
  });

  // --- AC 1: the list ------------------------------------------------------

  it("lists exactly this buyer's entitlements, paginated", async () => {
    const buyer = await asUser(app);
    const product = await makeProduct("manual.pdf");
    const order = await buy([product.id], buyer.id);

    const view = await library(buyer.cookie);
    expect(view).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(view.downloads[0]).toMatchObject({
      title: product.title,
      fileName: "manual.pdf",
      orderNumber: order.orderNumber,
      maxUses: 5,
      usedCount: 0,
      remainingUses: 5,
      // One issue already: the purchase itself.
      issueCount: 1,
      expired: false,
    });
  });

  it("🔴 an account with a phone and no email finds its file there and opens it (#68)", async () => {
    // Its one way to the file: the emailed link is a guest's, and it has no email.
    const buyer = await asUser(app, {
      email: null,
      phone: "+15550100001",
      phoneVerifiedAt: new Date(),
    });
    const order = await buy([(await makeProduct("manual.pdf")).id], buyer.id);
    await prisma.order.update({
      where: { id: order.id },
      data: { email: null, phone: "+15550100001" },
    });

    const { downloads } = await library(buyer.cookie);
    expect(downloads).toHaveLength(1);
    const link = await mintLink(buyer.cookie, (downloads[0] as { id: string }).id);
    expect(link.statusCode, link.body).toBeLessThan(300);
    const file = await fetchFile((link.json() as { url: string }).url);
    expect(file.statusCode).toBe(200);
    expect(file.body).toBe("the file");
  });

  it("shows a buyer nothing of another buyer's purchases", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await buy([(await makeProduct()).id], alice.id);

    expect((await library(bob.cookie)).total).toBe(0);
    expect((await library(alice.cookie)).total).toBe(1);
  });

  it("gives a guest's order to no library at all", async () => {
    // 🔒 The entitlement belongs to an ACCOUNT, never to the email snapshot.
    // Someone registering with a guest's address must not inherit their files.
    // `require_account` is the panel default and would refuse the purchase
    // outright, so it is relaxed here to build the case it protects against.
    await prisma.contentType.update({
      where: { key: "product" },
      data: { config: { sale: { enabled: true, values: { require_account: false } } } },
    });
    await bustSaleRules();
    const order = await buy([(await makeProduct()).id], null);
    expect(await prisma.downloadGrant.count({ where: { orderId: order.id } })).toBe(1);

    const impostor = await asUser(app, { email: "buyer@x.com" });
    expect((await library(impostor.cookie)).total).toBe(0);
  });

  it("is 401 for a guest on both endpoints", async () => {
    const read = await app.inject({ method: "GET", url: "/me/downloads" });
    const write = await app.inject({ method: "POST", url: "/me/downloads/whatever/link" });
    expect([read.statusCode, write.statusCode]).toEqual([401, 401]);
  });

  // --- AC 7: the same file on two orders -----------------------------------

  it("lists a file bought twice TWICE, each naming its own order", async () => {
    const buyer = await asUser(app);
    const product = await makeProduct();
    const first = await buy([product.id], buyer.id);
    const second = await buy([product.id], buyer.id);

    const view = await library(buyer.cookie);
    expect(view.total).toBe(2);
    // Two purchases, two allowances, two expiries. Collapsing them would have
    // to pick one and would hide the other's remaining downloads.
    expect(new Set(view.downloads.map((d) => d.orderNumber))).toEqual(
      new Set([first.orderNumber, second.orderNumber]),
    );
    expect(new Set(view.downloads.map((d) => d.id)).size).toBe(2);
  });

  // --- AC 2: 🔒 no existence disclosure -------------------------------------

  it("answers another buyer's entitlement id exactly as an invented one", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await buy([(await makeProduct()).id], alice.id);
    const hers = await prisma.downloadGrant.findFirstOrThrow();

    const foreign = await mintLink(bob.cookie, hers.id);
    const invented = await mintLink(bob.cookie, "cl00000000000000000000000");

    expect(foreign.statusCode).toBe(404);
    expect(invented.statusCode).toBe(404);
    // Asserted against EACH OTHER, not merely against 404: a body that differed
    // by one word would still be an oracle.
    expect(foreign.json()).toEqual(invented.json());
    // And nothing was minted — her token is untouched.
    const after = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: hers.id } });
    expect(after.tokenHash).toBe(hers.tokenHash);
    expect(after.issueCount).toBe(1);
  });

  // --- AC 3: a fresh grant, and the allowance that survives it --------------

  it("mints a fresh link and kills the previous one at that instant", async () => {
    const buyer = await asUser(app);
    await buy([(await makeProduct()).id], buyer.id);
    const before = await prisma.downloadGrant.findFirstOrThrow();

    const [id] = (await library(buyer.cookie)).downloads.map((d) => d.id);
    const res = await mintLink(buyer.cookie, id!);
    expect(res.statusCode).toBe(200);
    const link = res.json() as Link;
    expect(link.url).toContain("/albums/");
    expect(link.issueCount).toBe(2);

    const after = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: before.id } });
    // One row, one live token — never two — and the old hash is gone, so an
    // email from last month stops working the moment a new link is asked for.
    expect(await prisma.downloadGrant.count()).toBe(1);
    expect(after.tokenHash).not.toBe(before.tokenHash);
    expect(after.issueCount).toBe(2);
    expect(after.lastIssuedAt).not.toBeNull();
  });

  it("does NOT reset the purchase's allowance when a new link is minted", async () => {
    const buyer = await asUser(app);
    await buy([(await makeProduct()).id], buyer.id);
    const [id] = (await library(buyer.cookie)).downloads.map((d) => d.id);

    // Spend two downloads through the real download route.
    for (let i = 0; i < 2; i++) {
      const link = (await mintLink(buyer.cookie, id!)).json() as Link;
      expect((await fetchFile(link.url)).statusCode).toBe(200);
    }

    const row = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: id! } });
    // THE assertion: three issues, two downloads. A limit that reset on
    // re-issue would read `usedCount: 0` here and mean nothing at all.
    expect(row.usedCount).toBe(2);
    expect(row.issueCount).toBe(3);
    expect((await library(buyer.cookie)).downloads[0]).toMatchObject({
      usedCount: 2,
      remainingUses: 3,
    });
  });

  it("refuses a mint once the allowance is spent, rather than issuing another", async () => {
    const buyer = await asUser(app);
    await buy([(await makeProduct()).id], buyer.id);
    const [id] = (await library(buyer.cookie)).downloads.map((d) => d.id);
    await prisma.downloadGrant.update({
      where: { id: id! },
      data: { usedCount: 5, usedAt: new Date() },
    });

    const res = await mintLink(buyer.cookie, id!);
    expect(res.statusCode).toBe(409);
    const row = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: id! } });
    expect(row.issueCount).toBe(1);
  });

  it("🔒 refuses the previous token after a re-issue", async () => {
    const buyer = await asUser(app);
    await buy([(await makeProduct()).id], buyer.id);
    const [id] = (await library(buyer.cookie)).downloads.map((d) => d.id);

    const first = (await mintLink(buyer.cookie, id!)).json() as Link;
    const second = (await mintLink(buyer.cookie, id!)).json() as Link;
    expect(second.url).not.toBe(first.url);

    // The old token matches no grant at all now, so it is not "an invalid link
    // for this file" — it is not a link, and the album's OWN gate answers: 401
    // to nobody, 404 to a signed-in non-member. Either way it does not open the
    // file, which is the property that matters.
    expect((await fetchFile(first.url)).statusCode).toBe(401);
    const asBuyer = await app.inject({
      method: "GET",
      url: first.url.replace(/^https?:\/\/[^/]+/, ""),
      headers: { cookie: buyer.cookie },
    });
    expect(asBuyer.statusCode).toBe(404);

    expect((await fetchFile(second.url)).statusCode).toBe(200);
    // Exactly one download happened, by the live token.
    const row = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: id! } });
    expect(row.usedCount).toBe(1);
  });

  it("downloads a MEMBERS-gated album with a purchase token, and refuses without one", async () => {
    // The two-gates case: the buyer holds no membership, and the file is theirs.
    const buyer = await asUser(app);
    await buy([(await makeProduct()).id], buyer.id);
    const [id] = (await library(buyer.cookie)).downloads.map((d) => d.id);
    const link = (await mintLink(buyer.cookie, id!)).json() as Link;

    expect((await fetchFile(link.url)).statusCode).toBe(200);
    // Without the token the album's own gate still applies untouched: a
    // signed-in non-member gets 404, exactly as M48 decided.
    const bare = link.url.replace(/[?&]token=[^&]+/, "");
    const res = await app.inject({
      method: "GET",
      url: bare.replace(/^https?:\/\/[^/]+/, ""),
      headers: { cookie: buyer.cookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it("🔒 refuses to mint a LEAD grant for a members-gated album", () => {
    // The first half of the purchase bypass's safety argument, asserted rather
    // than argued: a lead grant can only exist where the album asked for one.
    // If this ever stops being true, a lead form becomes a way to mint a token
    // that `consumeOrderGrant`'s sibling branch would honour.
    return makeProduct().then(async (product) => {
      const res = await app.inject({
        method: "POST",
        url: `/content/product/${product.slug}/albums/${albumKey}/lead`,
        payload: { email: "lead@example.com", consent: true },
      });
      expect(res.statusCode).toBe(400);
      expect(await prisma.downloadGrant.count()).toBe(0);
    });
  });

  it("🔒 does not let a LEAD grant open a members-gated album", async () => {
    // The second half. The row is written directly, because the endpoint above
    // refuses to create it — which is the point: even if one existed, the
    // bypass requires an ORDER, so the album's own gate still answers.
    const product = await makeProduct();
    const token = "a".repeat(43);
    await prisma.downloadGrant.create({
      data: {
        entryId: product.id,
        fieldKey: albumKey,
        itemIndex: 0,
        email: "lead@example.com",
        tokenHash: createHash("sha256").update(token).digest("hex"),
        expiresAt: new Date(Date.now() + 3_600_000),
        // No orderId — this is a lead grant, and that is the whole test.
      },
    });

    const res = await app.inject({
      method: "GET",
      url:
        `/content/product/${product.slug}/albums/${albumKey}/0/download` +
        `?locale=en&token=${token}`,
    });
    expect(res.statusCode).toBe(401);
    // Not spent either: the bypass did not run, so nothing was consumed.
    const grant = await prisma.downloadGrant.findFirstOrThrow();
    expect(grant.usedCount).toBe(0);
  });

  // --- AC 5: expiry is not a dead end --------------------------------------

  it("re-mints a link for an expired entitlement", async () => {
    const buyer = await asUser(app);
    await buy([(await makeProduct()).id], buyer.id);
    const [id] = (await library(buyer.cookie)).downloads.map((d) => d.id);
    await prisma.downloadGrant.update({
      where: { id: id! },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    // Still listed, and honest about it — hiding it would make the dead end.
    const view = await library(buyer.cookie);
    expect(view.downloads[0]).toMatchObject({ expired: true, remainingUses: 5 });

    const link = (await mintLink(buyer.cookie, id!)).json() as Link;
    expect(new Date(link.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect((await fetchFile(link.url)).statusCode).toBe(200);
  });

  // --- AC 4: refunds -------------------------------------------------------

  it("drops the entitlement when the order is refunded, and refuses a mint", async () => {
    const buyer = await asUser(app);
    const order = await buy([(await makeProduct()).id], buyer.id);
    const [id] = (await library(buyer.cookie)).downloads.map((d) => d.id);
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentStatus: "PAID", paymentIntentId: `pi_${++seq}` },
    });

    await transitionOrder(order.id, "refunded", { kind: "system", reason: "test" });

    expect((await library(buyer.cookie)).total).toBe(0);
    expect((await mintLink(buyer.cookie, id!)).statusCode).toBe(404);
  });

  it("KEEPS the entitlement through a partial refund — the declared rule", async () => {
    // Refunds are recorded against the ORDER, with no allocation to lines, so
    // nothing here can tell whether the money returned was for the file or for
    // the postage beside it. Revoking would take a file from somebody refunded
    // €5 of shipping; not revoking is visible to the operator, who can cancel
    // the order — the state change that DOES revoke.
    const buyer = await asUser(app);
    const order = await buy([(await makeProduct()).id], buyer.id);
    // A partial refund is `refundedCents > 0` on an order still PAID and still
    // in its paid state — there is no `PARTIALLY_REFUNDED` payment status, and
    // that absence is precisely why the rule had to be decided rather than read
    // off the model.
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentStatus: "PAID", refundedCents: 1000 },
    });

    const view = await library(buyer.cookie);
    expect(view.total).toBe(1);
    const link = (await mintLink(buyer.cookie, view.downloads[0]!.id)).json() as Link;
    expect((await fetchFile(link.url)).statusCode).toBe(200);
  });

  // --- AC 6: 🔒 the tier ---------------------------------------------------

  it("declares the mint metered and the list not", async () => {
    const spec = app.swagger() as unknown as {
      paths: Record<string, Record<string, { "x-rate-limit-tier"?: string }>>;
    };
    expect(spec.paths["/me/downloads/{id}/link"]!.post!["x-rate-limit-tier"]).toBe("metered");
    expect(spec.paths["/me/downloads"]!.get!["x-rate-limit-tier"]).toBe("authenticated-read");
  });
});
