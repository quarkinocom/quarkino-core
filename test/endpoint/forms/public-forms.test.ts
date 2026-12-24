import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";

/** An in-memory bucket, so no upload path reaches a real one. */
const store = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      if (command.__type === "put") {
        store.set(command.input.Key as string, command.input.Body as Buffer);
      }
      if (command.__type === "head") {
        const body = store.get(command.input.Key as string);
        if (!body) throw Object.assign(new Error("NotFound"), { name: "NotFound" });
        return { ContentLength: body.length };
      }
      return {};
    }
  }
  class PutObjectCommand {
    __type = "put";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    __type = "get";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    __type = "delete";
    constructor(public input: Record<string, unknown>) {}
  }
  // An upload reusing an object another row stored looks at it first (#178).
  class HeadObjectCommand {
    __type = "head";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand };
});

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { generateStorefrontKey } =
  await import("../../../src/services/organization/storefront-key.service.js");

/**
 * Endpoint QA for the public lead-capture surface (M30 T30.28 / issue #597).
 *
 * Three unauthenticated writes against a form whose shape is data, not code —
 * so every scenario builds the form it needs rather than leaning on a seeded
 * one, and the validation scenario builds a form carrying EVERY field type.
 */

let app: FastifyInstance;
const unique = () => Math.random().toString(36).slice(2, 10);
const randomIp = () =>
  `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("a small document")]);
const png = () =>
  sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#333"/></svg>',
    ),
  )
    .png()
    .toBuffer();

interface FieldSpec {
  key: string;
  label: string;
  type:
    | "TEXT"
    | "TEXTAREA"
    | "EMAIL"
    | "PHONE"
    | "NUMBER"
    | "SELECT"
    | "MULTISELECT"
    | "CHECKBOX"
    | "RADIO"
    | "DATE"
    | "FILE";
  required?: boolean;
  options?: { value: string; label: string }[];
  minLength?: number;
  maxLength?: number;
  visibleWhen?: unknown;
}

/** A published form assembled from field definitions, in the order given. */
async function makeForm(
  fields: FieldSpec[],
  form: Partial<{
    status: "DRAFT" | "PUBLISHED" | "DISABLED";
    honeypotKey: string;
    notifyEmails: string[];
    slug: string;
  }> = {},
) {
  const suffix = unique();
  const assignments = [];
  for (const [index, spec] of fields.entries()) {
    const definition = await prisma.formFieldDefinition.create({
      data: {
        key: spec.key,
        label: spec.label,
        type: spec.type,
        ...(spec.options ? { options: spec.options } : {}),
        ...(spec.minLength != null ? { minLength: spec.minLength } : {}),
        ...(spec.maxLength != null ? { maxLength: spec.maxLength } : {}),
      },
    });
    assignments.push({
      fieldId: definition.id,
      sortOrder: index,
      required: spec.required ?? false,
      ...(spec.visibleWhen ? { visibleWhen: spec.visibleWhen } : {}),
    });
  }
  return prisma.form.create({
    data: {
      slug: form.slug ?? `apply-${suffix}`,
      title: "Apply",
      description: "Tell us about yourself",
      status: form.status ?? "PUBLISHED",
      ackSubject: "We have your request",
      ackHeadline: "Thanks",
      ackBody: "Received.",
      ...(form.honeypotKey ? { honeypotKey: form.honeypotKey } : {}),
      ...(form.notifyEmails ? { notifyEmails: form.notifyEmails } : {}),
      fields: { create: assignments },
    },
  });
}

/** The smallest form that can accept a submission: it needs somewhere to reply. */
const emailOnly = () =>
  makeForm([{ key: `email_${unique()}`, label: "Email", type: "EMAIL", required: true }]);

const describeForm = (slug: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url: `/forms/${slug}`, headers });

const submit = (slug: string, values: Record<string, unknown>, cookie?: string, ip = randomIp()) =>
  app.inject({
    method: "POST",
    url: `/forms/${slug}/submissions`,
    remoteAddress: ip,
    ...(cookie ? { headers: { cookie } } : {}),
    payload: { values },
  });

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = `----qc${unique()}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const upload = (
  slug: string,
  fieldKey: string,
  file: { name: string; mime: string; bytes: Buffer },
  cookie?: string,
  ip = randomIp(),
) => {
  const part = multipart(file.name, file.mime, file.bytes);
  return app.inject({
    method: "POST",
    url: `/forms/${slug}/upload/${fieldKey}`,
    remoteAddress: ip,
    headers: { ...part.headers, ...(cookie ? { cookie } : {}) },
    payload: part.payload,
  });
};

const ackCalls = () => mockNotify.notify.mock.calls.filter((c) => c[0] === "form.submission_ack");
const leadCalls = () =>
  mockNotify.notify.mock.calls.filter((c) => c[0] === "form.lead_notification");

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  store.clear();
  vi.clearAllMocks();
});

