import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import type { OrganizationStatus } from "../../generated/prisma/enums.js";
import { organizationListContract } from "../../models/admin/organization.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation, isUniqueViolationOn } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";
import { bustStorefrontKeysOf } from "./storefront-key.service.js";
import { organizationDeleteSteps } from "./delete-steps.js";
import { reopenAdminReachOf } from "./admin-reach.service.js";
import { decorated } from "../decoration/registry.js";
import {
  ORGANIZATION_PROVISION,
  type ProvisionOrganization,
} from "../../modules/kernel/public/organizations.js";

const givesNothing: ProvisionOrganization = async () => {};

/**
 * Organisation CRUD for platform administrators (M33 T33.4c).
 *
 * The routes decide WHO may call these — `organization-access.ts` answers that,
 * and the meta-test proves every route asks. What lives here is what the record
 * itself will and will not allow, so a script or another service reaching past
 * the routes is held to the same rules.
 */

export interface OrganizationView {
  id: string;
  key: string;
  name: string;
  legalName: string | null;
  registrationNumber: string | null;
  vatId: string | null;
  vatIdCountry: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  status: OrganizationStatus;
  isRoot: boolean;
  memberCount: number;
  createdAt: string;
}

const ORGANIZATION_SELECT = {
  id: true,
  key: true,
  name: true,
  legalName: true,
  registrationNumber: true,
  vatId: true,
  vatIdCountry: true,
  contactEmail: true,
  contactPhone: true,
  status: true,
  isRoot: true,
  createdAt: true,
  _count: { select: { memberships: true } },
} satisfies Prisma.OrganizationSelect;

type OrganizationRow = Prisma.OrganizationGetPayload<{ select: typeof ORGANIZATION_SELECT }>;

function toView(row: OrganizationRow): OrganizationView {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    legalName: row.legalName,
    registrationNumber: row.registrationNumber,
    vatId: row.vatId,
    vatIdCountry: row.vatIdCountry,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    status: row.status,
    isRoot: row.isRoot,
    memberCount: row._count.memberships,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface OrganizationBody {
  key?: string;
  name?: string;
  legalName?: string | null;
  registrationNumber?: string | null;
  vatId?: string | null;
  vatIdCountry?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  status?: OrganizationStatus;
}

export async function listOrganizations(query: ListQueryInput, q?: string) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: bounds, orderBy, page } = organizationListContract.resolve(query, dateContext);
  const where: Prisma.OrganizationWhereInput = q
    ? {
        OR: [
          { name: { contains: q, mode: "insensitive" } },
          { key: { contains: q, mode: "insensitive" } },
        ],
        ...bounds,
      }
    : bounds;
  const [rows, total] = await Promise.all([
    prisma.organization.findMany({
      where,
      select: ORGANIZATION_SELECT,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.organization.count({ where }),
  ]);
  return { organizations: rows.map(toView), ...pageMeta(total, page) };
}

export async function getOrganization(id: string): Promise<{ organization: OrganizationView }> {
  const row = await prisma.organization.findUnique({ where: { id }, select: ORGANIZATION_SELECT });
  if (!row) throw new NotFoundError({ messageKey: "organization.not_found" });
  return { organization: toView(row) };
}

export async function createOrganization(
  body: OrganizationBody,
): Promise<{ organization: OrganizationView }> {
  const key = body.key!.trim().toLowerCase();
  // 🔴 The index decides (#842). A `findUnique` on `key` used to stand here and
  // it answered 409 correctly for a caller who was simply second and wrongly
  // for a caller who lost a race — both read "free", both wrote, and the
  // loser's P2002 escaped as a 500.
  // The claim FIRST, so a key that has ever been in use cannot be taken by a
  // new organisation either (#971). A key released by a deleted tenant keeps
  // its row with a null holder, which is what stops a recreated organisation
  // from inheriting somebody else's traffic.
  // F-031: one transaction, so a key that is refused leaves no organisation
  // behind it. The create used to commit first and the claim's 409 came after.
  const created = await prisma.$transaction(async (tx) => {
    const row = await keyedWrite(
      key,
      tx.organization.create({
        data: {
          key,
          name: body.name!,
          legalName: body.legalName ?? null,
          registrationNumber: body.registrationNumber ?? null,
          vatId: body.vatId ?? null,
          vatIdCountry: body.vatIdCountry ?? null,
          contactEmail: body.contactEmail ?? null,
          contactPhone: body.contactPhone ?? null,
          status: body.status ?? "ACTIVE",
          // Never settable through the API: exactly one root exists, the migration
          // made it, and a partial unique index refuses a second. Accepting the
          // field would turn a 500 from the database into the API's problem.
          isRoot: false,
        },
        select: ORGANIZATION_SELECT,
      }),
    );
    await claimOrganizationKey(key, row.id, tx);
    // What the composed modules keep for every organisation (#348).
    await decorated(ORGANIZATION_PROVISION, givesNothing)({ organizationId: row.id, tx });
    return row;
  });
  return { organization: toView(created) };
}

/**
 * Claim a key for an organisation, or refuse it (#971).
 *
 * 🔴 The uniqueness check that existed asked "does anybody hold this NOW", and
 * that is a different question from "has anybody ever held this". Two ordinary
 * administrative acts — rename B's key away, then give it to A — redirected
 * every client of B into A, because `X-Organization` carries the key and a
 * client's header does not change when a tenant is renamed. Same cookie, same
 * header, same URL, 200 both times, different tenant.
 *
 * So a key is retired when it is released. The INSERT is the guard, not a
 * lookup before it: `organization_key_claims.key` is the primary key, so two
 * concurrent re-keys cannot both read "free" and both write — the check-then-act
 * shape this repository has found in five other places.
 *
 * Re-claiming a key this organisation held before is allowed. That is an undo,
 * not a redirection: the traffic goes back where it was already going.
 *
 * Of the three options #971 set out this is the second, and the first —
 * refusing a re-key outright, as roles do — was rejected because a tenant has
 * legitimate reasons to rename and root's argument (the seed addresses it) does
 * not apply to them. The third, a grace period during which a retired key still
 * resolves to its old owner, is the ambiguity that caused this bug with a timer
 * on it, and it buys nothing while no client exists.
 */
async function claimOrganizationKey(
  key: string,
  organizationId: string,
  db: Pick<typeof prisma, "organizationKeyClaim"> = prisma,
): Promise<void> {
  const existing = await db.organizationKeyClaim.findUnique({ where: { key } });
  if (existing) {
    if (existing.organizationId === organizationId) return;
    throw new ConflictError({ messageKey: "organization.key_already_exists", params: { key } });
  }
  try {
    await db.organizationKeyClaim.create({ data: { key, organizationId } });
  } catch (error) {
    // Lost the race. The winner holds the key; this caller is told the same
    // thing they would have been told a millisecond earlier.
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "organization.key_already_exists", params: { key } });
    }
    throw error;
  }
}

