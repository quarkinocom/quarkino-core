import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  deactivateUserIfAllowed,
  demoteAdminIfAllowed,
  findUserDetail,
  listUsers,
  softDeleteUserIfAllowed,
} from "../../src/repositories/user/user.repository.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T4.1 — admin user query layer against real Postgres.

describe("admin user repository (T4.1)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await prisma.user.create({
      data: {
        email: "sofia.rossi@example.com",
        firstName: "Sofia",
        lastName: "Rossi",
        role: "CUSTOMER",
      },
    });
    await prisma.user.create({
      data: { email: "admin@example.com", firstName: "Site", lastName: "Admin", role: "ADMIN" },
    });
    await prisma.user.create({
      data: {
        email: "banned@example.com",
        firstName: "Bad",
        lastName: "Actor",
        status: "DISABLED",
      },
    });
    await prisma.user.create({
      data: { email: "deleted@example.com", firstName: "Gone", deletedAt: new Date() },
    });
  });

  it("lists non-deleted users newest-first with a total; excludes tombstones", async () => {
    const { rows, total } = await listUsers();
    expect(total).toBe(3); // the deleted one is excluded
    expect(rows.every((u) => u.deletedAt === null)).toBe(true);

    const withDeleted = await listUsers({ includeDeleted: true });
    expect(withDeleted.total).toBe(4);
  });

  it("searches email/first/last name case-insensitively", async () => {
    expect((await listUsers({ q: "ROSSI" })).total).toBe(1);
    expect((await listUsers({ q: "example.com" })).total).toBe(3);
    expect((await listUsers({ q: "nomatch" })).total).toBe(0);
  });

  it("filters by role and status", async () => {
    expect((await listUsers({ role: "ADMIN" })).total).toBe(1);
    expect((await listUsers({ status: "DISABLED" })).total).toBe(1);
    expect((await listUsers({ role: "CUSTOMER", status: "ACTIVE" })).total).toBe(1);
  });

  it("paginates with a correct total", async () => {
    const page1 = await listUsers({ take: 2, skip: 0 });
    expect(page1.rows).toHaveLength(2);
    expect(page1.total).toBe(3);
    const page2 = await listUsers({ take: 2, skip: 2 });
    expect(page2.rows).toHaveLength(1);
  });

  it("findUserDetail returns addresses + counts, or null for missing/deleted", async () => {
    const user = await prisma.user.create({
      data: {
        email: "buyer@example.com",
        addresses: {
          create: {
            address1: "Via Y 2",
            city: "Roma",
            zip: "00100",
            countryCode: "IT",
            isDefault: true,
          },
        },
      },
    });
    const detail = await findUserDetail(user.id);
    expect(detail).not.toBeNull();
    expect(detail?.addresses).toHaveLength(1);
    expect(detail?._count.addresses).toBe(1);
    expect(detail?._count.formSubmissions).toBe(0);

    expect(await findUserDetail("does-not-exist")).toBeNull();
    const deleted = await prisma.user.findFirst({ where: { email: "deleted@example.com" } });
    expect(await findUserDetail(deleted!.id)).toBeNull(); // soft-deleted → not found
  });

  it("deactivateUserIfAllowed protects the last active admin", async () => {
    const admin = await prisma.user.findFirst({ where: { email: "admin@example.com" } });
    // Only one active admin exists → deactivating it is blocked.
    expect(await deactivateUserIfAllowed(admin!.id)).toBe("last_admin");

    // Add a second active admin → now it's allowed, and the row flips.
    await prisma.user.create({ data: { email: "admin2@example.com", role: "ADMIN" } });
    expect(await deactivateUserIfAllowed(admin!.id)).toBe("ok");
    expect((await prisma.user.findUnique({ where: { id: admin!.id } }))?.status).toBe("DISABLED");

    // A non-admin is never blocked; an unknown id reports not_found.
    const customer = await prisma.user.findFirst({ where: { email: "sofia.rossi@example.com" } });
    expect(await deactivateUserIfAllowed(customer!.id)).toBe("ok");
    expect(await deactivateUserIfAllowed("nope")).toBe("not_found");
  });

  it("softDeleteUserIfAllowed protects the last active admin", async () => {
    const admin = await prisma.user.findFirst({ where: { email: "admin@example.com" } });
    expect(await softDeleteUserIfAllowed(admin!.id)).toBe("last_admin");
    await prisma.user.create({ data: { email: "admin2@example.com", role: "ADMIN" } });
    expect(await softDeleteUserIfAllowed(admin!.id)).toBe("ok");
    expect(await softDeleteUserIfAllowed("nope")).toBe("not_found");
  });

  it("🔒 erasing scrubs a phone-only guest lead through a verified phone, never an unverified one", async () => {
    const form = await prisma.form.create({
      data: { slug: "call-me", title: "Call me", status: "PUBLISHED" },
    });
    const lead = (phone: string) =>
      prisma.formSubmission.create({
        data: {
          formId: form.id,
          contactEmail: null,
          contactPhone: phone,
          contactName: "Sofia",
          valuesJson: [{ key: "message", value: "call me" }],
        },
      });
    const proved = await prisma.user.create({
      data: { email: "proved@example.com", phone: "+989121110001", phoneVerifiedAt: new Date() },
    });
    const unproved = await prisma.user.create({
      data: { email: "unproved@example.com", phone: "+989121110002", phoneVerifiedAt: null },
    });
    const provedLead = await lead("+989121110001");
    const strangersLead = await lead("+989121110002");

    expect(await softDeleteUserIfAllowed(proved.id)).toBe("ok");
    expect(await softDeleteUserIfAllowed(unproved.id)).toBe("ok");

    expect(
      await prisma.formSubmission.findUniqueOrThrow({ where: { id: provedLead.id } }),
    ).toMatchObject({ contactPhone: null, contactName: null, valuesJson: {} });
    expect(
      await prisma.formSubmission.findUniqueOrThrow({ where: { id: strangersLead.id } }),
      "an unproved phone erases nobody else's lead",
    ).toMatchObject({ contactPhone: "+989121110002", contactName: "Sofia" });
  });

  it("🔒 erasing reaches a guest's lead and subscription by a verified email only", async () => {
    const form = await prisma.form.create({
      data: { slug: "write-to-us", title: "Write to us", status: "PUBLISHED" },
    });
    const lead = (email: string) =>
      prisma.formSubmission.create({
        data: {
          formId: form.id,
          contactEmail: email,
          contactName: "Sofia",
          valuesJson: [{ key: "message", value: "hello" }],
        },
      });
    const subscriber = (email: string) =>
      prisma.newsletterSubscriber.create({
        data: { email, consentStatus: "SUBSCRIBED", source: "FOOTER" },
      });
    const proved = await prisma.user.create({
      data: { email: "proved.mail@example.com", emailVerifiedAt: new Date() },
    });
    const unproved = await prisma.user.create({
      data: { email: "unproved.mail@example.com", emailVerifiedAt: null },
    });
    const provedLead = await lead("proved.mail@example.com");
    const strangersLead = await lead("unproved.mail@example.com");
    await subscriber("proved.mail@example.com");
    await subscriber("unproved.mail@example.com");

    expect(await softDeleteUserIfAllowed(proved.id)).toBe("ok");
    expect(await softDeleteUserIfAllowed(unproved.id)).toBe("ok");

    expect(
      await prisma.formSubmission.findUniqueOrThrow({ where: { id: provedLead.id } }),
    ).toMatchObject({ contactName: null, valuesJson: {} });
    expect(
      await prisma.newsletterSubscriber.count({ where: { email: "proved.mail@example.com" } }),
    ).toBe(0);
    expect(
      await prisma.formSubmission.findUniqueOrThrow({ where: { id: strangersLead.id } }),
      "an address nobody proved erases nobody else's lead",
    ).toMatchObject({ contactEmail: "unproved.mail@example.com", contactName: "Sofia" });
    expect(
      await prisma.newsletterSubscriber.count({ where: { email: "unproved.mail@example.com" } }),
      "nor their subscription",
    ).toBe(1);
  });

  it("demoteAdminIfAllowed protects the last active admin (T4.14)", async () => {
    const admin = await prisma.user.findFirst({ where: { email: "admin@example.com" } });
    // Sole active admin → demotion blocked.
    expect(await demoteAdminIfAllowed(admin!.id)).toBe("last_admin");

    // With a second active admin, demotion succeeds and clears the password hash.
    await prisma.user.create({
      data: { email: "admin2@example.com", role: "ADMIN", passwordHash: "hash" },
    });
    expect(await demoteAdminIfAllowed(admin!.id)).toBe("ok");
    const row = await prisma.user.findUnique({ where: { id: admin!.id } });
    expect(row?.role).toBe("CUSTOMER");
    expect(row?.passwordHash).toBeNull();

    expect(await demoteAdminIfAllowed("nope")).toBe("not_found");
  });
});
