import { capabilityLabel } from "./capability-labels.js";
import { roleDescriptionLabel, roleLabel } from "./role-label.js";
import { claimed } from "../../database/record-version.js";
import { refusingStale, versionRead } from "../../utils/stale-write.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { captureChanges } from "../history/capture.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { isDeveloperCapability, type Capability } from "./capabilities.js";
import type { GrantScope } from "./actions.js";
import {
  capabilityOwners,
  composedCapabilities,
  isComposedCapability,
  isKeptCapability,
} from "./capability-registry.js";
import {
  invalidateRole,
  invalidateUser,
  parseScopedCapability,
  resolveCapabilities,
} from "./capability-resolver.js";
import { roleListContract } from "../../models/admin/role.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { actorFromUser } from "../actor/actor.js";
import { isExpired } from "./grant-expiry.js";
import {
  assertFloorSurvives,
  administratorFloorTransaction,
  lockAdministratorFloor,
  countFloorHolders,
  assertMayChangeGrants,
  assertMayGrant,
  assertNotSystemRole,
  assertOutranks,
  resolveActorAuthority,
} from "./guards.js";
import {
  assertOrganizationsKeepAnAdmin,
  lockOrganizationsOfRole,
  ORGANIZATION_ADMIN_CAPABILITY,
} from "../organization/last-administrator.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Roles, grants and assignment as an admin surface (M33 T33.1c).
 *
 * **This module is the only place role data is written.** Every write busts the
 * capability cache for exactly the users whose answer changed, and a cache that
 * is busted from six different call sites is a cache that will one day be
 * busted from five. `test/endpoint/_meta/role-writes.test.ts` enforces it.
 *
 * Every write takes an **actor**, because the grant path is the attack surface:
 * without the four guards in `guards.ts`, "edit roles" silently means "become a
 * developer". They are applied here rather than in the routes so a service
 * caller — a script, another service — is guarded too.
 */

export interface RoleBody {
  /** The version the change is based on (#95). */
  version?: string;
  key?: string;
  name?: string;
  description?: string | null;
  level?: number;
  sortOrder?: number;
  capabilities?: string[];
}

export interface RoleView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  label: string;
  labelKey: string | null;
  localizedDescription: string | null;
  level: number;
  isSystem: boolean;
  sortOrder: number;
  capabilities: string[];
  userCount: number;
  version: string;
}

const ROLE_SELECT = {
  updatedAt: true,
  id: true,
  key: true,
  name: true,
  description: true,
  level: true,
  isSystem: true,
  sortOrder: true,
  capabilities: { select: { capability: true, scope: true } },
  _count: { select: { assignments: true } },
} satisfies Prisma.RoleSelect;

type RoleRow = Prisma.RoleGetPayload<{ select: typeof ROLE_SELECT }>;

function toView(row: RoleRow): RoleView {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    ...roleLabel(row),
    localizedDescription: roleDescriptionLabel(row),
    level: row.level,
    isSystem: row.isSystem,
    sortOrder: row.sortOrder,
    // Read back in the SAME form a PUT accepts (#989): `users:manage@own`, not
    // a bare name beside a scope field the client would have to re-join. A panel
    // that round-trips this array must not silently drop the scope.
    //
    // A disabled module's grant is kept and not listed (M72 T72.5): the role
    // editor offers only what this instance has, so a PUT of what it read
    // back must not be refused for one, and `setRoleCapabilities` keeps it.
    capabilities: row.capabilities
      .filter((c) => !isKeptCapability(c.capability))
      .map((c) => (c.scope ? `${c.capability}@${c.scope}` : c.capability))
      .sort(),
    userCount: row._count.assignments,
    version: row.updatedAt.toISOString(),
  };
}

/**
 * Refuse an unknown capability by naming it.
 *
 * The schema already rejects one, so reaching this means a caller bypassed the
 * route — a service call, a script. Deny-by-default belongs at both layers:
 * an unrecognised permission is never a permission.
 */
