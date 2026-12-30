import { describe, expect, it } from "vitest";
import { defineDashboardWidget } from "./define.js";
import { resolveConfig, validateConfig } from "./config-schema.js";
import type { DashboardWidgetDefinition, WidgetData } from "./types.js";

/** The AppError a thunk throws, for asserting its i18n key + params (M27). */
function thrown(fn: () => unknown): {
  messageKey?: string;
  messageParams?: Record<string, unknown>;
  messageTerms?: Record<string, unknown>;
} {
  try {
    fn();
  } catch (e) {
    return e as {
      messageKey?: string;
      messageParams?: Record<string, unknown>;
      messageTerms?: Record<string, unknown>;
    };
  }
  throw new Error("expected the call to throw");
}

const stat = async (): Promise<WidgetData> => ({ kind: "stat", value: 1 });

const plain = defineDashboardWidget({
  key: "plain.widget",
  title: "Plain",
  icon: "square",
  category: "system",
  capability: null,
  kind: "stat",
  sizes: ["S"],
  configurable: false,
  resolve: stat,
});

const configurable: DashboardWidgetDefinition = defineDashboardWidget({
  key: "users.count",
  title: "User count",
  icon: "users",
  category: "users",
  capability: "users:manage",
  kind: "stat",
  sizes: ["S", "M"],
  configurable: true,
  configSchema: {
    type: "object",
    properties: {
      role: { type: "string", enum: ["ADMIN", "CUSTOMER", "all"], default: "all" },
      limit: { type: "integer", minimum: 1, maximum: 100 },
    },
    additionalProperties: false,
  },
  defaultConfig: { role: "all" },
  resolve: stat,
});

describe("widget config validation (M19 T19.2)", () => {
  it("rejects config on a non-configurable widget (strict)", () => {
    expect(thrown(() => validateConfig(plain, { role: "ADMIN" })).messageKey).toBe(
      "dashboard.widget_no_config",
    );
    expect(validateConfig(plain, {})).toEqual({});
    expect(validateConfig(plain, null)).toEqual({});
  });

  it("merges a valid config over the defaults", () => {
    expect(validateConfig(configurable, { role: "ADMIN" })).toEqual({ role: "ADMIN" });
    expect(validateConfig(configurable, {})).toEqual({ role: "all" }); // default kept
    expect(validateConfig(configurable, { role: "CUSTOMER", limit: 10 })).toEqual({
      role: "CUSTOMER",
      limit: 10,
    });
  });

  it("rejects an out-of-enum, wrong-type, out-of-range, or unknown key", () => {
    // The message is keyed (dashboard.widget_config_invalid); the specific reason
    // travels as the `reason` term, a phrase of the catalogue.
    const reasonOf = (input: Record<string, unknown>) => {
      const err = thrown(() => validateConfig(configurable, input));
      expect(err.messageKey).toBe("dashboard.widget_config_invalid");
      return err.messageTerms?.reason;
    };
    expect(reasonOf({ role: "ROOT" })).toMatchObject({ key: "validation.value_rule.one_of" });
    expect(reasonOf({ role: 5 })).toBe("validation.value_rule.string");
    expect(reasonOf({ limit: 0 })).toEqual({
      key: "validation.value_rule.minimum",
      params: { limit: 1 },
    });
    expect(reasonOf({ limit: 999 })).toEqual({
      key: "validation.value_rule.maximum",
      params: { limit: 100 },
    });
    expect(reasonOf({ limit: 1.5 })).toBe("validation.value_rule.integer");
    expect(thrown(() => validateConfig(configurable, { nope: true })).messageKey).toBe(
      "dashboard.widget_unknown_config_option",
    );
  });

  it("resolveConfig is lenient — invalid stored values fall back to defaults", () => {
    // A schema drift (role now out of enum) must never throw at read time.
    expect(resolveConfig(configurable, { role: "GONE" })).toEqual({ role: "all" });
    expect(resolveConfig(configurable, { role: "ADMIN", limit: 3 })).toEqual({
      role: "ADMIN",
      limit: 3,
    });
    expect(resolveConfig(configurable, null)).toEqual({ role: "all" });
    expect(resolveConfig(plain, { anything: 1 })).toEqual({});
  });
});
