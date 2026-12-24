/**
 * English catalog — the divisions import: an operator's own places, loaded
 * from a spreadsheet. Each is one row's reason, rendered in the failure report
 * beside the row; `{value}` is what the operator wrote in the column.
 */
export const enDivisionImports: Readonly<Record<string, string>> = {
  "transfer.import.division.key_required": "A place needs a key: it is what names it in a file.",
  "transfer.import.division.key_invalid":
    "“{value}” is not a key: use lower-case letters, digits, “.”, “_” or “-”, up to 64 characters.",
  "transfer.import.division.duplicate_key":
    "The key “{value}” is on an earlier row of this file. A key names one place.",
  "transfer.import.division.level_invalid":
    "“{value}” is not a level: use PROVINCE, CITY, TOWN or NEIGHBOURHOOD.",
  "transfer.import.division.parent_required":
    "A place needs a parent: a place's key, a country code (IR), a province's ISO code (IR-23) or a pack's key.",
  "transfer.import.division.parent_is_self": "A place cannot be its own parent (“{value}”).",
  "transfer.import.division.unknown_parent":
    "There is no place “{value}”: name a place on an earlier row, one already in the tree, or a country code.",
  "transfer.import.division.level_not_deeper":
    "A place sits below its parent's level, and a town does not sit under a city (level / parent's level: {value}).",
  "transfer.import.division.level_above_children":
    "This place has places under it that would no longer be below a {value}.",
  "transfer.import.division.name_required": "A place needs a name in English.",
  "transfer.import.division.name_too_long": "A name is at most {value} characters.",
  "transfer.import.division.name_required_in_locale":
    "A place in this country needs a name in this language ({value}). Enable the language if the column is missing.",
  "transfer.import.division.name_taken":
    "Another place under the same parent, named by another key or a pack, is already called “{value}”.",
  "transfer.import.division.iso_invalid":
    "“{value}” is not an ISO code this place may carry: only a province has one, and it starts with its country's code.",
  "transfer.import.division.iso_taken":
    "The province with the ISO code “{value}” is already named by another key or a pack.",
  "transfer.import.division.coordinate_out_of_range":
    "“{value}” is out of range: a latitude is between -90 and 90, a longitude between -180 and 180.",
  "transfer.import.division.skip.unchanged":
    "The place already holds what this row says: nothing to change.",
  "transfer.import.division.skip.edited":
    "The place was edited in the panel since a file wrote it, and the panel’s value is kept.",
  "transfer.import.division.skip.own_names":
    "The place was there before any file named it and keeps its own names; this row only gave it its key.",
  "transfer.import.division.skip.deleted":
    "The place was deleted in the panel after a file made it, and a file does not bring it back.",
  "transfer.import.division.skip.deleted_with_parent":
    "The place was deleted in the panel with the place above it, and a file does not bring either back.",
  "transfer.import.division.skip.adopted":
    "A division pack took this place over, and its key is the pack’s now. Edit the place in the panel.",
  // --- an apply refused before it starts ----------------------------------
  "transfer.import.division.blocking_apply":
    "All-or-nothing would apply these {rows} places in one transaction, and past {limit} rows that holds the tree for longer than a customer should wait: while it runs, edits to places, and customers saving an address in a place it renames or keys, wait until it ends. Apply in best-effort mode, which commits one row at a time, or run it in a quiet window and confirm that you know it blocks.",
};