function assertKnownCapabilities(capabilities: readonly string[]): void {
  const unknown = capabilities.filter((c) => {
    const { capability, scope } = parseScopedCapability(c);
    // A suffix this build does not know must be REFUSED here rather than
    // parsed away (#989). `parseScopedCapability` resolves an unrecognised one
    // to "unscoped", which is the right reading for a value already in the
    // database and the wrong one for a value somebody is writing now: it would
    // answer 200 and silently store a grant wider on the record axis than the
    // one they asked for.
    if (c.includes("@") && scope === null) return true;
    // What this instance has (M72 T72.5): a capability of a module that is not
    // enabled here is refused like one that does not exist.
    return !isComposedCapability(capability);
  });
  if (unknown.length === 0) return;
  // The field map carries a catalog KEY, not an English sentence — the handler
  // localizes any value that resolves to one (M27 T27.4). The offenders are
  // named through the message's params instead.
  const offenders = unknown.join(", ");
  throw new ValidationError(
    { capabilities: "role.unknown_capability" },
    { messageKey: "role.unknown_capability", params: { capabilities: offenders } },
  );
}

/**
 * The capability names in a grant list, scopes stripped (#989).
 *
 * `assertMayGrant` and the administrator floor ask what a role may DO; the
 * scope says how far it reaches and is not part of that question. Handing them
 * `users:manage@own` would make an authority check miss a grant it exists to
 * catch.
 */
function bareCapabilities(capabilities: readonly string[]): Capability[] {
  return capabilities.map((c) => parseScopedCapability(c).capability as Capability);
}

/**
 * Refuse a body that names one capability twice.
 *
 * The primary key is `(roleId, capability)`, so `users:manage` beside
 * `users:manage@own` is not a richer grant — it is two rows that cannot both
 * exist and an unanswered question about which the operator meant. Refused by
 * name rather than resolved by `widestScope`: that function reconciles what two
 * separate ROLES happen to grant, which nobody wrote on purpose; this is one
 * body, written on purpose, and guessing at it would be the wrong kind of help.
 */
function assertNoDuplicateCapabilities(capabilities: readonly string[]): void {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const raw of capabilities) {
    const { capability } = parseScopedCapability(raw);
    if (seen.has(capability)) twice.add(capability);
    seen.add(capability);
  }
  if (twice.size === 0) return;
  throw new ValidationError(
    { capabilities: "role.capability_granted_twice" },
    {
      messageKey: "role.capability_granted_twice",
      params: { capabilities: [...twice].join(", ") },
    },
  );
}

