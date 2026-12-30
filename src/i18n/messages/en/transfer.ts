/**
 * English catalog — the import / export engine (M42).
 *
 * One domain file for the whole milestone, which is what the parallel-milestone
 * protocol asks for: two sessions each adding a whole file cannot conflict, and
 * two sessions editing one shared file always can. The key PREFIX is
 * `transfer.` throughout, because D42.1 made an import and an export one thing
 * with a direction — a `export.` and an `import.` prefix would be the two
 * vocabularies that decision exists to avoid.
 *
 * ## Two messages that are deliberately unhelpful, and two that are not
 *
 * `transfer.download_expired` says the file expired rather than that it never
 * existed, because those are genuinely different facts and an operator who
 * collected a link late deserves the true one (T42.3a AC6). But
 * `transfer.download_refused` is the SAME message for a link belonging to
 * somebody else, a link for a job that failed and a token that never existed —
 * telling those apart is how a token space gets probed.
 *
 * The failure messages an operator reads about their own file are the opposite
 * and say as much as they can: a person who cannot see why their export failed
 * will run it again, which is the one response that helps nobody.
 */
export const enTransfer: Readonly<Record<string, string>> = {
  // --- the job itself -------------------------------------------------------
  "transfer.not_found": "That export or import does not exist.",
  "transfer.unknown_definition": "There is no exporter or importer with that key.",
  "transfer.status_wrong_direction": "A {direction} job cannot be {status}.",

  // --- the personal-column gate (D42.4) -------------------------------------
  //
  // Refused, never silently narrowed: an operator who believes they exported
  // addresses and did not will act on incomplete data, which is worse than
  // being told no.
  "transfer.export_forbidden": "You do not have permission to export this.",
  "transfer.import_forbidden": "You do not have permission to import this.",
  // Refused rather than widened to the whole instance: an `:own` grant on an
  // entity with no operator-owner column has no honest meaning, and guessing
  // would mean guessing in the permissive direction.
  "transfer.export_scope_unsupported":
    "Your access to this data is limited to your own records, and this export cannot be narrowed that way.",
  "transfer.unknown_column": "This export has no column called “{column}”.",
  "transfer.no_columns": "Choose at least one column to export.",
  // M57 T57.7 — saved column sets. Every one of these names the offending
  // thing: a preset is a stored object an operator edits, and "invalid preset"
  // sends them back to a list of forty columns to find out which.
  "transfer.preset_not_found": "That saved column set no longer exists.",
  "transfer.preset_no_columns": "A saved column set has to name at least one column.",
  "transfer.preset_too_many_columns": "That is more columns than a saved set can hold.",
  "transfer.preset_duplicate_column": "The column “{column}” is in that set twice.",
  "transfer.preset_invalid_name": "Give the saved column set a name.",
  "transfer.preset_name_taken": "You already have a saved column set with that name.",
  "transfer.preset_and_columns": "Choose a saved column set or list the columns, not both.",
  "transfer.preset_wrong_exporter":
    "That saved column set belongs to a different export ({definition}).",
  "transfer.unknown_format": "This export cannot be produced as “{format}”.",

  // --- the personal-column gate (D42.4) -------------------------------------
  "transfer.personal_columns_refused":
    "You do not have permission to export the columns that identify a person. " +
    "Ask for them to be removed from the request, or for the additional permission.",
  "transfer.reason_required":
    "Exporting columns that identify a person needs a stated reason, which is recorded.",
  "transfer.reason_not_required": "This export carries no personal columns, so it takes no reason.",
  // A column gated on a permission of its own (#758) — the cost of stock.
  "transfer.column_forbidden":
    "You do not have permission to export the column “{column}”. Remove it from the request, " +
    "or ask for the permission it needs.",

  // --- filters and saved views (T42.1h) -------------------------------------
  "transfer.unknown_filter": "This export does not accept the filter “{filter}”.",
  "transfer.invalid_filter": "The value given for the filter “{filter}” is not valid.",
  "transfer.missing_filter": "This export needs the filter “{filter}”.",
  "transfer.filters_and_saved_view":
    "Send either a saved view or an explicit filter set, not both — they would disagree.",
  "transfer.saved_view_not_found": "That saved view does not exist.",
  "transfer.saved_view_wrong_resource":
    "That saved view is for the {view} screen, and this export is of {definition}.",
  "transfer.saved_view_query_invalid": "That saved view's stored filters cannot be read.",

  // --- the download (T42.1c) ------------------------------------------------
  "transfer.download_not_recorded":
    "This file holds personal data, and downloading it could not be recorded, so it was not sent. Try again in a moment.",
  "transfer.download_refused": "That download link is not valid.",
  // #1143 — an export URL that answers with a file, when its job produced none.
  // Both name the job, because the operator's next step is to open it.
  "transfer.inline_export_failed":
    "The export failed, so there is no file. Open export {jobId} to see why.",
  "transfer.inline_export_cancelled":
    "The export was cancelled before it finished, so there is no file (export {jobId}).",
  "transfer.download_expired":
    "That file has expired and been deleted. Run the export again to get a fresh one.",

  // --- failures a requester reads (T42.1e) ----------------------------------
  "transfer.failed_unknown":
    "The export failed. Try again, and tell an administrator if it recurs.",
  "transfer.failed_stalled":
    "The run stopped before it finished, most likely because the worker was restarted. Start it again.",

  // --- reading the file (T42.2a, T42.2f) ------------------------------------
  //
  // Every one of these is a REFUSAL, and that is the design. A reader that
  // guesses produces an import that succeeds and is wrong, which nobody finds
  // for weeks; a reader that refuses costs an operator one minute and names the
  // cell. The keys are granular for the same reason — "the file is bad" is not
  // something anybody can act on.
  "transfer.import.file.jsonl_line_invalid": "Line {detail} of that file is not valid JSON.",
  "transfer.import.file.jsonl_line_not_object":
    "Line {detail} of that file is not a JSON object. Every line must be one row.",
  "transfer.import.file.empty": "That file has no rows in it.",
  "transfer.import.cancelled": "The import was stopped. Nothing was written.",
  "transfer.import.params_malformed":
    "The import parameters must be a JSON object naming the values this importer accepts. " +
    "The catalogue lists them.",
  "transfer.import.file.duplicate_column":
    "Two columns in that file both map to “{detail}”. Remove one — we cannot tell which you meant.",
  "transfer.import.file.missing_columns":
    "That file is missing columns this import needs: {detail}.",
  "transfer.import.file.missing_match_columns":
    "That file is missing the columns that identify each record: {detail}. Without them every row would create a new record instead of updating one.",
  "transfer.import.file.missing_any_match_column":
    "That file has none of the columns that can identify a record: {detail}. It needs at least one of them, or every row would create a new record instead of updating one.",

  "transfer.import.file.purged":
    "The uploaded file for that import has been removed. Files are kept for a limited time after a job finishes; upload it again to run it.",
  "transfer.import.expected_multipart":
    "Send the spreadsheet as a multipart upload in the “file” field.",
  "transfer.import.file.unsupported_format":
    "That file is not a CSV, an XLSX spreadsheet or a JSONL file.",
  "transfer.import.csv.encoding_not_utf8":
    "That file is not valid UTF-8, so we cannot read it without guessing. Re-save it as “CSV UTF-8” and upload it again.",
  "transfer.import.csv.unterminated_quote":
    "A quoted value in that file is never closed, so everything after it is unreadable.",
  "transfer.import.csv.cell_too_large": "A value in row {detail} is too large to import.",
  "transfer.import.csv.too_many_rows": "That file has more than {detail} rows.",

  "transfer.import.zip.not_an_archive": "That file is not a valid spreadsheet.",
  "transfer.import.zip.truncated": "That file is incomplete — it may not have finished uploading.",
  "transfer.import.zip.encrypted":
    "That spreadsheet is password-protected. Remove the password and upload it again.",
  "transfer.import.zip.zip64_unsupported": "That spreadsheet is larger than this import supports.",
  "transfer.import.zip.too_many_entries": "That file contains too many parts ({detail}).",
  "transfer.import.zip.entry_too_large": "Part of that file ({detail}) is too large to expand.",
  "transfer.import.zip.total_too_large": "That file expands to more than we will read.",
  "transfer.import.zip.ratio_exceeded":
    "That file expands {detail}, far beyond anything a real spreadsheet does, and was refused without being opened.",
  "transfer.import.zip.unsupported_method": "Part of that file uses a compression we cannot read.",
  "transfer.import.zip.corrupt_entry": "Part of that file ({detail}) is damaged.",
  "transfer.import.zip.missing_entry": "That spreadsheet is missing the part we need ({detail}).",

  "transfer.import.xlsx.not_a_workbook": "That file is not a spreadsheet workbook.",
  "transfer.import.xlsx.no_worksheet": "That workbook has no sheets in it.",
  "transfer.import.xlsx.date_system_1904":
    "That workbook uses the 1904 date system, so every date in it would be wrong by four years. Re-save it from a current spreadsheet application.",
  "transfer.import.xlsx.cell_too_large": "A value in row {detail} is too large to import.",
  "transfer.import.xlsx.too_many_rows": "That workbook has more than {detail} rows.",
  "transfer.import.xlsx.phantom_leap_day":
    "A date in that file is 29 February 1900, which never existed.",

  // --- one cell (T42.2a AC3) ------------------------------------------------
  "transfer.import.cell.not_an_integer": "“{value}” is not a whole number.",
  "transfer.import.cell.number_too_large": "“{value}” is too large to be stored exactly.",
  "transfer.import.cell.not_a_number":
    "“{value}” is not a number. Use a plain figure with no separators, like 1234.56.",
  "transfer.import.cell.not_a_boolean": "“{value}” is not a yes or no value.",
  "transfer.import.cell.not_a_date": "“{value}” is not a date. Use the form 2026-03-14.",
  "transfer.import.cell.number_in_date_column":
    "“{value}” is a plain number in a date column. Format the cell as a date, or type the date as 2026-03-14.",
  "transfer.import.cell.unknown_date_format":
    "We cannot tell what “{value}” means: its cell uses a number format we do not recognise. Format it as a date, or type the date as 2026-03-14.",
  "transfer.import.cell.formula_error":
    "That cell holds a spreadsheet error ({value}). Fix the formula, or paste the value it should have.",
  "transfer.import.cell.unsupported_type": "That column cannot be imported.",

  // --- the preview (T42.2b) -------------------------------------------------
  "transfer.import.preview.not_previewed":
    "That import has not been previewed, or its preview has already been used.",
  "transfer.import.preview.not_previewable":
    "That import is running, or has written records, so it can no longer be previewed. Upload the file again to start a new import.",
  "transfer.import.preview.expired":
    "That preview has expired. The data may have changed since it was taken — preview the file again before applying it.",
  "transfer.import.preview.token_mismatch": "That confirmation is not valid for this import.",
  "transfer.preview.effect.context.default": "Default price",
  "transfer.preview.effect.context.price_list": "Price list",

  // --- delivery destinations (M57 T57.10) ------------------------------------
  "transfer.destination.not_found": "That delivery destination does not exist.",
  "transfer.destination.endpoint_invalid": "“{endpoint}” is not a URL.",
  "transfer.destination.endpoint_not_tls":
    "A delivery endpoint must be https. Files leave this system unattended, and there is no way to switch that off.",
  "transfer.destination.endpoint_private":
    "“{endpoint}” points inside a private network. A scheduled export may only deliver to a publicly routable host.",
  "transfer.destination.endpoint_unresolvable":
    "“{endpoint}” does not resolve, so nothing could be delivered to it.",
  "transfer.destination.credential_half":
    "Change both halves of the credential or neither — a new key id with an old secret fails at the first delivery.",
  "transfer.destination.in_use":
    "{count} schedule(s) still deliver here. Point them at another destination or delete them first; those you may not see, somebody who may run their export can change.",
  "transfer.destination.duplicate_label":
    "Another destination in this organisation is already called “{label}”.",

  // --- scheduled exports (M57 T57.10) ----------------------------------------
  "transfer.schedule.reason.switched_off": "An operator switched it off.",
  "transfer.schedule.reason.creator_lost_personal_right":
    "The person who set it up may no longer export personal columns.",
  "transfer.schedule.reason.creator_lost_right":
    "The person who set it up no longer has the permission {permission}.",
  "transfer.schedule.reason.deleted": "The schedule was deleted before the file went out.",
  "transfer.schedule.reason.was_off": "The schedule was off.",
  "transfer.schedule.reason.feature_off": "Scheduled exports are switched off on this instance.",
  "transfer.schedule.reason.exporter_missing":
    "The export {exporter} is not available: its module is off, or it was removed.",
  "transfer.schedule.reason.report_missing": "The report {report} is no longer available.",
  "transfer.schedule.reason.other": "{detail}",
  "transfer.schedule.not_found": "That export schedule does not exist.",
  "transfer.schedule.feature_off":
    "Scheduled exports are switched off for this instance. An administrator can enable them under features.",
  "transfer.schedule.creator_lacks_right":
    "This schedule runs as the person who made it, and they no longer hold {permission} here. Somebody who holds it must make a new one.",
  "transfer.schedule.duplicate":
    'An identical schedule already exists: "{schedule}". Two of them would deliver the same file twice.',

  // --- one row, at apply (T42.2c) -------------------------------------------
  //
  // `out_of_scope` is REFUSED and reported rather than skipped. A skip reports a
  // successful import that did less than it said; a create would fork somebody
  // else's record. Both look like success and neither is.
  "transfer.import.row.out_of_scope":
    "“{value}” belongs to something you do not have access to. It was not changed, and no new record was created for it.",
  "transfer.import.row.write_failed": "Row {value} could not be saved.",
  "transfer.import.row.service_failed": "Row {value} could not be processed.",
  "transfer.import.apply.too_large_for_all_or_nothing":
    "All-or-nothing can apply at most {detail} rows at once, because it holds the whole file in one database transaction. Split the file, or apply it in best-effort mode and correct the rows that fail.",

  // --- the failure report (T42.2d) ------------------------------------------
  //
  // The report is the operator's OWN file with one column added, so these are
  // the only strings in it that we wrote. Everything else on a line came out of
  // their upload, which is AC5.
  "transfer.import.report.none": "That import has no failed rows to report.",
  "transfer.import.report.reason_column": "Why this row was not imported",
  "transfer.import.report.row_reason": "{column}: {message}",
  "transfer.import.report.truncated":
    "Only the first {detail} failed rows are listed. Correct these, upload again, and the next report will carry what is left.",

  // --- the price importer (T42.3d) ------------------------------------------
  "transfer.import.price.unknown_currency":
    "“{value}” is not a currency this shop has. Use the code exactly as the export wrote it.",
  "transfer.import.price.negative_amount": "A price cannot be less than nothing ({value}).",
  "transfer.import.price.not_minor_units":
    "“{value}” is not a whole number of this currency's smallest unit. Prices are integers — 1250 for 12.50 in a currency with two decimals, and 1250 for 1250 in one with none.",
  "transfer.import.price.compare_at_below_amount":
    "The “was” price {value} is below the price it is struck through against, which would be a discount of a negative amount.",
  "transfer.import.price.ambiguous_reference":
    "The reference “{value}” names more than one entry. Fill in the content type and language columns for this row.",
  "transfer.import.price.unknown_reference": "There is no product with the reference “{value}”.",
  "transfer.import.price.unknown_unit": "There is no product unit with the code “{value}”.",
  "transfer.import.unit.unknown_reference": "There is no product with the reference “{value}”.",
  "transfer.import.unit.code_required": "A variant needs a code: it is what names it in a file.",
  "transfer.import.unit.options_unreadable":
    "“{value}” is not a combination of options. Write it as “size=m; colour=black”.",
  "transfer.import.unit.options_refused":
    "“{value}” is not a combination this product can be sold in: each option and value must be one its product type offers, and every variant of a product names the same options.",
  "transfer.import.unit.options_changed":
    "The variant with this code is a different combination, and a file does not change which combination a variant is (“{value}”). Edit that variant, or retire it and add another.",
  "transfer.import.unit.duplicate_combination":
    "This product already has a variant with this combination: “{value}”.",
  "transfer.import.unit.code_taken": "Another product unit already carries the code “{value}”.",
  "transfer.import.unit.retired_row":
    "“{value}” is marked retired and this product has no retired variant with that code. A file does not retire a variant: clear the mark to add it, or retire it in the panel.",
  "transfer.import.unit.position_invalid":
    "“{value}” is not a position: use a whole number from 0.",
  "transfer.import.price.unknown_price_list": "There is no price list with the key “{value}”.",
  "transfer.import.price.price_list_currency":
    "The price list “{value}” is in a different currency from this row.",
  // --- the customer importer (M57 T57.1) ------------------------------------
  //
  // The address is the match column and is never written: changing one is an
  // account-security act with a verification flow behind it, and a bulk upload
  // must not be a way past that flow.
  "transfer.import.customer.invalid_email":
    "“{value}” is not an email address. It is the column that identifies the account, so a row without a usable one cannot be matched or created.",
  "transfer.import.customer.unknown_status":
    "“{value}” is not a status. Use ACTIVE or DISABLED, exactly as the export wrote it.",
  "transfer.import.customer.locale_not_enabled":
    "“{value}” is not a language this instance has enabled, so nothing would ever be shown in it.",
  "transfer.import.redirect.self_loop": "A redirect cannot point at its own source path.",
  "transfer.import.redirect.would_loop":
    "This target closes a redirect loop, so a visitor would never arrive anywhere.",
  "transfer.import.redirect.manual_conflict":
    "Someone set this redirect by hand and it points somewhere else. Change it in the admin, " +
    "or remove the row.",
  "transfer.import.redirect.match_kind_unknown":
    "A redirect matches either one exact path or a pattern. Write \u201cexact\u201d or " +
    "\u201cpattern\u201d, or leave the column empty for an exact rule.",
  "transfer.import.entry.unknown_type":
    "This instance has no content type with that key. An import never creates one.",
  "transfer.import.entry.unknown_status": "An entry's status must be DRAFT, PUBLISHED or ARCHIVED.",
  "transfer.import.entry.unknown_term":
    "No term has that slug in this field's taxonomy. An import never creates a term.",
  "transfer.import.entry.unknown_reference":
    "No entry you may see has that slug, so this reference cannot be stored.",
  "transfer.import.customer.profile_not_unique":
    "Another customer already has this answer, and the field must be unique.",
  "transfer.import.customer.phone_taken":
    "“{value}” is already another customer's phone number. A number identifies one account, so this row would have to take it from them.",
  "transfer.import.customer.address_kept":
    "The address in this row differs from the customer's own, which an import does not overwrite. The customer's address was kept.",
  "transfer.import.customer.phone_required":
    "This row would create an account, and an account here needs a phone number.",
  "transfer.import.customer.invalid_phone":
    "“{value}” is not a complete phone number. Write it with its country code, as the export does (+14155550132); a number in its national form is read only where this instance has a default calling code.",
  "transfer.import.customer.identifier_missing":
    "This row has neither an email address nor a phone number, so there is no account it could mean.",
  "transfer.import.customer.email_required":
    "This row would create an account, and an account here needs an email address.",
  // --- the stock-movement importer (#758) ----------------------------------
  //
  // The ledger's own refusals (a cost on stock going out, a reason filed under
  // another kind) arrive under the ledger's `inventory.*` keys. These are what
  // the file itself can get wrong before the ledger is asked.
  "transfer.import.file.column_forbidden":
    "That file carries the column “{detail}”, which you do not have permission to write. " +
    "Remove the column, or ask for the permission it needs.",
  "transfer.import.stock_movement.id_malformed":
    "“{value}” is not a movement id. Leave the cell empty for a new movement, or keep the id exactly as the export wrote it.",
  "transfer.import.stock_movement.occurred_at_invalid":
    "“{value}” is not a moment in time. Write it as the export does — 2026-03-20T21:30:00.000Z — or leave it empty for now.",
  "transfer.import.stock_movement.quantity_required":
    "A movement needs a quantity: positive for stock coming in, negative for stock going out.",
  "transfer.import.stock_movement.unit_required": "A movement needs the code of the unit it moves.",
  "transfer.import.stock_movement.unknown_unit":
    "There is no product unit with the code “{value}”.",
  "transfer.import.stock_movement.ambiguous_unit":
    "More than one product unit has the code “{value}”, so the row cannot say which one moved. Give them distinct codes first.",
  "transfer.import.stock_movement.unknown_location":
    "There is no stock location with the key “{value}”.",
  "transfer.import.stock_movement.cost_amount_missing":
    "This row names a cost currency or rate but no cost. Fill in the cost, or empty the other two — an empty cost records the movement as uncosted, never as free.",
  "transfer.import.stock_movement.rate_invalid":
    "“{value}” is not a rate. Write a positive decimal with a point, such as 0.92.",
  "transfer.import.stock_movement.recorded":
    "This movement is already recorded, and a recorded movement cannot be changed. Restore the column to what the export wrote, and record a correcting movement instead.",
  // A serial row moves its piece through the piece's lifecycle (#1128).
  "transfer.import.stock_movement.serial_no_transition":
    "An adjustment changes the count and never the piece, so it cannot name a serial. Record it in this shop through a stocktake or a cost correction.",
  "transfer.import.stock_movement.serial_quantity":
    "A row with a serial moves exactly one piece: 1 when it comes in, -1 when it goes out.",
  "transfer.import.stock_movement.serial_unknown":
    "This unit has no piece with this serial. Import the row that received it first.",

  // --- the content-entry export (M57 T57.3) ---------------------------------
  "transfer.export.entries.type_required":
    "Choose a content type first. An entry's columns are its type's, so a file covering every type would carry every type's fields — mostly empty, and changing shape whenever an unrelated type gains a field.",
  "transfer.export.entries.unknown_type": "There is no content type with the key “{typeKey}”.",
};
