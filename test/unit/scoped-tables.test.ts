import { describe, expect, it } from "vitest";
import {
  modelsInSchema,
  modelsNeedingColumn,
  REFERENCE_DATA,
  scopingColumns,
  tableScope,
} from "../../src/services/authz/scoped-tables.js";
import { SCHEMA_DIR } from "../../src/data/models/schema-source.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The scoped-table list, kept honest as the schema grows (M33 T33.5a).
 *
 * The list itself is a decision; this is what stops it becoming a document that
 * was true once. A model added to `schema.prisma` and not to `tableScope()`
 * fails here, at the moment it is written, with its name — which is the whole
 * value of writing the classification down rather than deciding per query later.
 */

const SCHEMA = SCHEMA_DIR;

describe("every table is classified (M33 T33.5a)", () => {
  const models = modelsInSchema(SCHEMA);

  it("reads a real schema, so the rules below are not vacuous", () => {
    expect(models.length).toBeGreaterThan(50);
    expect(models).toContain("Entry");
    expect(models).toContain("Organization");
  });

  it("every model in the schema appears in exactly one group (AC1, AC2)", () => {
    const unclassified = models.filter((m) => !(m in tableScope()));
    expect(
      unclassified,
      `these models are in the schema and not in tableScope(). A table that is ` +
        `deliberately global is a decision, not an omission — classify each one, ` +
        `and give the global ones the reason they are global:\n  ` +
        unclassified.join("\n  "),
    ).toEqual([]);
  });

  it("nothing is classified that is not in the schema — a stale entry is a lie", () => {
    const known = new Set(models);
    const stale = Object.keys(tableScope()).filter((m) => !known.has(m));
    expect(stale, `classified but no longer a model:\n  ${stale.join("\n  ")}`).toEqual([]);
  });

  it("classifies each model once, into one of exactly two groups", () => {
    const groups = new Set(Object.values(tableScope()).map((v) => v.scope));
    expect([...groups].sort()).toEqual(["instance", "organization"]);
    expect(Object.keys(tableScope())).toHaveLength(models.length);
  });

  it("every instance-scoped model says WHY, in a sentence", () => {
    const thin = Object.entries(tableScope())
      .filter(([, v]) => v.scope === "instance")
      .filter(([, v]) => (v as { reason: string }).reason.trim().length < 25)
      .map(([k]) => k);
    expect(
      thin,
      `these are global with no real reason recorded. "no column" without a reason ` +
        `is indistinguishable from an oversight:\n  ${thin.join("\n  ")}`,
    ).toEqual([]);
  });
});

describe("reference data stays global (AC3)", () => {
  it("is instance-scoped — scoping it breaks the storefront quietly, not loudly", () => {
    const scopedByMistake = REFERENCE_DATA.filter((m) => tableScope()[m]?.scope !== "instance");
    expect(
      scopedByMistake,
      `these are reference data and must never be organisation-scoped. A scoped ` +
        `tax rate does not fail — it lets two organisations disagree about the ` +
        `same statutory rate, and nobody sees it until an invoice is wrong:\n  ` +
        scopedByMistake.join("\n  "),
    ).toEqual([]);
  });

  it("names every reference table the schema actually has", () => {
    // Guards the other direction: a reference table added later and left out of
    // REFERENCE_DATA would be unprotected by the rule above.
    for (const m of [
      "Country",
      // `Province` was here until M54 T54.8 retired the table into the division
      // tree. `Division` took its place in this list, and
      // `test/unit/province-retired.test.ts` is what keeps the old one gone.
      "Division",
      "Currency",
      "ExchangeRate",
      "TaxClass",
      "TaxRate",
      "TaxZone",
    ]) {
      expect(REFERENCE_DATA, `${m} is reference data and is not listed`).toContain(m);
    }
  });
});

describe("the scoped group is structurally coherent", () => {
  it("a model that inherits its organisation points at one that HAS one", () => {
    // A `via` chain ending at an instance-scoped model would mean a row claiming
    // to be scoped through a parent that is not — scoped in name only.
    const broken: string[] = [];
    for (const [model, spec] of Object.entries(tableScope())) {
      if (spec.scope !== "organization" || spec.via === null) continue;
      const parent = tableScope()[spec.via];
      if (!parent) broken.push(`${model} → ${spec.via} (not classified)`);
      else if (parent.scope !== "organization") {
        broken.push(`${model} → ${spec.via} (which is instance-scoped)`);
      }
    }
    expect(
      broken,
      `these inherit an organisation from a parent that does not have one:\n  ` +
        broken.join("\n  "),
    ).toEqual([]);
  });

  it("every `via` chain terminates at a model that owns a column", () => {
    const unterminated: string[] = [];
    for (const model of Object.keys(tableScope())) {
      let cursor = model;
      for (let hops = 0; hops < 10; hops += 1) {
        const spec = tableScope()[cursor];
        if (!spec || spec.scope !== "organization") break;
        if (spec.via === null) break;
        cursor = spec.via;
        if (hops === 9) unterminated.push(model);
      }
    }
    expect(unterminated, `a cycle or an over-long chain:\n  ${unterminated.join("\n  ")}`).toEqual(
      [],
    );
  });

  it("the models that will take a column are the ones T33.5b has to migrate", () => {
    const needing = modelsNeedingColumn();
    expect(needing).toContain("Entry");
    expect(needing).toContain("Order");
    expect(needing).toContain("Cart");
    // Inherited ones must NOT get a column: a second source of truth that can
    // disagree with its parent is worse than no column at all.
    expect(needing).not.toContain("CartLine");
    expect(needing).not.toContain("OrderLine");
    expect(needing).not.toContain("EntryBlock");
  });

  it("a filtering column is NOT a scoping column — the distinction the audit log rests on", () => {
    // `AuditLog` carries an `organization_id` so an operator can filter one
    // tenant's activity, and must never be narrowed by the acting context: a
    // tenant filtering itself out of the instance's audit is the thing the log
    // exists to prevent. Two lists, so a caller cannot confuse them.
    expect(modelsNeedingColumn()).toContain("AuditLog");
    expect(scopingColumns()).not.toContain("AuditLog");
    expect(tableScope().AuditLog?.scope).toBe("instance");
  });

  it("only an instance-scoped model may declare a filtering column", () => {
    // On an organisation-scoped model the flag would be meaningless — its column
    // already scopes — and reading it as "do not narrow" would disable the rule.
    const confused = Object.entries(tableScope())
      .filter(([, v]) => v.scope === "organization" && "filterColumn" in v)
      .map(([k]) => k);
    expect(confused).toEqual([]);
  });
});

