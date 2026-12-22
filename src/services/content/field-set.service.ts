import {
  assertMembersWellFormed,
  assertNoRetypedMembers,
  assertSetUsableOnSurface,
  diffFieldSetMembers,
  membersAsItemFields,
  parseFieldSetMembers,
  type FieldSetMember,
} from "../fields/field-set.js";
import {
  createFieldSet,
  deleteFieldSet,
  findFieldSetById,
  findFieldSetByKey,
  listFieldSets,
} from "../../repositories/fields/field-set.repository.js";
import {
  countDefinitionsUsingSet,
  findContentFieldsUsingSet,
  findSpecKeysUsingSet,
  formKeysOfSpecKeys,
} from "../../repositories/content/field-set-usage.repository.js";
import { countSpecValuesHoldingItemMember } from "../../repositories/spec/spec.repository.js";
import { countEntriesHoldingItemField } from "../../repositories/content/content-field.repository.js";
import { countAttachmentsHoldingMetadata } from "../../repositories/media/attachment.repository.js";
import { groupsBoundTo } from "../media/attachments/groups.js";
import { prisma } from "../../database/prisma.js";
import { pageMeta } from "../../utils/pagination.js";
import { fieldSetListContract } from "../../models/content/field-set.schemas.js";
import { listDateContext } from "../settings/report-settings.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { FieldSurface } from "../fields/types.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { bustTypesAttaching } from "./field-cache.js";
import { refreshSpecForm } from "../spec/spec-refresh.js";
import { validateFieldConfig } from "./config-validation.js";
import { assertFieldTargetsExist } from "./field-targets.js";
import type { ContentFieldType } from "../../generated/prisma/enums.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";

/**
 * Creating, changing and applying a named shape (M58 T58.4, #193).
 *
 * The pure half — what a member is, whether a set fits a surface, what one edit
 * did — is in `field-set.ts`. This file is the half that touches rows: it
 * applies a set into the definitions that name it, and it enforces the two
 * evolution rules at the moment a set changes, which is the only moment an
 * operator is present to read a refusal.
 *
 * ## Which config key a set is applied to
 *
 * A GROUP declares `subFields`; an ALBUM or GALLERY declares `itemFields`. Both
 * are the same capability under two names (`declaredItemKeys` in
 * `content-field-admin.service.ts` already reads both), so the slot is chosen
 * from the owning definition's type rather than declared on the set — a set is
 * a shape, and it should not have to know what kind of container is holding it.
 */

/** Which `config` key this type keeps its members under. Null: it holds none. */
export function itemSlotFor(type: string): "subFields" | "itemFields" | null {
  const key = type.toUpperCase();
  if (key === "GROUP") return "subFields";
  if (key === "ALBUM" || key === "GALLERY") return "itemFields";
  return null;
}

export interface FieldSetDTO {
  id: string;
  key: string;
  name: string;
  description: string | null;
  members: FieldSetMember[];
  isActive: boolean;
  /** How many definitions have applied it — what an operator needs before editing. */
  usedBy: number;
}

async function toDTO(row: {
  id: string;
  key: string;
  name: string;
  description: string | null;
  members: unknown;
  isActive: boolean;
}): Promise<FieldSetDTO> {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    members: parseFieldSetMembers(row.members),
    isActive: row.isActive,
    usedBy: (await countDefinitionsUsingSet(row.key)) + groupsBoundTo(row.key).length,
  };
}

/**
 * A field set is the instance's, so only the instance creates, changes or
 * deletes one (#1449, the rule of #1448).
 *
 * A set has no organisation, and an edit re-applies it, in one transaction, to
 * every content field definition and spec key that uses it: the instance-wide
 * rows #1448 put out of a tenant's reach, reached a second way. Creating or
 * deleting one claims or frees a key of the instance. So each asks what the
 * definitions ask: acting in the root organisation, or holding the permission
 * with `:all_orgs`.
 */
const FIELD_SETS_ARE_THE_INSTANCES = "field_set.sets_are_the_instances";

