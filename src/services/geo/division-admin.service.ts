import type { Division, Prisma } from "../../generated/prisma/client.js";
import { DivisionLevel } from "../../generated/prisma/client.js";
import {
  countChildren,
  countChildrenOf,
  createDivision,
  deleteDivision,
  findChildLevels,
  findDescendants,
  findDivision,
  findDivisionsByIds,
  findSiblingIds,
  findPromotionsNamingDivision,
  listDivisionsPage,
  reorderDivisions,
  findZoneNamesNamingDivision,
  reparentDivision,
  searchDivisionsPage,
  updateDivision,
} from "../../repositories/geo/division.repository.js";
import { countryExists } from "../../repositories/reference/reference.repository.js";
import {
  toDivisionDTO,
  withAncestors,
  type AncestorDTO,
  type DivisionDTO,
  type DivisionWithAncestorsDTO,
} from "../../models/geo/division.mappers.js";
import { divisionListContract } from "../../models/geo/division.schemas.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { bustEntityTranslations } from "../../lib/cache/translation-cache.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { ancestorIdsFromPath, childPathDepth } from "../tree/materialized-path.js";
import { resolveField } from "../../i18n/translatable.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { writeTranslation } from "../i18n/translate.service.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { listDateContext } from "../settings/report-settings.js";
import {
  assertChildLevelIsDeeper,
  assertDivisionDepth,
  assertNoCycle,
  levelRank,
  MAX_DIVISION_DEPTH,
} from "./division-validation.js";

/**
 * Administering the division tree (M54 T54.4).
 *
 * ## This is not the administrative convenience it looks like
 *
 * The seed stops at `PROVINCE` (D54.6), so these endpoints are the ONLY
 * mechanism by which the tree ever grows. Without them the milestone ships a
 * three-level gazetteer that can never gain a city — which is why AC 7 is a
 * requirement and not a nice-to-have, and why create accepts a node at any
 * level under any legal parent, including a city directly under a country in
 * the several countries that have no province tier.
 *
 * Everything structural — the path, the depth, the cycle test, the subtree move
 * — is `services/tree/materialized-path.ts`, the same code taxonomy runs. What
 * this file owns is the domain: which levels may contain which, which rows carry
 * a country code, and what an operator is allowed to say.
 */

export interface CreateDivisionInput {
  name: string;
  level: DivisionLevel;
  parentId?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  isoCode?: string | null;
  countryCode?: string | null;
}

export type UpdateDivisionInput = Partial<Omit<CreateDivisionInput, "parentId">> & {
  /** `false` retires the place, `true` restores it; see `Division.isActive`. */
  isActive?: boolean;
};

async function load(id: string): Promise<Division> {
  const division = await findDivision(id);
  if (!division) throw new NotFoundError({ messageKey: "geo.not_found" });
  return division;
}

async function loadParent(parentId: string | null | undefined): Promise<Division | null> {
  if (!parentId) return null;
  const parent = await findDivision(parentId);
  if (!parent) throw new BadRequestError({ messageKey: "geo.parent_not_found" });
  return parent;
}

/**
 * A country code belongs on a `COUNTRY` row and nowhere else (D54.2).
 *
 * Both halves are refusals rather than one being a silent ignore: a province
 * sent with a country code is a caller who believes the tree stores something it
 * does not, and quietly dropping the value would leave them believing it.
 */
async function assertCountryCode(
  level: DivisionLevel,
  countryCode: string | null | undefined,
): Promise<void> {
  if (level === DivisionLevel.COUNTRY) {
    if (!countryCode) throw new BadRequestError({ messageKey: "geo.country_code_required" });
    if (!(await countryExists(countryCode))) {
      throw new BadRequestError({ messageKey: "geo.country_unknown" });
    }
    return;
  }
  if (countryCode) throw new BadRequestError({ messageKey: "geo.country_code_not_allowed" });
}

/**
 * A level change must stay legal in BOTH directions — deeper than the parent,
 * and shallower than every child.
 *
 * The second half is the one that is easy to leave out, and leaving it out is
 * not a validation gap but a corruption: promoting a city to a country under a
 * province that still contains it leaves rows whose level ordering contradicts
 * their path, and no later create would ever be refused for it.
 */
