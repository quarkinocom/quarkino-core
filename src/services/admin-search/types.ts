import type { Viewer } from "../authz/visibility.js";
import type { Capability, CapabilitySet } from "../authz/capabilities.js";

/**
 * Global admin search (M21 T21.3). Unlike the public `GET /search` (published
 * content, public URLs), this searches *across* back-office resources — content
 * incl. drafts, users, orders, coupons, taxonomy terms, submissions, media,
 * spec forms — and returns **deep-links into the panel**. Each provider is
 * self-registering (a co-located `*.search.ts`) and **capability-gated**: a
 * provider whose capability the admin lacks never runs, so search can't leak the
 * existence of records the admin couldn't otherwise reach.
 */

/** One search hit: enough to render a result row and jump to it. */
export interface AdminSearchHit {
  id: string;
  title: string;
  subtitle?: string;
  /** Resource type token, e.g. "entry", "user", "order". */
  type: string;
  /** Panel-relative deep-link, e.g. "/content/entries/:id" (never a public URL). */
  adminPath: string;
}

/**
 * The two narrowings every provider is handed, whether or not it uses them.
 *
 * `viewer` is the caller (M33 T33.3b) — a provider over a model that carries
 * per-record visibility must narrow by it. `organizationId` is the acting
 * organisation (M33 T33.5c). Both are passed to EVERY provider rather than to
 * the ones that need them, so adding a restricted or organisation-owned model
 * later cannot ship a provider that never asked.
 *
 * Search is where an unnarrowed read is worst: `total` counts the hits, so a
 * provider that saw another organisation's rows would disclose them twice —
 * once as results, and once as a number that stays non-zero even when the
 * result list is empty.
 */
export interface AdminSearchContext {
  viewer: Viewer;
  /** The organisation the search is being run for. */
  organizationId: string;
  /**
   * Whether the reader may open an account (`/admin/users/{id}`): whoever speaks
   * for the instance. Anyone else is led to the organisation's own people.
   */
  opensAccounts: boolean;
  /**
   * The account searching (#182 C13). A module whose visibility is the
   * operator's own, not the organisation's (the helpdesk's queues, which are
   * the operator's departments), builds that scope from it and the acting
   * organisation, as its own routes do.
   */
  userId: string;
  /** What the searcher may do: a provider whose records are guarded one by one narrows by it. */
  capabilities: CapabilitySet;
  /** The request's language: what a provider labels its hits in. */
  locale: string;
}

/** A code-owned search provider for one resource. */
export interface AdminSearchProviderDefinition {
  /** Stable resource key used in `?types=` and as the group key, e.g. "entries". */
  key: string;
  /** Human label for the result group, in English: shown where `labelKey` has no message. */
  label: string;
  /**
   * The label's message, in the namespace of the unit that contributes the
   * provider (#182 C13, as a nav item's `labelKey`): the group is labelled in
   * the reader's language.
   */
  labelKey?: string;
  /**
   * Where its group stands among the results, lowest first (M76 D76.4). The
   * response shows the order and no list in the kernel holds it, so each
   * provider declares it, as a nav group does; the core's are spaced by ten.
   * Two at one order answer in composition order.
   */
  order: number;
  /** The `type` token stamped on every hit this provider returns. */
  type: string;
  /** Required capability — every provider is gated (there is no `null`). */
  capability: Capability;
  /**
   * The permission the matching single-record route asks for (F-408). When set,
   * holding ANY capability that delivers it also admits the provider, so a
   * narrower role that may list a resource may search it.
   */
  permission?: string;
  /** Optional white-label feature key (M23) — the provider is skipped when it's disabled. */
  feature?: string;
  /** Bounded, read-only query → up to `limit` hits. */
  run: (query: string, limit: number, ctx: AdminSearchContext) => Promise<AdminSearchHit[]>;
}

export interface AdminSearchGroup {
  provider: string;
  label: string;
  hits: AdminSearchHit[];
}

export interface AdminSearchResponse {
  query: string;
  total: number;
  groups: AdminSearchGroup[];
}
