import { describe, expect, it } from "vitest";
import {
  normalizeUgcConfig,
  readUgcConfig,
  normalizeContentTypeConfig,
} from "../../src/models/content/content-relations.config.js";
import {
  resolveUgcConfig,
  resolveCollectionPlan,
  initialPostStatus,
} from "../../src/services/ugc/ugc-config.service.js";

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

// T24.2 — the config validation, two-level resolve, and the pure collection plan.

describe("normalizeUgcConfig (T24.2)", () => {
  it("accepts a full valid config and keeps the matrix", () => {
    const cfg = normalizeUgcConfig({
      enabled: true,
      moderation: "auto",
      maxDepth: 4,
      rating: { enabled: true, scale: 10, required: true },
      fields: { name: "required", email: "optional", mobile: "off", text: "required" },
    });
    expect(cfg.enabled).toBe(true);
    expect(cfg.moderation).toBe("auto");
    expect(cfg.maxDepth).toBe(4);
    expect(cfg.rating).toEqual({ enabled: true, scale: 10, required: true });
    expect(cfg.fields.name).toBe("required");
    expect(cfg.fields.email).toBe("optional");
    expect(cfg.fields.title).toBe("off"); // default for an unspecified field
  });

  it("rejects text:off, an unknown field, a bad requirement, maxDepth out of range, scale < 2", () => {
    expect(throwKey(() => normalizeUgcConfig({ fields: { text: "off" } }))).toBe(
      "config.ugc_field_text_not_off",
    );
    // Dynamic (interpolated) messages are keyed too (M27 T27.9b).
    expect(throwKey(() => normalizeUgcConfig({ fields: { nope: "required" } }))).toBe(
      "config.ugc_field_unknown",
    );
    expect(throwKey(() => normalizeUgcConfig({ fields: { name: "sometimes" } }))).toBe(
      "config.ugc_field_invalid_value",
    );
    expect(throwKey(() => normalizeUgcConfig({ maxDepth: 6 }))).toBe(
      "config.config_ugc_maxdepth_must_be_an",
    );
    expect(throwKey(() => normalizeUgcConfig({ maxDepth: 0 }))).toBe(
      "config.config_ugc_maxdepth_must_be_an",
    );
    expect(throwKey(() => normalizeUgcConfig({ rating: { scale: 1 } }))).toBe(
      "config.config_ugc_rating_scale_must_be",
    );
    expect(throwKey(() => normalizeUgcConfig({ moderation: "sometimes" }))).toBe(
      "config.ugc_moderation_enum",
    );
  });

  it("round-trips through the aggregate content-type config normalize", () => {
    const cfg = normalizeContentTypeConfig({
      ugc: { enabled: true, fields: { text: "required" } },
    });
    expect(cfg.ugc?.enabled).toBe(true);
  });

  it("readUgcConfig is tolerant — a garbage row yields defaults, never throws", () => {
    const cfg = readUgcConfig({ enabled: true, maxDepth: 99, fields: { text: "boom" } });
    expect(cfg.enabled).toBe(true);
    expect(cfg.maxDepth).toBe(3); // out-of-range dropped → default
    expect(cfg.fields.text).toBe("required"); // invalid value dropped → default
  });
});

describe("resolveUgcConfig — two-level (T24.2)", () => {
  const typeConfig = {
    ugc: normalizeUgcConfig({
      enabled: true,
      perEntryOverride: false,
      moderation: "manual",
      fields: { text: "required", email: "required" },
    }),
  };

  it("returns null for a non-UGC type", () => {
    expect(resolveUgcConfig({})).toBeNull();
    expect(resolveUgcConfig({ ugc: { enabled: false } })).toBeNull();
  });

  it("perEntryOverride:false ignores an entry override (type default wins)", () => {
    const resolved = resolveUgcConfig(typeConfig, { moderation: "auto" });
    expect(resolved?.moderation).toBe("manual");
  });

  it("perEntryOverride:true merges only the entry's specified keys", () => {
    const withOverride = {
      ugc: normalizeUgcConfig({
        enabled: true,
        perEntryOverride: true,
        moderation: "manual",
        fields: { text: "required", email: "required" },
      }),
    };
    const resolved = resolveUgcConfig(withOverride, {
      moderation: "auto",
      fields: { email: "off" },
    });
    expect(resolved?.moderation).toBe("auto"); // overridden
    expect(resolved?.fields.email).toBe("off"); // single field flipped
    expect(resolved?.fields.text).toBe("required"); // untouched key kept
    expect(resolved?.perEntryOverride).toBe(true); // not overridable by an entry
  });
});