describe("the decisions that were argued, pinned so a change is deliberate", () => {
  it("the owner's ten reclassifications, so a silent revert is impossible", () => {
    // Answered 2026-08-24: this instance is ONE shop whose organisations own
    // content, not a marketplace of sellers. Everything money-shaped is
    // therefore instance-wide. Pinned by name because reversing one of these
    // after T33.5b writes the columns is a data migration, not a line edit.
    for (const model of [
      "Wallet",
      "WalletDeposit",
      "WalletHold",
      "WalletLedgerEntry",
      "CustomerGroup",
      "UserCustomerGroup",
      "PriceList",
      "Menu",
      "MenuItem",
      "NewsletterSubscriber",
    ]) {
      expect(tableScope()[model]?.scope, `${model} was decided instance-wide`).toBe("instance");
    }
  });

  it("EntryFieldClaim is SCOPED — the binding decision on #145", () => {
    // #533 gave it `@@id([fieldKey, value])`, globally unique. In a multi-tenant
    // instance that means organisation A claiming `SKU-1` permanently blocks B,
    // and `claimSharedValues()` refuses with a 409 naming the field and value —
    // so a uniqueness constraint becomes a side channel that discloses another
    // tenant holds it. The key becomes `(organizationId, fieldKey, value)`.
    expect(tableScope().EntryFieldClaim).toEqual({ scope: "organization", via: null });
  });

  it("User is global — T33.4a's refusal to make people into tenants", () => {
    expect(tableScope().User?.scope).toBe("instance");
    expect(tableScope().CustomerTaxProfile?.scope).toBe("instance");
  });

  it("Role is global, so `assertOutranks` stays comparable across organisations", () => {
    expect(tableScope().Role?.scope).toBe("instance");
  });

  /**
   * 🔴 #984. `Membership` used to be pinned `instance` on this same line, and
   * the recorded reason was "what assigns the scope. It names its organisation
   * by relation already; a column would be that relation written twice."
   *
   * Both halves are true about the ROW and neither is about the reads, which is
   * the only thing the scope scanner checks — and `scopedTables()` selects
   * organisation-scoped models, so declaring these three instance-wide removed
   * every read of them from the scanner's population. Twelve reads of the three
   * most organisation-shaped models in the schema were never candidates, and
   * #984 proved it by introducing two genuine cross-tenant reads and watching
   * all twenty-one `_meta/` files stay green.
   *
   * `Role` is the genuine global here and keeps its own case above: a role's
   * LEVEL has to be comparable across organisations or `assertOutranks` cannot
   * answer "may A act on B" for a cross-organisation operator.
   */
  it("the organisation surface is scoped — it is per-organisation data (#984)", () => {
    for (const model of ["Membership", "OrganizationInvitation", "OrganizationSetting"]) {
      expect(tableScope()[model], `${model} is per-organisation data`).toEqual({
        scope: "organization",
        via: null,
      });
    }
    // `Organization` is the one true global on this surface: the scope itself
    // cannot belong to a scope without making the model circular.
    expect(tableScope().Organization?.scope).toBe("instance");
  });

  it("the content MODEL is global while the content itself is scoped", () => {
    expect(tableScope().ContentType?.scope).toBe("instance");
    expect(tableScope().Entry?.scope).toBe("organization");
    expect(tableScope().OrderState?.scope).toBe("instance");
    expect(tableScope().Order?.scope).toBe("organization");
  });

  it("the whole shipping stack is the instance's, carrier included", () => {
    // T33.5a scoped the zones and methods while leaving the carrier global,
    // which asked "whose carrier account did this rate quote against" and had
    // two answers. The owner's 2026-08-25 ruling — organisations own content,
    // the shop owns its commerce — put the stack back together.
    for (const model of [
      "ShippingCarrier",
      "ShippingZone",
      "ShippingMethod",
      "ShippingRate",
      "ShippingWindowConfig",
      "ShippingSlot",
      "SlotBooking",
    ]) {
      expect(tableScope()[model]?.scope, `${model} should be instance-wide`).toBe("instance");
    }
  });

  it("a campaign is the shop's, like the price lists it competes with", () => {
    // A campaign that applied in one organisation only would mean two prices
    // for one product on one storefront — the same reason PriceList and
    // CustomerGroup stayed instance-wide in T33.5b.
    expect(tableScope().Campaign?.scope).toBe("instance");
    expect(tableScope().PriceList?.scope).toBe("instance");
    expect(tableScope().CustomerGroup?.scope).toBe("instance");
  });

  it("the audit log is the instance's, so a tenant cannot leave it", () => {
    expect(tableScope().AuditLog?.scope).toBe("instance");
  });
});
