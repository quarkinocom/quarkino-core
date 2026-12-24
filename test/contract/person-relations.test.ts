import { describe, expect, it } from "vitest";
import { composeUnits } from "../../src/modules/composition.js";
import { runInComposition } from "../../src/modules/composed.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import {
  definePersonRelation,
  isPersonOf,
  personOf,
  type PersonRelation,
} from "../../src/services/user/person-reach.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * The `personRelations` slot's contract (#222). What the first-party relations
 * answer, and that no operator can make one, is
 * `test/integration/person-reach.test.ts`.
 */

/** Rows of a probe: whoever's first name is the organisation's id. */
const visits = (organizationId: string, ties: boolean, email: string | null = null) => Prisma.sql`
  SELECT id AS user_id, created_at AS first_at, created_at AS last_at, ${ties}::boolean AS ties,
    ${email}::text AS email, NULL::text AS phone
  FROM users WHERE first_name = ${organizationId}`;
const relation = (changes: Partial<PersonRelation> = {}): PersonRelation => ({
  key: "probe_person.visits",
  because: "visited while signed in",
  records: (organizationId) => visits(organizationId, true),
  ...changes,
});
const composing = (...relations: PersonRelation[]) =>
  composeUnits(
    selectModules([
      ...MODULES.modules,
      defineModule({
        id: "probe_person",
        label: "Person probe",
        description: "What ties a person to an organisation.",
        contributes: { personRelations: relations },
      }),
    ]).units,
  );

describe("personRelations (#222)", () => {
  it("refuses a definition that says no key, no reason or no records", () => {
    expect(() => definePersonRelation(relation({ key: "visits" }))).toThrow(/its key is/);
    expect(() => definePersonRelation(relation({ because: " " }))).toThrow(/because/);
    expect(() => definePersonRelation(relation({ records: undefined as never }))).toThrow(
      /records/,
    );
  });

  it("refuses a key of another unit's", () => {
    expect(() => composing(relation({ key: "commerce.visits" }))).toThrow(/person relation/);
  });

  it("🔒 ties a person to its own organisation, and only by a record that says the person made it", async () => {
    await resetDatabase();
    const { id } = await prisma.user.create({ data: { email: "p@x.test", firstName: "org_a" } });
    const tied = (organizationId: string, ...relations: PersonRelation[]) =>
      runInComposition(composing(...relations), () => isPersonOf(id, organizationId));
    expect(await tied("org_a", relation())).toBe(true);
    expect(await tied("org_b", relation())).toBe(false);
    expect(await tied("org_a", relation({ records: (org) => visits(org, false) }))).toBe(false);
  });

  it("a record that ties nobody still lends its contact details to somebody tied", async () => {
    await resetDatabase();
    const { id } = await prisma.user.create({ data: { email: "p@x.test", firstName: "org_a" } });
    const typed = relation({
      key: "probe_person.typed",
      records: (org) => visits(org, false, "typed@x.test"),
    });
    const read = (...relations: PersonRelation[]) =>
      runInComposition(composing(...relations), () => personOf(id, "org_a"));
    expect(await read(typed)).toBeNull();
    expect(await read(relation(), typed)).toMatchObject({
      email: "typed@x.test",
      relations: [{ key: "probe_person.visits" }],
    });
  });
});
