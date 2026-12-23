import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mockNotify = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: mockNotify }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { getTranslationProvider, addTestTranslationProvider, removeTestTranslationProvider } =
  await import("../../src/services/automation/providers/registry.js");
const { ProviderError, PROVIDER_ERROR_CLASSES, AUTOMATION_UNAVAILABLE_CLASSES } =
  await import("../../src/services/automation/providers/types.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { invokeProvider } = await import("../../src/services/automation/invoke.js");
const { providerBreakerStatus } =
  await import("../../src/services/automation/provider-health.service.js");
const { BREAKER_THRESHOLD_KEY } = await import("../../src/services/automation/settings.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");
const { upsertSetting } = await import("../../src/repositories/settings/setting.repository.js");

import type { UsagePurpose } from "../../src/services/automation/usage.service.js";
import type {
  ProviderErrorClass,
  TranslateBatchResult,
} from "../../src/services/automation/providers/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Provider fallback on M41's shape (M61 T61.3, #460).
 *
 * The behaviours that keep an uncapped spend surface honest:
 *
 *  - only an UNAVAILABLE class tries the next provider (D61.3) — a refusal
 *    handed to a second vendor pays twice for the same answer;
 *  - EVERY attempt is a ledger row, so a failover's true cost is visible;
 *  - an open breaker is skipped without paying, the alert fires once, and
 *    recovery is a probe;
 *  - a caller sees the same error shapes it always did.
 *
 * The vendor adapters are faked at the ADAPTER level (unlike the seam test,
 * which fakes fetch): the subject here is `invokeProvider`'s routing, and the
 * adapter contract is the seam it routes through.
 */
describe("automation provider fallback (T61.3)", () => {
  /** Per-key behaviour, swapped per test. Each fake counts its own calls. */
  const behaviours = new Map<string, () => TranslateBatchResult>();
  const calls = new Map<string, number>();

  const ok = (text: string): (() => TranslateBatchResult) => {
    return () => ({
      items: [{ key: "title", text }],
      // Half a million units so the derived cost is comfortably non-zero in
      // minor units at either configured price.
      usage: { units: 500_000, unitKind: "characters" as const },
    });
  };
  const failWith = (errorClass: ProviderErrorClass): (() => TranslateBatchResult) => {
    return () => {
      // The message deliberately carries a fake credential so AC 8 can assert
      // on the bytes that it reaches neither the ledger nor the alert.
      throw new ProviderError(errorClass, `vendor said: sk-LEAKED-SECRET (${errorClass})`);
    };
  };

  for (const key of ["fb_primary", "fb_secondary"]) {
    addTestTranslationProvider({
      key,
      label: key,
      credentialFields: [],
      translate: () => {
        calls.set(key, (calls.get(key) ?? 0) + 1);
        return Promise.resolve(behaviours.get(key)!());
      },
    });
  }
  afterAll(async () => {
    removeTestTranslationProvider("fb_primary");
    removeTestTranslationProvider("fb_secondary");
    await resetDatabase();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    calls.clear();
    behaviours.set("fb_primary", ok("from primary"));
    behaviours.set("fb_secondary", ok("from secondary"));
    await setFeature("content_automation", true, { id: "system" });
    await config.createProviderForAdmin({
      key: "alpha",
      name: "Primary",
      providerKey: "fb_primary",
      purpose: "translation",
      enabled: true,
      position: 0,
      settings: { pricePerMillionMinor: 2_000 },
    });
    await config.createProviderForAdmin({
      key: "beta",
      name: "Secondary",
      providerKey: "fb_secondary",
      purpose: "translation",
      enabled: true,
      position: 1,
      settings: { pricePerMillionMinor: 9_000 },
    });
  });

  const invoke = (purpose: UsagePurpose = "translation") =>
    invokeProvider({ purpose, actorId: "op-1", actorKind: "ADMIN" }, async (provider) => {
      // Re-looked-up in the translation registry, the way the production
      // path does since #1002: `ResolvedProvider.adapter` is typed as only
      // what all three purposes share, because `resolveProvidersFor` serves
      // all three.
      const adapter = getTranslationProvider(provider.providerKey)!;
      const result = await adapter.translate(
        {
          sourceLocale: "en",
          targetLocale: "fa",
          items: [{ key: "title", text: "A coat", format: "text" }],
        },
        provider.context,
      );
      return { value: result, usage: result.usage };
    });

  const ledger = () =>
    prisma.modelUsage.findMany({ orderBy: { createdAt: "asc" } }).then((rows) =>
      rows.map((r) => ({
        providerKey: r.providerKey,
        outcome: r.outcome,
        errorClass: r.errorClass,
        costMinor: r.costMinor,
      })),
    );

  it("a conversation's translation spends through the translation route, under its own name (K5)", async () => {
    // No row serves `conversation_translation`: none can (the admin surface
    // offers provider purposes only). The helpdesk is answered by the
    // providers configured for `translation`, and the ledger tells the two apart.
    const result = await invoke("conversation_translation");
    expect(result.provider.providerKey).toBe("fb_primary");
    const rows = await prisma.modelUsage.findMany({ select: { purpose: true, outcome: true } });
    expect(rows).toEqual([{ purpose: "conversation_translation", outcome: "OK" }]);
  });

  it("a conversation's translation with no translation provider is refused, and the refusal is ledgered under its name", async () => {
    await prisma.automationProvider.updateMany({ data: { enabled: false } });
    await expect(invoke("conversation_translation")).rejects.toMatchObject({
      messageKey: "automation.not_configured",
    });
    const rows = await prisma.modelUsage.findMany({
      select: { purpose: true, outcome: true, errorClass: true },
    });
    expect(rows).toEqual([
      { purpose: "conversation_translation", outcome: "REFUSED", errorClass: "not_configured" },
    ]);
  });

  it("routes to the primary — position order, not key order — when it is healthy", async () => {
    // `beta` sorts before `alpha` alphabetically; position must win.
    await prisma.automationProvider.updateMany({ where: { key: "alpha" }, data: { key: "zeta" } });
    const result = await invoke();
    expect(result.provider.providerKey).toBe("fb_primary");
    expect(calls.get("fb_secondary") ?? 0).toBe(0);
  });

  it("fails over on an availability class, and BOTH attempts are in the ledger (AC 1, AC 3)", async () => {
    behaviours.set("fb_primary", failWith("transient"));
    const result = await invoke();
    expect(result.value.items[0]!.text).toBe("from secondary");

    // Order-independent: two writes can land in one millisecond and
    // `createdAt` carries no tiebreak — asserting a sort over a possible tie
    // is the #696 trap.
    const rows = await ledger();
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual({
      providerKey: "fb_primary",
      outcome: "FAILED",
      errorClass: "transient",
      costMinor: 0,
    });
    const winner = rows.find((r) => r.outcome === "OK");
    expect(winner).toMatchObject({ providerKey: "fb_secondary", errorClass: null });
    // The winning attempt was priced — a failover that hid either row would
    // hide what the answer really cost.
    expect(winner!.costMinor).toBeGreaterThan(0);
  });

  it("does NOT fail over on a refusal — each non-failover class named (AC 2, D61.3)", async () => {
    const refusals = PROVIDER_ERROR_CLASSES.filter((c) => !AUTOMATION_UNAVAILABLE_CLASSES.has(c));
    // The premise first: the classification table says exactly these refuse.
    expect(refusals).toEqual([
      "rate_limited",
      "unauthorised",
      "invalid_request",
      "unsupported_locale",
    ]);

    for (const errorClass of refusals) {
      calls.clear();
      behaviours.set("fb_primary", failWith(errorClass));
      await expect(invoke(), errorClass).rejects.toMatchObject({ errorClass });
      // The refusal is the answer: the secondary was never asked.
      expect(calls.get("fb_secondary") ?? 0, errorClass).toBe(0);
    }
  });

  it("opens the breaker after the threshold, skips without paying, alerts ONCE (AC 4, AC 5)", async () => {
    await upsertSetting(BREAKER_THRESHOLD_KEY, {
      group: "automation",
      label: "threshold",
      type: "NUMBER",
      value: 2,
    });
    behaviours.set("fb_primary", failWith("transient"));

    await invoke(); // outage 1, served by secondary
    await invoke(); // outage 2 → breaker OPENS, served by secondary
    expect(await providerBreakerStatus((await providerId("zeta", "alpha")) ?? "")).toBe("open");
    expect(calls.get("fb_primary")).toBe(2);

    const before = (await ledger()).length;
    await invoke(); // primary skipped — no call, no ledger row for it
    expect(calls.get("fb_primary")).toBe(2);
    const after = await ledger();
    // Exactly ONE new row: the secondary's OK. The skip pays nothing and
    // writes nothing.
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatchObject({ providerKey: "fb_secondary", outcome: "OK" });

    // The alert fired once, on the transition — not per discovering call.
    const downCalls = mockNotify.mock.calls.filter(([key]) => key === "automation.provider_down");
    expect(downCalls).toHaveLength(1);
    expect(downCalls[0]![1]).toMatchObject({ providerKey: "alpha", errorClass: "transient" });
  });

  it("half-opens on schedule: past the cooldown the next call is the probe, and success closes it (AC 4)", async () => {
    await upsertSetting(BREAKER_THRESHOLD_KEY, {
      group: "automation",
      label: "threshold",
      type: "NUMBER",
      value: 1,
    });
    behaviours.set("fb_primary", failWith("transient"));
    await invoke(); // opens on the first outage
    const id = (await providerId("alpha")) ?? "";
    expect(await providerBreakerStatus(id)).toBe("open");

    // The documented schedule: cooldownUntil decides. Lapse it.
    await prisma.automationProviderHealth.update({
      where: { providerId: id },
      data: { cooldownUntil: new Date(Date.now() - 1000) },
    });
    expect(await providerBreakerStatus(id)).toBe("probing");

    behaviours.set("fb_primary", ok("recovered"));
    const result = await invoke();
    // The probe went to the primary and its success closed the breaker.
    expect(result.value.items[0]!.text).toBe("recovered");
    expect(await providerBreakerStatus(id)).toBe("closed");
  });

  it("keeps the single-provider error shape when every provider fails (AC 6)", async () => {
    behaviours.set("fb_primary", failWith("transient"));
    behaviours.set("fb_secondary", failWith("transient"));
    await expect(invoke()).rejects.toBeInstanceOf(ProviderError);
    await expect(invoke()).rejects.toMatchObject({ errorClass: "transient" });

    // Both attempts of the last invocation are in the ledger as FAILED.
    const rows = await ledger();
    expect(rows.filter((r) => r.outcome === "FAILED").length).toBeGreaterThanOrEqual(4);
  });

  it("refuses without paying when every breaker is open, as a ledger-visible decline (AC 4, AC 6)", async () => {
    await upsertSetting(BREAKER_THRESHOLD_KEY, {
      group: "automation",
      label: "threshold",
      type: "NUMBER",
      value: 1,
    });
    behaviours.set("fb_primary", failWith("transient"));
    behaviours.set("fb_secondary", failWith("transient"));
    await expect(invoke()).rejects.toBeInstanceOf(ProviderError); // opens both

    calls.clear();
    await expect(invoke()).rejects.toMatchObject({ errorClass: "transient" });
    // Nobody was called and nobody was paid — but the decline itself is a row,
    // as every other refusal is.
    expect(calls.get("fb_primary") ?? 0).toBe(0);
    expect(calls.get("fb_secondary") ?? 0).toBe(0);
    const rows = await ledger();
    expect(rows.at(-1)).toMatchObject({
      providerKey: "none",
      outcome: "REFUSED",
      errorClass: "breaker_open",
      costMinor: 0,
    });
  });

  it("lets no provider text reach the ledger or the alert (AC 8) — asserted on the bytes", async () => {
    await upsertSetting(BREAKER_THRESHOLD_KEY, {
      group: "automation",
      label: "threshold",
      type: "NUMBER",
      value: 1,
    });
    behaviours.set("fb_primary", failWith("transient"));
    await invoke();

    const usageRows = await prisma.modelUsage.findMany();
    expect(JSON.stringify(usageRows)).not.toContain("sk-LEAKED-SECRET");
    const healthRows = await prisma.automationProviderHealth.findMany();
    expect(JSON.stringify(healthRows)).not.toContain("sk-LEAKED-SECRET");
    expect(JSON.stringify(mockNotify.mock.calls)).not.toContain("sk-LEAKED-SECRET");
  });

  async function providerId(...keys: string[]): Promise<string | null> {
    const row = await prisma.automationProvider.findFirst({ where: { key: { in: keys } } });
    return row?.id ?? null;
  }
});
