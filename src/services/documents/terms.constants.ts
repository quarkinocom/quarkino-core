/**
 * The bounds of a document and its versions (M80 T80.15), apart from the
 * service so the request schemas and the service can both read them.
 */

/** A document's key: lower case, as `terms` or `refund-policy`. */
export const DOCUMENT_KEY_PATTERN = "^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$";
/** The longest text one locale of a version may carry. */
export const DOCUMENT_BODY_MAX_LENGTH = 200_000;
/**
 * The most documents a sign-in body may say it accepts (#1377). An instance
 * asks a new account for a handful; a list longer than this is not a person
 * ticking boxes.
 */
export const REGISTRATION_ACCEPTANCES_MAX = 20;
