import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createUser } = await import("../../src/repositories/user/user.repository.js");
const { acceptancesForRegistration } =
  await import("../../src/services/documents/terms.service.js");
const { createSubmission } =
  await import("../../src/repositories/form/form-submission.repository.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { publishEntry } = await import("../../src/repositories/content/entry.repository.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");

await composeFirstParty();

/**
 * The first five domain events, where each is stated (M76 T76.3): the row is
 * written by the transaction that makes the fact true, so the fact and its
 * event are both there or neither is.
 */

const stated = () =>
  prisma.domainEventOutbox
    .findMany({ orderBy: { occurredAt: "asc" } })
    .then((rows) => rows.map((row) => ({ key: row.eventKey, payload: row.payload })));

const ORDER = {
  organizationId: ROOT_ORGANIZATION_ID,
  email: "buyer@example.test",
  subtotalCents: 1000,
  discountCents: 0,
  shippingCents: 0,
  totalCents: 1000,
  netCents: 1000,
  vatCents: 0,
  shippingVatInclusive: true,
  giftPackaging: false,
  deliveryType: "HOME_DELIVERY" as const,
  lines: [],
};

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  bustWorkflowCache();
});

describe("the first five events are stated with their facts", () => {
  it("kernel.user.registered: with the account, and not for the loser of the race", async () => {
    // No document is required at registration here: the question is asked and owes nothing.
    const none = await acceptancesForRegistration(undefined, {});
    const user = await createUser("new@example.test", none);
    expect(await stated()).toEqual([
      { key: "kernel.user.registered", payload: { userId: user.id } },
    ]);
    // The unique email refuses the second create, and its event goes with it.
    await expect(createUser("new@example.test", none)).rejects.toThrow();
    expect(await stated()).toHaveLength(1);
  });

  it("engagement.form.submitted and kernel.form.submitted: one fact, ids only, none of the answers", async () => {
    const form = await prisma.form.create({ data: { slug: "contact", title: "Contact" } });
    const submission = await createSubmission({
      formId: form.id,
      organizationId: form.organizationId,
      userId: null,
      contactName: "Someone Named",
      contactEmail: "someone@example.test",
      contactPhone: null,
      valuesJson: [{ key: "message", value: "a private sentence" }],
      ipAddress: null,
      userAgent: null,
    });
    const rows = await stated();
    const payload = {
      submissionId: submission.id,
      formId: form.id,
      organizationId: form.organizationId,
    };
    // The published webhook, and the kernel's (#182 C7), which a module reacts
    // to without depending on engagement.
    expect(rows).toEqual([
      { key: "engagement.form.submitted", payload },
      { key: "kernel.form.submitted", payload },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/someone|private/);
  });

  it("content.entry.published: at the one write, saying whether it was live already", async () => {
    const type = await prisma.contentType.create({
      data: { key: "note", name: "Note", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "First", slug: "first", data: {} },
    });
    await publishEntry(entry.id);
    await publishEntry(entry.id);
    const payload = {
      entryId: entry.id,
      organizationId: entry.organizationId,
      typeKey: "note",
      slug: "first",
      entryLocale: entry.locale,
    };
    expect(await stated()).toEqual([
      { key: "content.entry.published", payload: { ...payload, republished: false } },
      { key: "content.entry.published", payload: { ...payload, republished: true } },
    ]);
  });

  it("commerce.order.placed: with the order, and not when its hook rolls it back", async () => {
    const order = await createOrder(ORDER);
    expect(await stated()).toEqual([
      {
        key: "commerce.order.placed",
        payload: { orderId: order.id, organizationId: ROOT_ORGANIZATION_ID },
      },
    ]);

    await expect(
      createOrder(
        { ...ORDER, email: "second@example.test" },
        { afterCreate: () => Promise.reject(new Error("the slot is taken")) },
      ),
    ).rejects.toThrow("the slot is taken");
    expect(await prisma.order.count()).toBe(1);
    expect(await stated()).toHaveLength(1);
  });

  it("commerce.order.stateChanged: with the move, naming the transition and both states", async () => {
    const order = await createOrder({ ...ORDER, stateKey: "pending_payment" });
    await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });
    const moved = (await stated()).filter((row) => row.key === "commerce.order.stateChanged");
    expect(moved).toHaveLength(1);
    expect(moved[0]!.payload).toMatchObject({
      orderId: order.id,
      organizationId: ROOT_ORGANIZATION_ID,
      from: "pending_payment",
      to: "paid",
    });
    expect((moved[0]!.payload as { transition: string }).transition).toEqual(expect.any(String));

    // A move the workflow refuses states nothing more.
    await expect(
      transitionOrder(order.id, "paid", { kind: "system", reason: "test" }),
    ).rejects.toThrow();
    expect(
      (await stated()).filter((row) => row.key === "commerce.order.stateChanged"),
    ).toHaveLength(1);
  });
});
