import { ValidationError } from "../../../utils/app-error.js";

/**
 * Which media roles a record may have (M36 T36.2a).
 *
 * This registry IS the feature. The precedent's `uploader_attachments.group` is
 * a bare indexed string with no constraint, and #49 records the consequence in
 * one sentence: the free-form group names "made the data unqueryable". Nobody
 * could ask for a product's gallery, because half the rows said `gallery`, some
 * said `images` and one said `Gallery `.
 *
 * So a group is declared, and an undeclared one is refused rather than stored.
 *
 * ## Two kinds of owner, and why
 *
 * Most owners have a fixed set the build knows: a UGC post has attachments, a
 * case has documents, a term has an image. Those are listed below.
 *
 * A content ENTRY does not, and cannot: its groups are the media field keys its
 * content type declares, and a type created through the API a moment ago has
 * whatever keys somebody just gave it. That is the same shape the permission
 * catalogue solves the same way — "content types are DATA, so their entries are
 * computed at read time from the rows" — so `entry` is declared `dynamic` and
 * the caller supplies the type's field keys as the closed set. Dynamic does not
 * mean unchecked: it means the set comes from the content model rather than
 * from this file.
 */

export interface OwnerTypeDef {
  /** Lower-snake, matching the model it names: `entry`, `ugc_post`, `case`. */
  key: string;
  /** The roles a record of this type may fill. Empty when `dynamic`. */
  groups: readonly string[];
  /**
   * The set comes from the content model rather than from here. The caller
   * passes the permitted keys; an undeclared one is still refused.
   */
  dynamic?: true;
  /**
   * The SHAPE a group's attachments carry, by field-set key (M60 T60.10, #211).
   *
   * A group without an entry here carries no metadata at all, and a caller that
   * sends some is refused rather than having it dropped — the same stance the
   * field engine takes about an unwritable field, and for the same reason: a
   * silently discarded value is a lost update the caller believes succeeded.
   *
   * ## Why this is code and the entry's is data
   *
   * A static owner type's groups are declared here, so their shapes are too;
   * an instance cannot add `claim_item.evidence` and should not be able to
   * re-shape it either. A content ENTRY is the opposite by construction — its
   * groups are the media field keys somebody just typed into a content type —
   * so its metadata shape is that field definition's own `fieldSetKey`, and it
   * is validated where the entry is written rather than where it is mirrored.
   * Declaring `fieldSets` on a dynamic owner type is refused by the boot guard
   * for exactly that reason.
   */
  fieldSets?: Readonly<Record<string, string>>;
  /**
   * 🔒 Groups whose metadata holds PERSONAL data (M60 T60.10 AC 4).
   *
   * Empty, and the emptiness is load-bearing: `personal-data.ts` classifies
   * `Attachment` as `holds: "none"`, and that argument is about `ownerId` —
   * no declared owner type is a person. Metadata is a second way for this row
   * to name one, and the map has no shape for a table that is personal only
   * when a sibling column says so.
   *
   * So the two are pinned to each other. `test/unit/attachment-metadata.test.ts`
   * refuses a name here while `personalData().Attachment.holds` is not
   * `"personal"` — a binding that would make the privacy map untrue fails the
   * build rather than shipping, and the conversation happens at that moment
   * instead of silently now.
   */
  personalMetadata?: readonly string[];
  /** Why this owner type exists, for whoever adds the next one. */
  reason: string;
}

/**
 * The owner type and group a return's evidence is filed under (#1022). Named
 * beside its declaration below because two units write and read it: commerce
 * files a claim's photographs under it, and the kernel's data export lists
 * them (M76 T76.2: the kernel imports no module).
 */
export const CLAIM_OWNER_TYPE = "claim";
export const CLAIM_EVIDENCE_GROUP = "evidence";

/**
 * The owner type and group a product option value's images are filed under
 * (#1347). Named here for the claim's reason: commerce writes and reads them,
 * and the kernel declares them.
 */
export const OPTION_MEDIA_OWNER_TYPE = "product_option_media";
export const OPTION_MEDIA_IMAGE_GROUP = "image";

/**
 * The owner type and group a helpdesk message's files are filed under (#182
 * C6). Named here for the claim's reason: the helpdesk writes and reads them,
 * and the kernel declares them.
 */
export const HELPDESK_MESSAGE_OWNER_TYPE = "helpdesk_message";
export const HELPDESK_FILES_GROUP = "files";

