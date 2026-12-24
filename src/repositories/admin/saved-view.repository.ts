import { liveGrantFilter } from "../../services/authz/grant-expiry.js";
import { prisma } from "../../database/prisma.js";
import type { SavedViewScope } from "../../generated/prisma/enums.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Persistence for saved views (M21 T21.4). Visibility is computed here: an admin
 * sees their own views plus shared ones (ALL, or ROLE — one whose owner shares
 * a role with them).
 * The caller has already asserted the admin holds the resource capability, so
 * surfacing others' shared views for that resource is safe.
 *
 * ## 🔴 The rule for referencing a view from anything DURABLE (#689)
 *
 * **Dereference at authoring time and store the result. Never store the id.**
 *
 * Two lanes arrived at this independently and neither had to invent it. M55's
 * coupon audiences freeze the resolved query onto the published rulebook version
 * and never read the view again after publish (its D-3). M57's export path does
 * the same, and M42 had already written the reasoning onto `TransferJob.filters`:
 *
 * > The RESOLVED filters the run used, so the file is explainable later.
 * > Recorded after a saved view is dereferenced, not before — "saved view 7"
 * > stops explaining anything the moment somebody edits it.
 *
 * That was written against EDITING. It answers DELETION too, and the two are the
 * same fact: a saved view is a person's live workspace, and anything durable
 * that points at one has made a promise it does not control. A nightly export
 * gated on "saved view 7" changes what it delivers when a colleague edits the
 * view, and stops delivering when they leave.
 *
 * #689 made the second half less sharp — a shared view now survives its author
 * rather than cascading away — and that is not a reason to start referencing
 * ids. The view is still editable, still renameable, still deletable by its
 * owner, and none of those are events a published promotion or a standing
 * schedule should feel.
 */

export interface SavedViewRow {
  id: string;
  /** Null once the view has outlived its author and become the instance's (#689). */
  ownerId: string | null;
  resource: string;
  name: string;
  query: Prisma.JsonValue;
  scope: SavedViewScope;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const selectView = {
  id: true,
  ownerId: true,
  resource: true,
  name: true,
  query: true,
  scope: true,
  isDefault: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.SavedViewSelect;

/**
 * Which views one admin may SEE — their own, the ALL-scoped ones, and the
 * ROLE-scoped ones whose owner holds a role in common with them (#537).
 *
 * Extracted from the list query so the EXPORT path can reuse it (M57 T57.8).
 * A second implementation of "may this person see this view" is how a view that
 * is invisible on the grid becomes exportable from the API — and the two would
 * be found to disagree by whoever noticed a file they should not have.
 *
 * A ROLE-scoped view used to match on the owner's `adminRole` column. Roles are
 * rows and a person may hold several, so the question is "does the owner hold
 * any role I hold". An admin with no roles sees no ROLE-scoped views, which is
 * the same answer the column gave for an owner whose tier did not match.
 */
export function visibleToAdmin(
  adminId: string,
  roleIds: readonly string[],
): Prisma.SavedViewWhereInput[] {
  return [
    { ownerId: adminId },
    { scope: "ALL" as const },
    // 🔴 An orphaned ROLE view is the instance's, and is visible like an ALL one
    // (#689).
    //
    // A ROLE view's audience is DEFINED by its owner — "people who hold a role I
    // hold" — so it is the one scope that cannot survive its author unchanged.
    // With a null owner the clause below matches nobody, and the row becomes
    // invisible to everyone while still existing: not deleted, not readable, not
    // cleanable. That is a worse outcome than the cascade this replaced, because
    // at least the cascade was honest about destroying it.
    //
    // So losing the owner resolves the scope upward rather than into nothing.
    // The widening is real and it is bounded: only administrators who can
    // already reach this resource, and only for a view its author had ALREADY
    // shared beyond themselves. A PRIVATE view never reaches this branch — the
    // erasure path deletes those, because a private view is genuinely one
    // person's.
    { scope: "ROLE" as const, ownerId: null },
    ...(roleIds.length > 0
      ? [
          {
            scope: "ROLE" as const,
            owner: {
              // An expired assignment is not a role they hold (#150), so a view
              // shared with a role stops reaching a lapsed contractor.
              roleAssignments: { some: { roleId: { in: [...roleIds] }, ...liveGrantFilter() } },
            },
          },
        ]
      : []),
  ];
}

/**
 * One view, only if this admin may see it (M57 T57.8).
 *
 * The visibility travels into the `where` rather than being checked after the
 * read, so a view they may not see is indistinguishable from an id that never
 * existed — which is what lets the export path answer 404 for a PRIVATE view
 * belonging to somebody else without a second decision to remember.
 */
export function findVisibleViewById(
  id: string,
  adminId: string,
  roleIds: readonly string[],
): Promise<SavedViewRow | null> {
  return prisma.savedView.findFirst({
    where: { id, OR: visibleToAdmin(adminId, roleIds) },
    select: selectView,
  });
}

/** The names of these views, for the ones this admin may see. */
export async function findVisibleViewNames(
  ids: string[],
  adminId: string,
  roleIds: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const views = await prisma.savedView.findMany({
    where: { id: { in: ids }, OR: visibleToAdmin(adminId, roleIds) },
    select: { id: true, name: true },
  });
  return new Map(views.map((view) => [view.id, view.name]));
}

export async function listVisibleViewsPage(
  adminId: string,
  roleIds: readonly string[],
  resource: string,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.SavedViewWhereInput;
    orderBy?: Prisma.SavedViewOrderByWithRelationInput[];
  },
) {
  // The visibility predicate is part of the WHERE, so skip, take and count all
  // operate on exactly the set this admin may see (#531).
  //
  // A ROLE-scoped view used to match on the owner's `adminRole` column. Roles
  // are rows and a person may hold several, so the question becomes "does the
  // owner hold any role I hold" (#537). An admin with no roles sees no
  // ROLE-scoped views, which is the same answer the column gave for an owner
  // whose tier did not match.
  const where: Prisma.SavedViewWhereInput = {
    ...(filter ?? {}),
    resource,
    OR: visibleToAdmin(adminId, roleIds),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.savedView.findMany({
      where,
      orderBy: orderBy ?? [{ isDefault: "desc" }, { name: "asc" }],
      select: selectView,
      skip,
      take,
    }),
    prisma.savedView.count({ where }),
  ]);
  return { rows, total };
}

