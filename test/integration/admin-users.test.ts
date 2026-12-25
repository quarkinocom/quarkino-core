import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T4.2 — admin user list + detail endpoints.

describe("admin users API", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({
      data: { email: "admin@example.com", firstName: "Site", lastName: "Admin", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    await prisma.user.create({
      data: {
        email: "sofia.rossi@example.com",
        firstName: "Sofia",
        lastName: "Rossi",
        passwordHash: "x",
      },
    });
    await prisma.user.create({ data: { email: "banned@example.com", status: "DISABLED" } });
  });

  const H = () => ({ cookie: adminCookie });

  it("guards the list: 401 without a token, 403 for a customer", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/users" })).statusCode).toBe(401);
    const customer = await prisma.user.create({ data: { email: "c@example.com" } });
    const res = await app.inject({
      method: "GET",
      url: "/admin/users",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });

  // --- the list contract (#544 T544.3) --------------------------------------

  it("sorts by email, and page 2 continues page 1", async () => {
    const p1 = await app.inject({
      method: "GET",
      url: "/admin/users?sort=email&pageSize=2&page=1",
      headers: H(),
    });
    const p2 = await app.inject({
      method: "GET",
      url: "/admin/users?sort=email&pageSize=2&page=2",
      headers: H(),
    });
    const seen = [
      ...p1.json().users.map((u: { email: string }) => u.email),
      ...p2.json().users.map((u: { email: string }) => u.email),
    ];
    expect(seen).toEqual([...seen].sort());
    expect(seen).toHaveLength(3);
    expect(p1.json().total).toBe(3);
  });

  it("refuses a sort outside the allow-list, and an unparseable date", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/admin/users?sort=password", headers: H() }))
        .statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: "GET", url: "/admin/users?createdFrom=nope", headers: H() }))
        .statusCode,
    ).toBe(400);
  });

  it("bounds by a created range, and the total matches the rows", async () => {
    const old = await prisma.user.create({ data: { email: "ancient@x.com" } });
    await prisma.user.update({
      where: { id: old.id },
      data: { createdAt: new Date("2020-06-15T12:00:00Z") },
    });
    const res = await app.inject({
      method: "GET",
      url: "/admin/users?createdFrom=2020-01-01&createdTo=2021-01-01",
      headers: H(),
    });
    expect(res.json().users).toHaveLength(1);
    expect(res.json().total).toBe(1);
    expect(res.json().users[0].email).toBe("ancient@x.com");
  });

  it("lists users with total; supports search + role/status filters", async () => {
    const all = await app.inject({ method: "GET", url: "/admin/users", headers: H() });
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBe(3);

    expect(
      (await app.inject({ method: "GET", url: "/admin/users?q=rossi", headers: H() })).json().total,
    ).toBe(1);
    expect(
      (await app.inject({ method: "GET", url: "/admin/users?role=ADMIN", headers: H() })).json()
        .total,
    ).toBe(1);
    expect(
      (
        await app.inject({ method: "GET", url: "/admin/users?status=DISABLED", headers: H() })
      ).json().total,
    ).toBe(1);
  });

  it("paginates", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/users?pageSize=2&page=1",
      headers: H(),
    });
    expect(res.json().users).toHaveLength(2);
    expect(res.json().total).toBe(3);
    expect(res.json().pageSize).toBe(2);
  });

  it("never leaks passwordHash in the list", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/users", headers: H() });
    expect(res.body).not.toContain("passwordHash");
    expect(res.body).not.toContain('"x"'); // the seeded hash value
  });

  it("returns a user's full detail; unknown id → 404", async () => {
    const sofia = await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } });
    await prisma.address.create({
      data: {
        userId: sofia!.id,
        address1: "Via X 1",
        city: "Milano",
        zip: "20121",
        countryCode: "IT",
        isDefault: true,
      },
    });

    const res = await app.inject({ method: "GET", url: `/admin/users/${sofia!.id}`, headers: H() });
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({
      email: "sofia.rossi@example.com",
      counts: { addresses: 1, submissions: 0 },
    });
    expect(res.json().user.addresses).toHaveLength(1);
    expect(res.body).not.toContain("passwordHash");

    expect(
      (await app.inject({ method: "GET", url: "/admin/users/nope", headers: H() })).statusCode,
    ).toBe(404);
  });

  const patch = (id: string, body: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `/admin/users/${id}`, headers: H(), payload: body });

  it("edits a user's profile (name/phone/locale/consent)", async () => {
    // A new number waits for the code sent to it (#252), which needs a way to send it.
    const { setFeature } = await import("../helpers/features.js");
    await setFeature("sms_notifications", true);
    await prisma.notificationChannel.create({
      data: {
        name: "sms-edit",
        type: "SMS_TWILIO",
        isActive: true,
        destinationMatch: [],
        config: {},
      },
    });
    const sofia = await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } });
    const res = await patch(sofia!.id, {
      firstName: "Sofia G.",
      phone: "+393401234567",
      // Body field is `preferredLocale` (M27 T27.10); the detail DTO exposes `locale`.
      preferredLocale: "fa",
      marketingConsent: true,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({
      firstName: "Sofia G.",
      // Not in force until the person enters the code sent to it.
      pendingPhone: { phone: "+393401234567" },
      locale: "fa",
      marketingConsent: true,
      email: "sofia.rossi@example.com",
    });
  });

  it("keeps email immutable — an email in the body is REFUSED, not quietly dropped", async () => {
    const sofia = await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } });
    // Until BUG-API-01 this returned 200 with `email` silently stripped, so a
    // caller believed the change had applied. The property it protected is
    // unchanged — email is still immutable — but the refusal is now visible.
    const res = await patch(sofia!.id, { email: "hacked@example.com", firstName: "Renamed" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.fields).toHaveProperty("email");
    // And nothing was written: not the forbidden field, and not the legal one
    // that travelled with it.
    const still = await prisma.user.findUnique({ where: { id: sofia!.id } });
    expect(still?.email).toBe("sofia.rossi@example.com");
    expect(still?.firstName).not.toBe("Renamed");
  });

  it("rejects an invalid phone/locale with 400 and a phone conflict with 409", async () => {
    const sofia = await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } });
    expect((await patch(sofia!.id, { phone: "123" })).statusCode).toBe(400);
    expect((await patch(sofia!.id, { preferredLocale: "Italian" })).statusCode).toBe(400);

    // Another user already owns this phone → 409.
    await prisma.user.create({ data: { email: "owner@example.com", phone: "+393400000000" } });
    expect((await patch(sofia!.id, { phone: "+393400000000" })).statusCode).toBe(409);
  });

  it("PATCH is admin-only and 404s an unknown id", async () => {
    const customer = await prisma.user.create({ data: { email: "cust@example.com" } });
    const asCustomer = await app.inject({
      method: "PATCH",
      url: `/admin/users/${customer.id}`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` },
      payload: { firstName: "X" },
    });
    expect(asCustomer.statusCode).toBe(403);
    expect((await patch("nope", { firstName: "X" })).statusCode).toBe(404);
  });

  const post = (path: string) =>
    app.inject({ method: "POST", url: `/admin/users/${path}`, headers: H() });

  it("deactivates a user → DISABLED + revokes their sessions, then reactivates", async () => {
    const sofia = await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } });
    await prisma.refreshToken.create({
      data: { userId: sofia!.id, tokenHash: "hash-1", expiresAt: new Date(Date.now() + 8.64e7) },
    });

    const deact = await post(`${sofia!.id}/deactivate`);
    expect(deact.statusCode).toBe(200);
    expect(deact.json().user.status).toBe("DISABLED");
    const token = await prisma.refreshToken.findUnique({ where: { tokenHash: "hash-1" } });
    expect(token?.revokedAt).not.toBeNull();

    const react = await post(`${sofia!.id}/activate`);
    expect(react.statusCode).toBe(200);
    expect(react.json().user.status).toBe("ACTIVE");
  });

  it("refuses to deactivate your own account (409) and 404s an unknown id", async () => {
    const admin = await prisma.user.findFirst({ where: { email: "admin@example.com" } });
    expect((await post(`${admin!.id}/deactivate`)).statusCode).toBe(409);
    expect((await post("nope/deactivate")).statusCode).toBe(404);
  });

  it("lists a user's addresses and deletes one (promoting a new default)", async () => {
    const sofia = await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } });
    const a1 = await prisma.address.create({
      data: {
        userId: sofia!.id,
        address1: "Via A 1",
        city: "Milano",
        zip: "20121",
        countryCode: "IT",
        isDefault: true,
      },
    });
    await prisma.address.create({
      data: {
        userId: sofia!.id,
        address1: "Via B 2",
        city: "Roma",
        zip: "00100",
        countryCode: "IT",
        isDefault: false,
      },
    });

    const list = await app.inject({
      method: "GET",
      url: `/admin/users/${sofia!.id}/addresses`,
      headers: H(),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().addresses).toHaveLength(2);
    expect(list.body).not.toContain("userId");

    // delete the default → the other becomes default
    const del = await app.inject({
      method: "DELETE",
      url: `/admin/users/${sofia!.id}/addresses/${a1.id}`,
      headers: H(),
    });
    expect(del.statusCode).toBe(204);
    const remaining = await prisma.address.findMany({ where: { userId: sofia!.id } });
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.isDefault).toBe(true);
  });

  it("GDPR-deletes a user: scrubs PII, removes identity, detaches records", async () => {
    const sofia = (await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } }))!;
    await prisma.user.update({
      where: { id: sofia.id },
      data: { phone: "+393401110000", metadata: { note: "x" }, marketingConsent: true },
    });
    await prisma.address.create({
      data: { userId: sofia.id, address1: "A", city: "C", zip: "1", countryCode: "IT" },
    });
    await prisma.refreshToken.create({
      data: { userId: sofia.id, tokenHash: "t-del", expiresAt: new Date(Date.now() + 8.64e7) },
    });
    await prisma.otpToken.create({
      data: {
        email: sofia.email!,
        userId: sofia.id,
        codeHash: "hash",
        expiresAt: new Date(Date.now() + 6e5),
      },
    });
    await prisma.newsletterSubscriber.create({ data: { email: sofia.email!, userId: sofia.id } });
    const form = await prisma.form.create({
      data: { slug: "f", title: "F", status: "PUBLISHED", ackHeadline: "h", ackBody: "b" },
    });
    const sub = await prisma.formSubmission.create({
      data: { formId: form.id, userId: sofia.id, contactEmail: sofia.email!, valuesJson: [] },
    });
    const type = await prisma.contentType.create({
      data: { key: "page", name: "P", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "T", slug: "t", data: {}, authorId: sofia.id },
    });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/users/${sofia.id}`,
      headers: H(),
    });
    expect(res.statusCode).toBe(204);

    // user row scrubbed
    const row = await prisma.user.findUnique({ where: { id: sofia.id } });
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.email).toMatch(/^deleted\+/);
    expect(row?.email).toContain("@deleted.invalid");
    expect(row?.firstName).toBeNull();
    expect(row?.lastName).toBeNull();
    expect(row?.phone).toBeNull();
    expect(row?.metadata).toBeNull();
    expect(row?.passwordHash).toBeNull();
    expect(row?.marketingConsent).toBe(false);
    expect(row?.status).toBe("DISABLED");

    // identity + contact PII removed
    expect(await prisma.address.count({ where: { userId: sofia.id } })).toBe(0);
    expect(await prisma.otpToken.count({ where: { email: sofia.email! } })).toBe(0);
    expect(await prisma.newsletterSubscriber.count({ where: { userId: sofia.id } })).toBe(0);
    expect(
      (await prisma.refreshToken.findUnique({ where: { tokenHash: "t-del" } }))?.revokedAt,
    ).not.toBeNull();

    // retained business records detached
    expect((await prisma.formSubmission.findUnique({ where: { id: sub.id } }))?.userId).toBeNull();
    expect((await prisma.entry.findUnique({ where: { id: entry.id } }))?.authorId).toBeNull();

    // disappears from the admin surface
    expect(
      (await app.inject({ method: "GET", url: `/admin/users/${sofia.id}`, headers: H() }))
        .statusCode,
    ).toBe(404);
    const list = await app.inject({ method: "GET", url: "/admin/users?q=rossi", headers: H() });
    expect(list.json().total).toBe(0);
  });

  it("refuses to delete your own account (409); deleting twice → 404", async () => {
    const admin = (await prisma.user.findFirst({ where: { email: "admin@example.com" } }))!;
    expect(
      (await app.inject({ method: "DELETE", url: `/admin/users/${admin.id}`, headers: H() }))
        .statusCode,
    ).toBe(409);

    const sofia = (await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } }))!;
    expect(
      (await app.inject({ method: "DELETE", url: `/admin/users/${sofia.id}`, headers: H() }))
        .statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: "DELETE", url: `/admin/users/${sofia.id}`, headers: H() }))
        .statusCode,
    ).toBe(404);
  });

  it("won't delete an address belonging to another user (404), and guards auth", async () => {
    const sofia = await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } });
    const other = await prisma.user.create({ data: { email: "other@example.com" } });
    const otherAddr = await prisma.address.create({
      data: { userId: other.id, address1: "X", city: "Y", zip: "1", countryCode: "IT" },
    });

    // sofia's path, but the address is other's → 404 (no cross-user deletion)
    const cross = await app.inject({
      method: "DELETE",
      url: `/admin/users/${sofia!.id}/addresses/${otherAddr.id}`,
      headers: H(),
    });
    expect(cross.statusCode).toBe(404);
    expect(await prisma.address.findUnique({ where: { id: otherAddr.id } })).not.toBeNull();

    // unknown user → 404; no token → 401
    expect(
      (await app.inject({ method: "GET", url: "/admin/users/nope/addresses", headers: H() }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: `/admin/users/${sofia!.id}/addresses` })).statusCode,
    ).toBe(401);
  });
});
