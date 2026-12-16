import { PUBLIC_FIELD_ACCESS, unreadableKeys } from "../../fields/permission.js";
import { resolveFields } from "../entry-mappers.js";
import type { ContentTypeWithFields } from "../../../repositories/content/content-type.repository.js";

/**
 * The field keys a content-list filter may name, for one content type (#933).
 *
 * ## Why this is its own function
 *
 * It used to be four lines inlined in `listPublishedEntries`, handed to a
 * MODULE-LEVEL seam (`withAllowedFilterFields`) that `content.filters.ts` read
 * back out while compiling. The seam was invisible at the call site, and two
 * callers missed it: `saveSearch` and `resolveSavedSearch` both compiled
 * outside the wrapper, so the allow-list was the empty set and **every** field
 * predicate was refused — at save, and for a row that already held one, at
 * every run — with `Unknown filter field`, for a field the type genuinely
 * declares and the public list filters on happily.
 *
 * A saved search could not hold a search.
 *
 * The seam is gone: the keys are a required part of the audience for any
 * content-type surface, so a caller that does not supply them does not compile.
 * This function is what they all supply.
 *
 * ## What is excluded, and why that is a boundary rather than a nicety
 *
 * Fields the PUBLIC reader cannot read. A filter on an unreadable field is an
 * ORACLE: without ever returning the value, a caller can binary-search it one
 * query at a time. The public reader's access is used even when the panel is
 * asking, because this path resolves no admin identity — `admin: true` says
 * the panel is asking, not WHO — and a filter vocabulary that widened on an
 * unauthenticated claim would be the disclosure the exclusion exists to stop.
 *
 * 🔒 Per content type (AC6). The set is derived from THIS type's fields, so a
 * saved search against one type cannot name a field of another — which is the
 * security question that was hiding inside an empty allow-list, because an
 * empty set refuses everything and looks safe while being broken.
 */
export function allowedFilterFieldKeys(type: ContentTypeWithFields): ReadonlySet<string> {
  const fields = resolveFields(type);
  const withheld = unreadableKeys(fields, PUBLIC_FIELD_ACCESS);
  return new Set(fields.filter((f) => !withheld.has(f.key)).map((f) => f.key));
}
