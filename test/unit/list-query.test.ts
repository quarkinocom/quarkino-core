import { describe, expect, it } from "vitest";
import {
  ACTOR_ID_MAX_CHARS,
  defineListContract,
  ID_SET_MAX,
  ID_SET_MAX_CHARS,
} from "../../src/utils/list-query.js";
import { AppError } from "../../src/utils/app-error.js";

/**
 * The list-query contract (#544 T544.1).
 *
 * Three properties carry the weight, and each is tested for the reason it
 * exists rather than for coverage: the sort allow-list is a security boundary,
 * `resolve` returns ONE predicate so a total cannot disagree with its rows, and
 * every sort is tiebroken so a page boundary is deterministic.
 */

const orders = defineListContract({
  sortable: { createdAt: "createdAt", total: "totalCents", number: "orderNumber" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "paidAt"],
});

/** The status code an AppError carries, or null for anything else. */
function statusOf(fn: () => unknown): number | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof AppError ? error.statusCode : null;
  }
}

describe("sorting (AC1–AC4)", () => {
  it("maps a signed alias to its column, descending", () => {
    expect(orders.resolve({ sort: "-total" }).orderBy).toEqual([
      { totalCents: "desc" },
      { id: "desc" },
    ]);
  });

  it("refuses the COLUMN name, which is not the client's vocabulary", () => {
    // The two vocabularies are deliberately separate. `totalCents` is the
    // schema's word and never appears in the API, so a caller who happens to
    // know the column still cannot order by it.
    expect(statusOf(() => orders.resolve({ sort: "totalCents" }))).toBe(400);
  });

  it("refuses an injection attempt without any of it reaching the query", () => {
    const attempt = "id; DROP TABLE orders --";
    expect(statusOf(() => orders.resolve({ sort: attempt }))).toBe(400);
    // Nothing resembling the input survives into a resolved query.
    const ok = orders.resolve({});
    expect(JSON.stringify(ok.orderBy)).not.toContain("DROP");
  });

  it("applies the declared default when the caller does not ask, still tiebroken", () => {
    expect(orders.resolve({}).orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });

  it("tiebreaks even a sort the caller may believe is unique", () => {
    // `orderNumber` IS unique in the schema. The helper cannot know that, and a
    // rule that depended on knowing it would be wrong the first time a column
    // stopped being unique.
    expect(orders.resolve({ sort: "number" }).orderBy).toEqual([
      { orderNumber: "asc" },
      { id: "asc" },
    ]);
  });

  it("does not repeat the tiebreaker when it IS the sort", () => {
    const byId = defineListContract({ sortable: { id: "id" }, defaultSort: "id" });
    expect(byId.resolve({}).orderBy).toEqual([{ id: "asc" }]);
  });
});

describe("a composite default keeps an existing list's order", () => {
  // Several lists already order by more than one column. Entries are
  // `sortOrder, createdAt, id`, and adoption must not change that.
  const entries = defineListContract({
    sortable: { sortOrder: "sortOrder", createdAt: "createdAt", title: "title" },
    defaultSort: ["sortOrder", "createdAt"],
  });

  it("applies every column of the default, in order, then the tiebreaker", () => {
    expect(entries.resolve({}).orderBy).toEqual([
      { sortOrder: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ]);
  });

  it("a client sort is still a SINGLE alias, replacing the whole default", () => {
    expect(entries.resolve({ sort: "-title" }).orderBy).toEqual([
      { title: "desc" },
      { id: "desc" },
    ]);
  });

  it("omits `default` from the schema when no single value describes it", () => {
    const sort = entries.queryProperties.sort as { default?: string; description: string };
    expect(sort.default).toBeUndefined();
    // …and says so in words instead of advertising half the truth.
    expect(sort.description).toContain("sortOrder, then createdAt");
  });

  it("still refuses a default alias that does not exist", () => {
    expect(() => defineListContract({ sortable: { a: "a" }, defaultSort: ["a", "nope"] })).toThrow(
      /nope/,
    );
  });

  it("does not repeat the tiebreaker when the default already ends on it", () => {
    const c = defineListContract({
      sortable: { rank: "rank", id: "id" },
      defaultSort: ["rank", "id"],
    });
    expect(c.resolve({}).orderBy).toEqual([{ rank: "asc" }, { id: "asc" }]);
  });
});

describe("date ranges (AC5, AC6)", () => {
  it("is inclusive at the start and exclusive at the end", () => {
    const { where } = orders.resolve({
      createdFrom: "2026-08-01",
      createdTo: "2026-08-25",
    });
    expect(where).toEqual({
      createdAt: { gte: new Date("2026-08-01T00:00:00Z"), lt: new Date("2026-08-25T00:00:00Z") },
    });
  });

  it("half-open ranges tile — adjacent windows cover everything once", () => {
    // The property that makes the boundary rule worth stating: a row at exactly
    // the shared instant belongs to the second window and only the second.
    //
    // The operator is asserted BY NAME first. Comparing against `first.lt`
    // alone passes vacuously the moment the bound is emitted as `lte` instead:
    // the property reads `undefined`, `boundary < undefined` is false, and the
    // assertion agrees with a bug. Found by breaking the boundary deliberately
    // and watching this test keep passing.
    const boundary = new Date("2026-08-25T00:00:00Z");
    const first = orders.resolve({ createdTo: "2026-08-25" }).where.createdAt as Record<
      string,
      Date
    >;
    const second = orders.resolve({ createdFrom: "2026-08-25" }).where.createdAt as Record<
      string,
      Date
    >;
    expect(Object.keys(first)).toEqual(["lt"]);
    expect(Object.keys(second)).toEqual(["gte"]);
    expect(boundary < first.lt!).toBe(false);
    expect(boundary >= second.gte!).toBe(true);
  });

  it("accepts a full date-time, not only a date", () => {
    const { where } = orders.resolve({ paidFrom: "2026-08-25T14:30:00Z" });
    expect(where).toEqual({ paidAt: { gte: new Date("2026-08-25T14:30:00Z") } });
  });

  it("names each range from its column: paidAt → paidFrom / paidTo", () => {
    expect(Object.keys(orders.queryProperties)).toEqual(
      expect.arrayContaining(["createdFrom", "createdTo", "paidFrom", "paidTo"]),
    );
  });

  it("refuses an unparseable date instead of silently dropping the filter", () => {
    // The defect this replaces: `new Date("tuesday")` is NaN, the old code
    // returned undefined, the predicate vanished, and the caller got a 200 with
    // the whole table.
    expect(statusOf(() => orders.resolve({ createdTo: "tuesday" }))).toBe(400);
    expect(statusOf(() => orders.resolve({ createdFrom: "2026-13-45" }))).toBe(400);
    expect(statusOf(() => orders.resolve({ createdFrom: "2026" }))).toBe(400);
  });

  it("omits a range the caller did not ask for", () => {
    expect(orders.resolve({}).where).toEqual({});
  });
});

describe("the id set (#558)", () => {
  const currencies = defineListContract({
    sortable: { code: "code" },
    defaultSort: "code",
    tiebreaker: "code",
  });

  it("filters on the tiebreaker, so a natural primary key works (AC9)", () => {
    // `Currency` has no `id`; its key is the ISO code. A filter that assumed
    // `id` would answer 500 on every one of the models in that position, which
    // is exactly how the default tiebreaker was found to be wrong.
    expect(currencies.resolve({ ids: "EUR,USD" }).where).toEqual({ code: { in: ["EUR", "USD"] } });
    expect(orders.resolve({ ids: "a,b" }).where).toEqual({ id: { in: ["a", "b"] } });
  });

  it("excludes with notIds (AC2)", () => {
    expect(orders.resolve({ notIds: "a,b" }).where).toEqual({ id: { notIn: ["a", "b"] } });
  });

  it("puts both halves under ONE key, so notIds subtracts from ids (AC3)", () => {
    // Asserted directly rather than left to Prisma: two sibling predicates on
    // the same column would be a different query with a different meaning, and
    // "it happens to work" is not a contract.
    expect(orders.resolve({ ids: "a,b,c", notIds: "b" }).where).toEqual({
      id: { in: ["a", "b", "c"], notIn: ["b"] },
    });
  });

  it("tolerates whitespace and a single id with no comma", () => {
    expect(orders.resolve({ ids: " a , b " }).where).toEqual({ id: { in: ["a", "b"] } });
    expect(orders.resolve({ ids: "solo" }).where).toEqual({ id: { in: ["solo"] } });
  });

  it("de-duplicates, so pasting a list twice is not charged twice (AC10)", () => {
    expect(orders.resolve({ ids: "a,b,a" }).where).toEqual({ id: { in: ["a", "b"] } });
    const doubled = Array.from({ length: ID_SET_MAX }, (_, i) => `id${i}`);
    // Exactly the cap, sent twice over — semantically the same set, so it
    // resolves. The transport bound is the schema's maxLength, not this.
    expect(() => orders.resolve({ ids: [...doubled, ...doubled].join(",") })).not.toThrow();
  });

  it("accepts the cap and refuses one more, naming the limit (AC4)", () => {
    const at = Array.from({ length: ID_SET_MAX }, (_, i) => `id${i}`);
    expect(orders.resolve({ ids: at.join(",") }).where).toEqual({ id: { in: at } });

    const over = [...at, "one-too-many"];
    expect(statusOf(() => orders.resolve({ ids: over.join(",") }))).toBe(400);
    // Truncation is the failure this replaces: a caller who names 101 ids and
    // silently receives 100 rows has been given a wrong answer that looks right.
    let thrown: AppError | null = null;
    try {
      orders.resolve({ ids: over.join(",") });
    } catch (error) {
      thrown = error as AppError;
    }
    expect(thrown?.messageKey).toBe("list.id_set_too_large");
    expect(thrown?.messageParams).toMatchObject({
      param: "ids",
      max: ID_SET_MAX,
      given: over.length,
    });
  });

  it("refuses an empty set rather than answering `no rows` (AC5)", () => {
    expect(statusOf(() => orders.resolve({ ids: "" }))).toBe(400);
    expect(statusOf(() => orders.resolve({ ids: ",, ," }))).toBe(400);
    expect(statusOf(() => orders.resolve({ notIds: "" }))).toBe(400);
    // …and the repeated-parameter spelling, which arrives as an array.
    expect(statusOf(() => orders.resolve({ ids: ["a", "b"] }))).toBe(400);
  });

  it("composes with a sort and a date range into the one where (AC8-#558)", () => {
    const resolved = orders.resolve({
      ids: "a,b",
      sort: "-total",
      createdFrom: "2026-08-01",
    });
    expect(resolved.where).toEqual({
      id: { in: ["a", "b"] },
      createdAt: { gte: new Date("2026-08-01T00:00:00Z") },
    });
    expect(resolved.orderBy).toEqual([{ totalCents: "desc" }, { id: "desc" }]);
  });

  it("omits the predicate entirely when neither parameter is sent", () => {
    expect(orders.resolve({}).where).toEqual({});
  });

  it("declares both parameters, bounded, in the document (AC1, AC11)", () => {
    const ids = orders.queryProperties.ids as {
      type: string;
      maxLength: number;
      description: string;
    };
    expect(ids.type).toBe("string");
    // Bounded at the transport, so an enormous string is refused by ajv before
    // any of the parsing above runs — and so the input-bounds ratchet does not
    // rise (#532).
    expect(ids.maxLength).toBe(ID_SET_MAX_CHARS);
    expect(ids.description).toContain(String(ID_SET_MAX));
    expect(orders.queryProperties.notIds).toBeDefined();
  });

  it("names the tiebreaker so a caller knows what kind of value to send", () => {
    const ids = currencies.queryProperties.ids as { description: string };
    expect(ids.description).toContain("`code`");
  });

  it("passes every id as a value, never as an identifier (AC11-#558)", () => {
    const attempt = "a'); DROP TABLE orders; --";
    const { where } = orders.resolve({ ids: attempt });
    // It survives as DATA — a bound value inside `in` — and nowhere else. The
    // shape is what matters: nothing the caller sent became a column or an
    // operator.
    expect(where).toEqual({ id: { in: [attempt] } });
    expect(Object.keys(where)).toEqual(["id"]);
  });

  it("omits both parameters, and ignores them, when the contract opts out", () => {
    const closed = defineListContract({
      sortable: { createdAt: "createdAt" },
      defaultSort: "-createdAt",
      idSet: false,
    });
    expect(closed.queryProperties).not.toHaveProperty("ids");
    expect(closed.queryProperties).not.toHaveProperty("notIds");
    // A caller sending it past a schema that does not declare it is refused by
    // #530's strict validation at the route; the resolver simply has nothing to
    // say about it, which is what makes the two agree.
    expect(closed.resolve({ ids: "a,b" }).where).toEqual({});
  });
});

describe("ownership dimensions (#560)", () => {
  // The one model where creator and owner are genuinely different people: an
  // operator keys an order in at the desk (`createdByAdminId`) for a customer
  // who owns it (`userId`). Collapsing the two would answer the supervisory
  // question with the customer's rows and look right doing it.
  const desk = defineListContract({
    sortable: { createdAt: "createdAt" },
    defaultSort: "-createdAt",
    dateRanges: ["createdAt"],
    ownership: { createdBy: "createdByAdminId", ownerId: "userId" },
  });

  // Authorship only — an entry has a writer and no separate owner.
  const authored = defineListContract({
    sortable: { createdAt: "createdAt" },
    defaultSort: "-createdAt",
    ownership: { createdBy: "authorId" },
  });

  it("filters by the CREATOR column (AC1)", () => {
    expect(desk.resolve({ createdBy: "op_1" }).where).toEqual({
      AND: [{ createdByAdminId: "op_1" }],
    });
  });

  it("filters by the OWNER column, which is a different column (AC2)", () => {
    expect(desk.resolve({ ownerId: "cust_1" }).where).toEqual({ AND: [{ userId: "cust_1" }] });
    // Both at once are two predicates, not one overwriting the other.
    expect(desk.resolve({ createdBy: "op_1", ownerId: "cust_1" }).where).toEqual({
      AND: [{ createdByAdminId: "op_1" }, { userId: "cust_1" }],
    });
  });

  it("🔒 puts ownership under AND so a caller's scope cannot be clobbered by it", () => {
    // The shape is the correctness, not a preference, and the top-level version
    // was wrong in a way that read as right.
    //
    // Every consumer spreads this `where` into a bigger object beside its own
    // access rule, and `whereForScope` narrows an `:own` grant by writing
    // EXACTLY these columns — `{ authorId: actorId }` on entries, which is the
    // same key `createdBy` resolves to there. Two spreads writing one key is
    // not a conjunction: the later one wins, silently, and which one that is
    // depends on the order of two lines in a repository that knows nothing
    // about this feature. Under `AND` they cannot collide.
    //
    // So: the ownership column must NOT appear at the top level. Asserting the
    // absence is the guard; asserting the `AND` shape above only says what it
    // is today.
    const resolved = authored.resolve({ createdBy: "op_1" });
    expect(Object.keys(resolved.where)).not.toContain("authorId");
    // And the collision it is protecting against, spelled out: an `:own`
    // scope narrowing by the same column survives the spread, in EITHER order.
    const scope = { authorId: "somebody_else" };
    expect({ ...resolved.where, ...scope }).toEqual({
      AND: [{ authorId: "op_1" }],
      authorId: "somebody_else",
    });
    expect({ ...scope, ...resolved.where }).toEqual({
      AND: [{ authorId: "op_1" }],
      authorId: "somebody_else",
    });
  });

  it("declares only the parameters its contract names (AC3)", () => {
    expect(Object.keys(authored.queryProperties)).toContain("createdBy");
    expect(Object.keys(authored.queryProperties)).not.toContain("ownerId");
    // …and a caller sending the undeclared one gets nothing from the resolver,
    // which is what makes the route's `additionalProperties: false` and this
    // agree rather than disagree.
    expect(authored.resolve({ ownerId: "someone" }).where).toEqual({});

    const plain = defineListContract({
      sortable: { createdAt: "createdAt" },
      defaultSort: "createdAt",
    });
    expect(Object.keys(plain.queryProperties)).not.toContain("createdBy");
    expect(Object.keys(plain.queryProperties)).not.toContain("ownerId");
  });

  it("composes with a sort, a date range and an id set into the one where (AC4)", () => {
    const resolved = desk.resolve({
      createdBy: "op_1",
      ids: "o1,o2",
      createdFrom: "2026-08-01",
      sort: "createdAt",
    });
    expect(resolved.where).toEqual({
      AND: [{ createdByAdminId: "op_1" }],
      id: { in: ["o1", "o2"] },
      createdAt: { gte: new Date("2026-08-01T00:00:00Z") },
    });
    expect(resolved.orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
  });

  it("🔒 has no way to reach a scope, so it cannot widen one (AC5)", () => {
    // Structural, and the point of the task. `resolve` takes the querystring
    // and (since T62.3) a `ListDateContext` — a calendar interpreter whose one
    // method turns a civil day into an instant. Neither carries an actor, a
    // grant or an organisation, so an authorisation decision taken in this
    // file would still have nothing to ride in on. The arity is pinned so a
    // THIRD parameter has to argue its way past this sentence: if it names an
    // actor, it belongs in the caller, not the contract. The behavioural
    // proof, with a real `:own` caller and a real route gate, is in
    // `test/integration/ownership-filter.test.ts`.
    expect(desk.resolve.length).toBe(2);
    // With no ownership parameters the predicate is empty: the contract adds
    // nothing of its own, so whatever the caller ANDs it with is the whole
    // access rule.
    expect(desk.resolve({}).where).toEqual({});
  });

  it("refuses an empty or over-long actor id rather than dropping the filter (AC6)", () => {
    expect(statusOf(() => desk.resolve({ createdBy: "" }))).toBe(400);
    expect(statusOf(() => desk.resolve({ createdBy: "   " }))).toBe(400);
    expect(statusOf(() => desk.resolve({ ownerId: 42 }))).toBe(400);
    expect(statusOf(() => desk.resolve({ createdBy: "x".repeat(ACTOR_ID_MAX_CHARS + 1) }))).toBe(
      400,
    );
    expect(() => desk.resolve({ createdBy: "x".repeat(ACTOR_ID_MAX_CHARS) })).not.toThrow();
  });

  it("🔒 passes the id as a value, never as an identifier (AC7)", () => {
    const attempt = "1' OR '1'='1";
    expect(desk.resolve({ createdBy: attempt }).where).toEqual({
      AND: [{ createdByAdminId: attempt }],
    });
    // The column came from the CONTRACT, not from the caller: nothing the
    // caller sent became a key.
    const clauses = desk.resolve({ createdBy: attempt }).where.AND as Record<string, unknown>[];
    expect(clauses.flatMap((clause) => Object.keys(clause))).toEqual(["createdByAdminId"]);
  });

  it("bounds both parameters in the document", () => {
    for (const key of ["createdBy", "ownerId"]) {
      const property = desk.queryProperties[key] as { type: string; maxLength: number };
      expect(property.type).toBe("string");
      expect(property.maxLength).toBe(ACTOR_ID_MAX_CHARS);
    }
  });

  it("says in the document that it narrows and never widens", () => {
    const createdBy = desk.queryProperties.createdBy as { description: string };
    expect(createdBy.description).toContain("never instead of it");
    expect(createdBy.description).toContain("not a 403");
  });
});

describe("one predicate, not two (AC8)", () => {
  it("returns a single `where` for both the rows and the count", () => {
    const resolved = orders.resolve({ createdFrom: "2026-08-01" });
    expect(Object.keys(resolved)).toEqual(["where", "orderBy", "page"]);
    // There is no second predicate to pass to `count`, so the two cannot drift.
    expect(resolved).not.toHaveProperty("countWhere");
  });

  it("carries the resolved page so the caller pairs it with pageMeta", () => {
    expect(orders.resolve({ page: 3, pageSize: 10 }).page).toEqual({
      page: 3,
      pageSize: 10,
      skip: 20,
      take: 10,
    });
  });
});

describe("the schema is the allow-list (AC7)", () => {
  it("declares every accepted sort, both directions, as an enum", () => {
    const sort = orders.queryProperties.sort as { enum: string[]; default: string };
    expect(sort.enum).toEqual(["createdAt", "-createdAt", "total", "-total", "number", "-number"]);
    expect(sort.default).toBe("-createdAt");
    // Every value the document advertises actually resolves.
    for (const value of sort.enum) expect(() => orders.resolve({ sort: value })).not.toThrow();
  });

  it("never names a column in the document", () => {
    const json = JSON.stringify(orders.queryProperties.sort);
    expect(json).not.toContain("totalCents");
    expect(json).not.toContain("orderNumber");
  });
});

describe("a malformed contract fails at module load, not on a grid", () => {
  it("refuses a default that is not one of its own aliases", () => {
    expect(() =>
      defineListContract({ sortable: { createdAt: "createdAt" }, defaultSort: "-name" }),
    ).toThrow(/defaultSort/);
  });

  it("refuses a contract with nothing sortable", () => {
    expect(() => defineListContract({ sortable: {}, defaultSort: "x" })).toThrow(/at least one/);
  });

  it("refuses an alias mapped to an empty column", () => {
    expect(() => defineListContract({ sortable: { broken: "" }, defaultSort: "broken" })).toThrow(
      /empty column/,
    );
  });
});

describe("calendar-qualified date bounds (T62.3, #405)", () => {
  // A context standing in for `listDateContext()`: 1 Farvardin 1405 and its
  // neighbour exist, 30 Esfand 1404 does not (common year). The instants are
  // Tehran midnights (UTC+3:30), which is what the real context returns.
  const days: Record<string, string> = {
    "persian:1405-1-1": "2026-03-20T20:30:00.000Z",
    "persian:1405-1-2": "2026-03-21T20:30:00.000Z",
    "gregory:2026-3-21": "2026-03-20T20:30:00.000Z",
  };
  const context = {
    civilDayStart(day: { year: number; month: number; day: number }, calendar: string) {
      const at = days[`${calendar}:${day.year}-${day.month}-${day.day}`];
      return at ? new Date(at) : null;
    },
  };
  const wired = defineListContract({
    sortable: { createdAt: "createdAt" },
    defaultSort: "-createdAt",
    dateRanges: ["createdAt"],
    calendarAwareDates: ["gregory", "persian"],
  });

  /** The messageKey of the AppError `fn` throws, or null. */
  function keyOf(fn: () => unknown): string | null {
    try {
      fn();
      return null;
    } catch (error) {
      return error instanceof AppError ? (error.messageKey ?? null) : null;
    }
  }

  it("an unflagged contract REFUSES dateCalendar — silently reading Persian as Gregorian is the bug", () => {
    expect(keyOf(() => orders.resolve({ dateCalendar: "persian" }, context))).toBe(
      "list.date_calendar_unsupported",
    );
    // With or without a context: the refusal is the contract's, not the caller's.
    expect(keyOf(() => orders.resolve({ dateCalendar: "persian" }))).toBe(
      "list.date_calendar_unsupported",
    );
  });

  it("a flagged contract resolved without a context is a programmer error, loudly", () => {
    expect(() => wired.resolve({ dateCalendar: "persian", createdFrom: "1405-01-01" })).toThrow(
      /ListDateContext/,
    );
  });

  it("an unknown calendar value is a 400 naming the allowed ones", () => {
    expect(keyOf(() => wired.resolve({ dateCalendar: "julian" }, context))).toBe(
      "list.date_calendar_unknown",
    );
  });

  it("bounds a Persian day range as Tehran instants, To exclusive as ever", () => {
    const where = wired.resolve(
      { dateCalendar: "persian", createdFrom: "1405-01-01", createdTo: "1405-01-02" },
      context,
    ).where.createdAt as Record<string, Date>;
    expect(where.gte?.toISOString()).toBe("2026-03-20T20:30:00.000Z");
    expect(where.lt?.toISOString()).toBe("2026-03-21T20:30:00.000Z");
  });

  it("the same civil day means the same instant whichever calendar spells it", () => {
    const persian = wired.resolve({ dateCalendar: "persian", createdFrom: "1405-01-01" }, context)
      .where.createdAt as Record<string, Date>;
    const gregorian = wired.resolve({ dateCalendar: "gregory", createdFrom: "2026-03-21" }, context)
      .where.createdAt as Record<string, Date>;
    expect(persian.gte?.getTime()).toBe(gregorian.gte?.getTime());
  });

  it("a nonexistent civil day is refused, never rolled into its neighbour", () => {
    expect(
      keyOf(() => wired.resolve({ dateCalendar: "persian", createdFrom: "1404-12-30" }, context)),
    ).toBe("list.civil_date_invalid");
  });

  it("a date-TIME under dateCalendar is a confusion refused with its own message", () => {
    expect(
      keyOf(() =>
        wired.resolve({ dateCalendar: "persian", createdFrom: "1405-01-01T10:00:00Z" }, context),
      ),
    ).toBe("list.date_calendar_datetime");
  });

  it("without dateCalendar a wired contract reads ISO exactly as before", () => {
    const where = wired.resolve({ createdFrom: "2026-03-21" }, context).where.createdAt as Record<
      string,
      Date
    >;
    expect(where.gte?.toISOString()).toBe("2026-03-21T00:00:00.000Z");
  });

  it("advertises dateCalendar in its document; an unflagged contract does not", () => {
    expect(wired.queryProperties.dateCalendar).toMatchObject({ enum: ["gregory", "persian"] });
    expect(orders.queryProperties.dateCalendar).toBeUndefined();
  });
});
