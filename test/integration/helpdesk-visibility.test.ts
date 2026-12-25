import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma } from "../../src/generated/prisma/client.js";
import {
  invalidateUser,
  resolveScopedCapabilities,
} from "../../src/services/authz/capability-resolver.js";
import { resolveMemberships } from "../../src/services/organization/membership.service.js";
import {
  pickActingOrganization,
  type ActingOrganization,
} from "../../src/services/organization/acting-organization.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import {
  operatorScopeFor,
  UNROUTED_VISIBLE_SETTING,
  type OperatorScope,
} from "../../src/services/helpdesk/core/operator-scope.js";
import {
  canSee,
  conversationSql,
  conversationWhere,
} from "../../src/services/helpdesk/core/visibility.js";
import { findVisibleConversation } from "../../src/repositories/helpdesk/conversation.repository.js";
import { ensureSystemRole } from "../helpers/actors.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";

await composeFirstParty();

/**
 * Which conversations an operator sees (#182 C2, D-011 §8.2 and §8.6).
 *
 * One table of cases. Each case builds a real operator (a role, a membership,
 * department places, the organisation setting), reads its scope through
 * `operatorScopeFor`, and then asks every form of the predicate the same
 * question over the same rows: the pure `canSee`, `conversationWhere` through
 * Prisma, `conversationSql` bare and aliased over a join, and
 * `findVisibleConversation` by id. Each answer must equal the case's expected
 * rows, which are written out by hand: an expectation derived from one form
 * would let three wrong forms agree.
 */

let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

/** The rows of one world, by name. */
const ROWS = [
  "a_d1", // organisation A, department D1, nobody
  "a_d1_other", // A, D1, assigned to another operator
  "a_d2", // A, D2, nobody
  "a_unrouted", // A, no department, nobody
  "a_mine", // A, D2, assigned to the operator
  "b_d3", // organisation B, its D3, nobody
  "b_unrouted", // B, no department
  "b_mine", // B, D3, assigned to the operator: the org clause must wrap the assignee branch
] as const;
type Row = (typeof ROWS)[number];

type Choice = "agents" | "leads";

interface Case {
  name: string;
  /** The role the membership in A carries, as stored grants (`cap` or `cap@scope`). */
  grants: string[];
  /** The operator's places on A's teams. */
  places?: { team: "d1" | "d2"; lead?: boolean }[];
  /** The membership in A: suspended, or ended an hour ago. */
  membership?: "suspended" | "expired";
  /** The instance's setting row (absent: no row at all) and A's override. */
  setting?: { instance?: Choice; a?: Choice };
  sees: Row[];
}

const A_ROWS: Row[] = ["a_d1", "a_d1_other", "a_d2", "a_unrouted", "a_mine"];

