import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../../helpers/contract.js";
import { expectPersisted } from "../../../helpers/round-trip.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, WIDGETS, auditOf, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * A chat widget, created (#183 D2): its key minted by the server, its sites
 * held to exact https origins, its teams to the organisation's active ones,
 * its config to a closed schema, and audited.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
});

const post = (headers: Record<string, string>, payload: unknown) =>
  app.inject({ method: "POST", url: WIDGETS, headers, payload: payload as object });

async function world() {
  const a = await organization();
  const admin = await operator(app, a, ["helpdesk:configure"]);
  return { a, admin };
}

const CONFIG = {
  appearance: { primaryColor: "#0B5FFF", position: "bottom-left", offsetX: 24 },
  texts: { en: { title: "Ask us", greeting: "Hi!" }, fa: { title: "بپرسید" } },
  preChat: {
    enabled: true,
    fields: [
      { key: "email", type: "email", required: "offline_only" },
      {
        key: "topic",
        type: "select",
        label: { en: "Topic" },
        options: [{ value: "orders", label: { en: "Orders", fa: "سفارش‌ها" } }],
      },
    ],
  },
  features: { rating: true, transcript: false },
};

describe("POST /admin/helpdesk/widgets — create a chat widget", () => {
  it("S1 201 · round-trip — the key is minted, the sites normalised, the row and the audit read back", async () => {
    const { a, admin } = await world();
    const t = await team(a.id);
    const res = await post(admin.headers, {
      name: "  Shop chat ",
      departmentIds: [t.id],
      allowedOrigins: [
        "https://Shop.Example/",
        "https://shop.example",
        "https://m.shop.example:8443",
      ],
      identityMode: "instance_session",
      config: CONFIG,
    });
    expect(res.statusCode).toBe(201);
    const { widget } = res.json();
    expect(widget).toMatchObject({
      name: "Shop chat",
      state: "active",
      isActive: true,
      departmentIds: [t.id],
      allowedOrigins: ["https://shop.example", "https://m.shop.example:8443"],
      identityMode: "instance_session",
      offlineMode: "ticket",
      hasJwtSecret: false,
      jwtSecretRotatedAt: null,
      revokedAt: null,
      config: CONFIG,
    });
    expect(widget.key).toMatch(/^hw_[A-Za-z0-9_-]{24}$/);
    await expectPersisted(
      "helpdeskWidget",
      { id: widget.id },
      {
        organizationId: a.id,
        key: widget.key,
        allowedOrigins: ["https://shop.example", "https://m.shop.example:8443"],
        jwtSecret: null,
      },
    );
    const back = await app.inject({
      method: "GET",
      url: `${WIDGETS}/${widget.id}`,
      headers: admin.headers,
    });
    expect(back.json().widget).toEqual(widget);
    const [entry] = await auditOf("helpdesk.widget.created");
    expect(entry).toMatchObject({
      actorId: admin.id,
      targetType: "helpdesk_widget",
      targetId: widget.id,
      organizationId: a.id,
    });
  });

  it("S2 201 · happy — a name alone: no site, no team, an empty config, anonymous; two widgets, two keys", async () => {
    const { admin } = await world();
    const first = (await post(admin.headers, { name: "One" })).json().widget;
    const second = (await post(admin.headers, { name: "Two", isActive: false })).json().widget;
    expect(first).toMatchObject({
      allowedOrigins: [],
      departmentIds: [],
      config: {},
      identityMode: "anonymous",
      state: "active",
    });
    expect(second.state).toBe("inactive");
    expect(second.key).not.toBe(first.key);
  });

  it("🔒 S3 422 · validation — a lookalike, an http, a wildcard and a path are each named; nothing written", async () => {
    const { admin } = await world();
    const res = await post(admin.headers, {
      name: "Shop",
      allowedOrigins: [
        "https://shop.example",
        "http://shop.example",
        "https://*.shop.example",
        "https://shop.example/chat",
        "https://user@shop.example",
      ],
    });
    const envelope = expectFieldValidationError(res, "allowedOrigins.1");
    expect(envelope.key).toBe("helpdesk.widget_config_invalid");
    expect(Object.keys(envelope.details?.fields ?? {}).sort()).toEqual([
      "allowedOrigins.1",
      "allowedOrigins.2",
      "allowedOrigins.3",
      "allowedOrigins.4",
    ]);
    expect(await prisma.helpdeskWidget.count()).toBe(0);
  });

  it("🔒 S4 422 · ownership — another organisation's team, an inactive one and a missing one are refused", async () => {
    const { a, admin } = await world();
    const theirs = await team((await organization()).id);
    const asleep = await prisma.department.update({
      where: { id: (await team(a.id)).id },
      data: { isActive: false },
    });
    const res = await post(admin.headers, {
      name: "Shop",
      departmentIds: [theirs.id, asleep.id, "cm_missing"],
    });
    const envelope = expectFieldValidationError(res, "departmentIds.0");
    expect(envelope.details?.fields).toMatchObject({
      "departmentIds.1": expect.any(String),
      "departmentIds.2": expect.any(String),
    });
    expect(await prisma.helpdeskWidget.count()).toBe(0);
  });

  it("S5 422 · validation — a form with a repeated key, a select without choices, a text with some", async () => {
    const { admin } = await world();
    const res = await post(admin.headers, {
      name: "Shop",
      config: {
        preChat: {
          fields: [
            { key: "name", type: "text" },
            { key: "name", type: "email" },
            { key: "pick", type: "select" },
            { key: "note", type: "text", options: [{ value: "a", label: { en: "A" } }] },
          ],
        },
      },
    });
    const envelope = expectFieldValidationError(res, "config.preChat.fields.1.key");
    expect(envelope.details?.fields).toMatchObject({
      "config.preChat.fields.2.options": expect.any(String),
      "config.preChat.fields.3.options": expect.any(String),
    });
  });

  it("🔒 S6 400 · validation — the config is closed and bounded: an unknown key, a colour, an over-long text, a secret", async () => {
    const { admin } = await world();
    expectValidationError(await post(admin.headers, {}), "name");
    for (const config of [
      { script: "<script>" },
      { appearance: { primaryColor: "red" } },
      { appearance: { avatarAssetId: "cm_x" } },
      { texts: { en: { greeting: "x".repeat(501) } } },
      { texts: { "EN!": { title: "x" } } },
      { texts: { en: { title: "x", html: "<b>" } } },
      {
        preChat: { fields: Array.from({ length: 11 }, (_, i) => ({ key: `f${i}`, type: "text" })) },
      },
      { proactive: { enabled: true } },
    ]) {
      const res = await post(admin.headers, { name: "Shop", config });
      expect(res.statusCode, JSON.stringify(config)).toBe(400);
    }
    // A caller cannot supply the key, the secret or the organisation.
    for (const extra of [{ key: "hw_mine" }, { jwtSecret: "s" }, { organizationId: "x" }]) {
      expect((await post(admin.headers, { name: "Shop", ...extra })).statusCode).toBe(400);
    }
    const tooMany = Array.from({ length: 21 }, (_, i) => `https://s${i}.shop.example`);
    expectValidationError(await post(admin.headers, { name: "S", allowedOrigins: tooMany }));
    expect(await prisma.helpdeskWidget.count()).toBe(0);
  });

  it("S7 401 · unauth — no session, whatever the body", async () => {
    const res = await app.inject({ method: "POST", url: WIDGETS, payload: { nope: 1 } });
    expectError(res, 401, "UNAUTHORIZED");
    expect(res.json().error.details?.fields).toBeUndefined();
  });

  it("S8 403 · forbidden — an agent who works the desk does not configure it", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work", "helpdesk:oversee"]);
    expectError(await post(agent.headers, { name: "Shop" }), 403, "FORBIDDEN");
    expect(await prisma.helpdeskWidget.count()).toBe(0);
  });
});