/**
 * The write, with a collision **on `key`** turned into the documented 409.
 *
 * 🔴 `isUniqueViolationOn(error, "key")`, not `isUniqueViolation` — the warning
 * that module carries, applied. `organizations` has a second unique index (the
 * partial one that keeps exactly one root), and a bare predicate here would
 * tell an operator their key was taken when something else refused the write.
 * Anything this cannot name is re-thrown and becomes a 500, which is the honest
 * answer for a refusal nobody has explained yet.
 *
 * Takes the promise rather than a callback so the call site still reads as one
 * `create` — the alternative wraps thirty lines of data in an arrow and buries
 * what is being written.
 */
async function keyedWrite<T>(key: string, write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (isUniqueViolationOn(error, "key")) {
      throw new ConflictError({ messageKey: "organization.key_already_exists", params: { key } });
    }
    throw error;
  }
}

/**
 * Update an organisation.
 *
 * The root organisation is editable — an instance renaming itself is ordinary —
 * except for the two fields the code addresses it by. `key` is an address the
 * seed, the tests and `ROOT_ORGANIZATION_KEY` all use, and `status` is what
 * every membership in it resolves through: suspending root would suspend every
 * account on the instance at once, which is the lock-out T33.1d's floor exists
 * to make unreachable.
 */
