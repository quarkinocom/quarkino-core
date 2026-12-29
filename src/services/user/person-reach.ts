import type { Prisma } from "../../generated/prisma/client.js";
import { composedEntries } from "../../modules/composed.js";
import {
  countTiedPeople,
  isPersonTied,
  listTiedPeople,
  nextTiedPeople,
  readTies,
  type PeopleSort,
  type PersonRow,
} from "../../repositories/user/person-reach.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { completePhoneNumber, phoneSearchDigits } from "../../utils/phone.js";
import { otpPolicy } from "../settings/auth-settings.js";
import { speaksForTheInstance, type OrgReach } from "../authz/org-reach.js";

/**
 * Whose people an operator sees.
 *
 * An account is the person's and carries no organisation (`scoped-tables.ts`).
 * So for an operator acting in one organisation, who may be seen is decided by
 * what the person has DONE there: an order, a message, a form. The accounts
 * themselves (`/admin/users`) are the instance's.
 *
 * The kernel knows no order and no ticket. A unit whose records tie a person to
 * an organisation declares them in `personRelations`, and that one SELECT
 * answers everything: who is seen, since when, by which contact details, and
 * what a search finds.
 *
 * ## 🔴 An operator must not be able to make the relation
 *
 * A relation opens a person's page. If a draft written "on behalf of" anybody
 * counted, whoever may write one could open every account of the instance. So a
 * record `ties` only where the PERSON acted, signed in as themselves: an order
 * they placed or paid, a message they wrote. A draft, a ticket opened in their
 * name, a payment recorded by hand and an address somebody typed do not.
 */
export interface PersonRelation {
  /** `<unit>.<name>`, for the unit that contributes it: the name it is answered under. */
  readonly key: string;
  /** What the person did, in one clause: "placed an order while signed in". */
  readonly because: string;
  /**
   * This unit's records of accounts in one organisation: a SELECT of
   * `user_id text`, `first_at timestamp`, `last_at timestamp`,
   * `ties boolean` (whether the person made it themselves), and `email text`
   * and `phone text`, the contact details the record holds, or null.
   */
  readonly records: (organizationId: string) => Prisma.Sql;
}

const KEY = /^[a-z][a-z0-9_]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9_]*$/;

export function assertPersonRelation(relation: PersonRelation): void {
  const name = `Person relation "${String(relation?.key)}"`;
  if (typeof relation?.key !== "string" || !KEY.test(relation.key)) {
    throw new Error(`${name}: its key is \`<unit>.<name>\`, lower case, as commerce.orders.`);
  }
  if (typeof relation.because !== "string" || relation.because.trim() === "") {
    throw new Error(`${name}: \`because\` says what the person did themselves.`);
  }
  if (typeof relation.records !== "function") {
    throw new Error(`${name}: \`records\` answers its rows of people in an organisation.`);
  }
}

/** A relation, for a unit's `personRelations`. */
export function definePersonRelation(relation: PersonRelation): PersonRelation {
  assertPersonRelation(relation);
  return Object.freeze({ ...relation });
}

const recordsIn = (organizationId: string) =>
  composedEntries<PersonRelation>("personRelations", []).map(({ key, records }) => ({
    key,
    records: records(organizationId),
  }));

/** Whether this person has done something in the organisation. */
export const isPersonOf = (userId: string, organizationId: string): Promise<boolean> =>
  isPersonTied(userId, recordsIn(organizationId));

/** Whether the reader may name this account in something they write: any, or their organisation's own people. */
export async function mayNamePerson(userId: string, reach: OrgReach): Promise<boolean> {
  if (speaksForTheInstance(reach)) return (await findUserById(userId)) !== null;
  return isPersonOf(userId, reach.organizationId);
}

/**
 * 404 for a person outside the reach, with the key of one that does not exist:
 * which of the two it was is not the caller's to learn. Whoever speaks for the
 * instance is not asked, and the route answers as it always did.
 */
export async function assertPersonInReach(userId: string, reach: OrgReach): Promise<void> {
  if (speaksForTheInstance(reach)) return;
  if (!(await isPersonOf(userId, reach.organizationId))) {
    throw new NotFoundError({ messageKey: "user.not_found" });
  }
}

