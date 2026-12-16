import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * Organization and Membership (M33 T33.4a) — the milestone's expensive,
 * hard-to-reverse decision, so each acceptance criterion is asserted against
 * the real database rather than against the model in someone's head.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID, ROOT_ORGANIZATION_KEY } =
  await import("../../src/services/organization/constants.js");
const { activeMemberships, effectiveStatus, resolveMemberships } =
  await import("../../src/services/organization/membership.service.js");

beforeEach(async () => resetDatabase());

/**
 * Since T33.4b every user is enrolled in the root organisation by a database
 * trigger, so `resolveMemberships` always returns root plus whatever the test
 * added. These read by KEY rather than by position — which they should have
 * done from the start: an assertion on `[0]` is an assertion about ordering
 * dressed up as one about content.
 */
const of = <T extends { organizationKey: string }>(memberships: T[], key: string): T | undefined =>
  memberships.find((m) => m.organizationKey === key);

let seq = 0;
async function user() {
  seq += 1;
  return prisma.user.create({ data: { email: `org-${seq}-${Date.now()}@x.com` } });
}

async function organization(key: string, status: "ACTIVE" | "SUSPENDED" | "ARCHIVED" = "ACTIVE") {
  return prisma.organization.create({ data: { key, name: key, status } });
}

async function role(key: string) {
  return prisma.role.create({ data: { key, name: key, level: 30 } });
}

