/** English catalog — taxonomies & terms (M27 T27.7 batch B). */
export const enTaxonomy: Readonly<Record<string, string>> = {
  "taxonomy.vocabularies_are_the_instances":
    "Vocabularies and their terms are shared by every organisation, so only the instance's own team, or somebody whose permission covers every organisation, can create, change, reorder, translate or delete them.",
  "taxonomy.not_found": "Taxonomy not found.",
  "taxonomy.key_exists": "A taxonomy with that key already exists.",
  "taxonomy.in_use":
    'The taxonomy "{key}" is still in use, so it stays. Fields naming it: {fields}. Entries holding its terms: {entries}.',
  "term.not_found": "Term not found.",
  "term.image_asset_unknown": "This picture is not in the library any more. Choose another one.",
  "term.spec_form_unknown": "This spec form does not exist or is switched off. Choose another one.",
  "term.parent_unknown": "Parent term does not exist.",
  "term.slug_exists": "A term with that slug already exists.",
  "term.move_into_descendant": "Cannot move a term under its own descendant.",
  "term.reorder_siblings":
    "A new order must list every term under this parent, each exactly once. A partial order would " +
    "renumber some and leave the rest where they were.",
  "term.taxonomy_flat": "This taxonomy is flat (non-hierarchical) and terms cannot nest.",
  "term.parent_other_taxonomy": "Parent term belongs to a different taxonomy.",
  "term.icon_or_image": "Choose an icon or a picture, not both.",
  "term.of_another_taxonomy": "This term does not belong to “{taxonomyKey}”.",
  "term.invalid_terms": "Some taxonomy terms are invalid.",
  "term.unknown": 'Term "{id}" does not exist.',
  "term.taxonomy_not_applicable": 'Taxonomy "{taxonomy}" does not apply to type "{type}".',
  "taxonomy.unknown_content_type_keys": "Unknown content type key(s): {keys}.",
  "term.too_deep": "Terms may not nest deeper than {max} levels.",
  "term.too_many": "A taxonomy may hold at most {max} terms.",
};
