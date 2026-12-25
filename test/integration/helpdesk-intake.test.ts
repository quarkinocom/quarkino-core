import type { Job } from "bullmq";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as TicketService from "../../src/services/helpdesk/ticket/ticket.service.js";

/** Makes C4's `openTicket` throw, to fail the handler halfway through its transaction. */
const sabotage = vi.hoisted(() => ({ openTicket: false }));
vi.mock("../../src/services/helpdesk/ticket/ticket.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof TicketService>();
  return {
    ...actual,
    openTicket: (...args: Parameters<typeof actual.openTicket>) => {
      if (sabotage.openTicket) return Promise.reject(new Error("the ticket counter is down"));
      return actual.openTicket(...args);
    },
  };
});
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { composeFirstParty } = await import("../helpers/composition.js");
const { createSubmission } =
  await import("../../src/repositories/form/form-submission.repository.js");
const { domainEventQueue } = await import("../../src/lib/queue/queues.js");
const { deliveryIdOf, dispatchAll, processDomainEventJob } =
  await import("../../src/services/events/dispatch.js");
const { handlersOf } = await import("../../src/services/events/registry.js");
const {
  INTAKE_FORMS_SETTING,
  formMessageBody,
  ticketFromFormHandler,
  ticketFromFormSubmission,
  ticketFromOrderContact,
} = await import("../../src/services/helpdesk/ticket/intake.service.js");
const { HELPDESK_MESSAGE_BODY_MAX } =
  await import("../../src/services/helpdesk/core/message.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { listMessages } = await import("../../src/services/helpdesk/core/conversation.service.js");
const { deskMessage } = await import("../../src/services/helpdesk/realtime/events.js");

await composeFirstParty();

/**
 * Tickets from forms and orders (#182 C7). A form's submission, on the
 * kernel's `kernel.form.submitted`, opens a conversation, the requester's
 * first public message and the ticket, in one transaction, when the form's
 * organisation names the form in `helpdesk_intake_forms`; once per
 * submission, however often the event is delivered.
 */

let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

async function organization() {
  return prisma.organization.create({ data: { key: `seller-${unique()}`, name: "Seller" } });
}

async function form(organizationId: string, title = "Contact the shop") {
  return prisma.form.create({
    data: { organizationId, slug: `contact-${unique()}`, title, status: "PUBLISHED" },
  });
}

/** The instance's row of the setting, and an organisation's override naming its forms. */
async function switchOn(organizationId: string, ...formIds: string[]) {
  await prisma.setting.upsert({
    where: { key: INTAKE_FORMS_SETTING },
    create: {
      key: INTAKE_FORMS_SETTING,
      group: "helpdesk",
      label: "Intake forms",
      type: "TEXTAREA",
      value: "",
    },
    update: {},
  });
  if (organizationId === ROOT_ORGANIZATION_ID) {
    await prisma.setting.update({
      where: { key: INTAKE_FORMS_SETTING },
      data: { value: formIds.join("\n") },
    });
    return;
  }
  await prisma.organizationSetting.upsert({
    where: { organizationId_key: { organizationId, key: INTAKE_FORMS_SETTING } },
    create: { organizationId, key: INTAKE_FORMS_SETTING, value: formIds.join("\n") },
    update: { value: formIds.join("\n") },
  });
}

async function account(email = `buyer-${unique()}@example.test`) {
  return prisma.user.create({ data: { email, firstName: "Ana", lastName: "Buyer" } });
}

function submit(
  f: { id: string; organizationId: string },
  by: { userId?: string; email?: string; phone?: string } = {},
) {
  return createSubmission({
    formId: f.id,
    organizationId: f.organizationId,
    userId: by.userId ?? null,
    contactName: "Sam Guest",
    contactEmail: by.phone ? null : (by.email ?? `guest-${unique()}@example.test`),
    contactPhone: by.phone ?? null,
    valuesJson: [
      { key: "topic", label: "Topic", type: "TEXT", value: "My parcel never arrived" },
      { key: "colours", label: "Colours", type: "CHECKBOX", value: ["red", "blue"] },
      { key: "note", label: "Note", type: "TEXT", value: "" },
    ],
    ipAddress: null,
    userAgent: null,
    locale: "fa",
  });
}

const payloadOf = (s: { id: string; formId: string; organizationId: string }) => ({
  submissionId: s.id,
  formId: s.formId,
  organizationId: s.organizationId,
});

const conversations = () =>
  prisma.helpdeskConversation.findMany({
    include: { messages: { orderBy: { seq: "asc" } }, ticket: true },
    orderBy: { createdAt: "asc" },
  });

/** Run one delivery the dispatcher enqueued through the worker's own processor. */
async function work(id: string) {
  const job = await domainEventQueue.getJob(id);
  if (!job) throw new Error(`no job ${id} on the queue`);
  const tried = { ...job.asJSON(), id: job.id, name: job.name, data: job.data } as unknown as Job;
  Object.assign(tried, { attemptsMade: 0, opts: job.opts });
  await processDomainEventJob(tried);
}

beforeEach(async () => {
  await resetDatabase();
  await domainEventQueue.obliterate({ force: true });
  sabotage.openTicket = false;
});

afterAll(async () => {
  await domainEventQueue.obliterate({ force: true });
});

describe("a form's submission opens a ticket (#182 C7)", () => {
  it("S1: a switched-on form opens one conversation, one public requester message and ticket 1", async () => {
    const org = await organization();
    const f = await form(org.id);
    await switchOn(org.id, f.id);
    const submission = await submit(f);

    const result = await ticketFromFormSubmission(payloadOf(submission));
    expect(result).toMatchObject({ kind: "opened", ticketNumber: 1 });

    const [conversation, ...more] = await conversations();
    expect(more).toEqual([]);
    expect(conversation).toMatchObject({
      organizationId: org.id,
      channel: "form",
      externalThreadId: submission.id,
      lastSeq: 1,
      lastPublicSeq: 1,
      lastPreview: expect.stringContaining("Topic: My parcel never arrived"),
    });
    expect(conversation!.messages).toHaveLength(1);
    expect(conversation!.messages[0]).toMatchObject({
      seq: 1,
      publicSeq: 1,
      kind: "TEXT",
      visibility: "PUBLIC",
      authorType: "REQUESTER",
      channel: "form",
      body: "Topic: My parcel never arrived\nColours: red, blue",
    });
    // Published after the commit (the publisher answers `skipped` until C9).
    expect(conversation!.messages[0]!.publishedAt).not.toBeNull();
    expect(conversation!.ticket).toMatchObject({
      organizationId: org.id,
      number: 1,
      subject: "Contact the shop",
      status: "NEW",
      sourceType: "form_submission",
      sourceId: submission.id,
    });
  });

  it("S2: the same event delivered twice, and twice at once, opens one", async () => {
    const org = await organization();
    const f = await form(org.id);
    await switchOn(org.id, f.id);
    const submission = await submit(f);

    const first = await ticketFromFormSubmission(payloadOf(submission));
    const again = await ticketFromFormSubmission(payloadOf(submission));
    expect(first).toMatchObject({ kind: "opened", ticketNumber: 1 });
    expect(again).toEqual({
      kind: "existing",
      conversationId: (first as { conversationId: string }).conversationId,
      ticketNumber: 1,
    });

    const other = await submit(f);
    const racing = await Promise.all(
      Array.from({ length: 6 }, () => ticketFromFormSubmission(payloadOf(other))),
    );
    expect(racing.filter((r) => r.kind === "opened")).toHaveLength(1);
    expect(new Set(racing.map((r) => (r as { conversationId: string }).conversationId)).size).toBe(
      1,
    );

    const rows = await conversations();
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.messages.length)).toEqual([1, 1]);
    // The losers rolled back with the number they took: the second ticket is 2.
    expect(rows.map((row) => row.ticket?.number)).toEqual([1, 2]);
  });

  it("S3: a form that is not switched on opens nothing", async () => {
    const org = await organization();
    const [on, off] = await Promise.all([form(org.id), form(org.id)]);
    await switchOn(org.id, on.id);

    expect(await ticketFromFormSubmission(payloadOf(await submit(off)))).toEqual({
      kind: "skipped",
      reason: "form_not_switched_on",
    });
    // Another organisation naming the form switches nothing on here.
    const elsewhere = await organization();
    await switchOn(elsewhere.id, off.id);
    expect(await ticketFromFormSubmission(payloadOf(await submit(off)))).toMatchObject({
      kind: "skipped",
    });
    // No setting row at all is none.
    await prisma.organizationSetting.deleteMany({});
    await prisma.setting.deleteMany({ where: { key: INTAKE_FORMS_SETTING } });
    expect(await ticketFromFormSubmission(payloadOf(await submit(on)))).toMatchObject({
      kind: "skipped",
    });

    expect(await prisma.helpdeskConversation.count()).toBe(0);
    expect(await prisma.helpdeskCounter.count()).toBe(0);
  });

  it("S4: a signed-in submitter is the requester by account; a guest by the form's address", async () => {
    const org = await organization();
    const f = await form(org.id);
    await switchOn(org.id, f.id);
    const user = await account();

    await ticketFromFormSubmission(
      payloadOf(await submit(f, { userId: user.id, email: user.email ?? undefined })),
    );
    await ticketFromFormSubmission(payloadOf(await submit(f, { email: "walk-in@example.test" })));

    const [mine, guest] = await conversations();
    expect(mine).toMatchObject({
      requesterUserId: user.id,
      requesterEmail: null,
      requesterName: "Sam Guest",
      requesterLocale: "fa",
    });
    expect(mine!.messages[0]).toMatchObject({ authorType: "REQUESTER", authorUserId: user.id });
    expect(guest).toMatchObject({
      requesterUserId: null,
      requesterVisitorId: null,
      requesterEmail: "walk-in@example.test",
      requesterName: "Sam Guest",
    });
    expect(guest!.messages[0]).toMatchObject({
      authorType: "REQUESTER",
      authorUserId: null,
      authorVisitorId: null,
    });
  });

  it("S4b: a guest who gave only a phone opens nothing, and the handler does not fail", async () => {
    const org = await organization();
    const f = await form(org.id);
    await switchOn(org.id, f.id);
    // The conversation's own check wants an account, a visitor or an address;
    // without this skip the insert would fail on every retry.
    expect(
      await ticketFromFormSubmission(payloadOf(await submit(f, { phone: "+989121234567" }))),
    ).toEqual({ kind: "skipped", reason: "no_requester_contact" });
    expect(await conversations()).toEqual([]);
  });

  it("S5: the conversation and the ticket are the form's organisation's, numbered there", async () => {
    const [a, b] = await Promise.all([organization(), organization()]);
    const [fa, fb] = await Promise.all([form(a.id), form(b.id)]);
    await switchOn(a.id, fa.id);
    await switchOn(b.id, fb.id);
    const root = await form(ROOT_ORGANIZATION_ID);
    await switchOn(ROOT_ORGANIZATION_ID, root.id);

    await ticketFromFormSubmission(payloadOf(await submit(fa)));
    await ticketFromFormSubmission(payloadOf(await submit(fb)));
    await ticketFromFormSubmission(payloadOf(await submit(fa)));
    await ticketFromFormSubmission(payloadOf(await submit(root)));

    const rows = await conversations();
    expect(
      rows.map((row) => [row.organizationId, row.ticket?.organizationId, row.ticket?.number]),
    ).toEqual([
      [a.id, a.id, 1],
      [b.id, b.id, 1],
      [a.id, a.id, 2],
      [ROOT_ORGANIZATION_ID, ROOT_ORGANIZATION_ID, 1],
    ]);

    // An event naming another organisation than the submission's reads nothing,
    // even where that organisation names the form.
    await switchOn(b.id, fb.id, fa.id);
    const stray = await submit(fa);
    expect(await ticketFromFormSubmission({ ...payloadOf(stray), organizationId: b.id })).toEqual({
      kind: "skipped",
      reason: "submission_not_found",
    });
    expect(await prisma.helpdeskConversation.count()).toBe(4);
  });

  it("S6: an empty or an oversized submission still opens a message the append takes", () => {
    const base = {
      id: "s",
      formId: "f",
      organizationId: "o",
      formTitle: "Contact",
      userId: null,
      contactName: null,
      contactEmail: "x@example.test",
      contactPhone: null,
      locale: null,
    };
    expect(formMessageBody({ ...base, answers: [{ label: "Note", value: "  " }] })).toBe("Contact");
    const long = formMessageBody({
      ...base,
      answers: [{ label: "Note", value: "x".repeat(20_000) }],
    });
    expect(Array.from(long)).toHaveLength(HELPDESK_MESSAGE_BODY_MAX);
  });
});

