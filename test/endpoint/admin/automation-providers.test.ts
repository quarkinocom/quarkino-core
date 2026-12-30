import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  contentTranslationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const outbound = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock("../../../src/lib/http/safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/http/safe-fetch.js")>()),
  safeFetch: outbound.safeFetch,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin, asOperatorIn } = await import("../../helpers/actors.js");
const providers = await import("../../../src/services/automation/providers/index.js");
const { setFeature } = await import("../../../src/services/features/feature-flags.service.js");
const { rootAccess } = await import("../../helpers/access.js");
const { createContentType, attachField } =
  await import("../../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin } =
  await import("../../../src/services/content/entry-admin.service.js");

/**
 * Configuring a model vendor through the API (F-226) and reading what its answers cost (F-261).
 * Before these routes the only way to give assist or translation a provider was a row written
 * into the database.
 */
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await resetDatabase();
});
beforeEach(async () => {
  await resetDatabase();
  providers.addTestGenerationProvider({
    key: "fake",
    label: "Fake",
    credentialFields: ["apiKey"],
    generate: () =>
      Promise.resolve({
        suggestions: ["A lined wool coat."],
        usage: { units: 10, unitKind: "tokens" as const },
      }),
  });
});
afterEach(() => providers.removeTestGenerationProvider("fake"));

const BASE = "/admin/automation/providers";
const body = {
  key: "assist-main",
  name: "Assist",
  providerKey: "fake",
  purpose: "assist",
  enabled: true,
  credentials: { apiKey: "SECRET-VALUE-123" },
};

describe("/admin/automation/providers", () => {
  it("🔒 a company's operator with settings:manage is refused on every route", async () => {
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const operator = await asOperatorIn(app, company, ["settings:manage"]);
    for (const [method, url, payload] of [
      ["GET", BASE],
      ["POST", BASE, body],
      ["PATCH", `${BASE}/any`, { name: "Mine" }],
      ["DELETE", `${BASE}/any`],
      ["POST", `${BASE}/any/verify`],
      ["GET", "/admin/automation/suggestion-quality"],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { ...operator.headers, cookie: operator.cookie },
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(403);
      expect(res.json().error.key).toBe("automation.providers_are_the_instances");
    }
    expect(await prisma.automationProvider.count()).toBe(0);
  });

  it("🔴 F-226: a provider configured through the API makes an assist action work", async () => {
    const admin = await asAdmin(app);
    await setFeature("content_automation", true, { id: "system" });

    const created = await app.inject({
      method: "POST",
      url: BASE,
      headers: { cookie: admin.cookie },
      payload: body,
    });
    expect(created.statusCode).toBe(201);
    // Credentials are write-only: the field NAME comes back, never the value.
    expect(created.body).not.toContain("SECRET-VALUE-123");
    expect(created.json().provider).toMatchObject({
      key: "assist-main",
      enabled: true,
      credentialFields: ["apiKey"],
      requiredCredentialFields: ["apiKey"],
    });

    const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    const field = await createContentField({ key: "title", label: "Title", type: "TEXT" });
    await attachField(type.id, {
      fieldId: field.id,
      sortOrder: 0,
      required: false,
      labelOverride: null,
      group: null,
    });
    const entry = await createEntryForAdmin(
      { contentTypeId: type.id, title: "Coat", slug: "coat", data: { title: "Coat" } },
      admin.user.id,
      rootAccess(),
    );
    const run = await app.inject({
      method: "POST",
      url: "/admin/assist/actions/draft_description/run",
      headers: { cookie: admin.cookie },
      payload: { entryId: entry.id },
    });
    expect(run.statusCode).toBe(200);
  });

  it("lists, updates keeping the stored credential, audits, and deletes", async () => {
    const admin = await asAdmin(app);
    const created = (
      await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: admin.cookie },
        payload: body,
      })
    ).json().provider as { id: string };

    const listed = await app.inject({
      method: "GET",
      url: `${BASE}?purpose=assist`,
      headers: { cookie: admin.cookie },
    });
    expect(listed.json().providers).toHaveLength(1);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${BASE}?purpose=vision`,
          headers: { cookie: admin.cookie },
        })
      ).json().providers,
    ).toHaveLength(0);

    const patched = await app.inject({
      method: "PATCH",
      url: `${BASE}/${created.id}`,
      headers: { cookie: admin.cookie },
      payload: { name: "Renamed", enabled: true },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().provider).toMatchObject({
      name: "Renamed",
      credentialFields: ["apiKey"],
    });

    const removed = await app.inject({
      method: "DELETE",
      url: `${BASE}/${created.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(removed.statusCode).toBe(204);
    expect(await prisma.automationProvider.count()).toBe(0);

    const actions = (
      await prisma.auditLog.findMany({
        where: { targetType: "automation_provider" },
        orderBy: { createdAt: "asc" },
      })
    ).map((row) => row.action);
    expect(actions).toEqual([
      "automation_provider.create",
      "automation_provider.update",
      "automation_provider.delete",
    ]);
  });

  it("refuses what cannot work: no credentials when enabled, an unknown adapter, a duplicate key, an unknown id", async () => {
    const admin = await asAdmin(app);
    const send = (method: "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
      app.inject({ method, url, headers: { cookie: admin.cookie }, payload });

    expect((await send("POST", BASE, { ...body, credentials: {} })).statusCode).toBe(422);
    expect((await send("POST", BASE, { ...body, providerKey: "nope" })).statusCode).toBe(422);
    expect((await send("POST", BASE, { ...body, bogus: 1 })).statusCode).toBe(400);
    expect(
      (await send("POST", BASE, { ...body, settings: { apiKey: "leaked-in-settings" } }))
        .statusCode,
    ).toBe(422);
    expect((await send("POST", BASE, body)).statusCode).toBe(201);
    expect((await send("POST", BASE, body)).statusCode).toBe(409);
    expect((await send("PATCH", `${BASE}/missing`, { name: "x" })).statusCode).toBe(404);
    expect((await send("DELETE", `${BASE}/missing`)).statusCode).toBe(404);
  });

  it("is gated: no cookie 401, no right 403 on every route", async () => {
    const bare = await asBareAdmin(app);
    for (const [method, url] of [
      ["GET", BASE],
      ["POST", BASE],
      ["PATCH", `${BASE}/x`],
      ["DELETE", `${BASE}/x`],
      ["POST", `${BASE}/x/verify`],
      ["GET", "/admin/automation/suggestion-quality"],
    ] as const) {
      const anon = await app.inject({ method, url, payload: method === "GET" ? undefined : {} });
      expect(anon.statusCode, `${method} ${url} anon`).toBe(401);
      const denied = await app.inject({
        method,
        url,
        headers: { cookie: bare.cookie },
        payload: method === "GET" ? undefined : {},
      });
      expect(denied.statusCode, `${method} ${url} bare`).toBe(403);
    }
  });
});

