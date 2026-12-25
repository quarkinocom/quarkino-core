import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { fieldAccessForActor, fieldAccessForViewer } from "../authz/field-access.js";
import {
  FULL_FIELD_ACCESS,
  PUBLIC_FIELD_ACCESS,
  unreadableKeys,
  unwritableKeys,
} from "../fields/permission.js";
import { NOTHING_WITHHELD, resolveFields } from "./entry-mappers.js";
import type { FieldAccess, PermissionedField } from "../fields/permission.js";
import type { Viewer } from "../authz/visibility.js";

/**
 * Which of a content type's fields this reader may not see (M58 T58.3, #192).
 *
 * One function, and one place the answer is computed, so that every entry
 * response reaches the same verdict. A second derivation would be a second
 * chance to get it wrong, and the failure of a read check looks exactly like a
 * correct response — nothing 500s, nothing logs, the field is simply there.
 *
 * ## Why it costs nothing on the paths that do not need it
 *
 * A system path holds {@link FULL_FIELD_ACCESS} and returns immediately: the
 * publish scheduler resolves no permissions and runs no query. And a page of
 * entries resolves ONCE for the whole page rather than once per row, which is
 * the same rule M48 T48.2a set for entitlements and for the same reason.
 */
export async function withheldFields(
  contentTypeIds: readonly string[],
  access: FieldAccess,
): Promise<ReadonlySet<string>> {
  if (access === FULL_FIELD_ACCESS) return NOTHING_WITHHELD;
  const withheld = new Set<string>();
  for (const id of new Set(contentTypeIds)) {
    const type = await findContentTypeById(id);
    if (!type) continue;
    for (const key of unreadableKeys(resolveFields(type), access)) withheld.add(key);
  }
  return withheld;
}

/**
 * Which fields the PUBLIC reader may not see, for a type already in hand (F-053).
 *
 * The public read resolves its own fields and holds no permission, so it asks
 * the same question with the public access rather than going to the database
 * a second time for a type it has already loaded.
 */
export function withheldFromPublic(specs: readonly PermissionedField[]): ReadonlySet<string> {
  return unreadableKeys(specs, PUBLIC_FIELD_ACCESS);
}

/** The same, for a reader identified by a `Viewer`. */
export function withheldFieldsForViewer(
  contentTypeIds: readonly string[],
  viewer: Viewer | undefined,
): Promise<ReadonlySet<string>> {
  return withheldFields(contentTypeIds, fieldAccessForViewer(viewer));
}

/** The same, for the actor who invoked a write. A null actor is a system path. */
export async function withheldFieldsForActor(
  contentTypeId: string,
  actorId: string | null,
  organizationId: string,
): Promise<ReadonlySet<string>> {
  return withheldFields([contentTypeId], await fieldAccessForActor(actorId, organizationId));
}

/**
 * Which of a content type's fields this actor may not WRITE (T58.3 AC 2/AC 3).
 *
 * The read permission is the floor, so this set always contains the withheld
 * one: an actor who cannot see a field cannot be asked to preserve it, and the
 * write path carries its stored value forward untouched rather than letting the
 * actor's blind copy overwrite it.
 */
export async function unwritableFieldsForActor(
  contentTypeId: string,
  actorId: string | null,
  organizationId: string,
): Promise<ReadonlySet<string>> {
  const access = await fieldAccessForActor(actorId, organizationId);
  if (access === FULL_FIELD_ACCESS) return NOTHING_WITHHELD;
  const type = await findContentTypeById(contentTypeId);
  if (!type) return NOTHING_WITHHELD;
  return unwritableKeys(resolveFields(type), access);
}
