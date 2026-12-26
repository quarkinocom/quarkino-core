import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * What a new organisation is given, which the kernel declares and a module
 * wraps (#348). An organisation made through the API had no stock location
 * until the next release synced the reference data: its first piece of stock
 * was a 409 nobody there could do anything about. Held over HTTP, with commerce
 * composed and without it.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { defineDecorator } = await import("../../src/services/decoration/define.js");
const { ORGANIZATION_PROVISION } = await import("../../src/modules/kernel/public/organizations.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");

let app: FastifyInstance | undefined;
afterAll(() => app?.close());
beforeEach(() => resetDatabase());

async function create(on: FastifyInstance, key: string) {
  const { cookie } = await asAdmin(on, ["organizations:manage"]);
  return on.inject({
    method: "POST",
    url: "/admin/organizations",
    headers: { cookie },
    payload: { key, name: "Branch" },
  });
}

describe("kernel.organization.provision — what a new organisation is given (#348)", () => {
  it("🔴 with commerce, its default stock location is there when the create answers", async () => {
    app = await buildApp();
    const res = await create(app, "branch");
    expect(res.statusCode, res.body).toBe(201);
    const { id } = res.json().organization;
    expect(
      await prisma.stockLocation.findMany({
        where: { organizationId: id },
        select: { key: true, name: true, isDefault: true },
      }),
    ).toEqual([{ key: "default", name: "Default location", isDefault: true }]);
  });

  it("is the kernel's, and commerce wraps it only where commerce is composed", () => {
    const wrappers = (...modules: [string, ...string[]]) =>
      composeSelection(selectModules(modules), undefined)
        .slot<{ key: string; target: string }>("decorators")
        .owned.filter(({ entry }) => entry.target === ORGANIZATION_PROVISION.id)
        .map(({ owner, entry }) => `${owner}:${entry.key}`);
    expect(wrappers("content", "commerce")).toEqual(["commerce:commerce.stock-location"]);
    expect(wrappers("content")).toEqual([]);
  });

  it("a module that refuses leaves no organisation behind, and its key free", async () => {
    const refusing = defineModule({
      id: "organizations_failing",
      label: "Failing provisioning",
      description: "Wraps the organisation point with a write that throws.",
      contributes: {
        decorators: [
          defineDecorator(ORGANIZATION_PROVISION, {
            key: "organizations_failing.provision",
            order: 200,
            decorate: (inner) => async (organization) => {
              await inner(organization);
              throw new Error("the module's store is unreachable");
            },
          }),
        ],
      },
    });
    const broken = await buildApp({ modules: [refusing] });
    try {
      expect((await create(broken, "branch")).statusCode).toBe(500);
      expect(await prisma.organization.count({ where: { key: "branch" } })).toBe(0);
      expect(await prisma.organizationKeyClaim.count({ where: { key: "branch" } })).toBe(0);
    } finally {
      await broken.close();
    }
  });
});