describe("what the desk shows of a signed-in submitter (#182 T1)", () => {
  it("a form sent as 'Local' by an account called 'Global': the desk's thread and event name no account", async () => {
    const org = await organization();
    const f = await form(org.id);
    await switchOn(org.id, f.id);
    const u = await prisma.user.create({
      data: { email: `global-${unique()}@example.test`, firstName: "Global", lastName: "Account" },
    });
    const submission = await createSubmission({
      formId: f.id,
      organizationId: org.id,
      userId: u.id,
      contactName: "Local",
      contactEmail: `local-${unique()}@example.test`,
      contactPhone: null,
      valuesJson: [{ key: "topic", label: "Topic", type: "TEXT", value: "Where is it?" }],
      ipAddress: null,
      userAgent: null,
      locale: "en",
    });
    const opened = await ticketFromFormSubmission(payloadOf(submission));
    expect(opened.kind).toBe("opened");
    const id = (opened as { conversationId: string }).conversationId;
    expect(await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id } })).toMatchObject({
      requesterUserId: u.id,
      requesterName: "Local",
    });

    // The organisation's overseer, as a request acting there would build it.
    const scope = {
      userId: "op",
      orgId: org.id,
      allOrgs: false,
      oversee: true,
      work: false,
      leads: false,
      departmentIds: [],
      unroutedVisible: true,
    };
    const page = await listMessages(scope, id, {});
    expect(page.messages[0]).toMatchObject({ authorType: "REQUESTER", author: null });
    expect(JSON.stringify(page)).not.toMatch(/Global|Account/);

    const row = await prisma.helpdeskMessage.findFirstOrThrow({ where: { conversationId: id } });
    const said = await deskMessage(row);
    expect(said.data).toMatchObject({ authorType: "REQUESTER", author: null });
    expect(JSON.stringify(said.data)).not.toMatch(/Global|Account/);
  });
});

