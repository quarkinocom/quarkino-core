import { speaksForTheInstance, type OrgReach } from "../../authz/org-reach.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { existingRoleIds } from "../../../repositories/authz/role.repository.js";
import {
  countUsersHoldingProfileValue,
  countUsersHoldingProfileValues,
  createProfileField,
  deleteProfileField,
  findProfileFieldById,
  listProfileFieldsPage,
  updateProfileField,
} from "../../../repositories/user/profile-field.repository.js";
import { assertSurfaceAllows } from "../../fields/guard.js";
import { assertProfileFieldConfig } from "./config-validation.js";
import {
  assertIndexableKey,
  createUniqueProfileIndex,
  dropUniqueProfileIndex,
  isDuplicateKeyBuildingIndex,
} from "./unique-index.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../../utils/app-error.js";
import { pageMeta } from "../../../utils/pagination.js";
import { type ListQueryInput } from "../../../utils/list-query.js";
import { profileFieldListContract } from "../../../models/user/profile-field.schemas.js";
import { toProfileFieldDTO } from "../../../models/user/profile-field.mappers.js";
import type {
  CreateProfileFieldBody,
  ProfileFieldDTO,
  UpdateProfileFieldBody,
} from "../../../models/user/profile-field.types.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import { patchedValue } from "../../../utils/patch.js";
import { listDateContext } from "../../settings/report-settings.js";

/**
 * Admin CRUD for profile field definitions (M35 T34.5a).
 *
 * Its own resource in the permission catalogue rather than a verb on `users`,
 * on the precedent the catalogue sets for `orders`/`order_workflow` and
 * `organizations`/`memberships`: administering a person's record and
 * administering the SHAPE of every person's record are different rights. An
 * operator who may edit a customer should not thereby be able to add a required
 * question to every registration.
 */

function asJson(config: unknown): Prisma.InputJsonValue | null {
  return config === undefined || config === null ? null : config;
}

/**
 * Every role id named must be a real role.
 *
 * Checked here because Postgres cannot constrain an array element, so nothing
 * else will: a typo'd id makes a field present for nobody, which looks exactly
 * like a field that was never created. A dangling id left behind by a DELETED
 * role is the residual case, and it is harmless — it simply never matches.
 */
async function assertRolesExist(...lists: (string[] | undefined)[]): Promise<void> {
  const ids = [...new Set(lists.flatMap((list) => list ?? []))];
  if (ids.length === 0) return;
  const known = await existingRoleIds(ids);
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length > 0) {
    throw new BadRequestError({
      messageKey: "profile_field.unknown_role",
      params: { id: missing[0]! },
    });
  }
}

export async function listProfileFieldDefs(
  includeInactive: boolean,
  query: ListQueryInput,
  reach: OrgReach,
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = profileFieldListContract.resolve(query, dateContext);
  // Asking for the ones switched off is asking to see them.
  const { rows, total } = await listProfileFieldsPage(includeInactive || query.isActive === false, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  // Counted over every account, so only for who speaks for the instance (#222).
  const answers = speaksForTheInstance(reach)
    ? await countUsersHoldingProfileValues(rows.map((row) => row.key))
    : undefined;
  return {
    fields: rows.map((row) => ({
      ...toProfileFieldDTO(row),
      ...(answers && { answerCount: answers.get(row.key) ?? 0 }),
    })),
    ...pageMeta(total, page),
  };
}

export async function getProfileFieldDef(id: string, reach: OrgReach): Promise<ProfileFieldDTO> {
  const row = await findProfileFieldById(id);
  if (!row) throw new NotFoundError({ messageKey: "profile_field.not_found" });
  return {
    ...toProfileFieldDTO(row),
    ...(speaksForTheInstance(reach) && {
      answerCount: await countUsersHoldingProfileValue(row.key),
    }),
  };
}

/**
 * Turn `unique` on, and say why if the data refuses.
 *
 * Postgres will not build a unique index over values that already collide, and
 * that refusal is the honest one: the flag is a promise about the answers an
 * instance already holds as much as about the next one. It arrives as a raw
 * constraint error, so it is translated here rather than escaping as a 500.
 */
async function enableUnique(key: string, label: string): Promise<void> {
  try {
    await createUniqueProfileIndex(key);
  } catch (error) {
    // Only the data's own refusal is a collision (F-586). A lost connection or a
    // lock timeout is not two people sharing an answer, and saying so would
    // send an operator hunting for duplicates that are not there.
    if (!isUniqueViolation(error) && !isDuplicateKeyBuildingIndex(error)) throw error;
    throw new ConflictError({
      messageKey: "profile_field.existing_values_collide",
      params: { label },
    });
  }
}

export async function createProfileFieldDef(
  body: CreateProfileFieldBody,
): Promise<ProfileFieldDTO> {
  // The shared vocabulary with the allow-list that keeps it safe (T35.1d). A
  // profile field may not be a `reference`, a `group` or an `album`: pointing a
  // person's record at a content entry, or letting it carry authored HTML, is a
  // different feature and would arrive here by accident otherwise.
  assertSurfaceAllows("profile", body.type);
  // The key becomes a JSON path and an index name, neither of which takes a
  // bind parameter. Checked before anything is written, not before it is used.
  assertIndexableKey(body.key);
  assertProfileFieldConfig(body.type, body.config);
  await assertRolesExist(body.involvedRoleIds, body.requiredRoleIds);

  let created;
  try {
    created = await createProfileField({
      key: body.key,
      type: body.type,
      label: body.label,
      helpText: body.helpText ?? null,
      placeholder: body.placeholder ?? null,
      config: asJson(body.config),
      isRequired: body.isRequired ?? false,
      involvedRoleIds: body.involvedRoleIds ?? [],
      requiredRoleIds: body.requiredRoleIds ?? [],
      surfaces: body.surfaces ?? [],
      isUnique: body.isUnique ?? false,
      isSearchable: body.isSearchable ?? false,
      groupKey: body.groupKey ?? null,
      sortOrder: body.sortOrder ?? 0,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "profile_field.key_taken", params: { key: body.key } });
    }
    throw error;
  }

  if (created.isUnique) {
    try {
      await enableUnique(created.key, created.label);
    } catch (error) {
      // The row and its index are one fact. A definition that claims to be
      // unique while nothing enforces it is worse than no definition at all,
      // so the row goes back rather than staying as a promise nobody keeps.
      await deleteProfileField(created.id);
      throw error;
    }
  }
  return toProfileFieldDTO(created);
}

