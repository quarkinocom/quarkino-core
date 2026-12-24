import type { Capability } from "../authz/capabilities.js";

/**
 * The white-label feature contract (M23). A `FeatureDefinition` is the code-owned
 * *metadata* for one optional module (label, group, dependencies, the capability
 * its screens use). Whether it's actually ON for this instance lives in the
 * `FeatureFlag` table (T23.2) — the registry never stores state. The registry is
 * self-registering (a co-located `*.features.ts` + one import), mirroring the M10
 * notification-event and M19 dashboard-widget registries.
 *
 * A `core` feature is structural (auth/content/…) and can never be disabled; an
 * optional feature can be toggled from the panel, gating its routes + its whole
 * admin surface (nav/search/bulk/widgets) on and off with no redeploy.
 */
export interface FeatureDefinition {
  /** Stable machine key, snake_case, e.g. "cases", "two_factor". */
  key: string;
  label: string;
  /** The message `label` comes from, in the contributing unit's namespace (#20 D14). */
  labelKey?: string;
  description: string;
  /** The message `description` comes from (#20 D14). */
  descriptionKey?: string;
  /** Panel grouping, e.g. "commerce", "content", "engagement", "security", "platform", "core". */
  group: string;
  /** True = structural, always on, cannot be disabled (T23.2 refuses to turn it off). */
  core?: boolean;
  /** The seed / fallback state when no `FeatureFlag` row exists yet. */
  defaultEnabled: boolean;
  /** Other feature keys this one needs to function (enforced as a DAG — no cycles). */
  dependsOn?: string[];
  /** The admin capability this feature's screens use, for nav/surface coherence (or null). */
  capability?: Capability | null;
  /** Whether the public `GET /config` feature list advertises this feature to the storefront. */
  public?: boolean;
  tags?: string[];
}

/** The metadata + live state a feature-management screen renders (T23.3). */
export interface FeatureView {
  key: string;
  label: string;
  /** Null when the label is a literal. */
  labelKey: string | null;
  description: string;
  descriptionKey: string | null;
  group: string;
  core: boolean;
  enabled: boolean;
  dependsOn: string[];
  /** Features that (transitively) depend on this one — the "can't disable" set. */
  dependents: string[];
  capability: Capability | null;
  public: boolean;
}
