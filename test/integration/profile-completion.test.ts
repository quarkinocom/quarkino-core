import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Profile completeness, from the registry (M58 T58.6, #174).
 *
 * ## What was wrong with the four booleans
 *
 * `firstName`, `lastName`, `email` and **whether the user has a case**. Two
 * defects, and the second is the interesting one:
 *
 *   - a white-label instance defining its own profile fields was not measured
 *     at all, so the number said the same thing on every instance;
 *   - and "has a case" capped a complete profile at 75%. A person who had
 *     answered every question they were asked could only reach 100 by starting
 *     a legal matter, which is a nudge disguised as a measurement.
 *
 * ## AC 3 and AC 4 are one line, not two rules
 *
 * Both say the same thing about the denominator: a field the person cannot
 * fill, or may not see, must not count against them — otherwise the percentage
 * is an oracle for a field's existence and its emptiness. On this surface both
 * reduce to "was this person asked", which `effectiveProfileFields` already
 * answers by role and surface, before anything is counted.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { computeProfileCompletion, ACCOUNT_COMPONENTS } =
  await import("../../src/services/user/profile-fields/completion.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

let sequence = 0;
async function makeUser(over: Record<string, unknown> = {}) {
  sequence += 1;
  return prisma.user.create({
    data: {
      email: `completion-${sequence}-${Date.now()}@example.test`,
      role: "CUSTOMER",
      firstName: "Ada",
      lastName: "Lovelace",
      ...over,
    },
  });
}

describe("how complete a profile is (T58.6)", () => {
  it("AC 6 — a complete account with no profile fields is 100, not 75", async () => {
    // The old shape's defect, asserted directly: nothing about a legal matter
    // belongs in a measurement of a profile.
    const user = await makeUser();
    expect(await prisma.case.count({ where: { userId: user.id } })).toBe(0);

    expect((await computeProfileCompletion(user.id)).percent).toBe(100);
    expect([...ACCOUNT_COMPONENTS], "the account basics are a NAMED component").toEqual([
      "firstName",
      "lastName",
      "email",
    ]);
  });

  it("🔴 AC 1 — an instance's own required field is measured, with no code change", async () => {
    await prisma.profileFieldDefinition.create({
      data: { key: "tax_id", type: "text", label: "Tax ID", isRequired: true },
    });
    const user = await makeUser();

    // Three account components answered, one registry field not: 3 of 4.
    expect((await computeProfileCompletion(user.id)).percent).toBe(75);

    await prisma.user.update({
      where: { id: user.id },
      data: { metadata: { tax_id: "IT01234567890" } },
    });
    expect((await computeProfileCompletion(user.id)).percent).toBe(100);
  });

  it("an OPTIONAL field left blank is still a complete profile", async () => {
    // Otherwise the number goes down the day an instance adds a question
    // nobody has to answer, which would teach everyone to ignore it.
    await prisma.profileFieldDefinition.create({
      data: { key: "nickname", type: "text", label: "Nickname", isRequired: false },
    });
    const user = await makeUser();

    expect((await computeProfileCompletion(user.id)).percent).toBe(100);
  });

  it("🔒 AC 3 / AC 4 — a field this person was not asked does not count against them", async () => {
    // The two subtle ACs, and they are one line: presence is resolved BEFORE
    // anything is counted. A percentage that moved with a field the person
    // cannot see would report the field's existence and its emptiness.
    // A role nobody in this test holds. The field is asked of an accountant and
    // this person is a customer.
    const accountantRole = await prisma.role.create({
      data: { key: `accountant_${Date.now()}`, name: "Accountant", level: 30 },
    });
    await prisma.profileFieldDefinition.create({
      data: {
        key: "vat_number",
        type: "text",
        label: "VAT number",
        isRequired: true,
        involvedRoleIds: [accountantRole.id],
      },
    });
    const customer = await makeUser();

    // Asked of somebody, not of them — so 100, and unreachable-by-them is not
    // the same as incomplete.
    expect((await computeProfileCompletion(customer.id)).percent).toBe(100);
  });

  it("AC 2 — the endpoint's shape is unchanged", async () => {
    await prisma.profileFieldDefinition.create({
      data: { key: "tax_id", type: "text", label: "Tax ID", isRequired: true },
    });
    const user = await makeUser({ firstName: null });

    const { percent } = await computeProfileCompletion(user.id);
    // 2 of 4 — email and lastName answered, firstName and tax_id not.
    expect(percent).toBe(50);
    expect(Object.keys(await computeProfileCompletion(user.id))).toEqual(["percent"]);
  });
});