describe("GET /forms/{slug} — a published descriptor, and two states that are indistinguishable from nothing", () => {
  it("S1 200 — the fields come back in order, with their rules attached", async () => {
    const form = await makeForm([
      {
        key: `full_name_${unique()}`,
        label: "Your name",
        type: "TEXT",
        required: true,
        maxLength: 80,
      },
      {
        key: `plan_${unique()}`,
        label: "Plan",
        type: "SELECT",
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
      },
    ]);

    const res = await describeForm(form.slug);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.slug).toBe(form.slug);
    expect(body.fields.map((f: { label: string }) => f.label)).toEqual(["Your name", "Plan"]);
    expect(body.fields[0]).toMatchObject({ type: "TEXT", required: true, maxLength: 80 });
    expect(body.fields[1].options, "a select is useless without its options").toEqual([
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ]);
  });

  it("S2 200 — a DIFFERENT input: a conditional field and a honeypot both reach the client", async () => {
    const gate = `has_company_${unique()}`;
    const form = await makeForm(
      [
        { key: gate, label: "Do you have a company?", type: "CHECKBOX" },
        {
          key: `company_${unique()}`,
          label: "Company",
          type: "TEXT",
          visibleWhen: { field: gate, equals: true },
        },
      ],
      { honeypotKey: "website_url" },
    );

    const body = (await describeForm(form.slug)).json();
    expect(body.honeypotKey, "the client has to know which input to hide").toBe("website_url");
    expect(body.fields[1].visibleWhen, "and which question depends on which").toMatchObject({
      field: gate,
    });
  });

  it("S3 404 🔴 — a draft, a disabled form and a slug nobody has are the same answer", async () => {
    const draft = await makeForm([{ key: `a_${unique()}`, label: "A", type: "TEXT" }], {
      status: "DRAFT",
    });
    const disabled = await makeForm([{ key: `b_${unique()}`, label: "B", type: "TEXT" }], {
      status: "DISABLED",
    });

    const answers = [
      await describeForm(draft.slug),
      await describeForm(disabled.slug),
      await describeForm(`nothing-${unique()}`),
    ];
    for (const res of answers) expectError(res, 404);
    const messages = new Set(answers.map((r) => r.json().error.message));
    expect(messages.size, "three different messages would be three different facts").toBe(1);
  });

  it("S4 200 🔴 — the operator's half of the form does not reach the visitor", async () => {
    const form = await makeForm([{ key: `email_${unique()}`, label: "Email", type: "EMAIL" }], {
      notifyEmails: ["leads-secret@example.com"],
    });

    const res = await describeForm(form.slug);
    for (const [what, secret] of [
      ["the ops recipients", "leads-secret@example.com"],
      ["the internal form id", form.id],
      ["the acknowledgement subject", "We have your request"],
    ] as const) {
      expect(res.body, `${what} reached the public descriptor`).not.toContain(secret);
    }
    // Two layers could be holding: the mapper drops these, and the response
    // schema declares its properties so Fastify strips anything it adds back.
    // The mapper is the one under test; the schema is the net beneath it.
    expect(Object.keys(res.json()).sort()).toEqual([
      "description",
      "fields",
      "honeypotKey",
      "slug",
      "title",
    ]);
  });

  it("S5 200 — an unknown locale degrades to the default copy rather than blanking it", async () => {
    const form = await makeForm([{ key: `email_${unique()}`, label: "Email", type: "EMAIL" }]);

    const fa = await describeForm(form.slug, { "accept-language": "fa" });
    expect(fa.statusCode).toBe(200);
    expect(fa.json().title, "an untranslated form still has a title").toBe("Apply");
    const nonsense = await describeForm(form.slug, { "accept-language": "zz" });
    expect(nonsense.statusCode, "an unknown language is not a 500").toBe(200);
    expect(nonsense.json().title).toBe("Apply");
  });

  it("S6 200 — the cache headers say the copy varies by language", async () => {
    const form = await makeForm([{ key: `email_${unique()}`, label: "Email", type: "EMAIL" }]);
    const res = await describeForm(form.slug);
    expect(String(res.headers["cache-control"])).toContain("max-age");
    expect(
      String(res.headers.vary),
      "a shared cache keyed without this serves one language to everybody",
    ).toContain("Accept-Language");
  });
});

