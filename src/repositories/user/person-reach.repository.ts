import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";

/** Which organisation's operator enters an account, for `PersonIntroduction`. */
export interface Introduction {
  organizationId: string;
  introducedById: string;
}

/**
 * One unit's records of people in one organisation, as a SELECT of
 * `user_id`, `first_at`, `last_at`, `ties`, `email`, `phone`
 * (`services/user/person-reach.ts` says what each means).
 */
export interface PersonRecords {
  readonly key: string;
  readonly records: Prisma.Sql;
}

export interface PersonRow {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  firstAt: Date;
  lastAt: Date;
  relations: { key: string; firstAt: Date; lastAt: Date }[];
}

export type PeopleSort = "name" | "-name" | "lastRelationAt" | "-lastRelationAt";

const ORDER: Readonly<Record<PeopleSort, Prisma.Sql>> = {
  name: Prisma.sql`lower(u.last_name) ASC NULLS LAST, lower(u.first_name) ASC NULLS LAST, u.id ASC`,
  "-name": Prisma.sql`lower(u.last_name) DESC NULLS LAST, lower(u.first_name) DESC NULLS LAST, u.id DESC`,
  lastRelationAt: Prisma.sql`p.last_at ASC, u.id ASC`,
  "-lastRelationAt": Prisma.sql`p.last_at DESC, u.id DESC`,
};

const everyRecord = (sources: readonly PersonRecords[]) =>
  Prisma.join(
    sources.map(
      ({ key, records }) =>
        Prisma.sql`SELECT ${key}::text AS key, r.user_id, r.first_at, r.last_at, r.ties, r.email, r.phone FROM (${records}) r`,
    ),
    " UNION ALL ",
  );

/** What a `LIKE` reads as a pattern, taken as the characters themselves. */
const containing = (term: string) => `%${term.replace(/[\\%_]/g, "\\$&")}%`;

