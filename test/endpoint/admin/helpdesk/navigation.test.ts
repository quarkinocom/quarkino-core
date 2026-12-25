import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * The helpdesk in the sidebar (#183): the desk for whoever reads a queue, and
 * the settings for whoever configures, apart. Before, the only item asked
 * `helpdesk_conversations.list`, so somebody holding `helpdesk:configure`
 * alone had no way in to the settings and widgets screens their grant opens.
 * `GET /admin/navigation`, S7 of its scenario document.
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

const DESK_ITEM = "engagement.helpdesk";
const SETTINGS_ITEM = "engagement.helpdesk_settings";

async function helpdeskItems(headers: Record<string, string>) {
  const res = await app.inject({ url: "/admin/navigation?badges=false", headers });
  expect(res.statusCode, res.body).toBe(200);
  return res
    .json<{ groups: { items: { key: string; path: string; label: string }[] }[] }>()
    .groups.flatMap(({ items }) => items)
    .filter(({ key }) => key.startsWith("engagement.helpdesk"));
}

describe("GET /admin/navigation — the helpdesk's two ways in", () => {
  it("S7 200 · happy — configure alone: the settings and not the desk; work alone: the desk and not the settings; both: both", async () => {
    const a = await organization();
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    const worker = await operator(app, a, ["helpdesk:work"]);
    const both = await operator(app, a, ["helpdesk:work", "helpdesk:configure"]);
    const overseer = await operator(app, a, ["helpdesk:oversee"]);

    const forConfigurer = await helpdeskItems(configurer.headers);
    expect(forConfigurer).toEqual([
      expect.objectContaining({
        key: SETTINGS_ITEM,
        path: "/engagement/helpdesk/settings",
        label: "Helpdesk settings",
      }),
    ]);
    // What the item opens answers them: the widgets, and a team's settings.
    const widgets = await app.inject({
      url: "/admin/helpdesk/widgets",
      headers: configurer.headers,
    });
    expect(widgets.statusCode, widgets.body).toBe(200);
    const t = await team(a.id);
    const settings = await app.inject({
      url: `/admin/helpdesk/departments/${t.id}/settings`,
      headers: configurer.headers,
    });
    expect(settings.statusCode, settings.body).toBe(200);

    expect((await helpdeskItems(worker.headers)).map(({ key }) => key)).toEqual([DESK_ITEM]);
    expect((await helpdeskItems(overseer.headers)).map(({ key }) => key)).toEqual([DESK_ITEM]);
    expect((await helpdeskItems(both.headers)).map(({ key }) => key)).toEqual([
      DESK_ITEM,
      SETTINGS_ITEM,
    ]);
  });

  it("S7 200 · locale — the item's label is the catalogue's, in the request's language", async () => {
    const a = await organization();
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    const [item] = await helpdeskItems({ ...configurer.headers, "accept-language": "fa" });
    expect(item).toMatchObject({ key: SETTINGS_ITEM, label: "تنظیمات پشتیبانی" });
  });
});