async function assertLevelChange(division: Division, level: DivisionLevel): Promise<void> {
  const parent = await loadParent(division.parentId);
  assertChildLevelIsDeeper(level, parent?.level ?? null);
  for (const child of await findChildLevels(division.id)) {
    if (levelRank(child.level) <= levelRank(level)) {
      throw new BadRequestError({
        messageKey: "geo.level_not_deeper",
        params: { child: child.level, parent: level },
        terms: { child: `geo.level.${child.level}`, parent: `geo.level.${level}` },
      });
    }
  }
}

/** Hydrate every hit's ancestors from ONE read, whatever the depth of the tree. */
async function attachAncestors(rows: Division[]): Promise<DivisionWithAncestorsDTO[]> {
  const ids = new Set<string>();
  for (const row of rows) for (const id of ancestorIdsFromPath(row.path)) ids.add(id);
  const ancestors = await findDivisionsByIds([...ids]);
  const byId = new Map(ancestors.map((a) => [a.id, a]));
  return rows.map((row) => withAncestors(row, byId));
}

/**
 * What a reader needs beside the row (#222): its name in their language, its
 * ancestors' too, and how many places are directly under it, retired ones
 * included, as the list by `parentId` shows them. `name` stays as it was
 * written: it is what an edit changes. Two reads for a page, whatever its size.
 */
async function forReader<T extends DivisionDTO & { ancestors?: AncestorDTO[] }>(
  rows: T[],
  locale: string,
) {
  const ids = rows.map((row) => row.id);
  const named = [...ids, ...rows.flatMap((row) => (row.ancestors ?? []).map((a) => a.id))];
  const [bundle, defaultLocale, children] = await Promise.all([
    loadEntityTranslations("division", [...new Set(named)]),
    getDefaultLocale(),
    countChildrenOf(ids),
  ]);
  const withName = <R extends { id: string; name: string }>(row: R) => ({
    ...row,
    displayName: resolveField(row.name, bundle.get(row.id) ?? {}, "name", locale, defaultLocale),
  });
  return rows.map((row) => ({
    ...withName(row),
    // What is written in each language, for the form that edits it.
    translations: bundle.get(row.id)?.name ?? {},
    childCount: children.get(row.id) ?? 0,
    ...(row.ancestors ? { ancestors: row.ancestors.map(withName) } : {}),
  }));
}

export async function listDivisionsForAdmin(
  query: ListQueryInput & {
    parentId?: string;
    level?: DivisionLevel;
    countryCode?: string;
    isActive?: boolean;
    packKey?: string;
  },
  locale: string,
) {
  const { parentId, level, countryCode, isActive, packKey, ...listQuery } = query;
  // Built only when the request declares a calendar — one settings read saved on
  // every plain list. Omitting it would not fail open: the contract throws on a
  // calendar request with no context (the `payment-transaction-admin` precedent).
  const dateContext = listQuery.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = divisionListContract.resolve(listQuery, dateContext);
  const filter: Prisma.DivisionWhereInput = {
    ...where,
    // `?parentId=` (empty) asks for the ROOTS; an absent parameter does not
    // filter by parent at all. Two different questions, and a nullable string
    // could not have told them apart.
    ...(parentId !== undefined ? { parentId: parentId === "" ? null : parentId } : {}),
    ...(level ? { level } : {}),
    ...(countryCode ? { countryCode: countryCode.toUpperCase() } : {}),
    ...(isActive !== undefined ? { isActive } : {}),
    ...(packKey ? { packKey } : {}),
  };
  const { rows, total } = await listDivisionsPage({
    filter,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return {
    divisions: await forReader(rows.map(toDivisionDTO), locale),
    ...pageMeta(total, page),
  };
}

/**
 * Search by name, in any locale, with each hit's ancestors (AC 4).
 *
 * The ancestors are the feature. "Springfield" is not an answer — several
 * countries have more than one, and an operator picking from a bare list of
 * identical names is choosing at random. Two same-named places under different
 * parents is the case the test asserts, because it is the case that makes this
 * necessary.
 */
export async function searchDivisionsForAdmin(
  query: {
    q: string;
    level?: DivisionLevel;
    isActive?: boolean;
    page?: number;
    pageSize?: number;
  },
  locale: string,
) {
  const page = resolvePage(query);
  const { rows, total } = await searchDivisionsPage({
    q: query.q,
    ...(query.level ? { level: query.level } : {}),
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    skip: page.skip,
    take: page.take,
  });
  return {
    divisions: await forReader(await attachAncestors(rows), locale),
    ...pageMeta(total, page),
  };
}

/** One place as the panel's own page reads it. */
export async function readDivisionForAdmin(id: string, locale: string) {
  const [division] = await forReader([await getDivisionForAdmin(id)], locale);
  return division!;
}

export async function getDivisionForAdmin(id: string): Promise<DivisionWithAncestorsDTO> {
  const [division] = await attachAncestors([await load(id)]);
  return division!;
}

/**
 * `(parentId, level, name)` is unique, and a collision is a 409 (#977's census).
 *
 * 🔴 It answered **500**: nothing translated the constraint, so an operator
 * adding a second "Tabriz" to one province was told "Something went wrong" for
 * an ordinary mistake — the same shape #954 reports on the field-set rename.
 * The refusal names the level and the name, because "that name is taken" is not
 * actionable without saying taken *where*, and the tree is the whole point of
 * this resource.
 */
async function translatingSiblingCollision<T>(
  name: string,
  level: DivisionLevel,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({
        messageKey: "geo.sibling_name_taken",
        params: { name, level },
        terms: { level: `geo.level.${level}` },
      });
    }
    throw error;
  }
}

