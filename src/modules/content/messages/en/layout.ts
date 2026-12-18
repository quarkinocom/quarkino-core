/**
 * English catalog — page composition and layout (M46).
 *
 * One domain file for the whole milestone, per the parallel-milestone protocol:
 * two sessions each adding a whole file cannot conflict, and two sessions
 * editing one shared file always can.
 *
 * ## Every refusal names what is in the way
 *
 * A layout refusal that says only "invalid" is a refusal an editor cannot act
 * on — they can see the row is wrong and not which part of it. So the shape,
 * the column index, the expected and actual widths, and the number of blocks
 * that would be destroyed all reach the message. This is the same reason M36's
 * asset delete names its usages rather than merely refusing.
 */
export const enLayout: Readonly<Record<string, string>> = {
  "layout.templates_are_the_instances":
    "Layout templates are shared by every organisation, so only the instance's own team (the root organisation), or a holder of the permission with `:all_orgs`, can create, change or delete them.",
  // --- the surface itself ---------------------------------------------------
  "layout.not_enabled":
    "This content type is not laid out in rows and columns. Turn layout on for the type first.",
  "layout.row_not_found": "That row is not part of this entry's composition.",
  "layout.column_not_found": "That column is not part of this entry's composition.",
  "layout.too_many_rows": "A composition may hold at most {max} rows.",

  // --- the grid -------------------------------------------------------------
  "layout.shape_unknown":
    "“{shape}” is not one of the row shapes this instance allows. Pick one of the permitted shapes.",
  "layout.row_column_count":
    "Row {rowId} is declared “{shape}”, which has {expected} columns, but it has {actual}.",
  "layout.row_column_width":
    "Row {rowId} is declared “{shape}”, so column {index} must be {expected} wide, not {actual}.",

  // --- nesting, to a cap of one -------------------------------------------
  "layout.nesting_too_deep":
    "A composition nests {max} level deep and this would be {depth}. A block inside a column may not open another row.",
  "layout.block_type_not_a_container":
    "Blocks of type “{blockType}” cannot contain rows. Declare the type a container first.",
  "layout.block_contains_rows":
    "That block still contains {rows} row(s). Removing it removes them too — repeat the request with force to confirm.",

  // --- destroying authored work --------------------------------------------
  "layout.row_not_empty":
    "That row still holds {blocks} block(s). Removing it removes them too — repeat the request with force to confirm.",
  "layout.reshape_would_discard_blocks":
    "Reshaping row {rowId} would drop {blocks} block(s). Move or delete them first.",

  // --- rearranging ---------------------------------------------------------
  "layout.rearrangement_conflict":
    "Somebody else rearranged this page while you were working on it. Reload and try again — nothing was moved.",
  "layout.arrangement_mismatch":
    "The arrangement does not match this page: every row or block being rearranged must be listed exactly once, and nothing else.",
  "layout.version_invalid": "“{value}” is not a version this page was ever read at.",

  // --- templates ------------------------------------------------------------
  "layout.template_not_found": "That layout template does not exist.",
  "layout.template_key_taken": "A layout template with the key “{key}” already exists.",
  "layout.template_not_applicable":
    "The template “{template}” does not apply to this content type.",
  "layout.template_mode_required":
    "This page already has {rows} row(s) and {blocks} block(s). Say whether to append the template after them or replace them — replacing discards what is there.",

  // --- the structure/styling boundary ---------------------------------------
  "layout.styling_not_allowed":
    "“{key}” is presentation, and a layout carries structure only — widths and ordering. Colours, spacing and typography belong to the storefront.",
};
