import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { departmentsOf } = await import("../../../src/services/department/department.service.js");

/**
 * An organisation's departments and who is on them (#181, D-011 §2).
 *
 * Every route acts in the organisation `X-Organization` names, and a
 * department of another organisation answers exactly as one that does not
 * exist. Every write is read back from the table; every refusal is shown to
 * have written nothing. `departmentsOf`, the read every reach decision makes,
 * is held here too: a suspended or expired membership makes a department
 * membership inert, and lifting it restores it.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
});

const BASE = "/admin/departments";
const unique = () => Math.random().toString(36).slice(2, 10);

async function organization() {
  return prisma.organization.create({ data: { key: `o-${unique()}`, name: "Org" } });
}

/** An operator of `org` who may manage its departments, and the headers that act there. */
async function manager(org: { id: string; key: string }) {
  return asOperatorIn(app, org, ["departments:manage"]);
}

async function department(organizationId: string, key = `d_${unique()}`, over = {}) {
  return prisma.department.create({
    data: { organizationId, key, name: { en: "Team" }, ...over },
  });
}

/** A person with an ACTIVE membership of `organizationId`. */
async function memberOf(organizationId: string, over: Record<string, unknown> = {}) {
  const user = await prisma.user.create({ data: { email: `m-${unique()}@x.test` } });
  await prisma.membership.create({ data: { userId: user.id, organizationId, ...over } });
  return user;
}

const auditRows = (action: string) => prisma.auditLog.findMany({ where: { action } });

/** The app with the helpdesk composed, for a team holding its conversations (#182 C8). */
let desk: FastifyInstance | undefined;
async function deskApp(): Promise<FastifyInstance> {
  if (!desk) {
    desk = await buildApp({ modules: ["helpdesk"] });
    await desk.ready();
  }
  return desk;
}
afterAll(async () => {
  await desk?.close();
});

