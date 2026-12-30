import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const providers = await import("../../src/services/automation/providers/index.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { invokeProvider } = await import("../../src/services/automation/invoke.js");
const usage = await import("../../src/services/automation/usage.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const outbound = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock("../../src/lib/http/safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/http/safe-fetch.js")>()),
  safeFetch: outbound.safeFetch,
}));

/** A vendor answering with JSON — the shape `safeFetch` returns to a caller that read the body. */
const answer = (body: unknown, status = 200) => ({
  url: "https://vendor.example/translate",
  status,
  redirects: 0,
  bytesRead: 0,
  body: JSON.stringify(body),
});

/** A vendor answering with something that is not JSON, or with an error status. */
const raw = (body: string, init: { status: number }) => ({
  url: "https://vendor.example/translate",
  status: init.status,
  redirects: 0,
  bytesRead: body.length,
  body,
});

/**
 * The provider seam, its credentials and its controls (M45 T45.2a, D45.4).
 *
 * The vendor is faked at the HTTP boundary — `safeFetch` — rather than by
 * stubbing the adapter, because what is under test includes the adapter: the
 * request it builds, the way it classifies a status code, and the fact that a
 * credential never appears in an error. A test that mocked the adapter would
 * assert that a mock behaves like a mock.
 *
 * 🔴 That boundary MOVED in #757. It used to be `globalThis.fetch`; the
 * providers now go through the outbound guard, and stubbing the old seam left
 * these tests watching a function nobody calls — passing, against nothing.
 *
 * A real local server is not an option here and that is by design: the
 * providers refuse loopback with no opt-out, because an automation endpoint on
 * a private network is not a supported deployment. So the fake sits at
 * `safeFetch` itself, which is one layer below the adapter and still leaves
 * every claim above it under test.
 *
 * No test here calls a real provider. That is a standing rule of this
 * milestone, not a property of this file.
 */