describe("initialPostStatus (T24.2)", () => {
  it("auto ⇒ APPROVED, manual ⇒ PENDING", () => {
    expect(initialPostStatus(normalizeUgcConfig({ moderation: "auto" }))).toBe("APPROVED");
    expect(initialPostStatus(normalizeUgcConfig({ moderation: "manual" }))).toBe("PENDING");
  });
});

describe("resolveCollectionPlan (T24.2)", () => {
  const config = normalizeUgcConfig({
    enabled: true,
    requireLogin: false,
    allowGuests: true,
    allowUserReplies: true,
    rating: { enabled: true, scale: 5, required: true },
    fields: { name: "required", email: "required", mobile: "optional", text: "required" },
  });

  it("a guest gets the raw matrix with nothing pre-filled + may post", () => {
    const plan = resolveCollectionPlan(config, {});
    const byKey = Object.fromEntries(plan.fields.map((f) => [f.key, f]));
    expect(byKey.name?.prefilled).toBe(false);
    expect(byKey.email?.requirement).toBe("required");
    expect(plan.canPost).toBe(true);
    expect(plan.rating.required).toBe(true);
  });

  it("a logged-in viewer's name/email/mobile are pre-filled from the account", () => {
    const plan = resolveCollectionPlan(config, {
      userId: "u1",
      firstName: "Jane",
      lastName: "Roe",
      email: "jane@x.com",
      phone: "+3912345",
    });
    const byKey = Object.fromEntries(plan.fields.map((f) => [f.key, f]));
    expect(byKey.name).toMatchObject({ prefilled: true, value: "Jane Roe" });
    expect(byKey.email).toMatchObject({ prefilled: true, value: "jane@x.com" });
    expect(byKey.mobile).toMatchObject({ prefilled: true, value: "+3912345" });
  });

  it("requireLogin blocks a guest with a reason; submit closed blocks everyone", () => {
    const loginOnly = normalizeUgcConfig({
      enabled: true,
      requireLogin: true,
      fields: { text: "required" },
    });
    const guest = resolveCollectionPlan(loginOnly, {});
    expect(guest.canPost).toBe(false);
    expect(guest.denyReason).toBe("login_required");
    expect(resolveCollectionPlan(loginOnly, { userId: "u1" }).canPost).toBe(true);

    const closed = normalizeUgcConfig({
      enabled: true,
      submitActive: false,
      fields: { text: "required" },
    });
    expect(resolveCollectionPlan(closed, { userId: "u1" }).canPost).toBe(false);
    expect(resolveCollectionPlan(closed, { userId: "u1" }).denyReason).toBe("submit_closed");
  });

  it("guests-not-allowed (but login not required) blocks a guest", () => {
    const membersOnly = normalizeUgcConfig({
      enabled: true,
      allowGuests: false,
      fields: { text: "required" },
    });
    expect(resolveCollectionPlan(membersOnly, {}).denyReason).toBe("guests_not_allowed");
    expect(resolveCollectionPlan(membersOnly, { userId: "u1" }).canPost).toBe(true);
  });

  it("canReply follows allowUserReplies, but an admin may always reply", () => {
    const noReplies = normalizeUgcConfig({
      enabled: true,
      allowUserReplies: false,
      fields: { text: "required" },
    });
    expect(resolveCollectionPlan(noReplies, { userId: "u1" }).canReply).toBe(false);
    expect(resolveCollectionPlan(noReplies, { userId: "a1", isAdmin: true }).canReply).toBe(true);
  });
});
