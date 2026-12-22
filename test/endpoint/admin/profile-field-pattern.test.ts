import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

const declare = (cookie: string, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/admin/profile-fields",
    headers: { cookie },
    payload: { key: "postcode", type: "text", label: "Postcode", ...body },
  });

describe("POST /admin/profile-fields — #146: a text field's pattern", () => {
  it("🔴 F-146.3: a pattern that is not a regular expression is refused where it is written", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await declare(admin.cookie, { config: { pattern: "([" } });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("config.pattern");
  });

  it("F-146.3: only a text or long-text field takes one", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await declare(admin.cookie, { type: "number", config: { pattern: "^a$" } });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("config.pattern");
  });

  it("F-146.3: a pattern that compiles is stored with the definition", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await declare(admin.cookie, { config: { pattern: "^[0-9]{5}$" } });
    expect(res.statusCode, res.body).toBe(201);
    const row = await expectPersisted("profileFieldDefinition", { key: "postcode" });
    expect(row.config).toMatchObject({ pattern: "^[0-9]{5}$" });
  });

  it("F-146.3: a pattern over the length cap is refused", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await declare(admin.cookie, { config: { pattern: "a".repeat(201) } });
    expect(res.statusCode, res.body).toBe(422);
  });
});

describe("PATCH /me/profile — #146: a value is checked against its field's pattern", () => {
  it("🔴 F-146.3: a value that does not match is refused by field, a value that does is stored", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const made = await declare(admin.cookie, { config: { pattern: "^\\d{10}$" } });
    expect(made.statusCode, made.body).toBe(201);
    const me = await asUser(app);

    const bad = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: me.cookie },
      payload: { metadata: { postcode: "12ab" } },
    });
    expect(bad.statusCode, bad.body).toBe(422);
    expect(bad.json().error.details.fields.postcode).toBe("Does not match the required format.");

    const good = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: me.cookie },
      payload: { metadata: { postcode: "1234567890" } },
    });
    expect(good.statusCode, good.body).toBe(200);
  });

  it("🔴 F-146.3: a value over the field's maximum (1000 when none) is refused before the pattern runs", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await declare(admin.cookie, { config: { pattern: "^a+$" } });
    const me = await asUser(app);
    const long = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: me.cookie },
      payload: { metadata: { postcode: "a".repeat(1001) } },
    });
    expect(long.statusCode, long.body).toBe(422);
    expect(long.json().error.details.fields.postcode).toMatch(/1000/);
  });

  it("🔴 F-146.3: a field whose own maximum is larger still runs its pattern on 1000 characters at most", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await declare(admin.cookie, { config: { pattern: "^a+$", maxLength: 100_000 } });
    const me = await asUser(app);
    const long = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: me.cookie },
      payload: { metadata: { postcode: "a".repeat(1001) } },
    });
    expect(long.statusCode, long.body).toBe(422);
    expect(long.json().error.details.fields.postcode).toMatch(/1000/);
  });

  it("F-146.3: an empty answer clears even a patterned field", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await declare(admin.cookie, { config: { pattern: "^\\d+$" } });
    const me = await asUser(app);
    const cleared = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: { cookie: me.cookie },
      payload: { metadata: { postcode: "" } },
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
  });
});

describe("POST /admin/profile-fields — #146: a pattern that can stall the server", () => {
  it("🔴 F-146.3: a catastrophic pattern is refused where it is written", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    for (const pattern of ["^(a+)+$", "(a|a)*", "(x+x+)+y", "^\\d*\\d*\\d*\\d*x$"]) {
      const res = await declare(admin.cookie, { config: { pattern } });
      expect(res.statusCode, pattern).toBe(422);
      expect(res.json().error.details.fields).toHaveProperty("config.pattern");
    }
  });
});
