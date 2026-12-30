import type { AnsweredFilterSchema } from "../../../i18n/filter-labels.js";
import type { OrgReach } from "../../authz/org-reach.js";
import type {} from "../../../generated/prisma/enums.js";
import type { Capability, CapabilitySet } from "../../authz/capabilities.js";
import type { TinySchema, TinySchemaProperty } from "../../../utils/tiny-schema.js";

/**
 * The dashboard widget contract (M19). A widget is a self-contained,
 * capability-gated tile contributed by the feature that owns its data. The
 * backend serves **typed data** (never HTML) so resolvers stay pure and unit-
 * testable and the admin panel renders the card/chart from the `kind`.
 *
 * The self-registration mechanism mirrors the M10 notification **events**
 * registry: a feature ships a co-located `*.widgets.ts` exporting an array of
 * definitions and the widget simply appears in the catalog — no dashboard-core
 * change. See `define.ts` (the factory) and `registry.ts` (the Map).
 */

/** Placement footprints an admin may pick for a widget (Quark Panel sizes). */
export const WIDGET_SIZES = ["S", "M", "L", "XL"] as const;
export type WidgetSize = (typeof WIDGET_SIZES)[number];

/** Grouping shown in the "add widget" picker; also the catalog's section key. */
export const WIDGET_CATEGORIES = [
  "users",
  "security",
  "sales",
  "leads",
  "content",
  "system",
  "activity",
  "media",
  "coupons",
  "newsletter",
  "taxonomy",
  "shipping",
  "specs",
  "cases",
  "ugc",
] as const;
/**
 * The kernel's fifteen, or a module's own (M81 T81.19): `<unit>.<name>`,
 * declared through `widgetCategories` (`categories.ts`). A bare word outside
 * the fifteen is still a compile error.
 */
export type WidgetCategory = (typeof WIDGET_CATEGORIES)[number] | `${string}.${string}`;

/** How a figure moved against the window before. */
export interface Change {
  delta: number;
  /** Rounded to two decimals; null when the figure before is zero, which has no percentage. */
  percent: number | null;
  direction: "up" | "down" | "flat";
}

/**
 * The typed payload a resolver returns, discriminated by `kind` — the frontend
 * render hint. Adding a new visual shape means adding a member here (and the
 * matching renderer on the frontend), nothing in the registry itself.
 */
export type WidgetData =
  | {
      kind: "stat";
      /** Null for money in several currencies with none to state it in: read `byCurrency`. */
      value: number | null;
      unit?: string;
      /** The ISO code a money `value` is in; null when `value` is. */
      currency?: string | null;
      /** Money, one figure per currency that settled, by code. Never to be added up. */
      byCurrency?: ({ currency: string; value: number } & Change)[];
      delta?: number;
      /** What `delta` is, in words. A literal here; the reader's language in the answer. */
      deltaLabel?: string;
      /** The message `deltaLabel` is read from, as `labelKey` of a gauge's segment is. */
      deltaLabelKey?: string;
      /** What that message's placeholders are filled with. */
      deltaLabelParams?: Record<string, string>;
      /** With a `delta` against the window before, the same change as a percentage. */
      percent?: number | null;
      direction?: Change["direction"];
      spark?: number[];
    }
  | {
      kind: "timeseries";
      groupBy: "day" | "week" | "month";
      /** What `v` counts, when it is not a plain count: `minor_units` for money. */
      unit?: string;
      /** The ISO code the money `v` is in; present with `unit: "minor_units"`. */
      currency?: string | null;
      series: { t: string; v: number }[];
      /** Money, one line per currency that settled, by code. */
      byCurrency?: { currency: string; series: { t: string; v: number }[] }[];
    }
  | { kind: "list"; items: Record<string, unknown>[] }
  | { kind: "table"; columns: string[]; rows: (string | number | null)[][] }
  | {
      kind: "gauge";
      value: number;
      max: number;
      /**
       * `labelKey` names the segment's message in the widget's unit (#20 D14):
       * the cache holds the key, and the label is resolved in the reader's
       * language when the tile is answered.
       */
      segments?: { label: string; labelKey?: string; value: number }[];
    }
  | {
      kind: "status";
      state: "ok" | "warn" | "down";
      checks: {
        name: string;
        /** `name` for a reader: in their language where `labelKey` has a message; null for a name. */
        label?: string;
        labelKey?: string | null;
        state: "ok" | "warn" | "down";
        detail?: string;
        /** How long the check took. One that never answered took its bound, a second. */
        latencyMs?: number;
      }[];
    }
  | {
      kind: "feed";
      events: {
        at: string;
        /** The actor's id, or `system`. */
        actor: string;
        /** The actor by name; null for the system and for a caller that is no account. */
        actorName?: string | null;
        /** The action's code. */
        action: string;
        /** Its name in the reader's language, added after the cache with the key it came from. */
        actionLabel?: string;
        actionLabelKey?: string | null;
        target?: string;
        /** The target by name, where the feed may say it; null otherwise. */
        targetName?: string | null;
      }[];
    };

/** The render-hint discriminator — kept in lock-step with `WidgetData`. */
export type WidgetKind = WidgetData["kind"];