export async function listFieldSetsForAdmin(includeInactive = false, query: ListQueryInput = {}) {
  // The civil-day context only when the caller named a calendar (T62.3): the
  // instance's reporting settings are a read, and a grid that never asks for a
  // Persian date should not pay for one.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = fieldSetListContract.resolve(query, dateContext);
  const { rows, total } = await listFieldSets(includeInactive, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { fieldSets: await Promise.all(rows.map(toDTO)), ...pageMeta(total, page) };
}

export async function getFieldSetForAdmin(id: string): Promise<FieldSetDTO> {
  const row = await findFieldSetById(id);
  if (!row) throw new NotFoundError({ messageKey: "field_set.not_found" });
  return toDTO(row);
}

export interface FieldSetInput {
  key?: string;
  name?: string;
  description?: string | null;
  members?: unknown;
  isActive?: boolean;
}

export async function createFieldSetForAdmin(
  body: FieldSetInput & { key: string; name: string },
  reach: OrgReach,
): Promise<FieldSetDTO> {
  assertSpeaksForTheInstance(reach, FIELD_SETS_ARE_THE_INSTANCES);
  const members = parseFieldSetMembers(body.members ?? []);
  assertMembersWellFormed(members);
  await assertMembersConfigValid(members);
  try {
    const created = await createFieldSet({
      key: body.key,
      name: body.name,
      description: body.description ?? null,
      members: members as unknown as never,
      isActive: body.isActive ?? true,
    });
    return await toDTO(created);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "field_set.key_exists" });
    throw error;
  }
}

/**
 * Change a set, and re-apply it everywhere it is used (T58.4 AC 3, AC 4).
 *
 * The order matters and is the whole safety story: the two refusals run BEFORE
 * anything is written, so a set edit either lands completely or not at all —
 * a half-applied shape would leave two definitions of one field, which is the
 * condition this task exists to end.
 */
