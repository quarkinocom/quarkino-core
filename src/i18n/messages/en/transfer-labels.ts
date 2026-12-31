/** English catalogue: the exporters' and importers' names, descriptions and columns, as the catalogues show them (#20 D14). A file keeps the English header. */
export const enKernelTransferLabels: Readonly<Record<string, string>> = {
  "kernel_transfer.export.geo_divisions.description":
    "The places an operator loaded from a spreadsheet, one row each, parents first: the key, the parent, the level, the name in English and in every other enabled language, the ISO code of a province, and the coordinates. Edit the file and import it back: the key is what names a place.",
  "kernel_transfer.export.geo_divisions.label": "Places",
  "kernel_transfer.export.people_of_organization.description":
    "Who dealt with this organisation, one row each: how and since when, and the figures you may read. The name, email and phone are the ones this organisation's own records hold, and need the additional personal-data permission.",
  "kernel_transfer.export.people_of_organization.label": "People of the organisation",
  "kernel_transfer.export.system_audit_logs.description":
    "The audit trail, one row per entry, oldest first, narrowed like the list: by action, the record it was done to, actor and date. The actor, the acting operator and the metadata are the personal columns.",
  "kernel_transfer.export.system_audit_logs.label": "Audit log",
  "kernel_transfer.field.acting_operator_id": "Acting operator id",
  "kernel_transfer.field.action": "Action",
  "kernel_transfer.field.actor_id": "Actor id",
  "kernel_transfer.field.email": "Email",
  "kernel_transfer.field.entry_id": "Entry id",
  "kernel_transfer.field.first_name": "First name",
  "kernel_transfer.field.first_relation_at": "Customer since",
  "kernel_transfer.field.iso_code": "ISO code",
  "kernel_transfer.field.key": "Key",
  "kernel_transfer.field.last_name": "Last name",
  "kernel_transfer.field.last_relation_at": "Last seen here",
  "kernel_transfer.field.latitude": "Latitude",
  "kernel_transfer.field.level": "Level",
  "kernel_transfer.field.longitude": "Longitude",
  "kernel_transfer.field.metadata": "Metadata",
  "kernel_transfer.field.name": "Name",
  "kernel_transfer.field.organisation": "Organisation",
  "kernel_transfer.field.parent": "Parent",
  "kernel_transfer.field.phone": "Phone",
  "kernel_transfer.field.recorded_at": "Recorded at",
  "kernel_transfer.field.relations": "Relations",
  "kernel_transfer.field.target_id": "Target id",
  "kernel_transfer.field.target_type": "Target type",
  "kernel_transfer.import.geo_divisions.description":
    "Load your own places from a spreadsheet: provinces, cities, towns and neighbourhoods, each with a key of yours, its parent's key (or a country code, a province's ISO code or a pack's key), its level, its name in English and in each other enabled language, and, when known, a province's ISO code and the coordinates. A re-import updates by key, and leaves a place edited in the panel since as it is. A province whose ISO code is already in the tree is bound to that province: it takes the file's names in other languages while it has none, and keeps its own English name and coordinates.",
  "kernel_transfer.import.geo_divisions.label": "Places",

  // --- the filters (backlog 1474) ---
  "kernel_transfer.filter.action.label": "Action",
  "kernel_transfer.filter.actor.description": "Only what this account did.",
  "kernel_transfer.filter.actor.label": "Done by",
  "kernel_transfer.filter.recorded_from.label": "Recorded from",
  "kernel_transfer.filter.recorded_to.label": "Recorded before",
  "kernel_transfer.filter.search.description": "Only the people the list's own search finds.",
  "kernel_transfer.filter.search.label": "Search",
  "kernel_transfer.filter.target_id.description":
    "Only what was done to this one record. Give its kind too.",
  "kernel_transfer.filter.target_id.label": "Target id",
  "kernel_transfer.filter.target_type.description": "What kind of record the action was done to.",
  "kernel_transfer.filter.target_type.label": "Target type",
};