export const OWNER_TYPES: readonly OwnerTypeDef[] = [
  {
    key: "entry",
    groups: [],
    dynamic: true,
    reason:
      "a content entry's groups are the media field keys its content type declares, and a type created through the API a moment ago has whatever keys somebody just gave it.",
  },
  {
    key: "ugc_post",
    groups: ["attachment"],
    reason: "a comment or review carries at most the one file its author attached (M24 T24.3).",
  },
  {
    key: "case",
    groups: ["document"],
    reason:
      "a case's uploaded documents (M22). The document TYPE — passport, payslip — is the case type's own configuration and lives on `CaseDocument`, not here: it is what the file IS, not the role it plays for the case.",
  },
  // `user` is deliberately ABSENT, and its absence is a privacy decision rather
  // than an oversight (M36 T36.2a).
  //
  // An avatar would make `owner_id` name a PERSON, and `personal-data.ts` has no
  // shape for a column that names one only when a sibling column says so — the
  // map would have to claim the whole table is personal or that none of it is,
  // and both would be false. Avatars live on `PublicProfile.avatarAssetId`
  // today and nothing writes an attachment for one, so declaring the owner type
  // would buy an untruthful privacy map for a feature nobody has. Adding it is
  // one entry here plus an erasure disposition — which is the conversation that
  // should happen at that moment, not silently now.
  {
    key: "term",
    groups: ["image"],
    reason: "a taxonomy term's illustration (M13).",
  },
  {
    key: "menu_item",
    groups: ["icon"],
    reason: "a navigation item's icon (M12).",
  },
  {
    key: CLAIM_OWNER_TYPE,
    groups: [CLAIM_EVIDENCE_GROUP],
    reason:
      "what the customer sent with the RETURN, which is the shape they send it in (#1022): one list per claim, uploaded before the claim exists and cited when it is raised. `claim_item.evidence` below is the per-LINE shape and nothing writes it yet — the request carries no per-item list, and writing the claim's photographs onto every line would assert that each one shows that line, which the customer never said.",
  },
  {
    key: "claim_item",
    groups: ["evidence", "inspection"],
    reason:
      "the photographs a return decision rests on (M40 T40.1c). TWO groups because two parties supply them and the difference matters later: `evidence` is what the CUSTOMER sent to show the damage, `inspection` is what the OPERATOR photographed on arrival. Collapsing them would lose which one somebody is looking at, which is the same mistake as collapsing the three reason fields on the item itself. Since #1022 the customer's raise-time evidence lands on `claim` above, per claim; this stays the per-line shape for an inspection flow that photographs items one by one.",
  },
  {
    key: OPTION_MEDIA_OWNER_TYPE,
    groups: [OPTION_MEDIA_IMAGE_GROUP],
    reason:
      'the photographs one value of a product\'s option carries (#1347): "colour = red" of one product, shown for every red variant of it. On the option VALUE rather than on each variant, as the owner approved it, so a colour sold in five sizes is photographed once. Declared here, rather than kept as asset ids on the commerce row, so an image a storefront shows is one the media library refuses to delete.',
  },
  {
    key: HELPDESK_MESSAGE_OWNER_TYPE,
    groups: [HELPDESK_FILES_GROUP],
    reason:
      "the files a helpdesk message carries (#182 C6): a requester's screenshot, an operator's instructions. Attached when the message is written and never moved; who may read one is the helpdesk's door, keyed by the `helpdesk_attachment` policy, so a public message's file is the requester's to read and a note's is never theirs.",
  },
  {
    key: "inventory_item",
    groups: ["certificate"],
    // The first static binding, and deliberately a narrow one (M60 T60.10).
    // A certificate is the clearest case for metadata that is not the file: who
    // issued it, under what reference, on what date — three facts about the
    // PAPER, which no amount of looking at the scan recovers reliably.
    // `certificate_details` is the media library's reference data, so every
    // install has it: a binding whose set does not exist refuses the write.
    fieldSets: { certificate: "certificate_details" },
    reason:
      "the papers that prove one physical piece is what it says it is (M38 T38.2a) — a certificate of authenticity, a service record, a receipt. They belong to the ITEM rather than to the product: two pieces of the same model have different papers, and that difference is the whole reason a serial is tracked at all.",
  },
] as const;

/**
 * Structural problems in the declarations. Returned rather than thrown so the
 * boot guard can name every one at once instead of the first — the shape
 * `catalog.ts` uses for the same job.
 */