export async function updateFieldSetForAdmin(
  id: string,
  body: FieldSetInput & { force?: boolean },
  reach: OrgReach,
  actorId?: string | null,
): Promise<FieldSetDTO> {
  assertSpeaksForTheInstance(reach, FIELD_SETS_ARE_THE_INSTANCES);
  const existing = await findFieldSetById(id);
  if (!existing) throw new NotFoundError({ messageKey: "field_set.not_found" });

  const before = parseFieldSetMembers(existing.members);
  const after = body.members === undefined ? before : parseFieldSetMembers(body.members);
  assertMembersWellFormed(after);
  if (body.members !== undefined) await assertMembersConfigValid(after);

  const change = diffFieldSetMembers(before, after);
  // 🔴 AC 4 first, and with no force path. A retype leaves the values reachable
  // and meaning something else, which nothing downstream would report.
  assertNoRetypedMembers(existing.key, change);

  const owners = await findContentFieldsUsingSet(existing.key);
  const specKeys = await findSpecKeysUsingSet(existing.key);
  const bound = groupsBoundTo(existing.key);

  // A group binds the set by its KEY, in code, and refuses every upload once
  // the set it names is missing or retired (#1323). So neither may happen
  // through this door while a group binds it.
  const rekeyed = body.key !== undefined && body.key !== existing.key;
  const retired = body.isActive === false && existing.isActive;
  if (bound.length > 0 && (rekeyed || retired)) throw boundToGroups(bound);

  // A member the set no longer has must still be usable on every surface the
  // set already reaches — checked before the removal rule, because a set that
  // cannot be applied at all is a clearer refusal than one that can be applied
  // to nothing.
  if (owners.length > 0) assertSetUsableOnSurface(existing.key, after, "content");
  if (specKeys.length > 0) assertSetUsableOnSurface(existing.key, after, "spec");

  // AC 3's removal half, through the rule a hand-edited item field already
  // obeys: refused when values exist, forced explicitly, audited when forced.
  // The values are RETAINED and become unreachable — a member removed by
  // mistake must not take the data with it.
  const destructive: string[] = [];
  for (const owner of owners) {
    for (const memberKey of change.removed) {
      const affected = await countEntriesHoldingItemField(owner.key, memberKey);
      if (affected === 0) continue;
      if (!body.force) {
        throw new ConflictError({
          messageKey: "field_set.member_has_values",
          params: { member: memberKey, field: owner.key, count: affected },
        });
      }
      destructive.push(`${owner.key}.${memberKey}`);
    }
  }

  // F-176: a spec key that carries the set holds its answers in `spec_values`,
  // one list of items per entry. The loop above walked content fields only, so a
  // member removed from a set a product sheet uses took the answers with it,
  // without a count and without a force.
  for (const specKey of specKeys) {
    for (const memberKey of change.removed) {
      const affected = await countSpecValuesHoldingItemMember(specKey.id, [memberKey]);
      if (affected === 0) continue;
      if (!body.force) {
        throw new ConflictError({
          messageKey: "field_set.member_has_values",
          params: { member: memberKey, field: specKey.key, count: affected },
        });
      }
      destructive.push(`spec.${specKey.key}.${memberKey}`);
    }
  }

  // The same rule for what a bound group's attachments hold (#1323): a member
  // their metadata carries is removed only with `force`, and the values stay.
  for (const { type, group } of bound) {
    for (const memberKey of change.removed) {
      const affected = await countAttachmentsHoldingMetadata(type, group, memberKey);
      if (affected === 0) continue;
      if (!body.force) {
        throw new ConflictError({
          messageKey: "field_set.member_has_values",
          params: { member: memberKey, field: `${type}.${group}`, count: affected },
        });
      }
      destructive.push(`${type}.${group}.${memberKey}`);
    }
  }

  // 🔴 The rename loses at the same index the create loses at, and answered
  // **500** (#954): `createFieldSetForAdmin` translates the unique violation and
  // this path never did, so an operator renaming `contact` onto `address` was
  // told "Something went wrong" for an ordinary mistake, and the log carried a
  // Prisma stack for it. The route declared 409 the whole time.
  //
  // The catch is OUTSIDE the transaction, so the rollback is complete before
  // the answer is built: the set and every owner it re-applies to move together
  // or not at all, which is the property this function's header is about.
  // `FieldSet.key` is the model's only unique index, so the wide predicate says
  // what the narrow one would — and it is the predicate the create path uses,
  // which is the point: one collision, one answer.
  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
      const row = await tx.fieldSet.update({
        where: { id },
        data: {
          ...(body.key !== undefined ? { key: body.key } : {}),
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.members !== undefined ? { members: after as unknown as never } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
      });
      for (const owner of owners) {
        const slot = itemSlotFor(owner.type);
        if (!slot) {
          // F-349: retyped away from GROUP, ALBUM or GALLERY, it holds no
          // members and has nothing to follow. Its pointer is cleared, so it
          // does not name a key that is about to stop existing, nor block the
          // set's deletion.
          await tx.contentFieldDefinition.update({
            where: { id: owner.id },
            data: { fieldSetKey: null },
          });
          continue;
        }
        const config = { ...(asRecord(owner.config) ?? {}) };
        config[slot] = membersAsItemFields(after);
        await tx.contentFieldDefinition.update({
          where: { id: owner.id },
          data: {
            config: config as Prisma.InputJsonValue,
            ...(body.key !== undefined ? { fieldSetKey: body.key } : {}),
          },
        });
      }
      for (const key of specKeys) {
        const config = { ...(asRecord(key.config) ?? {}) };
        config.subFields = membersAsItemFields(after);
        await tx.specKey.update({
          where: { id: key.id },
          data: {
            config: config as Prisma.InputJsonValue,
            ...(body.key !== undefined ? { fieldSetKey: body.key } : {}),
          },
        });
      }
      return row;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "field_set.key_exists" });
    throw error;
  }

  if (destructive.length > 0) {
    // Only reachable with `force`: without it the loop above threw. The entry is
    // what makes an irreversible act answerable to somebody.
    await recordAudit({
      actorId,
      action: AuditAction.ContentItemFieldRemoved,
      // F-348: the set is what changed, so the set is the target.
      targetType: AuditTargetType.FieldSet,
      targetId: updated.id,
      metadata: { fieldSetKey: updated.key, removed: destructive, forced: true },
    });
  }
  // F-347: every page and facet composed from a field that follows the set
  // shows its members, as an edit to the field itself would have refreshed.
  for (const owner of owners) await bustTypesAttaching(owner.id);
  for (const formKey of await formKeysOfSpecKeys(specKeys.map((k) => k.id))) {
    await refreshSpecForm(formKey);
  }
  return toDTO(updated);
}

