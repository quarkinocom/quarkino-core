import { randomUUID } from "node:crypto";
import type { FastifyInstance, InjectOptions } from "fastify";
import { prisma } from "./db.js";

/**
 * The world the chat widget's endpoint tests share (#183 D3): an
 * organisation, a widget on a seller's site, visitors started through the real
 * route, and requests made as a page of that site would make them.
 */

let n = 0;
const unique = () =>
  `${Date.now().toString(36)}${(n += 1)}${Math.random().toString(36).slice(2, 6)}`;

/** The seller's site the widget is embedded on. */
export const SITE = "https://shop.example";
/** One of the instance's own pages: the test environment's `CORS_ORIGIN`. */
export const OWN_PAGE = "http://localhost:3000";
export const VISITOR = "x-helpdesk-visitor";

/** A fresh address per call site, so one test's limit is not another's. */
export function address(): string {
  n += 1;
  return `203.0.${n % 250}.${Math.floor(Math.random() * 250) + 1}`;
}

export function organization(status: "ACTIVE" | "SUSPENDED" = "ACTIVE") {
  return prisma.organization.create({
    data: { key: `seller-${unique()}`, name: "Seller", status },
  });
}

export interface WidgetOver {
  identityMode?: string;
  isActive?: boolean;
  revokedAt?: Date;
  allowedOrigins?: string[];
  offlineMode?: string;
  departmentIds?: string[];
  config?: Record<string, unknown>;
}

/**
 * A widget of the organisation, written straight to its table. Queued chats
 * when nobody is online, unless the test says otherwise: most tests are about
 * a chat, not about who is online.
 */
export function widget(organizationId: string, over: WidgetOver = {}) {
  return prisma.helpdeskWidget.create({
    data: {
      organizationId,
      key: `hw_${unique()}`,
      name: "Shop chat",
      allowedOrigins: [SITE],
      offlineMode: "queued_chat",
      ...over,
      config: (over.config ?? {}) as object,
    },
  });
}

export interface As {
  token?: string;
  /** The page's origin; `null` sends none. Default: the seller's site. */
  origin?: string | null;
  cookie?: string;
  bearer?: string;
  ip?: string;
}

export function headersOf(as: As = {}): Record<string, string> {
  const headers: Record<string, string> = {};
  const origin = as.origin === undefined ? SITE : as.origin;
  if (origin !== null) headers.origin = origin;
  if (as.token) headers[VISITOR] = as.token;
  if (as.cookie) headers.cookie = as.cookie;
  if (as.bearer) headers.authorization = `Bearer ${as.bearer}`;
  return headers;
}

/** One request as the widget's page makes it. */
export function widgetCall(
  app: FastifyInstance,
  method: "GET" | "POST" | "OPTIONS",
  url: string,
  as: As = {},
  payload?: unknown,
) {
  const options: InjectOptions = {
    method,
    url,
    headers: headersOf(as),
    remoteAddress: as.ip ?? address(),
  };
  if (payload !== undefined) options.payload = payload as InjectOptions["payload"];
  return app.inject(options);
}

/** A new visitor of the widget, through the real route. */
export async function visitorOf(app: FastifyInstance, w: { key: string }, ip = address()) {
  const res = await widgetCall(app, "POST", `/helpdesk/widgets/${w.key}/visitors`, { ip }, {});
  if (res.statusCode !== 201) throw new Error(`visitor not started: ${res.statusCode} ${res.body}`);
  return res.json() as { token: string; visitorId: string };
}

export const base = (w: { key: string }) => `/helpdesk/widgets/${w.key}`;

/** Open a chat as the visitor; the answer's JSON, after asserting it was created. */
export async function openChat(
  app: FastifyInstance,
  w: { key: string },
  as: As,
  payload: Record<string, unknown> = {},
) {
  const res = await widgetCall(app, "POST", `${base(w)}/conversations`, as, {
    body: "Where is my order?",
    clientMessageId: randomUUID(),
    ...payload,
  });
  if (res.statusCode !== 201) throw new Error(`chat not opened: ${res.statusCode} ${res.body}`);
  return res.json() as {
    conversation: { id: string; kind: string; chat: { state: string } | null };
    message: { id: string; seq: number };
  };
}

/** The access token inside an actor's cookie, for a bearer request. */
export const bearerOf = (cookie: string) => cookie.replace(/^access_token=/, "");

/**
 * A fresh IPv6 /64 per call (#183 D9), and addresses in it: the bans' tests
 * tell one address from its neighbour in the same /64.
 */
export function prefix64(): (host: number) => string {
  n += 1;
  const net = `2001:db8:${(n % 0xffff).toString(16)}:${Math.floor(Math.random() * 0xffff).toString(16)}`;
  return (host: number) => `${net}::${host.toString(16)}`;
}

/**
 * What a refusal says, with nothing that varies between two of the same kind.
 * An answer that refused nothing is its status alone, so comparing it with a
 * refusal fails on the status, not on a missing field.
 */
export function refusalOf(res: { statusCode: number; json: () => unknown }) {
  const { error } = res.json() as {
    error?: { code: string; key: string; message: string; details?: Record<string, unknown> };
  };
  if (!error) {
    return {
      status: res.statusCode,
      code: undefined,
      key: undefined,
      message: undefined,
      details: undefined,
    };
  }
  const details = error.details ? { ...error.details } : undefined;
  if (details && typeof details.retryAfterSeconds === "number") {
    details.retryAfterSeconds = "<n>";
  }
  return {
    status: res.statusCode,
    code: error.code,
    key: error.key,
    message: error.message,
    details,
  };
}
