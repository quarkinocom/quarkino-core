/** English catalog — media / uploads (M27 T27.9 batch D). */
export const enMedia: Readonly<Record<string, string>> = {
  "media.file_is_not_a_valid_svg": "File is not a valid SVG.",
  "media.svg_with_a_doctype_or_entity": "SVG with a DOCTYPE or ENTITY declaration is not allowed.",
  "media.asset_not_found": "Asset not found.",
  "media.could_not_read_image_dimensions": "Could not read image dimensions.",
  "media.file_required": "A file is required.",
  "media.media_not_found": "Media not found.",
  "media.media_variant_not_found": "Media variant not found.",
  "media.refusal_page_title": "This file was not opened",
  "media.refusal_page_try_again": "Try again",
  "media.private_link_invalid": "This link is not valid, or has expired. Ask for a new one.",
  "media.private_link_case_document":
    "A case document is opened from its case, with a single-use link.",
  "media.private_link_opened_elsewhere": "This file is opened from the record it belongs to.",
  "media.private_link_public_file": "This file is public: use its ordinary address.",
  "media.scanning_off":
    "Checking files for malware is switched off, so this file cannot be checked. Switch it on in the settings first.",
  "media.rescan_not_needed":
    "Only a file whose check failed, or that was never checked, can be checked again.",
  "media.private_link_being_checked": "This file is still being checked. Try again in a moment.",
  "media.private_link_not_recorded":
    "This file holds personal data, and opening it could not be recorded, so it was not opened. Try again in a moment.",
  "media.private_link_withheld":
    "This file did not pass its check, or could not be checked, so it is not given out.",
  "media.expected_multipart": "Expected a file upload (multipart/form-data).",
  "media.file_too_large": "The uploaded file is too large.",
  // Storage locations (#158).
  // The storage surface of the panel (#158).
  "storage.instance_only":
    "Storage is configured for the whole instance, so only an operator who speaks for the instance may read or change it.",
  "storage.endpoint_invalid":
    "{field} must be an http or https URL with no credentials, query or fragment, and not a link-local address.",
  "storage.location_name_invalid":
    '"{name}" cannot name a storage location: use lower-case letters, digits and underscores, starting with a letter, and not "local".',
  "storage.location_name_taken":
    'A storage location named "{name}" is already configured in the panel.',
  "storage.location_not_found": "No storage location of that name is configured.",
  "storage.location_keeps_copies":
    '"{name}" was the mirror and still holds copies. Every file deleted here is deleted there too, and that ends when the location is removed: copies of files deleted later, an erased person\'s among them, would stay in it. Empty it at your storage provider, then confirm.',
  "storage.location_holds_objects":
    'Files are stored at "{name}", so its bucket and endpoint cannot change and it cannot be removed. Move the files with a storage migration first.',
  "storage.location_receives_private_files":
    '"{name}" holds or receives private files, so it cannot be declared publicly readable.',
  "storage.location_in_use": '"{name}" is still {by}. Choose another location for that first.',
  // What a location is used as, in a refusal (#358).
  "storage.location_use.active": "where new files are stored",
  "storage.location_use.private": "where private files are stored",
  "storage.location_use.fallback": "the fallback location",
  "storage.location_use.mirror": "the mirror",
  "storage.location_use.upload_policies": "the target of an upload policy",
  "storage.location_in_migration":
    'A storage migration is using "{name}". Wait for it to end, or cancel it.',
  "storage.credentials_pair": "Send the access key id and the secret access key together.",
  "storage.not_initialised":
    "The storage state has not been written yet. Run the upgrade (quarkino upgrade) once.",
  "storage.migration_same_store":
    "The source and the target are the same store (one directory, or one endpoint and bucket). Nothing would move, and removing the source afterwards would delete the only copy.",
  "storage.migration_private_to_public":
    '"{name}" is publicly readable, and the source holds private files. Choose a private target.',
  "storage.migration_in_progress":
    "A migration between storage locations is already queued or running. Wait for it to end, or cancel it.",
  "storage.migration_unknown_table":
    "Files are recorded in tables the migration does not know how to move ({tables}). Nothing was started.",
  "storage.migration_not_found": "No storage migration with that id.",
  "storage.migration_not_running":
    "This migration is not waiting or running any more: it is {status}.",
  // A migration's status as a refusal names it (#221).
  "storage.migration_status.QUEUED": "waiting to start",
  "storage.migration_status.RUNNING": "still running",
  "storage.migration_status.COMPLETED": "completed",
  "storage.migration_status.FAILED": "failed",
  "storage.migration_status.CANCELLED": "cancelled",
  "storage.migration_status.DRY_RUN": "a dry run",
  "storage.migration_not_completed":
    "Only a migration that has ended, completed, failed or cancelled, and was not a dry run, can have its source cleared. This one is {status}.",
  "storage.source_deletion_requested":
    "Removing this migration's source copies has already been asked for.",
  "storage.source_in_use":
    '"{name}" is still {by}. Choose another location for that before removing its copies.',
  "storage.window_location_invalid":
    '"{name}" cannot be the {role} location: it is the active location.',
  "storage.mirror_public": '"{name}" is publicly readable, so it cannot mirror private files.',
  "storage.migration_unrecorded":
    "Some stored files do not record their location yet. Run the upgrade (quarkino upgrade) once, then try again.",
  "storage.migration_activate_not_active":
    'Only the active location can be switched away from: the active location is "{active}", not "{name}". Move the files without switching, or migrate from the active location.',
  "storage.migration_activate_public":
    '"{name}" is publicly readable: switching to it would send private files there. Choose a private location for private files and private upload rules first.',
  "media.asset_moving":
    "This file is being moved to another storage location. Try again in a moment.",
  "storage.private_location_public":
    '"{name}" is publicly readable, so it cannot hold private files and generated documents.',
  "media.private_on_public_location":
    'This file is private, and the storage location "{location}" is publicly readable: anyone holding an object URL could read it without signing in. Point this upload rule at a private location, or declare the bucket private.',
  // Dynamic (interpolated) media messages (M27 T27.9b).
  "media.unsupported_image_type": "Unsupported image type: {type}",
  "media.image_too_large": "Image exceeds the {mb}MB limit.",
  // 🔴 Distinct from `upload.content_mismatch` on purpose (#923). Both mean "not
  // usable as an image", and the remedies differ: bytes that were never an
  // image need converting, an image that arrived incomplete needs sending
  // again. A truncated PNG passes the magic-byte sniff, the IHDR header and the
  // dimension read, and only fails inside the encoder.
  "media.image_undecodable":
    "That image could not be read all the way through — it looks incomplete. Try uploading it again.",
  "media.image_dimensions_too_large": "Image dimensions exceed {max}px (got {width}×{height}).",
  "media.video_too_large": "Video exceeds the {mb}MB limit.",
  "media.unsupported_video_type": "Unsupported video type: {type}",
  "media.svg_too_large": "SVG exceeds the {kb}KB limit.",
  // The library's metadata (#1470 D3).
  "media.metadata_locale_not_enabled":
    "That language is not enabled here, so a text in it could not be shown to anyone.",
  "media.folder_and_unfiled": "Ask for a folder or for assets in no folder, not both.",
};