/** The refusal for a set a declared attachment group binds, naming the groups. */
/**
 * Each member is held to the config rules a hand-written definition meets
 * (F-350): the loop that writes a set's members into its owners never called
 * `validateFieldConfig`, and creating a set checked keys only, so a SELECT with
 * no options was stored and then copied into every field that applies the set.
 */
async function assertMembersConfigValid(members: readonly FieldSetMember[]): Promise<void> {
  for (const [index, member] of members.entries()) {
    const at = `members[${index}].config`;
    const config = validateFieldConfig(
      member.type as ContentFieldType,
      member.config ?? null,
      2,
      at,
    );
    await assertFieldTargetsExist(config, at);
  }
}

function boundToGroups(bound: readonly { type: string; group: string }[]): ConflictError {
  return new ConflictError({
    messageKey: "field_set.bound_to_group",
    params: { groups: bound.map(({ type, group }) => `${type}.${group}`).join(", ") },
  });
}

export async function deleteFieldSetForAdmin(id: string, reach: OrgReach): Promise<void> {
  assertSpeaksForTheInstance(reach, FIELD_SETS_ARE_THE_INSTANCES);
  const existing = await findFieldSetById(id);
  if (!existing) throw new NotFoundError({ messageKey: "field_set.not_found" });
  // Before the definitions: a bound set cannot be freed by unlinking anything,
  // and the other message tells the operator to try (#1323).
  const bound = groupsBoundTo(existing.key);
  if (bound.length > 0) throw boundToGroups(bound);
  const used = await countDefinitionsUsingSet(existing.key);
  if (used > 0) {
    // The definitions keep the members they were given — deleting the set would
    // leave them pointing at nothing, and pretending they were hand-written is
    // worse than saying no.
    throw new ConflictError({ messageKey: "field_set.in_use", params: { count: used } });
  }
  await deleteFieldSet(id);
}

/**
 * Apply a set to a definition being written (T58.4 AC 2, AC 5).
 *
 * Returns the config to store. Refuses when:
 *   - the set does not exist or is retired;
 *   - a member's type is not accepted on this surface — naming the member and
 *     the type, because "not allowed here" leaves an operator to work out which
 *     of eight members is the problem;
 *   - the definition ALSO declares members of its own. Two sources for one slot
 *     is the collision AC 5 is about, and it is refused with both named rather
 *     than resolved by a precedence rule nobody would remember.
 */
export async function applyFieldSetToConfig(
  fieldSetKey: string | null | undefined,
  type: string,
  config: Record<string, unknown> | null,
  surface: FieldSurface,
): Promise<Record<string, unknown> | null> {
  if (!fieldSetKey) return config;

  const slot = itemSlotFor(type);
  if (!slot) {
    throw new BadRequestError({
      messageKey: "field_set.type_holds_no_members",
      params: { type },
    });
  }

  const set = await findFieldSetByKey(fieldSetKey);
  // Named in the body, so 422 with the field (#932). The three `NotFoundError`
  // sites for this same key above are the type's own id in the PATH, which is
  // the other side of the split and stays a 404.
  if (!set || !set.isActive) {
    throw new ValidationError(
      { fieldSetKey: "field_set.not_found" },
      { messageKey: "field_set.not_found" },
    );
  }

  const declared = config?.[slot];
  if (Array.isArray(declared) && declared.length > 0) {
    throw new ConflictError({
      messageKey: "field_set.both_sources",
      params: { set: fieldSetKey, slot },
    });
  }

  const members = parseFieldSetMembers(set.members);
  assertSetUsableOnSurface(fieldSetKey, members, surface);
  return { ...(config ?? {}), [slot]: membersAsItemFields(members) };
}

/** A duplicate `key` — the only unique constraint a field set has. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