export async function updateOrganization(
  id: string,
  body: OrganizationBody,
  actorId: string,
): Promise<{ organization: OrganizationView }> {
  const existing = await prisma.organization.findUnique({
    where: { id },
    select: { id: true, isRoot: true, key: true },
  });
  if (!existing) throw new NotFoundError({ messageKey: "organization.not_found" });

  const key = body.key?.trim().toLowerCase();
  if (existing.isRoot) {
    if (key !== undefined && key !== existing.key) {
      throw new ConflictError({ messageKey: "organization.root_cannot_be_rekeyed" });
    }
    if (body.status !== undefined && body.status !== "ACTIVE") {
      throw new ConflictError({ messageKey: "organization.root_cannot_be_suspended" });
    }
  }
  // 🔴 The read above STAYS — `isRoot` and the old key are decisions this
  // update cannot take without it — and the KEY pre-check goes (#842). It was
  // the same defect in a fifth place: two operators re-keying to one value both
  // read "free", and the loser's P2002 escaped as a 500.
  // Wrapped only when the key is actually MOVING. An update that does not touch
  // `key` cannot collide on it, and passing an empty string as the reported
  // value would put `""` in the operator's error message for a refusal that
  // came from somewhere else entirely.
  const write = prisma.organization.update({
    where: { id },
    data: {
      ...(key !== undefined ? { key } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.legalName !== undefined ? { legalName: body.legalName } : {}),
      ...(body.registrationNumber !== undefined
        ? { registrationNumber: body.registrationNumber }
        : {}),
      ...(body.vatId !== undefined ? { vatId: body.vatId } : {}),
      ...(body.vatIdCountry !== undefined ? { vatIdCountry: body.vatIdCountry } : {}),
      ...(body.contactEmail !== undefined ? { contactEmail: body.contactEmail } : {}),
      ...(body.contactPhone !== undefined ? { contactPhone: body.contactPhone } : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
    },
    select: ORGANIZATION_SELECT,
  });
  if (key !== undefined && key !== existing.key) {
    // 🔴 The OLD key is claimed first, and this is what makes the retirement
    // independent of how the organisation was created (#971). A row that
    // predates the claims table — the seed, a migration, a fixture — has no
    // claim on the key it is holding, and without this line releasing that key
    // would leave it looking as though nobody had ever held it. A key is
    // retired when it is RELEASED, so that is the moment to record it.
    // Idempotent: a claim this organisation already holds returns early.
    await claimOrganizationKey(existing.key, id);
    // Before the row moves, not after: a refused claim must leave the
    // organisation on the key it had.
    await claimOrganizationKey(key, id);
  }
  const updated =
    key !== undefined && key !== existing.key ? await keyedWrite(key, write) : await write;
  // A cached storefront carries the organisation's status (a suspended shop
  // stops resolving) and its key (the cart cookie's name), so either change
  // must reach the storefronts on the next request, not after the TTL (#1106).
  if (body.status !== undefined || (key !== undefined && key !== existing.key)) {
    await bustStorefrontKeysOf(id);
  }
  // Every time it is said, not only on a change: a second request finishes what
  // an interrupted first one left.
  if (body.status === "ACTIVE") await reopenAdminReachOf(id, actorId);
  return { organization: toView(updated) };
}

/**
 * Delete an organisation.
 *
 * The database refuses the root one through a BEFORE DELETE trigger (T33.4a), so
 * this check is the second line rather than the only one — it exists to answer
 * with a 409 and a message instead of a driver error.
 */
export async function deleteOrganization(id: string): Promise<{ deleted: true }> {
  // Read first, so a process with nothing composed is refused before anything
  // is written rather than after the key is claimed (M76 D76.4).
  const steps = organizationDeleteSteps();
  const existing = await prisma.organization.findUnique({
    where: { id },
    select: {
      isRoot: true,
      key: true,
      status: true,
      _count: { select: { memberships: true, scopedOrder: true, scopedEntry: true } },
    },
  });
  if (!existing) throw new NotFoundError({ messageKey: "organization.not_found" });
  if (existing.isRoot) {
    throw new ConflictError({ messageKey: "organization.root_cannot_be_deleted" });
  }
  /*
   * 🔴 Suspended first, and the refusal names what would go (#970).
   *
   * This refused exactly one thing — root — and then called
   * `prisma.organization.delete`. `Organization` declares 35 relations
   * `onDelete: Cascade`, so one request removed a tenant's entire footprint
   * irreversibly: memberships, orders, warranty registrations, carts, cases,
   * entries, invitations, setting overrides. There is no `deletedAt`, so there
   * was nothing to undo it with.
   *
   * The sibling resource already refuses this shape and says why. Deleting a
   * ROLE somebody holds is a 409 naming the count, "because the alternative —
   * cascading the assignments away — silently removes people's access". A
   * membership IS access, and 34 other tables go with it.
   *
   * Of the three options #970 set out, the second, because the state it
   * requires already exists and is already honoured:
   * `pickActingOrganization` makes a membership in a SUSPENDED organisation
   * unreachable, so suspending is the reversible half of the same intent. A
   * `confirm: true` flag — the first option — is a parameter a script sets once
   * and then always sends; a prior suspension is a separate act, with its own
   * audit row, that somebody can see and undo.
   *
   * The counts come from the role precedent: a refusal that says "17 members,
   * 402 orders" is the difference between a guard and an obstacle, and it is
   * what tells an operator who clicked the wrong row that they clicked the
   * wrong row.
   */
  //
  // ARCHIVED is further along than SUSPENDED, and is as unreachable, so it
  // stands where a suspension does (F-301): asking for a suspension first read
  // backwards.
  if (existing.status !== "SUSPENDED" && existing.status !== "ARCHIVED") {
    throw new ConflictError({
      messageKey: "organization.suspend_before_deleting",
      params: {
        members: String(existing._count.memberships),
        orders: String(existing._count.scopedOrder),
        entries: String(existing._count.scopedEntry),
      },
    });
  }
  // A key is retired whenever it stops being held — by a rename OR by this
  // (#971). Recording it here rather than relying on a claim made at creation
  // is what makes the rule independent of how the row arrived: a seed, a
  // migration and a fixture all delete through this function. The claim then
  // survives the delete with a null holder, because the foreign key is
  // `SetNull`, and the key can never be taken by whoever comes next.
  await claimOrganizationKey(existing.key, id);
  // Before the delete: the keys cascade away with it, and a cached resolution
  // would otherwise hand a storefront an organisation that no longer exists.
  await bustStorefrontKeysOf(id);
  // Its rows cascade away with it. What a unit keeps of them is its step's to
  // write, in the same transaction, before the row goes: content keeps its
  // short links' keys claimed, so no printed code is left free for the next
  // claimant (#1124). Every known unit's steps, enabled or not (M76 T76.2).
  await prisma.$transaction(async (tx) => {
    for (const step of steps) await step.run(tx, id);
    await tx.organization.delete({ where: { id } });
  });
  return { deleted: true };
}
