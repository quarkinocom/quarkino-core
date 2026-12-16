/**
 * A field's GROUP, as something a panel can render (M58 T58.7, #175).
 *
 * `ProfileFieldDefinition.groupKey` has existed since M34 as a bare nullable
 * string with the comment _"T34.5c makes it a tab"_, and `ContentTypeField.group`
 * is the same string one surface over. Neither has a label, an order or a
 * translation, so a panel cannot render a tab from either without inventing all
 * three — and two panels would invent them differently.
 *
 * ## Declared in code, with message keys
 *
 * A group is a small closed vocabulary, like a capability or a notification
 * group, and it is declared the way those are: a key, a MESSAGE key, and an
 * order. That is what AC 3 asks for — the label resolves through the catalogue
 * every other declared vocabulary uses, and `en` and `fa` both carry every key,
 * which a `message-catalog` test already enforces for the whole catalogue.
 *
 * The alternative — a `FieldGroup` table with a translatable label — would put
 * the group's own copy in the translation store beside the FIELD labels, which
 * is a second i18n path for one screen. An instance that needs a group of its
 * own adds a catalogue entry, exactly as it does to add a capability.
 *
 * ## Everything unassigned lands in a DECLARED group
 *
 * AC 2, and it is not a formality: a definition with no `groupKey` used to sort
 * into an accidental `null` bucket whose position depended on sort stability,
 * so the "ungrouped" tab moved between requests. {@link DEFAULT_FIELD_GROUP} is
 * a real member with a real order, and an unassigned field is IN it rather than
 * outside every group.
 */

export interface FieldGroupDefinition {
  /** Stable machine key. Stored on the definition; never translated. */
  key: string;
  /** The catalogue key its label resolves through (AC 3). */
  messageKey: string;
  /** Where the tab sits. Ties are broken by `key` — see {@link orderGroups}. */
  order: number;
}

export const DEFAULT_FIELD_GROUP = "general";

/**
 * The declared groups.
 *
 * Orders are spaced by ten so a group can be inserted between two without
 * renumbering the rest — renumbering is how a list of this kind acquires a
 * migration nobody expected.
 */
export const FIELD_GROUPS: readonly FieldGroupDefinition[] = [
  { key: "general", messageKey: "field_group.general", order: 10 },
  { key: "contact", messageKey: "field_group.contact", order: 20 },
  { key: "address", messageKey: "field_group.address", order: 30 },
  { key: "billing", messageKey: "field_group.billing", order: 40 },
  { key: "preferences", messageKey: "field_group.preferences", order: 50 },
  { key: "internal", messageKey: "field_group.internal", order: 60 },
];

const BY_KEY = new Map(FIELD_GROUPS.map((group) => [group.key, group]));

/**
 * The group a definition belongs to.
 *
 * An unknown key resolves to the default rather than being invented on the fly:
 * a group with no declared label is a tab a panel would have to name itself,
 * which is the state this task exists to end. A stored key that no longer
 * exists therefore degrades to "general" instead of disappearing.
 */
export function groupFor(groupKey: string | null | undefined): FieldGroupDefinition {
  const found = groupKey ? BY_KEY.get(groupKey) : undefined;
  return found ?? BY_KEY.get(DEFAULT_FIELD_GROUP)!;
}

/**
 * The groups these fields actually occupy, ordered.
 *
 * 🔴 AC 5 — derived from the fields that SURVIVED, so a group whose every field
 * is hidden by a condition (T58.2) or withheld by a permission (T58.3) is not
 * offered as an empty tab. The panel is handed the tabs it can draw, not the
 * tabs the instance declared.
 *
 * 🔴 AC 4 — the tie is broken by `key`, declared rather than left to sort
 * stability. Two groups with the same order is not a total order, and this
 * repository has paid for an untied sort twice (#696, #697); a tab strip that
 * reordered itself between requests is exactly that bug where a user can see
 * it.
 */
export function orderGroups(
  groupKeys: Iterable<string | null | undefined>,
): FieldGroupDefinition[] {
  const present = new Map<string, FieldGroupDefinition>();
  for (const key of groupKeys) {
    const group = groupFor(key);
    present.set(group.key, group);
  }
  return [...present.values()].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}
