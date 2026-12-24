import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { MODULES } from "../../src/modules/index.js";
import {
  defaultModuleIds,
  resolveModuleSelection,
  selectModules,
} from "../../src/modules/selection.js";
import { declaredIdentityProvider } from "../../src/services/identity/registry.js";
import { findProvider } from "../../src/services/notifications/providers/registry.js";
import { getPaymentProvider } from "../../src/services/payments/providers/registry.js";
import { CHAT_BOT_UPDATES_QUEUE } from "../../src/services/chat-bots/queue.js";
import { setChatBotTransportForTests } from "../../src/services/chat-bots/transport.js";
import { asDeveloper } from "../helpers/actors.js";
import { cli } from "../helpers/cli.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { setFeature } from "../helpers/features.js";
import { ANSWERS, FIXTURE_TOKEN, recordedApi } from "../fixtures/chat-bots/recorded.js";

/**
 * `chat_bots` is opt-in (M81 T81.16 AC12, D81.13): the core knows it, and an
 * instance has it only where its selection names it. The first half is the
 * instance that did not ask; the second the one that did, with the module's
 * own command.
 */
const NAMED = "wallet,payments,chat_bots";
const routesOf = (app: FastifyInstance) =>
  Object.keys((app.swagger() as { paths: Record<string, unknown> }).paths);

describe("AC12 — the selection", () => {
  it("the core knows the module, and an instance that says nothing does not run it", () => {
    expect(MODULES.modules.map((module) => module.id)).toContain("chat_bots");
    expect(defaultModuleIds()).toEqual(["content", "wallet", "payments", "commerce", "engagement"]);
    const unset = resolveModuleSelection(undefined);
    expect(unset.ids).not.toContain("chat_bots");
    expect(unset.disabled.map((module) => module.id)).toEqual(["chat_bots", "helpdesk"]);
    // The opt-in modules (the helpdesk since #182): every other one is as it was.
    expect(MODULES.modules.filter((module) => module.optIn).map((module) => module.id)).toEqual([
      "chat_bots",
      "helpdesk",
    ]);
  });

  it("an instance has it by naming it, with what it depends on", () => {
    expect(resolveModuleSelection(NAMED).ids).toEqual(["wallet", "payments", "chat_bots"]);
    expect(() => resolveModuleSelection("chat_bots")).toThrow(/chat_bots requires payments/);
  });

  it('"all", which the generators compose, is every module the core knows: the documents describe the webhook', () => {
    expect(selectModules("all").ids).toContain("chat_bots");
  });
});

describe("AC12 — an instance composed without chat_bots", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    await resetDatabase();
    // Whatever the switches say: with the module absent there is nothing to switch.
    await setFeature("chat_notifications", true);
    app = await buildApp();
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());

  it("has no webhook route: both paths are unknown to the router and absent from its document", async () => {
    expect(routesOf(app).filter((path) => path.startsWith("/webhooks/chat"))).toEqual([]);
    expect(app.hasRoute({ method: "POST", url: "/webhooks/chat/:channelId" })).toBe(false);
    expect(app.hasRoute({ method: "POST", url: "/webhooks/chat/:channelId/:proof" })).toBe(false);
    for (const url of ["/webhooks/chat/ch_1", "/webhooks/chat/ch_1/secret"]) {
      expect(
        (await app.inject({ method: "POST", url, payload: { update_id: 1 } })).statusCode,
      ).toBe(404);
    }
    // The route the same prefix always had is still there.
    expect(app.hasRoute({ method: "POST", url: "/webhooks/payment/:providerKey" })).toBe(true);
  });

  it("has no queue and no worker of the module's", () => {
    const { units } = app.moduleSelection;
    expect(units.flatMap((unit) => unit.workers).map((worker) => worker.queue)).not.toContain(
      CHAT_BOT_UPDATES_QUEUE,
    );
    expect(units.flatMap((unit) => unit.commands ?? [])).toEqual([]);
  });

  it("has no CHAT_BOT_API channel type, no messenger identity provider and no in-chat payment provider", async () => {
    const composition = composeUnits(app.moduleSelection.units);
    runInComposition(composition, () => {
      expect(findProvider("CHAT_BOT_API")).toBeUndefined();
      expect(declaredIdentityProvider("telegram")).toBeUndefined();
      expect(declaredIdentityProvider("bale")).toBeUndefined();
      expect(getPaymentProvider("chat_bot_invoice")).toBeUndefined();
    });
    const operator = await asDeveloper(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: { cookie: operator.cookie },
      payload: {
        name: "a bot",
        type: "CHAT_BOT_API",
        config: { dialect: "bale", token: FIXTURE_TOKEN },
      },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { key: string } }).error.key).toBe(
      "notification.channel_type_unregistered",
    );
    expect(await prisma.notificationChannel.count()).toBe(0);
    // The module's feature does not exist here either.
    const features = await app.inject({
      method: "GET",
      url: "/admin/features",
      headers: { cookie: operator.cookie },
    });
    expect(features.statusCode).toBe(200);
    expect(features.body).not.toContain('"chat_bots"');
  });

  it("has no chat:webhook:set command: it is said whose it is, and nothing is called", async () => {
    const api = recordedApi();
    setChatBotTransportForTests(api.transport);
    try {
      const env = { ...process.env };
      delete env.QUARKINO_MODULES;
      const ran = await cli(["chat:webhook:set", "ch_1"], { env, client: prisma });
      expect(ran.code).toBe(1);
      expect(ran.stderr.join("\n")).toContain(
        "is the chat_bots module's, which this instance does not run",
      );
      expect(api.requests).toEqual([]);
    } finally {
      setChatBotTransportForTests(null);
    }
  });
});

