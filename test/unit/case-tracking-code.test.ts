import { describe, expect, it } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import { generateTrackingCode } from "../../src/repositories/case/case.repository.js";
import { CAPABILITIES } from "../../src/services/authz/capabilities.js";

// T22.1 — the tracking-code generator + the new cases:manage capability.

describe("case tracking code (T22.1)", () => {
  it("formats as <PREFIX>-XXXXXXXX from an unambiguous alphabet", () => {
    const code = generateTrackingCode("CASE");
    expect(code).toMatch(/^CASE-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
  });

  it("is effectively unique across many draws", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i += 1) seen.add(generateTrackingCode("X"));
    expect(seen.size).toBe(2000);
  });
});

describe("cases:manage capability (T22.1)", () => {
  it("is a registered capability", () => {
    expect(CAPABILITIES).toContain("cases:manage");
  });
  it("belongs to SUPPORT and SUPER_ADMIN, not EDITOR/FULFILLMENT", () => {
    expect(capabilitiesOfSystemRole("support")).toContain("cases:manage");
    expect(capabilitiesOfSystemRole("super_admin")).toContain("cases:manage"); // SUPER_ADMIN
    expect(capabilitiesOfSystemRole("editor")).not.toContain("cases:manage");
    expect(capabilitiesOfSystemRole("fulfillment")).not.toContain("cases:manage");
  });
});