describe("organizations and memberships (M33 T33.4a)", () => {
  describe("the root organisation (AC1, AC2)", () => {
    it("exists, is marked root, and survives a reset", async () => {
      const root = await prisma.organization.findUniqueOrThrow({
        where: { key: ROOT_ORGANIZATION_KEY },
      });
      expect(root.id).toBe(ROOT_ORGANIZATION_ID);
      expect(root.isRoot).toBe(true);
      expect(root.status).toBe("ACTIVE");
    });

    it("cannot be deleted — the database refuses, not a service", async () => {
      await expect(
        prisma.organization.delete({ where: { id: ROOT_ORGANIZATION_ID } }),
      ).rejects.toThrow();
      expect(await prisma.organization.count({ where: { isRoot: true } })).toBe(1);
    });

    it("cannot be joined by a second root", async () => {
      await expect(
        prisma.organization.create({ data: { key: "other-root", name: "Other", isRoot: true } }),
      ).rejects.toThrow();
    });

    it("a non-root organisation deletes normally, so the guard is not a blanket ban", async () => {
      const org = await organization("acme");
      await prisma.organization.delete({ where: { id: org.id } });
      expect(await prisma.organization.findUnique({ where: { id: org.id } })).toBeNull();
    });
  });

  describe("a person in several organisations (AC3, AC4)", () => {
    it("carries a different role in each, independently", async () => {
      const person = await user();
      const [a, b] = [await organization("alpha"), await organization("beta")];
      const [editor, support] = [await role("r_editor"), await role("r_support")];

      await prisma.membership.create({
        data: { userId: person.id, organizationId: a.id, roleId: editor.id },
      });
      await prisma.membership.create({
        data: { userId: person.id, organizationId: b.id, roleId: support.id },
      });

      const resolved = await resolveMemberships(person.id);
      const byKey = Object.fromEntries(resolved.map((m) => [m.organizationKey, m.roleId]));
      expect(byKey).toMatchObject({ alpha: editor.id, beta: support.id });
    });

    it("changing the role in one leaves the other alone", async () => {
      const person = await user();
      const [a, b] = [await organization("alpha"), await organization("beta")];
      const [editor, support] = [await role("r_editor"), await role("r_support")];
      await prisma.membership.create({
        data: { userId: person.id, organizationId: a.id, roleId: editor.id },
      });
      await prisma.membership.create({
        data: { userId: person.id, organizationId: b.id, roleId: support.id },
      });

      await prisma.membership.update({
        where: { userId_organizationId: { userId: person.id, organizationId: a.id } },
        data: { roleId: null },
      });

      const resolved = await resolveMemberships(person.id);
      expect(resolved.find((m) => m.organizationKey === "alpha")?.roleId).toBeNull();
      expect(resolved.find((m) => m.organizationKey === "beta")?.roleId).toBe(support.id);
    });

    it("AC4 — refuses a second membership in the same organisation", async () => {
      const person = await user();
      const org = await organization("alpha");
      await prisma.membership.create({ data: { userId: person.id, organizationId: org.id } });
      await expect(
        prisma.membership.create({ data: { userId: person.id, organizationId: org.id } }),
      ).rejects.toThrow();
    });

    it("deleting a role leaves the membership standing, without one", async () => {
      const person = await user();
      const org = await organization("alpha");
      const editor = await role("r_editor");
      await prisma.membership.create({
        data: { userId: person.id, organizationId: org.id, roleId: editor.id },
      });

      await prisma.role.delete({ where: { id: editor.id } });

      const membership = of(await resolveMemberships(person.id), "alpha");
      // A deleted role must not take the membership with it: the person is still
      // in the company, they simply hold no back-office role there.
      expect(membership).toBeDefined();
      expect(membership?.roleId).toBeNull();
    });
  });

  describe("a suspended organisation (AC5)", () => {
    it("suspends every membership in it, whatever the membership said", async () => {
      const person = await user();
      const org = await organization("alpha", "SUSPENDED");
      await prisma.membership.create({
        data: { userId: person.id, organizationId: org.id, status: "ACTIVE" },
      });

      const membership = of(await resolveMemberships(person.id), "alpha");
      expect(membership?.declared).toBe("ACTIVE");
      expect(membership?.effective).toBe("SUSPENDED");
      expect((await activeMemberships(person.id)).map((m) => m.organizationKey)).not.toContain(
        "alpha",
      );
    });

    it("an archived organisation is at least as restrictive", () => {
      expect(effectiveStatus("ACTIVE", "ARCHIVED")).toBe("SUSPENDED");
      expect(effectiveStatus("INVITED", "ARCHIVED")).toBe("SUSPENDED");
    });

    it("never GRANTS — an active organisation cannot revive a suspended membership", () => {
      expect(effectiveStatus("SUSPENDED", "ACTIVE")).toBe("SUSPENDED");
      expect(effectiveStatus("INVITED", "ACTIVE")).toBe("INVITED");
    });

    it("restores what each membership said when the organisation comes back", async () => {
      const person = await user();
      const org = await organization("alpha", "SUSPENDED");
      await prisma.membership.create({
        data: { userId: person.id, organizationId: org.id, status: "INVITED" },
      });

      await prisma.organization.update({ where: { id: org.id }, data: { status: "ACTIVE" } });

      const membership = of(await resolveMemberships(person.id), "alpha");
      // The membership row was never rewritten, which is the whole reason the
      // two statuses are separate columns.
      expect(membership?.effective).toBe("INVITED");
    });

    it("suspends only its own organisation, not the person elsewhere", async () => {
      const person = await user();
      const [a, b] = [await organization("alpha", "SUSPENDED"), await organization("beta")];
      await prisma.membership.create({ data: { userId: person.id, organizationId: a.id } });
      await prisma.membership.create({ data: { userId: person.id, organizationId: b.id } });

      // Root is in the answer because every account is enrolled in it (T33.4b),
      // and it is first because it is the default acting context.
      expect((await activeMemberships(person.id)).map((m) => m.organizationKey)).toEqual([
        ROOT_ORGANIZATION_KEY,
        "beta",
      ]);
    });
  });

  describe("the root-membership guarantee holds for NEW users too (T33.4b)", () => {
    it("enrols a user created after the migration, without anyone remembering to", async () => {
      const person = await user();
      const memberships = await resolveMemberships(person.id);
      // Not the service that did this — the database did, on INSERT. Which is
      // the point: signup, Google login, the admin create endpoint and the seed
      // all create users, and the one that forgot would be the lock-out.
      expect(memberships.map((m) => m.organizationKey)).toEqual([ROOT_ORGANIZATION_KEY]);
      expect(memberships[0]?.effective).toBe("ACTIVE");
    });

    it("is a trigger, so a raw INSERT that bypasses Prisma is enrolled as well", async () => {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "users" ("id", "email", "updated_at") VALUES ($1, $2, CURRENT_TIMESTAMP)`,
        "usr_raw_insert_probe",
        `raw-${Date.now()}@x.com`,
      );
      expect(
        await prisma.membership.count({
          where: { userId: "usr_raw_insert_probe", organizationId: ROOT_ORGANIZATION_ID },
        }),
      ).toBe(1);
    });

    it("leaves a caller free to enrol the same user elsewhere in one statement", async () => {
      const acme = await organization("acme");
      const person = await prisma.user.create({
        data: {
          email: `own-${Date.now()}@x.com`,
          memberships: { create: { organizationId: acme.id, status: "INVITED" } },
        },
      });

      const memberships = await resolveMemberships(person.id);
      expect(memberships.map((m) => m.organizationKey)).toEqual([ROOT_ORGANIZATION_KEY, "acme"]);
      expect(of(memberships, "acme")?.declared).toBe("INVITED");
    });

    it("owns the ROOT membership — a caller that writes one too gets AC4's refusal", async () => {
      // Prisma inserts the user first, so the trigger has already made the row
      // by the time a nested `create` runs. The failure is AC4's one-per-person
      // -per-organisation rule doing its job, not a special case: root
      // enrolment is the database's, and no caller needs to repeat it.
      await expect(
        prisma.user.create({
          data: {
            email: `dup-${Date.now()}@x.com`,
            memberships: { create: { organizationId: ROOT_ORGANIZATION_ID } },
          },
        }),
      ).rejects.toThrow();
    });

    it("deleting the user takes the membership with it", async () => {
      const person = await user();
      await prisma.user.delete({ where: { id: person.id } });
      expect(await prisma.membership.count({ where: { userId: person.id } })).toBe(0);
    });
  });

  describe("the schema keeps people and companies apart (AC6)", () => {
    it("organizations and users are distinct tables, neither built on the other", async () => {
      const tables = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
           AND tablename IN ('users', 'organizations') ORDER BY tablename`,
      );
      expect(tables.map((t) => t.tablename)).toEqual(["organizations", "users"]);

      // The precedent platform's failure was one `persons` table that both
      // `user_id` and `organization_id` referenced. Assert the shape that would
      // reproduce it cannot exist: no foreign key runs between the two tables in
      // either direction, so neither is the other's identity.
      const between = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n
           FROM information_schema.table_constraints tc
           JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_name = tc.constraint_name
          WHERE tc.constraint_type = 'FOREIGN KEY'
            AND ((tc.table_name = 'organizations' AND ccu.table_name = 'users')
              OR (tc.table_name = 'users' AND ccu.table_name = 'organizations'))`,
      );
      expect(Number(between[0]?.n ?? 0)).toBe(0);
    });

    it("memberships is the only thing joining them, and points at both", async () => {
      const targets = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
        `SELECT DISTINCT ccu.table_name
           FROM information_schema.table_constraints tc
           JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_name = tc.constraint_name
          WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name = 'memberships'
          ORDER BY ccu.table_name`,
      );
      expect(targets.map((t) => t.table_name)).toEqual(["organizations", "roles", "users"]);
    });
  });
});
