import { createHmac, timingSafeEqual } from "node:crypto";
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from "../models/common.schemas.js";
import { BadRequestError } from "./app-error.js";

/**
 * Paging by cursor: the second list convention (M80 T80.7).
 *
 * A page number is a position in a list that holds still. In a feed that grows
 * while it is read (a ledger, an inbox) a new row at the top pushes every row
 * down by one, and page 2 repeats the last row of page 1. A cursor is a
 * position in the DATA instead: "after this row", whatever has been added above
 * it since. The price is that there is no total and no jumping to page 7, which
 * is why the page contract (`pagination.ts`, `list-query.ts`) stays the rule
 * for a table an operator sorts, and this is for an append-only feed read
 * newest first. `docs/api-contract-standards.md` has the rule for choosing.
 *
 * A cursor names the row it stands after by its sort key AND its id. The sort
 * key alone is not a position: rows written in one transaction share a
 * timestamp, and "older than T" would skip the rest of them. The id breaks the
 * tie, so the order is total and every row is returned once.
 *
 * 🔒 It is opaque and signed. A client reads nothing from it and can build
 * none: an edited cursor, and a cursor from another list, are refused alike
 * with `pagination.invalid_cursor`. That is not secrecy (the position is the
 * caller's own last row) but a contract kept narrow: a cursor a client can
 * write is a filter nobody designed, and a second sort order nobody indexed.
 * Signed under `ENCRYPTION_KEY` with a purpose prefix that carries the list's
 * name, as the other signed tokens are (`notifications/tracking/tokens.ts`).
 */

export const CURSOR_LIMIT_DEFAULT = PAGE_SIZE_DEFAULT;
export const CURSOR_LIMIT_MAX = PAGE_SIZE_MAX;
/** Longer than any cursor this module writes; a bound for the schema, not a format. */
export const CURSOR_MAX_CHARS = 512;

const PURPOSE = "list-cursor:v1:";

/** Where a page ended: the last row's sort key, and its id. */
export interface CursorPosition {
  /** The sort key as it is compared: an ISO instant, or a number. */
  readonly key: string | number;
  readonly id: string;
}

export type CursorRequest = {
  cursor?: string | undefined;
  limit?: number | undefined;
};

export interface ResolvedCursor {
  /** The position to read after, or `null` for the first page. */
  readonly after: CursorPosition | null;
  readonly limit: number;
  /** Prisma `take`: one more than the page, to learn whether another follows. */
  readonly take: number;
}

export interface CursorPage<T> {
  items: T[];
  /** What to send as `cursor` for the next page, or `null` when this was the last. */
  nextCursor: string | null;
  limit: number;
}

function sign(list: string, body: string): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) throw new Error("ENCRYPTION_KEY is not set — cannot sign a list cursor.");
  return createHmac("sha256", Buffer.from(key, "base64"))
    .update(`${PURPOSE}${list}:${body}`)
    .digest("base64url");
}

const refused = (): BadRequestError =>
  new BadRequestError({ messageKey: "pagination.invalid_cursor" });

/** The cursor that stands after `position` in the list named `list`. */
export function encodeCursor(list: string, position: CursorPosition): string {
  const body = Buffer.from(JSON.stringify([position.key, position.id])).toString("base64url");
  return `${body}.${sign(list, body)}`;
}

/**
 * The position a cursor stands after, or a 400.
 *
 * One refusal for every way a cursor can be wrong (cut short, edited, signed
 * for another list, well signed and not a position), because the caller's
 * remedy is the same in each: start again from the first page.
 */
export function decodeCursor(list: string, cursor: string): CursorPosition {
  const dot = cursor.indexOf(".");
  if (dot <= 0 || cursor.length > CURSOR_MAX_CHARS) throw refused();
  const body = cursor.slice(0, dot);
  const given = Buffer.from(cursor.slice(dot + 1));
  const expected = Buffer.from(sign(list, body));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw refused();

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw refused();
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) throw refused();
  const [key, id] = parsed as [unknown, unknown];
  const keyed = typeof key === "string" || (typeof key === "number" && Number.isFinite(key));
  if (!keyed || typeof id !== "string" || id === "") throw refused();
  return { key: key, id };
}

