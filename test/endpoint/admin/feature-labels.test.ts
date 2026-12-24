import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * The feature catalogue in the reader's language (#20 D14, D-012 G; backlog 1474).
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  cookie = (await asAdminWithCapability(app, ["features:manage"] as never)).cookie;
});

const PERSIAN = /[\u0600-\u06FF]/;
const get = (locale: string) =>
  app.inject({
    method: "GET",
    url: "/admin/features/",
    headers: { cookie, "accept-language": locale },
  });

interface Feature {
  key: string;
  label: string;
  labelKey: string | null;
  description: string;
  descriptionKey: string | null;
  group: string;
}

describe("GET /admin/features/ — the features in the reader's language", () => {
  it("🔴 L1 — names, descriptions and group headings are Persian in fa and English in en, with their keys", async () => {
    const fa = await get("fa");
    expect(fa.statusCode).toBe(200);
    const features: Feature[] = fa.json().features;
    expect(features.find((f) => f.key === "newsletter")).toMatchObject({
      label: "خبرنامه",
      labelKey: "engagement_feature.newsletter.label",
      descriptionKey: "engagement_feature.newsletter.description",
    });
    for (const feature of features) {
      expect(feature.label, feature.key).toMatch(PERSIAN);
      expect(feature.description, feature.key).toMatch(PERSIAN);
    }
    const groups = fa.json().groups as { key: string; label: string; labelKey: string | null }[];
    expect(new Set(groups.map((g) => g.key)), "one heading per group shown").toEqual(
      new Set(features.map((f) => f.group)),
    );
    expect(groups).toContainEqual({
      key: "platform",
      label: "سکو",
      labelKey: "kernel_feature.group.platform",
    });

    const en = await get("en");
    expect(en.json().features.find((f: Feature) => f.key === "newsletter").label).toBe(
      "Newsletter",
    );
    expect(en.json().groups).toContainEqual({
      key: "platform",
      label: "Platform",
      labelKey: "kernel_feature.group.platform",
    });
  });
});
