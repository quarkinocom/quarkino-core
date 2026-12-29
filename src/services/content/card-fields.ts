import type { ContentFieldType } from "../../generated/prisma/client.js";
import {
  findContentTypeNamedFields,
  type ContentTypeNamedFields,
  type ContentTypeWithFields,
} from "../../repositories/content/content-type.repository.js";
import { readContentTypeConfig } from "../../models/content/content-relations.config.js";
import { withheldFromPublic } from "./entry-field-access.js";
import { resolveFields } from "./entry-mappers.js";

/**
 * The fields a product type's list card carries (`config.card.fields`).
 *
 * A card is read twenty-four at a time, so it carries what a type names and
 * nothing else: a selling unit, a badge, the collection a product sits in. The
 * product's page is where its whole document is read.
 *
 * Three rules decide what may be named, the same at configuration and at read:
 *
 *  - **a value the card can carry by itself.** Text, numbers, choices, dates,
 *    a URL, and a REFERENCE, which is resolved to the published entry's
 *    `{id, type, slug, title}` in the one batched read the card's brand
 *    already costs. Not media (a card has its own picture), a group, an album,
 *    a taxonomy or rich text, which each cost a read or a body of their own.
 *  - **a field the public reader may read.** One with a read permission is an
 *    operators' field (F-053), and the card is a public read.
 *  - **a field no entitlement gates.** A members-only field is absent from the
 *    product's page for a guest; a card cannot gate it per reader without a
 *    second resolution per page, so it does not carry one at all.
 *
 * A field that stops satisfying them (its permission was set later, it was
 * detached or switched off) drops off the card on the next read rather than
 * failing it.
 */
export const CARD_FIELD_TYPES: ReadonlySet<ContentFieldType> = new Set<ContentFieldType>([
  "TEXT",
  "TEXTAREA",
  "NUMBER",
  "BOOLEAN",
  "DATE",
  "SELECT",
  "MULTISELECT",
  "URL",
  "REFERENCE",
]);

/**
 * The field-config key a membership gate is declared under. The membership
 * module reads it (`FIELD_ENTITLEMENT_CONFIG` in its content gate); content
 * only needs to see that one is there, so it names the key rather than
 * depending on a module an instance may switch off.
 */
const FIELD_ENTITLEMENT_CONFIG = "requiresEntitlement";

/** Why a named field may not be on a card. */
export type CardFieldRefusal = "unknown" | "type" | "not_public";

/** A field a card may carry, in the order the type's config names it. */
export interface CardField {
  key: string;
  type: ContentFieldType;
}

/** Whether one named field of `type` may be on its card: null when it may. */
export function cardFieldRefusal(
  type: Pick<ContentTypeWithFields, "fields">,
  key: string,
): CardFieldRefusal | null {
  const index = type.fields.findIndex((assignment) => assignment.field.key === key);
  if (index < 0 || !type.fields[index]!.field.isActive) return "unknown";
  const field = resolveFields(type)[index]!;
  if (!CARD_FIELD_TYPES.has(field.type)) return "type";
  const gated = (field.config as Record<string, unknown> | null | undefined)?.[
    FIELD_ENTITLEMENT_CONFIG
  ];
  if (withheldFromPublic([field]).has(key) || (typeof gated === "string" && gated.trim() !== "")) {
    return "not_public";
  }
  return null;
}

const namedOnCard = (config: unknown): readonly string[] =>
  readContentTypeConfig(config).card?.fields ?? [];

/**
 * The fields the type's card carries now, dropping any that no longer may. Read
 * on every list, so a field withdrawn from the public is off the next card.
 */
export async function findCardFields(typeKey: string): Promise<CardField[]> {
  return cardFieldsOf(await findContentTypeNamedFields(typeKey, namedOnCard));
}

function cardFieldsOf(type: ContentTypeNamedFields | null): CardField[] {
  if (!type) return [];
  const named = namedOnCard(type.config);
  if (named.length === 0) return [];
  const byKey = new Map(resolveFields(type).map((field) => [field.key, field]));
  return named.flatMap((key) =>
    cardFieldRefusal(type, key) === null ? [{ key, type: byKey.get(key)!.type }] : [],
  );
}