export async function createDivisionForAdmin(
  input: CreateDivisionInput,
): Promise<DivisionWithAncestorsDTO> {
  const parent = await loadParent(input.parentId);
  // Order matters to the READER of the refusal: the level rule names both
  // levels and is the one an operator actually hit; the depth bound is a
  // backstop behind it (see MAX_DIVISION_DEPTH).
  assertChildLevelIsDeeper(input.level, parent?.level ?? null);
  assertDivisionDepth(parent?.depth ?? null);
  await assertCountryCode(input.level, input.countryCode);

  const created = await translatingSiblingCollision(input.name, input.level, () =>
    createDivision(
      {
        name: input.name,
        level: input.level,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        isoCode: input.isoCode ?? null,
        countryCode: input.countryCode ? input.countryCode.toUpperCase() : null,
      },
      parent,
    ),
  );
  const [division] = await attachAncestors([created]);
  return division!;
}

export async function updateDivisionForAdmin(
  id: string,
  input: UpdateDivisionInput,
): Promise<DivisionWithAncestorsDTO> {
  const division = await load(id);
  const level = input.level ?? division.level;
  if (input.level !== undefined && input.level !== division.level) {
    await assertLevelChange(division, input.level);
  }
  if (input.countryCode !== undefined || input.level !== undefined) {
    await assertCountryCode(
      level,
      input.countryCode !== undefined ? input.countryCode : division.countryCode,
    );
  }

  // The rename path answers the collision too (#954's lesson), and it is the
  // likelier one: a sibling name clashes when somebody corrects a typo into a
  // name the parent already holds.
  const updated = await translatingSiblingCollision(input.name ?? division.name, level, () =>
    updateDivision(id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.level !== undefined ? { level: input.level } : {}),
      ...(input.latitude !== undefined ? { latitude: input.latitude } : {}),
      ...(input.longitude !== undefined ? { longitude: input.longitude } : {}),
      ...(input.isoCode !== undefined ? { isoCode: input.isoCode } : {}),
      ...(input.countryCode !== undefined
        ? { countryCode: input.countryCode ? input.countryCode.toUpperCase() : null }
        : {}),
      // Retiring is a flag and never a delete: the addresses, orders, zones and
      // promotions that name the place keep their link, and restoring it is the
      // same PATCH with `true`. The public reads and a new address leave a
      // retired place out.
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    }),
  );
  const [dto] = await attachAncestors([updated]);
  return dto!;
}

/**
 * Move a division and everything under it (AC 10).
 *
 * Its own endpoint rather than a `parentId` on the update body, so a rename can
 * never be a reparent by accident — a PATCH that silently moved a subtree
 * because a form posted every field is exactly the shape this separation costs
 * one route to avoid. The write itself is T54.3's `reparentDivision`: one
 * transaction, whole subtree, never a second implementation.
 */
