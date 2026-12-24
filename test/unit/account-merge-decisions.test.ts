import { describe, expect, it } from "vitest";
import { defineModel, type OwnedModel } from "../../src/data/models/define.js";
import { knownModels } from "../../src/data/models/known.js";
import { SCHEMA_DIR, readSchemaSources } from "../../src/data/models/schema-source.js";
import { isStepDecision } from "../../src/services/account/merge/define.js";
import { KERNEL_MERGE } from "../../src/services/account/merge/kernel-models.js";
import {
  buildMergePlan,
  mergePlan,
  userKeysInSchema,
} from "../../src/services/account/merge/plan.js";
import { knownMergeSteps } from "../../src/services/account/merge/registry.js";
import { personalData } from "../../src/services/privacy/personal-data.js";
import { NO, retained, scoped } from "../../src/data/models/classify.js";
import { MERGE_PROBE_ITEM } from "../fixtures/modules/merge-probe/module.js";
import { composeFirstParty } from "../helpers/composition.js";

// The plan reads the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Every model that names a user says what a merge of two accounts does to it
 * (M81 T81.12, D81.10), and this is what holds the saying to the schema.
 *
 * The boot already refuses a model with a foreign key to `User`, or a
 * personal-data link by a column, and no decision (`plan.ts`). What the boot
 * cannot see is a column that names a user with neither: an operator's id on
 * a row that is somebody else's, written as a plain string so that a scrubbed
 * account never orphans it. Those are found HERE, by the shape of their name,
 * over the parsed schema, and the population is cross-checked against the map
 * an erasure walks, which its own test already holds to the schema.
 *
 * Both directions, and every offender in one run: a model that names a user
 * and is undecided, and a decision on a model that names nobody.
 */

interface Field {
  name: string;
  type: string;
  /** True for a scalar column; false for a relation field. */
  scalar: boolean;
}
interface Model {
  name: string;
  fields: Field[];
}