const chat = {
  key: "chat",
  name: "Chat",
  providerKey: "openai_compatible",
  purpose: "assist",
  settings: {
    baseUrl: "https://vendor.example/api/v1",
    model: "some/model",
    pricePerMillionMinor: 1_000_000,
  },
  credentials: { apiKey: "SECRET-VALUE-123" },
};

describe("the adapters a vendor may be made with", () => {
  interface Adapter {
    providerKey: string;
    purpose: string;
    metered: boolean;
    credentialFields: { name: string }[];
    settingFields: ({ name: string; required: boolean } & Record<string, unknown>)[] | null;
  }
  const list = async (query = "", locale = "en") => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: `${BASE}${query}`,
      headers: { cookie: admin.cookie, "accept-language": locale },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { adapters: Adapter[]; usageCurrency: string };
  };

  it("are listed for each purpose, with the fields their form asks for", async () => {
    const { adapters, usageCurrency } = await list();
    expect(usageCurrency).toBe("EUR");
    for (const purpose of ["translation", "assist", "vision"]) {
      const keys = adapters.filter((a) => a.purpose === purpose).map((a) => a.providerKey);
      expect(keys).toEqual(expect.arrayContaining(["echo", "http_json", "openai_compatible"]));
    }
    const openai = adapters.find((a) => a.providerKey === "openai_compatible")!;
    expect(openai).toMatchObject({
      labelKey: "automation.adapter.openai_compatible",
      metered: true,
      credentialFields: [
        { name: "apiKey", labelKey: "automation.credential.apiKey", label: "API key" },
      ],
    });
    expect(openai.settingFields!.map((f) => [f.name, f.type, f.required])).toEqual([
      ["baseUrl", "string", true],
      ["model", "string", true],
      ["timeoutMs", "number", false],
      ["pricePerMillionMinor", "number", false],
    ]);
    expect(openai.settingFields!.find((f) => f.name === "timeoutMs")).toMatchObject({
      default: 60_000,
      min: 1_000,
      label: "Longest wait, in milliseconds",
      labelKey: "automation.field.timeout",
      hintKey: "automation.field_hint.timeout",
    });
    expect(adapters.find((a) => a.providerKey === "echo")).toMatchObject({
      metered: false,
      settingFields: [],
    });
    // A module's adapter that declares nothing says so, and is named by its own word.
    expect(adapters.find((a) => a.providerKey === "fake")).toMatchObject({
      label: "Fake",
      labelKey: null,
      metered: true,
      settingFields: null,
    });
  });

  it("are in the reader's language, and of the one purpose asked for", async () => {
    const { adapters } = await list("?purpose=vision", "fa");
    expect(new Set(adapters.map((a) => a.purpose))).toEqual(new Set(["vision"]));
    expect(adapters.find((a) => a.providerKey === "openai_compatible")).toMatchObject({
      label: "سرویس سازگار با OpenAI (مانند OpenAI و OpenRouter)",
    });
  });

  it("🔴 hold a row to its settings: when it is enabled, and never on the first job", async () => {
    const admin = await asAdmin(app);
    const send = (method: "POST" | "PATCH", url: string, payload: object) =>
      app.inject({ method, url, headers: { cookie: admin.cookie }, payload });

    const without = await send("POST", BASE, { ...chat, enabled: true, settings: {} });
    expect(without.statusCode).toBe(422);
    expect(without.json().error).toMatchObject({ key: "automation.provider_settings_missing" });
    expect(Object.keys(without.json().error.details.fields)).toEqual([
      "settings.baseUrl",
      "settings.model",
    ]);
    for (const bad of [
      { baseUrl: "vendor.example/v1" },
      { baseUrl: "https://vendor.example/v1?api=1" },
      { timeoutMs: 5 },
      { pricePerMillionMinor: "12" },
    ]) {
      const res = await send("POST", BASE, { ...chat, settings: { ...chat.settings, ...bad } });
      expect(res.statusCode, JSON.stringify(bad)).toBe(422);
    }
    expect(await prisma.automationProvider.count()).toBe(0);

    // Off, it may be saved half filled in, and is not switched on so.
    const saved = await send("POST", BASE, { ...chat, settings: { model: "m" } });
    expect(saved.statusCode).toBe(201);
    const one = `${BASE}/${saved.json().provider.id}`;
    expect((await send("PATCH", one, { enabled: true })).statusCode).toBe(422);
    expect((await prisma.automationProvider.findFirstOrThrow()).enabled).toBe(false);
    expect((await send("PATCH", one, { enabled: true, settings: chat.settings })).statusCode).toBe(
      200,
    );
    // `settings` is replaced whole, so an enabled row cannot lose its model.
    expect((await send("PATCH", one, { settings: { model: "m" } })).statusCode).toBe(422);
    expect((await prisma.automationProvider.findFirstOrThrow()).settings).toEqual(chat.settings);

    // A row from before the declaration is still renamed.
    await prisma.automationProvider.updateMany({ data: { settings: {} } });
    expect((await send("PATCH", one, { name: "Renamed" })).statusCode).toBe(200);
  });
});