const CASES: Case[] = [
  {
    name: "oversee: the whole acting organisation, nothing of another",
    grants: ["helpdesk:oversee"],
    sees: A_ROWS,
  },
  {
    // Only the instance reaches every organisation (#182 T1, S2): an
    // organisation's role holding `@all_orgs` is that organisation's overseer.
    name: "oversee@all_orgs held by an organisation's role: that organisation only",
    grants: ["helpdesk:oversee@all_orgs"],
    sees: A_ROWS,
  },
  {
    name: "assignee without work: only what is assigned, a team place notwithstanding",
    grants: ["helpdesk:reports"],
    places: [{ team: "d1" }],
    sees: ["a_mine"],
  },
  {
    name: "work@own reads as no queue: only what is assigned",
    grants: ["helpdesk:work@own"],
    places: [{ team: "d1" }],
    sees: ["a_mine"],
  },
  {
    name: "work + D1: the team's, unrouted (no setting row means agents), assigned",
    grants: ["helpdesk:work"],
    places: [{ team: "d1" }],
    sees: ["a_d1", "a_d1_other", "a_unrouted", "a_mine"],
  },
  {
    name: "work in another department (D2): not D1's",
    grants: ["helpdesk:work"],
    places: [{ team: "d2" }],
    sees: ["a_d2", "a_unrouted", "a_mine"],
  },
  {
    name: "work in no department, agents: unrouted and assigned",
    grants: ["helpdesk:work"],
    setting: { instance: "agents" },
    sees: ["a_unrouted", "a_mine"],
  },
  {
    name: "work in no department, leads (A's override): an agent sees no unrouted",
    grants: ["helpdesk:work"],
    setting: { instance: "agents", a: "leads" },
    sees: ["a_mine"],
  },
  {
    name: "work + D1 as a member, leads: the team's, no unrouted",
    grants: ["helpdesk:work"],
    places: [{ team: "d1" }],
    setting: { instance: "leads" },
    sees: ["a_d1", "a_d1_other", "a_mine"],
  },
  {
    name: "work + D1 as its lead, leads: a lead sees unrouted",
    grants: ["helpdesk:work"],
    places: [{ team: "d1", lead: true }],
    setting: { instance: "leads" },
    sees: ["a_d1", "a_d1_other", "a_unrouted", "a_mine"],
  },
  {
    name: "instance leads, A overrides to agents: the organisation's answer holds",
    grants: ["helpdesk:work"],
    setting: { instance: "leads", a: "agents" },
    sees: ["a_unrouted", "a_mine"],
  },
  {
    name: "suspended membership: its team places do not count",
    grants: ["helpdesk:work"],
    places: [{ team: "d1", lead: true }],
    membership: "suspended",
    setting: { instance: "leads" },
    sees: ["a_mine"],
  },
  {
    name: "expired membership: its team places do not count",
    grants: ["helpdesk:work"],
    places: [{ team: "d1" }, { team: "d2" }],
    membership: "expired",
    sees: ["a_unrouted", "a_mine"],
  },
];

interface World {
  scope: OperatorScope;
  ids: Record<Row, string>;
  byId: Map<string, Row>;
  access: Map<
    Row,
    { organizationId: string; departmentId: string | null; assigneeId: string | null }
  >;
}

async function organization(label: string) {
  return prisma.organization.create({ data: { key: `${label}-${unique()}`, name: label } });
}

async function team(organizationId: string, key: string) {
  return prisma.department.create({
    data: { organizationId, key: `${key}_${unique()}`, name: { en: key } },
  });
}

async function person(label: string) {
  return prisma.user.create({ data: { email: `${label}.${unique()}@example.com`, role: "ADMIN" } });
}

async function role(grants: readonly string[]) {
  return prisma.role.create({
    data: {
      key: `custom_${unique()}`,
      name: "Custom",
      level: 40,
      capabilities: {
        create: grants.map((raw) => {
          const at = raw.lastIndexOf("@");
          return at === -1
            ? { capability: raw, scope: null }
            : { capability: raw.slice(0, at), scope: raw.slice(at + 1) };
        }),
      },
    },
  });
}

async function writeSetting(instance: Choice | undefined, organizationId: string, own?: Choice) {
  if (instance === undefined) {
    await prisma.setting.deleteMany({ where: { key: UNROUTED_VISIBLE_SETTING } });
  } else {
    await prisma.setting.upsert({
      where: { key: UNROUTED_VISIBLE_SETTING },
      create: {
        key: UNROUTED_VISIBLE_SETTING,
        group: "helpdesk",
        label: "Unrouted",
        type: "SELECT",
        value: instance,
      },
      update: { value: instance },
    });
  }
  if (own !== undefined) {
    await prisma.organizationSetting.create({
      data: { organizationId, key: UNROUTED_VISIBLE_SETTING, value: own },
    });
  }
}