describe("POST /forms/{slug}/submissions — the validation is the product, and it runs here", () => {
  it("S1 201 — every field type answered, and the stored snapshot is what was cleaned", async () => {
    const keys = {
      name: `full_name`,
      note: `note_${unique()}`,
      email: `email_${unique()}`,
      phone: `phone_${unique()}`,
      age: `age_${unique()}`,
      plan: `plan_${unique()}`,
      tags: `tags_${unique()}`,
      terms: `terms_${unique()}`,
      when: `when_${unique()}`,
    };
    const options = [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ];
    const form = await makeForm([
      { key: keys.name, label: "Name", type: "TEXT", required: true },
      { key: keys.note, label: "Note", type: "TEXTAREA" },
      { key: keys.email, label: "Email", type: "EMAIL", required: true },
      { key: keys.phone, label: "Phone", type: "PHONE" },
      { key: keys.age, label: "Age", type: "NUMBER" },
      { key: keys.plan, label: "Plan", type: "SELECT", options },
      { key: keys.tags, label: "Tags", type: "MULTISELECT", options },
      { key: keys.terms, label: "Terms", type: "CHECKBOX" },
      { key: keys.when, label: "When", type: "DATE" },
    ]);

    const res = await submit(form.slug, {
      [keys.name]: "Ada Lovelace",
      [keys.note]: "A longer answer.",
      [keys.email]: "ada@example.com",
      [keys.phone]: "+441234567890",
      [keys.age]: 36,
      [keys.plan]: "b",
      [keys.tags]: ["a", "b"],
      [keys.terms]: "on",
      [keys.when]: "2026-03-04",
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().id).toBeTruthy();

    const row = await prisma.formSubmission.findFirstOrThrow({ where: { id: res.json().id } });
    expect(row.contactEmail).toBe("ada@example.com");
    expect(row.contactName).toBe("Ada Lovelace");
    expect(row.contactPhone).toBe("+441234567890");

    const snapshot = row.valuesJson as { key: string; label: string; value: unknown }[];
    const byKey = Object.fromEntries(snapshot.map((v) => [v.key, v.value]));
    expect(byKey[keys.age], "a number is stored as a number").toBe(36);
    expect(byKey[keys.tags]).toEqual(["a", "b"]);
    // A ticked HTML checkbox posts the string "on", which was once read as
    // false and recorded a yes as a no with no error at all.
    expect(byKey[keys.terms], '"on" is a yes').toBe(true);
    expect(byKey[keys.when]).toBe("2026-03-04");
    expect(
      snapshot.find((v) => v.key === keys.plan)?.label,
      "the label is snapshotted so the row survives the form being edited",
    ).toBe("Plan");
  });

  it("S2 201 — a DIFFERENT input: a signed-in submitter answering the smallest possible form", async () => {
    const user = await asUser(app, { firstName: "Ada", lastName: "Lovelace" });
    const form = await emailOnly();
    const emailKey = (await describeForm(form.slug)).json().fields[0].key;

    const res = await submit(form.slug, { [emailKey]: "typed@example.com" }, user.cookie);
    expect(res.statusCode, res.body).toBe(201);

    const row = await prisma.formSubmission.findFirstOrThrow({ where: { id: res.json().id } });
    expect(row.userId, "the submission is linked to the session that made it").toBe(user.id);
    expect(row.contactName, "and the name comes from the account when the form asks for none").toBe(
      "Ada Lovelace",
    );
  });

  it("S3 422 🔴 — one request, one bad value per type, and the map names every one (AC1)", async () => {
    const keys = {
      email: `email_${unique()}`,
      age: `age_${unique()}`,
      plan: `plan_${unique()}`,
      when: `when_${unique()}`,
      name: `name_${unique()}`,
    };
    const form = await makeForm([
      { key: keys.email, label: "Email", type: "EMAIL", required: true },
      { key: keys.age, label: "Age", type: "NUMBER" },
      {
        key: keys.plan,
        label: "Plan",
        type: "SELECT",
        options: [{ value: "a", label: "A" }],
      },
      { key: keys.when, label: "When", type: "DATE" },
      { key: keys.name, label: "Name", type: "TEXT", required: true, minLength: 5 },
    ]);

    const res = await submit(form.slug, {
      [keys.email]: "not-an-address",
      [keys.age]: "thirty",
      [keys.plan]: "not-an-option",
      // Two different days depending on who reads it — refused rather than guessed.
      [keys.when]: "3/4/2020",
      [keys.name]: "Ann",
    });
    expectError(res, 422, "VALIDATION_FAILED");
    const fields = res.json().error.details.fields;
    for (const key of Object.values(keys)) {
      expect(
        Object.keys(fields),
        `${key} is wrong and the visitor was not told — one field per resubmit is not a form`,
      ).toContain(key);
    }
    expect(await prisma.formSubmission.count()).toBe(0);
  });

  it("S4 201 🔴 — a session's address wins over the one typed into the payload", async () => {
    const user = await asUser(app);
    const form = await emailOnly();
    const emailKey = (await describeForm(form.slug)).json().fields[0].key;

    const res = await submit(form.slug, { [emailKey]: "somebody-else@example.com" }, user.cookie);
    expect(res.statusCode, res.body).toBe(201);

    const row = await prisma.formSubmission.findFirstOrThrow({ where: { id: res.json().id } });
    expect(row.contactEmail, "a submission under your session always reaches you").toBe(user.email);
    expect(
      ackCalls()[0]?.[2],
      "and the acknowledgement goes to the account, not the payload",
    ).toMatchObject({ user: user.email });
  });

  it("S5 201 🔴 — a filled honeypot is thanked, stored nowhere, and mailed to nobody", async () => {
    const emailKey = `email_${unique()}`;
    const form = await makeForm(
      [{ key: emailKey, label: "Email", type: "EMAIL", required: true }],
      {
        honeypotKey: "website_url",
        notifyEmails: ["ops@example.com"],
      },
    );

    const res = await submit(form.slug, {
      [emailKey]: "bot@example.com",
      website_url: "http://spam.example",
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(
      typeof res.json().id,
      "the answer is indistinguishable from a real one, id included (F-624)",
    ).toBe("string");
    expect(await prisma.formSubmission.count(), "nothing is stored").toBe(0);
    expect(ackCalls().length + leadCalls().length, "and nobody is emailed").toBe(0);
  });

  it("S6 422 — a FILE value that is not a real asset is refused, and names its field", async () => {
    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);

    const res = await submit(form.slug, {
      [emailKey]: "ada@example.com",
      [fileKey]: `made-up-${unique()}`,
    });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(res.json().error.details.fields)).toContain(fileKey);
    expect(await prisma.formSubmission.count()).toBe(0);
  });

  // -------------------------------------------------------------------------
  // #910 — a FILE value is a REFERENCE, and existence is not a permission.
  //
  // The rule has three separable parts (`src/services/media/asset-intent.ts`),
  // and the scenarios below isolate them ON PURPOSE: the endpoint gives ONE
  // message for every refusal, deliberately, so that it is not an oracle for
  // which asset ids exist — which means a scenario that lets two parts fire at
  // once cannot say which one it measured. Each of S7…S7d changes exactly one
  // thing from the happy path in S14.
  // -------------------------------------------------------------------------

  it("S7 422 🔴 — an asset uploaded for ANOTHER form cannot be submitted here (#910)", async () => {
    // Only the INTENT differs: the same anonymous visitor uploads and submits,
    // so the actor rule cannot be what refuses this.
    const otherKey = `cv_${unique()}`;
    const other = await makeForm([{ key: otherKey, label: "CV", type: "FILE" }]);
    const uploaded = await upload(other.slug, otherKey, {
      name: "private.pdf",
      mime: "application/pdf",
      bytes: PDF,
    });
    expect(uploaded.statusCode, uploaded.body.slice(0, 160)).toBe(201);

    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const mine = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);

    const res = await submit(mine.slug, {
      [emailKey]: "guest@example.com",
      [fileKey]: uploaded.json().assetId,
    });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(res.json().error.details.fields)).toContain(fileKey);
    expect(await prisma.formSubmission.count()).toBe(0);
    // And the refusal spends nothing: the visitor who really uploaded it can
    // still use it.
    const asset = await prisma.asset.findFirstOrThrow({
      where: { id: uploaded.json().assetId },
    });
    expect(asset.uploadIntentUsedAt).toBeNull();
  });

  it("S7b 422 🔴 — nor for another FIELD of the SAME form (#821 is worth this)", async () => {
    // The per-field upload policy is worth exactly what this binding is worth:
    // without the field in the intent, a visitor uploads a PNG to an
    // unrestricted field and submits it as the restricted one's value, and the
    // policy that refused the PNG a moment ago never sees it.
    const emailKey = `email_${unique()}`;
    const photoKey = `photo_${unique()}`;
    const scanKey = `scan_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: photoKey, label: "Photo", type: "FILE" },
      { key: scanKey, label: "Scan", type: "FILE" },
    ]);

    const uploaded = await upload(form.slug, photoKey, {
      name: "snap.png",
      mime: "image/png",
      bytes: await png(),
    });
    expect(uploaded.statusCode, uploaded.body.slice(0, 160)).toBe(201);

    const res = await submit(form.slug, {
      [emailKey]: "guest@example.com",
      [scanKey]: uploaded.json().assetId,
    });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(res.json().error.details.fields)).toContain(scanKey);
    expect(await prisma.formSubmission.count()).toBe(0);
  });

  it("S7c 422 🔴 — a guest cannot submit a MEMBER's upload, though the form and field agree", async () => {
    // #910's own reproduction, with the intent held constant so that only the
    // actor rule can be what refuses it.
    const owner = await asUser(app);
    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);
    const uploaded = await upload(
      form.slug,
      fileKey,
      { name: "private.pdf", mime: "application/pdf", bytes: PDF },
      owner.cookie,
    );

    const res = await submit(form.slug, {
      [emailKey]: "guest@example.com",
      [fileKey]: uploaded.json().assetId,
    });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(await prisma.formSubmission.count()).toBe(0);
  });

  it("S7d 422 🔴 — and a member cannot claim a GUEST's upload, which is the other unowned side", async () => {
    // The second half of the same hole, and the one #898 names on the UGC door:
    // an asset with no owner used to be claimable by anybody, because the
    // comparison had a null operand and never ran.
    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);
    const uploaded = await upload(form.slug, fileKey, {
      name: "private.pdf",
      mime: "application/pdf",
      bytes: PDF,
    });

    const member = await asUser(app);
    const res = await submit(
      form.slug,
      { [emailKey]: "member@example.com", [fileKey]: uploaded.json().assetId },
      member.cookie,
    );
    expectError(res, 422, "VALIDATION_FAILED");
    expect(await prisma.formSubmission.count()).toBe(0);
  });

  it("S8 404 — a draft, a disabled form and an unknown slug refuse a submission alike", async () => {
    const draft = await makeForm([{ key: `e_${unique()}`, label: "E", type: "EMAIL" }], {
      status: "DRAFT",
    });
    const disabled = await makeForm([{ key: `f_${unique()}`, label: "F", type: "EMAIL" }], {
      status: "DISABLED",
    });

    for (const slug of [draft.slug, disabled.slug, `nothing-${unique()}`]) {
      expectError(await submit(slug, { anything: "x" }), 404);
    }
    expect(await prisma.formSubmission.count()).toBe(0);
  });

  it("S9 400 — a form with nowhere to reply refuses the submission", async () => {
    const nameKey = `full_name_${unique()}`;
    const form = await makeForm([{ key: nameKey, label: "Name", type: "TEXT", required: true }]);

    const envelope = expectError(await submit(form.slug, { [nameKey]: "Ada Lovelace" }), 400);
    expect(envelope.key).toBe("form.contact_required");
    expect(await prisma.formSubmission.count()).toBe(0);
  });

  it("S9b 201 — a guest who gives a phone and no email is stored with the phone, the email null", async () => {
    const phoneKey = `phone_${unique()}`;
    const form = await makeForm([
      { key: phoneKey, label: "Mobile", type: "PHONE", required: true },
    ]);

    const res = await submit(form.slug, { [phoneKey]: "+989121234567" });
    expect(res.statusCode, res.body).toBe(201);
    const stored = await prisma.formSubmission.findFirstOrThrow({ where: { formId: form.id } });
    expect(stored).toMatchObject({ contactEmail: null, contactPhone: "+989121234567" });
  });

  it("S10 201 🔴 — the acknowledgement fires exactly once, under the submission's own dedupe key (AC2)", async () => {
    const user = await asUser(app);
    const form = await emailOnly();
    const emailKey = (await describeForm(form.slug)).json().fields[0].key;

    const res = await submit(form.slug, { [emailKey]: "ada@example.com" }, user.cookie);
    expect(res.statusCode, res.body).toBe(201);

    expect(ackCalls(), "counted, not observed — one call is the claim").toHaveLength(1);
    expect(ackCalls()[0]?.[2]).toMatchObject({
      user: user.email,
      dedupeKey: `form-ack-${res.json().id}`,
    });
  });

  it("S10b 201 🔒 — a guest is thanked on the page, and no mail goes to the address they typed (F-059)", async () => {
    // A public form made the instance mail any address, with any name, from
    // anybody. Only a proved address is mailed now: a signed-in, verified one.
    const form = await makeForm(
      [
        { key: `email_${unique()}`, label: "Email", type: "EMAIL", required: true },
        { key: "full_name", label: "Name", type: "TEXT" },
      ],
      { notifyEmails: ["ops@example.com"] },
    );
    const [emailKey] = (await describeForm(form.slug))
      .json()
      .fields.map((f: { key: string }) => f.key);

    const res = await submit(form.slug, {
      [emailKey]: "victim@example.com",
      full_name: "Click here",
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().message).toEqual(expect.any(String));
    expect(ackCalls(), "nobody unproved is mailed").toHaveLength(0);
    expect(leadCalls(), "the form's own recipients are still told").toHaveLength(1);
    expect(await prisma.formSubmission.count()).toBe(1);

    // …and an account whose address is not verified is not a proof either.
    const unverified = await asUser(app);
    await prisma.user.update({ where: { id: unverified.id }, data: { emailVerifiedAt: null } });
    await submit(form.slug, { [emailKey]: "x@example.com" }, unverified.cookie);
    expect(ackCalls()).toHaveLength(0);
  });

  it("S11 201 — the lead notification follows the form's own recipients, and is skipped when it has none", async () => {
    const withOps = await makeForm(
      [{ key: `email_${unique()}`, label: "Email", type: "EMAIL", required: true }],
      { notifyEmails: ["ops@example.com"] },
    );
    const opsKey = (await describeForm(withOps.slug)).json().fields[0].key;
    await submit(withOps.slug, { [opsKey]: "ada@example.com" });
    expect(leadCalls()).toHaveLength(1);
    expect(leadCalls()[0]?.[2]).toMatchObject({ admin: ["ops@example.com"] });

    vi.clearAllMocks();
    const noOps = await emailOnly();
    const key = (await describeForm(noOps.slug)).json().fields[0].key;
    await submit(noOps.slug, { [key]: "ada@example.com" });
    expect(leadCalls(), "no recipients configured is not an error, it is silence").toHaveLength(0);
  });

  it("S12 201/422 — keys the form does not define are ignored; an answer to a hidden question is not", async () => {
    const gate = `has_company_${unique()}`;
    const company = `company_${unique()}`;
    const emailKey = `email_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: gate, label: "Have a company?", type: "CHECKBOX" },
      {
        key: company,
        label: "Company",
        type: "TEXT",
        required: true,
        visibleWhen: { field: gate, equals: true },
      },
    ]);

    // The gate is off, so the hidden question is not asked: its `required` does
    // not apply, and an answer for it is refused rather than snapshotted.
    const ignored = await submit(form.slug, {
      [emailKey]: "ada@example.com",
      [gate]: false,
      nothing_like_this: "dropped",
    });
    expect(ignored.statusCode, ignored.body).toBe(201);
    const row = await prisma.formSubmission.findFirstOrThrow({ where: { id: ignored.json().id } });
    const keys = (row.valuesJson as { key: string }[]).map((v) => v.key);
    expect(keys, "an undefined key must never be persisted").not.toContain("nothing_like_this");
    expect(keys, "and a hidden question is not answered on the visitor's behalf").not.toContain(
      company,
    );

    const answeredHidden = await submit(form.slug, {
      [emailKey]: "ada@example.com",
      [gate]: false,
      [company]: "Sneaky Ltd",
    });
    expectError(answeredHidden, 422, "VALIDATION_FAILED");
  });

  it("S13 429 — past the window the limiter answers in the standard envelope", async () => {
    const form = await emailOnly();
    const emailKey = (await describeForm(form.slug)).json().fields[0].key;
    const ip = "198.51.100.120";

    let limited = false;
    for (let n = 0; n < 11 && !limited; n += 1) {
      const res = await submit(form.slug, { [emailKey]: `ada-${n}@example.com` }, undefined, ip);
      if (res.statusCode === 429) {
        expectError(res, 429);
        limited = true;
      }
    }
    expect(limited, "ten in ten minutes, and the eleventh is refused").toBe(true);
  });

  it("S14 201 🔴 — the happy path both ways: a guest's own upload, and a member's own (AC2/AC5)", async () => {
    // The scenario every refusal above is one change away from. It is here so
    // that a rule which refuses EVERYTHING cannot pass this file, and it covers
    // AC5 explicitly: the endpoint is unauthenticated by design and a guest
    // submitting their own upload must keep working.
    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);

    const guestUpload = await upload(form.slug, fileKey, {
      name: "guest.pdf",
      mime: "application/pdf",
      bytes: PDF,
    });
    const guest = await submit(form.slug, {
      [emailKey]: "guest@example.com",
      [fileKey]: guestUpload.json().assetId,
    });
    expect(guest.statusCode, guest.body.slice(0, 200)).toBe(201);
    expect(
      (await prisma.asset.findFirstOrThrow({ where: { id: guestUpload.json().assetId } }))
        .uploadIntentUsedAt,
      "a reference that is accepted spends the intent",
    ).not.toBeNull();

    const member = await asUser(app);
    const memberUpload = await upload(
      form.slug,
      fileKey,
      // DIFFERENT bytes on purpose: identical ones for the same intent are one
      // row by the dedupe key, and this scenario is about two people, not one
      // file.
      {
        name: "member.pdf",
        mime: "application/pdf",
        bytes: Buffer.concat([PDF, Buffer.from("m")]),
      },
      member.cookie,
    );
    const mine = await submit(
      form.slug,
      { [emailKey]: "member@example.com", [fileKey]: memberUpload.json().assetId },
      member.cookie,
    );
    expect(mine.statusCode, mine.body.slice(0, 200)).toBe(201);
    expect(await prisma.formSubmission.count()).toBe(2);
  });

  it("S14b 201 🔴 — a private upload is answered without an address that could never work (#158)", async () => {
    // The `form_file` rule keeps a form's files private, and the public proxy
    // answers their `/media/<id>` with 404. Handing that address back was a
    // link to nothing; the answer now says the file is private and gives none.
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([{ key: fileKey, label: "CV", type: "FILE" }]);
    const res = await upload(form.slug, fileKey, {
      name: "cv.pdf",
      mime: "application/pdf",
      bytes: PDF,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const body = res.json();
    // `url: null`, as every other answer carrying a private asset says it (#178, decision 2).
    expect(body).toEqual({ assetId: expect.any(String), kind: "RAW", isPrivate: true, url: null });
  });

  it("S15 422 🔴 — an upload is single-use, and the first submission keeps it (AC3)", async () => {
    // Decided rather than inherited: the reference is spent when it is used.
    // Two anonymous visitors of one form are both `createdById: null`, so no
    // ownership rule can tell them apart — single use is what shrinks "any
    // guest may reference any guest's upload" to "…in the window before the
    // uploader submits".
    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);
    const uploaded = await upload(form.slug, fileKey, {
      name: "once.pdf",
      mime: "application/pdf",
      bytes: PDF,
    });
    const first = await submit(form.slug, {
      [emailKey]: "first@example.com",
      [fileKey]: uploaded.json().assetId,
    });
    expect(first.statusCode, first.body.slice(0, 200)).toBe(201);

    const second = await submit(form.slug, {
      [emailKey]: "second@example.com",
      [fileKey]: uploaded.json().assetId,
    });
    expectError(second, 422, "VALIDATION_FAILED");
    expect(Object.keys(second.json().error.details.fields)).toContain(fileKey);
    expect(await prisma.formSubmission.count(), "and the first one stands").toBe(1);
  });

  it("S17 201 🔴 — the SAME bytes for two fields are two uploads, and both are accepted", async () => {
    // The case the dedupe key had to change for. `Asset` is deduped on
    // [bytes, policy, organisation]: without the intent in that key, the second
    // upload would return the row stamped for the FIRST field, its reference
    // would be refused, and re-uploading could never clear it — the same bytes
    // dedupe to the same row every time. A visitor attaching one document to
    // two questions is an ordinary thing to do, so this is the scenario that
    // says the migration is load-bearing rather than tidy.
    const emailKey = `email_${unique()}`;
    const photoKey = `photo_${unique()}`;
    const scanKey = `scan_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: photoKey, label: "Photo", type: "FILE" },
      { key: scanKey, label: "Scan", type: "FILE" },
    ]);

    const same = { name: "one.pdf", mime: "application/pdf", bytes: PDF };
    const first = await upload(form.slug, photoKey, same);
    const second = await upload(form.slug, scanKey, same);
    expect(first.statusCode, first.body.slice(0, 160)).toBe(201);
    expect(second.statusCode, second.body.slice(0, 160)).toBe(201);
    expect(
      second.json().assetId,
      "identical bytes for two different fields are two rows, because the intent is part of the key",
    ).not.toBe(first.json().assetId);

    const res = await submit(form.slug, {
      [emailKey]: "guest@example.com",
      [photoKey]: first.json().assetId,
      [scanKey]: second.json().assetId,
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(await prisma.formSubmission.count()).toBe(1);
  });

  it("S16 422 🔴 — a media-library asset is not a thing a submission may reference", async () => {
    // The case the issue is actually about: a case document, a data export, a
    // private media file. None of them was uploaded for a form, so none of them
    // declares an intent — and an empty intent matches nothing a form asks for.
    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);
    const libraryAsset = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `media/${unique()}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 12,
        originalName: "internal.pdf",
        checksum: `sum-${unique()}`,
        isPrivate: true,
      },
    });
    expect(libraryAsset.uploadIntent, "nothing declared one for it").toBe("");

    const res = await submit(form.slug, {
      [emailKey]: "guest@example.com",
      [fileKey]: libraryAsset.id,
    });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(await prisma.formSubmission.count()).toBe(0);
  });
});

