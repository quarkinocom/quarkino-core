import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asOperatorIn, ensureSystemRole, giveSystemRole } from "../../helpers/actors.js";

vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");
const { setFeature } = await import("../../helpers/features.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

/**
 * Whose people an operator sees, asked of EVERY read of the admin (#222).
 *
 * Two people are planted with details nothing else holds: a stranger, who has
 * dealt only with another organisation, and a customer of this one, whose
 * account has an address this organisation was never given. An operator holding
 * every permission in this organisation then reads every GET there is under
 * `/admin`, by the running app's own document, with each planted id in turn
 * wherever a path or a query takes one. No answer may hold the stranger, or the
 * customer's own address.
 *
 * So a new way to a person is found by existing: it is walked the day it is
 * added, and nobody has to remember this file. The same walk as the instance's
 * super-admin is the control: if the planted people showed nowhere to somebody
 * who may see them, the walk would prove nothing.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app.close());

type Headers = Record<string, string>;
const STRANGER = {
  email: "stranger-secret@planted.test",
  phone: "+15550001111",
  firstName: "Xanthippe",
  lastName: "Strangerson",
};
/** A customer of the shop without a name, whose address the shop was never given. */
const CUSTOMER_SECRET = "customer-secret@planted.test";
/** An operator of the instance without a name, who worked in the shop's records. */
const INSTANCE_OPERATOR = "root-secret@walk.test";
const localPartOf = (email: string) => email.split("@")[0]!;

/** Everything the instance and the other organisation hold about somebody. */
async function plant(userId: string, email: string, organizationId: string) {
  const type = await prisma.contentType.create({
    data: { key: `t${userId.slice(-6)}`, name: "T", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: { organizationId, contentTypeId: type.id, title: "E", slug: userId, data: {} },
  });
  const form = await prisma.form.create({ data: { organizationId, slug: userId, title: "F" } });
  const money = { subtotalCents: 0, totalCents: 0, netCents: 0, vatCents: 0 };
  const order = await prisma.order.create({
    data: {
      organizationId,
      orderNumber: `O-${userId}`,
      userId,
      email,
      customerActedAt: new Date(),
      ...money,
    },
  });
  const submission = await prisma.formSubmission.create({
    data: { organizationId, formId: form.id, userId, contactEmail: email, valuesJson: [] },
  });
  const opened = await prisma.case.create({
    data: {
      organizationId,
      userId,
      contentTypeId: type.id,
      trackingCode: userId.toUpperCase(),
      data: {},
    },
  });
  const assetId = await anAssetIn(organizationId, "RAW");
  await prisma.caseDocument.create({
    data: { userId, caseId: opened.id, assetId, type: "id", status: "pending" },
  });
  await prisma.stockLocation.create({
    data: { organizationId, key: "main", name: "Main", isDefault: true },
  });
  const unit = await ensureImplicitUnit(entry.id);
  const cart = await prisma.cart.create({ data: { organizationId, userId } });
  await prisma.reservation.create({
    data: {
      productEntryId: entry.id,
      productUnitId: unit.id,
      cartId: cart.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const category = await prisma.membershipPlanCategory.create({
    data: { organizationId, key: `c${userId.slice(-6)}`, name: "C" },
  });
  const plan = await prisma.membershipPlan.create({
    data: {
      organizationId,
      key: `p${userId.slice(-6)}`,
      name: "P",
      categoryId: category.id,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 12,
    },
  });
  await prisma.subscription.create({
    data: {
      userId,
      planId: plan.id,
      planCategoryId: category.id,
      status: "ACTIVE",
      source: "PURCHASED",
      startsAt: new Date(Date.now() - 86_400_000),
      endsAt: new Date(Date.now() + 86_400_000),
    },
  });
  const post = await prisma.ugcPost.create({
    data: {
      organizationId,
      entryId: entry.id,
      kind: "COMMENT",
      userId,
      authorEmail: email,
      bodySource: "hi",
      bodyHtml: "hi",
    },
  });
  const conversation = await prisma.helpdeskConversation.create({
    data: { organizationId, channel: "portal", requesterUserId: userId, requesterEmail: email },
  });
  await prisma.remark.create({
    data: { targetType: "user", targetId: userId, authorId: userId, body: email },
  });
  await prisma.auditLog.create({
    data: {
      action: "user.update",
      actorId: userId,
      targetType: "user",
      targetId: userId,
      organizationId,
      metadata: { email },
    },
  });
  await prisma.loginAttempt.create({
    data: { email, success: false, method: "otp", context: "admin", ipAddress: "192.0.2.1" },
  });
  await prisma.newsletterSubscriber.create({ data: { email, unsubscribeToken: `u-${userId}` } });
  const wallet = await prisma.wallet.create({
    data: { ownerUserId: userId, currencyCode: "EUR", title: email, code: `W-${userId}` },
  });
  return [userId, ...[order, submission, opened, post, conversation, wallet].map((row) => row.id)];
}

async function world() {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  for (const key of ["wallet", "newsletter", "helpdesk_tickets"]) {
    await setFeature(key, true);
  }
  const shop = await prisma.organization.create({ data: { key: "walk-shop", name: "Shop" } });
  const other = await prisma.organization.create({ data: { key: "walk-other", name: "Other" } });
  const stranger = await prisma.user.create({ data: STRANGER });
  const strangers = await plant(stranger.id, STRANGER.email, other.id);
  const customer = await prisma.user.create({
    data: { email: CUSTOMER_SECRET },
  });
  const customers = await plant(customer.id, "given@order.test", shop.id);

  const operator = await asOperatorIn(app, shop, ["users:manage"]);
  await prisma.membership.updateMany({
    where: { userId: operator.id, organizationId: shop.id },
    data: { roleId: await ensureSystemRole("super_admin") },
  });
  await invalidateUser(operator.id);
  const admin = await prisma.user.create({ data: { email: INSTANCE_OPERATOR, role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  await prisma.auditLog.create({
    data: {
      actorId: admin.id,
      action: "entry.update",
      targetType: "entry",
      targetId: "e",
      organizationId: shop.id,
    },
  });
  return {
    tenant: operator.headers as Headers,
    instance: { cookie: `access_token=${app.jwt.sign({ userId: admin.id })}` },
    /** The person's id first, then a record of each kind about them. */
    strangers,
    customers,
  };
}

interface Read {
  path: string;
  url: string;
}
const NAMES_A_PERSON =
  /^(user|owner|customer|requester|author|assignee|actor)Id$|^(createdBy|ids)$/;

/** Every GET under `/admin`, with the id in each place a person's may go, and searched for. */
function reads(id: string): Read[] {
  type Parameter = { name?: string; in?: string };
  const { paths } = app.swagger() as unknown as {
    paths: Record<string, { get?: { parameters?: Parameter[] } }>;
  };
  return Object.entries(paths).flatMap(([path, { get }]) => {
    if (!get || !path.startsWith("/admin")) return [];
    // A stream never ends, so it is not read here.
    if (/stream|events$/.test(path) && path.includes("realtime")) return [];
    const url = path
      .replace("{targetType}", "user")
      .replace("{ownerType}", "users")
      .replace("{key}", "people.customers")
      .replace(/\{\w+\}/g, id);
    const query = (get.parameters ?? [])
      .filter((one) => one.in === "query")
      .map((one) => one.name!);
    const asked = query.filter((name) => NAMES_A_PERSON.test(name)).map((name) => `${name}=${id}`);
    if (query.includes("q")) asked.push(`q=${STRANGER.firstName}`, `q=${STRANGER.email}`);
    return [{ path, url }, ...asked.map((one) => ({ path, url: `${url}?${one}` }))];
  });
}

/** The reads whose answer holds one of these, beyond an id or a word the request itself carried. */
async function answersHolding(headers: Headers, ids: readonly string[], marks: readonly string[]) {
  const holding: string[] = [];
  let answered = 0;
  // Every read with the person's id, then those that take an id with each record's.
  const urls = new Set(
    ids
      .flatMap((id, at) => reads(id).filter(({ url }) => at === 0 || url.includes(id)))
      .map(({ url }) => url),
  );
  const reports = await app.inject({ method: "GET", url: "/admin/reports/", headers });
  for (const { key } of (reports.json() as { reports: { key: string }[] }).reports) {
    urls.add(`/admin/reports/${key}`);
  }
  for (const url of urls) {
    const { statusCode, body } = await app.inject({ method: "GET", url, headers });
    if (statusCode === 200) answered += 1;
    const asked = decodeURIComponent(url);
    if (statusCode < 300 && marks.some((mark) => body.includes(mark) && !asked.includes(mark))) {
      holding.push(url);
    }
  }
  return { holding, answered };
}

describe("every read of the admin, for somebody outside the organisation", () => {
  it("🔴 shows an operator no stranger, and no address of a customer's own account", async () => {
    const { tenant, instance, strangers, customers } = await world();
    // The first part of an address is in the whole one, so it finds both.
    const strangerMarks = [
      strangers[0]!,
      localPartOf(STRANGER.email),
      STRANGER.phone,
      STRANGER.lastName,
    ];
    const kept = [localPartOf(CUSTOMER_SECRET), localPartOf(INSTANCE_OPERATOR)];

    const forTenant = await answersHolding(tenant, strangers, strangerMarks);
    expect(forTenant.holding).toEqual([]);
    expect((await answersHolding(tenant, customers, kept)).holding).toEqual([]);
    // The operator really was answered, and the people really are there to be seen.
    expect(forTenant.answered).toBeGreaterThan(80);
    const control = await answersHolding(instance, strangers, strangerMarks);
    expect(control.holding.length, control.holding.join("\n")).toBeGreaterThan(12);
    // The instance's own staff read the lists as they did: by the first part of the address.
    const names = await answersHolding(instance, customers, [localPartOf(CUSTOMER_SECRET)]);
    expect(names.holding.length).toBeGreaterThan(5);
  }, 240_000);
});