function openConversation(organizationId: string, departmentId: string) {
  return prisma.helpdeskConversation.create({
    data: {
      organizationId,
      departmentId,
      channel: "portal",
      requesterEmail: `r-${unique()}@x.test`,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/departments — the acting organisation's teams", () => {
  it("S1 200 · list — only this organisation's, by sortOrder then key, with member counts", async () => {
    const [a, b] = [await organization(), await organization()];
    const op = await manager(a);
    const second = await department(a.id, "support", { sortOrder: 2 });
    await department(a.id, "sales", { sortOrder: 1 });
    await department(b.id, "sales");
    await prisma.departmentMember.create({
      data: { departmentId: second.id, userId: (await memberOf(a.id)).id },
    });

    const res = await app.inject({ method: "GET", url: BASE, headers: op.headers });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.departments.map((d: { key: string }) => d.key)).toEqual(["sales", "support"]);
    expect(body.departments[1].memberCount).toBe(1);
  });

  it("S2 200 · list — isActive narrows, and an empty organisation answers an empty page", async () => {
    const a = await organization();
    const op = await manager(a);
    await department(a.id, "live");
    await department(a.id, "gone", { isActive: false });

    const inactive = await app.inject({
      method: "GET",
      url: `${BASE}?isActive=false`,
      headers: op.headers,
    });
    expect(inactive.json().departments.map((d: { key: string }) => d.key)).toEqual(["gone"]);

    const empty = await manager(await organization());
    const res = await app.inject({ method: "GET", url: BASE, headers: empty.headers });
    expect(res.json()).toMatchObject({ departments: [], total: 0 });
  });

  it("S3 400 · validation — an unknown parameter is refused", async () => {
    const op = await manager(await organization());
    const res = await app.inject({ method: "GET", url: `${BASE}?colour=red`, headers: op.headers });
    expect(res.statusCode).toBe(400);
  });

  it("S4 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "GET", url: BASE }), 401, "UNAUTHORIZED");
  });

  it("S5 403 · forbidden — an operator without departments:manage", async () => {
    const op = await asAdminWithout(app, "departments:manage");
    expectError(
      await app.inject({ method: "GET", url: BASE, headers: { cookie: op.cookie } }),
      403,
      "FORBIDDEN",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /admin/departments — create a team", () => {
  it("S1 201 · round-trip — stored in the acting organisation, audited", async () => {
    const a = await organization();
    const op = await manager(a);
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: op.headers,
      payload: { key: "sales", name: { en: "Sales", fa: "فروش" }, sortOrder: 3 },
    });
    expect(res.statusCode).toBe(201);
    const { department: created } = res.json();
    expect(created).toMatchObject({ key: "sales", isActive: true, memberCount: 0 });

    const row = await prisma.department.findUniqueOrThrow({ where: { id: created.id } });
    expect(row).toMatchObject({
      organizationId: a.id,
      key: "sales",
      name: { en: "Sales", fa: "فروش" },
      description: null,
      sortOrder: 3,
    });
    const audit = await auditRows(AuditAction.DepartmentCreate);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ targetId: created.id, organizationId: a.id });
  });

  it("S2 201 · happy — the same key in another organisation is a different team", async () => {
    const [a, b] = [await organization(), await organization()];
    await department(a.id, "sales");
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: (await manager(b)).headers,
      payload: { key: "sales", name: { en: "Sales" }, description: { en: "Inbound" } },
    });
    expect(res.statusCode).toBe(201);
    expect(await prisma.department.count({ where: { key: "sales" } })).toBe(2);
  });

  it("S3 409 · conflict — a key the organisation already has, and nothing is written", async () => {
    const a = await organization();
    await department(a.id, "sales");
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: (await manager(a)).headers,
      payload: { key: "sales", name: { en: "Again" } },
    });
    expectError(res, 409, "CONFLICT");
    expect(res.json().error.key).toBe("department.key_taken");
    expect(await prisma.department.count()).toBe(1);
  });

  it("S4 400 · validation — a key that is not lower snake case, and a name with no language", async () => {
    const op = await manager(await organization());
    expectValidationError(
      await app.inject({
        method: "POST",
        url: BASE,
        headers: op.headers,
        payload: { key: "Sales Team", name: { en: "Sales" } },
      }),
      "key",
    );
    const noName = await app.inject({
      method: "POST",
      url: BASE,
      headers: op.headers,
      payload: { key: "sales", name: {} },
    });
    expect(noName.statusCode).toBe(400);
    expect(await prisma.department.count()).toBe(0);
  });

  it("S5 401 · unauth — no session, whatever the body", async () => {
    const res = await app.inject({ method: "POST", url: BASE, payload: {} });
    expectError(res, 401, "UNAUTHORIZED");
    expect(res.json().error.details?.fields).toBeUndefined();
  });

  it("S6 403 · forbidden — an operator without the grant writes nothing", async () => {
    const op = await asAdminWithout(app, "departments:manage");
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: { cookie: op.cookie },
      payload: { key: "sales", name: { en: "Sales" } },
    });
    expectError(res, 403, "FORBIDDEN");
    expect(await prisma.department.count()).toBe(0);
  });

  it("S7 403 · forbidden — a customer account is not an operator", async () => {
    const customer = await asUser(app);
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: { cookie: customer.cookie },
      payload: { key: "sales", name: { en: "Sales" } },
    });
    expectError(res, 403, "FORBIDDEN");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/departments/{id} — read one team", () => {
  it("S1 200 · happy — the department, with its translations", async () => {
    const a = await organization();
    const row = await department(a.id, "sales", { name: { en: "Sales", fa: "فروش" } });
    const res = await app.inject({
      method: "GET",
      url: `${BASE}/${row.id}`,
      headers: (await manager(a)).headers,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().department).toMatchObject({ id: row.id, name: { en: "Sales", fa: "فروش" } });
  });

  it("S2 404 · 🔒 ownership — another organisation's department answers as a missing one", async () => {
    const [a, b] = [await organization(), await organization()];
    const theirs = await department(b.id, "sales");
    const op = await manager(a);
    const foreign = await app.inject({
      method: "GET",
      url: `${BASE}/${theirs.id}`,
      headers: op.headers,
    });
    const missing = await app.inject({ method: "GET", url: `${BASE}/nope`, headers: op.headers });
    expectError(foreign, 404, "NOT_FOUND");
    expect(foreign.json().error).toEqual(missing.json().error);
  });

  it("S3 401 · unauth", async () => {
    expectError(await app.inject({ method: "GET", url: `${BASE}/x` }), 401, "UNAUTHORIZED");
  });

  it("S4 403 · forbidden", async () => {
    const op = await asAdminWithout(app, "departments:manage");
    expectError(
      await app.inject({ method: "GET", url: `${BASE}/x`, headers: { cookie: op.cookie } }),
      403,
      "FORBIDDEN",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PATCH /admin/departments/{id} — change a team", () => {
  it("S1 200 · round-trip — renamed and deactivated; audited with what changed", async () => {
    const a = await organization();
    const row = await department(a.id, "sales");
    const res = await app.inject({
      method: "PATCH",
      url: `${BASE}/${row.id}`,
      headers: (await manager(a)).headers,
      payload: { name: { en: "Sales EU" }, isActive: false },
    });
    expect(res.statusCode).toBe(200);
    expect(await prisma.department.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      name: { en: "Sales EU" },
      isActive: false,
      key: "sales",
    });
    const audit = await auditRows(AuditAction.DepartmentUpdate);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({ changed: ["name", "isActive"] });
  });

  it("S2 200 · happy — a change that changes nothing is not audited", async () => {
    const a = await organization();
    const row = await department(a.id, "sales", { sortOrder: 4 });
    const res = await app.inject({
      method: "PATCH",
      url: `${BASE}/${row.id}`,
      headers: (await manager(a)).headers,
      payload: { sortOrder: 4 },
    });
    expect(res.statusCode).toBe(200);
    expect(await auditRows(AuditAction.DepartmentUpdate)).toHaveLength(0);
  });

  it("S3 409 · conflict — re-keyed onto a key the organisation already has", async () => {
    const a = await organization();
    await department(a.id, "sales");
    const row = await department(a.id, "support");
    const res = await app.inject({
      method: "PATCH",
      url: `${BASE}/${row.id}`,
      headers: (await manager(a)).headers,
      payload: { key: "sales" },
    });
    expectError(res, 409, "CONFLICT");
    expect((await prisma.department.findUniqueOrThrow({ where: { id: row.id } })).key).toBe(
      "support",
    );
  });

  it("S4 400 · validation — an empty body", async () => {
    const a = await organization();
    const row = await department(a.id);
    const res = await app.inject({
      method: "PATCH",
      url: `${BASE}/${row.id}`,
      headers: (await manager(a)).headers,
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it("S5 404 · 🔒 ownership — another organisation's department is untouched", async () => {
    const [a, b] = [await organization(), await organization()];
    const theirs = await department(b.id, "sales");
    const res = await app.inject({
      method: "PATCH",
      url: `${BASE}/${theirs.id}`,
      headers: (await manager(a)).headers,
      payload: { isActive: false },
    });
    expectError(res, 404, "NOT_FOUND");
    expect((await prisma.department.findUniqueOrThrow({ where: { id: theirs.id } })).isActive).toBe(
      true,
    );
  });

  it("S6 401 · unauth and 403 · forbidden", async () => {
    expectError(
      await app.inject({ method: "PATCH", url: `${BASE}/x`, payload: { isActive: false } }),
      401,
      "UNAUTHORIZED",
    );
    const op = await asAdminWithout(app, "departments:manage");
    expectError(
      await app.inject({
        method: "PATCH",
        url: `${BASE}/x`,
        headers: { cookie: op.cookie },
        payload: { isActive: false },
      }),
      403,
      "FORBIDDEN",
    );
  });
  // #182 C8: a team that still holds open work, where the helpdesk runs.
  it("S7 409 · conflict — deactivating a team with open helpdesk conversations names how many; nothing changes", async () => {
    const desk = await deskApp();
    const a = await organization();
    const row = await department(a.id, "support");
    await openConversation(a.id, row.id);
    await openConversation(a.id, row.id);
    const res = await desk.inject({
      method: "PATCH",
      url: `${BASE}/${row.id}`,
      headers: (await asOperatorIn(desk, a, ["departments:manage"])).headers,
      payload: { isActive: false, name: { en: "Gone" } },
    });
    const envelope = expectError(res, 409, "CONFLICT");
    expect(envelope.key).toBe("department.has_open_work");
    expect(envelope.message).toContain("2");
    expect(await prisma.department.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      isActive: true,
      name: { en: "Team" },
    });
    expect(await auditRows(AuditAction.DepartmentUpdate)).toHaveLength(0);
  });

  it("S8 200 · round-trip — with reassignTo, the open conversations move to that team; audited with where and how many", async () => {
    const desk = await deskApp();
    const a = await organization();
    const [row, next] = [await department(a.id, "support"), await department(a.id, "care")];
    const c = await openConversation(a.id, row.id);
    const res = await desk.inject({
      method: "PATCH",
      url: `${BASE}/${row.id}`,
      headers: (await asOperatorIn(desk, a, ["departments:manage"])).headers,
      payload: { isActive: false, reassignTo: next.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().department.isActive).toBe(false);
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).departmentId,
    ).toBe(next.id);
    const [audit] = await auditRows(AuditAction.DepartmentUpdate);
    expect(audit!.metadata).toMatchObject({
      changed: ["isActive"],
      reassignedTo: next.id,
      moved: 1,
    });
  });

  it("S9 422 · validation — reassignTo without a deactivation, or to a team that is not an active one here", async () => {
    const desk = await deskApp();
    const [a, b] = [await organization(), await organization()];
    const row = await department(a.id, "support");
    const theirs = await department(b.id, "care");
    const headers = (await asOperatorIn(desk, a, ["departments:manage"])).headers;
    for (const payload of [
      { sortOrder: 3, reassignTo: theirs.id },
      { isActive: false, reassignTo: theirs.id },
      { isActive: false, reassignTo: row.id },
    ]) {
      const res = await desk.inject({
        method: "PATCH",
        url: `${BASE}/${row.id}`,
        headers,
        payload,
      });
      const envelope = expectFieldValidationError(res, "reassignTo");
      expect(envelope.key).toBe("department.reassign_target_invalid");
    }
    expect((await prisma.department.findUniqueOrThrow({ where: { id: row.id } })).isActive).toBe(
      true,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /admin/departments/{id} — delete a team nothing refers to", () => {
  it("S1 204 · round-trip — gone, its members with it, audited", async () => {
    const a = await organization();
    const row = await department(a.id, "sales");
    await prisma.departmentMember.create({
      data: { departmentId: row.id, userId: (await memberOf(a.id)).id },
    });
    const res = await app.inject({
      method: "DELETE",
      url: `${BASE}/${row.id}`,
      headers: (await manager(a)).headers,
    });
    expect(res.statusCode).toBe(204);
    expect(await prisma.department.count()).toBe(0);
    expect(await prisma.departmentMember.count()).toBe(0);
    expect(await auditRows(AuditAction.DepartmentDelete)).toHaveLength(1);
  });

  it("S2 409 · conflict — refused while a row refers to it, naming how many, and nothing is deleted", async () => {
    const a = await organization();
    const row = await department(a.id, "sales");
    // A module's reference is a foreign key that refuses the delete. One is
    // made here for the test, so the generic count is proved without a module.
    await prisma.$executeRawUnsafe(
      `CREATE TABLE probe_refs (id serial PRIMARY KEY, department_id text REFERENCES departments(id) ON DELETE RESTRICT)`,
    );
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO probe_refs (department_id) VALUES ('${row.id}'), ('${row.id}')`,
      );
      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${row.id}`,
        headers: (await manager(a)).headers,
      });
      expectError(res, 409, "CONFLICT");
      expect(res.json().error.key).toBe("department.in_use");
      expect(res.json().error.message).toContain("2");
      expect(await prisma.department.count()).toBe(1);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS probe_refs`);
    }
  });

  it("S3 404 · 🔒 ownership — another organisation's department is not deleted", async () => {
    const [a, b] = [await organization(), await organization()];
    const theirs = await department(b.id, "sales");
    expectError(
      await app.inject({
        method: "DELETE",
        url: `${BASE}/${theirs.id}`,
        headers: (await manager(a)).headers,
      }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.department.count()).toBe(1);
  });

  it("S4 401 · unauth and 403 · forbidden", async () => {
    expectError(await app.inject({ method: "DELETE", url: `${BASE}/x` }), 401, "UNAUTHORIZED");
    const op = await asAdminWithout(app, "departments:manage");
    expectError(
      await app.inject({ method: "DELETE", url: `${BASE}/x`, headers: { cookie: op.cookie } }),
      403,
      "FORBIDDEN",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/departments/{id}/members — who is on a team", () => {
  it("S1 200 · list — leads first; a suspended member is listed and not in force", async () => {
    const a = await organization();
    const row = await department(a.id);
    const lead = await memberOf(a.id);
    const away = await memberOf(a.id, { status: "SUSPENDED" });
    await prisma.departmentMember.create({ data: { departmentId: row.id, userId: away.id } });
    await prisma.departmentMember.create({
      data: { departmentId: row.id, userId: lead.id, isLead: true },
    });

    const res = await app.inject({
      method: "GET",
      url: `${BASE}/${row.id}/members`,
      headers: (await manager(a)).headers,
    });
    expect(res.statusCode).toBe(200);
    const { members, total } = res.json();
    expect(total).toBe(2);
    expect(members[0]).toMatchObject({ userId: lead.id, isLead: true, inForce: true });
    expect(members[1]).toMatchObject({
      userId: away.id,
      membershipStatus: "SUSPENDED",
      inForce: false,
    });
    expect(JSON.stringify(res.json())).not.toMatch(/passwordHash|twoFactorSecret/);
  });

  it("S2 200 · list — pagination bounds and an empty team", async () => {
    const a = await organization();
    const row = await department(a.id);
    const res = await app.inject({
      method: "GET",
      url: `${BASE}/${row.id}/members?page=1&pageSize=1`,
      headers: (await manager(a)).headers,
    });
    expect(res.json()).toMatchObject({ members: [], total: 0, page: 1, pageSize: 1 });
    const tooBig = await app.inject({
      method: "GET",
      url: `${BASE}/${row.id}/members?pageSize=1000`,
      headers: (await manager(a)).headers,
    });
    expect(tooBig.statusCode).toBe(400);
  });

  it("S3 404 · 🔒 ownership — another organisation's team", async () => {
    const [a, b] = [await organization(), await organization()];
    const theirs = await department(b.id);
    expectError(
      await app.inject({
        method: "GET",
        url: `${BASE}/${theirs.id}/members`,
        headers: (await manager(a)).headers,
      }),
      404,
      "NOT_FOUND",
    );
  });

  it("S4 401 · unauth and 403 · forbidden", async () => {
    expectError(await app.inject({ method: "GET", url: `${BASE}/x/members` }), 401, "UNAUTHORIZED");
    const op = await asAdminWithout(app, "departments:manage");
    expectError(
      await app.inject({ method: "GET", url: `${BASE}/x/members`, headers: { cookie: op.cookie } }),
      403,
      "FORBIDDEN",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /admin/departments/{id}/members — put a person on a team", () => {
  it("S1 201 · round-trip — stored and audited; departmentsOf now names it", async () => {
    const a = await organization();
    const row = await department(a.id);
    const person = await memberOf(a.id);
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/${row.id}/members`,
      headers: (await manager(a)).headers,
      payload: { userId: person.id, isLead: true },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().member).toMatchObject({ userId: person.id, isLead: true, inForce: true });
    expect(
      await prisma.departmentMember.findUniqueOrThrow({
        where: { departmentId_userId: { departmentId: row.id, userId: person.id } },
      }),
    ).toMatchObject({ isLead: true });
    expect(await departmentsOf(person.id, a.id)).toEqual([row.id]);
    expect(await auditRows(AuditAction.DepartmentMemberAdd)).toHaveLength(1);
  });

  it("S2 422 · a person with no membership, or a suspended one, is refused on userId; nothing written", async () => {
    const [a, b] = [await organization(), await organization()];
    const row = await department(a.id);
    const op = await manager(a);
    const outsider = await memberOf(b.id);
    const suspended = await memberOf(a.id, { status: "SUSPENDED" });
    for (const person of [outsider, suspended]) {
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${row.id}/members`,
        headers: op.headers,
        payload: { userId: person.id },
      });
      expectFieldValidationError(res, "userId");
      expect(res.json().error.key).toBe("department.member_not_in_organization");
    }
    expect(await prisma.departmentMember.count()).toBe(0);
  });

  it("S3 409 · conflict — twice", async () => {
    const a = await organization();
    const row = await department(a.id);
    const person = await memberOf(a.id);
    const op = await manager(a);
    const add = () =>
      app.inject({
        method: "POST",
        url: `${BASE}/${row.id}/members`,
        headers: op.headers,
        payload: { userId: person.id },
      });
    expect((await add()).statusCode).toBe(201);
    const again = await add();
    expectError(again, 409, "CONFLICT");
    expect(again.json().error.key).toBe("department.already_a_member");
    expect(await prisma.departmentMember.count()).toBe(1);
  });

  it("S4 404 · 🔒 ownership — another organisation's team", async () => {
    const [a, b] = [await organization(), await organization()];
    const theirs = await department(b.id);
    const person = await memberOf(b.id);
    expectError(
      await app.inject({
        method: "POST",
        url: `${BASE}/${theirs.id}/members`,
        headers: (await manager(a)).headers,
        payload: { userId: person.id },
      }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.departmentMember.count()).toBe(0);
  });

  it("S5 400 · validation, 401 · unauth, 403 · forbidden", async () => {
    const a = await organization();
    const row = await department(a.id);
    expectValidationError(
      await app.inject({
        method: "POST",
        url: `${BASE}/${row.id}/members`,
        headers: (await manager(a)).headers,
        payload: {},
      }),
      "userId",
    );
    expectError(
      await app.inject({ method: "POST", url: `${BASE}/x/members`, payload: {} }),
      401,
      "UNAUTHORIZED",
    );
    const op = await asAdminWithout(app, "departments:manage");
    expectError(
      await app.inject({
        method: "POST",
        url: `${BASE}/x/members`,
        headers: { cookie: op.cookie },
        payload: { userId: "u" },
      }),
      403,
      "FORBIDDEN",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PATCH /admin/departments/{id}/members/{userId} — make a member the lead", () => {
  it("S1 200 · round-trip — isLead stored, audited once; setting it again is not audited", async () => {
    const a = await organization();
    const row = await department(a.id);
    const person = await memberOf(a.id);
    await prisma.departmentMember.create({ data: { departmentId: row.id, userId: person.id } });
    const op = await manager(a);
    const set = () =>
      app.inject({
        method: "PATCH",
        url: `${BASE}/${row.id}/members/${person.id}`,
        headers: op.headers,
        payload: { isLead: true },
      });
    expect((await set()).statusCode).toBe(200);
    expect((await set()).statusCode).toBe(200);
    expect(
      (
        await prisma.departmentMember.findUniqueOrThrow({
          where: { departmentId_userId: { departmentId: row.id, userId: person.id } },
        })
      ).isLead,
    ).toBe(true);
    expect(await auditRows(AuditAction.DepartmentMemberUpdate)).toHaveLength(1);
  });

  it("S2 404 · not a member of this team; another organisation's team", async () => {
    const [a, b] = [await organization(), await organization()];
    const row = await department(a.id);
    const op = await manager(a);
    const stranger = await memberOf(a.id);
    expectError(
      await app.inject({
        method: "PATCH",
        url: `${BASE}/${row.id}/members/${stranger.id}`,
        headers: op.headers,
        payload: { isLead: true },
      }),
      404,
      "NOT_FOUND",
    );
    const theirs = await department(b.id);
    expectError(
      await app.inject({
        method: "PATCH",
        url: `${BASE}/${theirs.id}/members/${stranger.id}`,
        headers: op.headers,
        payload: { isLead: true },
      }),
      404,
      "NOT_FOUND",
    );
  });

  it("S3 400 · validation, 401 · unauth, 403 · forbidden", async () => {
    const a = await organization();
    const row = await department(a.id);
    expectValidationError(
      await app.inject({
        method: "PATCH",
        url: `${BASE}/${row.id}/members/u`,
        headers: (await manager(a)).headers,
        payload: {},
      }),
      "isLead",
    );
    expectError(
      await app.inject({ method: "PATCH", url: `${BASE}/x/members/u`, payload: {} }),
      401,
      "UNAUTHORIZED",
    );
    const op = await asAdminWithout(app, "departments:manage");
    expectError(
      await app.inject({
        method: "PATCH",
        url: `${BASE}/x/members/u`,
        headers: { cookie: op.cookie },
        payload: { isLead: true },
      }),
      403,
      "FORBIDDEN",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /admin/departments/{id}/members/{userId} — take a person off a team", () => {
  it("S1 204 · round-trip — the row is gone, the organisation membership stays, audited", async () => {
    const a = await organization();
    const row = await department(a.id);
    const person = await memberOf(a.id);
    await prisma.departmentMember.create({ data: { departmentId: row.id, userId: person.id } });
    const res = await app.inject({
      method: "DELETE",
      url: `${BASE}/${row.id}/members/${person.id}`,
      headers: (await manager(a)).headers,
    });
    expect(res.statusCode).toBe(204);
    expect(await prisma.departmentMember.count()).toBe(0);
    expect(await prisma.membership.count({ where: { userId: person.id } })).toBeGreaterThan(0);
    expect(await auditRows(AuditAction.DepartmentMemberRemove)).toHaveLength(1);
  });

  it("S2 404 · not on the team, and another organisation's team", async () => {
    const [a, b] = [await organization(), await organization()];
    const op = await manager(a);
    const row = await department(a.id);
    expectError(
      await app.inject({
        method: "DELETE",
        url: `${BASE}/${row.id}/members/nobody`,
        headers: op.headers,
      }),
      404,
      "NOT_FOUND",
    );
    const theirs = await department(b.id);
    const person = await memberOf(b.id);
    await prisma.departmentMember.create({ data: { departmentId: theirs.id, userId: person.id } });
    expectError(
      await app.inject({
        method: "DELETE",
        url: `${BASE}/${theirs.id}/members/${person.id}`,
        headers: op.headers,
      }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.departmentMember.count()).toBe(1);
  });

  it("S3 401 · unauth and 403 · forbidden", async () => {
    expectError(
      await app.inject({ method: "DELETE", url: `${BASE}/x/members/u` }),
      401,
      "UNAUTHORIZED",
    );
    const op = await asAdminWithout(app, "departments:manage");
    expectError(
      await app.inject({
        method: "DELETE",
        url: `${BASE}/x/members/u`,
        headers: { cookie: op.cookie },
      }),
      403,
      "FORBIDDEN",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("departmentsOf — what reach decisions read", () => {
  async function onTeam(over: Record<string, unknown> = {}) {
    const a = await organization();
    const row = await department(a.id);
    const person = await memberOf(a.id, over);
    await prisma.departmentMember.create({ data: { departmentId: row.id, userId: person.id } });
    return { a, row, person };
  }

  it("a suspended membership makes the place inert, and lifting it restores it", async () => {
    const { a, row, person } = await onTeam();
    expect(await departmentsOf(person.id, a.id)).toEqual([row.id]);
    await prisma.membership.updateMany({
      where: { userId: person.id, organizationId: a.id },
      data: { status: "SUSPENDED" },
    });
    expect(await departmentsOf(person.id, a.id)).toEqual([]);
    await prisma.membership.updateMany({
      where: { userId: person.id, organizationId: a.id },
      data: { status: "ACTIVE" },
    });
    expect(await departmentsOf(person.id, a.id)).toEqual([row.id]);
  });

  it("an expired membership, a suspended organisation and a deactivated department are inert", async () => {
    const expired = await onTeam({ expiresAt: new Date(Date.now() - 60_000) });
    expect(await departmentsOf(expired.person.id, expired.a.id)).toEqual([]);

    const held = await onTeam();
    await prisma.organization.update({ where: { id: held.a.id }, data: { status: "SUSPENDED" } });
    expect(await departmentsOf(held.person.id, held.a.id)).toEqual([]);

    const off = await onTeam();
    await prisma.department.update({ where: { id: off.row.id }, data: { isActive: false } });
    expect(await departmentsOf(off.person.id, off.a.id)).toEqual([]);
    expect(await departmentsOf(off.person.id, off.a.id, { includeInactive: true })).toEqual([
      off.row.id,
    ]);
  });

  it("a department of another organisation is never answered for this one", async () => {
    const { person } = await onTeam();
    const other = await organization();
    expect(await departmentsOf(person.id, other.id)).toEqual([]);
  });

  it("removing the person from the organisation removes their places there, and only there", async () => {
    const { a, person } = await onTeam();
    const b = await organization();
    await prisma.membership.create({ data: { userId: person.id, organizationId: b.id } });
    const theirs = await department(b.id);
    await prisma.departmentMember.create({ data: { departmentId: theirs.id, userId: person.id } });
    const remover = await asAdminWithCapability(app, [
      "memberships:manage",
      "organizations:manage",
    ]);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${a.id}/members/${person.id}`,
      headers: { cookie: remover.cookie },
    });
    expect(res.statusCode).toBeLessThan(300);
    const left = await prisma.departmentMember.findMany({ where: { userId: person.id } });
    expect(left.map((m) => m.departmentId)).toEqual([theirs.id]);
  });
});