export async function moveDivisionForAdmin(
  id: string,
  parentId: string | null,
): Promise<DivisionWithAncestorsDTO> {
  const division = await load(id);
  const parent = await loadParent(parentId);

  assertNoCycle(division, parent);
  assertChildLevelIsDeeper(division.level, parent?.level ?? null);

  // The DEEPEST descendant has to fit at the new spot, not just the moved node
  // — `term-admin.service.ts`'s rule, and for the same reason: a move that only
  // checked its own depth could push a subtree past the bound.
  const descendants = await findDescendants(division);
  const subtreeHeight =
    descendants.reduce((max, d) => Math.max(max, d.depth), division.depth) - division.depth;
  const newOwnDepth = childPathDepth(parent).depth;
  if (newOwnDepth + subtreeHeight > MAX_DIVISION_DEPTH) {
    throw new BadRequestError({
      messageKey: "geo.too_deep",
      params: { max: MAX_DIVISION_DEPTH + 1 },
    });
  }

  // The unique name per (parent, level) is checked by the database, so a move
  // under a parent that already holds this name answers as a create does (F-321).
  await translatingSiblingCollision(division.name, division.level, () =>
    reparentDivision(division, parent),
  );
  return getDivisionForAdmin(id);
}

/**
 * Persist a sibling order (AC 5), per sibling set and never global.
 *
 * Every id must already be a sibling under that parent, and the whole call is
 * refused before any write if one is not — a partially applied reorder is a set
 * whose order nobody asked for. The request may list only some of the siblings:
 * those come first in the order given and the others keep theirs after them
 * (F-322).
 */
export async function reorderDivisionsForAdmin(
  parentId: string | null,
  orderedIds: string[],
): Promise<DivisionDTO[]> {
  const siblings = await findSiblingIds(parentId);
  for (const id of orderedIds) {
    if (!siblings.has(id)) throw new BadRequestError({ messageKey: "geo.reorder_siblings" });
  }
  const order = await reorderDivisions(parentId, orderedIds);
  // The whole set, in its new order: the request may have named only some of it.
  const { rows } = await listDivisionsPage({
    filter: { parentId },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    skip: 0,
    take: order.length,
  });
  return rows.map(toDivisionDTO);
}

/**
 * Delete a leaf.
 *
 * The foreign key is `Restrict`, so a division with children cannot be removed
 * at all — but a bare constraint violation reaches the operator as a 500 with
 * nothing to act on. The check is here so the refusal names the reason and says
 * what to do about it, and the constraint stays as the wall behind it for every
 * writer that never passes through this service.
 */
export async function deleteDivisionForAdmin(id: string): Promise<void> {
  await load(id);
  if ((await countChildren(id)) > 0) {
    throw new BadRequestError({ messageKey: "geo.has_children" });
  }
  // T54.7 AC 5, and this is the DECLARED answer rather than a side effect:
  // deleting a place a published promotion gates on would leave the frozen rule
  // naming an id that resolves to nothing, and every code behind that promotion
  // would stop applying — silently, with nothing for anybody to read. So it is
  // refused, and the operator publishes the promotion without the place first.
  const promotions = await findPromotionsNamingDivision(id);
  if (promotions.length > 0) {
    throw new BadRequestError({
      messageKey: "geo.named_by_promotion",
      params: { promotions: promotions.map((promotion) => promotion.name).join(", ") },
      details: { promotions },
    });
  }
  // A shipping zone keeps places as bare ids, so deleting one narrows the zone
  // and its customers are quoted as if the place had never been in it. Refused,
  // naming the zones, and the operator edits them first (F-323).
  const zones = await findZoneNamesNamingDivision(id);
  if (zones.length > 0) {
    throw new ConflictError({
      messageKey: "geo.named_by_shipping_zone",
      params: { zones: zones.join(", ") },
    });
  }
  await deleteDivision(id);
  // Its translations went with it (F-325); a cached read of them must not outlive it.
  await bustEntityTranslations("division", id);
}

/**
 * A place's name in another locale (AC 9), through the same `Translation` store
 * the rest of the admin uses — never a second mechanism, and never an `nameFa`
 * column. `writeTranslation` validates the registry entry, the enabled locale
 * and the length; `division.name` is registered in `i18n/translatable.ts`.
 */
export async function translateDivisionForAdmin(
  id: string,
  locale: string,
  name: string,
): Promise<DivisionWithAncestorsDTO> {
  await load(id);
  await writeTranslation({
    entityType: "division",
    entityId: id,
    field: "name",
    locale,
    value: name,
  });
  return getDivisionForAdmin(id);
}
