import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CURSOR_LIMIT_DEFAULT,
  CURSOR_LIMIT_MAX,
  CURSOR_MAX_CHARS,
  cursorOrderBy,
  cursorPage,
  cursorWhere,
  decodeCursor,
  encodeCursor,
  resolveCursor,
} from "./cursor.js";
import { BadRequestError } from "./app-error.js";

/** Paging by cursor (M80 T80.7): the codec, the bounds and the page. */

const POSITION = { key: "2026-10-10T18:00:00.000Z", id: "ckx0001" };

function refusal(run: () => unknown): BadRequestError {
  try {
    run();
  } catch (error) {
    if (error instanceof BadRequestError) return error;
    throw error;
  }
  throw new Error("expected a refusal, and nothing was thrown");
}

describe("a cursor", () => {
  it("round-trips a position, for a date key and for a number", () => {
    expect(decodeCursor("wallet.entries", encodeCursor("wallet.entries", POSITION))).toEqual(
      POSITION,
    );
    const numbered = { key: 42, id: "row_7" };
    expect(decodeCursor("feed", encodeCursor("feed", numbered))).toEqual(numbered);
  });

  it("is opaque: nothing of the position is legible in it", () => {
    const cursor = encodeCursor("wallet.entries", POSITION);
    expect(cursor).not.toContain("2026");
    expect(cursor).not.toContain(POSITION.id);
    expect(cursor.length).toBeLessThan(CURSOR_MAX_CHARS);
  });

  it("🔒 is refused when the client edited it (AC1)", () => {
    const cursor = encodeCursor("wallet.entries", POSITION);
    const [body, signature] = cursor.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify(["2020-01-01T00:00:00.000Z", "ckx0001"])).toString(
      "base64url",
    );
    const flipped = `${body}.${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`;
    for (const edited of [`${forged}.${signature}`, flipped, body, `${body}.`, `.${signature}`]) {
      const error = refusal(() => decodeCursor("wallet.entries", edited));
      expect(error.statusCode).toBe(400);
      expect(error.messageKey).toBe("pagination.invalid_cursor");
    }
  });

  it("🔒 is refused by a list it was not cut for, with the same key (AC2)", () => {
    const cursor = encodeCursor("wallet.entries", POSITION);
    expect(refusal(() => decodeCursor("inbox", cursor)).messageKey).toBe(
      "pagination.invalid_cursor",
    );
    // A prefix of another list's name is another list.
    expect(refusal(() => decodeCursor("wallet.entrie", cursor)).messageKey).toBe(
      "pagination.invalid_cursor",
    );
  });

  it("is refused when it is well signed and not a position, or longer than any cursor is", () => {
    const sealed = (value: unknown): string => {
      const body = Buffer.from(JSON.stringify(value)).toString("base64url");
      return `${body}.${signed("feed", body)}`;
    };
    for (const value of [{ key: 1, id: "x" }, [1], [1, 2], [null, "x"], [1, ""], "x"]) {
      expect(refusal(() => decodeCursor("feed", sealed(value))).messageKey).toBe(
        "pagination.invalid_cursor",
      );
    }
    expect(refusal(() => decodeCursor("feed", "a".repeat(CURSOR_MAX_CHARS + 1))).messageKey).toBe(
      "pagination.invalid_cursor",
    );
  });
});

/**
 * A signature the module would accept, over a body it would never write. Kept
 * here so the module exports no signer.
 */
function signed(list: string, body: string): string {
  return createHmac("sha256", Buffer.from(process.env.ENCRYPTION_KEY!, "base64"))
    .update(`list-cursor:v1:${list}:${body}`)
    .digest("base64url");
}

describe("resolveCursor", () => {
  it("reads the first page when no cursor is sent, one row past the limit", () => {
    expect(resolveCursor("feed")).toEqual({
      after: null,
      limit: CURSOR_LIMIT_DEFAULT,
      take: CURSOR_LIMIT_DEFAULT + 1,
    });
    expect(resolveCursor("feed", { cursor: "" }).after).toBeNull();
  });

  it("holds the limit to its bounds for a caller with no schema in the path", () => {
    expect(resolveCursor("feed", { limit: 0 }).limit).toBe(1);
    expect(resolveCursor("feed", { limit: 10_000 }).limit).toBe(CURSOR_LIMIT_MAX);
    expect(resolveCursor("feed", { limit: 7.9 }).limit).toBe(7);
  });

  it("decodes the cursor against the list it is asked for", () => {
    const cursor = encodeCursor("feed", POSITION);
    expect(resolveCursor("feed", { cursor }).after).toEqual(POSITION);
    expect(refusal(() => resolveCursor("other", { cursor })).messageKey).toBe(
      "pagination.invalid_cursor",
    );
  });
});

describe("cursorWhere and cursorOrderBy", () => {
  it("ask for nothing on the first page", () => {
    expect(cursorWhere(null, { key: "createdAt" })).toEqual({});
  });

  it("read strictly after the position, the id breaking a tie on the key", () => {
    const at = new Date(POSITION.key);
    expect(cursorWhere(POSITION, { key: "createdAt" })).toEqual({
      OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: "ckx0001" } }],
    });
    expect(cursorOrderBy({ key: "createdAt" })).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });

  it("turn with the direction, and leave a number key a number", () => {
    expect(
      cursorWhere({ key: 5, id: "b" }, { key: "position", id: "key", direction: "asc" }),
    ).toEqual({ OR: [{ position: { gt: 5 } }, { position: 5, key: { gt: "b" } }] });
    expect(cursorOrderBy({ key: "position", id: "key", direction: "asc" })).toEqual([
      { position: "asc" },
      { key: "asc" },
    ]);
  });

  it("refuse a signed key that is not a date where a date is compared", () => {
    expect(
      refusal(() => cursorWhere({ key: "not-a-date", id: "x" }, { key: "createdAt" })).messageKey,
    ).toBe("pagination.invalid_cursor");
  });
});

describe("cursorPage", () => {
  const rows = [3, 2, 1].map((n) => ({ id: `r${n}`, createdAt: new Date(2026, 0, n) }));
  const positionOf = (row: (typeof rows)[number]) => ({ key: row.createdAt, id: row.id });

  it("drops the extra row and cuts the cursor from the last row it returns", () => {
    const page = cursorPage("feed", rows, { limit: 2 }, positionOf);
    expect(page.items.map((row) => row.id)).toEqual(["r3", "r2"]);
    expect(page.limit).toBe(2);
    expect(decodeCursor("feed", page.nextCursor!)).toEqual({
      key: rows[1]!.createdAt.toISOString(),
      id: "r2",
    });
  });

  it("answers null on the last page, full or not, and on an empty one (AC4)", () => {
    expect(cursorPage("feed", rows, { limit: 3 }, positionOf).nextCursor).toBeNull();
    expect(cursorPage("feed", rows.slice(0, 1), { limit: 3 }, positionOf).nextCursor).toBeNull();
    expect(cursorPage("feed", [], { limit: 3 }, positionOf)).toEqual({
      items: [],
      nextCursor: null,
      limit: 3,
    });
  });
});