async function buildWorld(c: Case): Promise<World> {
  const [a, b] = await Promise.all([organization("seller-a"), organization("seller-b")]);
  const [d1, d2, d3] = await Promise.all([team(a.id, "d1"), team(a.id, "d2"), team(b.id, "d3")]);
  const [me, other] = await Promise.all([person("operator"), person("colleague")]);
  const held = await role(c.grants);

  const membership = await prisma.membership.create({
    data: {
      userId: me.id,
      organizationId: a.id,
      roleId: held.id,
      status: c.membership === "suspended" ? "SUSPENDED" : "ACTIVE",
      expiresAt: c.membership === "expired" ? new Date(Date.now() - 3_600_000) : null,
    },
  });
  // A place on B's team too, under an active membership with no role there:
  // it is B's, so it must never widen what the operator sees acting in A.
  await prisma.membership.create({ data: { userId: me.id, organizationId: b.id } });
  await prisma.departmentMember.create({ data: { departmentId: d3.id, userId: me.id } });
  const teams = { d1, d2 };
  for (const place of c.places ?? []) {
    await prisma.departmentMember.create({
      data: { departmentId: teams[place.team].id, userId: me.id, isLead: place.lead ?? false },
    });
  }
  await writeSetting(c.setting?.instance, a.id, c.setting?.a);

  const spec: Record<Row, { org: string; dept: string | null; assignee: string | null }> = {
    a_d1: { org: a.id, dept: d1.id, assignee: null },
    a_d1_other: { org: a.id, dept: d1.id, assignee: other.id },
    a_d2: { org: a.id, dept: d2.id, assignee: null },
    a_unrouted: { org: a.id, dept: null, assignee: null },
    a_mine: { org: a.id, dept: d2.id, assignee: me.id },
    b_d3: { org: b.id, dept: d3.id, assignee: null },
    b_unrouted: { org: b.id, dept: null, assignee: null },
    b_mine: { org: b.id, dept: d3.id, assignee: me.id },
  };
  const ids = {} as Record<Row, string>;
  const byId = new Map<string, Row>();
  const access: World["access"] = new Map();
  for (const row of ROWS) {
    const s = spec[row];
    const created = await prisma.helpdeskConversation.create({
      data: {
        organizationId: s.org,
        departmentId: s.dept,
        assigneeId: s.assignee,
        channel: "form",
        requesterEmail: `g-${unique()}@example.com`,
      },
    });
    ids[row] = created.id;
    byId.set(created.id, row);
    access.set(row, {
      organizationId: created.organizationId,
      departmentId: created.departmentId,
      assigneeId: created.assigneeId,
    });
  }

  // Built from the membership row itself, so a suspended or expired membership
  // can be expressed: `pickActingOrganization` refuses to act in one at all
  // (asserted below), and these cases prove the department read on its own.
  // The cast is the one deliberate bypass of the brand: only
  // `pickActingOrganization` makes an `ActingOrganization` anywhere else.
  const acting = {
    id: a.id,
    key: a.key,
    name: a.name,
    isRoot: false,
    roleId: membership.roleId,
  } as unknown as ActingOrganization;
  await invalidateUser(me.id);
  const scope = await operatorScopeFor(me.id, acting, await resolveScopedCapabilities(me.id));
  return { scope, ids, byId, access };
}

const sorted = (rows: Iterable<Row>) => [...rows].sort();

