import type {} from "../../generated/prisma/enums.js";
import { hasCapability, type Capability, type CapabilitySet } from "../authz/capabilities.js";
import { capabilitiesHoldPermission } from "../authz/permission-resolver.js";
import { BadRequestError, ForbiddenError } from "../../utils/app-error.js";

/**
 * The canonical map of an admin "resource" (a list screen) to the capability
 * that guards it (M21). Saved views (T21.4) and bulk actions (T21.5) both key
 * off this single source, so a resource is authorized in exactly one place.
 */
export const ADMIN_RESOURCES = {
  users: "users:manage",
  orders: "orders:manage",
  entries: "content:manage",
  submissions: "submissions:manage",
  coupons: "coupons:manage",
  taxonomies: "taxonomy:manage",
  media: "media:manage",
  forms: "forms:manage",
  specs: "specs:manage",
  cases: "cases:manage",
  case_documents: "cases:manage",
  ugc: "ugc:manage",
  public_profiles: "ugc:manage",
} as const satisfies Record<string, Capability>;

/**
 * Resources whose list screen is reached by a permission narrower than the
 * coarse capability (F-408): a reader who may list the library may open it.
 */
const RESOURCE_LIST_PERMISSIONS: Partial<Record<string, string>> = { media: "media.list" };

export type AdminResource = keyof typeof ADMIN_RESOURCES;

/**
 * Lists that views are kept of, and nothing else keyed here (#296). The people
 * of an organisation are accounts of the instance: a label on one or a bulk
 * action over them is the instance's (`users`), so `people` is not a resource
 * of those two.
 */
const VIEW_ONLY_RESOURCES = {
  people: { capability: "users:manage", permission: "users.list" },
} as const satisfies Record<string, { capability: Capability; permission: string }>;

/** A list an operator may keep views of. */
export type ViewResource = AdminResource | keyof typeof VIEW_ONLY_RESOURCES;

export const VIEW_RESOURCES = [
  ...Object.keys(ADMIN_RESOURCES),
  ...Object.keys(VIEW_ONLY_RESOURCES),
] as ViewResource[];

export function isViewResource(resource: string): resource is ViewResource {
  return isAdminResource(resource) || Object.hasOwn(VIEW_ONLY_RESOURCES, resource);
}

export function isAdminResource(resource: string): resource is AdminResource {
  return Object.prototype.hasOwnProperty.call(ADMIN_RESOURCES, resource);
}

/** The capability guarding a resource (or undefined for an unknown resource). */
export function capabilityForResource(resource: string): Capability | undefined {
  return isAdminResource(resource) ? ADMIN_RESOURCES[resource] : undefined;
}

/**
 * Assert an admin may act on a resource: 400 for an unknown resource, 403 when
 * the admin lacks its capability. Callers use this before any read/write so a
 * shared saved view or bulk action can't touch a screen the admin can't reach.
 */
export function assertResourceAllowed(resource: string, capabilities: CapabilitySet): void {
  const capability = capabilityForResource(resource);
  if (!capability)
    throw new BadRequestError({ messageKey: "admin.unknown_resource", params: { resource } });
  assertReached(resource, capabilities, capability, RESOURCE_LIST_PERMISSIONS[resource]);
}

/** The same for the views kept of a list, which some lists have and nothing else (#296). */
export function assertViewResourceAllowed(resource: string, capabilities: CapabilitySet): void {
  if (!Object.hasOwn(VIEW_ONLY_RESOURCES, resource)) {
    return assertResourceAllowed(resource, capabilities);
  }
  const { capability, permission } =
    VIEW_ONLY_RESOURCES[resource as keyof typeof VIEW_ONLY_RESOURCES];
  assertReached(resource, capabilities, capability, permission);
}

function assertReached(
  resource: string,
  capabilities: CapabilitySet,
  capability: Capability,
  permission: string | undefined,
): void {
  const reached =
    hasCapability(capabilities, capability) ||
    (permission !== undefined && capabilitiesHoldPermission(capabilities, permission));
  if (!reached) {
    throw new ForbiddenError({
      messageKey: "admin.missing_capability_resource",
      params: { resource },
    });
  }
}
