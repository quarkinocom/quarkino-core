import { LAYERS, MODULE_DOMAINS } from "../../scripts/deps/owners.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * 🔒 `identityApi.signIn` cannot be reached from an HTTP route of the core
 * (M81 T81.11, Definition of Done).
 *
 * It answers an account for a `(provider, subject)` on the caller's word. A
 * module that verified the provider's signature may give that word; a route of
 * the core that took a subject from a request would be a way into any account.
 * So the function is exported by one file of the kernel's public entry, and
 * that entry is imported by modules and by tests, never by the kernel's own
 * routes, controllers or services.
 *
 * One service of the core calls it, and is held to what a module is held to
 * (M81 T81.22): the Google door, which has verified Google's signature on the
 * token in its hands and names the subject that token carries. The last case
 * below reads that off its source.
 *
 * Two walks, because one is not enough: who imports the service that holds
 * the function, and who imports the public entry that hands it out. A count
 * would be satisfied by the wrong two files, so the importers are named.
 */

const tracked = (): string[] =>
  execFileSync("git", ["ls-files", "src", "test"], { encoding: "utf8" })
    .split("\n")
    .filter((file) => /\.(ts|mts)$/.test(file) && !file.startsWith("src/generated/"));

const FILES = tracked();
const SOURCE = new Map(FILES.map((file) => [file, readFileSync(file, "utf8")]));

/** Every file with an import (static, dynamic or re-export) whose path ends in `suffix`. */
function importersOf(suffix: string): string[] {
  const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?:from|import\\()\\s*["'][^"']*${escaped}["']`);
  return FILES.filter((file) => pattern.test(SOURCE.get(file)!)).sort();
}

// Without the `services/` segment: a file under `src/services` imports it as
// `../identity/identity.service.js`, and the longer suffix could not see that
// (M81 T81.22 found it with the first importer that lives there).
const SERVICE = "identity/identity.service.js";
const PUBLIC_ENTRY = "kernel/public/identities.js";

/**
 * A file of a module (first-party or a fixture), or a test. A module's files
 * are its folder under `src/modules/` and its domain folders in the layers
 * (`scripts/deps/owners.ts`): `src/services/chat-bots/` is the `chat_bots`
 * module's, which verifies a messenger's webhook before it names a subject
 * (M81 T81.16).
 */
const MODULE_DOMAIN_FILE = new RegExp(
  `^src/(?:${LAYERS.join("|")})/(?:${Object.values(MODULE_DOMAINS).flat().join("|")})/`,
);
const isModuleOrTest = (file: string): boolean =>
  file.startsWith("test/") ||
  MODULE_DOMAIN_FILE.test(file) ||
  (/^src\/modules\/[^/]+\//.test(file) && !file.startsWith("src/modules/kernel/"));

describe("who can reach identityApi.signIn", () => {
  it("the scan reads the tree: it finds the files that are known to import each of the two", () => {
    // Reach before verdict: a pattern that matched nothing would pass every
    // assertion below.
    expect(importersOf(SERVICE)).toContain("src/modules/kernel/public/identities.ts");
    expect(importersOf(PUBLIC_ENTRY)).toContain("test/integration/identity-api.test.ts");
    expect(FILES.length).toBeGreaterThan(1000);
  });

  it("`signInByIdentity` is named in the service that defines it, in the public entry and in the Google door, and nowhere else", () => {
    const naming = FILES.filter(
      (file) => file.startsWith("src/") && /\bsignInByIdentity\b/.test(SOURCE.get(file)!),
    ).sort();
    expect(naming).toEqual([
      "src/modules/kernel/public/identities.ts",
      // M81 T81.22: the Google door. It verifies the token itself; see below.
      "src/services/auth/google-auth.service.ts",
      "src/services/identity/identity.service.ts",
    ]);
  });

  it("the service is imported by the public entry, by the Google door, and by the controller that reads and unlinks, which imports no sign-in", () => {
    const importers = importersOf(SERVICE).filter((file) => file.startsWith("src/"));
    expect(importers).toEqual([
      "src/controllers/account/identity.controller.ts",
      "src/modules/kernel/public/identities.ts",
      "src/services/auth/google-auth.service.ts",
    ]);
    const controller = SOURCE.get("src/controllers/account/identity.controller.ts")!;
    const imported = /import\s*\{([^}]*)\}\s*from\s*["'][^"']*identity\.service\.js["']/
      .exec(controller)![1]!
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .sort();
    expect(imported).toEqual(["listMyIdentities", "unlinkIdentity"]);
    // And not by a namespace import, which the list above could not see.
    expect(controller).not.toMatch(/import\s*\*\s*as\s+\w+\s+from\s*["'][^"']*identity\.service/);
  });

  it("the public entry is imported by modules and by tests only: no route, controller or service of the core", () => {
    const importers = importersOf(PUBLIC_ENTRY);
    const core = importers.filter((file) => !isModuleOrTest(file));
    expect(core).toEqual([]);
  });

  it("🔒 the Google door names one subject, the one in the token it verified, under one provider (M81 T81.22)", () => {
    // What makes this importer different from a route that took a subject from
    // a request: the only reference it ever builds is
    // `{ provider: google, subject: <verified token>.sub }`, and the token is
    // verified in the function that calls the one that builds it.
    const door = SOURCE.get("src/services/auth/google-auth.service.ts")!;
    const references = [...door.matchAll(/\{\s*provider:[^}]*\}/g)].map((match) =>
      match[0].replace(/\s+/g, " "),
    );
    expect(references).toEqual([
      "{ provider: GOOGLE_IDENTITY_PROVIDER.key, subject: googlePayload.sub }",
    ]);
    // Every call into the identity service passes that reference and no other.
    const calls = [
      ...door.matchAll(/\b(findByIdentity|signInByIdentity|linkIdentity)\(([^)]*)\)/g),
    ];
    expect(calls.map((call) => call[1]).sort()).toEqual([
      "findByIdentity",
      "linkIdentity",
      "signInByIdentity",
    ]);
    for (const call of calls) expect(call[2], call[0]).toMatch(/(^|,\s*)ref(,|$)/);
    // And the payload is Google's own answer to the token, in the same file.
    expect(door).toMatch(/const googlePayload = await verifyGoogleIdToken\(params\.idToken\);/);
    expect(door.match(/\bgooglePayload\s*=/g)).toHaveLength(1);
  });
});
