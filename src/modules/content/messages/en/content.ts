/** English catalog — content engine: types, fields, entries, blocks, albums, references (M27 T27.7 batch B). */
export const enContent: Readonly<Record<string, string>> = {
  "content.sort_with_search":
    "Search results are ordered by relevance and cannot be sorted another way. Clear the search or the sort.",
  // The first step of a page's trail, in its structured data.
  "content.breadcrumb_home": "Home",
  // ── content types / fields (shared "not found" / conflict) ─────────────
  "content.type_not_found": "Content type not found.",
  "content.field_not_attached": "That field is not attached to this content type.",
  "content.negative_reaction_not_offered": "This content does not offer a negative reaction.",
  "content.relation_type_unknown": '"{type}" is not a relation this instance offers.',
  "content.relation_target_unknown": '"{targetType}" is not a kind of thing that can be saved.',
  "entry.seo_path_not_rooted": "Must be a path of this site, starting with “/”.",
  "entry.seo_keyword_too_long": "Each keyword must be at most {limit} character(s).",
  "entry.purge_needs_trash": "Only an entry in the trash can be deleted for good.",
  "entry.purge_in_use": "This entry still has {what}, so it stays.",
  "entry.hierarchy_not_enabled": "This content type does not nest.",
  "entry.parent_is_self": "An entry cannot be its own parent.",
  "entry.parent_wrong_type": "A parent must be of the same content type.",
  "entry.parent_wrong_locale": "A parent must be in the same language.",
  "entry.parent_wrong_organization": "A parent must belong to the same organisation.",
  "entry.parent_would_cycle": "That parent sits below this entry, which would make a loop.",
  "entry.hierarchy_too_deep": "This content type nests at most {max} levels deep.",
  "entry.template_cannot_publish":
    "This is a template. Templates are starting points to duplicate from and can never be published.",
  "entry.restriction_excludes_you":
    "Include a role you hold, or you could not open this entry again.",
  "entry.template_needs_unpublish":
    "Unpublish this entry before turning it into a template — otherwise a live page would disappear without anybody saying so.",
  "entry.pinning_not_enabled": "This content type does not offer pinning.",
  "entry.pin_order_not_integer": "A pin order must be a whole number.",
  "entry.pin_until_invalid": "A pin expiry must be a date and time.",
  "entry.pin_until_in_the_past": "A pin cannot expire in the past.",
  "entry.pin_until_too_far": "A pin cannot last more than {days} days.",
  "content.not_found": "Content not found.",
  "content.locale_not_available": "This content is not available in the requested language.",
  "content.field_not_found": "Content field not found.",
  "content.relation_not_found": "Relation not found.",
  "content.type_in_use":
    '"{key}" still has {entries} entries, {fields} fields and {templates} layout templates, so it stays.',
  "content.type_key_exists": "A content type with that key already exists.",
  "content.field_key_exists": "A content field with that key already exists.",
  // A field definition shapes every organisation's entries, so only the instance changes it (#1448).
  "content.field_definitions_are_the_instances":
    "Content fields are shared by every organisation, so only the instance's own team can create, change, retire or delete one.",
  // A content type shapes every organisation's entries, so only the instance changes it (#1449).
  "content.types_are_the_instances":
    "Content types are shared by every organisation, so only the instance's own team can create one or change it and its fields.",
  "content.field_inactive": 'The field "{key}" is deactivated and cannot be attached to a type.',
  "content.field_id_unknown": "The field id does not exist.",
  "content.field_referenced_by_type":
    'The field "{key}" is still named by {places}, so it cannot be detached. Change those first.',
  "content.field_reference_unknown": '"{key}" does not exist, so the field cannot point at it.',
  "content.field_already_attached": "That field is already attached to this content type.",
  // ── preview ────────────────────────────────────────────────────────────
  "content.preview_not_configured": "Preview is not configured (set a content preview secret).",
  "content.preview_unavailable": "Preview is not available.",
  "content.preview_token_invalid": "Invalid or expired preview token.",
  "content.preview_token_revoked": "This preview link has been revoked. Ask for a new one.",
  "content.preview_token_mismatch": "Preview token does not match this content.",
  // ── breadcrumb `via` ───────────────────────────────────────────────────
  "content.breadcrumb_via_term_invalid": "Invalid `via`: expected term:<taxonomy>/<slug>.",
  "content.breadcrumb_via_taxonomy_unknown": "Unknown taxonomy in `via`.",
  "content.breadcrumb_via_term_unknown": "Unknown term in `via`.",
  "content.breadcrumb_not_classified": "This entry is not classified under that term.",
  "content.breadcrumb_via_type_invalid": "Invalid `via`: expected <typeKey>:<slug>.",
  "content.breadcrumb_via_type_unknown": "Unknown content type in `via`.",
  "content.breadcrumb_via_entry_unknown": "Unknown entry in `via`.",
  "content.breadcrumb_no_ancestor_ref": "This entry does not reference that ancestor.",
  // ── field config validation ────────────────────────────────────────────
  "content.field_requires_option": "This field type requires at least one option.",
  "content.field_option_source_unknown":
    'No module on this instance offers the option list "{source}".',
  "content.field_options_with_source":
    "A field that takes its options from a list has none of its own.",
  "content.field_facet_needs_own_options":
    "Only a field with its own options can be a catalogue filter.",
  "content.field_option_value_empty": "Every option needs a value; an empty one stores nothing.",
  "content.field_option_value_duplicate":
    'Two options share the value "{value}". The second can never be selected and a stored value ' +
    "cannot say which was meant.",
  "content.field_checksum_invalid": "A check digit is one of {algorithms}, on a text field.",
  "content.field_pattern_invalid":
    "A pattern is a regular expression of at most {max} characters, on a text field. It may not repeat a group that repeats or offers alternatives, refer back to a group, or hold more than {repeats} open repeats.",
  "content.field_range_impossible":
    "The minimum ({min}) is greater than the maximum ({max}), so no value can satisfy the field.",
  "content.field_length_range_impossible":
    "The shortest length ({min}) is greater than the longest ({max}), so no value can satisfy the field.",
  "content.field_reference_requires_type": "Choose the content type this field links to.",
  "content.field_taxonomy_requires_key": "Choose the taxonomy this field takes its terms from.",
  "content.field_group_too_deep": "Group nesting is too deep (max 2 levels).",
  "content.field_group_requires_subfield": "A GROUP field requires at least one sub-field.",
  "content.field_gallery_asset_kind": "A gallery holds pictures or videos: choose one of them.",
  "content.field_album_asset_kind": "An album holds pictures, videos or files: choose one of them.",
  "content.field_album_access":
    "Choose who may download from this album: everybody, members, or people who fill in a form.",
  "content.field_lead_form_slug_context":
    "Only an album whose files are given for a filled-in form can have a form.",
  "content.field_unique_requires_shared":
    "A field can only be unique across translations if it is also shared.",
  "content.field_shared_nested": "Only a top-level field can be shared across translations.",
  "content.field_facet_not_boolean": "facet must be true or false.",
  "content.field_facet_single_choice": "Only a single-choice field can be a catalogue filter.",
  "content.field_facet_nested": "Only a top-level field can be a catalogue filter.",
  "content.field_variant_not_boolean": "variantOption must be true or false.",
  "content.field_variant_single_choice": "Only a single-choice field can be a variant option.",
  "content.field_variant_nested": "Only a top-level field can be a variant option.",
  "content.field_variant_needs_own_options":
    "A variant option stores its own options; it cannot take them from a list.",
  "content.field_lead_form_slug_empty": "Choose the form people fill in before they download.",
  // ── inheritance ────────────────────────────────────────────────────────
  "content.inherit_cycle": "Inheritance would form a cycle.",
  // ── list filter parser ─────────────────────────────────────────────────
  "content.filter_too_deep": "Filter is nested too deeply.",
  "content.filter_invalid_node": "Invalid filter node.",
  "content.filter_group_array": "A filter group must be an array.",
  "content.filter_too_many": "Filter has too many conditions.",
  "content.filter_needs_operator": "A filter predicate needs an operator.",
  "content.filter_in_requires_array": "`in` requires a non-empty array of scalars.",
  "content.filter_value_scalar": "A predicate value must be a scalar.",
  "content.filter_contains_string": "`contains` requires a string value.",
  "content.filter_surface_too_large":
    '"{key}" is not available on a list this large (over {max} items).',
  "content.filter_unknown": '"{key}" is not a filter this list offers.',
  "content.filter_ids_take_no_sort":
    '"ids" sets the order of the list, so "{param}" cannot be given beside it.',
  "content.surface_unknown": '"{surface}" is not a list this API describes. Available: {allowed}.',
  "content.filter_wrong_surface": '"{key}" is not available on the {surface} list.',
  "content.filter_wrong_content_type": '"{key}" does not apply to {type}.',
  "content.filter_not_public": '"{key}" is not available to this caller.',
  "content.filter_expected_object": "Invalid filter: expected a JSON object.",
  "content.filter_unknown_field": "Unknown filter field: {field}",
  "content.filter_attribute_malformed":
    'An attribute filter is a field key and a value, written "key:value".',
  "content.filter_unknown_operator": "Unknown filter operator: {op}",
  "content.filter_operator_needs_scalar": "`{op}` requires a number or string value.",
  // ── entries ────────────────────────────────────────────────────────────
  "entry.not_found": "Entry not found.",
  "entry.not_deleted": "This entry is not deleted, so there is nothing to restore.",
  "entry.deleted_filter_forbidden": "Listing deleted entries needs the permission to delete them.",
  "entry.version_not_found": "Version not found.",
  "entry.slug_needs_alnum": "The slug must contain at least one alphanumeric character.",
  "entry.slug_reserved": '"{slug}" is an address the site already uses. Reserved: {reserved}.',
  "entry.slug_exists": "An entry with that slug already exists for this type and locale.",
  "entry.duplicate_name_taken_concurrently":
    "Another copy took that slug or address while this one was being written. Try again \u2014 the next free name will be picked.",
  "entry.unpublish_after_publish":
    "The time to unpublish must come after the time to publish. Change one of the two.",
  "entry.seo_fields_invalid": "Some SEO fields need your attention.",
  "entry.schedule_invalid_datetime": "{label} must be a valid ISO date-time.",
  "entry.schedule_template":
    "This is a template and can never be published, so it cannot be scheduled.",
  "entry.schedule_already_published":
    "This entry is already published; schedule its unpublishing instead.",
  "entry.schedule_must_be_future": "{label} must be in the future.",
  "entry.translation_source_not_found": "The source entry to translate was not found.",
  "entry.translation_locale_exists": 'A "{locale}" translation already exists in this group.',
  "entry.shared_field_value_taken":
    'Another entry already uses "{value}" for {field}. It identifies one item across every language, so it cannot be reused.',
  "entry.translation_type_mismatch":
    "Entries must be the same content type to be linked as translations.",
  // ── entry blocks (composition) ─────────────────────────────────────────
  "block.type_invalid":
    "Choose a kind of block that is in use. This one is switched off, or is not a block.",
  "block.no_nesting": "Cannot compose blocks inside a BLOCK-kind entry.",
  "block.not_found": "Block not found on this entry.",
  "block.id_set_mismatch": "A new order must list every block of this entry, each exactly once.",
  "content.field_reorder_not_a_permutation":
    "A new order must list every field attached to this type, each exactly once. An id that is " +
    "not attached here is refused rather than skipped: it would take a position from the rest.",
  "block.too_many": "An entry can hold at most {max} blocks.",
  "block.window_backwards": "A block's visible-until must come after its visible-from.",
  // ── album (gated downloads / lead capture) ─────────────────────────────
  "album.not_found": "Download not found.",
  "album.email_required": "A valid email is required.",
  "album.consent_required": "Consent is required to download.",
  "album.not_lead_gated": "This album is not gated behind a form.",
  "album.link_required": "A valid download link is required for this file.",
  "album.link_invalid": "This download link is invalid.",
  "album.link_expired": "This download link has expired.",
  "album.link_used": "This download link has already been used.",
  "album.link_revoked": "This download link has been withdrawn.",
  "album.link_network_bound": "This download link is bound to a different network.",
  "album.signin_required": "Sign in to download this file.",
  // ── reference integrity ────────────────────────────────────────────────
  "reference.publish_unpublished_refs":
    "Cannot publish: some referenced entries are not published.",
  "reference.entries_not_published": "Not published yet: {titles}.",
  "reference.country_not_found": "Country not found.",
  "content.field_in_use":
    "This field is attached to one or more content types. Detach it first, or deactivate it instead.",
  "content.field_controls_another":
    "This field decides whether {fields} is shown. Remove that dependency first, or detach those fields too.",
  "content.subfield_key_invalid": 'Invalid sub-field key "{key}".',
  "content.subfield_key_duplicate": 'Duplicate sub-field key "{key}".',
  "content.lead_form_slug_unpublished":
    "The form “{slug}” is not published. Publish it, or choose another form.",
  "content.sale_rules_have_their_own_endpoint":
    "Sale rules are changed through the sale rules endpoint of the content type, which checks each rule and records the change.",
  "content.inherits_from_not_reference":
    "An entry can inherit only through a field that links to another entry, and “{fieldKey}” is not one of this type's. Choose another field.",
  "content.card_field_unknown":
    "“{fieldKey}” is not an active field of this type, so its card cannot show it. Take it off the card, or choose another field.",
  "content.card_field_type_not_allowed":
    "A card cannot show “{fieldKey}”: a picture, a group, an album, a taxonomy or rich text does not fit on one. Choose another field.",
  "content.card_field_not_public":
    "Everybody can read a card, and “{fieldKey}” is for members only or needs a permission to be read. Choose another field.",
  "content.breadcrumb_parent_not_reference":
    "The breadcrumb's parent must be a field that links to another entry, and “{fieldKey}” is not one of this type's. Choose another field.",
  "content.spec_form_key_unknown":
    "The spec form “{key}” does not exist or is switched off. Choose another one.",
  "content.case_form_slug_unpublished":
    "The case form “{slug}” is not published. Publish it, or choose another form.",
  "content.reverse_relation_unknown_type":
    'Reverse relation "{relation}" names an unknown content type "{type}".',
  "content.reverse_relation_not_reference":
    "The reverse relation “{relation}” reads the field “{field}” of “{type}”, which does not link to another entry. Choose another field.",
  "reference.has_incoming":
    "This entry is referenced by {count} other {noun}. Remove those references first.",
  "content.field_item_fields_invalid": "An item field-set must be a list of fields.",
  "content.item_field_has_values":
    "Removing “{field}” would throw away what {count} item(s) hold in it. Confirm the removal to go on.",
  "content.option_has_values":
    "{count} entry/entries hold {options}, which this field would no longer offer. Confirm the removal to go on: the entries keep what they hold.",
  "content.field_key_has_values":
    "{count} entry/entries hold a value under the key “{key}”. Confirm the change to rename it and move those values with it.",
  "content.field_widen_with_rename":
    "Changing the type and the key in one request is two migrations over the same values, and the order is not ours to choose. Do them one at a time: {key}.",
  "content.field_type_has_values":
    'Changing the type of "{key}" would leave {count} entry/entries holding values the new type ' +
    "cannot read, and there is no safe conversion. Deactivate this field and declare another " +
    "instead.",

  // M66 T66.4 (#433): a visitor's kept searches.
  "saved_search.not_found": "That saved search does not exist.",
  "saved_search.name_invalid": "Give the search a name, up to 80 characters.",
  "saved_search.limit_reached":
    "You can keep {limit} searches. Delete one to make room for another.",
};
