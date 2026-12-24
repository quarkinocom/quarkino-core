import { createHash } from "node:crypto";
import { hasCapability } from "../authz/capabilities.js";
import { ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { getCachedWidget, setCachedWidget, widgetCacheKey } from "../../lib/cache/widget-cache.js";
import { effectiveCacheTtl } from "./widgets/define.js";
import { resolveConfig } from "./widgets/config-schema.js";
import { getFeatureStates } from "../features/feature-flags.service.js";
import { getWidget, widgetExistsFor } from "./widgets/registry.js";
import { auditReachOf } from "../authz/admin-access.js";
import type { OrgReach } from "../authz/org-reach.js";
import type { ActingAdmin, ResolvedPlacement, UnavailablePlacement } from "./layout.service.js";
import { readLayout } from "./layout.service.js";
import { localiseWidgetData, widgetTitle } from "./widgets/labels.js";
import type {
  DashboardRange,
  DashboardWidgetDefinition,
  WidgetData,
  WidgetSize,
} from "./widgets/types.js";

/** Soft = serve a fresh cache hit; hard = bypass the cache and re-query the DB. */
export type RefreshMode = "soft" | "hard";

/** A per-widget soft timeout so one slow resolver can't hang the whole dashboard. */
const RESOLVE_TIMEOUT_MS = 4000;

/** One widget composed for the panel — metadata + resolved data + cache stamps. */
export interface ComposedWidget {
  key: string;
  /** The tile's own title as the admin saved it, else the widget's in the request's language. */
  title: string;
  /** The message `title` came from; null for the admin's own title or a literal one (#20 D14). */
  titleKey: string | null;
  color: string | null;
  size: WidgetSize;
  category: string;
  kind: string;
  icon: string;
  config: Record<string, unknown>;
  data: WidgetData | null;
  /** True when the resolver failed/timed out — the tile degrades, never a 500. */
  error: boolean;
  /** ISO time the data was computed (from cache on a hit, now on a fresh resolve). */
  cachedAt: string;
  /** True when served from cache this request (not freshly re-queried). */
  stale: boolean;
}

/** Deterministic, order-independent hash of a config object for the cache key. */
function hashConfig(config: Record<string, unknown>): string {
  const canonical = JSON.stringify(config, Object.keys(config).sort());
  return createHash("sha1").update(canonical).digest("hex").slice(0, 12);
}

/**
 * The cache key.
 *
 * The organisation is UNCONDITIONAL (M33 T33.5c). Every resolver that reads a
 * scoped model now narrows by the acting organisation, which makes the cached
 * value an organisation's answer rather than the instance's — and a key that
 * omitted it would hand A's revenue total to B on B's next dashboard poll.
 * That is the whole leak the resolvers were just changed to prevent, surviving
 * in Redis where it is far harder to see. It is not conditional on the widget
 * declaring anything, because "does this resolver touch a scoped model" is
 * exactly the question a widget author should not have to answer correctly for
 * the cache to be safe.
 *
 * The REACH is in it for the same reason, one step further: two operators in one
 * organisation can hold the same permission, one of them for every organisation,
 * and the wider answer must not be what the other one is served.
 */
function cacheKeyFor(
  def: DashboardWidgetDefinition,
  config: Record<string, unknown>,
  range: DashboardRange,
  adminId: string,
  reach: OrgReach,
): string {
  const base = `${def.key}:${hashConfig(config)}:${range.days}:${reach.organizationId}:${reach.orgScope}`;
  return widgetCacheKey(def.selfScoped ? `${base}:${adminId}` : base);
}

/** What the widget may read, from whose rows it says it shows. */
function reachOf(def: DashboardWidgetDefinition, admin: ActingAdmin): OrgReach {
  const { organizationId } = admin;
  if (def.answersFor?.kind === "audit") return auditReachOf(admin, def.answersFor.permission);
  // Only whoever speaks for the instance gets as far as resolving one.
  if (def.answersFor?.kind === "instance") return { organizationId, orgScope: "all_orgs" };
  return { organizationId, orgScope: "own_org" };
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("widget resolve timed out")), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

interface ResolvedData {
  data: WidgetData | null;
  error: boolean;
  cachedAt: string;
  stale: boolean;
}

/**
 * Resolve one widget's data, honouring the cache + refresh mode. A `soft`
 * refresh returns a fresh cache hit without touching the DB; a `hard` refresh
 * bypasses the cache, re-queries, and repopulates it. Any resolver failure or
 * timeout degrades to `{ error: true }` — never throws — so the dashboard as a
 * whole cannot 500 because of one widget.
 */
async function resolveWidgetData(
  def: DashboardWidgetDefinition,
  config: Record<string, unknown>,
  range: DashboardRange,
  admin: ActingAdmin,
  refresh: RefreshMode,
  now: Date,
): Promise<ResolvedData> {
  const reach = reachOf(def, admin);
  const key = cacheKeyFor(def, config, range, admin.id, reach);

  if (refresh === "soft") {
    const cached = await getCachedWidget(key);
    if (cached) {
      return {
        data: cached.data as WidgetData,
        error: false,
        cachedAt: cached.cachedAt,
        stale: true,
      };
    }
  }

  try {
    const data = await withTimeout(
      def.resolve({ config, range, admin, reach, now }),
      RESOLVE_TIMEOUT_MS,
    );
    const cachedAt = now.toISOString();
    await setCachedWidget(key, { data, cachedAt }, effectiveCacheTtl(def));
    return { data, error: false, cachedAt, stale: false };
  } catch {
    return { data: null, error: true, cachedAt: now.toISOString(), stale: false };
  }
}

/**
 * One tile for the panel. The words are put in the reader's language here,
 * after the cache (`resolved` came from it or went into it), so one cached
 * answer serves every language (#20 D14, D-012 G).
 */
function toComposed(
  placement: ResolvedPlacement,
  resolved: ResolvedData,
  locale: string,
): ComposedWidget {
  const def = placement.definition;
  const own = placement.title;
  const { title, titleKey } =
    own !== null && own !== undefined ? { title: own, titleKey: null } : widgetTitle(def, locale);
  return {
    key: def.key,
    title,
    titleKey,
    color: placement.color,
    size: placement.size,
    category: def.category,
    kind: def.kind,
    icon: def.icon,
    config: placement.config,
    data: localiseWidgetData(resolved.data, locale),
    error: resolved.error,
    cachedAt: resolved.cachedAt,
    stale: resolved.stale,
  };
}

/**
 * Compose the acting admin's dashboard: their saved layout (or the role default)
 * with every placed widget resolved in **parallel** and **fail-soft**. Each
 * widget's capability was already enforced when the layout was read
 * (`getLayout` drops forbidden widgets), so nothing here can leak. The saved
 * tiles this instance cannot show come back beside them (M72 T72.2 AC3).
 */
export async function composeDashboard(
  admin: ActingAdmin,
  range: DashboardRange,
  refresh: RefreshMode,
  now: Date,
  locale: string,
): Promise<{ widgets: ComposedWidget[]; unavailable: UnavailablePlacement[] }> {
  const { placements, unavailable } = await readLayout(admin);
  const settled = await Promise.allSettled(
    placements.map(async (p) => {
      const resolved = await resolveWidgetData(p.definition, p.config, range, admin, refresh, now);
      return toComposed(p, resolved, locale);
    }),
  );
  const widgets = settled.map((r, i) => {
    if (r.status === "fulfilled") return r.value;
    // Belt-and-suspenders: resolveWidgetData already catches, but never 500.
    const p = placements[i]!;
    return toComposed(
      p,
      { data: null, error: true, cachedAt: now.toISOString(), stale: false },
      locale,
    );
  });
  return { widgets, unavailable };
}

/**
 * Resolve a SINGLE widget for the card's refresh button. Enforces the widget's
 * feature and capability directly (404 unknown or feature off, 403 forbidden —
 * the compose-side of the three permission points), merges the ad-hoc config
 * leniently, and honours the refresh mode.
 *
 * Whether it exists for them is asked BEFORE the capability (#807): a widget whose
 * feature is off, or that is about the instance and asked for by one organisation, answers exactly as a key that never existed, whoever asks, because a 403
 * would confirm the widget is there.
 */
export async function resolveSingleWidget(
  admin: ActingAdmin,
  key: string,
  rawConfig: Record<string, unknown> | null,
  range: DashboardRange,
  refresh: RefreshMode,
  now: Date,
  locale: string,
): Promise<ComposedWidget> {
  const def = getWidget(key);
  if (!def || !widgetExistsFor(def, await getFeatureStates(), admin)) {
    throw new NotFoundError({ messageKey: "dashboard.unknown_widget", params: { key } });
  }
  if (def.capability !== null && !hasCapability(admin.capabilities, def.capability)) {
    throw new ForbiddenError({
      messageKey: "dashboard.widget_forbidden",
      params: { widget: def.key },
    });
  }
  const config = resolveConfig(def, rawConfig);
  const resolved = await resolveWidgetData(def, config, range, admin, refresh, now);
  return toComposed(
    {
      definition: def,
      size: def.sizes[0]!,
      title: null,
      color: null,
      config,
    },
    resolved,
    locale,
  );
}
