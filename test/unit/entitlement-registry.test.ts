import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ENTITLEMENTS,
  entitlementDefinition,
  entitlementKeys,
  isEntitlementKey,
  unknownEntitlementKeys,
} from "../../src/services/membership/entitlement-registry.js";

/**
 * The declared entitlements (M48 T48.2a AC1).
 *
 * The registry's whole job is that a typo cannot invent an entitlement, because
 * an entitlement no read path checks is a promise the server never keeps. These
 * are the boot-time guards that keep the declaration honest — the equivalent of
 * what `scoped-tables.test.ts` does for organisation scoping.
 */
describe("entitlement registry (M48 T48.2a)", () => {
  it("keys every entry under its own key, so a lookup cannot return a different one", () => {
    for (const [key, definition] of Object.entries(ENTITLEMENTS)) {
      expect(definition.key).toBe(key);
    }
  });

  it("gives every entitlement a description, because a plan's promise has to be legible", () => {
    for (const definition of Object.values(ENTITLEMENTS)) {
      expect(definition.description.trim().length).toBeGreaterThan(0);
    }
  });

  /**
   * Every surface, and the read path that enforces it (M63 T63.5 AC 1, AC 2).
   *
   * This replaced a hard-coded list of three surface NAMES. That list said a
   * key must belong to one of three words, which is not the claim the file's
   * header makes — the claim is that a key with no enforcement behind it is a
   * plan promising what the server never checks, and a word cannot enforce
   * anything. So each surface names a file, and the file must exist and must
   * mention what enforcing means for it.
   *
   * D63.6: a key merged ahead of its gate is the failure. This is what makes
   * adding one impossible without the other in the same change.
   */
  const SURFACE_READ_PATHS: Record<string, { file: string; applies: string[] }> = {
    content: {
      file: "src/services/content/content-read.service.ts",
      applies: ["isVisible(", "hiddenFieldKeys("],
    },
    media: {
      file: "src/services/content/album-download.service.ts",
      applies: ["isVisible("],
    },
    catalog: {
      file: "src/services/catalog/product-query.service.ts",
      applies: ["entitlementSql("],
    },
    // The fourth (M63 T63.5, #526). Shipping is where a member benefit stops
    // being about what somebody may READ and starts being about what an order
    // COSTS, so the token names the function that applies it rather than a
    // visibility predicate — the same discipline, a different verb.
    fulfilment: {
      file: "src/services/shipping/shipping.service.ts",
      applies: ["memberShipping("],
    },
  };

  it("every declared surface names a read path that enforces it", () => {
    const surfaces = [...new Set(Object.values(ENTITLEMENTS).map((d) => d.surface))].sort();
    // Both directions: a surface with no read path, and a read path for a
    // surface nothing declares.
    expect(surfaces).toEqual(Object.keys(SURFACE_READ_PATHS).sort());

    for (const [surface, path] of Object.entries(SURFACE_READ_PATHS)) {
      const full = join(import.meta.dirname, "../..", path.file);
      expect(existsSync(full), `${surface}: ${path.file} does not exist`).toBe(true);
      const source = readFileSync(full, "utf8");
      for (const token of path.applies) {
        expect(source, `${surface}: ${path.file} does not ${token}`).toContain(token);
      }
    }
  });

  it("recognises a declared key and refuses everything else", () => {
    expect(isEntitlementKey("content.read")).toBe(true);
    expect(isEntitlementKey("content.raed")).toBe(false);
    // Not a way past the registry: `Object.hasOwn` rather than `in`, so an
    // inherited property name is not mistaken for a declared entitlement.
    expect(isEntitlementKey("toString")).toBe(false);
    expect(isEntitlementKey("constructor")).toBe(false);
  });

  it("returns the offenders rather than a boolean, so a mistyped key can be named", () => {
    expect(unknownEntitlementKeys(["content.read", "nope", "media.download", "also.nope"])).toEqual(
      ["nope", "also.nope"],
    );
    expect(unknownEntitlementKeys(entitlementKeys())).toEqual([]);
  });

  it("resolves a definition only for a declared key", () => {
    expect(entitlementDefinition("album.download")?.surface).toBe("media");
    expect(entitlementDefinition("album.downlaod")).toBeUndefined();
  });
});
