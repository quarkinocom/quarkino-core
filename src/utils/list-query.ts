import { inAsciiDigits, phoneSearchDigits } from "./phone.js";
import { escapeLikePattern } from "./like-pattern.js";
import { PAGE_SIZE_MAX } from "../models/common.schemas.js";
import { BadRequestError } from "./app-error.js";
import { REPORT_CALENDARS } from "./calendars.js";
import { resolvePage, type PageRequest, type ResolvedPage } from "./pagination.js";

/**
 * The one place a list's sort, date ranges and id set are declared (#544, #558).
 *
 * #531 gave every list `resolvePage`/`pageMeta` and a structural test, and
 * pagination has stayed done since. Filtering never got the equivalent: of 33
 * paginated list-query schemas, ONE accepts a sort and two accept a date range,
 * and 43 call sites reuse `paginationQuerySchema` wholesale — pagination and
 * nothing else. Every list is ordered by whatever its repository hard-codes.
 *
 * A contract is declared once and consumed TWICE — by the route's querystring
 * schema and by the resolver the service calls. That is the whole point. Two
 * sources of truth is how an OpenAPI document ends up advertising a filter the
 * runtime ignores, which is worse than having no filter at all, because a
 * client builds against the document.
 *
 * Three properties this is responsible for:
 *
 * **The allow-list is a security boundary.** A column name is not a bound
 * parameter, so a client string that reaches `orderBy` is an injection surface
 * even through Prisma. Callers name an ALIAS; the column it maps to never
 * appears in the API vocabulary, so a column name is not valid input even by
 * accident.
 *
 * **One `where`, not two.** `resolve` returns a single object the caller passes
 * to both `findMany` and `count`. A `total` computed from a different predicate
 * than the rows is #531's leak one axis over, and the only reliable way to stop
 * it is to make the two impossible to write differently.
 *
 * **Every sort is tiebroken.** An `ORDER BY created_at DESC` over rows sharing a
 * timestamp has no defined order, so page 2 may repeat or skip what page 1
 * showed. It looks correct in every demo and misbehaves on real data, so a
 * unique column is appended to every sort — including one the caller already
 * believes is unique, because "this column happens to be unique" is not
 * something this helper can know.
 */