describe("through the domain-event bus", () => {
  it("S7: the helpdesk handles the kernel's event, not engagement's", () => {
    expect(handlersOf("kernel.form.submitted").map((h) => h.key)).toContain(
      ticketFromFormHandler.key,
    );
    expect(handlersOf("engagement.form.submitted").map((h) => h.key)).not.toContain(
      ticketFromFormHandler.key,
    );
  });

  it("S8: a failing handler fails its own delivery, never the submission, and its retry opens ticket 1", async () => {
    const org = await organization();
    const f = await form(org.id);
    await switchOn(org.id, f.id);
    sabotage.openTicket = true;

    // The submission commits with its events: the handler has not run yet.
    const submission = await submit(f);
    expect(await prisma.formSubmission.findUnique({ where: { id: submission.id } })).not.toBeNull();

    await dispatchAll();
    const row = await prisma.domainEventOutbox.findFirstOrThrow({
      where: { eventKey: "kernel.form.submitted" },
    });
    const id = deliveryIdOf(row.id, ticketFromFormHandler.key);
    await expect(work(id)).rejects.toThrow("the ticket counter is down");

    // Rolled back whole: no conversation, no message, no number taken.
    expect(await prisma.formSubmission.count()).toBe(1);
    expect(await prisma.helpdeskConversation.count()).toBe(0);
    expect(await prisma.helpdeskMessage.count()).toBe(0);
    expect(await prisma.helpdeskCounter.count()).toBe(0);

    sabotage.openTicket = false;
    await work(id);
    const [conversation] = await conversations();
    expect(conversation!.ticket).toMatchObject({ number: 1, sourceId: submission.id });
  });
});

