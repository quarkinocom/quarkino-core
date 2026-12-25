import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asAdminWithCapability } = await import("../helpers/actors.js");
const { makePersonOf } = await import("../helpers/people.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { generateStorefrontKey } =
  await import("../../src/services/organization/storefront-key.service.js");
const { shippingFixture } = await import("../fixtures/shipping.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

/**
 * A created row lands in the organisation it belongs to (#707).
 *
 * Three create paths used to write `organizationId: ROOT_ORGANIZATION_ID`
 * while the matching reads narrowed by the acting organisation. That pairing
 * is worse than either half alone: the read guard looks correct and measures
 * nothing, because the column production writes only ever holds one value.
 *
 * ## Why each assertion is against a NON-root organisation
 *
 * Root is the default of the column, the default of the acting-organisation
 * resolver, and what the bug wrote. An assertion made in root passes on the
 * broken code and the fixed code alike. Every fixture below therefore mints a
 * second organisation and asserts the row landed THERE — the one arrangement
 * in which the constant and the correct answer differ.
 *
 * ## The three answers are not the same answer
 *
 * A form takes the organisation from the ADMINISTRATOR, because creating one
 * is an act of the back office and the acting organisation is what the header
 * resolved. A submission and a post take it from the FORM and the ENTRY, and
 * that is not a shortcut for "the request's organisation" — a public visitor
 * has no acting organisation at all, and the organisation of a submission is a
 * fact about what was submitted TO rather than about who sent it. Getting this
 * distinction wrong in the other direction would tie public writes to #712's
 * unanswered host-resolution question, which they do not depend on.
 */
describe("an org-scoped row is created where it belongs (#707)", () => {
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

  const uid = () => Math.random().toString(36).slice(2, 10);
  const otherOrg = () => prisma.organization.create({ data: { key: `o-${uid()}`, name: "Other" } });

  // --- Form: from the administrator's acting organisation --------------------

  it("a form created by an admin acting elsewhere is THEIRS, and their own list finds it", async () => {
    const org = await otherOrg();
    const actor = await asAdminWithCapability(app, ["forms:manage"]);
    const role = await prisma.role.create({
      data: {
        key: `r-${uid()}`,
        name: "R",
        level: 40,
        capabilities: { create: [{ capability: "forms:manage" }] },
      },
    });
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: org.id, status: "ACTIVE", roleId: role.id },
    });
    const headers = { cookie: actor.cookie, "x-organization": org.key };

    const created = await app.inject({
      method: "POST",
      url: "/admin/forms",
      headers,
      payload: { slug: "contact-us", title: "Contact us" },
    });
    expect(created.statusCode).toBe(201);

    const row = await prisma.form.findUniqueOrThrow({
      where: { id: created.json().form.id },
      select: { organizationId: true },
    });
    expect(row.organizationId).toBe(org.id);
    expect(row.organizationId).not.toBe(ROOT_ORGANIZATION_ID);

    // The half that made this a bug rather than an untidiness: the list has
    // narrowed by the acting organisation since M33 T33.5b, so a form written
    // into root vanished from its author's own screen on the next request.
    const listed = await app.inject({ method: "GET", url: "/admin/forms", headers });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().forms.map((f: { slug: string }) => f.slug)).toContain("contact-us");
  });

  // --- FormSubmission: from the form -----------------------------------------

  it("a public submission belongs to the FORM's organisation, not to root", async () => {
    const org = await otherOrg();
    const email = await prisma.formFieldDefinition.create({
      data: { key: "email", label: "Email", type: "EMAIL" },
    });
    await prisma.form.create({
      data: {
        organizationId: org.id,
        slug: "contact-us",
        title: "Contact us",
        status: "PUBLISHED",
        fields: { create: [{ fieldId: email.id, required: true, sortOrder: 0 }] },
      },
    });

    const res = await app.inject({
      method: "POST",
      url: "/forms/contact-us/submissions",
      payload: { values: { email: "sofia@example.com" } },
    });
    expect(res.statusCode).toBe(201);

    const submissions = await prisma.formSubmission.findMany({
      select: { organizationId: true },
    });
    expect(submissions).toEqual([{ organizationId: org.id }]);
  });

  // --- UgcPost: from the entry ----------------------------------------------

  it("a visitor's review belongs to the ENTRY's organisation, not to root", async () => {
    const org = await otherOrg();
    const type = await prisma.contentType.create({
      data: {
        key: `product-${uid()}`,
        name: "Product",
        kind: "COLLECTION",
        config: {
          ugc: {
            enabled: true,
            moderation: "manual",
            rating: { enabled: true, scale: 5, required: true },
            maxDepth: 2,
            allowUserReplies: true,
            fields: { name: "required", email: "required", text: "required" },
          },
        },
      },
    });
    const entry = await prisma.entry.create({
      data: {
        organizationId: org.id,
        contentTypeId: type.id,
        title: "A bag",
        slug: `bag-${uid()}`,
        status: "PUBLISHED",
        data: {},
      },
    });

    const res = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/reviews`,
      remoteAddress: "10.1.2.3",
      payload: {
        bodySource: "Great bag",
        rating: 5,
        authorName: "Sofia",
        authorEmail: "sofia@example.com",
      },
    });
    expect(res.statusCode).toBe(201);

    const posts = await prisma.ugcPost.findMany({ select: { organizationId: true } });
    expect(posts).toEqual([{ organizationId: org.id }]);
  });
  // --- Order: from the operator (desk) and from the cart (storefront) --------

  it("a storefront order belongs to the CART's organisation", async () => {
    // The arrangement that separates "derived from the cart" from "root by
    // constant": the basket is another organisation's, so the two disagree.
    // Since #1106 it is made the way a real one is — by that organisation's
    // storefront, naming itself with `x-storefront-key` — rather than by moving
    // a root cart by hand, which the per-shop basket no longer finds.
    const org = await otherOrg();
    const storefront = await prisma.storefrontKey.create({
      data: { organizationId: org.id, key: generateStorefrontKey(), label: "shop" },
    });
    await prisma.stockLocation.create({
      data: { organizationId: org.id, key: "default", name: "Main", isDefault: true },
    });
    await seedOrderWorkflowForTest();
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    const methodId = (await shippingFixture()).methods.express;
    const type = await prisma.contentType.create({
      data: { key: `product-${uid()}`, name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A bag",
        slug: `bag-${uid()}`,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability: "in_stock", reference: `REF-${uid()}` },
        organizationId: org.id,
      },
    });

    const user = await prisma.user.create({ data: { email: `b-${uid()}@x.com` } });
    const headers = {
      cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
      "x-storefront-key": storefront.key,
    };
    const added = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers,
      payload: { productId: product.id },
    });
    expect(added.statusCode).toBe(201);
    expect(await prisma.cart.findMany({ select: { organizationId: true } })).toEqual([
      { organizationId: org.id },
    ]);

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers,
      payload: {
        shippingMethodId: methodId,
        address: { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" },
        consentAccepted: true,
      },
    });
    expect(res.statusCode).toBe(201);

    const orders = await prisma.order.findMany({ select: { organizationId: true } });
    expect(orders).toEqual([{ organizationId: org.id }]);
  });

  it("a desk draft belongs to the operator's acting organisation", async () => {
    const org = await otherOrg();
    await seedOrderWorkflowForTest();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "\u20ac", minorUnit: 2, isDefault: true },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    const taxClass = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: taxClass.id,
        taxZoneId: zone.id,
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
    await bustSaleRules();

    // The product is the acting organisation's: since #1115 a desk draft sells
    // only the order's own organisation's stock, and a root product on a draft
    // filed elsewhere is refused as an unknown piece. Its stock moves in the
    // organisation's own default location, which a fresh organisation needs.
    await prisma.stockLocation.create({
      data: { organizationId: org.id, key: "default", name: "Main", isDefault: true },
    });
    const product = await prisma.entry.create({
      data: {
        organizationId: org.id,
        contentTypeId: type.id,
        title: "A bag",
        slug: `bag-${uid()}`,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability: "in_stock", reference: `REF-${uid()}` },
      },
    });
    const customer = await prisma.user.create({ data: { email: `c-${uid()}@x.com` } });
    await makePersonOf(customer.id, org.id);

    // A member of `org` holding the desk capability THERE — not a root
    // super-admin, whose acting organisation would be root and would make the
    // assertion pass on the broken code.
    const actor = await asAdminWithCapability(app, []);
    const role = await prisma.role.create({
      data: {
        key: `r-${uid()}`,
        name: "R",
        level: 40,
        capabilities: { create: [{ capability: "order_desk:manage" }] },
      },
    });
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: org.id, status: "ACTIVE", roleId: role.id },
    });

    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie: actor.cookie, "x-organization": org.key },
      payload: { userId: customer.id, lines: [{ productEntryId: product.id }] },
    });
    expect(res.statusCode).toBe(201);

    const orders = await prisma.order.findMany({ select: { organizationId: true } });
    expect(orders).toEqual([{ organizationId: org.id }]);
  });

  // --- Coupon: from the administrator's acting organisation (#826) -----------

  /**
   * The fourth create path with the same shape, filed separately as #826 and
   * found by a different route: `createCoupon` opened with
   * `const organizationId = ROOT_ORGANIZATION_ID;` — not a defaulted parameter
   * but a local constant, so no caller could have passed anything else.
   *
   * It is on a MONEY object, which is what makes it worse than the three
   * above: the coupon was live on root's storefront (the lookup by code was not
   * narrowed then; it is since #1076), it was editable by the root organisation
   * that did not author it, and it consumed the globally unique `code` — so the
   * organisation that meant to mint that code never could.
   */
  it("a coupon created by an operator acting elsewhere is THEIRS, and they can read it back", async () => {
    const org = await otherOrg();
    const actor = await asAdminWithCapability(app, ["coupons:manage"]);
    const role = await prisma.role.create({
      data: {
        key: `r-${uid()}`,
        name: "R",
        level: 40,
        capabilities: { create: [{ capability: "coupons:manage" }] },
      },
    });
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: org.id, status: "ACTIVE", roleId: role.id },
    });
    const headers = { cookie: actor.cookie, "x-organization": org.key };

    const created = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers,
      payload: { code: "xorg", rules: [] },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().coupon.id;

    const row = await prisma.coupon.findUniqueOrThrow({
      where: { id },
      select: { organizationId: true, rulebook: { select: { organizationId: true } } },
    });
    expect(row.organizationId).toBe(org.id);
    expect(row.organizationId).not.toBe(ROOT_ORGANIZATION_ID);

    // The rulebook minted alongside it is the same row in the same sense: a
    // coupon's rules live there, and one written into root is a promotion the
    // root organisation can edit and its author cannot.
    expect(row.rulebook.organizationId).toBe(org.id);

    // A create whose result the creator cannot read is never correct, and this
    // is the half the 201 hid: both reads narrow by the acting organisation
    // and both answered as though the coupon did not exist.
    const read = await app.inject({ method: "GET", url: `/admin/coupons/${id}`, headers });
    expect(read.statusCode).toBe(200);
    const listed = await app.inject({ method: "GET", url: "/admin/coupons", headers });
    expect(listed.json().total).toBe(1);
  });
});
