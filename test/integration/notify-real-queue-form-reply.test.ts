import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { syncNotificationEvents } from "../../src/services/notifications/events/sync.js";
import { deliveryJobIdFor } from "../../src/services/notifications/notify.js";
import { notificationDeliveryQueue } from "../../src/lib/queue/queues.js";
import { encryptSecret } from "../../src/lib/crypto/secret-box.js";
import {
  getSubmissionForAdmin,
  replyToSubmission,
} from "../../src/services/form/form-submission-admin.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { composeFirstParty } from "../helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * `form.admin_reply` against a real BullMQ queue (M30 T30.55, #624 AC 1).
 *
 * The sibling of `notify-real-queue.test.ts`, and the reason it is a separate
 * file rather than a reference to that one: **that file exercises exactly one
 * event key, `order.confirmation`.** T30.55's scenario document originally
 * cited it as the real-queue proof for the reply path, which was wrong — the
 * rule it was trying not to duplicate is per-event-key, and for
 * `form.admin_reply` nothing in the repository put BullMQ's own validation in
 * the loop at all. So this is not a second writer; it is the first.
 *
 * The gap is not hypothetical. BUG-NOTIFY-01 was a payload BullMQ **rejected**
 * — a dedupe key passed through as a job id, and BullMQ refuses any custom id
 * containing `:`. Because `notify()` is fire-and-forget, the request still
 * returned 2xx while the delivery row sat at QUEUED behind an empty queue. A
 * `vi.fn()` double accepts any options object, so 193 mocked files could not
 * have seen it, and the endpoint suite for this bundle cannot either.
 *
 * The reply path's dedupe key is `form-reply-${reply.id}` — a cuid, which
 * carries no colon today. That is a property of cuid rather than a decision
 * anybody made about job ids, which is precisely why it is worth an assertion:
 * the day the reply id format changes, this is what notices.
 *
 * Mocks NOTHING. `test/setup/per-worker-env.ts` guarantees the target is a test
 * logical database and never the app's index 0, so a `npm run worker` running
 * alongside the suite cannot claim a job enqueued here and email a real person.
 */
describe("form.admin_reply against a real BullMQ queue (T30.55)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await notificationDeliveryQueue.obliterate({ force: true });
    await syncNotificationEvents(prisma);
    await prisma.notificationChannel.create({
      data: {
        name: "SMTP · default",
        type: "EMAIL_SMTP",
        isDefault: true,
        isActive: true,
        config: {
          host: "smtp.test",
          port: 587,
          user: "u",
          password: encryptSecret("p"),
          fromEmail: "no-reply@test",
        },
      },
    });
  });

  afterAll(async () => {
    await notificationDeliveryQueue.obliterate({ force: true });
    await resetDatabase();
  });

  /** A lead to reply to, and the operator replying. */
  async function seedLead(contactEmail = "jane@example.test") {
    const field = await prisma.formFieldDefinition.create({
      data: { key: "email", label: "Email", type: "EMAIL" },
    });
    const form = await prisma.form.create({
      data: {
        slug: "apply",
        title: "Apply",
        status: "PUBLISHED",
        fields: { create: [{ fieldId: field.id, sortOrder: 0, required: true }] },
      },
    });
    const submission = await prisma.formSubmission.create({
      data: {
        formId: form.id,
        organizationId: ROOT_ORGANIZATION_ID,
        contactEmail,
        contactName: "Jane Doe",
        valuesJson: [{ key: "email", label: "Email", type: "EMAIL", value: contactEmail }],
      },
    });
    const admin = await prisma.user.create({
      data: { email: `op-${Date.now()}@staff.test`, role: "ADMIN", emailVerifiedAt: new Date() },
    });
    return { submission, admin };
  }

  it("actually enqueues — BullMQ accepts the job id the reply path generates", async () => {
    const { submission, admin } = await seedLead();

    await replyToSubmission(
      submission.id,
      admin.id,
      "Thanks — we will be in touch.",
      ROOT_ORGANIZATION_ID,
    );

    // The assertion the endpoint suite cannot make, because it doubles the
    // notifier: a job really landed in Redis for THIS event key.
    expect(await notificationDeliveryQueue.getJobCountByTypes("wait", "delayed")).toBe(1);
  });

  it("derives a job id BullMQ can hold, from the reply's own dedupe key", async () => {
    const { submission, admin } = await seedLead();

    await replyToSubmission(submission.id, admin.id, "Thanks.", ROOT_ORGANIZATION_ID);

    const [job] = await notificationDeliveryQueue.getJobs(["wait", "delayed"]);
    expect(job, "no job was enqueued at all").toBeDefined();
    // The exact shape BUG-NOTIFY-01 violated.
    expect(job!.id).not.toContain(":");
    expect(job!.id).toMatch(/^[0-9a-f]{64}$/);

    const delivery = await prisma.notificationDelivery.findFirst({
      where: { recipient: "jane@example.test" },
    });
    expect(delivery, "a queued job with no delivery row is half a send").not.toBeNull();
    expect(job!.id).toBe(deliveryJobIdFor(delivery!.dedupeKey!));
  });

  it("addresses the submitter and keeps the readable dedupe key on the row", async () => {
    const { submission, admin } = await seedLead("someone@example.test");

    await replyToSubmission(submission.id, admin.id, "Thanks.", ROOT_ORGANIZATION_ID);

    const delivery = await prisma.notificationDelivery.findFirst({
      where: { recipient: "someone@example.test" },
    });
    expect(delivery, "the reply must be addressed to the captured contact address").not.toBeNull();
    expect(delivery!.dedupeKey).toContain("form.admin_reply");
    expect(delivery!.dedupeKey).toContain("someone@example.test");
    expect(delivery!.status).toBe("QUEUED");
  });

  it("two replies to one lead are two jobs, not one collapsed by dedupe", async () => {
    // The dedupe key is per REPLY (`form-reply-${reply.id}`), not per
    // submission — so a second reply to the same person must not be swallowed
    // as a replay of the first. The opposite arrangement would silently drop
    // every follow-up an operator sent.
    const { submission, admin } = await seedLead();

    await replyToSubmission(submission.id, admin.id, "First.", ROOT_ORGANIZATION_ID);
    await replyToSubmission(submission.id, admin.id, "Second.", ROOT_ORGANIZATION_ID);

    expect(await notificationDeliveryQueue.getJobCountByTypes("wait", "delayed")).toBe(2);
    expect(
      await prisma.notificationDelivery.count({ where: { recipient: "jane@example.test" } }),
    ).toBe(2);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // #915 — what the reply actually says happened to it.
  //
  // These belong HERE rather than in the endpoint suite for the same reason
  // the file exists: the endpoint suite doubles `notify()`, so no delivery row
  // is ever written and the reading it produces is `null` on every path. A
  // guard that only ever sees `null` cannot tell a correct reader from one
  // that returns nothing.

  it("the reply's deliveries are findable by ORIGIN, not by a dedupe-key suffix (#915)", async () => {
    const { submission, admin } = await seedLead();

    const detail = await replyToSubmission(
      submission.id,
      admin.id,
      "Thanks.",
      ROOT_ORGANIZATION_ID,
    );
    const replyId = detail.replies[0]!.id;

    // The join the reader uses. Exact equality on two indexed columns —
    // measured against the alternative, a `dedupe_key LIKE '%:form-reply-<id>'`
    // is a 16 ms parallel sequential scan at 200 000 rows, because the unique
    // btree cannot serve a leading wildcard under `en_US.utf8`.
    const rows = await prisma.notificationDelivery.findMany({
      where: { originType: "form_reply", originId: replyId },
    });
    expect(rows, "the send left no trace naming the reply it was for").toHaveLength(1);
    expect(rows[0]!.status).toBe("QUEUED");
  });

  it("queued is not delivered, and the DTO says which (#915)", async () => {
    const { submission, admin } = await seedLead();

    // Nothing has run the worker, so the row is QUEUED: in flight.
    const queued = await replyToSubmission(
      submission.id,
      admin.id,
      "Thanks.",
      ROOT_ORGANIZATION_ID,
    );
    const reply = queued.replies[0]!;
    expect(reply.queuedAt, "the hand-off is stamped").not.toBeNull();
    expect(reply.deliveryState).toBe("queued");
    expect(
      reply.deliveredAt,
      "nothing has accepted this message yet — a date here is the whole defect",
    ).toBeNull();

    // Now let the delivery log record what the worker would.
    await prisma.notificationDelivery.updateMany({
      where: { originType: "form_reply", originId: reply.id },
      data: { status: "SENT", sentAt: new Date("2026-09-20T10:03:00Z") },
    });

    const after = await getSubmissionForAdmin(submission.id, ROOT_ORGANIZATION_ID);
    const delivered = after.replies[0]!;
    expect(delivered.deliveryState).toBe("delivered");
    expect(delivered.deliveredAt).toBe("2026-09-20T10:03:00.000Z");
    // The stamp did not move: it never meant this.
    expect(delivered.queuedAt).toBe(reply.queuedAt);
  });

  it("a refused delivery is visible as failed, with its reason (#915 AC6)", async () => {
    const { submission, admin } = await seedLead();
    const created = await replyToSubmission(
      submission.id,
      admin.id,
      "Thanks.",
      ROOT_ORGANIZATION_ID,
    );
    const replyId = created.replies[0]!.id;

    await prisma.notificationDelivery.updateMany({
      where: { originType: "form_reply", originId: replyId },
      data: { status: "FAILED", error: "the provider rejected our credentials", attempts: 5 },
    });

    const after = await getSubmissionForAdmin(submission.id, ROOT_ORGANIZATION_ID);
    const reply = after.replies[0]!;
    // The state an operator can act on: it did not arrive and it will not.
    expect(reply.deliveryState).toBe("failed");
    expect(reply.deliveredAt).toBeNull();
    expect(reply.deliveryError).toBe("the provider rejected our credentials");
    // And the thing the old column did: claim a send anyway.
    expect(reply.queuedAt, "the hand-off still happened, and still says only that").not.toBeNull();
  });

  it("a second attempt that succeeds outranks the first that did not (#915)", async () => {
    // A reply can hold more than one delivery row — a resend, or a route that
    // fans out to two kinds. "It was delivered" is true as soon as ANY attempt
    // succeeded, and an operator shown `failed` beside a message that actually
    // arrived goes and sends a duplicate.
    const { submission, admin } = await seedLead();
    const created = await replyToSubmission(
      submission.id,
      admin.id,
      "Thanks.",
      ROOT_ORGANIZATION_ID,
    );
    const replyId = created.replies[0]!.id;

    await prisma.notificationDelivery.updateMany({
      where: { originType: "form_reply", originId: replyId },
      data: { status: "FAILED", error: "temporary" },
    });
    await prisma.notificationDelivery.create({
      data: {
        eventKey: "form.admin_reply",
        channelType: "EMAIL_SMTP",
        channelKind: "email",
        audience: "USER",
        recipient: "jane@example.test",
        originType: "form_reply",
        originId: replyId,
        status: "SENT",
        sentAt: new Date("2026-09-20T11:00:00Z"),
      },
    });

    const after = await getSubmissionForAdmin(submission.id, ROOT_ORGANIZATION_ID);
    expect(after.replies[0]!.deliveryState).toBe("delivered");
    expect(after.replies[0]!.deliveredAt).toBe("2026-09-20T11:00:00.000Z");
  });

  it("a reply that is never even attempted is findable too, and reads failed (#915)", async () => {
    // Found by a sabotage that stayed green: `notify()` stamps the origin on
    // the SKIPPED row as well as the queued one, and nothing was exercising
    // that path — so deleting the stamp from it cost nothing.
    //
    // It is not a decorative case. A skip is the commonest answer to "the
    // customer never heard back": the recipient switched the category off, no
    // marketing consent, no channel of the kind. Without the origin on that
    // row the reader finds nothing and reports `deliveryState: null` — "we
    // have no idea" — for the one outcome the delivery log knows most about.
    //
    // 🔴 The first version of this scenario disabled the route and asserted
    // CONDITIONALLY on a skip row appearing. Measured, it produced zero rows:
    // a disabled route makes `notify()` return before it writes anything, so
    // the test passed over an empty set and would have done so for ever.
    // `enquiries` is `mandatory: false`, which is what makes the skip real.
    const { submission, admin } = await seedLead("optout@example.test");
    await prisma.user.create({
      data: {
        email: "optout@example.test",
        role: "CUSTOMER",
        emailVerifiedAt: new Date(),
        notificationPreferences: {
          create: [{ groupKey: "enquiries", channelKind: "email", enabled: false }],
        },
      },
    });

    const created = await replyToSubmission(
      submission.id,
      admin.id,
      "Thanks.",
      ROOT_ORGANIZATION_ID,
    );
    const replyId = created.replies[0]!.id;

    const rows = await prisma.notificationDelivery.findMany({
      where: { originType: "form_reply", originId: replyId },
    });
    expect(rows, "the refusal left no row naming the reply it refused").toHaveLength(1);
    expect(rows[0]!.status).toBe("SKIPPED");
    expect(rows[0]!.error).toContain("enquiries");

    // And the operator sees it as what it is: not on its way, and not arriving.
    const after = await getSubmissionForAdmin(submission.id, ROOT_ORGANIZATION_ID);
    expect(after.replies[0]!.deliveryState).toBe("failed");
    expect(after.replies[0]!.deliveredAt).toBeNull();
    expect(after.replies[0]!.deliveryError).toContain("enquiries");
    // The hand-off still happened, and the stamp still says only that.
    expect(after.replies[0]!.queuedAt).not.toBeNull();
  });
});