function parseSchema(): Model[] {
  const source = readSchemaSources(SCHEMA_DIR);
  const names = new Set([...source.matchAll(/^model\s+(\w+)\s*\{/gm)].map((match) => match[1]!));
  const models: Model[] = [];
  for (const [, name, body] of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const fields: Field[] = [];
    for (const line of body!.split("\n")) {
      const field = /^\s{2}(\w+)\s+(\w+)(\?|\[\])?/.exec(line);
      if (!field) continue;
      fields.push({ name: field[1]!, type: field[2]!, scalar: !names.has(field[2]!) });
    }
    models.push({ name: name!, fields });
  }
  return models;
}

/**
 * A plain string column whose NAME says it holds a user's id. Deliberately
 * wide: a column this matches that is not a user's is excused below, by name
 * and with its reason, which is a decision somebody made; a column it misses
 * is one nobody was asked about.
 */
const NAMES_A_USER =
  /^(?:user|actor|admin|adminUser|author|owner|ownerUser|reporter|impersonator|subscriber|subjectUser|assignee|customer|member|operator|reviewer|moderator|creator)Id$|(?:By|ById|ByUserId|ByAdminId|ByActorId|UserId|AdminId|ActorId)$/;

/** Columns the pattern matches that do not hold a user's id, each with what they do hold. */
const NOT_A_USER_COLUMN: Readonly<Record<string, string>> = {
  "Attachment.ownerId":
    "polymorphic: the id of whatever `ownerType` names, and no owner type is a person",
  "LabelAssignment.ownerId":
    "polymorphic: the record a label is on. Where that record is a user, `kernel.operator_records` re-points it; the model's decision is about `assignedById`",
  "WalletDeposit.supersededById": "another deposit's id",
};

function userColumns(model: Model, keys: ReadonlySet<string>): string[] {
  return model.fields
    .filter((field) => field.scalar && field.type === "String")
    .filter(
      (field) =>
        keys.has(`${model.name}.${field.name}`) ||
        (NAMES_A_USER.test(field.name) &&
          !Object.hasOwn(NOT_A_USER_COLUMN, `${model.name}.${field.name}`)),
    )
    .map((field) => field.name);
}

const schema = parseSchema();
const schemaKeys = userKeysInSchema(readSchemaSources(SCHEMA_DIR));
const keySet = new Set(schemaKeys.map((key) => `${key.model}.${key.column}`));
/** model → the columns of it that name a user, by the schema alone. */
const population = new Map<string, string[]>();
for (const model of schema) {
  const columns = userColumns(model, keySet);
  if (columns.length > 0) population.set(model.name, columns);
}

describe("the population is derived, and is not vacuous", () => {
  it("reads a real schema: both halves of the derivation are live", () => {
    expect(schema.length).toBeGreaterThan(100);
    // A foreign key to `User`…
    expect(keySet.has("Order.userId")).toBe(true);
    expect(keySet.has("Wallet.ownerUserId")).toBe(true);
    // …and a plain column with no relation at all, which only the name finds.
    expect(keySet.has("AuditLog.actorId")).toBe(false);
    expect(population.get("AuditLog")).toEqual(expect.arrayContaining(["actorId"]));
    expect(population.get("WalletLedgerEntry")).toEqual(["adminId"]);
    expect(schemaKeys.length).toBeGreaterThan(70);
    expect(population.size).toBeGreaterThan(90);
  });

  it("every excused column exists, and is matched by the pattern it is excused from", () => {
    for (const key of Object.keys(NOT_A_USER_COLUMN)) {
      const [model, column] = key.split(".") as [string, string];
      const found = schema.find((m) => m.name === model)?.fields.find((f) => f.name === column);
      expect(found, `${key} is excused and is not in the schema`).toBeDefined();
      expect(NAMES_A_USER.test(column), `${key} needs no excuse`).toBe(true);
      expect(keySet.has(key), `${key} is a foreign key to User and cannot be excused`).toBe(false);
    }
  });

  it("agrees with the map an erasure walks: every model linked to an account by a column is in it", () => {
    // The erasure's map is held to the schema by its own test. A model it
    // reaches by an account's id that this population missed would mean the
    // derivation above under-reports, and every rule below would pass on less.
    const missed = Object.entries(personalData())
      .filter(([model]) => model !== "User")
      .filter(([, entry]) => entry.holds === "personal" && entry.link.by === "column")
      .filter(([model, entry]) => {
        if (entry.holds !== "personal") return false;
        const columns = population.get(model) ?? [];
        return !columns.includes(entry.link.via);
      })
      .map(([model, entry]) => `${model}.${entry.holds === "personal" ? entry.link.via : ""}`)
      .sort();
    // The one link by a column that is not an account: the hash of an address.
    expect(missed).toEqual(["AbuseCounter.addressHash"]);
  });
});

describe("every model that names a user is decided (AC5)", () => {
  const plan = mergePlan();

  it("no model that names a user is without a decision", () => {
    const undecided = [...population]
      .filter(([model]) => model !== "User" && !plan.decisions.has(model))
      .map(([model, columns]) => `${model} (${columns.join(", ")})`)
      .sort();
    expect(
      undecided,
      "these models name a user and say nothing of a merge of two accounts. A row left with an " +
        "account that no longer exists is lost to its person, so each needs `merge` in its " +
        `declaration (a module's) or in kernel-models.ts (the kernel's):\n  ${undecided.join("\n  ")}`,
    ).toEqual([]);
  });

  it("no decision is on a model that names nobody, or that the schema does not have", () => {
    const names = new Set(schema.map((model) => model.name));
    const stale = [...plan.decisions.keys()]
      .filter((model) => model !== "User" && model !== "AbuseCounter")
      .filter((model) => !names.has(model) || !population.has(model))
      .sort();
    expect(stale, `decided for a merge and naming no user:\n  ${stale.join("\n  ")}`).toEqual([]);
  });

  it("every decision that is not `moves` says why, and a `moves` carries no stale reason", () => {
    const thin = [...plan.decisions.values()]
      .filter((planned) => planned.merge !== "moves")
      .filter((planned) => (planned.because ?? "").trim().length < 30)
      .map((planned) => planned.model);
    expect(thin).toEqual([]);
    const contradictory = [...plan.decisions.values()]
      .filter((planned) => planned.merge === "moves" && planned.because !== undefined)
      .map((planned) => planned.model);
    expect(contradictory).toEqual([]);
  });

  it("`not_personal` is said only of a model with no key to a user", () => {
    const wrong = [...plan.decisions.values()]
      .filter((planned) => planned.merge === "not_personal")
      .filter((planned) => schemaKeys.some((key) => key.model === planned.model))
      .map((planned) => planned.model);
    expect(wrong).toEqual([]);
  });

  it("a `moves` re-points columns the model has and that name a user", () => {
    const wrong = plan.moves
      .flatMap((planned) =>
        planned.columns
          .filter((column) => !(population.get(planned.model) ?? []).includes(column))
          .map((column) => `${planned.model}.${column}`),
      )
      .sort();
    expect(wrong).toEqual([]);
    for (const planned of plan.moves)
      expect(planned.columns.length, planned.model).toBeGreaterThan(0);
  });

  it("on a model that moves, every OTHER column naming a user is one somebody decided stays", () => {
    // `moves` re-points whose the row is. A second column on the same row
    // names who acted on it, and is left: decided here by member, so that a
    // new one is asked about instead of inheriting an answer.
    const left = plan.moves
      .flatMap((planned) =>
        (population.get(planned.model) ?? [])
          .filter((column) => !planned.columns.includes(column))
          .map((column) => `${planned.model}.${column}`),
      )
      .sort();
    expect(left).toEqual([
      // A case's handler, a document's reviewer: staff.
      "Case.assignedToId",
      "CaseDocument.reviewedById",
      // Who answers a conversation, who opened it for somebody, who redacted a message: staff.
      "HelpdeskConversation.assigneeId",
      "HelpdeskConversation.createdById",
        // Who at the desk took, priced, closed or handed over an order.
      "Order.closedByAdminId",
      "Order.consentRecordedByUserId",
      "Order.createdByAdminId",
      "Order.handedOverByUserId",
      "Order.manualDiscountBy",
      "Order.priceLockedBy",
      // Who is credited with the sale: attribution of an operator's, never the buyer.
      "Order.referrerUserId",
      "Order.suppressedBy",
      // The moderator of a post.
      "UgcPost.moderatedById",
    ]);
  });

  it("every step a decision names is contributed by a unit, and each of the kernel's and the modules' steps is named by a model", () => {
    const contributed = new Set(knownMergeSteps().map((step) => step.key));
    const named = [...plan.stepKeys.keys()].sort();
    expect(named.filter((key) => !contributed.has(key))).toEqual([]);
    // The other direction: a step no model points at re-points rows nobody
    // declared, which is how a table is moved without its owner saying so.
    expect([...contributed].filter((key) => !plan.stepKeys.has(key)).sort()).toEqual([]);
    expect(named).toEqual([
      "commerce.carts",
      "commerce.customer_records",
      "commerce.memberships",
      "content.saved",
      "engagement.profiles",
      "engagement.reactions",
      "helpdesk.requester_messages",
      "kernel.contact_details",
      "kernel.credentials",
      "kernel.document_acceptances",
      "kernel.identifiers",
      "kernel.identities",
      "kernel.operator_records",
      "kernel.preferences",
      "wallet.balances",
    ]);
  });

  it("🔒 nothing that proves a person, and nothing that gives power, moves", () => {
    const decisionOf = (model: string) => plan.decisions.get(model)?.merge;
    for (const model of [
      "RefreshToken",
      "SessionHandoff",
      "RecoveryCode",
      "WebAuthnCredential",
      "TrustedDevice",
      "PasswordHistory",
    ]) {
      expect(decisionOf(model), model).toEqual({ step: "kernel.credentials" });
    }
    for (const model of ["RoleAssignment", "Membership", "LabelOperator", "UserCustomerGroup"]) {
      expect(decisionOf(model), model).toBe("stays");
    }
    // Money is a step, never a statement that re-points a wallet.
    expect(decisionOf("Wallet")).toEqual({ step: "wallet.balances" });
    expect(plan.moves.map((planned) => planned.model)).not.toContain("Wallet");
    // And history is not rewritten.
    for (const model of ["AuditLog", "LoginAttempt", "ChangeRecord"]) {
      expect(decisionOf(model), model).toBe("stays");
    }
  });
});

describe("a model with a link to a user and no decision is refused where it loads (AC5)", () => {
  const without = (model: string): OwnedModel[] =>
    knownModels().map((owned) =>
      owned.declaration.model === model
        ? {
            owner: owned.owner,
            declaration: (({ merge: _m, mergeBecause: _b, mergeColumns: _c, ...rest }) => rest)(
              owned.declaration,
            ),
          }
        : owned,
    );

  it("a first-party model: the plan is refused, and the message names the model and its column", () => {
    expect(() => buildMergePlan(without("Order"))).toThrow(
      /Model "Order" names a person \(`userId`\) and does not say what a merge/,
    );
  });

  it("a model whose only link is a foreign key the personal-data map does not name is refused too", () => {
    // `StockWaitlistEntry` is linked to a person by its address; the account
    // column is a foreign key beside it, which only the schema shows.
    expect(() => buildMergePlan(without("StockWaitlistEntry"))).toThrow(
      /Model "StockWaitlistEntry" points at a user \(`userId`\)/,
    );
  });

  it("every offender is named in one run, not the first", () => {
    const owned = without("Order").map((entry) =>
      entry.declaration.model === "Wallet"
        ? without("Wallet").find((o) => o.declaration.model === "Wallet")!
        : entry,
    );
    let message = "";
    try {
      buildMergePlan(owned);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^2 model\(s\) are not decided/);
    expect(message).toContain('Model "Order"');
    expect(message).toContain('Model "Wallet"');
  });

  it("a fixture's model: declared with a link to a user and no `merge`, it is refused by name", () => {
    const { merge: _merge, ...undecided } = MERGE_PROBE_ITEM;
    expect(() => defineModel(undecided)).toThrow(
      /Model "MergeProbeItem" names a person \(`userId`\) and does not say what a merge/,
    );
    expect(() =>
      buildMergePlan([...knownModels(), { owner: "merge_probe", declaration: undecided }]),
    ).toThrow(/Model "MergeProbeItem" names a person/);
    // With its decision it is planned, and is one of the models the kernel moves.
    const plan = buildMergePlan([
      ...knownModels(),
      { owner: "merge_probe", declaration: MERGE_PROBE_ITEM },
    ]);
    expect(plan.moves.find((planned) => planned.model === "MergeProbeItem")?.columns).toEqual([
      "userId",
    ]);
  });

  it("a fixture's model the schema points at a user from, with a personal-data map that says nothing, is refused by its key", () => {
    const blind = {
      model: "MergeProbeBlind",
      scope: scoped(),
      personalData: NO,
      retention: retained("a probe"),
    };
    expect(() =>
      buildMergePlan(
        [...knownModels(), { owner: "merge_probe", declaration: blind }],
        [...schemaKeys, { model: "MergeProbeBlind", column: "createdById" }],
      ),
    ).toThrow(/Model "MergeProbeBlind" points at a user \(`createdById`\)/);
  });

  it("a decision is held to itself: an unknown word, a step that is no key, a reason left on `moves`, none where one is owed", () => {
    const base = MERGE_PROBE_ITEM;
    expect(() => defineModel({ ...base, merge: "copies" as never })).toThrow(
      /has the merge decision/,
    );
    expect(() => defineModel({ ...base, merge: { step: "Badges" } })).toThrow(
      /has the merge decision/,
    );
    expect(() => defineModel({ ...base, merge: "stays" })).toThrow(/does not say why/);
    expect(() => defineModel({ ...base, merge: "stays", mergeBecause: "because" })).toThrow(
      /does not say why/,
    );
    expect(() =>
      defineModel({ ...base, mergeBecause: "a reason that argues for the opposite of moving" }),
    ).toThrow(/still carries a reason/);
    expect(() =>
      defineModel({
        ...base,
        merge: "stays",
        mergeBecause: "a record of what that account did, which is not rewritten",
        mergeColumns: ["userId"],
      }),
    ).toThrow(/does not move/);
  });

  it("the kernel's decisions are all for models the kernel classifies", () => {
    const kernel = new Set(
      Object.keys(personalData()).filter(
        (model) => !knownModels().some((owned) => owned.declaration.model === model),
      ),
    );
    expect(Object.keys(KERNEL_MERGE).filter((model) => !kernel.has(model))).toEqual([]);
    for (const [model, decision] of Object.entries(KERNEL_MERGE)) {
      if (isStepDecision(decision.merge)) expect(decision.merge.step, model).toMatch(/^kernel\./);
    }
  });
});
