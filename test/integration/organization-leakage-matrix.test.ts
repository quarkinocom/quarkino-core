import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * No read reaches another organisation's rows (M33 T33.5b AC2).
 *
 * A matrix, not a test: **one case per scoped model, generated from
 * `scopingColumns()`**. Writing fifteen cases by hand would prove fifteen
 * models and say nothing about the sixteenth, and the sixteenth is the one that
 * leaks — so the list drives the loop, and a model added to it with no factory
 * in its owner's kit (`test/helpers/leakage/`) fails immediately rather than
 * being silently skipped.
 *
 * Each case does the same three things against the REAL table: put a row in
 * organisation A and a row in B, apply the narrowing the scope helper produces
 * for an A-scoped caller, and check that B's row is neither returned nor
 * counted. Counting matters as much as listing — a `total` that includes rows
 * the caller cannot see is the leak #531 fixed for settings, one level up.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { modelOwner, scopingColumns } = await import("../../src/services/authz/scoped-tables.js");
const { whereForOrg, orgScopeFor } = await import("../../src/services/authz/scope.js");
const { FIRST_PARTY_ROW_FACTORIES } = await import("../helpers/leakage/index.js");
const { allFactories, factoryGaps, uid } = await import("../helpers/leakage/kit.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();
type LeakageParents = import("../helpers/leakage/kit.js").LeakageParents;

/** The two tenants every case uses. */
let orgA: string;
let orgB: string;
/** Shared parents, created per organisation, for the models that need one. */
const ctx: Record<"A" | "B", LeakageParents | undefined> = { A: undefined, B: undefined };

/**
 * Every organisation-scoped table, with the unit that owns it (M72 T72.7).
 * Read from the schema, not from the composition: a disabled module's tables
 * are in it, and so they are in the matrix.
 */
const SCOPED = scopingColumns().map((model) => ({ model, owner: modelOwner(model) ?? "nobody" }));

/**
 * How to make one row of each scoped model in a given organisation: the
 * kernel's kit and each module's, in `test/helpers/leakage/`.
 *
 * Keyed by MODEL name so the loop below can look each one up by the same key
 * `scopingColumns()` yields — a factory whose key drifts is a missing factory,
 * and the first assertion catches that.
 */
const FACTORY = allFactories(FIRST_PARTY_ROW_FACTORIES);

/** The Prisma delegate for a model name, so the loop can read what it wrote. */
function delegateFor(model: string) {
  const key = model[0]!.toLowerCase() + model.slice(1);
  return (
    prisma as unknown as Record<
      string,
      {
        findMany: (a: unknown) => Promise<{ organizationId: string }[]>;
        count: (a: unknown) => Promise<number>;
      }
    >
  )[key]!;
}

async function seedParents(side: "A" | "B", organizationId: string) {
  const type = await prisma.contentType.create({
    data: { key: `t-${uid()}`, name: "T", kind: "COLLECTION" },
  });
  const user = await prisma.user.create({ data: { email: `u-${uid()}@x.com` } });
  const form = await prisma.form.create({
    data: { organizationId, slug: `pf-${uid()}`, title: "P" },
  });
  const entry = await prisma.entry.create({
    data: {
      organizationId,
      contentTypeId: type.id,
      title: "P",
      slug: `p-${uid()}`,
      urlEncode: `p-${uid()}`,
      data: {},
    },
  });
  // Read rather than created: `upload_policies` is one of the two tables the
  // reset never truncates, and the seeded `default` policy is restored to its
  // declared state on every reset (see NEVER_TRUNCATED in test/helpers/db.ts).
  const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
  ctx[side] = {
    contentTypeId: type.id,
    userId: user.id,
    formId: form.id,
    entryId: entry.id,
    uploadPolicyId: policy.id,
  };
}

beforeEach(async () => {
  await resetDatabase();
  orgA = (await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } })).id;
  orgB = (await prisma.organization.create({ data: { key: `b-${uid()}`, name: "B" } })).id;
  await seedParents("A", orgA);
  await seedParents("B", orgB);
});

describe("no scoped read crosses an organisation (M33 T33.5b AC2)", () => {
  it("has a factory for every scoped model, in its owner's kit — the matrix cannot skip one", () => {
    // Missing, in the wrong unit's kit, or for a model that is no longer scoped
    // (the matrix would then assert a narrowing the model does not have).
    const gaps = factoryGaps(SCOPED, FIRST_PARTY_ROW_FACTORIES);
    expect(gaps, gaps.join("\n")).toEqual([]);
    // Every owner is a unit: a scoped model nobody classifies is refused by
    // the registries, and this says the matrix saw the same answer.
    expect(SCOPED.filter(({ owner }) => owner === "nobody")).toEqual([]);
  });

  it.each(scopingColumns())("%s: an A-scoped read returns and counts no B row", async (model) => {
    const make = FACTORY[model]!;
    await make(orgA, "A", ctx.A!);
    await make(orgB, "B", ctx.B!);

    // The narrowing a caller with a plain (unsuffixed) grant gets: their own
    // organisation, because `own_org` is the default and widening must be
    // written down.
    const grants = [`${model.toLowerCase()}.list`];
    expect(orgScopeFor(grants, `${model.toLowerCase()}.list`)).toBe("own_org");
    const where = whereForOrg("own_org", orgA);

    const delegate = delegateFor(model);
    const rows = await delegate.findMany({ where });
    const total = await delegate.count({ where });

    expect(rows.length, `${model}: A should see its own rows`).toBeGreaterThan(0);
    expect(
      rows.filter((r) => r.organizationId !== orgA),
      `${model}: a row from another organisation came back`,
    ).toEqual([]);
    // The count must agree with the list. A `total` computed without the
    // narrowing is the leak that survives a passing list assertion.
    expect(total, `${model}: the count includes rows the list excluded`).toBe(rows.length);
  });

  it.each(scopingColumns())(
    "%s: an unnarrowed read DOES see both — the matrix is not vacuous",
    async (model) => {
      const make = FACTORY[model]!;
      await make(orgA, "A", ctx.A!);
      await make(orgB, "B", ctx.B!);

      // Same tables, same rows, no narrowing. If this did not see both, the case
      // above would pass for the wrong reason — because nothing was there.
      const delegate = delegateFor(model);
      const all = await delegate.findMany({ where: whereForOrg("all_orgs", orgA) });
      const orgs = new Set(all.map((r) => r.organizationId));
      expect(orgs.has(orgA) && orgs.has(orgB), `${model}: expected rows from both`).toBe(true);
    },
  );
});
