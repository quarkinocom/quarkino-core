import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
// Read flags live — the shared test Redis would otherwise serve a stale map
// across cases (the standing cache gotcha; resetDatabase doesn't clear Redis).
vi.mock("../../src/lib/cache/feature-flags-cache.js", () => ({
  getCachedFeatureStates: async () => null,
  setCachedFeatureStates: async () => {},
  bustFeatureStatesCache: async () => {},
  FEATURE_FLAGS_TTL_SECONDS: 30,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const svc = await import("../../src/services/features/feature-flags.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

describe("feature flags service (M23 T23.2)", () => {
  afterAll(async () => {
    await resetDatabase();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function actor() {
    const u = await prisma.user.create({
      data: {
        email: `a-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, "super_admin");
    await giveSystemRole(u.id, "super_admin");
    return { id: u.id };
  }

  it("resolves registry defaults when no rows exist (opt-out: all default on)", async () => {
    const states = await svc.getFeatureStates();
    expect(states.content).toBe(true); // core
    expect(states.cases).toBe(true); // optional, default on
    expect(states.catalog).toBe(true); // optional, default on
    expect(await svc.isFeatureEnabled("catalog")).toBe(true);
    expect(await svc.isFeatureEnabled("nope")).toBe(false);
  });

  it("forces core features on even if a stored row says otherwise", async () => {
    await prisma.featureFlag.create({ data: { key: "content", enabled: false } });
    expect(await svc.isFeatureEnabled("content")).toBe(true);
    expect((await svc.getFeatureStates()).content).toBe(true);
  });

  it("enforces the dependency graph on enable", async () => {
    const a = await actor();
    // Tear down the commerce chain (dependents before deps), incl. catalog.
    for (const k of ["checkout", "coupons", "cart", "catalog"]) await svc.setFeature(k, false, a);
    // cart needs catalog (now off) → 409
    await expect(svc.setFeature("cart", true, a)).rejects.toMatchObject({ statusCode: 409 });
    await svc.setFeature("catalog", true, a);
    await svc.setFeature("cart", true, a);
    // checkout needs cart + shipping; shipping is still on → succeeds
    const res = await svc.setFeature("checkout", true, a);
    expect(res.enabled).toBe(true);
    expect(await svc.isFeatureEnabled("checkout")).toBe(true);
  });

  it("refuses to disable a feature with active dependents, and any core feature", async () => {
    const a = await actor();
    // cart has active dependents (checkout + coupons, both default-on) → 409
    await expect(svc.setFeature("cart", false, a)).rejects.toMatchObject({ statusCode: 409 });
    // disable the dependents first, then cart works
    await svc.setFeature("checkout", false, a);
    await svc.setFeature("coupons", false, a);
    expect((await svc.setFeature("cart", false, a)).enabled).toBe(false);
    // core can never be disabled
    await expect(svc.setFeature("content", false, a)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("refuses to disable two_factor while an admin role policy = required", async () => {
    const a = await actor();
    await prisma.setting.create({
      data: {
        key: "two_factor_policy",
        group: "security",
        label: "2FA policy",
        type: "TEXTAREA",
        value: JSON.stringify({ super_admin: "required" }),
      },
    });
    await expect(svc.setFeature("two_factor", false, a)).rejects.toMatchObject({ statusCode: 409 });
    // relax the policy → now it disables
    await prisma.setting.update({
      where: { key: "two_factor_policy" },
      data: { value: JSON.stringify({ super_admin: "optional" }) },
    });
    expect((await svc.setFeature("two_factor", false, a)).enabled).toBe(false);
  });

  it("writes an audit row + fires admin.feature_toggled on a successful toggle", async () => {
    const a = await actor();
    // newsletter has no dependents → a clean leaf toggle
    await svc.setFeature("newsletter", false, a);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "admin.feature_toggled",
      expect.objectContaining({ key: "newsletter", state: "disabled" }),
      expect.anything(),
    );
    expect(
      await prisma.auditLog.count({
        where: { action: "feature.disabled", targetId: "newsletter" },
      }),
    ).toBe(1);
  });

  it("bulk-sets in dependency order with per-key partial success", async () => {
    const a = await actor();
    // tear the cart chain down (dependents first), then re-enable dep + dependent together
    await svc.setFeature("checkout", false, a);
    await svc.setFeature("coupons", false, a);
    await svc.setFeature("cart", false, a);
    const ok = await svc.setFeatures({ cart: true, catalog: true }, a);
    expect(ok.every((r) => r.ok)).toBe(true);
    expect(await svc.isFeatureEnabled("cart")).toBe(true);

    // a core disable fails individually; the valid one still applies
    const mixed = await svc.setFeatures({ content: false, newsletter: false }, a);
    expect(mixed.find((r) => r.key === "content")?.ok).toBe(false);
    expect(mixed.find((r) => r.key === "newsletter")?.ok).toBe(true);
  });
  describe("putting a flag back as it was stored (#1327)", () => {
    const row = (key: string) => prisma.featureFlag.findUnique({ where: { key } });

    it("deletes the row where there was none, so the feature follows its default again", async () => {
      const a = await actor();
      await svc.setFeature("newsletter", false, a);
      expect(await row("newsletter")).toMatchObject({ enabled: false });

      await svc.restoreFeatureFlag("newsletter", null, a);
      expect(await row("newsletter")).toBeNull();
      expect(await svc.isFeatureEnabled("newsletter")).toBe(true);
      const audit = await prisma.auditLog.findFirst({
        where: { targetType: "feature", targetId: "newsletter" },
        orderBy: { createdAt: "desc" },
      });
      expect(audit).toMatchObject({
        action: "feature.enabled",
        metadata: { restored: true, stored: null },
      });
    });

    it("writes the row back as it was where there was one", async () => {
      const a = await actor();
      await svc.setFeature("newsletter", false, a);
      await svc.setFeature("newsletter", true, a);
      await svc.restoreFeatureFlag("newsletter", false, a);
      expect(await row("newsletter")).toMatchObject({ enabled: false });
    });

    it("holds a feature that is running to the rules a toggle is held to", async () => {
      const a = await actor();
      for (const k of ["checkout", "coupons", "cart", "catalog"]) await svc.setFeature(k, false, a);
      // Back to its default, on, while what it depends on is off: refused, and the row stays.
      await expect(svc.restoreFeatureFlag("cart", null, a)).rejects.toMatchObject({
        statusCode: 409,
      });
      expect(await row("cart")).toMatchObject({ enabled: false });
      // To the state it is in already asks nothing.
      await prisma.featureFlag.delete({ where: { key: "checkout" } });
      await prisma.featureFlag.create({ data: { key: "checkout", enabled: false } });
      await svc.restoreFeatureFlag("checkout", false, a);
      expect(await row("checkout")).toMatchObject({ enabled: false });
    });

    it("refuses a key no unit known here declares", async () => {
      await expect(svc.restoreFeatureFlag("nope", null, await actor())).rejects.toMatchObject({
        statusCode: 404,
      });
    });

    it("restores a feature of a module that is known and off, which a toggle refuses", async () => {
      const a = await actor();
      const { composeUnits } = await import("../../src/modules/composition.js");
      const { runInComposition } = await import("../../src/modules/composed.js");
      const { selectModules } = await import("../../src/modules/selection.js");
      const selection = selectModules("all");
      const kernelOnly = composeUnits([selection.kernel], selection.known);
      await prisma.featureFlag.create({ data: { key: "reviews", enabled: true } });

      await runInComposition(kernelOnly, async () => {
        await expect(svc.setFeature("reviews", false, a)).rejects.toMatchObject({
          statusCode: 404,
        });
        await svc.restoreFeatureFlag("reviews", false, a);
        expect(await row("reviews")).toMatchObject({ enabled: false });
        await svc.restoreFeatureFlag("reviews", null, a);
        expect(await row("reviews")).toBeNull();
      });
    });
  });
});