describe("POST /admin/automation/providers/{id}/verify", () => {
  let admin: Awaited<ReturnType<typeof asAdmin>>;
  beforeEach(async () => {
    outbound.safeFetch.mockReset();
    admin = await asAdmin(app);
    await setFeature("content_automation", true, { id: "system" });
  });

  const configure = async (over: object = {}) => {
    const res = await app.inject({
      method: "POST",
      url: BASE,
      headers: { cookie: admin.cookie },
      payload: { ...chat, ...over },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { provider: { id: string } }).provider.id;
  };
  const verify = async (id: string) => {
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/${id}/verify`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain("SECRET-VALUE-123");
    return res.json() as Record<string, unknown>;
  };
  const http = (body: unknown, status = 200) =>
    outbound.safeFetch.mockResolvedValue({
      url: "",
      status,
      redirects: 0,
      bytesRead: 0,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const says = (content: string) =>
    http({
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { total_tokens: 30 },
    });
  const passed = {
    ok: true,
    blockedBy: null,
    reason: null,
    error: null,
    correlationId: null,
  };

  it.each([
    ["translation", '{"items":[{"id":"1","text":"سلام"}]}'],
    ["assist", "OK"],
    ["vision", '{"altText":"red"}'],
  ])(
    "🔴 #367: tries a %s vendor that is not enabled yet, and says it was billed",
    async (purpose, content) => {
      const id = await configure({ purpose });
      says(content);
      expect(await verify(id)).toEqual({ ...passed, billed: true });
      expect(outbound.safeFetch).toHaveBeenCalledTimes(1);
      expect(outbound.safeFetch.mock.calls[0]![1]).toMatchObject({ timeoutMs: 30_000 });

      expect(await prisma.modelUsage.findMany()).toMatchObject([
        {
          purpose,
          providerId: id,
          providerKey: "openai_compatible",
          actorId: admin.user.id,
          actorKind: "ADMIN",
          targetType: "automation_provider",
          targetId: id,
          actionKey: null,
          outcome: "OK",
          units: 30,
          unitKind: "tokens",
          costMinor: 30,
        },
      ]);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "automation_provider.verify" },
      });
      expect(audit).toMatchObject({
        actorId: admin.user.id,
        targetId: id,
        metadata: { key: "chat", ok: true, billed: true },
      });
      // The row is as it was: trying an account does not switch it on.
      expect((await prisma.automationProvider.findFirstOrThrow()).enabled).toBe(false);
      // Nobody was offered this answer, so it is in no quality figure.
      const quality = await app.inject({
        method: "GET",
        url: "/admin/automation/suggestion-quality",
        headers: { cookie: admin.cookie },
      });
      expect(quality.json().actions).toEqual([]);
    },
  );

  it.each([
    [401, "auth"],
    [404, "refused"],
    [429, "rate_limited"],
    [503, "unavailable"],
    [200, "unusable_answer"],
  ])("a vendor that answers %i with its own words: %s, in ours", async (status, reason) => {
    const id = await configure();
    http("SECRET-VALUE-123 is not a valid key", status);
    const { logger } = await import("../../../src/lib/logger.js");
    const warn = vi.spyOn(logger, "warn");
    const answer = await verify(id);
    expect(answer).toMatchObject({ ok: false, billed: false, blockedBy: null, reason });
    expect(answer.error).not.toMatch(/^automation\./);
    const logged = warn.mock.calls.find(
      ([line]) => (line as { correlationId?: string }).correlationId === answer.correlationId,
    );
    expect(logged).toBeDefined();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SECRET-VALUE|not a valid key/);
    warn.mockRestore();
    expect(await prisma.modelUsage.findMany()).toMatchObject([{ outcome: "FAILED", costMinor: 0 }]);
  });

  it("tells a slow vendor from one that cannot be reached", async () => {
    const { OutboundRefusedError } = await import("../../../src/lib/http/safe-fetch.js");
    const id = await configure();
    outbound.safeFetch.mockRejectedValue(new OutboundRefusedError("outbound.timeout", "u"));
    expect(await verify(id)).toMatchObject({ reason: "timeout" });
    outbound.safeFetch.mockRejectedValue(new OutboundRefusedError("outbound.network_error", "u"));
    expect(await verify(id)).toMatchObject({ reason: "connection" });
  });

  it("says an unusable answer was billed when the vendor counted it", async () => {
    const id = await configure({ purpose: "translation" });
    says("I am a chat model, hello!");
    expect(await verify(id)).toMatchObject({ ok: false, billed: true, reason: "unusable_answer" });
    expect(await prisma.modelUsage.findMany()).toMatchObject([
      { outcome: "FAILED", costMinor: 30 },
    ]);
  });

  it("🔴 moves no breaker: failures open none, and a success closes none", async () => {
    const id = await configure({ enabled: true });
    http("", 503);
    for (let i = 0; i < 6; i += 1) await verify(id);
    expect(await prisma.automationProviderHealth.count()).toBe(0);

    const cooldownUntil = new Date(Date.now() + 60_000);
    await prisma.automationProviderHealth.create({
      data: { providerId: id, consecutiveOutages: 5, cooldownUntil },
    });
    says("OK");
    expect(await verify(id)).toMatchObject({ ok: true });
    expect(await prisma.automationProviderHealth.findFirstOrThrow()).toMatchObject({
      consecutiveOutages: 5,
      cooldownUntil,
    });
  });

  it("asks nobody while something stands in the way, and says what", async () => {
    const id = await configure();
    const blockedBy = async (over: object) => {
      await prisma.automationProvider.update({ where: { id }, data: over });
      const answer = await verify(id);
      expect(answer).toMatchObject({ ok: false, billed: false, reason: null });
      expect(answer.error).not.toMatch(/^automation\./);
      return answer.blockedBy;
    };
    const { credentials } = await prisma.automationProvider.findFirstOrThrow();
    expect(await blockedBy({ credentials: {} })).toBe("credentials_missing");
    expect(await blockedBy({ credentials: credentials!, settings: {} })).toBe("settings_missing");
    await setFeature("content_automation", false, { id: "system" });
    expect(await blockedBy({ settings: chat.settings })).toBe("feature_off");
    await setFeature("content_automation", true, { id: "system" });
    await prisma.setting.create({
      data: {
        key: "automation_actor_calls_per_hour",
        group: "automation",
        label: "Calls",
        type: "NUMBER",
        value: 1,
      },
    });
    says("OK");
    expect(await verify(id)).toMatchObject({ ok: true });
    expect(await blockedBy({})).toBe("rate_limited");
    expect(await blockedBy({ providerKey: "gone" })).toBe("no_provider");
    expect(outbound.safeFetch).toHaveBeenCalledTimes(1);
  });

  it("works for every adapter: echo is not billed and leaves no ledger row", async () => {
    for (const purpose of ["translation", "assist", "vision"]) {
      const id = await configure({
        key: `echo-${purpose}`,
        providerKey: "echo",
        purpose,
        settings: {},
        credentials: {},
      });
      expect(await verify(id)).toEqual({ ...passed, billed: false });
    }
    expect(await prisma.modelUsage.count()).toBe(0);
    // A module's own adapter, through the same port method a job calls.
    const id = await configure({ key: "m", providerKey: "fake", settings: {} });
    expect(await verify(id)).toEqual({ ...passed, billed: true });
  });

  it("answers 404 for an unknown vendor", async () => {
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/missing/verify`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("GET /admin/automation/suggestion-quality", () => {
  const quality = async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/automation/suggestion-quality",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json().actions as Record<string, unknown>[];
  };
  const spent = (currencyCode: string, costMinor: number, verdict: string | null) =>
    prisma.modelUsage.create({
      data: {
        purpose: "assist",
        actionKey: "draft_description",
        providerKey: "fake",
        actorKind: "ADMIN",
        units: 1,
        unitKind: "tokens",
        costMinor,
        currencyCode,
        outcome: "OK",
        verdict,
      },
    });

  it("🔴 #366: never adds two currencies: each in `costs`, and one figure converted", async () => {
    for (const code of ["EUR", "USD"]) {
      await prisma.currency.create({ data: { code, name: code, symbol: code, minorUnit: 2 } });
    }
    await spent("EUR", 300, "accepted");
    await spent("EUR", 100, "discarded");
    await spent("USD", 1_000, "edited");
    await spent("USD", 1_000, "accepted");
    const costs = [
      { currencyCode: "EUR", costMinorTotal: 400, costMinorPerKept: 400 },
      { currencyCode: "USD", costMinorTotal: 2_000, costMinorPerKept: 1_000 },
    ];

    // No rate: the figure is the euros', over the euros' kept answers, and says so.
    expect(await quality()).toMatchObject([
      {
        costs,
        currencyCode: "EUR",
        costMinorTotal: 400,
        costMinorPerKept: 400,
        leftOutCurrencies: ["USD"],
      },
    ]);

    await prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.5", effectiveAt: new Date(0) },
    });
    expect(await quality()).toMatchObject([
      { costs, costMinorTotal: 1_400, costMinorPerKept: 467, leftOutCurrencies: [] },
    ]);
  });

  it("🔴 F-261: reports cost per kept suggestion by action, counting the unknowns", async () => {
    const admin = await asAdmin(app);
    const row = (verdict: string | null, costMinor: number) =>
      prisma.modelUsage.create({
        data: {
          purpose: "assist",
          actionKey: "draft_description",
          providerKey: "fake",
          actorKind: "USER",
          units: 1,
          unitKind: "tokens",
          costMinor,
          currencyCode: "EUR",
          outcome: "OK",
          verdict,
        },
      });
    await row("accepted", 100);
    await row("edited", 100);
    await row("discarded", 100);
    await row(null, 100);

    const res = await app.inject({
      method: "GET",
      url: "/admin/automation/suggestion-quality",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().actions).toEqual([
      {
        actionKey: "draft_description",
        calls: 4,
        accepted: 1,
        edited: 1,
        discarded: 1,
        unknown: 1,
        costs: [{ currencyCode: "EUR", costMinorTotal: 400, costMinorPerKept: 200 }],
        currencyCode: "EUR",
        costMinorTotal: 400,
        costMinorPerKept: 200,
        leftOutCurrencies: [],
        meanEditedSimilarity: null,
      },
    ]);
  });
});
