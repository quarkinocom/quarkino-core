import { findFieldSetByKey } from "../../../repositories/fields/field-set.repository.js";
import { parseFieldSetMembers } from "../../fields/field-set.js";
import { resolveHiddenFields, validateFieldValue } from "../../fields/validate.js";
import { toRegistryKey } from "../../fields/legacy.js";
import { fieldSetKeyFor } from "./groups.js";
import { ValidationError } from "../../../utils/app-error.js";
import type { FieldSpec } from "../../fields/types.js";

/**
 * What an attachment's metadata IS, and the one thing that checks it
 * (M60 T60.10, #211).
 *
 * ## The whole point of the task, in one sentence
 *
 * A "photographer" on a gallery item and a "photographer" on an attachment are
 * ONE mechanism. The tempting shape is a small validator here that reads a few
 * member types and checks a few values — a day's work, and by the end of it the
 * instance has two field engines that agree until the day one of them gains a
 * type, a coercion rule or an empty-value policy. So there is no validation in
 * this file: it resolves a shape and hands every value to
 * {@link validateFieldValue}, the same function a content item's fields, a form
 * submission, a spec sheet, a setting and a profile field all go through.
 *
 * `test/unit/attachment-metadata.test.ts` asserts that structurally — the
 * justification for this task is "one mechanism", and a second validator would
 * leave the justification unmet while every behavioural test passed.
 *
 * ## Two kinds of owner, again
 *
 * `groups.ts` already splits owner types into static and dynamic, and the same
 * split decides where a metadata shape comes from:
 *
 * - **static** (`claim_item`, `case`, `ugc_post`, `term`, `menu_item`,
 *   `inventory_item`) — the group's field set is declared in `groups.ts`, and
 *   this module validates against it on write.
 * - **dynamic** (`entry`) — the shape is the content field's own `fieldSetKey`,
 *   and the values were already validated by the engine when the ENTRY was
 *   written. Content's `attachment-mirror.ts` copies them across;
 *   re-validating a mirror against a shape read a second time would be a
 *   second opinion about the same fact, and the day the two disagreed the
 *   mirror would refuse to reflect something the source had already accepted.
 */

/**
 * A set's members as engine specs.
 *
 * `toRegistryKey` because a stored member may name a legacy enum — the mistake
 * that made M35's spec GROUP unreachable was exactly this conversion missing on
 * one surface and present on the other.
 *
 * `onEmpty: "omit"` is the one deliberate choice here, and it is a choice about
 * STORAGE rather than about validation. The engine's default writes `null` for
 * an unanswered optional field, which is right where the record has a column
 * per field; this record is a JSON blob on an index row, and writing three
 * nulls for a certificate nobody described turns `{}` — "nothing was said" —
 * into a claim that three specific things are known to be absent. It also keeps
 * AC 5 literally true: a row written before the binding existed still reads
 * back as it was written.
 */
export function specsForMembers(members: ReturnType<typeof parseFieldSetMembers>): FieldSpec[] {
  return members.map((member) => ({
    key: member.key,
    label: member.label,
    type: toRegistryKey(member.type),
    required: member.required ?? false,
    config: member.config ?? null,
    visibleWhen: member.visibleWhen ?? null,
    onEmpty: "omit",
  }));
}

/**
 * The specs a group's attachments are validated against, or `null` for a group
 * that declares no shape.
 *
 * A binding naming a set nobody has created is a REFUSAL rather than an empty
 * shape. The alternative reads as "this group happens to have no members today"
 * and would accept anything, which is the declared-but-unenforced failure the
 * boot guard in `groups.ts` exists to prevent one level up.
 */
export async function metadataSpecsFor(
  type: string,
  group: string,
): Promise<readonly FieldSpec[] | null> {
  const setKey = fieldSetKeyFor(type, group);
  if (!setKey) return null;
  const row = await findFieldSetByKey(setKey);
  if (!row || !row.isActive) {
    throw new ValidationError(
      { group: "attachment.field_set_missing" },
      { messageKey: "attachment.field_set_missing", params: { group, fieldSet: setKey } },
    );
  }
  return specsForMembers(parseFieldSetMembers(row.members));
}

/**
 * Validate one attachment's metadata, returning what should be stored.
 *
 * Refuses with the ENGINE's message keys, not with keys invented here: AC 1
 * asks for "the registry's own error shape", and a bespoke message would be the
 * second validator wearing a different hat.
 */
export async function validateAttachmentMetadata(
  type: string,
  group: string,
  raw: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const values = raw ?? {};
  const specs = await metadataSpecsFor(type, group);

  if (!specs) {
    // AC 2 — "a group with no field-set: nothing changes", and `nothing
    // changes` is the operative half.
    //
    // 🔴 The task's premise is stale on one point and it matters here. Its Goal
    // says "today an attachment has no metadata at all"; `Attachment.metadata`
    // has existed since M36 T36.2b, content's `attachment-mirror.ts` fills it
    // with whatever an album item's field set hung off the reference, and two
    // tests written at that time assert the pass-through. So an unbound group's
    // values travel unchanged, exactly as they did yesterday.
    //
    // The tempting stricter reading — refuse metadata for a group that declares
    // no shape — was written first and rejected on the evidence: it fails
    // `attachments.test.ts` and `attachment-mirror.test.ts`, which are the
    // behaviour AC 2 promises not to change. Tightening a group is what BINDING
    // one is for, and it is a decision per group rather than a sweep.
    return values;
  }

  // Once, before any value is validated: a member may carry a condition, and a
  // hidden member's `required` does not apply (T58.2).
  const hidden = resolveHiddenFields(specs, values);
  const errors: Record<string, string> = {};
  const out: Record<string, unknown> = {};
  for (const spec of specs) {
    const outcome = validateFieldValue(spec, values[spec.key], { hidden });
    if (!outcome.ok) {
      errors[spec.key] = outcome.messageKey;
      continue;
    }
    if ("omit" in outcome) continue;
    out[spec.key] = outcome.value;
  }
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "attachment.metadata_invalid" });
  }
  return out;
}
