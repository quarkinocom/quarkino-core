import {
  findOfferedDepartments,
  findWidgetPage,
} from "../../../repositories/helpdesk/widget-api.repository.js";
import { findWidgetByKey } from "../../../repositories/helpdesk/widget.repository.js";
import { NotFoundError } from "../../../utils/app-error.js";
import type { WidgetConfig } from "../../../models/helpdesk/widget-config.schemas.js";
import { looksSigned } from "./site-token.js";
import {
  arriveSiteUser,
  resolveVisitor,
  startVisitor,
  widgetForPage,
  type PageWidget,
  type VisitorArrival,
} from "./visitor-identity.service.js";
import { teamChatAvailability, type ChatAvailability } from "./routing/availability.service.js";

/**
 * What a page that embeds a chat widget reads before anybody writes (#183 D3,
 * livechat-technical §3.1, §6): the widget's configuration, whether a chat is
 * taken now (D5's availability: office hours, operators, capacity, queue), and
 * the visitor it starts or resumes.
 *
 * None of these reads a session or links anything (rule 4 of the D2 security
 * review): loading a page is not an act in the widget.
 */

/**
 * How long one widget's availability is kept in this process (§14: never a
 * query per page view). A page may read an "online" up to this long after an
 * office-hours boundary or the last operator leaving (and the route's
 * `Cache-Control: public, max-age=15` adds the browser's or a proxy's copy);
 * starting a chat never reads it: D5's start plan is read afresh then.
 */
export const AVAILABILITY_CACHE_MS = 5_000;
/** How long one widget's origins are kept for the CORS answer. */
export const ORIGINS_CACHE_MS = 5_000;

export type AvailabilityState = "online" | "offline";

/**
 * Why a widget (or one of its teams) is offline, as a visitor may read it:
 * `outside_hours` (with `opensAt`) when the team's office hours are closed,
 * else `unavailable`. D5's finer reasons (nobody available, the queue full,
 * the team switched off) all read `unavailable`: each means the same form to
 * the visitor, and none says who is or is not there.
 */
export type OfflineReasonView = "outside_hours" | "unavailable";

export interface TeamAvailability {
  state: AvailabilityState;
  /** Offline only. */
  reason?: OfflineReasonView;
  /** With `outside_hours`: when the hours next open; null when they never do. */
  opensAt?: string | null;
}

export interface WidgetAvailability extends TeamAvailability {
  departments: ({ id: string } & TeamAvailability)[];
}

interface Held<T> {
  value: T;
  until: number;
}
const availabilityCache = new Map<string, Held<WidgetAvailability>>();
const originsCache = new Map<string, Held<readonly string[]>>();
const CACHE_MAX = 5_000;