export function findViewById(id: string): Promise<SavedViewRow | null> {
  return prisma.savedView.findUnique({ where: { id }, select: selectView });
}

export function countByName(ownerId: string, resource: string, name: string): Promise<number> {
  return prisma.savedView.count({ where: { ownerId, resource, name } });
}

export function createView(data: {
  ownerId: string;
  resource: string;
  name: string;
  query: Prisma.InputJsonValue;
  scope: SavedViewScope;
}): Promise<SavedViewRow> {
  return prisma.savedView.create({ data, select: selectView });
}

/**
 * Update a view. A change of SCOPE moves the view to another audience, and if
 * it is a default it arrives there as one: the other defaults of that audience
 * are cleared in the same transaction, so an audience never has two (F-307).
 */
export function updateView(
  id: string,
  data: { name?: string; query?: Prisma.InputJsonValue; scope?: SavedViewScope },
  roleIds: readonly string[] = [],
): Promise<SavedViewRow> {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.savedView.update({ where: { id }, data, select: selectView });
    if (data.scope !== undefined && updated.isDefault) {
      await tx.savedView.updateMany({
        where: { ...audienceOf(updated, roleIds), id: { not: id }, isDefault: true },
        data: { isDefault: false },
      });
    }
    return updated;
  });
}

export function deleteView(id: string): Promise<unknown> {
  return prisma.savedView.delete({ where: { id } });
}

/**
 * Make one view the default for its audience, atomically: clear the sibling
 * defaults in the same audience, then set this one. Audience = per-owner for a
 * PRIVATE view, per-(resource, ROLE, ownerRole) for ROLE, per-resource for ALL.
 */
export async function setDefaultView(
  view: SavedViewRow,
  roleIds: readonly string[],
): Promise<void> {
  await prisma.$transaction([
    prisma.savedView.updateMany({
      where: { ...audienceOf(view, roleIds), id: { not: view.id }, isDefault: true },
      data: { isDefault: false },
    }),
    prisma.savedView.update({ where: { id: view.id }, data: { isDefault: true } }),
  ]);
}

/** The views that share an audience, and so a default, with this one. */
function audienceOf(view: SavedViewRow, roleIds: readonly string[]): Prisma.SavedViewWhereInput {
  return view.scope === "PRIVATE"
    ? // A PRIVATE view always has an owner: the erasure path deletes them
      // rather than orphaning them, so `ownerId` is null only for a view that
      // was already shared (#689).
      { ownerId: view.ownerId, resource: view.resource, scope: "PRIVATE" }
    : view.scope === "ALL"
      ? { resource: view.resource, scope: "ALL" }
      : {
          resource: view.resource,
          scope: "ROLE",
          owner: {
            // An expired assignment is not a role they hold (#150), so a view
            // shared with a role stops reaching a lapsed contractor.
            roleAssignments: { some: { roleId: { in: [...roleIds] }, ...liveGrantFilter() } },
          },
        };
}
