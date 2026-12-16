/**
 * The root organisation (M33 T33.4a).
 *
 * Written by the migration, not by the install, and deliberately so: a
 * database that has run the migration has no user outside an organisation, and
 * that unconditional guarantee is what lets every code path skip the "when
 * there is no organisation" branch. A guarantee that only holds once an install
 * has run is a guarantee with a gap in it.
 *
 * The id is fixed rather than a cuid so the migration, the test reset and a
 * console session can all name the same row without a lookup.
 */
export const ROOT_ORGANIZATION_ID = "org_root";
export const ROOT_ORGANIZATION_KEY = "root";