function remember<T>(cache: Map<string, Held<T>>, key: string, value: T, ttl: number): T {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { value, until: Date.now() + ttl });
  return value;
}
function recall<T>(cache: Map<string, Held<T>>, key: string): T | undefined {
  const held = cache.get(key);
  if (!held) return undefined;
  if (held.until <= Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return held.value;
}

/** For tests: forget every cached availability and origin list. */
export function resetWidgetCachesForTests(): void {
  availabilityCache.clear();
  originsCache.clear();
}

/**
 * D5's verdict as the widget shows it. `busy` (somebody is there, everybody at
 * their limit, the queue has room) reads `online`: a chat started then is live
 * and waits in the queue, exactly as D5's start plan says.
 */
export function teamAvailabilityView(verdict: ChatAvailability): TeamAvailability {
  if (verdict.state !== "offline") return { state: "online" };
  if (verdict.reason === "outside_hours") {
    return { state: "offline", reason: "outside_hours", opensAt: verdict.opensAt ?? null };
  }
  return { state: "offline", reason: "unavailable" };
}

/**
 * The widget's availability (§6), from D5's `teamChatAvailability`: each team
 * it offers, as its office hours, its operators, their capacity and its queue
 * limit say, and overall what a chat started without choosing a team gets,
 * which is where the start sends it (`departmentFor`): the widget's only team,
 * or else the organisation's unrouted queue (no office hours of its own). So
 * the page and the start never disagree: a team picked reads its own state,
 * no team picked reads the overall one. Kept {@link AVAILABILITY_CACHE_MS}
 * per widget.
 */
export async function availabilityOf(
  widget: Pick<PageWidget, "id" | "organizationId">,
  departmentIds: readonly string[],
  now: Date = new Date(),
): Promise<WidgetAvailability> {
  const held = recall(availabilityCache, widget.id);
  if (held) return held;
  const departments: WidgetAvailability["departments"] = [];
  for (const id of departmentIds) {
    const verdict = await teamChatAvailability(widget.organizationId, id, now);
    departments.push({ id, ...teamAvailabilityView(verdict) });
  }
  let overall: TeamAvailability;
  if (departments.length === 1) {
    const { id: _only, ...only } = departments[0]!;
    overall = only;
  } else {
    overall = teamAvailabilityView(await teamChatAvailability(widget.organizationId, null, now));
  }
  return remember(availabilityCache, widget.id, { ...overall, departments }, AVAILABILITY_CACHE_MS);
}

export interface WidgetPageView {
  widget: {
    key: string;
    name: string;
    organization: { key: string; name: string };
    identityMode: string;
    config: WidgetConfig;
    departments: { id: string; name: Record<string, string> }[];
  };
  availability: WidgetAvailability;
}

/** A page's widget, as it renders it: its configuration, its teams and who is online. */
export async function widgetPage(key: unknown, origin: unknown): Promise<WidgetPageView> {
  const widget = await widgetForPage(key, origin);
  const row = await findWidgetPage(widget.id);
  if (!row) throw new NotFoundError({ messageKey: "helpdesk.widget_not_found" });
  const departments = await findOfferedDepartments(widget.organizationId, row.departmentIds);
  return {
    widget: {
      key: key as string,
      name: row.name,
      organization: { key: row.organization.key, name: row.organization.name },
      identityMode: widget.identityMode,
      config: row.config as WidgetConfig,
      departments: departments.map((d) => ({ id: d.id, name: d.name as Record<string, string> })),
    },
    availability: await availabilityOf(
      widget,
      departments.map((d) => d.id),
    ),
  };
}

/**
 * The sites that may read the widget's answers, for the CORS answer of every
 * route under its key (`allowPageOrigins` in the CORS plugin): the widget's
 * `allowedOrigins` while it is usable, else none.
 */
export async function widgetOriginsFor(key: string): Promise<readonly string[]> {
  const held = recall(originsCache, key);
  if (held) return held;
  const row = key.length <= 64 ? await findWidgetByKey(key) : null;
  const usable =
    row !== null && row.revokedAt === null && row.isActive && row.organization.status === "ACTIVE";
  return remember(originsCache, key, usable ? [...row.allowedOrigins] : [], ORIGINS_CACHE_MS);
}

/** What `POST …/visitors` answered: a new visitor with its token, or the same one resumed. */
export type VisitorStart =
  { created: true; token: string; visitorId: string } | { created: false; visitorId: string };

/**
 * Start a visitor, or resume the one the header's token opens. A token
 * presented and refused is the one 401 (the widget then starts afresh, without
 * it); the token is answered only on creation. Never links an account: that
 * happens on an act in the widget, not on arrival (rule 4).
 *
 * At a `jwt` widget the header may carry the site's signed token (#183 D9):
 * the site user's visitor is started on their first arrival and the same one
 * answered on every later one, from any browser, with no visitor token (the
 * signed token is the credential). A ban is the 401 where a token was
 * presented, and a busy address's 429 where none was.
 */
export async function startOrResumeVisitor(
  key: unknown,
  origin: unknown,
  token: string | undefined,
  arrival: VisitorArrival,
): Promise<VisitorStart> {
  const widget = await widgetForPage(key, origin);
  if (token !== undefined && widget.identityMode === "jwt" && looksSigned(token)) {
    const arrived = await arriveSiteUser(widget, token, arrival);
    return { created: false, visitorId: arrived.visitorId };
  }
  if (token !== undefined) {
    const visitor = await resolveVisitor(widget, token, arrival.ip);
    return { created: false, visitorId: visitor.id };
  }
  const started = await startVisitor(widget, arrival);
  return { created: true, ...started };
}