export async function patchProfileFieldDef(
  id: string,
  body: UpdateProfileFieldBody,
): Promise<ProfileFieldDTO> {
  const existing = await findProfileFieldById(id);
  if (!existing) throw new NotFoundError({ messageKey: "profile_field.not_found" });

  const type = body.type ?? existing.type;
  if (body.type !== undefined) assertSurfaceAllows("profile", body.type);
  if (body.config !== undefined || body.type !== undefined) {
    // `config: null` clears it, and this validator is what decides whether the
    // type can live without one (#819). `??` checked the STORED config against
    // the new type and then wrote null anyway.
    assertProfileFieldConfig(
      type,
      patchedValue(body.config, existing.config as Record<string, unknown> | null),
    );
  }

  await assertRolesExist(body.involvedRoleIds, body.requiredRoleIds);

  // `key` is not updatable, here or through the schema. It is the address of
  // every stored answer; renaming it would orphan them all, and the honest way
  // to change it is a new definition and a decision about the old values.
  const nextUnique = body.isUnique ?? existing.isUnique;
  if (nextUnique && !existing.isUnique) {
    await enableUnique(existing.key, body.label ?? existing.label);
  } else if (!nextUnique && existing.isUnique) {
    await dropUniqueProfileIndex(existing.key);
  }

  const updated = await updateProfileField(id, {
    ...(body.type !== undefined ? { type: body.type } : {}),
    ...(body.label !== undefined ? { label: body.label } : {}),
    ...(body.helpText !== undefined ? { helpText: body.helpText } : {}),
    ...(body.placeholder !== undefined ? { placeholder: body.placeholder } : {}),
    ...(body.config !== undefined ? { config: asJson(body.config) } : {}),
    ...(body.isRequired !== undefined ? { isRequired: body.isRequired } : {}),
    ...(body.involvedRoleIds !== undefined ? { involvedRoleIds: body.involvedRoleIds } : {}),
    ...(body.requiredRoleIds !== undefined ? { requiredRoleIds: body.requiredRoleIds } : {}),
    ...(body.surfaces !== undefined ? { surfaces: body.surfaces } : {}),
    ...(body.isUnique !== undefined ? { isUnique: body.isUnique } : {}),
    ...(body.isSearchable !== undefined ? { isSearchable: body.isSearchable } : {}),
    ...(body.groupKey !== undefined ? { groupKey: body.groupKey } : {}),
    ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
    ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
  });
  return toProfileFieldDTO(updated);
}

/** Soft off: the field leaves the editor, the answers stay where they are. */
export async function deactivateProfileFieldDef(id: string): Promise<ProfileFieldDTO> {
  const existing = await findProfileFieldById(id);
  if (!existing) throw new NotFoundError({ messageKey: "profile_field.not_found" });
  return toProfileFieldDTO(await updateProfileField(id, { isActive: false }));
}

/**
 * Delete a definition — refused while anybody still answers it.
 *
 * The documented answer to T34.5a's AC4, and it is "refuse", not "orphan with a
 * force flag". The values live in a shared JSONB bag where an orphan is
 * invisible: nothing lists it, nothing validates it, and the only way anyone
 * learns it is there is a later definition claiming the same key and inheriting
 * somebody's old answer. Deactivation already covers the real need — retire the
 * question, keep the answers — so deletion is reserved for a definition nobody
 * ever answered.
 */
export async function deleteProfileFieldDef(id: string): Promise<void> {
  const existing = await findProfileFieldById(id);
  if (!existing) throw new NotFoundError({ messageKey: "profile_field.not_found" });

  const held = await countUsersHoldingProfileValue(existing.key);
  if (held > 0) {
    throw new BadRequestError({
      messageKey: "profile_field.still_answered",
      params: { count: held, label: existing.label },
    });
  }

  if (existing.isUnique) await dropUniqueProfileIndex(existing.key);
  await deleteProfileField(id);
}
