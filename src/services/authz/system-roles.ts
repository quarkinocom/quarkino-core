import {
  CAPABILITIES,
  DEVELOPER_CAPABILITIES,
  UNASSIGNED_BY_DEFAULT,
  type Capability,
} from "./capabilities.js";

/**
 * The five system roles the instance provisions (M33 T33.1a).
 *
 * These are domain knowledge, not install data: the escalation guards rank an
 * actor by them, the resolver falls back through them while `adminRole`
 * survives, and the reference-data sync writes them (`reference-data.ts`). A
 * definition three consumers share lives beside the first of them.
 */

const DEVELOPER_ONLY: ReadonlySet<string> = new Set(DEVELOPER_CAPABILITIES);

/**
 * Capabilities no seeded role carries (#560).
 *
 * Subtracted from BOTH derived sets below, developer included. "Not held by any
 * role by default" is the owner's decision and it means every role: a developer
 * who holds it out of the box would make the supervisory power arrive with the
 * install rather than with a decision, which is the thing being avoided.
 */
const UNASSIGNED: ReadonlySet<string> = new Set(UNASSIGNED_BY_DEFAULT);

/** Every capability a seeded role may carry — the two exclusions applied. */
const GRANTED_BY_DEFAULT: readonly Capability[] = CAPABILITIES.filter((c) => !UNASSIGNED.has(c));

/** Every capability except the developer tier — what a super-admin holds. */
export const SUPER_ADMIN_CAPABILITIES: readonly Capability[] = GRANTED_BY_DEFAULT.filter(
  (c) => !DEVELOPER_ONLY.has(c),
);

/** The seven system roles, by key: what a capability's `grantedTo` may name (M72 T72.5). */
export type SystemRoleKey =
  | "developer"
  | "super_admin"
  | "editor"
  | "fulfillment"
  | "support"
  | "support_agent"
  | "support_lead";

export interface SystemRoleSpec {
  key: SystemRoleKey;
  /**
   * The grants this role carries.
   *
   * **Stated, not derived** (#537). These lists used to be produced by
   * `capabilitiesFor(adminRole)` — a function that mapped the legacy enum to a
   * capability set. With the enum gone there is nothing to map from, so the
   * grants live here, which is where a reader looks for them anyway. The sets
   * are exactly what the enum produced; a test pins that so the move cannot
   * have quietly changed anyone's access.
   */
  capabilities: readonly Capability[];
  name: string;
  description: string;
  /** Rank for "may A act on B" — see `Role.level`. */
  level: number;
  sortOrder: number;
  /** Stable id, shared with the migration so both paths produce one row. */
  id: string;
}

export const SYSTEM_ROLES: readonly SystemRoleSpec[] = [
  {
    id: "role_sys_developer",
    key: "developer",
    // Everything the install tier is given, including the two developer-only
    // capabilities — but NOT the ones registered unassigned, which are held by
    // nobody until an instance decides otherwise (#560).
    capabilities: GRANTED_BY_DEFAULT,
    name: "Developer",
    description:
      "The install/owner tier: everything, including the root settings a super-admin cannot reach.",
    level: 100,
    sortOrder: 10,
  },
  {
    id: "role_sys_super_admin",
    key: "super_admin",
    // Everything EXCEPT the developer tier — expressed as the difference so a
    // new capability reaches super-admin automatically, as it always did.
    capabilities: SUPER_ADMIN_CAPABILITIES,
    name: "Super admin",
    description: "Every administrative capability except the developer-only tier.",
    level: 80,
    sortOrder: 20,
  },
  {
    id: "role_sys_editor",
    key: "editor",
    capabilities: [
      "content:manage",
      "forms:manage",
      "media:manage",
      "menus:manage",
      "specs:manage",
      "taxonomy:manage",
    ],
    name: "Editor",
    description: "Content, media, forms, menus, taxonomy and specs.",
    level: 40,
    sortOrder: 30,
  },
  {
    id: "role_sys_fulfillment",
    key: "fulfillment",
    // The desk joins fulfilment (M39): building an order for a customer on the
    // phone is this role's job. The two money powers deliberately do NOT —
    // `order_discounts:manage` and `order_payments:manage` are the internal-fraud
    // pair, and a seeded role holding both is exactly the control D39.5 exists
    // to keep. A super-admin can mint a role carrying either the moment an
    // instance wants one.
    //
    // `payments:review` (M81 T81.8) joins it because this role held the whole
    // payments queue through `orders.create` until the queue was split by what
    // a payment is for: whoever confirmed a top-up's receipt yesterday still does.
    capabilities: [
      "coupons:manage",
      "order_desk:manage",
      "orders:manage",
      "payments:review",
      "shipping:manage",
    ],
    name: "Fulfillment",
    description: "Orders, the order desk, shipping and coupons.",
    level: 40,
    sortOrder: 40,
  },
  {
    id: "role_sys_support",
    key: "support",
    capabilities: ["cases:manage", "newsletter:manage", "submissions:manage", "ugc:manage"],
    name: "Support",
    description: "Leads, newsletter, user cases and community moderation.",
    level: 40,
    sortOrder: 50,
  },
  // The helpdesk's two (D-011 §8.1, #182). Present on every instance, as every
  // system role is, and holding their grants inert where the module does not
  // run, as `support` holds `cases:manage` where engagement does not.
  {
    id: "role_sys_support_agent",
    key: "support_agent",
    capabilities: ["helpdesk:work"],
    name: "Support agent",
    description: "Works the helpdesk queues of their departments, and what is assigned to them.",
    level: 40,
    sortOrder: 60,
  },
  {
    id: "role_sys_support_lead",
    key: "support_lead",
    capabilities: [
      "helpdesk:assign",
      "helpdesk:moderate",
      "helpdesk:oversee",
      "helpdesk:reports",
      "helpdesk:work",
    ],
    name: "Support lead",
    description:
      "Everything an agent does, over the whole organisation's helpdesk, with assignment, moderation and reports.",
    level: 40,
    sortOrder: 70,
  },
];

/** Their keys, in their order. */
export const SYSTEM_ROLE_KEYS: readonly SystemRoleKey[] = SYSTEM_ROLES.map((role) => role.key);