/**
 * What to read for this request. The bounds are the schema's and are asserted
 * again here, for a caller that reaches the service with no schema in the path.
 */
export function resolveCursor(list: string, input: CursorRequest = {}): ResolvedCursor {
  const requested = Math.floor(input.limit ?? CURSOR_LIMIT_DEFAULT);
  const limit = Math.min(Math.max(requested, 1), CURSOR_LIMIT_MAX);
  const after =
    input.cursor === undefined || input.cursor === "" ? null : decodeCursor(list, input.cursor);
  return { after, limit, take: limit + 1 };
}

/**
 * The Prisma `where` for "strictly after this position", newest first unless
 * told otherwise. `AND` it with the list's own filter; order by the same two
 * columns in the same direction ({@link cursorOrderBy}).
 *
 * A date column's key is revived to a `Date`: the cursor carried it as the ISO
 * string the row serialised to, and Prisma compares a `DateTime` with a `Date`.
 */
export function cursorWhere(
  after: CursorPosition | null,
  columns: { key: string; id?: string; direction?: "asc" | "desc"; date?: boolean },
): Record<string, unknown> {
  if (!after) return {};
  const { key: keyColumn, id: idColumn = "id", direction = "desc", date = true } = columns;
  const beyond = direction === "desc" ? "lt" : "gt";
  const key = date && typeof after.key === "string" ? new Date(after.key) : after.key;
  if (key instanceof Date && Number.isNaN(key.getTime())) throw refused();
  return {
    OR: [
      { [keyColumn]: { [beyond]: key } },
      { [keyColumn]: key, [idColumn]: { [beyond]: after.id } },
    ],
  };
}

/** The `orderBy` that makes {@link cursorWhere} a total order. */
export function cursorOrderBy(columns: {
  key: string;
  id?: string;
  direction?: "asc" | "desc";
}): Array<Record<string, "asc" | "desc">> {
  const direction = columns.direction ?? "desc";
  return [{ [columns.key]: direction }, { [columns.id ?? "id"]: direction }];
}

/**
 * The page a caller is answered with, from the `take` rows that were read.
 *
 * `rows` holds up to one more than the page: the extra row is how "there is
 * more" is known without a count, and it is dropped here. The cursor is cut
 * from the last row that IS returned, so the extra one opens the next page.
 */
export function cursorPage<T>(
  list: string,
  rows: readonly T[],
  resolved: Pick<ResolvedCursor, "limit">,
  positionOf: (row: T) => { key: string | number | Date; id: string },
): CursorPage<T> {
  const items = rows.slice(0, resolved.limit);
  const last = items.at(-1);
  if (rows.length <= resolved.limit || last === undefined) {
    return { items, nextCursor: null, limit: resolved.limit };
  }
  const { key, id } = positionOf(last);
  return {
    items,
    nextCursor: encodeCursor(list, { key: key instanceof Date ? key.toISOString() : key, id }),
    limit: resolved.limit,
  };
}

/** The querystring of a list that pages by cursor. Spread into the route's own. */
export const cursorQueryProperties = {
  cursor: {
    type: "string",
    minLength: 1,
    maxLength: CURSOR_MAX_CHARS,
    description:
      "Where the previous page ended: the `nextCursor` it answered with, sent back unchanged. " +
      "Opaque. Omit it for the first page.",
  },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: CURSOR_LIMIT_MAX,
    default: CURSOR_LIMIT_DEFAULT,
    description: `Rows per page (1–${CURSOR_LIMIT_MAX}). Asking for more is refused, not clamped.`,
  },
} as const;

/** The response of a list that pages by cursor, around the schema of one item. */
export function cursorPageSchema<S extends object>(items: S) {
  return {
    type: "object",
    required: ["items", "nextCursor", "limit"],
    additionalProperties: false,
    properties: {
      items: { type: "array", items },
      nextCursor: {
        type: ["string", "null"],
        description: "Send as `cursor` to read the next page. `null` when this was the last.",
      },
      limit: { type: "integer", description: "The page size that was applied." },
    },
  } as const;
}
