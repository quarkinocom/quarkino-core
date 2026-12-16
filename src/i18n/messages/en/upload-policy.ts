/**
 * English catalog — upload policies and attachments (M36).
 *
 * A policy's own refusals, kept apart from `media.*`: those are what happens to
 * a file, these are what an operator got wrong about the RULE. The two are read
 * by different people at different moments.
 */
export const enUploadPolicy: Readonly<Record<string, string>> = {
  "upload_policy.not_found": "That upload policy does not exist.",
  "upload_policy.key_taken": 'An upload policy with the key "{key}" already exists.',
  "upload_policy.key_invalid":
    '"{key}" is not a valid key. Use lower-case letters, digits and underscores, starting with a letter.',
  "upload_policy.name_required": "An upload policy needs a name.",
  "upload_policy.system_policy_undeletable":
    'The "{key}" policy ships with the system and cannot be deleted.',
  "upload_policy.in_use_by_fields":
    "{count} field(s) still name this policy: {fields}. Point them elsewhere first.",
  "upload_policy.size_not_integer": "{field} must be a whole number of bytes, and not negative.",
  "upload_policy.files_range_inverted":
    "A policy cannot accept at most {max} files while requiring at least {min}.",
  "upload_policy.max_files_too_small": "A policy must accept at least one file.",
  "upload_policy.max_bytes_required": "An upload policy needs a maximum size.",
  "upload_policy.max_bytes_too_small": "The maximum size must be at least one byte.",
  "upload_policy.bytes_range_inverted":
    "A policy cannot accept at most {max} bytes while requiring at least {min}.",
  "upload_policy.mime_invalid": '"{value}" is not a media type. Write it as "type/subtype".',
  "upload_policy.extension_invalid": '"{value}" is not a file extension.',
  "upload_policy.kind_unknown": '"{value}" is not a kind of asset.',
  "upload_policy.kind_max_bytes_invalid": "The per-kind size limits must be an object.",
  "upload_policy.rendition_set_invalid": "The rendition set must be an object.",
  "upload_policy.rendition_invalid": "The rendition {value} is not valid.",
  "upload_policy.rendition_name_invalid":
    '"{value}" is not a valid rendition name. Use lower-case letters, digits and underscores.',
  "upload_policy.too_many_renditions": "A policy may declare at most {max} renditions.",
  "upload_policy.rendition_too_large": "A rendition may be at most {max} pixels on either side.",
  "upload_policy.unknown_key": 'There is no upload policy with the key "{key}".',
  "upload_policy.config_not_supported": 'A "{type}" field takes no upload configuration.',

  // What the enforcer refuses, phrased for whoever is holding the file.
  // Three sentences, one refusal (#1026). The unit is chosen by
  // `byteLimitRefusal` so the number is EXACT: a 1.5 MB policy said "2 MB"
  // before, and every policy under 512 KB said "0 MB" — a limit no file can
  // satisfy. The keys are literals rather than a built string, so a grep and
  // the reachability guard can both see them.
  "upload.too_large": "That file is larger than the {mb} MB this policy allows.",
  "upload.too_large_kb": "That file is larger than the {kb} KB this policy allows.",
  "upload.too_large_bytes": "That file is larger than the {bytes} bytes this policy allows.",
  "upload.too_small": "That file is smaller than this policy accepts.",
  "upload.type_not_allowed": 'Files of type "{type}" are not accepted here.',
  "upload.extension_not_allowed": 'Files ending in ".{value}" are not accepted here.',
  "upload.kind_not_allowed": "That kind of file is not accepted here.",
  "upload.content_mismatch": "That file's contents do not match the type it claims to be.",
  "upload.too_few_files": "At least {min} file(s) are required.",
  "upload.too_many_files": "At most {max} file(s) may be uploaded here.",

  // The refusals the PARSER produces, before any policy is consulted (#924,
  // #1038). They cannot name a policy — the abort happens before the kind, and
  // therefore before the policy's cap, is knowable — so they name the request
  // ceiling instead, in the same words the per-policy refusal above uses.
  "upload.over_request_ceiling": "That file is larger than the {mb} MB a single request may carry.",
  "upload.over_request_ceiling_kb":
    "That file is larger than the {kb} KB a single request may carry.",
  "upload.over_request_ceiling_bytes":
    "That file is larger than the {bytes} bytes a single request may carry.",
  "upload.malformed_multipart": "That upload could not be read as a file upload.",
  "upload.too_many_parts": "That upload carried more parts than a single request may contain.",

  // Attachments (T36.2).
  "attachment.group_undeclared": '"{group}" is not a media role declared for a {ownerType}.',
  "attachment.owner_type_unknown": '"{ownerType}" has no declared media roles.',
  "attachment.duplicate": "That file is already attached here in this role.",
  "attachment.asset_still_attached":
    "That file is used in {count} place(s). Remove it there first, or delete it with force.",

  // Attachment metadata as a field set (T60.10).
  "attachment.field_set_missing":
    '"{group}" is shaped by the field set "{fieldSet}", which is missing or inactive.',
  "attachment.metadata_invalid": "This attachment's details are not valid.",

  // Per-policy storage target (T60.9).
  "upload_policy.storage_target_invalid":
    '"{target}" is not a valid storage target name: lowercase letters, digits and underscores, starting with a letter.',
  "upload_policy.storage_target_unknown":
    'No storage target named "{target}" is configured on this instance. Configure MEDIA_TARGET_* for it, or leave the target empty to use the default.',
  "upload_policy.private_on_public_target":
    'A private policy cannot store its files in "{target}": that bucket is configured as publicly readable, so anyone holding an object URL could read them without signing in.',

  // Batch regeneration (T36.4b).
};
