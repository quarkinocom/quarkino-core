import type {} from "../../generated/prisma/enums.js";
import { hasCapability, type Capability, type CapabilitySet } from "../authz/capabilities.js";

/**
 * Per-group capability gating for the settings registry (M26 T26.3).
 *
 * The settings store is a flat, key-based registry where every row carries a
 * `group` string. Most groups are ordinary admin surface, guarded by the
 * baseline `settings:manage` capability the router already enforces. A few
 * groups are INSTALL-LEVEL — readable and editable only by the developer/owner
 * tier — so they declare a stricter `requiredCapability` here.
 *
 * This map is the single seam M27 hooks language activation into: registering
 * the `locales` group with `requiredCapability: "locales:manage"` makes it
 * automatically developer-gated everywhere the settings API enforces this map,
 * with no further plumbing.
 */

/** Baseline capability for any group not listed as install-level. */
export const DEFAULT_SETTINGS_CAPABILITY: Capability = "settings:manage";

/**
 * Install-level groups → the capability required to see or change them. Keep
 * this the ONLY place a settings group is elevated above the baseline.
 */
const GROUP_CAPABILITY: Readonly<Record<string, Capability>> = {
  // Root/instance identity & provisioning surface — developer/owner tier only.
  instance: "instance:manage",
  // Language activation (M27) — enabling/disabling locales + the default is an
  // install-level act, gated to the developer/owner tier (invisible to a super-admin).
  locales: "locales:manage",
};

/** The capability required to read or write a settings group (default `settings:manage`). */
export function capabilityForGroup(group: string): Capability {
  return GROUP_CAPABILITY[group] ?? DEFAULT_SETTINGS_CAPABILITY;
}

/** Whether a group is gated above the baseline `settings:manage` capability. */
export function isGatedGroup(group: string): boolean {
  return group in GROUP_CAPABILITY;
}

/** Whether an admin may access (read/write) the given settings group. */
export function canAccessGroup(capabilities: CapabilitySet, group: string): boolean {
  return hasCapability(capabilities, capabilityForGroup(group));
}

/**
 * The gated groups this admin may NOT see, for use as a query-level exclusion.
 *
 * The settings list used to read every row and filter the gated ones out in
 * memory. That cannot be paginated: `skip`/`take` would slice the unfiltered
 * set, so a page could arrive short, and `total` would count rows the admin is
 * not allowed to know exist. Excluding in the query keeps skip, take and count
 * all operating on exactly the visible set (#531).
 *
 * Only the handful of groups in `GROUP_CAPABILITY` can ever be excluded — every
 * other group is baseline `settings:manage`, which the router already enforced
 * before the handler ran.
 */
export function deniedGroups(capabilities: CapabilitySet): string[] {
  return Object.keys(GROUP_CAPABILITY).filter((group) => !canAccessGroup(capabilities, group));
}