export function ownerTypeProblems(definitions: readonly OwnerTypeDef[]): string[] {
  const problems: string[] = [];
  const seenTypes = new Map<string, number>();
  for (const [index, def] of definitions.entries()) {
    if (!/^[a-z][a-z0-9_]*$/.test(def.key)) {
      problems.push(`"${def.key}": not a valid owner type (lower-snake)`);
    }
    const first = seenTypes.get(def.key);
    if (first !== undefined) {
      problems.push(`"${def.key}": duplicate owner type — declared at index ${first} and ${index}`);
    } else {
      seenTypes.set(def.key, index);
    }
    if (!def.dynamic && def.groups.length === 0) {
      problems.push(`"${def.key}": declares no groups and is not dynamic`);
    }
    if (def.dynamic && def.groups.length > 0) {
      problems.push(`"${def.key}": is dynamic, so its groups come from the content model`);
    }
    if (def.dynamic && def.fieldSets !== undefined) {
      problems.push(
        `"${def.key}": is dynamic, so its metadata shape comes from the content field's own ` +
          `fieldSetKey rather than from here`,
      );
    }
    // A binding naming a group this type does not have is dead: nothing would
    // ever resolve it, and the shape it promises would never be enforced. That
    // is the declared-but-unreachable failure this repository keeps paying for,
    // so it is a boot error rather than a silent no-op.
    for (const group of Object.keys(def.fieldSets ?? {})) {
      if (!def.groups.includes(group)) {
        problems.push(`"${def.key}": binds a field set to "${group}", which it does not declare`);
      }
    }
    for (const group of def.personalMetadata ?? []) {
      if (!def.groups.includes(group)) {
        problems.push(
          `"${def.key}": claims personal metadata on "${group}", which it does not declare`,
        );
      }
      if (!(def.fieldSets ?? {})[group]) {
        problems.push(
          `"${def.key}.${group}": claims personal metadata but binds no field set — a claim ` +
            `about a shape that does not exist`,
        );
      }
    }
    const seenGroups = new Set<string>();
    for (const group of def.groups) {
      if (!/^[a-z][a-z0-9_]*$/.test(group)) {
        problems.push(`"${def.key}.${group}": not a valid group name (lower-snake)`);
      }
      // The failure this catches is silent: two identical declarations look
      // like one, and the second is never noticed until somebody asks why the
      // list has a hole in it.
      if (seenGroups.has(group)) {
        problems.push(`"${def.key}": duplicate group "${group}"`);
      }
      seenGroups.add(group);
    }
  }
  return problems;
}

// Boot guard: runs at module load, so a duplicate declaration cannot reach a
// request. A boot that fails loudly is cheaper than a table of attachments
// nobody can query.
const STATIC_PROBLEMS = ownerTypeProblems(OWNER_TYPES);
if (STATIC_PROBLEMS.length > 0) {
  throw new Error(`Attachment group registry is invalid:\n  ${STATIC_PROBLEMS.join("\n  ")}`);
}

const BY_KEY = new Map(OWNER_TYPES.map((def) => [def.key, def]));

/** The declaration for an owner type, or undefined when it has none. */
export function ownerType(key: string): OwnerTypeDef | undefined {
  return BY_KEY.get(key);
}

/**
 * The field-set key a group's metadata is validated against, or undefined.
 *
 * Undefined for every group of a DYNAMIC owner type, deliberately: an entry's
 * shape is its content field's, and it is validated at the entry write. This
 * function is about the static half.
 */
export function fieldSetKeyFor(type: string, group: string): string | undefined {
  const def = ownerType(type);
  if (!def || def.dynamic) return undefined;
  return def.fieldSets?.[group];
}

/**
 * The groups whose metadata is validated against this field set, as
 * `{ type, group }` (#1323). A binding is declared in code, so no row names
 * it: whoever asks "is this set in use" has to ask here as well as the
 * database, or a bound set reads as free, is deleted, and every upload to its
 * group is refused from then on.
 */
export function groupsBoundTo(fieldSetKey: string): { type: string; group: string }[] {
  return OWNER_TYPES.filter((def) => !def.dynamic).flatMap((def) =>
    Object.entries(def.fieldSets ?? {})
      .filter(([, key]) => key === fieldSetKey)
      .map(([group]) => ({ type: def.key, group })),
  );
}

/** Every owner type that declares a fixed set — what a boot-time reader can enumerate. */
export function staticGroups(): Record<string, readonly string[]> {
  return Object.fromEntries(OWNER_TYPES.filter((d) => !d.dynamic).map((d) => [d.key, d.groups]));
}

/**
 * Refuse an undeclared group (AC1).
 *
 * `permitted` is supplied only for a dynamic owner type, where the closed set
 * is the content type's media field keys. Passing it for a static type is
 * ignored: the declaration is the authority there, and letting a caller widen
 * it would be the free-form column again wearing a parameter.
 */
export function assertDeclaredGroup(
  type: string,
  group: string,
  permitted?: readonly string[],
): void {
  const def = ownerType(type);
  if (!def) {
    throw new ValidationError(
      { ownerType: "attachment.owner_type_unknown" },
      { messageKey: "attachment.owner_type_unknown", params: { ownerType: type } },
    );
  }
  const allowed = def.dynamic ? (permitted ?? []) : def.groups;
  if (!allowed.includes(group)) {
    throw new ValidationError(
      { group: "attachment.group_undeclared" },
      { messageKey: "attachment.group_undeclared", params: { group, ownerType: type } },
    );
  }
}