/**
 * A minimal, Ajv-compatible JSON-schema for a widget's **own** settings (the
 * widget-specific config layer, e.g. a "user count" widget's `role` enum). The
 * standard per-admin overrides (`title`/`color`/`size`) apply to every widget
 * and are validated generically — they are NOT part of this schema.
 *
 * The shape itself lives in `utils/tiny-schema.ts` since M43, because the
 * report engine declares its filters the same way and a second copy of the
 * coercion table would drift. The names stay: a widget declares a
 * `WidgetConfigSchema`, whatever the primitive behind it is called.
 */
export type WidgetConfigProperty = TinySchemaProperty;
export type WidgetConfigSchema = TinySchema;

/** The day-bucketing window a resolver reads, resolved (clamped) by the service. */
export interface DashboardRange {
  /** Whole days in the window, clamped to an allow-list. */
  days: number;
  since: Date;
  until: Date;
  /**
   * The zone whose days these are (#536).
   *
   * The dashboard used to bucket in UTC — deterministic, and wrong for anybody
   * not in it. #534 moved the REPORTS to the shop's `reports_timezone`, and two
   * surfaces showing the same business different days is worse than either
   * being wrong consistently.
   */
  timeZone: string;
}

/**
 * Everything a resolver is handed. `config` is the merged widget-specific
 * settings (defaults ← saved); `title`/`color` are NOT passed — they are pure
 * presentation and never change the data. `admin` scopes self-scoped widgets.
 */
export interface WidgetResolveContext {
  config: Record<string, unknown>;
  range: DashboardRange;
  admin: { id: string; capabilities: CapabilitySet; organizationId: string };
  /**
   * How far this answer reaches: the acting organisation, or every one for a
   * widget that {@link WidgetAudience answers for} the audit log or the
   * instance, read by somebody who speaks for it. Part of the cache key.
   */
  reach: OrgReach;
  now: Date;
}

/**
 * Whose rows a widget shows, under one rule: a tile shows no more than the page
 * behind it would show the same person.
 *
 * - `organization`: the acting organisation's, narrowed by `ctx.admin.organizationId`.
 * - `audit`: the audit log's, narrowed by `ctx.reach`, as the audit list is.
 * - `instance`: rows that carry no organisation to narrow by. `permission` is
 *   the page's; whoever does not speak for the instance under it is told of no
 *   such widget, in the catalogue, on a saved board or by its key.
 * - `shared`: one answer for every operator who may place it, because the page
 *   behind it gives them all the same rows. `because` names that page.
 * - `self`: the operator's own (with `selfScoped`).
 */
export type WidgetAudience =
  | { kind: "organization" }
  | { kind: "audit"; permission: string }
  | { kind: "instance"; permission: string }
  | { kind: "shared"; because: string }
  | { kind: "self" };

/** A code-owned widget definition — the single source of truth. */
export interface DashboardWidgetDefinition {
  /** Stable machine key, dotted snake_case `feature.name`, e.g. "users.signups". */
  key: string;
  /** Default label, in English (an admin may override it per placement). */
  title: string;
  /**
   * The title's message, in the namespace of the unit that contributes the
   * widget (#20 D14, D-012 G). Explicit, never derived from `key`, so a
   * module's widget names its own catalogue. A module outside the core may
   * omit it, and then `title` is shown as it is.
   */
  titleKey?: string;
  description?: string;
  /** The description's message, as `titleKey`. */
  descriptionKey?: string;
  /** An icon token the frontend maps to a glyph. */
  icon: string;
  category: WidgetCategory;
  /** Required capability; `null` = any authenticated admin may use it. */
  capability: Capability | null;
  /** Optional white-label feature key (M23) — the widget hides when it's disabled. */
  feature?: string;
  kind: WidgetKind;
  /** Non-empty; the first entry is the default size. */
  sizes: WidgetSize[];
  /** True when the widget declares its own settings (`configSchema`). */
  configurable: boolean;
  /** Widget-specific settings schema (only when `configurable`). */
  configSchema?: WidgetConfigSchema;
  /** Defaults merged under a saved config (only when `configurable`). */
  defaultConfig?: Record<string, unknown>;
  /** This widget's server-side cache lifetime; falls back to the global default. */
  cacheTtlSeconds?: number;
  /** When true the cache key includes the admin id (e.g. `security.my_account`). */
  selfScoped?: boolean;
  /**
   * Whose rows it shows. Every widget of the core says so
   * (`test/contract/widget-audience.test.ts`); one of a module outside it that
   * does not is held to the acting organisation: `ctx.reach` is that one.
   */
  answersFor?: WidgetAudience;
  /** Pure, read-only, bounded aggregate → the typed payload. */
  resolve: (ctx: WidgetResolveContext) => Promise<WidgetData>;
}

/**
 * The metadata-only DTO surfaced by the catalog / "add widget" picker. It never
 * carries the `resolve` function or any query — just what the frontend needs to
 * offer and configure the widget.
 */
export interface WidgetCatalogItem {
  key: string;
  /** In the request's language where `titleKey` has a message, else the literal. */
  title: string;
  /** Null when the title is a literal: a panel can tell a translated label from one that is not. */
  titleKey: string | null;
  description?: string;
  descriptionKey?: string | null;
  icon: string;
  category: WidgetCategory;
  capability: Capability | null;
  kind: WidgetKind;
  sizes: WidgetSize[];
  defaultSize: WidgetSize;
  configurable: boolean;
  /** Each option with its words in the request's language. */
  configSchema?: AnsweredFilterSchema;
  defaultConfig?: Record<string, unknown>;
  /** The effective cache TTL (declared or the global default), in seconds. */
  cacheTtlSeconds: number;
}
