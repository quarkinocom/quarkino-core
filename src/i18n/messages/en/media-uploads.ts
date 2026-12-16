/**
 * English catalog — direct uploads, scanning and focal points (M60).
 *
 * Its own domain file rather than additions to `media.ts` or
 * `upload-policy.ts`, on the M36 precedent and for the same reason: those two
 * are already split by WHO is reading them — `media.*` is what happened to a
 * file, `upload_policy.*` is what an operator got wrong about a rule. These are
 * a third audience again: what happened to a CAPABILITY the server issued, read
 * by whoever is holding a grant that no longer works.
 */
export const enMediaUploads: Readonly<Record<string, string>> = {
  // --- the grant itself ---------------------------------------------------
  "upload_grant.not_found": "That upload was not found.",
  "upload_grant.expired": "This upload window has closed. Ask for a new one and upload again.",
  "upload_grant.object_missing":
    "Nothing was uploaded under this grant. Send the file first, then confirm.",
  // A day, not the limiter's hour, and the sentence says so: the two refusals
  // are different facts. "Slow down" is the limiter; this is "the allowance is
  // spent", and a client that backed off and retried on it would retry until
  // the window moves.
  "upload_grant.quota_exceeded_actor":
    "You have started {limit} uploads in the last day, which is this account's allowance. Finish the ones you started, or try again once the window has moved.",
  "upload_grant.quota_exceeded_organization":
    "This organisation has started {limit} uploads in the last day, which is its allowance. Try again once the window has moved.",
  // Deliberately says nothing about WHAT was wrong with the bytes. The caller
  // uploaded a file whose contents contradict what they declared, and naming
  // the sniffed type would turn confirm into a file-type oracle for objects the
  // caller may not own.
  "upload_grant.confirm_in_flight":
    "This upload is already being confirmed. Try again in a moment.",
  "upload_grant.content_rejected":
    "The uploaded file is not what this upload was authorised for, and it has been discarded.",
  // The condition, and nothing about the bytes. The conditions came from this
  // server and were handed to this caller, so naming one discloses nothing they
  // did not already hold — whereas describing the file would make an upload
  // endpoint an inspection oracle for anybody with one spent grant.
  "upload_grant.condition_refused":
    "Storage refused this upload: the condition {condition} was not satisfied.",

  // --- focal points (T60.8) -----------------------------------------------
  "media.focal_point_not_an_image": "Only an image can carry a focal point.",

  // --- video posters (#1129) ----------------------------------------------
  "media.poster_not_video": "Only a video can carry a poster.",
  "media.poster_not_image": "A poster must be an image.",
  "media.poster_not_found": "No image with this id was found to use as the poster.",
  "media.poster_visibility":
    "The poster must have the video's privacy: a private video takes a private image, and a public video a public one.",

  // --- scanning (T60.6) ---------------------------------------------------
  // Admin-facing. The PUBLIC refusal for an unscanned or infected asset is the
  // ordinary `media.media_not_found`, because the proxy must not disclose that
  // an object exists and is being withheld.
};
