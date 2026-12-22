import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../authz/scope.js";
import type { prisma } from "../../database/prisma.js";
import { ConflictError } from "../../utils/app-error.js";
import type { ResolvedContentField } from "../../models/content/field.types.js";

/**
 * Fields that belong to the THING, not to the language it is described in
 * (#533).
 *
 * A product's reference code is the case that forced this: the English row and
 * the Persian row are the same product, so they are the same code. Before this,
 * `reference` had a plain unique index on `entries((data->>'reference'))` scoped
 * by neither locale nor translation group, so a product carrying a reference
 * could not be translated at all — and the seed died on it, on every fresh
 * instance.
 *
 * Two rules, declared per field in its `config`:
 *
 * - **`shared`** — one value per translation group. Writing it on any sister
 *   writes it on all of them, so the value cannot drift between languages by
 *   editing one side. The value stays MIRRORED into each sister's `data` rather
 *   than living in one place, because every read path already reads it from
 *   there — including the checkout snapshot that stamps the code onto an order
 *   line, which is not a path to make cleverer for the sake of normal form.
 *
 * - **`unique`** — no two distinct things carry the same value, enforced by the
 *   primary key of `EntryFieldClaim`. A check-then-write could lose a race; a
 *   primary key cannot.
 */

export interface SharedFieldSpec {
  key: string;
  unique: boolean;
}

/** The shared fields of a content type, with whether each is also unique. */
export function sharedFieldsOf(fields: ResolvedContentField[]): SharedFieldSpec[] {
  return fields
    .filter((field) => field.config?.shared === true)
    .map((field) => ({ key: field.key, unique: field.config?.unique === true }));
}