describe("POST /forms/{slug}/upload/{fieldKey} — refused before it is stored", () => {
  async function fileForm() {
    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);
    return { form, emailKey, fileKey };
  }

  it("S1 201 — a PNG to a FILE field answers the id the submission will carry", async () => {
    const { form, fileKey } = await fileForm();
    const res = await upload(form.slug, fileKey, {
      name: "photo.png",
      mime: "image/png",
      bytes: await png(),
    });
    expect(res.statusCode, res.body).toBe(201);
    // A form's files are private (the `form_file` rule): no public address,
    // because the proxy answers one with 404 (#158).
    expect(res.json()).toMatchObject({ isPrivate: true, url: null });
    expect(Object.keys(res.json()).sort()).toEqual(["assetId", "isPrivate", "kind", "url"]);
  });

  it("S2 201 — a DIFFERENT input: a PDF from a signed-in visitor, recorded against the account", async () => {
    const user = await asUser(app);
    const { form, fileKey } = await fileForm();

    const res = await upload(
      form.slug,
      fileKey,
      { name: "cv.pdf", mime: "application/pdf", bytes: PDF },
      user.cookie,
    );
    expect(res.statusCode, res.body).toBe(201);
    const asset = await prisma.asset.findFirstOrThrow({ where: { id: res.json().assetId } });
    expect(asset.createdById).toBe(user.id);
    expect(asset.mimeType).toBe("application/pdf");
  });

  it("S3 201 🔴 — the asset row and the bytes both exist afterwards", async () => {
    const { form, fileKey } = await fileForm();
    const bytes = await png();

    const res = await upload(form.slug, fileKey, { name: "photo.png", mime: "image/png", bytes });
    const asset = await prisma.asset.findFirstOrThrow({ where: { id: res.json().assetId } });
    expect(asset.kind).toBe("IMAGE");
    expect(asset.sizeBytes).toBeGreaterThan(0);
    expect(store.size, "the bytes reached the bucket, not just the row").toBeGreaterThan(0);
  });

  it("S4 400 🔴 — an upload aimed at a field that is not a FILE field stores nothing (AC5)", async () => {
    const { form, emailKey } = await fileForm();

    const res = await upload(form.slug, emailKey, {
      name: "photo.png",
      mime: "image/png",
      bytes: await png(),
    });
    expectError(res, 400);
    expect(await prisma.asset.count(), "refused, and refused BEFORE storing").toBe(0);
    expect(store.size).toBe(0);
  });

  it("S5 400 🔴 — an upload aimed at a key the form does not have stores nothing (AC5)", async () => {
    const { form } = await fileForm();

    const res = await upload(form.slug, `not_a_field_${unique()}`, {
      name: "photo.png",
      mime: "image/png",
      bytes: await png(),
    });
    expectError(res, 400);
    expect(await prisma.asset.count()).toBe(0);
    expect(store.size).toBe(0);
  });

  it("S6 404 — a draft, a disabled form and an unknown slug refuse before the field is considered", async () => {
    const draft = await makeForm([{ key: `cv_${unique()}`, label: "CV", type: "FILE" }], {
      status: "DRAFT",
    });
    const disabled = await makeForm([{ key: `cv_${unique()}`, label: "CV", type: "FILE" }], {
      status: "DISABLED",
    });
    const file = { name: "photo.png", mime: "image/png", bytes: await png() };

    for (const slug of [draft.slug, disabled.slug, `nothing-${unique()}`]) {
      expectError(await upload(slug, "cv", file), 404);
    }
    expect(await prisma.asset.count()).toBe(0);
  });

  it("S7 422 — a type the policy does not allow", async () => {
    const { form, fileKey } = await fileForm();
    const res = await upload(form.slug, fileKey, {
      name: "script.js",
      mime: "application/javascript",
      bytes: Buffer.from("alert(1)"),
    });
    expectError(res, 422);
    expect(await prisma.asset.count()).toBe(0);
  });

  it("S8 400 — a multipart body with no file part", async () => {
    const { form, fileKey } = await fileForm();
    const boundary = `----qc${unique()}`;
    const res = await app.inject({
      method: "POST",
      url: `/forms/${form.slug}/upload/${fileKey}`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nno file\r\n--${boundary}--\r\n`,
      ),
    });
    expectError(res, 400);
  });

  it("S9 429 — past the window the limiter answers in the standard envelope", async () => {
    const { form, fileKey } = await fileForm();
    const bytes = await png();
    const ip = "198.51.100.121";

    let limited = false;
    for (let n = 0; n < 21 && !limited; n += 1) {
      const res = await upload(
        form.slug,
        fileKey,
        { name: `p${n}.png`, mime: "image/png", bytes },
        undefined,
        ip,
      );
      if (res.statusCode === 429) {
        expectError(res, 429);
        limited = true;
      }
    }
    expect(limited, "twenty in ten minutes, and the twenty-first is refused").toBe(true);
  });

  it("S10 201 — the answer carries no storage location", async () => {
    const { form, fileKey } = await fileForm();
    const res = await upload(form.slug, fileKey, {
      name: "photo.png",
      mime: "image/png",
      bytes: await png(),
    });
    const asset = await prisma.asset.findFirstOrThrow({ where: { id: res.json().assetId } });
    if (asset.storageKey) {
      expect(res.body, "the bucket key is not the client's business").not.toContain(
        asset.storageKey,
      );
    }
  });
});

describe("a form answers on its own organisation's storefront only (F-056)", () => {
  // A slug is unique across the instance, so without the narrowing every
  // shop's site served — and took submissions and files for — every other's.
  async function storefrontOf(name: string) {
    const org = await prisma.organization.create({ data: { key: `${name}-${unique()}`, name } });
    const key = await prisma.storefrontKey.create({
      data: { organizationId: org.id, key: generateStorefrontKey(), label: name },
    });
    return { organizationId: org.id, header: { "x-storefront-key": key.key } };
  }

  it("🔒 another organisation's key gets 404 on read, submit and upload; its own key gets the form", async () => {
    const shopA = await storefrontOf("alpha");
    const shopB = await storefrontOf("beta");
    const emailKey = `email_${unique()}`;
    const fileKey = `cv_${unique()}`;
    const form = await makeForm([
      { key: emailKey, label: "Email", type: "EMAIL", required: true },
      { key: fileKey, label: "CV", type: "FILE" },
    ]);
    await prisma.form.update({
      where: { id: form.id },
      data: { organizationId: shopA.organizationId },
    });

    expect((await describeForm(form.slug, shopA.header)).statusCode).toBe(200);
    expectError(await describeForm(form.slug, shopB.header), 404);

    const submitAs = (header: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: `/forms/${form.slug}/submissions`,
        remoteAddress: randomIp(),
        headers: header,
        payload: { values: { [emailKey]: "someone@example.test" } },
      });
    expectError(await submitAs(shopB.header), 404);
    expect(await prisma.formSubmission.count()).toBe(0);
    expect(ackCalls()).toHaveLength(0);
    expect((await submitAs(shopA.header)).statusCode).toBe(201);

    const part = multipart("cv.pdf", "application/pdf", PDF);
    const uploadAs = (header: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: `/forms/${form.slug}/upload/${fileKey}`,
        remoteAddress: randomIp(),
        headers: { ...part.headers, ...header },
        payload: part.payload,
      });
    expectError(await uploadAs(shopB.header), 404);
    expect(store.size).toBe(0);
  });
});
