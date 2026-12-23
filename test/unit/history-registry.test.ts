import { describe, expect, it } from "vitest";
import { modelsInSchema } from "../../src/services/authz/scoped-tables.js";
import { personalData } from "../../src/services/privacy/personal-data.js";
import { retentionPolicy } from "../../src/services/retention/policy.js";
import { trackedModels, trackedTypes } from "../../src/services/history/registry.js";
import { TRACKED_MODELS_WITHOUT_ID } from "../../src/services/import/ledger.js";
import { SCHEMA_DIR, readSchemaSources } from "../../src/data/models/schema-source.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The tracked-model registry answers for itself (M37 T37.1b, D37.1).
 *
 * Two meta-rules make the tracked set answerable rather than hoped for: nothing
 * is tracked without an answer to "for how long does it live", and nothing is
 * captured before somebody decided whether it may be read back. A model in the
 * registry with neither fails here, by name.
 */

const SCHEMA = SCHEMA_DIR;

describe("the change-history registry", () => {
  it("🔴 F-037: every model a module tracks says who may read its history", () => {
    // The kernel answers for its own four; a module's model is answered by the
    // module, and one that forgot shows its history to nobody, silently.
    // `message_override` (#20 D14) is the instance's, as `setting` is: no organisation holds one.
    const kernel = new Set([
      "user",
      "setting",
      "role_assignment",
      "role_capability",
      "address",
      "message_override",
    ]);
    const silent = trackedTypes()
      .filter((type) => !kernel.has(type))
      .filter((type) => typeof trackedModels()[type].visibleAmong !== "function");
    expect(silent).toEqual([]);
  });

  it("names only models the schema actually has", () => {
    const known = new Set(modelsInSchema(SCHEMA));
    const strays = trackedTypes().filter((type) => !known.has(trackedModels()[type].model));
    expect(strays, `tracked models the schema does not have: ${strays.join(", ")}`).toEqual([]);
  });

  it("declares a retention class for every tracked model (D37.1)", () => {
    // Nothing is tracked without an answer to "for how long". A tracked model
    // whose retention nobody decided is a table growing on somebody's behalf.
    for (const type of trackedTypes()) {
      const model = trackedModels()[type].model;
      expect(
        retentionPolicy()[model],
        `${model} is tracked but has no retention class`,
      ).toBeDefined();
    }
  });

  it("declares sensitive fields for every tracked model (D37.1)", () => {
    for (const type of trackedTypes()) {
      const definition = trackedModels()[type];
      expect(
        Object.keys(definition.fields).length,
        `${type} is tracked but declares no fields — nothing would ever be captured`,
      ).toBeGreaterThan(0);
      for (const [field, sensitivity] of Object.entries(definition.fields)) {
        expect(["values", "changed"], `${type}.${field}`).toContain(sensitivity);
      }
      for (const reason of Object.values(definition.excluded)) {
        expect(reason.length, `${type}: an exclusion needs a reason`).toBeGreaterThan(30);
      }
    }
  });

  it("never both tracks and excludes the same column", () => {
    for (const type of trackedTypes()) {
      const definition = trackedModels()[type];
      const both = Object.keys(definition.fields).filter((f) => f in definition.excluded);
      expect(both, `${type} both tracks and excludes: ${both.join(", ")}`).toEqual([]);
    }
  });

  // ---------------------------------------------------------------------------
  // The rule that keeps `ChangeRecord.erase: "retain"` honest.
  // ---------------------------------------------------------------------------

  it("records no VALUES for a column an erasure scrubs", () => {
    // `personal-data.ts` classifies `ChangeRecord` as retained on erasure — the
    // audit log's answer, for the audit log's reason. That is only defensible
    // while the history holds nothing an erasure was supposed to remove. So a
    // column the erasure nulls or replaces may be recorded as CHANGED, and
    // never with its values: otherwise the history row is the copy the erasure
    // missed, and the account would still be reachable from it.
    const offenders: string[] = [];
    for (const type of trackedTypes()) {
      const definition = trackedModels()[type];
      const entry = personalData()[definition.model];
      if (!entry || entry.holds !== "personal") continue;
      const scrubbed = new Set([...(entry.columns ?? []), ...Object.keys(entry.replace ?? {})]);
      for (const [field, sensitivity] of Object.entries(definition.fields)) {
        if (sensitivity === "values" && scrubbed.has(field)) {
          offenders.push(`${type}.${field}`);
        }
      }
    }
    expect(
      offenders,
      "these fields record their values and are also scrubbed by an erasure, so the value would " +
        `survive the erasure in the history:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  it("excludes every credential-shaped column the account row carries", () => {
    // Named rather than derived: the point is that adding a secret to `fields`
    // has to argue with a test. AC4 asserts one negative per entry against the
    // real capture; this asserts the declaration itself did not quietly shrink.
    const userExclusions = Object.keys(trackedModels().user.excluded);
    for (const secret of [
      "passwordHash",
      "twoFactorSecret",
      "twoFactorPendingSecret",
      "emailVerificationTokenHash",
      "pendingEmailTokenHash",
    ]) {
      expect(userExclusions, `user.${secret} must stay excluded`).toContain(secret);
    }
  });

  // ---------------------------------------------------------------------------
  // M42 T42.2e — which tracked models the import engine can read back
  // ---------------------------------------------------------------------------

  it("keeps TRACKED_MODELS_WITHOUT_ID equal to what the schema actually says", () => {
    // The import engine captures history generically, addressing a row as
    // `where: { id }`. A tracked model with no `id` would produce NO history
    // and no error, so `define.ts` refuses an importer for one at boot — and
    // that refusal is only as good as this set. Derived here from the schema so
    // the hand-written set is CHECKED rather than trusted: adding an `id` to
    // Setting, or tracking a new model without one, fails this by name.
    const schema = readSchemaSources(SCHEMA);
    const withoutId = trackedTypes()
      .filter((type) => {
        const model = trackedModels()[type].model;
        const body =
          new RegExp(`^model ${model} \\{$([\\s\\S]*?)^\\}$`, "m").exec(schema)?.[1] ?? "";
        return !/^\s*id\s+\S/m.test(body);
      })
      .map((type) => trackedModels()[type].model);

    expect(
      [...withoutId].sort(),
      "tracked models with no `id` column — the import engine cannot read these back",
    ).toEqual([...TRACKED_MODELS_WITHOUT_ID].sort());
  });
});
