import type { FastifyBaseLogger } from "fastify";
import { composedEntries } from "../../modules/composed.js";
import { permissionGranted } from "../authz/catalog.js";
import type { ExportColumn, ExportRow } from "../export/types.js";

/**
 * What a module says about a person beside their account (#222): how many
 * orders, what is in their wallet.
 *
 * The kernel owns the person and knows no order, so a unit that does contributes
 * a summary (`personSummaries`), and the users list and a user's page answer
 * each under its key, in `summaries`.
 *
 * 🔒 A summary names the permission of the page its figures come from. Whoever
 * does not hold it is not shown the summary: reading accounts is not reading
 * orders. It is asked in the acting organisation, and narrows by it wherever
 * its rows carry one.
 */
export interface PersonSummaryContext {
  /** The organisation the operator is acting in. */
  readonly organizationId: string;
}

/** Counts and money, one amount per currency. Nothing that names anybody else. */
export type PersonFacts = Readonly<Record<string, unknown>>;

export interface PersonSummary {
  /** `<unit>.<name>`, for the unit that contributes it: the name it is answered under. */
  readonly key: string;
  /** The permission of the page these figures come from. */
  readonly permission: string;
  /**
   * The figures are the person's in every organisation at once (a wallet is the
   * instance's money), so an organisation's own page of its people leaves them out.
   */
  readonly instanceWide?: true;
  /**
   * The short form for a page of people, in one read for them all. A person
   * left out has none. Leave the whole of it out where a row needs nothing.
   */
  readonly forList?: (
    userIds: readonly string[],
    context: PersonSummaryContext,
  ) => Promise<ReadonlyMap<string, PersonFacts>>;
  /**
   * Which facts of the short form are columns of the exported people (#296),
   * each behind this summary's permission. Every one is a plain value. A fact
   * left out is on the page and not in the file.
   */
  readonly listColumns?: readonly {
    readonly fact: string;
    readonly label: string;
    readonly labelKey: string;
    readonly type: "integer" | "text";
  }[];
  /** The full form, for one person's page. */
  readonly forPerson: (userId: string, context: PersonSummaryContext) => Promise<PersonFacts>;
}

const KEY = /^[a-z][a-z0-9_]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9_]*$/;

export function assertPersonSummary(summary: PersonSummary): void {
  const name = `Person summary "${String(summary?.key)}"`;
  if (typeof summary?.key !== "string" || !KEY.test(summary.key)) {
    throw new Error(`${name}: its key is \`<unit>.<name>\`, lower case, as commerce.orders.`);
  }
  if (typeof summary.permission !== "string" || summary.permission.trim() === "") {
    throw new Error(`${name}: \`permission\` is that of the page its figures come from.`);
  }
  if (typeof summary.forPerson !== "function") {
    throw new Error(`${name}: \`forPerson\` answers it for one person.`);
  }
  if (summary.listColumns && (!summary.forList || summary.instanceWide)) {
    throw new Error(
      `${name}: \`listColumns\` are facts of \`forList\`, about one organisation's people.`,
    );
  }
}

/** A summary, for a unit's `personSummaries`. */
export function definePersonSummary(summary: PersonSummary): PersonSummary {
  assertPersonSummary(summary);
  return Object.freeze({ ...summary });
}

export interface SummaryReader extends PersonSummaryContext {
  readonly grants: Iterable<string>;
  /** Only what is said of the acting organisation: `/admin/people`. */
  readonly organisationOnly?: true;
  readonly logger?: FastifyBaseLogger;
}

export type PersonSummaries = Record<string, PersonFacts>;

function readable(reader: SummaryReader): PersonSummary[] {
  const grants = [...reader.grants];
  return composedEntries<PersonSummary>("personSummaries", []).filter(
    (summary) =>
      permissionGranted(grants, summary.permission) &&
      !(reader.organisationOnly && summary.instanceWide),
  );
}

/** One that fails is left out and logged: a module's figure never costs the kernel's page. */
async function orNothing<T>(
  key: string,
  read: Promise<T>,
  logger?: FastifyBaseLogger,
): Promise<T | undefined> {
  try {
    return await read;
  } catch (err) {
    logger?.error({ err, summary: key }, "person summary failed; it is left out");
    return undefined;
  }
}

/** The short summaries of a page of people, by person. */
export async function summariesForList(
  userIds: readonly string[],
  reader: SummaryReader,
): Promise<Map<string, PersonSummaries>> {
  const out = new Map<string, PersonSummaries>(userIds.map((id) => [id, {}]));
  if (userIds.length === 0) return out;
  const { organizationId } = reader;
  await Promise.all(
    readable(reader).map(async ({ key, forList }) => {
      if (!forList) return;
      const facts = await orNothing(key, forList(userIds, { organizationId }), reader.logger);
      for (const [id, fact] of facts ?? []) {
        const summaries = out.get(id);
        if (summaries) summaries[key] = fact;
      }
    }),
  );
  return out;
}

/** Everything the modules say about one person. */
export async function summariesForPerson(
  userId: string,
  reader: SummaryReader,
): Promise<PersonSummaries> {
  const { organizationId } = reader;
  const read = await Promise.all(
    readable(reader).map(
      async ({ key, forPerson }) =>
        [key, await orNothing(key, forPerson(userId, { organizationId }), reader.logger)] as const,
    ),
  );
  return Object.fromEntries(read.filter((entry) => entry[1] !== undefined)) as PersonSummaries;
}

const columnKey = (summary: PersonSummary, fact: string) => `${summary.key}:${fact}`;
const exported = () =>
  composedEntries<PersonSummary>("personSummaries", []).filter((summary) => summary.listColumns);

/** The columns the units' short summaries add to the exported people. */
export function listFactColumns(): ExportColumn[] {
  return exported().flatMap((summary) =>
    summary.listColumns!.map(({ fact, label, labelKey, type }) => ({
      key: columnKey(summary, fact),
      label,
      labelKey,
      type,
      computed: `\`${fact}\` of the summary ${summary.key}, in this organisation`,
      permission: summary.permission,
    })),
  );
}

/**
 * Those columns' values for these people, read only for the ones being written.
 * One that fails is NOT left out, as it is on a page: a file with a figure
 * missing would look whole, so the export fails.
 */
export async function listFactsOf(
  userIds: readonly string[],
  columns: readonly string[],
  context: PersonSummaryContext,
): Promise<Map<string, ExportRow>> {
  const out = new Map<string, ExportRow>(userIds.map((id) => [id, {}]));
  if (userIds.length === 0) return out;
  await Promise.all(
    exported().map(async (summary) => {
      const wanted = summary.listColumns!.filter(({ fact }) =>
        columns.includes(columnKey(summary, fact)),
      );
      if (wanted.length === 0) return;
      const facts = await summary.forList!(userIds, context);
      for (const [id, row] of out) {
        for (const { fact } of wanted) {
          row[columnKey(summary, fact)] = (facts.get(id)?.[fact] ?? "") as string | number;
        }
      }
    }),
  );
  return out;
}
