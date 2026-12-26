/**
 * English catalog — the field registry (M35 T35.1c).
 *
 * One message per way a value can be refused, across all five surfaces. The
 * four validators this replaces each carried their own English sentences
 * inline; a message key is what lets the same refusal arrive in the reader's
 * own language (M27).
 */
export const enField: Readonly<Record<string, string>> = {
  "field_set.not_found": "That field set does not exist, or has been retired.",
  // A field set reshapes every definition that uses it, so only the instance changes it (#1449).
  "field_set.sets_are_the_instances":
    "Field sets are shared by every organisation, so only the instance's own team can create, change or delete one.",
  "field_set.key_exists": "A field set with that key already exists.",
  "field_set.in_use":
    "{count} field definitions still apply this set. Unlink them first, or deactivate the set instead.",
  "field_set.bound_to_group":
    "This set describes what is attached under {groups}, and uploads there are checked against it. It cannot be deleted, retired or given another key while that is so.",
  "field_set.member_key_invalid":
    'Invalid member key "{key}" — use lower-case letters, digits and underscores, starting with a letter.',
  "field_set.member_key_duplicate":
    'Two members share the key "{key}" (positions {first} and {second}). A member key is the address of a stored value, so a duplicate would make one of them unreadable.',
  "field_set.member_not_on_surface":
    'The "{set}" set cannot be used on the {surface} surface: its "{member}" member is a "{type}" field, which that surface does not accept.',
  "field_set.member_retyped":
    'The "{member}" member of "{set}" cannot change from "{from}" to "{to}". Stored values would keep their bytes and change their meaning, and nothing would report it. Remove the member and add a new one under a different key instead.',
  "field_set.member_has_values":
    'Removing the "{member}" member would orphan {count} stored values in "{field}". They are retained, not deleted — confirm to proceed.',
  "field_set.both_sources":
    'This field declares its own "{slot}" and also names the "{set}" set. Two sources for one shape is ambiguous — remove one.',
  "field_set.type_holds_no_members":
    'A "{type}" field holds no members, so it cannot apply a field set.',
  "field.computed_not_writable":
    "This field's value is calculated from other fields, so it cannot be set directly.",
  "field.computed_self": 'The field "{key}" cannot be calculated from itself.',
  "field.computed_unknown_input":
    'The field "{key}" is calculated from "{input}", which is not one of this record\'s fields.',
  "field.computed_cycle": "These calculated fields depend on each other in a loop: {cycle}.",
  "field.computed_too_deep": 'The calculation for "{key}" nests deeper than {max} levels.',
  "field.computed_too_large": 'The calculation for "{key}" has more than {max} parts.',
  "field.computed_input_not_numeric":
    'The field "{key}" adds up "{input}", which is a "{type}" field and holds no number.',
  "field.required": "This field is required.",
  "field.invalid": "This value is not valid.",
  "field.unknown_key": "Unknown field.",
  "field.type_deprecated":
    'The "{type}" field type is being retired and cannot be used for new fields. {reason} Existing fields of this type keep working.',
  "field.type_deprecated_use":
    'The "{type}" field type is being retired and cannot be used for new fields — use "{replacement}" instead. {reason} Existing fields of this type keep working.',
  "field.hidden_not_writable":
    'This field is not shown while "{field}" holds its current value, so it cannot be saved.',
  "field.not_writable": "You do not have permission to change this field.",
  "field.permission_unknown":
    'The field "{key}" names a permission that does not exist: "{permission}".',
  "field.permission_unreachable":
    'The field "{key}" names a permission no role can be granted ("{permission}"), so nobody would ever be able to use it. Choose a permission an existing capability covers, or add one to the catalogue.',
  "field.condition_self": 'The field "{key}" cannot depend on itself.',
  "field.condition_unknown_field":
    'The field "{key}" depends on "{target}", which is not one of this record\'s fields.',
  "field.condition_cycle": "These fields depend on each other in a loop: {cycle}.",
  "field.not_on_surface": 'A "{type}" field cannot be used on the {surface} surface.',
  "field.unknown_type": 'There is no field type called "{type}".',
  "field.type_unavailable":
    'The field "{key}" is of a type this instance does not have installed ("{type}"). Its value is kept, and it cannot be changed until the module that provides the type is enabled.',
  "field.text.must_be_text": "This must be text.",
  "field.text.too_short": "Must be at least {min} characters.",
  "field.text.pattern": "Does not match the required format.",
  "field.text.checksum": "This number is not valid: check its digits.",
  "field.text.too_long": "Must be at most {max} characters.",
  "field.number.invalid": "Enter a valid number.",
  "field.number.must_be_number": "This must be a number, not text.",
  "field.number.too_small": "Must be at least {min}.",
  "field.number.too_large": "Must be at most {max}.",
  "field.number.must_be_integer": "Must be a whole number.",
  "field.boolean.invalid": "Enter a valid yes/no value.",
  "field.date.invalid": "Enter a valid date in ISO 8601 format, such as 2026-08-27.",
  "field.select.invalid_option": "Select a valid option.",
  "field.multiselect.not_a_list": "Select one or more valid options.",
  "field.multiselect.invalid_option": '"{value}" is not a valid option.',
  "field.multiselect.duplicate": '"{value}" was selected twice.',
  "field.email.invalid": "Enter a valid email address.",
  "field.phone.invalid": "Enter a valid phone number.",
  "field.url.invalid": "Enter a valid link, starting with http:// or https://.",
  "field.media.invalid": "Enter a valid media reference.",
  "field.media.not_found": "That media does not exist.",
  "field.media.wrong_kind": "This must be {kind}.",
  "field.album.too_many": "An album may hold at most {max} items.",
  "field.gallery.not_a_list": "Expected a list of media.",
  "field.gallery.invalid_items": "Some items could not be saved.",
  "field.reference.not_found": "That entry does not exist.",
  "field.reference.wrong_type": 'The linked entry must be of type "{type}".',
  "field.taxonomy.single_only": "This field accepts a single term.",
  "field.group.not_a_list": "Expected a list.",
  "field.group.too_deep": "Groups cannot be nested this deeply.",
  "field.group.invalid_items": "Some items could not be saved.",
  "field.file.invalid": "Attach a valid file.",
  "field.item_set.not_a_list": "Expected a list of items.",
  "field.item_set.too_deep": "Items cannot be nested this deeply.",
  "field.item_set.invalid_items": "Some items could not be saved.",
  "field.item_set.key_required": "Each item needs its own identifier.",
  "field.item_set.key_duplicate": 'Two items share the identifier "{key}".',
};