/** ISO 8601 date (`2026-08-25`) or date-time (`2026-08-25T14:30:00Z`). */
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * The most ids one `ids`/`notIds` set may name (#558).
 *
 * The page maximum, deliberately, rather than a second number. A set larger
 * than one page has to be paged anyway, so a bigger bound would only describe a
 * request whose response cannot exist — and one number is one thing to reason
 * about when it changes.
 *
 * Over the cap is a 400 naming the limit, never a silent truncation: a caller
 * who asks for 200 rows and quietly receives 100 has been given a wrong answer
 * that looks like a right one, which is #531's "over the maximum is a 400, not
 * a clamp" one axis over.
 */
export const ID_SET_MAX = PAGE_SIZE_MAX;

/**
 * The longest the raw comma-separated string may be, before it is even split.
 *
 * `ID_SET_MAX` bounds the SEMANTIC size of the set, and is applied after
 * duplicates are removed so that pasting one list twice is not charged twice.
 * That leaves the transport unbounded, which is where the denial of service
 * actually lives — so the schema bounds the string too, and ajv refuses an
 * oversized one before any of this code runs. 64 characters per id is generous
 * for a cuid (25) and for every natural key in the schema (an ISO currency
 * code is 3).
 */
export const ID_SET_MAX_CHARS = ID_SET_MAX * 64;

/**
 * The longest an actor id in `createdBy` / `ownerId` may be (#560).
 *
 * A cuid is 25 characters. 64 leaves room for whatever an id becomes without
 * leaving the parameter unbounded, which is what the input-bounds ratchet
 * (#532) exists to keep from happening one parameter at a time.
 */
export const ACTOR_ID_MAX_CHARS = 64;

/** The longest a search may be: a name or a number, not a document. */
export const SEARCH_MAX_CHARS = 120;

export interface ListContractDefinition {
  /**
   * Client-facing sort alias → the column it orders by. The two vocabularies
   * are deliberately separate: `total` is the API's word, `totalCents` is the
   * schema's, and a caller naming the column gets a 400.
   */
  readonly sortable: Readonly<Record<string, string>>;
  /**
   * The sort applied when the caller does not ask, as a signed alias
   * (`-createdAt` for descending).
   *
   * Every list adopting a contract sets this to the order it ALREADY had, so
   * adoption changes nothing observable until a client asks for something else
   * (owner, 2026-08-25). Several existing lists order by more than one column —
   * entries are `sortOrder, createdAt, id` — so an ARRAY of aliases is allowed
   * for the default only. A caller still sorts by exactly one alias; composite
   * client sorts have no requested use case and would need a different schema
   * shape.
   */
  readonly defaultSort: string | readonly string[];
  /**
   * Date columns a caller may bound. `createdAt` yields `createdFrom`/`createdTo`
   * — the naming the one pre-existing implementation already used.
   */
  readonly dateRanges?: readonly string[];
  /**
   * Opt IN to calendar-qualified civil dates on the range parameters above
   * (T62.3, #405): the request may add `dateCalendar` and send its
   * `…From`/`…To` values as civil days in that calendar, bounded in the
   * instance's reporting timezone.
   *
   * The array is the accepted calendar names, spread from the union at the
   * declaration site (`[...REPORT_CALENDARS]`, which lives in
   * `utils/calendars.ts` so the two shared contracts below can spread it too).
   * A contract that declares this must be resolved with a
   * {@link ListDateContext}; `resolve` throws on a contract that declares it
   * and receives none, and REFUSES `dateCalendar` on a contract that does not
   * declare it — so an unwired endpoint can never quietly read a Persian date
   * as a Gregorian one, which is the defect this whole feature exists to end.
   * `test/unit/list-date-calendar.test.ts` holds every date-range contract to
   * declaring it (#708 emptied the debt map, and it may not regrow).
   */
  readonly calendarAwareDates?: readonly string[];
  /**
   * Opt OUT of the `ids`/`notIds` set filter (#558).
   *
   * Opt-out rather than opt-in, because the filter is keyed on {@link
   * ListContractDefinition.tiebreaker}, which is already required to be a
   * unique column on the model — so there is no contract for which the filter
   * is ill-DEFINED, only ones for which it is useless. Making it arrive with
   * the baseline is what "adopting the contract gets you the dimension" means;
   * opt-in would reproduce the state #558 exists to end, where 43 call sites
   * took pagination and nothing else.
   *
   * A contract that sets this must say why in `IDSET_EXEMPT` beside the
   * meta-test, which fails on an exemption with no reason and on one naming a
   * contract that no longer exists.
   */
  readonly idSet?: false;
  /**
   * The columns a caller may filter by WHO (#560), declared one at a time.
   *
   * Two separate keys because on `Order` they are two different people:
   * `createdByAdminId` is the operator who keyed the order in at the desk, and
   * `userId` is the customer it belongs to. Collapsing them would answer the
   * supervisory question with the customer's rows and look right doing it.
   *
   * A model with no meaningful creator declares no `createdBy`, and a caller
   * sending one then meets #530's strict validation — a 400, never a parameter
   * quietly ignored.
   *
   * 🔒 **This narrows; it never widens.** What is produced here is one more
   * predicate in the same `where` the caller already composes with their scope.
   * The scope needs an actor and an organisation and this resolver has neither
   * — deliberately, because an authorisation decision taken here would sit
   * somewhere no test of authorisation looks. Who may name somebody OTHER than
   * themselves is the route gate's question, not this file's.
   */
  readonly ownership?: {
    /** The column naming who CREATED the row (`authorId`, `createdByAdminId`). */
    readonly createdBy?: string;
    /** The column naming who the row BELONGS to, where that differs. */
    readonly ownerId?: string;
  };
  /**
   * The text columns `q` looks in (D4 of #1470): the names, codes and numbers an
   * operator has in front of them. Part of a word is enough, in any case. A
   * contract that declares none advertises no `q`, and a caller sending one is
   * refused. Every column named here must be one the list itself answers with:
   * a search over a column that is not shown would tell what it holds.
   */
  readonly search?: readonly string[];
  /** Which of `search` hold a phone: a number typed another way is found in them too. */
  readonly searchPhones?: readonly string[];
  /** Which of `search` hold a number people type: Persian and Arabic digits are found in them too. */
  readonly searchNumbers?: readonly string[];
  /**
   * Yes-or-no filters (#222): parameter → the boolean column it asks about.
   * Absent is both. What an on/off figure over the list counts by.
   */
  readonly flags?: Readonly<Record<string, string>>;
  /**
   * Filters by a named situation (#222), such as a sale that is running: the
   * parameter, and for each word it takes the rows it stands for at `now`.
   */
  readonly situations?: Readonly<
    Record<
      string,
      {
        readonly description: string;
        readonly values: Readonly<Record<string, (now: Date) => Record<string, unknown>>>;
      }
    >
  >;
  /**
   * The unique column appended to every sort, and the column the `ids`/`notIds`
   * set filters on. Defaults to `id`.
   *
   * Some models have no `id`: their primary key is a natural one — a currency's
   * ISO code, a setting's key, a country's code. Those MUST name it here, or
   * every read orders by a column that does not exist and answers 500. How many
   * such models there are is deliberately not written down here, because a
   * count in a comment is a claim about the schema that stops being true
   * without anything failing — it said "nine" for two milestones after the
   * answer became twelve. The meta-test next to this derives the set from
   * `prisma/schema/` and checks each contract's columns against it, so
   * the mistake is a failing test rather than a broken endpoint.
   */
  readonly tiebreaker?: string;
  /**
   * The Prisma model the columns belong to, so they can be verified against the
   * schema. Optional only because a contract may be declared for something the
   * checker cannot resolve; omitting it means opting out of the check.
   */
  readonly model?: string;
}

export interface ResolvedListQuery {
  /** The single predicate for BOTH the rows and the count. */
  where: Record<string, unknown>;
  orderBy: Record<string, "asc" | "desc">[];
  page: ResolvedPage;
}

export interface ListContract {
  /** Spread into the route's querystring schema, beside the resource's own dimensions. */
  readonly queryProperties: Record<string, unknown>;
  /** Every accepted `sort` value, both directions — the allow-list, as the document states it. */
  readonly sortValues: readonly string[];
  resolve(query: ListQueryInput, context?: ListDateContext): ResolvedListQuery;
}

export interface ListQueryInput extends PageRequest {
  sort?: string | undefined;
  [key: string]: unknown;
}

/** A civil date, structurally — utils cannot import the reports module's type. */
export interface ListCivilDate {
  year: number;
  month: number;
  day: number;
}

/**
 * What a calendar-aware `resolve` needs from its caller (T62.3): the instant a
 * civil day BEGINS in the instance's reporting timezone, under the calendar
 * the request declared. Built by `listDateContext()` in
 * `services/settings/report-settings.ts`, injected here because the layering
 * points the other way.
 */
export interface ListDateContext {
  /** Null when the day does not exist in that calendar (Esfand 30 of a common year). */
  civilDayStart(day: ListCivilDate, calendar: string): Date | null;
}

/**
 * Every contract ever defined, for the meta-test that holds each date-range
 * contract to being wired or accounted for. Data for a test, not for runtime.
 */
export const LIST_CONTRACT_REGISTRY: {
  model: string | undefined;
  dateRanges: readonly string[];
  calendarAware: boolean;
}[] = [];

/** `createdAt` → `created`, so the params read `createdFrom` / `createdTo`. */
function rangeStem(column: string): string {
  return column.endsWith("At") ? column.slice(0, -2) : column;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** One edge of a date range as the lists read it; what is not ISO is refused by name. */
export function parseBoundary(raw: unknown, param: string): Date | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  // A filter the caller asked for and did not get is the failure mode this
  // contract exists to remove: the pre-existing implementation returned
  // `undefined` for an unparseable date, dropped the predicate, and answered
  // 200 with the whole table.
  if (typeof raw !== "string" || !ISO_DATE.test(raw)) {
    throw new BadRequestError({ messageKey: "list.invalid_date", params: { param } });
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestError({ messageKey: "list.invalid_date", params: { param } });
  }
  return date;
}

/**
 * A boundary under an explicit `dateCalendar` (T62.3): a civil DAY in the
 * declared calendar, resolved to the instant it begins in the reporting
 * timezone. Date-only on purpose — a timestamp is an instant and needs no
 * calendar, so one arriving beside `dateCalendar` is a confusion refused with
 * its own message rather than a value half-interpreted.
 */
function parseCivilBoundary(
  raw: unknown,
  param: string,
  calendar: string,
  context: ListDateContext,
): Date | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string" || !ISO_DATE.test(raw)) {
    throw new BadRequestError({ messageKey: "list.invalid_date", params: { param } });
  }
  const dateOnly = DATE_ONLY.exec(raw);
  if (!dateOnly) {
    throw new BadRequestError({ messageKey: "list.date_calendar_datetime", params: { param } });
  }
  const start = context.civilDayStart(
    { year: Number(dateOnly[1]), month: Number(dateOnly[2]), day: Number(dateOnly[3]) },
    calendar,
  );
  if (!start) {
    throw new BadRequestError({
      messageKey: "list.civil_date_invalid",
      params: { param, calendar },
    });
  }
  return start;
}

