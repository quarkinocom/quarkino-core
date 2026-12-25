import {
  defineReferenceData,
  type ReferenceFields,
  type ReferenceStore,
  type ReferenceTx,
} from "../../data/reference/define.js";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { captureChanges } from "../history/capture.js";
import { invalidateRole } from "./capability-resolver.js";
import { capabilityGrantsFor } from "./capability-registry.js";
import { SYSTEM_ROLES } from "./system-roles.js";
import { seedLocale, seedText } from "../../data/reference/seed-text.js";

/**
 * The five system roles and their grants, as the kernel's reference data (M71
 * T71.3).
 *
 * What converges is what the guards rely on: the level, the order, the
 * `isSystem` flag (a role that lost it would become deletable) and the grants,
 * which come from the role spec in `system-roles.ts` and nowhere else. The
 * name and the description are the operator's to change once written.
 *
 * A custom role is never touched: only the five keys below are rows here.
 *
 * Since M72 T72.5 a role's grants are its spec's and every grant a composed
 * module's capabilities make to it, so a capability a module brings reaches
 * the roles it names on the next sync, with no migration. The spec names the
 * core's capabilities whether or not their module runs here, so a disabled
 * module's grants stay where they are: kept, as its other data is (T72.3).
 */

const roleStore: ReferenceStore = {
  async read(tx, keys) {
    const roles = await tx.role.findMany({
      where: { key: { in: [...keys] } },
      select: {
        key: true,
        level: true,
        sortOrder: true,
        isSystem: true,
        name: true,
        description: true,
        capabilities: { select: { capability: true } },
      },
    });
    return new Map<string, ReferenceFields>(
      roles.map((role) => [
        role.key,
        {
          level: role.level,
          sortOrder: role.sortOrder,
          isSystem: role.isSystem,
          grants: role.capabilities.map((grant) => grant.capability).sort(),
          name: role.name,
          description: role.description,
        },
      ]),
    );
  },
  async create(tx, row) {
    const { grants, ...fields } = row.fields as unknown as RoleFields;
    const spec = SYSTEM_ROLES.find((role) => role.key === row.key);
    const role = await tx.role.create({
      data: { ...(spec ? { id: spec.id } : {}), key: row.key, ...fields },
    });
    await tx.roleCapability.createMany({
      data: grants.map((capability) => ({ roleId: role.id, capability })),
    });
    await captureChanges(
      tx,
      "role_capability",
      grants.map((capability) => ({
        before: null,
        after: { roleId: role.id, capability, scope: null },
      })),
    );
  },
  async update(tx, key, fields) {
    const { grants, ...columns } = fields as unknown as Partial<RoleFields>;
    const role = await tx.role.update({ where: { key }, data: columns, select: { id: true } });
    if (grants) await reconcileGrants(tx, role.id, grants);
  },
  // The capability cache holds each user's answer. A role whose grants or rank
  // changed has holders whose cached answer is now wrong, in the direction
  // that matters most: a grant removed here would go on being honoured until
  // the entry expired (the stale positive `role-writes.test.ts` exists for). A
  // role just created has no holders yet, so nothing is cached for it.
  afterCommit: (client, { updated }) => bustChangedRoles(client, updated),
};

/** Drop the cached capabilities of every holder of these roles, by key. */
async function bustChangedRoles(client: PrismaClient, keys: readonly string[]): Promise<void> {
  const roles = await client.role.findMany({
    where: { key: { in: [...keys] } },
    select: { id: true },
  });
  for (const role of roles) await invalidateRole(role.id);
}

interface RoleFields {
  level: number;
  sortOrder: number;
  isSystem: boolean;
  grants: string[];
  name: string;
  description: string | null;
}

/**
 * Make a role's grants exactly `wanted`: drop the stale ones, add the missing
 * ones, and record both in the history as the admin's grant path does, so a
 * grant that disappeared has an answer to who removed it: the sync.
 */
async function reconcileGrants(tx: ReferenceTx, roleId: string, wanted: readonly string[]) {
  const held = await tx.roleCapability.findMany({
    where: { roleId },
    select: { capability: true, scope: true },
  });
  const heldSet = new Set(held.map((grant) => grant.capability));
  const wantedSet = new Set(wanted);
  const stale = held.filter((grant) => !wantedSet.has(grant.capability));
  if (stale.length > 0) {
    await tx.roleCapability.deleteMany({
      where: { roleId, capability: { in: stale.map((grant) => grant.capability) } },
    });
  }
  const missing = wanted.filter((capability) => !heldSet.has(capability));
  if (missing.length > 0) {
    await tx.roleCapability.createMany({
      data: missing.map((capability) => ({ roleId, capability })),
    });
  }
  await captureChanges(tx, "role_capability", [
    ...stale.map((grant) => ({ before: { roleId, ...grant }, after: null })),
    ...missing.map((capability) => ({
      before: null,
      after: { roleId, capability, scope: null },
    })),
  ]);
}

export const systemRoles = defineReferenceData({
  key: "authz.system-roles",
  owner: "kernel",
  description:
    "The five system roles, and exactly the grants their specs and the enabled modules name.",
  since: "1.0.0",
  converge: ["level", "sortOrder", "isSystem", "grants"],
  default: ["name", "description"],
  rows: async (context, tx) => {
    const locale = await seedLocale(context, tx);
    return SYSTEM_ROLES.map((spec) => ({
      key: spec.key,
      fields: {
        level: spec.level,
        sortOrder: spec.sortOrder,
        isSystem: true,
        grants: [...new Set([...spec.capabilities, ...capabilityGrantsFor(spec.key)])].sort(),
        // In the instance's language (#221), the role's spec the English.
        name: seedText(`role.seed.${spec.key}.name`, locale, spec.name),
        description: seedText(`role.seed.${spec.key}.description`, locale, spec.description),
      },
    }));
  },
  store: roleStore,
});