describe("the external model provider seam", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("content_automation", true, { id: "system" });
  });

  afterEach(() => {
    outbound.safeFetch.mockReset();
  });

  afterAll(async () => resetDatabase());

  async function configureHttpProvider(settings: Record<string, unknown> = {}) {
    return config.createProviderForAdmin({
      key: "primary",
      name: "Primary translator",
      providerKey: "http_json",
      purpose: "translation",
      enabled: true,
      settings: {
        endpoint: "https://vendor.example/translate",
        pricePerMillionMinor: 2_000,
        ...settings,
      },
      credentials: { apiKey: "sk-super-secret-value" },
    });
  }

  async function runTranslation(actorId: string | null = "operator-1") {
    return invokeProvider(
      { purpose: "translation", actorId, actorKind: "ADMIN", targetType: "entry", targetId: "e1" },
      async (provider) => {
        // Re-looked-up in the translation registry, the way the production
        // path does since #1002: `ResolvedProvider.adapter` is typed as only
        // what all three purposes share, because `resolveProvidersFor` serves
        // all three.
        const adapter = providers.getTranslationProvider(provider.providerKey)!;
        const result = await adapter.translate(
          {
            sourceLocale: "en",
            targetLocale: "fa",
            items: [{ key: "title", text: "A coat", format: "text" }],
          },
          provider.context,
        );
        return { value: result, usage: result.usage };
      },
    );
  }

  /** AC1 — credentials are secret-boxed and no read returns them. */
  it("stores a credential encrypted and never serves its value", async () => {
    const dto = await configureHttpProvider();
    expect(dto.credentialFields).toEqual(["apiKey"]);
    expect(JSON.stringify(dto)).not.toContain("sk-super-secret-value");

    const row = await prisma.automationProvider.findUniqueOrThrow({ where: { id: dto.id } });
    const stored = (row.credentials as Record<string, string>).apiKey;
    expect(stored).not.toContain("sk-super-secret-value");

    // The whole admin payload, scanned — not just the field somebody remembered.
    const listed = await config.listProvidersForAdmin();
    expect(JSON.stringify(listed)).not.toContain("sk-super-secret-value");
  });

  it("keeps a stored credential when an update omits it", async () => {
    const dto = await configureHttpProvider();
    await config.updateProviderForAdmin(dto.id, { name: "Renamed" });
    const resolved = await config.resolveProviderFor("translation");
    expect(resolved?.context.credentials.apiKey).toBe("sk-super-secret-value");
  });

  it("refuses to enable a provider whose adapter needs a credential it has not got", async () => {
    await expect(
      config.createProviderForAdmin({
        key: "incomplete",
        name: "Incomplete",
        providerKey: "http_json",
        purpose: "translation",
        enabled: true,
        settings: { endpoint: "https://vendor.example/translate" },
      }),
    ).rejects.toMatchObject({ messageKey: "automation.provider_credentials_missing" });
  });

  it("accepts a second enabled provider as the route's fallback, in position order (T61.3)", async () => {
    // Until M61 a second enabled provider was refused because "which one
    // runs" would have needed a tie-break. The ordered route IS the answer
    // now: position 0 is the primary, the rest fall back in order.
    await configureHttpProvider();
    await config.createProviderForAdmin({
      key: "second",
      name: "Second",
      providerKey: "echo",
      purpose: "translation",
      enabled: true,
      position: 1,
    });
    const route = await config.resolveProvidersFor("translation");
    expect(route.map((p) => p.key)).toEqual(["primary", "second"]);
    // And the pre-fallback read still answers with the primary alone.
    expect((await config.resolveProviderFor("translation"))?.key).toBe("primary");
  });

  /** AC2 — a usage record per call, with the actor, the volume and the provider. */
  it("records the actor, the volume, the provider and the cost of every call", async () => {
    await configureHttpProvider();
    outbound.safeFetch.mockResolvedValue(
      answer({
        items: [{ key: "title", text: "یک پالتو" }],
        usage: { units: 1_000_000, unitKind: "characters" },
      }),
    );

    await runTranslation();

    const rows = await prisma.modelUsage.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      purpose: "translation",
      providerKey: "http_json",
      actorId: "operator-1",
      actorKind: "ADMIN",
      units: 1_000_000,
      unitKind: "characters",
      outcome: "OK",
      targetType: "entry",
      targetId: "e1",
    });
    // 2000 minor units per million units, one million units sent.
    expect(rows[0]!.costMinor).toBe(2_000);
  });

  /** AC4 — the kill switch, asserted by invocation count. */
  it("reaches no provider at all while the kill switch is off", async () => {
    await configureHttpProvider();
    const fetchSpy = outbound.safeFetch;
    fetchSpy.mockResolvedValue(answer({ items: [], usage: { units: 0 } }));
    await setFeature("content_automation", false, { id: "system" });

    await expect(runTranslation()).rejects.toMatchObject({ messageKey: "automation.disabled" });
    expect(fetchSpy).not.toHaveBeenCalled();

    // The refusal is in the ledger too — "we declined to spend this" is a fact
    // about the month, and an operator asking why nothing happened needs it.
    const rows = await prisma.modelUsage.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "REFUSED", errorClass: "feature_disabled" });
  });

  it("refuses with a keyed error when no provider is configured, reaching nothing", async () => {
    const fetchSpy = outbound.safeFetch;
    await expect(runTranslation()).rejects.toMatchObject({
      messageKey: "automation.not_configured",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  /** AC5 — a provider error is classified and carries no secret. */
  it("classifies a provider failure and lets no credential into the message or the ledger", async () => {
    await configureHttpProvider();
    outbound.safeFetch.mockResolvedValue(
      raw("invalid api key sk-super-secret-value", { status: 401 }),
    );

    await expect(runTranslation()).rejects.toMatchObject({ errorClass: "unauthorised" });

    const rows = await prisma.modelUsage.findMany();
    expect(rows[0]).toMatchObject({ outcome: "FAILED", errorClass: "unauthorised" });
    expect(JSON.stringify(rows)).not.toContain("sk-super-secret-value");
  });

  it("classifies a network failure as transient, so a retry is possible", async () => {
    await configureHttpProvider();
    outbound.safeFetch.mockImplementation(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    await expect(runTranslation()).rejects.toMatchObject({ errorClass: "transient" });
  });

  it("classifies a 429 as rate limited and a 500 as transient", async () => {
    await configureHttpProvider();
    for (const [status, expected] of [
      [429, "rate_limited"],
      [500, "transient"],
      [422, "invalid_request"],
    ] as const) {
      outbound.safeFetch.mockResolvedValue(raw("nope", { status }));
      await expect(runTranslation()).rejects.toMatchObject({ errorClass: expected });
    }
  });

  it("🔴 records what an unusable answer cost, on its FAILED row", async () => {
    await config.createProviderForAdmin({
      key: "chat",
      name: "Chat",
      providerKey: "openai_compatible",
      purpose: "translation",
      enabled: true,
      settings: {
        baseUrl: "https://vendor.example/v1",
        model: "m",
        pricePerMillionMinor: 1_000_000,
      },
      credentials: { apiKey: "sk-super-secret-value" },
    });
    outbound.safeFetch.mockResolvedValue(
      answer({
        choices: [{ message: { content: '{"items": [{"id": "1", "te' }, finish_reason: "length" }],
        usage: { total_tokens: 321 },
      }),
    );
    await expect(runTranslation()).rejects.toMatchObject({ errorClass: "invalid_request" });
    const [row] = await prisma.modelUsage.findMany();
    expect(row).toMatchObject({
      outcome: "FAILED",
      errorClass: "invalid_request",
      units: 321,
      unitKind: "tokens",
      costMinor: 321,
    });
    // An answer cut short is not an outage: no failure is counted towards a cooldown.
    expect(
      await prisma.automationProviderHealth.findFirst({ select: { consecutiveOutages: true } }),
    ).toEqual({ consecutiveOutages: 0 });
  });

  /** AC6 — a second provider is selectable with no change to the calling code. */
  it("runs a different provider with no change to the calling code", async () => {
    const fetchSpy = outbound.safeFetch;
    await config.createProviderForAdmin({
      key: "dev",
      name: "Development",
      providerKey: "echo",
      purpose: "translation",
      enabled: true,
    });

    const result = await runTranslation();
    // The SAME `invokeProvider` call, a different adapter behind it, and no
    // HTTP at all — which is the property AC6 is actually about.
    expect(result.value.items[0]!.text).toBe("[fa] A coat");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.provider.providerKey).toBe("echo");
  });

  it("registers every shipped provider, so the port has been satisfied three times", () => {
    expect(providers.listTranslationProviderKeys()).toEqual([
      "echo",
      "http_json",
      "openai_compatible",
    ]);
  });

  /** The rate limits (T45.3d, D45.4) — not a ceiling under another name. */
  it("refuses an actor past their hourly allowance and lets another through", async () => {
    await config.createProviderForAdmin({
      key: "dev",
      name: "Development",
      providerKey: "echo",
      purpose: "translation",
      enabled: true,
    });
    await prisma.setting.create({
      data: {
        key: "automation_actor_calls_per_hour",
        group: "automation",
        label: "Per-actor calls per hour",
        type: "NUMBER",
        value: 2,
      },
    });

    await runTranslation("busy-operator");
    await runTranslation("busy-operator");
    await expect(runTranslation("busy-operator")).rejects.toMatchObject({
      messageKey: "automation.rate_limited",
    });
    // Somebody else is unaffected — a per-actor limit that stopped everybody
    // would be an outage wearing a rate limit's name.
    await expect(runTranslation("other-operator")).resolves.toBeDefined();
  });

  it("refuses everybody past the instance-wide allowance", async () => {
    await config.createProviderForAdmin({
      key: "dev",
      name: "Development",
      providerKey: "echo",
      purpose: "translation",
      enabled: true,
    });
    await prisma.setting.create({
      data: {
        key: "automation_instance_calls_per_hour",
        group: "automation",
        label: "Instance calls per hour",
        type: "NUMBER",
        value: 1,
      },
    });

    await runTranslation("a");
    await expect(runTranslation("b")).rejects.toMatchObject({
      messageKey: "automation.rate_limited",
    });
  });

  it("does not let a refusal consume the allowance it was refused by", async () => {
    await config.createProviderForAdmin({
      key: "dev",
      name: "Development",
      providerKey: "echo",
      purpose: "translation",
      enabled: true,
    });
    await prisma.setting.create({
      data: {
        key: "automation_actor_calls_per_hour",
        group: "automation",
        label: "Per-actor calls per hour",
        type: "NUMBER",
        value: 1,
      },
    });
    await runTranslation("a");
    await expect(runTranslation("a")).rejects.toBeDefined();
    // Two REFUSED rows would have pushed the count to three; the read excludes
    // them, so being rate-limited cannot extend the rate limit.
    await expect(runTranslation("a")).rejects.toMatchObject({
      messageKey: "automation.rate_limited",
    });
  });

  it("prices a call from the provider's own declared rate, rounding up", () => {
    expect(usage.costOf(1_000_000, 2_000)).toBe(2_000);
    expect(usage.costOf(1, 2_000)).toBe(1);
    expect(usage.costOf(0, 2_000)).toBe(0);
    expect(usage.costOf(1_000_000, 0)).toBe(0);
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("a purpose asks its own registry (#1002)", () => {
    /**
     * Why a FAKE adapter is necessary here, and why the defect was invisible.
     *
     * Both shipped keys — `echo` and `http_json` — are registered in all three
     * registries. So every real configuration happened to satisfy a guard that
     * asked the translation registry about an `assist` row, and the defect
     * could only be seen by an adapter that serves ONE purpose. That is exactly
     * how #1002 was found: while building fixtures, an `assist` provider was
     * refused with `automation.provider_unknown` until an unrelated translation
     * adapter of the same key was registered beside it.
     *
     * A test using only the shipped keys would pass against the defect.
     */
    const ASSIST_ONLY = "assist_only_vendor";

    beforeEach(() => {
      providers.addTestGenerationProvider({
        key: ASSIST_ONLY,
        label: "A vendor that only generates",
        credentialFields: ["apiKey"],
        generate: () =>
          Promise.resolve({ suggestions: ["x"], usage: { units: 1, unitKind: "characters" } }),
      });
    });

    afterEach(() => {
      providers.removeTestGenerationProvider(ASSIST_ONLY);
    });

    it("AC1 — a generation-only adapter can be configured for assist", async () => {
      const dto = await config.createProviderForAdmin({
        key: "assist-primary",
        name: "Assist",
        providerKey: ASSIST_ONLY,
        purpose: "assist",
        enabled: true,
        settings: { endpoint: "https://vendor.example/generate" },
        credentials: { apiKey: "sk-x" },
      });
      expect(dto.providerKey).toBe(ASSIST_ONLY);
      expect(dto.purpose).toBe("assist");
      // And the panel is told the fields THIS adapter needs, read from its own
      // registry — not a translation adapter's, and not an empty list.
      expect(dto.requiredCredentialFields).toEqual(["apiKey"]);
    });

    it("AC3 — the same adapter is refused for translation, and the refusal names both purposes", async () => {
      await expect(
        config.createProviderForAdmin({
          key: "wrong",
          name: "Wrong",
          providerKey: ASSIST_ONLY,
          purpose: "translation",
          enabled: false,
          settings: {},
        }),
      ).rejects.toMatchObject({
        // Told apart from "never heard of it": the operator's next action is to
        // pick a different provider, not to go and ship an adapter.
        messageKey: "automation.provider_wrong_purpose",
        messageParams: { provider: ASSIST_ONLY, purpose: "translation", purposes: "assist" },
      });
    });

    it("AC2 — a key registered nowhere is still refused, naming the purpose it was asked for", async () => {
      await expect(
        config.createProviderForAdmin({
          key: "ghost",
          name: "Ghost",
          providerKey: "no_such_vendor",
          purpose: "assist",
          enabled: false,
          settings: {},
        }),
      ).rejects.toMatchObject({
        messageKey: "automation.provider_unknown",
        messageParams: { provider: "no_such_vendor", purpose: "assist" },
      });
    });

    it("the ROUTE is filtered by purpose too, not only the guard", async () => {
      // The second half of the same defect, and the one a guard test cannot
      // see: `toResolved` asked the translation registry for every purpose, so
      // an assist route was included or dropped according to whether a
      // TRANSLATION adapter of that key happened to exist.
      await config.createProviderForAdmin({
        key: "assist-primary",
        name: "Assist",
        providerKey: ASSIST_ONLY,
        purpose: "assist",
        enabled: true,
        settings: {},
        credentials: { apiKey: "sk-x" },
      });

      const forAssist = await config.resolveProvidersFor("assist");
      expect(forAssist.map((p) => p.providerKey)).toEqual([ASSIST_ONLY]);
      // Nothing is configured for translation, and the assist row must not
      // leak into it — which is what a shared lookup would have done.
      expect(await config.resolveProvidersFor("translation")).toEqual([]);
    });

    it("an update that changes ONLY the purpose is judged against the stored adapter", async () => {
      const dto = await config.createProviderForAdmin({
        key: "assist-primary",
        name: "Assist",
        providerKey: ASSIST_ONLY,
        purpose: "assist",
        enabled: false,
        settings: {},
      });

      // The effective pair, not the sent half. Judging only what was sent
      // would wave this through onto an adapter that cannot translate.
      await expect(
        config.updateProviderForAdmin(dto.id, { purpose: "translation" }),
      ).rejects.toMatchObject({ messageKey: "automation.provider_wrong_purpose" });

      // And the opposite mistake is not made: an edit that mentions neither
      // half is not judged against the pair at all (#934's lesson).
      const renamed = await config.updateProviderForAdmin(dto.id, { name: "Renamed" });
      expect(renamed.name).toBe("Renamed");
      expect(renamed.purpose).toBe("assist");
    });
  });

  describe("a settings blob is not a place to keep a secret (#906)", () => {
    // The third model holding a plaintext config beside encrypted credentials, and the only one
    // with no admin route — which is exactly why it is tested at the service. A guard reachable
    // from nothing is still a guard the wiring task will inherit, and `createProviderForAdmin`
    // already says in as many words that "no route reaches this function today" is the reason to
    // get it right now rather than the reason not to.
    const base = {
      key: "leaky",
      name: "Leaky",
      providerKey: "http_json",
      purpose: "translation" as const,
    };

    it("refuses one on create, naming every offender, and writes nothing", async () => {
      await expect(
        config.createProviderForAdmin({
          ...base,
          settings: {
            endpoint: "https://v.example",
            apiKey: "sk-in-the-clear",
            auth: { token: "t" },
          },
        }),
      ).rejects.toMatchObject({
        statusCode: 422,
        details: {
          fields: {
            "settings.apiKey": "validation.credential_in_plaintext_settings",
            "settings.auth.token": "validation.credential_in_plaintext_settings",
          },
        },
      });
      expect(await prisma.automationProvider.count({ where: { key: "leaky" } })).toBe(0);
    });

    it("refuses one on update, and leaves the stored blob alone", async () => {
      const created = await configureHttpProvider();
      await expect(
        config.updateProviderForAdmin(created.id, { settings: { clientSecret: "s" } }),
      ).rejects.toMatchObject({ statusCode: 422 });
      const row = await prisma.automationProvider.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.settings).toMatchObject({ endpoint: "https://vendor.example/translate" });
    });

    it("accepts the settings this provider actually reads", async () => {
      // The other half of the rule, and the one that would catch a matcher tightened until it
      // refuses legitimate configuration: `endpoint`, `model`, `timeoutMs` and the price are what
      // `http-json.provider.ts` reads out of the blob, and the credential goes in the other half.
      const created = await configureHttpProvider({ model: "m-1", timeoutMs: 5_000 });
      const row = await prisma.automationProvider.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.settings).toMatchObject({ model: "m-1", timeoutMs: 5_000 });
      expect(JSON.stringify(row.credentials)).not.toContain("sk-super-secret-value");
    });
  });

  it("keeps the ledger when the provider configuration is deleted", async () => {
    await config.createProviderForAdmin({
      key: "dev",
      name: "Development",
      providerKey: "echo",
      purpose: "translation",
      enabled: true,
    });
    await runTranslation();
    const provider = await prisma.automationProvider.findFirstOrThrow();
    await config.deleteProviderForAdmin(provider.id);

    const rows = await prisma.modelUsage.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.providerId).toBeNull();
    // The recorded VALUE survives, so a spend cannot become a spend by nobody.
    expect(rows[0]!.providerKey).toBe("echo");
  });
});