describe("an order's contact the seller (#182 C7)", () => {
  it("S9: opens a ticket in the order's organisation, from its buyer, once per request", async () => {
    const org = await organization();
    const user = await account();
    const input = {
      organizationId: org.id,
      orderId: "order-1",
      requesterUserId: user.id,
      requesterName: "Ana Buyer",
      subject: "Where is order 1001?",
      body: "It was due on Monday.",
      clientMessageId: "6f1d3f7e-2b8a-4c55-9a51-0d6f1c2e9b10",
    };
    const first = await ticketFromOrderContact(input);
    const retry = await ticketFromOrderContact(input);
    const second = await ticketFromOrderContact({
      ...input,
      clientMessageId: "0b8a3c5e-9f41-4e2d-8c6b-7a1d2e3f4a5b",
    });
    expect(first).toMatchObject({ kind: "opened", ticketNumber: 1 });
    expect(retry).toMatchObject({ kind: "existing", ticketNumber: 1 });
    // An order may have several tickets.
    expect(second).toMatchObject({ kind: "opened", ticketNumber: 2 });
    // Another account reusing the key is refused, and is never handed the first one's ticket.
    const stranger = await account();
    await expect(
      ticketFromOrderContact({ ...input, requesterUserId: stranger.id }),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "helpdesk.message_id_taken" });

    const [conversation] = await conversations();
    expect(conversation).toMatchObject({
      organizationId: org.id,
      channel: "portal",
      requesterUserId: user.id,
      requesterEmail: null,
    });
    expect(conversation!.messages[0]).toMatchObject({
      authorUserId: user.id,
      body: "It was due on Monday.",
      clientMessageId: input.clientMessageId,
    });
    expect(conversation!.ticket).toMatchObject({
      subject: "Where is order 1001?",
      sourceType: "order",
      sourceId: "order-1",
    });
  });
});
