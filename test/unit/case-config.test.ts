import { describe, expect, it } from "vitest";
import {
  normalizeCaseConfig,
  type CaseTypeConfig,
} from "../../src/models/content/content-relations.config.js";
import {
  assertStatusAllowed,
  assertTransition,
  isTerminalStatus,
  resolveCaseConfig,
  statusAfterSubmit,
} from "../../src/services/case/case-config.service.js";

/** The i18n messageKey of the AppError a thunk throws (M27 — static messages are
 * keyed; dynamic template-literal messages still carry their English text). */
function throwKey(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { messageKey?: string }).messageKey;
  }
  throw new Error("expected the call to throw");
}

// T22.2 — the case config validation + the pure status guards.

const base = {
  enabled: true,
  statuses: ["draft", "submitted", "under_review", "approved", "rejected"],
  initialStatus: "draft",
  terminalStatuses: ["approved", "rejected"],
};

describe("normalizeCaseConfig (T22.2)", () => {
  it("accepts a well-formed config", () => {
    const cfg = normalizeCaseConfig({
      ...base,
      label: "Case",
      formSlug: "intake",
      transitions: { draft: ["submitted"], submitted: ["under_review"] },
      requiredDocTypes: [{ key: "identity", label: "ID", required: true }],
      guestTracking: true,
    });
    expect(cfg.initialStatus).toBe("draft");
    expect(cfg.requiredDocTypes).toHaveLength(1);
    expect(cfg.guestTracking).toBe(true);
  });

  it("rejects empty statuses / initial not in statuses / bad status key", () => {
    expect(
      throwKey(() => normalizeCaseConfig({ enabled: true, statuses: [], initialStatus: "x" })),
    ).toBe("config.config_case_statuses_must_be_a");
    expect(throwKey(() => normalizeCaseConfig({ ...base, initialStatus: "nope" }))).toBe(
      "config.case_initial_status_unknown",
    );
    expect(
      throwKey(() => normalizeCaseConfig({ ...base, statuses: ["Draft"], initialStatus: "Draft" })),
    ).toBe("config.case_status_invalid");
  });

  it("rejects transitions / terminal / doc types that reference unknown statuses/keys", () => {
    // Dynamic (interpolated) config messages are keyed (M27 T27.9b).
    expect(
      throwKey(() => normalizeCaseConfig({ ...base, transitions: { ghost: ["draft"] } })),
    ).toBe("config.case_transition_unknown_from");
    expect(
      throwKey(() => normalizeCaseConfig({ ...base, transitions: { draft: ["ghost"] } })),
    ).toBe("config.case_transition_unknown_to");
    expect(throwKey(() => normalizeCaseConfig({ ...base, terminalStatuses: ["ghost"] }))).toBe(
      "config.case_terminal_status_unknown",
    );
    expect(
      throwKey(() =>
        normalizeCaseConfig({ ...base, requiredDocTypes: [{ key: "Bad Key", label: "x" }] }),
      ),
    ).toBe("config.case_doc_type_invalid_key");
  });
});

describe("case status guards (T22.2)", () => {
  const cfg = normalizeCaseConfig({
    ...base,
    transitions: { draft: ["submitted"], submitted: ["under_review", "rejected"] },
  }) as CaseTypeConfig;

  it("resolveCaseConfig returns null unless enabled", () => {
    expect(resolveCaseConfig({ case: { ...base, enabled: false } })).toBeNull();
    expect(resolveCaseConfig({ case: base })?.initialStatus).toBe("draft");
    expect(resolveCaseConfig({})).toBeNull();
  });

  it("assertStatusAllowed rejects an unknown status", () => {
    expect(throwKey(() => assertStatusAllowed(cfg, "ghost"))).toBe("case.invalid_status");
    expect(() => assertStatusAllowed(cfg, "approved")).not.toThrow();
  });

  it("assertTransition honors the guided flow", () => {
    expect(() => assertTransition(cfg, "draft", "submitted")).not.toThrow();
    expect(throwKey(() => assertTransition(cfg, "draft", "approved"))).toBe(
      "case.invalid_transition",
    );
    expect(() => assertTransition(cfg, "submitted", "rejected")).not.toThrow();
  });

  it("statusAfterSubmit follows the transition from initial", () => {
    expect(statusAfterSubmit(cfg)).toBe("submitted");
    // with no transitions → the next status in the list
    const flat = normalizeCaseConfig(base);
    expect(statusAfterSubmit(flat)).toBe("submitted");
  });

  it("isTerminalStatus reads the configured terminal set", () => {
    expect(isTerminalStatus(cfg, "approved")).toBe(true);
    expect(isTerminalStatus(cfg, "draft")).toBe(false);
  });
});
