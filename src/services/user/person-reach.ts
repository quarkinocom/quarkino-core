import type { Prisma } from "../../generated/prisma/client.js";
import { composedEntries } from "../../modules/composed.js";
import { findPersonIn } from "../../repositories/user/person-reach.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { speaksForTheInstance, type OrgReach } from "../authz/org-reach.js";

/**
 * Whose people an operator sees.
 *
 * An account is the person's and carries no organisation (`scoped-tables.ts`).
 * So for an operator acting in one organisation, who may be seen is decided by
 * what the person has DONE there: an order, a message, a form. Whoever speaks
 * for the instance sees everybody, and an instance of one organisation is
 * always spoken for (`docs/decisions/`, the customer-reach record).
 *
 * The kernel knows no order and no ticket. A unit whose records tie a person to
 * an organisation declares it in `personRelations`.
 *
 * ## 🔴 An operator must not be able to make the relation
 *
 * A relation opens a person's page. If a draft written "on behalf of" anybody
 * counted, whoever may write one could open every account of the instance. So a
 * relation is something the PERSON did, signed in as themselves: an order they
 * placed or paid, a message they wrote. A draft, a ticket opened in their name,
 * a payment recorded by hand and an address somebody typed are not.
 */
export interface PersonRelation {
  /** `<unit>.<name>`, for the unit that contributes it. */
  readonly key: string;
  /** What the person did, in one clause: "placed an order while signed in". */
  readonly because: string;
  /** The people tied to this organisation, as a condition on the account. */
  readonly where: (organizationId: string) => Prisma.UserWhereInput;
  /**
   * The contact details this unit's own records of that organisation hold, for
   * these people. An operator of one organisation is shown these and never the
   * account's own.
   */
  readonly contacts?: (
    userIds: readonly string[],
    organizationId: string,
  ) => Promise<ReadonlyMap<string, PersonContact>>;
  /** The people whose records of that organisation hold this term as a contact detail. */
  readonly matching?: (term: string, organizationId: string) => Prisma.UserWhereInput;
}

export interface PersonContact {
  readonly email?: string | null;
  readonly phone?: string | null;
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
  if (typeof relation.where !== "function") {
    throw new Error(`${name}: \`where\` answers the people it ties to an organisation.`);
  }
}

/** A relation, for a unit's `personRelations`. */
export function definePersonRelation(relation: PersonRelation): PersonRelation {
  assertPersonRelation(relation);
  return Object.freeze({ ...relation });
}

const relations = () => composedEntries<PersonRelation>("personRelations", []);

/**
 * The accounts this reach may see, as a condition to AND into a read of them:
 * none at all for whoever speaks for the instance, so their query is what it
 * always was.
 */
export function peopleInReach(reach: OrgReach): Prisma.UserWhereInput {
  if (speaksForTheInstance(reach)) return {};
  return { OR: relations().map((relation) => relation.where(reach.organizationId)) };
}

/**
 * 404 for a person outside the reach, with the key of one that does not exist:
 * which of the two it was is not the caller's to learn.
 */
export async function assertPersonInReach(userId: string, reach: OrgReach): Promise<void> {
  if (speaksForTheInstance(reach)) return;
  if (!(await findPersonIn(userId, peopleInReach(reach)))) {
    throw new NotFoundError({ messageKey: "user.not_found" });
  }
}

/** The people one organisation's records name by this contact detail. */
export function peopleMatchingContact(
  term: string,
  organizationId: string,
): Prisma.UserWhereInput[] {
  return relations().flatMap(({ matching }) => (matching ? [matching(term, organizationId)] : []));
}

/**
 * What one organisation's own records say of how to reach these people. The
 * units are asked in the order they are composed, and the first that holds a
 * detail answers it.
 */
export async function contactsHeldBy(
  organizationId: string,
  userIds: readonly string[],
): Promise<Map<string, { email: string | null; phone: string | null }>> {
  const asked = relations().flatMap(({ contacts }) => (contacts ? [contacts] : []));
  const held = await Promise.all(
    userIds.length > 0 ? asked.map((contacts) => contacts(userIds, organizationId)) : [],
  );
  return new Map(
    userIds.map((id) => {
      const found = held.map((map) => map.get(id));
      return [
        id,
        {
          email: found.find((contact) => contact?.email)?.email ?? null,
          phone: found.find((contact) => contact?.phone)?.phone ?? null,
        },
      ];
    }),
  );
}