/**
 * One `ids` / `notIds` parameter, as the distinct values it names (#558).
 *
 * Duplicates are removed BEFORE the cap is applied, so a caller who pastes the
 * same list twice is not charged twice for it; the denial-of-service bound is
 * the schema's `maxLength` on the raw string, which ajv applies before this
 * runs. See {@link ID_SET_MAX_CHARS}.
 *
 * An empty set is a 400 rather than "no rows". Answering "no rows" would be
 * technically defensible and would hide a client bug forever — the caller
 * intended to name a set, built an empty one, and got a plausible answer back.
 */
export function parseIdSet(raw: unknown, param: string): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const empty = (): never => {
    throw new BadRequestError({ messageKey: "list.id_set_empty", params: { param } });
  };
  // Repeating the parameter (`?ids=a&ids=b`) arrives as an array and is not the
  // declared shape; refusing it here keeps one spelling rather than two.
  if (typeof raw !== "string") empty();
  const values = [
    ...new Set(
      (raw as string)
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value !== ""),
    ),
  ];
  if (values.length === 0) empty();
  if (values.length > ID_SET_MAX) {
    throw new BadRequestError({
      messageKey: "list.id_set_too_large",
      params: { param, max: ID_SET_MAX, given: values.length },
    });
  }
  return values;
}

