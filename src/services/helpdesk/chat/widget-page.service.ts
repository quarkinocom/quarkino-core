import {
  findOfferedDepartments,
  findOnlineAgentIds,
  findWidgetPage,
} from "../../../repositories/helpdesk/widget-api.repository.js";
import { findWidgetByKey } from "../../../repositories/helpdesk/widget.repository.js";
import { NotFoundError } from "../../../utils/app-error.js";
import { canWorkIn } from "../routing/assignment.service.js";
import { presentAmong } from "../routing/presence.service.js";
import { candidatesFor } from "../routing/routing.service.js";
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

/**
 * What a page that embeds a chat widget reads before anybody writes (#183 D3,
 * livechat-technical §3.1, §6): the widget's configuration, who is online, and
 * the visitor it starts or resumes.
 *
 * None of these reads a session or links anything (rule 4 of the D2 security
 * review): loading a page is not an act in the widget.
 */

/** How long one widget's availability is kept in this process (§14: never a query per page view). */
export const AVAILABILITY_CACHE_MS = 5_000;
/** How long one widget's origins are kept for the CORS answer. */
export const ORIGINS_CACHE_MS = 5_000;

export type AvailabilityState = "online" | "offline";

export interface WidgetAvailability {
  state: AvailabilityState;
  departments: { id: string; state: AvailabilityState }[];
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
 * Whether anybody could take a chat in the department now (§6), or in the
 * organisation's unrouted queue: an operator who declared themselves ONLINE,
 * whose heartbeat is live, and who may work it there. Capacity is D5's: an
 * operator at their limit still counts here, and the chat queues.
 */
async function departmentOnline(organizationId: string, departmentId: string | null) {
  if (departmentId !== null) {
    return (await candidatesFor(organizationId, departmentId)).length > 0;
  }
  const online = await findOnlineAgentIds(organizationId);
  const present = await presentAmong(organizationId, online);
  for (const userId of present.keys()) {
    if (await canWorkIn(userId, organizationId, null)) return true;
  }
  return false;
}

/**
 * The widget's availability: each department it offers, and overall online
 * when any of them (or, offering none, the organisation's unrouted queue) is.
 * Business hours are not consulted: no calendar is stored yet (D4 is the pure
 * arithmetic), so availability is who is here.
 */
export async function availabilityOf(
  widget: Pick<PageWidget, "id" | "organizationId">,
  departmentIds: readonly string[],
): Promise<WidgetAvailability> {
  const held = recall(availabilityCache, widget.id);
  if (held) return held;
  const departments: WidgetAvailability["departments"] = [];
  for (const id of departmentIds) {
    departments.push({
      id,
      state: (await departmentOnline(widget.organizationId, id)) ? "online" : "offline",
    });
  }
  const anyOnline =
    departmentIds.length === 0
      ? await departmentOnline(widget.organizationId, null)
      : departments.some((d) => d.state === "online");
  return remember(
    availabilityCache,
    widget.id,
    { state: anyOnline ? "online" : "offline", departments },
    AVAILABILITY_CACHE_MS,
  );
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
    const visitor = await resolveVisitor(widget, token, new Date(), arrival.ip);
    return { created: false, visitorId: visitor.id };
  }
  const started = await startVisitor(widget, arrival);
  return { created: true, ...started };
}
