import type { SavedViewScope } from "../../generated/prisma/enums.js";
import { hasCapability, type CapabilitySet } from "../authz/capabilities.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { assertViewResourceAllowed } from "./admin-resources.js";
import { perViewReach } from "./saved-view-reach.js";
import {
  countByName,
  createView,
  deleteView,
  findViewById,
  listVisibleViewsPage,
  setDefaultView,
  updateView,
  type SavedViewRow,
} from "../../repositories/admin/saved-view.repository.js";
import { pageMeta } from "../../utils/pagination.js";
import { savedViewListContract } from "../../models/admin/saved-view.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import {
  MAX_COUNTED_VIEWS,
  assertNamedViewQuery,
  countView,
  type ViewLists,
} from "./saved-view-lists.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * A cap on the opaque `query` blob so a saved view can't be used to store bulk
 * data.
 *
 * 🔴 Named in bytes and counted in UTF-16 code units until #941, which for ASCII
 * is the same number — which is why it read as correct — and for Persian is half
 * of one. A 5 000-character Persian query serialised to 5 008 code units and
 * 10 008 bytes, and was accepted against a cap called 8 KB.
 *
 * The axis matters as much as the number: the amount a saved view could store
 * was a function of the caller's alphabet, and for this instance the non-ASCII
 * case is the normal case rather than the exotic one. Renaming the constant to
 * `MAX_QUERY_CHARS` would also have made the name and the behaviour agree; the
 * cap exists for STORAGE, and storage is bytes.
 */
const MAX_QUERY_BYTES = 8192;

export interface Actor {
  id: string;
  /** Resolved once per request by the auth plugin (M33 T33.1e). */
  capabilities: CapabilitySet;
  /**
   * The ids of the roles this admin holds. A `ROLE`-scoped saved view is shared
   * with people who hold a role in common with its owner (#537) — data, not an
   * authorisation read, which is why it is a separate field from `capabilities`.
   */
  roleIds: readonly string[];
  /**
   * The expanded `resource.action[:scope]` grants. Read only for a resource
   * whose views are gated one by one (#406): a report favourite is reachable
   * while its report's own permission is held.
   */
  grants: readonly string[];
}

export interface SavedViewDto {
  id: string;
  resource: string;
  name: string;
  query: Prisma.JsonValue;
  /**
   * How many rows the view's list answers for it. Present only on a list asked
   * with `withCounts`; null when it could not be counted (#147).
   */
  count?: number | null;
  scope: SavedViewScope;
  isDefault: boolean;
  /** True when the acting admin owns this view (vs a shared one). */
  mine: boolean;
  createdAt: string;
  updatedAt: string;
}