/**
 * One `createdBy` / `ownerId` parameter, as the actor id it names (#560).
 *
 * Refused rather than ignored when it is not a usable id, for the reason the
 * date boundary is: a filter the caller asked for and did not get is the exact
 * failure this contract exists to remove.
 */
function parseActorId(raw: unknown, param: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "" || value.length > ACTOR_ID_MAX_CHARS) {
    throw new BadRequestError({ messageKey: "list.invalid_actor_id", params: { param } });
  }
  return value;
}

export function defineListContract(def: ListContractDefinition): ListContract {
  const aliases = Object.keys(def.sortable);
  // Thrown at module load, not on an admin's grid — the `defineDashboardWidget`
  // precedent. A contract is developer input, so a malformed one is a boot error.
  if (aliases.length === 0) {
    throw new Error("A list contract must declare at least one sortable alias.");
  }
  const tiebreaker = def.tiebreaker ?? "id";
  const sortValues = aliases.flatMap((a) => [a, `-${a}`]);
  const defaults = typeof def.defaultSort === "string" ? [def.defaultSort] : [...def.defaultSort];
  if (defaults.length === 0) {
    throw new Error("A list contract must declare a defaultSort.");
  }
  for (const value of defaults) {
    if (!sortValues.includes(value)) {
      throw new Error(
        `List contract defaultSort "${value}" is not one of its sortable aliases: ` +
          sortValues.join(", "),
      );
    }
  }
  for (const [alias, column] of Object.entries(def.sortable)) {
    if (!column) throw new Error(`List contract alias "${alias}" maps to an empty column.`);
  }

  const dateProperties: Record<string, unknown> = {};
  if (def.calendarAwareDates && (def.dateRanges?.length ?? 0) > 0) {
    dateProperties["dateCalendar"] = {
      type: "string",
      enum: [...def.calendarAwareDates],
      description:
        "The calendar the date-range values are expressed in. When present, every supplied " +
        "`…From`/`…To` must be a date alone (YYYY-MM-DD), read as a civil day in this calendar " +
        "and bounded in the instance's reporting timezone. Absent, dates are ISO 8601 exactly " +
        "as documented on each parameter — never inferred from any locale.",
    };
  }
  for (const column of def.dateRanges ?? []) {
    const stem = rangeStem(column);
    dateProperties[`${stem}From`] = {
      type: "string",
      description:
        `Only rows whose \`${column}\` is at or after this instant. ` +
        "ISO 8601 date or date-time; a date alone is UTC midnight. Inclusive.",
    };
    dateProperties[`${stem}To`] = {
      type: "string",
      description:
        `Only rows whose \`${column}\` is strictly before this instant. ` +
        "ISO 8601 date or date-time; a date alone is UTC midnight. **Exclusive**, so " +
        `\`${stem}To=2026-08-25\` ends at the close of 24 August. Half-open ranges tile: ` +
        "two adjacent ranges cover everything once and nothing twice.",
    };
  }

  // The id set, on unless the contract opted out. Both parameters name the
  // tiebreaker column in prose, which is not the thing #544's allow-list
  // forbids: a column named in a DESCRIPTION is documentation, and a caller
  // sending `?ids=EUR,USD` needs to know the currency list is keyed by its ISO
  // code rather than by a cuid. What must never be client input is a column
  // NAME reaching `orderBy`, and an id is a bound value.
  const idSetProperties: Record<string, unknown> =
    def.idSet === false
      ? {}
      : {
          ids: {
            type: "string",
            maxLength: ID_SET_MAX_CHARS,
            description:
              `Only rows whose \`${tiebreaker}\` is one of these. Comma-separated, at most ` +
              `${ID_SET_MAX} — more is a 400 naming the limit, never a silent truncation, and an ` +
              "empty set is a 400 too. Narrows what the caller may already see and never widens " +
              "it: an id outside their scope yields no row, not a 403.",
          },
          notIds: {
            type: "string",
            maxLength: ID_SET_MAX_CHARS,
            description:
              `Only rows whose \`${tiebreaker}\` is NOT one of these. Same limits as \`ids\`, and ` +
              "subtractive when both are given — an id named in both yields no row.",
          },
        };

  // Ownership, one property per column the contract declares (#560). A
  // contract naming neither advertises neither, so strict validation refuses
  // the parameter rather than the runtime ignoring it.
  const ownershipProperties: Record<string, unknown> = {};
  if (def.ownership?.createdBy) {
    ownershipProperties.createdBy = {
      type: "string",
      maxLength: ACTOR_ID_MAX_CHARS,
      description:
        "Only rows this actor created. Applied ON TOP of the caller's own scope and never " +
        "instead of it: an id the caller may not see yields an empty page, not a 403. Naming " +
        "anyone but yourself requires the supervisory capability.",
    };
  }
  if (def.ownership?.ownerId) {
    ownershipProperties.ownerId = {
      type: "string",
      maxLength: ACTOR_ID_MAX_CHARS,
      description:
        "Only rows belonging to this actor — ownership, which on some resources is a different " +
        "person from whoever created the row. Same scope and capability rules as `createdBy`.",
    };
  }

  const searchProperties: Record<string, unknown> = def.search?.length
    ? {
        q: {
          type: "string",
          maxLength: SEARCH_MAX_CHARS,
          description:
            `Only rows where one of ${def.search.map((column) => `\`${column}\``).join(", ")} ` +
            "contains this text, in any case. Blank is no filter. Narrows what the caller may " +
            "already see.",
        },
      }
    : {};

  const narrowingProperties: Record<string, unknown> = {};
  for (const [param, column] of Object.entries(def.flags ?? {})) {
    narrowingProperties[param] = {
      type: "boolean",
      description: `Only rows whose \`${column}\` is this. Left out, both.`,
    };
  }
  for (const [param, situation] of Object.entries(def.situations ?? {})) {
    narrowingProperties[param] = {
      type: "string",
      enum: Object.keys(situation.values),
      description: situation.description,
    };
  }

  // A composite default has no single enum value that describes it, so the
  // schema states it in words rather than advertising a `default` that is only
  // part of the truth.
  const composite = defaults.length > 1;
  const queryProperties = {
    sort: {
      type: "string",
      enum: sortValues,
      ...(composite ? {} : { default: defaults[0]! }),
      description:
        "Sort order. Prefix with `-` for descending. Only the values listed here are " +
        "accepted; anything else is a 400." +
        (composite ? ` Defaults to ${defaults.join(", then ")}.` : ""),
    },
    ...idSetProperties,
    ...ownershipProperties,
    ...searchProperties,
    ...narrowingProperties,
    ...dateProperties,
  };

  LIST_CONTRACT_REGISTRY.push({
    model: def.model,
    dateRanges: def.dateRanges ?? [],
    calendarAware: Boolean(def.calendarAwareDates),
  });

  return Object.freeze({
    queryProperties,
    sortValues,
    resolve(query: ListQueryInput, context?: ListDateContext): ResolvedListQuery {
      // The structural half of T62.3's contract: a calendar-qualified request
      // on an endpoint that cannot interpret it is REFUSED — silently reading
      // a Persian date as a Gregorian one is #405 itself, and no per-endpoint
      // diligence is involved in preventing it here.
      const dateCalendar = query.dateCalendar;
      if (dateCalendar !== undefined) {
        if (!def.calendarAwareDates) {
          throw new BadRequestError({
            messageKey: "list.date_calendar_unsupported",
            params: { param: "dateCalendar" },
          });
        }
        if (typeof dateCalendar !== "string" || !def.calendarAwareDates.includes(dateCalendar)) {
          throw new BadRequestError({
            messageKey: "list.date_calendar_unknown",
            params: {
              calendar: typeof dateCalendar === "string" ? dateCalendar : typeof dateCalendar,
              allowed: def.calendarAwareDates.join(", "),
            },
          });
        }
        if (!context) {
          // A programmer error, loudly: the contract advertised the parameter
          // and its service forgot the context. The endpoint's own happy-path
          // test hits this on the first calendar-qualified request.
          throw new Error(
            `List contract${def.model ? ` for ${def.model}` : ""} declares calendarAwareDates ` +
              "but resolve() was given no ListDateContext.",
          );
        }
      }
      const asked = query.sort;
      if (asked !== undefined && !sortValues.includes(asked)) {
        throw new BadRequestError({
          messageKey: "list.invalid_sort",
          params: { sort: String(asked), allowed: sortValues.join(", ") },
        });
      }
      // One alias when the caller asks; the declared default otherwise, which
      // may be several so an existing list keeps the order it already had.
      const applied = asked === undefined ? defaults : [asked];

      const orderBy: Record<string, "asc" | "desc">[] = [];
      let lastDirection: "asc" | "desc" = "asc";
      for (const value of applied) {
        const descending = value.startsWith("-");
        const alias = descending ? value.slice(1) : value;
        lastDirection = descending ? "desc" : "asc";
        orderBy.push({ [def.sortable[alias]!]: lastDirection });
      }
      // Unless the order already ends on the tiebreaker, in which case it is
      // total already and repeating it says nothing.
      const columns = orderBy.flatMap((o) => Object.keys(o));
      if (!columns.includes(tiebreaker)) orderBy.push({ [tiebreaker]: lastDirection });

      const where: Record<string, unknown> = {};
      // Both halves of the id set land under ONE key, so `notIds` subtracts
      // from `ids` rather than the two becoming sibling predicates whose
      // interaction is Prisma's business. An id named in both yields no row,
      // and that is asserted rather than inferred.
      if (def.idSet !== false) {
        const included = parseIdSet(query.ids, "ids");
        const excluded = parseIdSet(query.notIds, "notIds");
        if (included || excluded) {
          where[tiebreaker] = {
            ...(included ? { in: included } : {}),
            ...(excluded ? { notIn: excluded } : {}),
          };
        }
      }
      // Ownership, as its own ANDed clause rather than a top-level key (#560).
      //
      // The distinction is load-bearing, and the top-level version was wrong in
      // a way that read as correct. Every caller spreads this `where` into a
      // larger object beside their own access rule, and `whereForScope` narrows
      // by writing EXACTLY these columns — `{ authorId: actorId }` for an
      // `:own` grant on entries, which is the same key the entry contract's
      // `createdBy` writes. Two spreads writing one key is not a conjunction:
      // the later one wins, silently, and which one that is depends on the
      // order of two lines in a repository that knows nothing about this
      // feature. Under `AND` the two predicates cannot collide, so the filter
      // narrows a scope by construction rather than by luck of composition.
      const owned: Record<string, unknown>[] = [];
      const createdBy = parseActorId(query.createdBy, "createdBy");
      if (createdBy && def.ownership?.createdBy) {
        owned.push({ [def.ownership.createdBy]: createdBy });
      }
      const ownerId = parseActorId(query.ownerId, "ownerId");
      if (ownerId && def.ownership?.ownerId) owned.push({ [def.ownership.ownerId]: ownerId });
      // The search joins them under the same `AND`, for the same reason: a
      // top-level `OR` would be one more key a caller's own `where` may write.
      const text = typeof query.q === "string" ? query.q.trim() : "";
      if (text !== "" && def.search?.length) {
        const contains = escapeLikePattern(text);
        const folded = inAsciiDigits(text);
        owned.push({
          OR: [
            ...def.search.map((column) => ({ [column]: { contains, mode: "insensitive" } })),
            ...(def.searchPhones ?? []).flatMap((column) =>
              phoneSearchDigits(text).map((digits) => ({ [column]: { contains: digits } })),
            ),
            ...(folded === null
              ? []
              : (def.searchNumbers ?? []).map((column) => ({
                  [column]: { contains: escapeLikePattern(folded), mode: "insensitive" },
                }))),
          ],
        });
      }
      // The ids a label filter named (F-230), already resolved by the caller from
      // the label's assignments and the labels the caller may see. A closed set
      // under the same `AND`, so it narrows whatever scope the caller adds and an
      // empty set (an unknown or hidden label) is an empty page, not everything.
      if (Array.isArray(query.labelledIds)) {
        owned.push({ [tiebreaker]: { in: query.labelledIds } });
      }
      for (const [param, column] of Object.entries(def.flags ?? {})) {
        if (typeof query[param] === "boolean") owned.push({ [column]: query[param] });
      }
      for (const [param, situation] of Object.entries(def.situations ?? {})) {
        const word = query[param];
        if (typeof word === "string" && Object.hasOwn(situation.values, word)) {
          owned.push(situation.values[word]!(new Date()));
        }
      }
      if (owned.length > 0) where.AND = owned;

      for (const dateColumn of def.dateRanges ?? []) {
        const stem = rangeStem(dateColumn);
        const from =
          typeof dateCalendar === "string" && context
            ? parseCivilBoundary(query[`${stem}From`], `${stem}From`, dateCalendar, context)
            : parseBoundary(query[`${stem}From`], `${stem}From`);
        const to =
          typeof dateCalendar === "string" && context
            ? parseCivilBoundary(query[`${stem}To`], `${stem}To`, dateCalendar, context)
            : parseBoundary(query[`${stem}To`], `${stem}To`);
        if (!from && !to) continue;
        where[dateColumn] = {
          ...(from ? { gte: from } : {}),
          ...(to ? { lt: to } : {}),
        };
      }

      return { where, orderBy, page: resolvePage(query) };
    },
  });
}

