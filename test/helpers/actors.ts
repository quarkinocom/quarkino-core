import { prisma } from "./db.js";
import { CAPABILITIES, DEVELOPER_CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { SYSTEM_ROLES } from "../../src/services/authz/system-roles.js";
import { invalidateUser } from "../../src/services/authz/capability-resolver.js";
import type { FastifyInstance } from "fastify";
import type { Prisma, User } from "../../src/generated/prisma/client.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * Actors (M30 T30.6).
 *
 * Every endpoint bundle needs the same four sentences — "as a guest", "as a
 * signed-in customer", "as an admin who may do X", "as an admin who may not".
 * Written once here, a bundle states them; written per bundle, forty-five
 * copies drift and the tedious ones (`forbidden`, `ownership`) get skipped.
 *
 * Sessions are minted by signing the access-token JWT directly rather than
 * driving the OTP flow. That is deliberate: a bundle testing `/admin/orders`
 * should fail because `/admin/orders` is broken, never because the login flow
 * is. The auth bundle itself still exercises the real flow end to end.
 *
 * Every helper returns what it created, so a test never has to re-query to
 * learn its own actor's id — and an ownership scenario is two calls and a
 * comparison.
 */

/**
 * What an actor helper may override on the user it creates.
 *
 * `Prisma.UserUncheckedCreateInput`, not `Partial<User>`. The overrides are
 * spread straight into `prisma.user.create({ data })`, so the CREATE-INPUT type
 * is the one that describes them; `User` is the model type Prisma READS back.
 * The two differ where it matters — `metadata` is `JsonValue` on the model and
 * `InputJsonValue` on the input, and the model type cannot express a nested
 * write like `roleAssignments: { create: … }` at all, which `adminWithRole`
 * needs. Every existing call site still compiles, because the fields tests
 * actually override (`email`, `role`, `status`, `locale`, names) are identical
 * in both.
 */
export type UserOverrides = Partial<Prisma.UserUncheckedCreateInput>;

/** A caller: the cookie header to send, plus the row behind it. */
export interface Actor {
  /** Ready to pass as `headers: { cookie }`. */
  cookie: string;
  id: string;
  email: string;
  user: User;
}

const DEVELOPER_ONLY: ReadonlySet<string> = new Set(DEVELOPER_CAPABILITIES);

/** Least-privileged first, so `asAdmin` grants the minimum that satisfies the ask. */
const ROLES_BY_PRIVILEGE: readonly string[] = [
  "editor",
  "fulfillment",
  "support",
  "super_admin",
  "developer",
];

const specFor = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!;

/**
 * The capabilities a system role grants.
 *
 * Replaces `capabilitiesFor(adminRole)`, which mapped the legacy enum and went
 * with it (#537). A unit test asserting "an editor may do X and not Y" wants
 * exactly this, without a database.
 */
export function capabilitiesOfSystemRole(roleKey: string): readonly Capability[] {
  return specFor(roleKey).capabilities;
}

/**
 * Make sure the system role exists in THIS test's database and hand back its id.
 *
 * `resetDatabase()` truncates the role tables, so an actor mints what it needs
 * rather than depending on a seed having run. Upsert, not create: several
 * actors in one test ask for the same role.
 */
export async function ensureSystemRole(key: string): Promise<string> {
  const spec = specFor(key);
  const role = await prisma.role.upsert({
    where: { key: spec.key },
    update: {},
    create: {
      id: spec.id,
      key: spec.key,
      name: spec.name,
      description: spec.description,
      level: spec.level,
      sortOrder: spec.sortOrder,
      isSystem: true,
    },
  });
  await prisma.roleCapability.createMany({
    data: spec.capabilities.map((capability) => ({ roleId: role.id, capability })),
    skipDuplicates: true,
  });
  return role.id;
}

let sequence = 0;
/** Unique per call, so parallel workers and repeated calls never collide on the unique email. */
function uniqueEmail(prefix: string): string {
  sequence += 1;
  return `${prefix}-${process.pid}-${Date.now().toString(36)}-${sequence}@actors.test`;
}

/**
 * The least-privileged admin role granting every capability asked for.
 *
 * Capabilities come from the role's spec, so a test
 * cannot grant one directly. Asking for the *minimum* role matters: if every
 * admin actor were a SUPER_ADMIN, no `forbidden` scenario would ever fail and
 * the class would be decorative.
 */
export function roleGranting(capabilities: readonly Capability[]): string {
  const role = ROLES_BY_PRIVILEGE.find((candidate) => {
    const held = new Set<string>(specFor(candidate).capabilities);
    return capabilities.every((c) => held.has(c));
  });
  if (!role) {
    throw new Error(
      `no admin role grants all of [${capabilities.join(", ")}] — ` +
        `check the capability spelling against services/authz/capabilities.ts`,
    );
  }
  return role;
}

/**
 * A role that does NOT hold `capability` — the actor a `forbidden` scenario
 * needs. Throws rather than silently returning an over-privileged role, because
 * a 403 test that cannot fail is worse than no test.
 */
export function roleWithout(capability: Capability): string {
  const role = ROLES_BY_PRIVILEGE.find(
    (candidate) => !specFor(candidate).capabilities.includes(capability),
  );
  if (!role) {
    throw new Error(
      `every admin role holds "${capability}", so no actor can be denied it — ` +
        `a forbidden scenario for it is not expressible`,
    );
  }
  return role;
}

function sign(app: FastifyInstance, userId: string): string {
  return `access_token=${app.jwt.sign({ userId })}`;
}

async function actorFrom(app: FastifyInstance, user: User): Promise<Actor> {
  return { cookie: sign(app, user.id), id: user.id, email: user.email!, user };
}

/**
 * No credentials. A function rather than a constant so it reads the same as its
 * siblings at the call site, and so `unauth` scenarios are visibly deliberate
 * rather than an omitted argument.
 */
export function asGuest(): { cookie: undefined } {
  return { cookie: undefined };
}

/** A signed-in customer. Pass overrides for locale, status, name — anything on User. */
export async function asUser(app: FastifyInstance, overrides: UserOverrides = {}): Promise<Actor> {
  const user = await prisma.user.create({
    data: {
      email: overrides.email ?? uniqueEmail("user"),
      role: "CUSTOMER",
      emailVerifiedAt: new Date(),
      ...overrides,
    },
  });
  return actorFrom(app, user);
}

/**
 * An admin holding EXACTLY the capabilities listed. With none named you get a
 * SUPER_ADMIN, which is honest about what it is and is the right default for a
 * `happy` scenario; use {@link asAdminWithout} for a `forbidden` one.
 *
 * 🔴 This used to assign the lowest SYSTEM role granting what you asked for —
 * and that role holds whatever else it happens to hold (#1014).
 * `ROLES_BY_PRIVILEGE` has a cliff in it: the three narrow roles carry 4–6
 * capabilities between them and the next entry carries 37, so **25 of the 39
 * capabilities a system role holds — 64% — resolved to an actor carrying 35 or
 * more that were never asked for.** `users:manage`, `settings:manage` and
 * `notifications:manage` alone account for 172 call sites and all three landed
 * on `super_admin`.
 *
 * The failure mode is worse than an ordinary weak fixture, because an
 * over-privileged actor and a missing permission produce the SAME status code
 * and the difference is invisible in the output. The benign direction is a 403
 * that cannot fail. The dangerous one was nearly shipped as a security finding:
 * a lane got 201 where it expected 403 on the profile-field definitions, because
 * `asAdmin(app, ["users:manage"])` resolved to `super_admin`, which also carries
 * the `settings:manage` that surface actually gates on. A guard **red for the
 * wrong reason** — and nobody audits those, because in a QA programme a red
 * looks like success.
 *
 * The minted role keeps the LEVEL the resolved system role would have had.
 * `assertOutranks` reads the actor's level, and `super_admin` is 80 while a
 * minted role is 40 — so minting at 40 would have changed two things at once and
 * made any resulting failure impossible to attribute. Capabilities are the
 * defect; the level is held still.
 */
export async function asAdmin(
  app: FastifyInstance,
  capabilities: readonly GrantableCapability[] = [],
  overrides: UserOverrides = {},
): Promise<Actor> {
  // Nothing named: super_admin, unchanged. A test that wants a broad actor can
  // still say so — it just has to say so.
  if (capabilities.length === 0) return adminWithRole(app, "super_admin", "admin", overrides);
  // The level is chosen from the BARE names: `roleGranting` asks which system
  // role would have carried these powers, and a scope says how far a power
  // reaches rather than which power it is (#989).
  const bare = capabilities.map((c) => {
    const at = c.lastIndexOf("@");
    return (at === -1 ? c : c.slice(0, at)) as Capability;
  });
  return mintAdmin(app, capabilities, specFor(roleGranting(bare)).level, "admin", overrides);
}

/**
 * The shared tail of every admin actor: create the user, make sure the system
 * role row exists in this database, and assign it.
 *
 * Since #537 an admin's capabilities come from ROWS, so an actor that only set
 * a column would resolve to nothing and every gated test would 403.
 */
async function adminWithRole(
  app: FastifyInstance,
  roleKey: string,
  emailPrefix: string,
  overrides: UserOverrides,
): Promise<Actor> {
  const roleId = await ensureSystemRole(roleKey);
  const user = await prisma.user.create({
    data: {
      email: overrides.email ?? uniqueEmail(emailPrefix),
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      ...overrides,
      roleAssignments: { create: { roleId } },
    },
  });
  // A previous test in this file may have cached an answer for a recycled id.
  await invalidateUser(user.id);
  return actorFrom(app, user);
}

/**
 * Give an existing user a system role.
 *
 * For suites that build their user by hand — because they need columns
 * `asAdmin` does not take — and still need the account to HOLD a role, since
 * that is where capabilities and the 2FA policy now come from.
 */
export async function giveSystemRole(userId: string, roleKey: string): Promise<string> {
  const roleId = await ensureSystemRole(roleKey);
  await prisma.roleAssignment.upsert({
    where: { userId_roleId: { userId, roleId } },
    update: {},
    create: { userId, roleId },
  });
  await invalidateUser(userId);
  return roleId;
}

/**
 * An admin holding NO role at all — the account an assignment TARGET should be.
 *
 * `asAdmin(app, [])` mints a super-admin, which is right for an actor and wrong
 * for a victim: assigning a role now has to outrank the roles the target already
 * holds (T33.1d), so a super-admin target cannot be reassigned by a super-admin
 * actor. A bare admin is the neutral subject those tests want.
 */
export async function asBareAdmin(
  app: FastifyInstance,
  overrides: UserOverrides = {},
): Promise<Actor> {
  const user = await prisma.user.create({
    data: {
      email: overrides.email ?? uniqueEmail("admin-bare"),
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      ...overrides,
    },
  });
  await invalidateUser(user.id);
  return actorFrom(app, user);
}

/**
 * The install tier (M26): the `developer` system role, which holds the
 * developer-only capabilities a SUPER_ADMIN does not — and the 37 it does.
 *
 * Asks for the ROLE by name. It used to ask for `DEVELOPER_CAPABILITIES` and
 * arrive at the role by resolution, which was the same confusion `asAdmin` had
 * (#1014): a developer is a tier, not a capability list, and the tests that use
 * it need the whole tier. `asDeveloper(app)` deleting a system role needs
 * `roles.destroy` — which comes from `users:manage`, not from anything on the
 * developer-only list.
 */
export async function asDeveloper(
  app: FastifyInstance,
  overrides: UserOverrides = {},
): Promise<Actor> {
  return adminWithRole(app, "developer", "developer", overrides);
}

/**
 * An authenticated admin who lacks `capability` — the two-line `forbidden`
 * scenario. For a developer-only capability the answer is a SUPER_ADMIN, which
 * is exactly the tier boundary M26 introduced.
 */
export async function asAdminWithout(
  app: FastifyInstance,
  capability: Capability,
  overrides: UserOverrides = {},
): Promise<Actor> {
  const roleKey = DEVELOPER_ONLY.has(capability) ? "super_admin" : roleWithout(capability);
  return adminWithRole(app, roleKey, "admin-without", overrides);
}

/**
 * An admin holding exactly these capabilities, through a role minted for them.
 *
 * {@link asAdmin} resolves to the lowest SYSTEM role granting what you ask for,
 * which cannot serve a capability no system role holds — and #560 registers one
 * on purpose, unassigned, so that granting a supervisory power is an act
 * somebody performs rather than one that already happened.
 *
 * This is also the shape a "prove an operator can HOLD it" test must take.
 * Asserting that a string is in a catalog proves nothing: roles grant coarse
 * capabilities, so a permission no capability expands to is a gate nobody can
 * pass — indistinguishable from one that works right up until somebody needs to
 * pass it. Building the role, assigning it, and passing the gate is the only
 * assertion that can tell the two apart.
 */
export async function asAdminWithCapability(
  app: FastifyInstance,
  capabilities: readonly GrantableCapability[],
  overrides: UserOverrides = {},
): Promise<Actor> {
  return mintAdmin(app, capabilities, 40, "admin-minted", overrides);
}

/**
 * The one place a bespoke role is built (#1014).
 *
 * `asAdmin` and `asAdminWithCapability` both mint now, and two functions
 * building the same row independently is how they come to disagree about
 * something nobody is watching — the level, the key shape, the cache bust.
 */
/**
 * A capability as a test may grant it, with or without a scope (#989).
 *
 * `users:manage`, or `users:manage@own`. The fixtures accept the scoped form
 * because the alternative is every test that needs a scope writing its own
 * `roleCapability.create` — which is how a second definition of "what a role
 * grants" gets into the suite and disagrees with `mintAdmin` about the level,
 * the key shape or the cache bust. That is exactly what #1014 consolidated.
 */
export type GrantableCapability = Capability | `${Capability}@own` | `${Capability}@all_orgs`;

async function mintAdmin(
  app: FastifyInstance,
  capabilities: readonly GrantableCapability[],
  level: number,
  emailPrefix: string,
  overrides: UserOverrides,
): Promise<Actor> {
  const role = await mintRole(capabilities, level);
  const user = await prisma.user.create({
    data: {
      email: overrides.email ?? uniqueEmail(emailPrefix),
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      ...overrides,
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return actorFrom(app, user);
}

function mintRole(capabilities: readonly GrantableCapability[], level: number) {
  return prisma.role.create({
    data: {
      key: `minted_${Math.random().toString(36).slice(2)}`,
      name: "Minted",
      level,
      capabilities: {
        create: capabilities.map((raw) => {
          const at = raw.lastIndexOf("@");
          return at === -1
            ? { capability: raw, scope: null }
            : { capability: raw.slice(0, at), scope: raw.slice(at + 1) };
        }),
      },
    },
    select: { id: true },
  });
}

/**
 * An operator whose standing is a MEMBERSHIP in `organization`, granting
 * `capabilities` there, with the headers that act in it (#1110).
 *
 * Every cross-organisation defect wave 9 filed was proved with this shape — a
 * second organisation, an operator acting in the first, a by-id route naming a
 * row in the second — and none of the by-id money routes had ever been tested
 * with it. `asAdmin` alone cannot express it: its operator acts at the root,
 * where every organisation is in reach, so a route that forgot to narrow
 * passes.
 *
 * They hold the role through the membership and nowhere else, as an invitation
 * leaves one. Every account is enrolled in the root by a trigger, so an actor
 * who also held it globally would hold it there too, and a refusal tried at the
 * root would be decided by that grant. `allOrgs` adds the global one, for a
 * test about that reach (`test/integration/operator-in-helper.test.ts`).
 */
export async function asOperatorIn(
  app: FastifyInstance,
  organization: { id: string; key: string },
  capabilities: readonly GrantableCapability[],
  { allOrgs = false }: { allOrgs?: boolean } = {},
): Promise<Actor & { headers: { cookie: string; "x-organization": string } }> {
  const role = await mintRole(capabilities, 40);
  const user = await prisma.user.create({
    data: {
      email: uniqueEmail("operator-in"),
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      memberships: { create: { organizationId: organization.id, roleId: role.id } },
      ...(allOrgs ? { roleAssignments: { create: { roleId: role.id } } } : {}),
    },
  });
  await invalidateUser(user.id);
  const actor = await actorFrom(app, user);
  return { ...actor, headers: { cookie: actor.cookie, "x-organization": organization.key } };
}

/** Every capability in the system — for a test that needs to enumerate them. */
export const ALL_CAPABILITIES: readonly Capability[] = CAPABILITIES;