/** The five ways to ask, each answering with the visible rows of this world. */
const FORMS: Record<string, (w: World) => Promise<Row[]>> = {
  canSee: async (w) => ROWS.filter((row) => canSee(w.scope, w.access.get(row)!)),
  conversationWhere: async (w) => {
    const found = await prisma.helpdeskConversation.findMany({
      where: { AND: [{ id: { in: Object.values(w.ids) } }, conversationWhere(w.scope)] },
      select: { id: true },
    });
    return found.map((r) => w.byId.get(r.id)!);
  },
  conversationSql: async (w) => {
    const found = await prisma.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM helpdesk_conversations
                 WHERE id = ANY(${Object.values(w.ids)}::text[]) AND ${conversationSql(w.scope)}`,
    );
    return found.map((r) => w.byId.get(r.id)!);
  },
  "conversationSql aliased over a join": async (w) => {
    // `departments` has its own `organization_id` and `id`: an unqualified
    // column would be ambiguous here, so the alias is what makes this run.
    const found = await prisma.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT c.id FROM helpdesk_conversations c
                 LEFT JOIN departments d ON d.id = c.department_id
                 WHERE c.id = ANY(${Object.values(w.ids)}::text[]) AND ${conversationSql(w.scope, "c")}`,
    );
    return found.map((r) => w.byId.get(r.id)!);
  },
  findVisibleConversation: async (w) => {
    const out: Row[] = [];
    for (const row of ROWS) {
      if (await findVisibleConversation(w.scope, w.ids[row])) out.push(row);
    }
    return out;
  },
};

beforeAll(async () => {
  await resetDatabase();
});

describe.each(CASES)("$name", (c) => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld(c);
  });

  it.each(Object.keys(FORMS))("%s answers exactly the expected rows", async (form) => {
    const seen = sorted(await FORMS[form]!(world));
    expect(seen, `${form} · ${c.name}`).toEqual(sorted(c.sees));
  });
});

describe("the forms' edges", () => {
  it("a suspended or expired membership cannot be acted in at all", async () => {
    const org = await organization("seller-c");
    const me = await person("held");
    await prisma.membership.create({
      data: { userId: me.id, organizationId: org.id, status: "SUSPENDED" },
    });
    expect(() => pickActingOrganization(org.key, [])).toThrow();
    const memberships = await resolveMemberships(me.id);
    expect(() => pickActingOrganization(org.key, memberships)).toThrow();
  });

  it("an alias that is not a plain identifier is refused, not interpolated", () => {
    const scope: OperatorScope = {
      userId: "u",
      orgId: "o",
      allOrgs: false,
      oversee: false,
      work: true,
      leads: false,
      departmentIds: [],
      unroutedVisible: false,
    };
    expect(() => conversationSql(scope, 'c"; DROP TABLE x; --')).toThrow(/identifier/);
    // Work with no team and no unrouted reach: the assignee branch alone, no empty `ANY`.
    expect(conversationSql(scope, "c").sql).not.toMatch(/ANY/);
  });
});