/**
 * Where a row with a window stands (#222): off, not begun, over, or in force.
 * The end is exclusive, and an open side never ends the window.
 */
export function windowSituations(from: string, to: string, active = "isActive") {
  const notOver = (now: Date) => ({ OR: [{ [to]: null }, { [to]: { gt: now } }] });
  return {
    running: (now: Date) => ({
      [active]: true,
      AND: [{ OR: [{ [from]: null }, { [from]: { lte: now } }] }, notOver(now)],
    }),
    scheduled: (now: Date) => ({ [active]: true, [from]: { gt: now }, ...notOver(now) }),
    ended: (now: Date) => ({ [active]: true, [to]: { lte: now } }),
    off: () => ({ [active]: false }),
  };
}

/**
 * The contract every paginated list gets unless it earns a richer one (#544
 * T544.4).
 *
 * Most admin lists order by one column — `createdAt`, newest first — and the
 * honest filter for them is "bound me a date range". Inventing five sort
 * aliases each for forty resources nobody asked to sort that way would be
 * invention, not design; where a resource genuinely has dimensions worth
 * naming, it declares its own contract instead (orders sort by total, coupons
 * by code and expiry, media by name and size).
 *
 * What this guarantees for the tail: a documented sort in both directions, a
 * date range that is validated rather than silently dropped, a stable order
 * across page boundaries, and one predicate for the rows and the count. That is
 * a strict improvement on a list that could not be sorted at all.
 */
export const defaultListContract = defineListContract({
  sortable: { createdAt: "createdAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/** The same, for a list whose historical order is OLDEST first. */
export const defaultAscendingListContract = defineListContract({
  sortable: { createdAt: "createdAt" },
  defaultSort: "createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});
