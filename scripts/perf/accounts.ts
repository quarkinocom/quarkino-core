/**
 * The two accounts a benchmark acts as (#1134). Shared by the runners, which
 * mint their sessions, and by the perf seed, which gives them their rows.
 * Kept apart from `actors.ts` so the seed does not load the app to learn two
 * addresses.
 */

/** The administrator every admin entry acts as. */
export const PERF_ADMIN_EMAIL = "perf-admin@perf.test";

/**
 * The member every `/me` entry acts as. `perf:seed --member` gives this
 * account a history (orders, addresses, notifications…), so a member read is
 * measured over the rows a real customer has rather than over nothing.
 */
export const PERF_MEMBER_EMAIL = "perf-member@perf.test";
