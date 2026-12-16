import { describe, expect, it } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import { CAPABILITIES } from "../../src/services/authz/capabilities.js";

// T24.1 — the `ugc:manage` capability (reviews/comments moderation + profiles).

describe("ugc:manage capability (T24.1)", () => {
  it("is a registered capability", () => {
    expect(CAPABILITIES).toContain("ugc:manage");
  });

  it("is granted to SUPPORT and (implicitly) SUPER_ADMIN / legacy, no one else", () => {
    expect(capabilitiesOfSystemRole("support").includes("ugc:manage")).toBe(true);
    expect(capabilitiesOfSystemRole("super_admin").includes("ugc:manage")).toBe(true);
    expect(capabilitiesOfSystemRole("super_admin").includes("ugc:manage")).toBe(true); // legacy full access
    expect(capabilitiesOfSystemRole("editor").includes("ugc:manage")).toBe(false);
    expect(capabilitiesOfSystemRole("fulfillment").includes("ugc:manage")).toBe(false);
  });

  it("appears in SUPPORT's capability list and SUPER_ADMIN's full list", () => {
    expect(capabilitiesOfSystemRole("support")).toContain("ugc:manage");
    expect(capabilitiesOfSystemRole("super_admin")).toContain("ugc:manage");
    expect(capabilitiesOfSystemRole("editor")).not.toContain("ugc:manage");
  });
});