/** Whether one of these records ties this live account to the organisation. */
export async function isPersonTied(
  userId: string,
  sources: readonly PersonRecords[],
): Promise<boolean> {
  if (sources.length === 0) return false;
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT 1 FROM (${everyRecord(sources)}) a
    JOIN users u ON u.id = a.user_id AND u.deleted_at IS NULL
    WHERE a.user_id = ${userId} AND a.ties LIMIT 1`;
  return rows.length > 0;
}

interface PeopleSearch {
  q?: string;
  phoneDigits?: readonly string[];
  id?: string;
  /** Only the people whose id comes after this one. */
  after?: string | null;
}

/**
 * The people these records tie to the organisation: a `WITH` and the `FROM` over it.
 *
 * A search matches the name and the contact details of ANY record here, one
 * that ties nobody included: the organisation holds it already. The account's
 * own are not read, so a search cannot confirm them. `phoneDigits` are looked for
 * among a record's digits alone: a delivery address keeps its number as typed.
 */
function tiedPeople(sources: readonly PersonRecords[], query: PeopleSearch) {
  const like = query.q ? containing(query.q) : null;
  const search = like
    ? Prisma.sql`AND (u.first_name ILIKE ${like} OR u.last_name ILIKE ${like}
        OR concat_ws(' ', u.first_name, u.last_name) ILIKE ${like} OR p.contact_hit)`
    : Prisma.empty;
  const byDigits = (query.phoneDigits ?? []).map(
    (digits) =>
      Prisma.sql` OR regexp_replace(a.phone, '[^0-9]', '', 'g') LIKE ${containing(digits)}`,
  );
  const hit = like
    ? Prisma.sql`bool_or(a.email ILIKE ${like} OR a.phone ILIKE ${like}${byDigits.length > 0 ? Prisma.join(byDigits, "") : Prisma.empty})`
    : Prisma.sql`false`;
  const one = query.id === undefined ? Prisma.empty : Prisma.sql`AND a.user_id = ${query.id}`;
  const later = query.after ? Prisma.sql`AND a.user_id > ${query.after}` : Prisma.empty;
  const matched = Prisma.sql`
    WITH people AS (
      SELECT a.user_id,
             max(a.last_at) FILTER (WHERE a.ties) AS last_at,
             min(a.first_at) FILTER (WHERE a.ties) AS first_at,
             ${hit} AS contact_hit
      FROM (${everyRecord(sources)}) a WHERE true ${one} ${later}
      GROUP BY a.user_id HAVING bool_or(a.ties)
    )`;
  const from = Prisma.sql`
    FROM people p JOIN users u ON u.id = p.user_id AND u.deleted_at IS NULL WHERE true ${search}`;
  return { matched, from };
}

const PERSON = Prisma.sql`u.id, u.first_name AS "firstName", u.last_name AS "lastName",
  p.first_at AS "firstAt", p.last_at AS "lastAt"`;
type NamedRow = Pick<PersonRow, "id" | "firstName" | "lastName" | "firstAt" | "lastAt">;

async function withTies(
  page: readonly NamedRow[],
  sources: readonly PersonRecords[],
): Promise<PersonRow[]> {
  const details = await readTies(
    page.map((row) => row.id),
    sources,
  );
  return page.map((row) => ({ ...row, ...details.get(row.id)! }));
}

/** How many people these records tie to the organisation. */
export async function countTiedPeople(
  sources: readonly PersonRecords[],
  query: PeopleSearch,
): Promise<number> {
  if (sources.length === 0) return 0;
  const { matched, from } = tiedPeople(sources, query);
  const counted = await prisma.$queryRaw<
    { total: number }[]
  >`${matched} SELECT count(*)::int AS total ${from}`;
  return counted[0]?.total ?? 0;
}

/** A page of them, in the order asked for, with how many there are. */
export async function listTiedPeople(
  sources: readonly PersonRecords[],
  query: PeopleSearch & { sort: PeopleSort; skip: number; take: number },
): Promise<{ rows: PersonRow[]; total: number }> {
  if (sources.length === 0) return { rows: [], total: 0 };
  const { matched, from } = tiedPeople(sources, query);
  const [page, total] = await Promise.all([
    prisma.$queryRaw<NamedRow[]>`${matched} SELECT ${PERSON}
      ${from} ORDER BY ${ORDER[query.sort]} LIMIT ${query.take} OFFSET ${query.skip}`,
    countTiedPeople(sources, query),
  ]);
  return { rows: await withTies(page, sources), total };
}

/** The next of them by id, for a walk over everybody (an export). */
export async function nextTiedPeople(
  sources: readonly PersonRecords[],
  query: PeopleSearch & { take: number },
): Promise<PersonRow[]> {
  if (sources.length === 0) return [];
  const { matched, from } = tiedPeople(sources, query);
  const page = await prisma.$queryRaw<NamedRow[]>`${matched} SELECT ${PERSON}
    ${from} ORDER BY u.id ASC LIMIT ${query.take}`;
  return withTies(page, sources);
}

type Ties = Pick<PersonRow, "email" | "phone" | "relations">;

/** How each of these people is tied, and the newest contact details the records hold. */
export async function readTies(
  userIds: readonly string[],
  sources: readonly PersonRecords[],
): Promise<Map<string, Ties>> {
  const out = new Map<string, Ties>(
    userIds.map((id) => [id, { email: null, phone: null, relations: [] }]),
  );
  if (userIds.length === 0 || sources.length === 0) return out;
  const rows = await prisma.$queryRaw<
    {
      userId: string;
      key: string;
      firstAt: Date | null;
      lastAt: Date | null;
      email: string | null;
      emailAt: Date | null;
      phone: string | null;
      phoneAt: Date | null;
    }[]
  >`
    SELECT a.user_id AS "userId", a.key,
      min(a.first_at) FILTER (WHERE a.ties) AS "firstAt",
      max(a.last_at) FILTER (WHERE a.ties) AS "lastAt",
      (array_agg(a.email ORDER BY a.last_at DESC) FILTER (WHERE a.email <> ''))[1] AS email,
      max(a.last_at) FILTER (WHERE a.email <> '') AS "emailAt",
      (array_agg(a.phone ORDER BY a.last_at DESC) FILTER (WHERE a.phone <> ''))[1] AS phone,
      max(a.last_at) FILTER (WHERE a.phone <> '') AS "phoneAt"
    FROM (${everyRecord(sources)}) a
    WHERE a.user_id IN (${Prisma.join([...userIds])})
    GROUP BY a.user_id, a.key ORDER BY a.key`;
  const newest = new Map<string, { email: number; phone: number }>();
  for (const row of rows) {
    const person = out.get(row.userId)!;
    const at = newest.get(row.userId) ?? { email: -Infinity, phone: -Infinity };
    if (row.email && row.emailAt!.getTime() > at.email) {
      person.email = row.email;
      at.email = row.emailAt!.getTime();
    }
    if (row.phone && row.phoneAt!.getTime() > at.phone) {
      person.phone = row.phone;
      at.phone = row.phoneAt!.getTime();
    }
    newest.set(row.userId, at);
    if (row.firstAt && row.lastAt) {
      person.relations.push({ key: row.key, firstAt: row.firstAt, lastAt: row.lastAt });
    }
  }
  return out;
}