export async function listRolesForAdmin(query: ListQueryInput) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = roleListContract.resolve(query, dateContext);
  const [rows, total] = await Promise.all([
    prisma.role.findMany({
      where,
      select: ROLE_SELECT,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.role.count({ where }),
  ]);
  return { roles: rows.map(toView), ...pageMeta(total, page) };
}

export interface CapabilityCatalogueEntry {
  key: string;
  /** Its name in the reader's language, or the key where its unit names none (#20 D14). */
  label: string;
  labelKey: string | null;
  owner: string;
  grantedTo: string[];
  developerOnly: boolean;
}

/**
 * The role editor's catalogue (M72 T72.5): every capability this instance has,
 * by key, with the unit that declares it. A disabled module's are not listed,
 * and a grant of one a role already holds is kept (`setRoleCapabilities`).
 */
export function listGrantableCapabilities(locale = "en"): {
  capabilities: CapabilityCatalogueEntry[];
} {
  const owners = capabilityOwners();
  return {
    capabilities: composedCapabilities()
      .map((declaration) => ({
        key: declaration.key,
        ...capabilityLabel(declaration.key, owners.get(declaration.key) ?? "kernel", locale),
        owner: owners.get(declaration.key) ?? "kernel",
        grantedTo: [...declaration.grantedTo],
        developerOnly: isDeveloperCapability(declaration.key),
      }))
      .sort((a, b) => a.key.localeCompare(b.key)),
  };
}

export async function getRoleForAdmin(id: string): Promise<{ role: RoleView }> {
  const row = await prisma.role.findUnique({ where: { id }, select: ROLE_SELECT });
  if (!row) throw new NotFoundError({ messageKey: "role.not_found" });
  return { role: toView(row) };
}

export async function createRoleForAdmin(
  body: RoleBody,
  actorId: string,
): Promise<{ role: RoleView }> {
  const key = body.key!;
  const capabilities = body.capabilities ?? [];
  assertKnownCapabilities(capabilities);
  assertNoDuplicateCapabilities(capabilities);

  const actor = await resolveActorAuthority(actorId);
  // A new role adds every grant it carries, scope included (F-304).
  assertMayChangeGrants(
    actor,
    new Map(),
    capabilities.map((raw) => parseScopedCapability(raw)),
  );
  // The level a role is CREATED at is the same escalation wearing a different
  // verb: without this an actor mints a role above themselves and takes it.
  assertOutranks(actor, body.level ?? 0, key);

  if (await prisma.role.findUnique({ where: { key }, select: { id: true } })) {
    throw new ConflictError({ messageKey: "role.key_already_exists", params: { key } });
  }

  const created = await prisma.role.create({
    data: {
      key,
      name: body.name!,
      description: body.description ?? null,
      level: body.level ?? 0,
      sortOrder: body.sortOrder ?? 0,
      isSystem: false,
      capabilities: { create: capabilities.map((raw) => parseScopedCapability(raw)) },
    },
    select: ROLE_SELECT,
  });
  return { role: toView(created) };
}

/** Take the role at the version the caller read, or find it moved (#95). */
function claimRole(tx: Prisma.TransactionClient, id: string, expected: Date): Promise<void> {
  return claimed(
    tx.role.updateMany({
      where: { id, updatedAt: expected },
      data: { updatedAt: new Date() },
    }),
  );
}

/**
 * Refuse an edit of what the reference data converges (F-303): a system role's
 * `grants`, `level` and `sortOrder` are written back by the next sync, so an
 * answer of 200 would have been a change that lasts until the next deploy.
 * Name and description are the operator's once written, and are not here.
 */
function assertEditSurvivesSync(fields: readonly string[]): void {
  if (fields.length === 0) return;
  throw new ConflictError({
    messageKey: "role.system_role_edit_would_be_undone",
    params: { fields: fields.join(", ") },
  });
}

export async function updateRoleForAdmin(
  id: string,
  body: RoleBody,
  actorId: string,
): Promise<{ role: RoleView }> {
  const existing = await prisma.role.findUnique({
    where: { id },
    select: { id: true, key: true, level: true, sortOrder: true, isSystem: true },
  });
  if (!existing) throw new NotFoundError({ messageKey: "role.not_found" });

  const actor = await resolveActorAuthority(actorId);
  assertOutranks(actor, existing.level, existing.key);
  if (existing.isSystem) {
    const undone = [
      ...(body.level !== undefined && body.level !== existing.level ? ["level"] : []),
      ...(body.sortOrder !== undefined && body.sortOrder !== existing.sortOrder
        ? ["sortOrder"]
        : []),
    ];
    assertEditSurvivesSync(undone);
  }
  // Promoting a role above the actor would hand them a ladder.
  if (body.level !== undefined) assertOutranks(actor, body.level, existing.key);
  // The route schema has no `key`, so reaching this means a service caller —
  // refused here too, because a key is the address code and seeds resolve.
  if (body.key !== undefined && body.key !== existing.key) {
    assertNotSystemRole(true, "rekey");
  }

  const expected = versionRead(body.version);
  const updated = await refusingStale(
    prisma.$transaction(async (tx) => {
      if (expected) await claimRole(tx, id, expected);
      return tx.role.update({
        where: { id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.level !== undefined ? { level: body.level } : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        },
        select: ROLE_SELECT,
      });
    }),
  );
  // `level` is part of the answer to "may A act on B", so an edit can change
  // what a holder may do even when no grant moved.
  await invalidateRole(id);
  return { role: toView(updated) };
}

/** Replace a role's grants wholesale — a PUT, so the body is the new truth. */
export async function setRoleCapabilities(
  id: string,
  capabilities: readonly string[],
  actorId: string,
  version?: string,
): Promise<{ role: RoleView; before: string[]; after: string[] }> {
  const existing = await prisma.role.findUnique({
    where: { id },
    select: {
      id: true,
      key: true,
      level: true,
      isSystem: true,
      capabilities: { select: { capability: true, scope: true } },
    },
  });
  if (!existing) throw new NotFoundError({ messageKey: "role.not_found" });
  assertKnownCapabilities(capabilities);
  assertNoDuplicateCapabilities(capabilities);

  const actor = await resolveActorAuthority(actorId);
  assertOutranks(actor, existing.level, existing.key);
  // Only what the change ADDS is judged against what the operator holds: a
  // grant the role already has and keeps is not theirs to have (F-304).
  assertMayChangeGrants(
    actor,
    new Map(
      existing.capabilities.map((c) => [c.capability, (c.scope as GrantScope | null) ?? null]),
    ),
    capabilities.map((raw) => parseScopedCapability(raw)),
  );

  // As the view reads them, so the audit's before and after name one list.
  const before = existing.capabilities
    .filter((c) => !isKeptCapability(c.capability))
    .map((c) => (c.scope ? `${c.capability}@${c.scope}` : c.capability))
    .sort();
  // A system role's grants are its spec's, written back by the next sync of the
  // reference data (F-303): a set other than the one it has would be undone.
  if (existing.isSystem && [...new Set(capabilities)].sort().join("\n") !== before.join("\n")) {
    assertEditSurvivesSync(["grants"]);
  }
  const wanted = [...new Set(capabilities)].map((raw) => parseScopedCapability(raw));
  // Keyed by the BARE name, because that is the primary key: a row whose only
  // change is its scope must be replaced, not left standing beside itself.
  //
  // A disabled module's grant is not in the body, because nothing listed it,
  // and it is not the caller's to drop (M72 T72.5): it stands, untouched, and
  // is back in force when its module is.
  const kept = existing.capabilities
    .map((c) => c.capability)
    .filter((capability) => isKeptCapability(capability));
  const wantedNames = [...wanted.map((w) => w.capability), ...kept];
  const expected = versionRead(version);
  await refusingStale(
    administratorFloorTransaction(async (tx) => {
      // #1078. The lock first, then the before-count INSIDE the transaction it
      // belongs to. Counted outside, `holdersBefore` is a number about a moment
      // that has already passed, and `assertFloorSurvives` compares it against a
      // count that cannot see another transaction's uncommitted removal — so two
      // callers revoking the last two grants each saw the other's holder still
      // standing and both committed.
      await lockAdministratorFloor(tx);
      // #301: taking `memberships:manage` out of a role takes it from everybody
      // who administers an organisation through it.
      const administered = wantedNames.includes(ORGANIZATION_ADMIN_CAPABILITY)
        ? []
        : await lockOrganizationsOfRole(tx, id);
      // After the floor's lock, which every writer of grants takes first. The
      // grants are rows of their own, so the role's version is moved by hand:
      // whoever read the old grants must find that it did (#95).
      if (expected) await claimRole(tx, id, expected);
      else await tx.role.update({ where: { id }, data: { updatedAt: new Date() } });
      const holdersBefore = await countFloorHolders(tx);
      const removed = await tx.roleCapability.findMany({
        where: { roleId: id, capability: { notIn: wantedNames } },
      });
      const held = new Map(
        (await tx.roleCapability.findMany({ where: { roleId: id } })).map((row) => [
          row.capability,
          row.scope,
        ]),
      );
      await tx.roleCapability.deleteMany({
        where: { roleId: id, capability: { notIn: wantedNames } },
      });
      // 🔴 `createMany` with `skipDuplicates` cannot change an EXISTING row's
      // scope (#989), and the primary key is the capability alone — so a grant
      // moving from unscoped to `@own` would be skipped as a duplicate and the
      // wider grant would stand. The rows whose scope actually moves are updated
      // by name; the rest are created.
      const changed = wanted.filter(
        (w) => held.has(w.capability) && held.get(w.capability) !== w.scope,
      );
      for (const row of changed) {
        await tx.roleCapability.update({
          where: { roleId_capability: { roleId: id, capability: row.capability } },
          data: { scope: row.scope },
        });
      }
      await tx.roleCapability.createMany({
        data: wanted.map((row) => ({ roleId: id, ...row })),
        skipDuplicates: true,
      });
      // The other half of the grant path (M37 T37.1b). A scope change is a grant
      // change and is captured as one: `before` carries the old scope.
      await captureChanges(tx, "role_capability", [
        ...removed.map((row) => ({ before: { ...row }, after: null })),
        ...changed.map((row) => ({
          before: {
            roleId: id,
            capability: row.capability,
            scope: held.get(row.capability) ?? null,
          },
          after: { roleId: id, capability: row.capability, scope: row.scope },
        })),
        ...wanted
          .filter((row) => !held.has(row.capability))
          .map((row) => ({ before: null, after: { roleId: id, ...row } })),
      ]);
      // Checked after the write, inside the transaction: a simulation would have
      // to model every way the last holder can vanish and would one day miss one.
      await assertFloorSurvives(tx, holdersBefore);
      await assertOrganizationsKeepAnAdmin(tx, administered);
    }),
  );
  await invalidateRole(id);

  const { role } = await getRoleForAdmin(id);
  return { role, before, after: role.capabilities };
}

/**
 * How many grants of a role a deletion would take away: the direct
 * assignments, the memberships, and the invitations still open (F-302, #260).
 * An invitation is a grant with a delay on it: its foreign key is SET NULL, so
 * whoever accepts it after the deletion would come in with no role. One that
 * was accepted, revoked or has expired gives nobody anything.
 */
async function countRoleHolders(
  client: Prisma.TransactionClient,
  roleId: string,
  now: Date,
): Promise<number> {
  const [assignments, memberships, invitations] = await Promise.all([
    client.roleAssignment.count({ where: { roleId } }),
    client.membership.count({ where: { roleId } }),
    client.organizationInvitation.count({ where: openInvitationOf(roleId, now) }),
  ]);
  return assignments + memberships + invitations;
}

const openInvitationOf = (roleId: string, now: Date) => ({
  roleId,
  acceptedAt: null,
  revokedAt: null,
  expiresAt: { gt: now },
});

const stillAssigned = (count: number) =>
  new ConflictError({
    messageKey: "role.still_assigned",
    params: { count: String(count) },
    details: { count },
  });

/**
 * Delete a role.
 *
 * Refused while anyone holds it or is invited to it, because the alternative —
 * cascading the assignments away — silently removes people's access. `reassignTo` is the
 * documented way to say where they go instead, so the destructive path is a
 * sentence the caller wrote rather than a default they inherited.
 */
export async function deleteRoleForAdmin(
  id: string,
  reassignTo: string | undefined,
  actorId: string,
): Promise<void> {
  const role = await prisma.role.findUnique({
    where: { id },
    select: {
      id: true,
      key: true,
      level: true,
      isSystem: true,
    },
  });
  if (!role) throw new NotFoundError({ messageKey: "role.not_found" });

  assertNotSystemRole(role.isSystem, "delete");
  const actor = await resolveActorAuthority(actorId);
  assertOutranks(actor, role.level, role.key);

  // A membership is a way of holding the role too (F-302): deleting it would
  // null the role of everybody who holds it inside an organisation, which is
  // the silent loss of access this refusal exists to prevent. So is an open
  // invitation, which loses it before anybody has it.
  const now = new Date();
  const holders = await countRoleHolders(prisma, id, now);
  if (holders > 0 && !reassignTo) throw stillAssigned(holders);

  const affected = await prisma.roleAssignment.findMany({
    where: { roleId: id },
    select: { userId: true, expiresAt: true },
  });

  const affectedMembers = await prisma.membership.findMany({
    where: { roleId: id },
    select: { userId: true },
  });

  let moveTo: string | null = null;
  if (holders > 0 && reassignTo) {
    const target = await prisma.role.findUnique({
      where: { id: reassignTo },
      // `level` and `key` are read because the guard below needs them (#965).
      // `select: { id: true }` proved the row existed and read nothing an
      // authorisation could be decided from, which is exactly how the
      // reassignment became an escalation: the role being DELETED was checked
      // against the actor's rank and the role people were moved ONTO was not.
      select: {
        id: true,
        key: true,
        level: true,
        capabilities: { select: { capability: true } },
      },
    });
    if (!target) throw new NotFoundError({ messageKey: "role.reassignment_target_not_found" });
    if (target.id === id) {
      throw new ConflictError({ messageKey: "role.cannot_reassign_to_itself" });
    }
    // Deliberately AFTER the 404 and the self-reassignment conflict. An actor
    // who may not act on the target must not be able to tell "it outranks me"
    // from "it does not exist" — the refusal order is the disclosure.
    //
    // Reassigning IS assigning. `PUT /admin/users/:id/roles` has run this guard
    // since T33.1d; reaching the same write through a deletion's query string
    // reached it without one.
    assertOutranks(actor, target.level, target.key);
    // F-026: and the actor must hold what the target role carries.
    assertMayGrant(
      actor,
      target.capabilities.map((c) => c.capability),
    );
    moveTo = target.id;
  }

  // Bust BEFORE the row goes: afterwards no assignment remains to say whose
  // answer changed.
  await invalidateRole(id);
  await administratorFloorTransaction(async (tx) => {
    // #1078. The lock first, then the before-count INSIDE the transaction it
    // belongs to. Counted outside, `holdersBefore` is a number about a moment
    // that has already passed, and `assertFloorSurvives` compares it against a
    // count that cannot see another transaction's uncommitted removal — so two
    // callers revoking the last two grants each saw the other's holder still
    // standing and both committed.
    await lockAdministratorFloor(tx);
    // The invitations before the role, the order an acceptance takes them in
    // (it claims its invitation, then writes a membership that names the role),
    // so the two wait for each other and never deadlock.
    await tx.$queryRaw`
      SELECT 1 FROM "organization_invitations"
       WHERE "role_id" = ${id} AND "accepted_at" IS NULL AND "revoked_at" IS NULL
       ORDER BY "id" FOR UPDATE
    `;
    // #301: where the role they are moved to does not administer, the
    // organisations its holders administer may be left with nobody.
    const administered = await lockOrganizationsOfRole(tx, id);
    // The role's row is locked now, so nothing can start naming it. Whoever did
    // since the first count is counted here, and not stripped by the deletion.
    if (!moveTo) {
      const since = await countRoleHolders(tx, id, now);
      if (since > 0) throw stillAssigned(since);
    }
    const holdersBefore = await countFloorHolders(tx);
    if (moveTo) {
      // F-033: the move is in the floor's transaction, so it and the deletion
      // stand or fall together and the floor is counted after both. A grant
      // keeps its end date: a contractor's week-long grant must not come out of
      // a reassignment permanent, and a lapsed one is not moved at all, because
      // it was not access anybody had.
      const live = affected.filter((g) => g.expiresAt === null || g.expiresAt > now);
      await tx.roleAssignment.createMany({
        data: live.map((a) => ({ userId: a.userId, roleId: moveTo, expiresAt: a.expiresAt })),
        skipDuplicates: true,
      });
      // Reassignment moves the people, so it has to move the entry restrictions
      // too (M33 T33.3b) — otherwise the very operators who were just reassigned
      // lose the entries the old role could see, which is the opposite of what
      // reassigning meant. `DISTINCT` handles a row that already listed both.
      await tx.membership.updateMany({ where: { roleId: id }, data: { roleId: moveTo } });
      // An invitation carries its role to the day it is accepted (#260).
      await tx.organizationInvitation.updateMany({
        where: openInvitationOf(id, now),
        data: { roleId: moveTo },
      });
      await tx.$executeRaw`
        UPDATE entries
           SET visible_to_role_ids = (
             SELECT array_agg(DISTINCT role_id)
               FROM unnest(array_replace(visible_to_role_ids, ${id}, ${moveTo})) AS role_id
           )
         WHERE ${id} = ANY(visible_to_role_ids)
      `;
    }
    await tx.role.delete({ where: { id } });
    await assertFloorSurvives(tx, holdersBefore);
    await assertOrganizationsKeepAnAdmin(tx, administered);
  });
  for (const a of affected) await invalidateUser(a.userId);
  for (const m of affectedMembers) await invalidateUser(m.userId);
}

/**
 * Every id must name a real role, or a `ValidationError` naming the missing
 * ones (M33 T33.3b).
 *
 * There is no foreign key behind `Entry.visibleToRoleIds` — Postgres cannot
 * reference from an array — so a typo would otherwise persist as a restriction
 * nobody can satisfy, hiding the entry from everyone but the install tier. The
 * check at write time is what keeps that from being a silent outcome.
 */
export async function assertRolesExist(roleIds: readonly string[]): Promise<void> {
  const wanted = [...new Set(roleIds)];
  if (wanted.length === 0) return;
  const found = await prisma.role.findMany({
    where: { id: { in: wanted } },
    select: { id: true },
  });
  if (found.length === wanted.length) return;
  const missing = wanted.filter((id) => !found.some((r) => r.id === id)).join(", ");
  throw new ValidationError(
    { visibleToRoleIds: "role.unknown_role" },
    { messageKey: "role.unknown_role", params: { roles: missing } },
  );
}

/** Replace a user's roles wholesale. */
export async function setUserRoles(userId: string, roleIds: readonly string[], actorId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      deletedAt: true,
      roleAssignments: {
        select: { roleId: true, role: { select: { key: true, level: true } } },
      },
    },
  });
  // F-027: an erased account is given no roles, and is told of as one that never was.
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });

  const wanted = [...new Set(roleIds)];
  const found = await prisma.role.findMany({
    where: { id: { in: wanted } },
    select: {
      id: true,
      key: true,
      name: true,
      level: true,
      capabilities: { select: { capability: true } },
    },
  });
  if (found.length !== wanted.length) {
    const missing = wanted.filter((id) => !found.some((r) => r.id === id)).join(", ");
    throw new ValidationError(
      { roleIds: "role.unknown_role" },
      { messageKey: "role.unknown_role", params: { roles: missing } },
    );
  }

  const actor = await resolveActorAuthority(actorId);
  // Both directions are guarded. Granting a role above the actor is the obvious
  // escalation; STRIPPING one is the quiet one — a level-40 operator must not be
  // able to remove a super-admin's role and then be the most powerful account
  // left standing.
  for (const role of found) assertOutranks(actor, role.level, role.key);
  // F-026: rank is not reach. A role ranked below the actor may still carry a
  // capability the actor lacks, and handing it out is granting it. Only the
  // roles newly given are asked: keeping a grant somebody already has gives
  // nothing.
  const alreadyHeld = new Set(user.roleAssignments.map((a) => a.roleId));
  for (const role of found) {
    if (alreadyHeld.has(role.id)) continue;
    assertMayGrant(
      actor,
      role.capabilities.map((c) => c.capability),
    );
  }
  const removed = user.roleAssignments
    .map((a) => a.role)
    .filter((role) => !wanted.some((id) => found.some((f) => f.id === id && f.key === role.key)));
  for (const role of removed) assertOutranks(actor, role.level, role.key);

  await administratorFloorTransaction(async (tx) => {
    // #1078. The lock first, then the before-count INSIDE the transaction it
    // belongs to. Counted outside, `holdersBefore` is a number about a moment
    // that has already passed, and `assertFloorSurvives` compares it against a
    // count that cannot see another transaction's uncommitted removal — so two
    // callers revoking the last two grants each saw the other's holder still
    // standing and both committed.
    await lockAdministratorFloor(tx);
    const holdersBefore = await countFloorHolders(tx);
    // The grants this replaces, read inside the transaction so the history
    // records what was actually taken away rather than what was there a moment
    // ago (M37 T37.1b). "When did this account become an administrator" has to
    // be answerable from rows: the grant path is the attack surface of the
    // whole authorisation model.
    const removed = await tx.roleAssignment.findMany({
      where: { userId, roleId: { notIn: wanted } },
    });
    const existing = await tx.roleAssignment.findMany({ where: { userId } });
    const held = new Set(existing.map((row) => row.roleId));

    await tx.roleAssignment.deleteMany({ where: { userId, roleId: { notIn: wanted } } });
    // `skipDuplicates` leaves an existing row alone, which is what preserves an
    // expiry already set on it (#150): replacing the set is not the act that
    // changes a grant's window, and silently clearing one here would be a
    // permanent grant handed out by a call that never mentioned time.
    await tx.roleAssignment.createMany({
      data: wanted.map((roleId) => ({ userId, roleId })),
      skipDuplicates: true,
    });
    await captureChanges(tx, "role_assignment", [
      ...removed.map((row) => ({ before: { ...row }, after: null })),
      // `skipDuplicates` leaves a held role alone, so only the genuinely new
      // ones are a grant — recording the rest would report a change that the
      // write did not make.
      ...wanted
        .filter((roleId) => !held.has(roleId))
        .map((roleId) => ({ before: null, after: { userId, roleId } })),
    ]);
    await assertFloorSurvives(tx, holdersBefore);
  });
  await invalidateUser(userId);

  return readUserRoles(userId);
}

