import { describe, expect, it } from "vitest";
import { readSourceWithoutComments, sourceFiles } from "./org-scope-predicates.js";
import { shippedSettings } from "../../helpers/shipped-settings.js";
import { PUBLIC_SETTING_KEYS } from "../../../src/services/settings/public-settings.js";
import { secretSettingKeys } from "../../../src/services/settings/secret-settings.js";

/**
 * The public boundary is declared, and the declaration matches the seed (#810).
 *
 * 🔴 `GET /settings/` and `GET /config/` served `findMany({ where: { isPublic:
 * true } })`, and `isPublic` is an ordinary writable property of the admin PATCH
 * body. So the boundary between the instance's private configuration and the
 * storefront's boot payload was a column, and any admin holding
 * `settings:manage` could move a row across it. Measured: one PATCH put an
 * auto-provisioned instance secret's stored envelope into both anonymous reads.
 *
 * `PUBLIC_SETTING_KEYS` is the authority now and `isPublic` is a hint. This rule
 * is what keeps the authority true, and it is written as a pin rather than a
 * derivation on purpose: if it computed the list from the seed it would agree
 * with the seed by construction, and a key that became public by accident would
 * be published and pass. Two lists that must be edited together, with a failure
 * naming the key, is the whole mechanism.
 */

/** Every key the install publishes: the shipped rows with `isPublic`. */
async function seededPublicKeys(): Promise<string[]> {
  return (await shippedSettings()).filter((row) => row.isPublic).map((row) => row.key);
}

describe("the public settings allowlist (#810)", () => {
  it("names exactly the keys the seed publishes", async () => {
    expect([...PUBLIC_SETTING_KEYS].sort()).toEqual(await seededPublicKeys());
  });

  it("names no secret", () => {
    // Belt and braces on `isPubliclyReadable`, which refuses a secret whatever
    // the list says. This is the earlier warning: the list is edited by whoever
    // adds a storefront field, the secret registry by whoever adds a secret, and
    // the day those two are the same key nobody will be looking at both files.
    expect(PUBLIC_SETTING_KEYS.filter((key) => secretSettingKeys().includes(key))).toEqual([]);
  });

  it("is the only thing the public read trusts", () => {
    // The repository takes the allowlist as a REQUIRED argument, so a second
    // caller of the public read cannot be written without naming a set. This
    // asserts the shape survives — a default value would quietly restore the
    // defect for every future caller.
    const repo = readSourceWithoutComments("src/repositories/settings/setting.repository.ts");
    expect(repo).toMatch(/export function listPublicSettings\(allowedKeys: readonly string\[\]\)/);
    expect(repo).toContain("key: { in: [...allowedKeys] }");
  });

  it("has exactly one caller, and it passes the allowlist", () => {
    const callers = sourceFiles()
      .filter((file) => file !== "src/repositories/settings/setting.repository.ts")
      .filter((file) => /\blistPublicSettings\s*\(/.test(readSourceWithoutComments(file)));
    expect(callers).toEqual(["src/services/settings/settings.service.ts"]);
    expect(readSourceWithoutComments("src/services/settings/settings.service.ts")).toContain(
      "listPublicSettings(publiclyReadableKeys())",
    );
  });
});