describe("operatorScopeFor against real roles", () => {
  beforeEach(async () => {
    await resetDatabase();
    await Promise.all([ensureSystemRole("support_agent"), ensureSystemRole("support_lead")]);
  });

  /** Act in `org` the way a request does: memberships, the header's key, the account's grants. */
  async function scopeIn(userId: string, org: { key: string | undefined }) {
    await invalidateUser(userId);
    const [globalScoped, memberships] = await Promise.all([
      resolveScopedCapabilities(userId),
      resolveMemberships(userId),
    ]);
    return operatorScopeFor(userId, pickActingOrganization(org.key, memberships), globalScoped);
  }

  async function memberOf(org: { id: string }, roleId: string | null) {
    const me = await person("op");
    await prisma.membership.create({ data: { userId: me.id, organizationId: org.id, roleId } });
    return me;
  }

  it("support_agent in a seller organisation: work, its teams, unrouted under agents", async () => {
    const org = await organization("seller");
    const d1 = await team(org.id, "billing");
    const me = await memberOf(org, "role_sys_support_agent");
    await prisma.departmentMember.create({ data: { departmentId: d1.id, userId: me.id } });
    expect(await scopeIn(me.id, org)).toEqual({
      userId: me.id,
      orgId: org.id,
      allOrgs: false,
      oversee: false,
      work: true,
      leads: false,
      departmentIds: [d1.id],
      unroutedVisible: true,
    });
  });

  it("support_lead leading a team: work and oversee in the organisation, never all orgs", async () => {
    const org = await organization("seller");
    const d1 = await team(org.id, "billing");
    const me = await memberOf(org, "role_sys_support_lead");
    await prisma.departmentMember.create({
      data: { departmentId: d1.id, userId: me.id, isLead: true },
    });
    await writeSetting("leads", org.id);
    expect(await scopeIn(me.id, org)).toMatchObject({
      work: true,
      oversee: true,
      allOrgs: false,
      leads: true,
      departmentIds: [d1.id],
      unroutedVisible: true,
    });
  });

  it("support_agent under leads: no unrouted reach", async () => {
    const org = await organization("seller");
    const me = await memberOf(org, "role_sys_support_agent");
    await writeSetting("agents", org.id, "leads");
    expect(await scopeIn(me.id, org)).toMatchObject({
      work: true,
      leads: false,
      departmentIds: [],
      unroutedVisible: false,
    });
  });

  it("a custom role in an organisation: oversee@all_orgs is that organisation's oversee, never all orgs; reports alone gives neither", async () => {
    const org = await organization("seller");
    const wide = await role(["helpdesk:oversee@all_orgs", "helpdesk:reports"]);
    const narrow = await role(["helpdesk:reports", "helpdesk:oversee@own"]);
    const one = await memberOf(org, wide.id);
    const two = await memberOf(org, narrow.id);
    expect(await scopeIn(one.id, org)).toMatchObject({
      orgId: org.id,
      allOrgs: false,
      oversee: true,
      work: false,
    });
    expect(await scopeIn(two.id, org)).toMatchObject({
      allOrgs: false,
      oversee: false,
      work: false,
    });
  });

  it("the acting organisation replaces: a lead in B is only an agent acting in A", async () => {
    const [a, b] = await Promise.all([organization("seller-a"), organization("seller-b")]);
    const me = await memberOf(a, "role_sys_support_agent");
    await prisma.membership.create({
      data: { userId: me.id, organizationId: b.id, roleId: "role_sys_support_lead" },
    });
    const bTeam = await team(b.id, "b_team");
    await prisma.departmentMember.create({
      data: { departmentId: bTeam.id, userId: me.id, isLead: true },
    });
    expect(await scopeIn(me.id, a)).toMatchObject({
      orgId: a.id,
      work: true,
      oversee: false,
      leads: false,
      departmentIds: [],
    });
    expect(await scopeIn(me.id, b)).toMatchObject({ orgId: b.id, oversee: true, leads: true });
  });

  it("at the root, the account's own grants: support_agent held globally", async () => {
    const me = await person("root-op");
    await prisma.roleAssignment.create({
      data: { userId: me.id, roleId: "role_sys_support_agent" },
    });
    // No organisation named: the request acts at the root.
    const scope = await scopeIn(me.id, { key: undefined });
    expect(scope).toMatchObject({ orgId: ROOT_ORGANIZATION_ID, work: true, oversee: false });
  });

  it("at the root, oversee@all_orgs held globally reaches every organisation", async () => {
    const me = await person("root-wide");
    const wide = await role(["helpdesk:oversee@all_orgs"]);
    await prisma.roleAssignment.create({ data: { userId: me.id, roleId: wide.id } });
    expect(await scopeIn(me.id, { key: undefined })).toMatchObject({
      orgId: ROOT_ORGANIZATION_ID,
      allOrgs: true,
      oversee: true,
    });
  });

  it("a root role does not follow the operator into a seller: support_lead globally, agent there", async () => {
    const org = await organization("seller");
    const me = await memberOf(org, "role_sys_support_agent");
    await prisma.roleAssignment.create({
      data: { userId: me.id, roleId: "role_sys_support_lead" },
    });
    expect(await scopeIn(me.id, { key: undefined })).toMatchObject({ oversee: true });
    expect(await scopeIn(me.id, org)).toMatchObject({
      orgId: org.id,
      work: true,
      oversee: false,
      allOrgs: false,
    });
  });
});