function toDto(row: SavedViewRow, actorId: string): SavedViewDto {
  return {
    id: row.id,
    resource: row.resource,
    name: row.name,
    query: row.query,
    scope: row.scope,
    isDefault: row.isDefault,
    mine: row.ownerId === actorId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function assertQuerySize(query: unknown): void {
  if (Buffer.byteLength(JSON.stringify(query ?? null), "utf8") > MAX_QUERY_BYTES) {
    throw new BadRequestError({ messageKey: "admin.saved_view_query_is_too_large" });
  }
}

/**
 * May the actor reach this screen at all?
 *
 * A resource whose views are gated one by one (#406) has no screen-wide gate:
 * every view is checked on its own, on every list, read and write. Every other
 * resource is its `ADMIN_RESOURCES` capability.
 */
function assertScreen(resource: string, actor: Actor): void {
  if (perViewReach(resource)) return;
  assertViewResourceAllowed(resource, actor.capabilities);
}

/**
 * An authored query for a resource gated view by view names something the
 * actor may reach — 422 on the field otherwise (#406).
 */
function assertQueryReaches(resource: string, query: unknown, actor: Actor): void {
  const reach = perViewReach(resource);
  if (reach && !reach.reaches(query, actor.grants)) {
    throw new ValidationError({ [reach.refusal.field]: reach.refusal.key });
  }
}

/**
 * Load a view the actor is allowed to MUTATE: 404 if absent/invisible, 403 if
 * the actor cannot reach the view's RESOURCE, 403 if shared-but-not-owned.
 *
 * The resource check is the one that was missing (#940). `assertResourceAllowed`
 * documents its own contract — "callers use this before any read/write so a
 * shared saved view or bulk action can't touch a screen the admin can't reach"
 * — and two of the five saved-view endpoints honoured it. `update`, `delete`
 * and `make default` came through here and stopped at ownership, which says
 * nothing about the screen.
 *
 * The state it matters in is ordinary rather than exotic: an admin who owned an
 * `orders` view and then had `orders:manage` revoked, or whose role was
 * narrowed. Ownership survives a revocation; reach does not.
 *
 * It runs BEFORE the ownership branch, deliberately. "May you act on this
 * screen at all" is the coarser question, and answering ownership first would
 * disclose who owns a view on a surface the caller may not reach — and would
 * also disagree with `listSavedViews` and `createSavedView`, which refuse on
 * the resource before anything else.
 *
 * A view gated on its own (#406) answers the same 404 as an absent one when
 * the actor can no longer reach it — a favourite of a report whose permission
 * was revoked. A 403 would confirm the report exists and is withheld, which is
 * what the report catalogue hides.
 */
function requireOwnedView(row: SavedViewRow | null, actor: Actor): SavedViewRow {
  if (!row) throw new NotFoundError({ messageKey: "admin.saved_view_not_found" });
  assertScreen(row.resource, actor);
  const reach = perViewReach(row.resource);
  if (reach && !reach.reaches(row.query, actor.grants)) {
    throw new NotFoundError({ messageKey: "admin.saved_view_not_found" });
  }
  // A shared view whose author is gone belongs to the instance (#689), and
  // "only the owner" would leave it changeable by nobody (F-306). The right
  // that carries `saved_views.*` is `settings:manage`, so its holder stands in
  // for the owner there — and only there: a view that has an owner is still
  // that person's to change.
  if (
    row.ownerId === null &&
    row.scope !== "PRIVATE" &&
    hasCapability(actor.capabilities, "settings:manage")
  ) {
    return row;
  }
  if (row.ownerId !== actor.id) {
    // A private view the actor can't see reads as "not found"; a shared view they
    // can see but don't own is an explicit "owner only".
    if (row.scope === "PRIVATE")
      throw new NotFoundError({ messageKey: "admin.saved_view_not_found" });
    throw new ForbiddenError({ messageKey: "admin.only_the_owner_may_modify_a" });
  }
  return row;
}

export async function listSavedViews(
  actor: Actor,
  resource: string,
  query: ListQueryInput = {},
  counts?: ViewLists,
) {
  assertScreen(resource, actor);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = savedViewListContract.resolve(query, dateContext);
  // Narrowed in the query, so the page and its total count only what the actor
  // may reach: a favourite of a report they cannot run is not a hidden row on
  // the page, it is not on the page (#406).
  const reach = perViewReach(resource);
  const { rows, total } = await listVisibleViewsPage(actor.id, actor.roleIds, resource, {
    filter: reach ? { AND: [where ?? {}, reach.reachable(actor.grants)] } : where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  const views = rows.map((row) => toDto(row, actor.id));
  if (counts) {
    // The first MAX_COUNTED_VIEWS are counted, in parallel; the rest are not (#147).
    const counted = await Promise.all(
      rows.map((row, index) =>
        index < MAX_COUNTED_VIEWS
          ? countView(counts, row.resource, row.query)
          : Promise.resolve(null),
      ),
    );
    views.forEach((view, index) => {
      view.count = counted[index] ?? null;
    });
  }
  return { views, ...pageMeta(total, page) };
}

export async function createSavedView(
  actor: Actor,
  input: {
    resource: string;
    name: string;
    query: unknown;
    scope?: SavedViewScope;
    isDefault?: boolean;
  },
  lists?: ViewLists,
): Promise<SavedViewDto> {
  assertScreen(input.resource, actor);
  const name = input.name.trim();
  if (!name) throw new BadRequestError({ messageKey: "admin.a_saved_view_needs_a_name" });
  assertQuerySize(input.query);
  assertQueryReaches(input.resource, input.query, actor);
  assertNamedViewQuery(input.resource, input.query, lists);
  if ((await countByName(actor.id, input.resource, name)) > 0) {
    throw new ConflictError({ messageKey: "admin.a_saved_view_with_that_name" });
  }

  const row = await createView({
    ownerId: actor.id,
    resource: input.resource,
    name,
    query: input.query as Prisma.InputJsonValue,
    scope: input.scope ?? "PRIVATE",
  });
  if (input.isDefault) {
    await setDefaultView(row, actor.roleIds);
    row.isDefault = true;
  }
  return toDto(row, actor.id);
}

export async function updateSavedView(
  actor: Actor,
  id: string,
  patch: { name?: string; query?: unknown; scope?: SavedViewScope },
  lists?: ViewLists,
): Promise<SavedViewDto> {
  const row = requireOwnedView(await findViewById(id), actor);

  let name: string | undefined;
  if (patch.name !== undefined) {
    name = patch.name.trim();
    if (!name) throw new BadRequestError({ messageKey: "admin.a_saved_view_needs_a_name" });
    if (
      name !== row.name &&
      row.ownerId !== null &&
      (await countByName(row.ownerId, row.resource, name)) > 0
    ) {
      throw new ConflictError({ messageKey: "admin.a_saved_view_with_that_name" });
    }
  }
  if (patch.query !== undefined) {
    assertQuerySize(patch.query);
    assertQueryReaches(row.resource, patch.query, actor);
    assertNamedViewQuery(row.resource, patch.query, lists);
  }

  const updated = await updateView(
    id,
    {
      ...(name !== undefined ? { name } : {}),
      ...(patch.query !== undefined ? { query: patch.query as Prisma.InputJsonValue } : {}),
      ...(patch.scope !== undefined ? { scope: patch.scope } : {}),
    },
    actor.roleIds,
  );
  return toDto(updated, actor.id);
}

export async function deleteSavedView(actor: Actor, id: string): Promise<void> {
  const row = requireOwnedView(await findViewById(id), actor);
  await deleteView(row.id);
}

export async function makeSavedViewDefault(actor: Actor, id: string): Promise<SavedViewDto> {
  const row = requireOwnedView(await findViewById(id), actor);
  await setDefaultView(row, actor.roleIds);
  return toDto({ ...row, isDefault: true }, actor.id);
}