describe("an instance that names chat_bots", () => {
  let app: FastifyInstance;
  let operator: { cookie: string };
  const api = recordedApi();
  const env = { ...process.env, QUARKINO_MODULES: NAMED };

  beforeAll(async () => {
    app = await buildApp({ modules: ["wallet", "payments", "chat_bots"] });
    await app.ready();
  }, 60_000);
  afterAll(async () => {
    setChatBotTransportForTests(null);
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    api.reset();
    setChatBotTransportForTests(api.transport);
    await setFeature("chat_notifications", true);
    await setFeature("chat_bots", true);
    operator = await asDeveloper(app);
  });

  it("has the two webhook paths, the worker, the channel type, the identity providers and the payment provider", () => {
    expect(
      routesOf(app)
        .filter((path) => path.startsWith("/webhooks/chat"))
        .sort(),
    ).toEqual(["/webhooks/chat/{channelId}", "/webhooks/chat/{channelId}/{proof}"]);
    const { units } = app.moduleSelection;
    expect(units.flatMap((unit) => unit.workers).map((worker) => worker.queue)).toContain(
      CHAT_BOT_UPDATES_QUEUE,
    );
    runInComposition(composeUnits(units), () => {
      expect(findProvider("CHAT_BOT_API")).toMatchObject({ kind: "chat", renderContract: "chat" });
      expect(declaredIdentityProvider("telegram")).toMatchObject({ createsAccounts: true });
      expect(declaredIdentityProvider("bale")).toMatchObject({ feature: "chat_bots" });
      expect(getPaymentProvider("chat_bot_invoice")).toMatchObject({ supportsRefund: false });
    });
  });

  async function channel(dialect: "telegram" | "bale") {
    const res = await app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: { cookie: operator.cookie },
      payload: {
        name: `${dialect} bot`,
        type: "CHAT_BOT_API",
        config: { dialect, token: FIXTURE_TOKEN },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { id: string }).id;
  }

  it.each(["telegram", "bale"] as const)(
    "quarkino chat:webhook:set registers a %s bot's webhook, prints the address without the secret, and the secret is stored boxed",
    async (dialect) => {
      const id = await channel(dialect);
      api.reply("setWebhook", ANSWERS.done());

      const ran = await cli(["chat:webhook:set", id, "--base-url", "https://api.example.test"], {
        env,
        client: prisma,
      });

      expect(ran.code, ran.lines.join("\n")).toBe(0);
      const [call] = api.calls("setWebhook");
      const told = call!.params as { url: string; secret_token?: string };
      const secret = dialect === "telegram" ? told.secret_token! : told.url.split("/").at(-1)!;
      expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(told.url.startsWith(`https://api.example.test/webhooks/chat/${id}`)).toBe(true);
      // Nothing the command wrote holds the secret or the token.
      const said = ran.lines.join("\n");
      expect(said).toContain(`https://api.example.test/webhooks/chat/${id}`);
      expect(said).not.toContain(secret);
      expect(said).not.toContain(FIXTURE_TOKEN);
      const [row] = await prisma.$queryRaw<{ config: string; url: string }[]>`
        SELECT "config"::text AS "config", "config"->>'webhookUrl' AS "url"
          FROM "notification_channels" WHERE "id" = ${id}`;
      expect(row!.url).toBe(`https://api.example.test/webhooks/chat/${id}`);
      expect(row!.config).not.toContain(secret);

      // --json: one document, and no secret in it.
      api.reply("setWebhook", ANSWERS.done());
      const json = await cli(
        ["chat:webhook:set", id, "--base-url", "https://api.example.test", "--json"],
        {
          env,
          client: prisma,
        },
      );
      expect(json.json()).toMatchObject({
        command: "chat:webhook:set",
        ok: true,
        result: { channelId: id, dialect, proof: dialect === "telegram" ? "header" : "path" },
      });
      expect(JSON.stringify(json.json())).not.toMatch(/secret_token|[A-Za-z0-9_-]{43}/);
    },
  );

  it("the command refuses a channel that is not a bot's, a messenger that refuses, and a command line it cannot read", async () => {
    const unknown = await cli(["chat:webhook:set", "no-such-channel"], { env, client: prisma });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr.join("\n")).toContain("is not the id of a CHAT_BOT_API channel");

    const id = await channel("bale");
    api.reply("setWebhook", ANSWERS.unauthorised());
    const refused = await cli(["chat:webhook:set", id], { env, client: prisma });
    expect(refused.code).toBe(1);
    expect(refused.lines.join("\n")).not.toContain(FIXTURE_TOKEN);
    // The messenger refused: the channel is as it was, with no secret it does not have.
    const [row] = await prisma.$queryRaw<{ secret: string | null }[]>`
      SELECT "config"->>'webhookSecret' AS "secret" FROM "notification_channels" WHERE "id" = ${id}`;
    expect(row!.secret).toBeNull();

    for (const argv of [
      ["chat:webhook:set"],
      ["chat:webhook:set", id, "--base-url", "http://plain.example"],
    ]) {
      const usage = await cli(argv, { env, client: prisma });
      expect(usage.code).toBe(3);
      expect(usage.stderr.join("\n")).toContain("usage: quarkino chat:webhook:set <channelId>");
    }
  });
});