/** A claimable value: a non-empty string. Anything else is not claimed. */
function claimable(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

type Tx = Pick<typeof prisma, "entryFieldClaim" | "entry">;

/**
 * Take (or keep) this group's claim on every unique shared value in `data`.
 *
 * Re-claiming a value the same group already holds is a no-op, so saving an
 * entry twice is fine. Another group holding it is a 409 naming the field —
 * translated into a domain error rather than surfacing a Prisma constraint name
 * to the caller.
 */
export async function claimSharedValues(
  tx: Tx,
  input: {
    fields: SharedFieldSpec[];
    data: Record<string, unknown>;
    translationGroupId: string;
    /**
     * The ACTING organisation (M33 T33.5a). A claim is unique within one
     * organisation, not across the instance — otherwise the 409 below tells the
     * caller that some other tenant holds the code, which is the disclosure the
     * re-key removed.
     */
    organizationId: string;
  },
): Promise<void> {
  for (const field of input.fields) {
    if (!field.unique) continue;
    const value = claimable(input.data[field.key]);
    if (value === null) continue;

    const existing = await tx.entryFieldClaim.findUnique({
      where: {
        organizationId_fieldKey_value: {
          organizationId: input.organizationId,
          fieldKey: field.key,
          value,
        },
      },
    });
    if (existing) {
      if (existing.translationGroupId === input.translationGroupId) continue;
      throw new ConflictError({
        messageKey: "entry.shared_field_value_taken",
        params: { field: field.key, value },
      });
    }
    try {
      await tx.entryFieldClaim.create({
        data: {
          organizationId: input.organizationId,
          fieldKey: field.key,
          value,
          translationGroupId: input.translationGroupId,
        },
      });
    } catch {
      // Lost the race between the read above and this insert — which is exactly
      // what the primary key is for. The winner keeps it; this caller is told.
      throw new ConflictError({
        messageKey: "entry.shared_field_value_taken",
        params: { field: field.key, value },
      });
    }
  }
}

/**
 * Release claims this group no longer holds — a value that was cleared or
 * changed. Called after the write, so a failed save never frees a live code.
 */
export async function releaseStaleClaims(
  tx: Tx,
  input: {
    fields: SharedFieldSpec[];
    data: Record<string, unknown>;
    translationGroupId: string;
    organizationId: string;
  },
): Promise<void> {
  const keep = new Set<string>();
  for (const field of input.fields) {
    if (!field.unique) continue;
    const value = claimable(input.data[field.key]);
    if (value !== null) keep.add(`${field.key} ${value}`);
  }
  // Scoped to the acting organisation as well as the group: releasing by group
  // alone would let a write in one organisation free a claim held in another,
  // if a group were ever shared across the two.
  const held = await tx.entryFieldClaim.findMany({
    where: {
      translationGroupId: input.translationGroupId,
      ...whereForOrg("own_org", input.organizationId),
    },
  });
  for (const claim of held) {
    if (keep.has(`${claim.fieldKey} ${claim.value}`)) continue;
    await tx.entryFieldClaim.delete({
      where: {
        organizationId_fieldKey_value: {
          organizationId: claim.organizationId,
          fieldKey: claim.fieldKey,
          value: claim.value,
        },
      },
    });
  }
}

/**
 * Copy every shared value onto the group's other rows, so all languages agree.
 *
 * This is what makes `shared` structural rather than a promise: an operator who
 * edits the code on the Persian row changes it for the product, because there is
 * no such thing as the Persian code.
 */
export async function mirrorSharedValues(
  tx: Tx,
  input: {
    fields: SharedFieldSpec[];
    data: Record<string, unknown>;
    translationGroupId: string;
    exceptEntryId: string;
    /**
     * The acting organisation (M33 T33.5c). A translation group belongs to one
     * organisation, so this narrowing should never change the result — which is
     * exactly why it is here. The write below copies a value onto every sister
     * row it finds, and a group that ever spanned two organisations would have
     * this function editing the other one's content, silently and in bulk.
     * `releaseStaleClaims` guards the same hypothetical for the same reason.
     */
    organizationId: string;
  },
): Promise<void> {
  if (input.fields.length === 0) return;
  const sisters = await tx.entry.findMany({
    where: {
      translationGroupId: input.translationGroupId,
      id: { not: input.exceptEntryId },
      deletedAt: null,
      ...whereForOrg("own_org", input.organizationId),
    },
    select: { id: true, data: true },
  });
  if (sisters.length === 0) return;

  for (const sister of sisters) {
    const current = (sister.data ?? {}) as Record<string, unknown>;
    const next = { ...current };
    let changed = false;
    for (const field of input.fields) {
      const value = input.data[field.key];
      if (JSON.stringify(next[field.key]) === JSON.stringify(value)) continue;
      if (value === undefined) delete next[field.key];
      else next[field.key] = value;
      changed = true;
    }
    if (changed) {
      await tx.entry.update({
        where: { id: sister.id },
        data: { data: next as Prisma.InputJsonValue },
      });
    }
  }
}

/**
 * The values a NEW sister must inherit — the whole point of a shared field is
 * that a translation does not get to invent its own.
 */
export function inheritSharedValues(
  fields: SharedFieldSpec[],
  source: Record<string, unknown>,
  target: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...target };
  for (const field of fields) {
    if (source[field.key] !== undefined) next[field.key] = source[field.key];
  }
  return next;
}

/**
 * Hand every claim a group holds to another group (F-401): two groups became one, and the
 * entries of the one that went must find their own codes still held by their own group.
 * Claims are keyed by value, so this moves a row and never makes a second.
 */
export async function moveClaims(
  tx: Pick<typeof prisma, "entryFieldClaim">,
  input: { organizationId: string; fromGroupId: string; toGroupId: string },
): Promise<number> {
  const { count } = await tx.entryFieldClaim.updateMany({
    where: { organizationId: input.organizationId, translationGroupId: input.fromGroupId },
    data: { translationGroupId: input.toGroupId },
  });
  return count;
}

/** Release every claim a group holds (F-403): its last live entry went to the trash. */
export async function releaseGroupClaims(
  tx: Pick<typeof prisma, "entryFieldClaim">,
  input: { organizationId: string; translationGroupId: string },
): Promise<number> {
  const { count } = await tx.entryFieldClaim.deleteMany({
    where: { organizationId: input.organizationId, translationGroupId: input.translationGroupId },
  });
  return count;
}
