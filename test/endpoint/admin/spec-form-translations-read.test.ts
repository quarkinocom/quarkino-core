import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

/**
 * GET /admin/spec-forms/{id} — #135: the translations written through the
 * `…/translations/{locale}` routes can be read back.
 *   → docs/endpoints/scenarios/admin-specs/GET_admin_spec-forms_id.md
 */
let app: FastifyInstance;
let cookie: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  cookie = (await asAdmin(app)).cookie;
});

const put = (url: string, payload: unknown) =>
  app.inject({ method: "PUT", url, headers: { cookie }, payload: payload as object });
const getForm = (id: string) =>
  app.inject({ method: "GET", url: `/admin/spec-forms/${id}`, headers: { cookie } });

async function seed() {
  const form = await prisma.specForm.create({ data: { key: "phones", name: "Phones" } });
  const group = await prisma.specGroup.create({
    data: { formId: form.id, name: "Body", description: "The body" },
  });
  const key = await prisma.specKey.create({
    data: {
      formId: form.id,
      groupId: group.id,
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue"],
    },
  });
  return { form, group, key };
}

describe("GET /admin/spec-forms/{id} — #135: the translations read back", () => {
  it("🔴 #135: every translation written for the form, a group and a key comes back, by field and locale", async () => {
    const { form, group, key } = await seed();
    const base = `/admin/spec-forms/${form.id}`;
    expect(
      (await put(`${base}/translations/fa`, { name: "گوشی", description: "d" })).statusCode,
    ).toBe(200);
    expect(
      (await put(`${base}/groups/${group.id}/translations/fa`, { name: "بدنه" })).statusCode,
    ).toBe(200);
    const keyWrite = await put(`${base}/groups/${group.id}/keys/${key.id}/translations/fa`, {
      label: "رنگ",
      unit: "u",
      options: { red: "قرمز" },
    });
    expect(keyWrite.statusCode, keyWrite.body).toBe(200);

    const read = (await getForm(form.id)).json().form;
    expect(read.translations).toEqual({ name: { fa: "گوشی" }, description: { fa: "d" } });
    const g = read.groups[0];
    expect(g.translations).toEqual({ name: { fa: "بدنه" } });
    expect(g.keys[0].translations).toEqual({ label: { fa: "رنگ" }, unit: { fa: "u" } });
    expect(g.keys[0].optionLabels).toEqual({ fa: { red: "قرمز" } });
  });

  it("#135: nothing written is an empty object, not a missing property", async () => {
    const { form } = await seed();
    const read = (await getForm(form.id)).json().form;
    expect(read.translations).toEqual({});
    expect(read.groups[0].translations).toEqual({});
    expect(read.groups[0].keys[0].translations).toEqual({});
    expect(read.groups[0].keys[0].optionLabels).toEqual({});
  });

  it("#135: a rewrite replaces its own value, and does not duplicate it", async () => {
    const { form } = await seed();
    const url = `/admin/spec-forms/${form.id}/translations/fa`;
    await put(url, { name: "یک" });
    await put(url, { name: "دو" });
    expect((await getForm(form.id)).json().form.translations.name).toEqual({ fa: "دو" });
  });
});
