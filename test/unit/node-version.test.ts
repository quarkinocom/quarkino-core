import { describe, expect, it } from "vitest";
import {
  isSupported,
  nodeRequirement,
  runningMajor,
  wrongNodeMessage,
} from "../../scripts/node-version.js";

/**
 * The runtime declaration, and the drift between its two copies (#754).
 *
 * `.nvmrc` and `package.json`'s `engines.node` are two statements of one fact.
 * Neither was enforced, and the wrong major does not present as a version
 * error — it presents as five failing tests in three files that have nothing
 * to do with the change under test, none of which is actually broken.
 *
 * The refusal itself is verified by RUNNING it on the wrong Node and reading
 * what it prints, which no assertion here can do. What this file holds is the
 * part a test can hold: that the two declarations still agree, and that the
 * predicate answers correctly on either side of the boundary.
 */
describe("the declared Node version (#754)", () => {
  it("has two declarations, and they agree", () => {
    // `nodeRequirement` throws naming both when they do not — so this is the
    // drift check, and the expectations below are its readout.
    const requirement = nodeRequirement();
    expect(requirement.nvmrc).toBe(requirement.minimumMajor);
    expect(requirement.engines).toContain(String(requirement.nvmrc));
  });

  it("is the version this suite is running on — otherwise nothing here is measuring the truth", () => {
    const requirement = nodeRequirement();
    expect(
      isSupported(runningMajor(), requirement),
      `this suite is running on ${process.version}, which the repository does not declare`,
    ).toBe(true);
  });

  it("answers on both sides of the boundary", () => {
    const requirement = { nvmrc: 24, engines: ">=24.0.0", minimumMajor: 24 } as const;
    expect(isSupported(runningMajor("v23.11.0"), requirement)).toBe(false);
    expect(isSupported(runningMajor("v24.0.0"), requirement)).toBe(true);
    expect(isSupported(runningMajor("v25.1.0"), requirement)).toBe(true);
    expect(isSupported(runningMajor("not a version"), requirement)).toBe(false);
  });

  it("says the running version, the requirement and where it is declared", () => {
    // Not the wording — the three facts a reader needs in order to act. The
    // wording was checked by running it.
    const message = wrongNodeMessage("v22.14.0", {
      nvmrc: 24,
      engines: ">=24.0.0",
      minimumMajor: 24,
    });
    expect(message).toContain("v22.14.0");
    expect(message).toContain("Node 24");
    expect(message).toContain(".nvmrc");
    expect(message).toContain("nvm use");
  });
});