/**
 * Put an end date on one grant, or take it off (#150).
 *
 * Its own act, and its own endpoint, rather than a field on the wholesale
 * replace. Bounding a grant is what an operator does for a contractor, and it
 * wants to be visible in the audit log as that rather than as a side effect of
 * "set this person's roles". It also keeps `PUT /users/:id/roles` meaning
 * exactly what it meant.
 *
 * Guarded like every other change to a grant: an actor may only act on a role
 * ranked below their own, and the lock-out floor is re-counted afterwards.
 * That second guard is what refuses the subtle case — putting an end date on
 * the last `instance:manage` holder is a scheduled lock-out, and
 * `countFloorHolders` counts only unbounded grants, so the existing guard
 * catches it at the moment it is scheduled.
 */
export async function setRoleAssignmentExpiry(
  userId: string,
  roleId: string,
  expiresAt: Date | null,
  actorId: string,
) {
  const assignment = await prisma.roleAssignment.findUnique({
    where: { userId_roleId: { userId, roleId } },
    select: {
      expiresAt: true,
      role: {
        select: { key: true, level: true, capabilities: { select: { capability: true } } },
      },
    },
  });
  if (!assignment) throw new NotFoundError({ messageKey: "role.assignment_not_found" });

  const actor = await resolveActorAuthority(actorId);
  assertOutranks(actor, assignment.role.level, assignment.role.key);
  // Moving the end date later, or off, hands out more time of what the role
  // carries, which is handing it out (F-026): the actor needs it, as
  // `setUserRoles` asks. Bringing the date nearer gives nothing and asks
  // nothing more.
  const extends_ =
    assignment.expiresAt !== null && (expiresAt === null || expiresAt > assignment.expiresAt);
  if (extends_) {
    assertMayGrant(
      actor,
      bareCapabilities(assignment.role.capabilities.map((row) => row.capability)),
    );
  }

  await administratorFloorTransaction(async (tx) => {
    // #1078. The lock first, then the before-count INSIDE the transaction it
    // belongs to. Counted outside, `holdersBefore` is a number about a moment
    // that has already passed, and `assertFloorSurvives` compares it against a
    // count that cannot see another transaction's uncommitted removal — so two
    // callers revoking the last two grants each saw the other's holder still
    // standing and both committed.
    await lockAdministratorFloor(tx);
    const holdersBefore = await countFloorHolders(tx);
    // The before-state, read inside the transaction the write happens in (#756).
    // `assignment` above was read outside it and is the shape the guards needed,
    // not the row this write replaces.
    const before = await tx.roleAssignment.findUnique({
      where: { userId_roleId: { userId, roleId } },
    });
    const after = await tx.roleAssignment.update({
      where: { userId_roleId: { userId, roleId } },
      data: { expiresAt },
    });
    // `expiresAt` is tracked with its values, and it is the whole of a grant's
    // window: extending one is a privilege change that left no trace, in a file
    // that already captures the grant being given and taken away. An expiry
    // pushed out is the quietest way to keep a capability somebody was meant to
    // lose.
    await captureChanges(tx, "role_assignment", [{ before, after }]);
    await assertFloorSurvives(tx, holdersBefore);
  });
  await invalidateUser(userId);

  return readUserRoles(userId);
}

/** The roles a user holds, with each grant's window. One shape, one query. */
async function readUserRoles(userId: string) {
  const assignments = await prisma.roleAssignment.findMany({
    // Expired rows INCLUDED on purpose: this is the administration surface, and
    // a panel that cannot show "expired last Tuesday" leaves an operator staring
    // at a person who has quietly lost access for no visible reason.
    where: { userId },
    select: {
      expiresAt: true,
      role: { select: { id: true, key: true, name: true, level: true } },
    },
  });
  return {
    userId,
    roles: assignments
      .map((a) => ({
        ...a.role,
        ...roleLabel(a.role),
        expiresAt: a.expiresAt,
        expired: isExpired(a.expiresAt),
      }))
      .sort((a, b) => b.level - a.level),
    capabilities: (await resolveCapabilities(userId)).sort(),
  };
}

export async function getUserRoles(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, firstName: true, lastName: true, email: true, deletedAt: true },
  });
  // F-027: an erased account has no roles to read; it answers as one that never was.
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });
  return { ...(await readUserRoles(userId)), user: actorFromUser(user) };
}
