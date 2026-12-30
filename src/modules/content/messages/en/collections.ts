/** English catalog — curated collections (M52). */
export const enCollections: Readonly<Record<string, string>> = {
  "collection.not_found": "Collection not found.",
  "collection.key_exists": "A collection with that key already exists.",
  "collection.item_not_found": "That item is not in this collection.",
  // Deliberately the same sentence for "no such record" and "another
  // organisation's record" (T52.4 AC 5): a distinguishable refusal is how the
  // existence of a competitor tenant's content gets probed one id at a time.
  "collection.member_not_found": "{memberType} you chose does not exist any more.",
  "collection.member_exists": "{memberType} you chose is already in this collection.",
  "collection.member_kind.entry": "The entry",
  "collection.member_kind.term": "The term",
  "collection.member_kind.user": "The person",
  "collection.version_invalid": "`version` must be the value the collection was read with.",
  "collection.version_conflict":
    "This collection changed since you read it. Reload it and apply your order again.",
  "collection.arrangement_missing":
    "The order must name every member of this collection. Some are missing.",
  "collection.arrangement_unknown": "The order names an item that is not in this collection.",
  "collection.arrangement_duplicate": "The order names the same item more than once.",
};
