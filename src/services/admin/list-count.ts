import type { FastifyInstance } from "fastify";
import { asInnerRead } from "../../lib/inner-read.js";

/**
 * Counting a list by calling it, as the caller (#147, #222): the list's own
 * `total` for a set of its filters. Saved views and the named counts of a list
 * both count this way, so neither can disagree with the rows it counts, nor
 * reach one the operator could not see.
 */

/** How long one count may take before it answers `null`, its wait for a turn included. */
export const COUNT_TIMEOUT_MS = 2000;

/**
 * How many counts this process reads at once, whoever asked (#222).
 *
 * Giving up on a count does not stop its query, which holds a connection until
 * the database answers. So a turn is held until the READ ends and not until the
 * wait does: however slow counts are, they never hold more of the pool than
 * this, and the rest of it is left to the pages themselves.
 */
export const COUNTS_AT_ONCE = 4;

let reading = 0;
const waiting: (() => void)[] = [];

function endTurn(): void {
  reading -= 1;
  waiting.shift()?.();
}

/** The querystring a filter object becomes: arrays are repeated keys, the rest strings. */
export function toQueryString(filters: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null) continue;
    const items: unknown[] = Array.isArray(value) ? value : [value];
    for (const item of items) {
      params.append(key, typeof item === "object" ? JSON.stringify(item) : `${item as string}`);
    }
  }
  params.set("page", "1");
  params.set("pageSize", "1");
  return params.toString();
}

const NOT_FORWARDED = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  // About the page the caller holds: a count is not that page.
  "if-none-match",
  "if-modified-since",
]);

export type Headers = Record<string, string | string[] | undefined>;

/** The caller's own headers, without the ones that describe one connection. */
export function forwardedHeaders(headers: Headers): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || NOT_FORWARDED.has(name)) continue;
    forwarded[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return forwarded;
}

/** The list's `total` for these filters; throws on any failure. */
export async function listTotal(
  app: FastifyInstance,
  url: string,
  filters: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<number> {
  const res = await asInnerRead(() =>
    app.inject({ method: "GET", url: `${url}?${toQueryString(filters)}`, headers }),
  );
  if (res.statusCode !== 200) throw new Error(`list answered ${res.statusCode}`);
  const total = res.json<{ total?: unknown }>().total;
  if (typeof total !== "number") throw new Error("list has no total");
  return total;
}

/**
 * The count, or null once it has taken {@link COUNT_TIMEOUT_MS}. It waits for
 * one of the {@link COUNTS_AT_ONCE} turns; one whose time is up before its turn
 * comes is never read.
 */
export function inTime(read: () => Promise<number>): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const start = () => {
      reading += 1;
      read().then(resolve, reject).finally(endTurn);
    };
    const late = setTimeout(() => {
      const place = waiting.indexOf(start);
      if (place !== -1) waiting.splice(place, 1);
      resolve(null);
    }, COUNT_TIMEOUT_MS);
    late.unref();
    if (reading < COUNTS_AT_ONCE) start();
    else waiting.push(start);
  });
}

/** One count, or null for one that failed: a figure never costs the page it stands on. */
export async function countThrough(
  app: FastifyInstance,
  url: string,
  filters: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<number | null> {
  try {
    return await inTime(() => listTotal(app, url, filters, headers));
  } catch {
    return null;
  }
}