/** What a search looks for: the words, and a number's digits however it was typed. */
const searchFor = async (q: string | undefined) =>
  q ? { q, phoneDigits: phoneSearchDigits(q, (await otpPolicy()).defaultCallingCode) } : {};

/** The organisation's people, a page of them, whoever asks. */
export const peopleOf = async (
  organizationId: string,
  query: { q?: string; sort?: PeopleSort; skip?: number; take: number },
): Promise<{ rows: PersonRow[]; total: number }> =>
  listTiedPeople(recordsIn(organizationId), {
    sort: "name",
    skip: 0,
    ...query,
    ...(await searchFor(query.q)),
  });

/** How many people the list has for this search. */
export const countPeopleOf = async (
  organizationId: string,
  { q }: { q?: string },
): Promise<number> => countTiedPeople(recordsIn(organizationId), await searchFor(q));

/** The same people in the order of their ids, the next of them after one: an export's walk. */
export const peopleOfById = async (
  organizationId: string,
  { q, after, take }: { q?: string; after: string | null; take: number },
): Promise<PersonRow[]> =>
  nextTiedPeople(recordsIn(organizationId), { ...(await searchFor(q)), after, take });

/** One of the organisation's people, or null. */
export async function personOf(userId: string, organizationId: string): Promise<PersonRow | null> {
  const { rows } = await listTiedPeople(recordsIn(organizationId), {
    id: userId,
    sort: "name",
    skip: 0,
    take: 1,
  });
  return rows[0] ?? null;
}

/** The email and the phone the organisation's own records hold for this person, the newest of each. */
export async function contactHeldBy(
  organizationId: string,
  userId: string,
): Promise<{ email: string | null; phone: string | null }> {
  const held = (await readTies([userId], recordsIn(organizationId))).get(userId);
  // A delivery address's number may be written any way; only a complete one is a contact.
  return {
    email: held?.email ?? null,
    phone: held?.phone ? completePhoneNumber(held.phone, null) : null,
  };
}

/**
 * The address to show beside each of these people, to this reader: the
 * account's own for whoever speaks for the instance, and the newest one the
 * acting organisation's records hold for anyone else. Every list that names a
 * person by an address asks here, whatever it is a list of.
 */
export async function emailsShownTo(
  reach: OrgReach,
  accounts: readonly { id: string; email: string | null }[],
): Promise<ReadonlyMap<string, string | null>> {
  const shown = await contactsShownTo(
    reach,
    accounts.map((account) => ({ ...account, phone: null, firstName: null, lastName: null })),
  );
  return new Map([...shown].map(([id, { email }]) => [id, email]));
}

/** Who a person is to a reader: a name, an email address and a number, each where there is one. */
export interface ShownContact {
  name: string | null;
  email: string | null;
  phone: string | null;
}

/** A first and a last name as one, or null where there is neither. */
export const wholeName = (
  person: { firstName?: string | null; lastName?: string | null } | null | undefined,
): string | null => [person?.firstName, person?.lastName].filter(Boolean).join(" ").trim() || null;

/**
 * The same with a name and a number (#349). The account's name is shown to an
 * organisation only for its own people, as their list does (`peopleOf`).
 */
export async function contactsShownTo(
  reach: OrgReach,
  accounts: readonly {
    id: string;
    email: string | null;
    phone: string | null;
    firstName: string | null;
    lastName: string | null;
  }[],
): Promise<ReadonlyMap<string, ShownContact>> {
  const named = new Map(accounts.map((account) => [account.id, wholeName(account)]));
  if (speaksForTheInstance(reach)) {
    return new Map(
      accounts.map(({ id, email, phone }) => [id, { name: named.get(id) ?? null, email, phone }]),
    );
  }
  const held = await readTies([...named.keys()], recordsIn(reach.organizationId));
  return new Map(
    [...named].map(([id, name]) => {
      const record = held.get(id);
      return [
        id,
        {
          name: record && record.relations.length > 0 ? name : null,
          email: record?.email ?? null,
          phone: record?.phone ? completePhoneNumber(record.phone, null) : null,
        },
      ];
    }),
  );
}

const MATCHES_AT_MOST = 200;

/** The organisation's people whose contact details in its records, or name, hold this. */
export async function peopleWithContact(organizationId: string, term: string): Promise<string[]> {
  const { rows } = await peopleOf(organizationId, { q: term, take: MATCHES_AT_MOST });
  return rows.map((row) => row.id);
}
