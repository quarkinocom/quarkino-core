import type { PrismaClient } from "../../src/generated/prisma/client.js";

/**
 * The corpus behind the submissions-export fixture (M42 T42.1g).
 *
 * Shared between the capture and the assertion so the two cannot drift: a
 * byte-identical claim compared against a fixture built from DIFFERENT data
 * would be comparing two things that were never meant to match, and would fail
 * for a reason nobody could read.
 *
 * Every value here is chosen because the OLD implementation had a specific
 * behaviour for it, and the migrated exporter has to reproduce that behaviour
 * exactly rather than a reasonable version of it:
 *
 *  - a MULTISELECT answer, because the old code joined arrays with `"; "`
 *    (T42.1g AC2) and any other separator is a silent change to every file;
 *  - a field a submission did not answer, because the old code wrote an EMPTY
 *    cell rather than skipping the column;
 *  - a comma, a quote and a newline, because the CSV escaping is the part a
 *    rewrite most easily gets subtly wrong;
 *  - a null contact name and phone, because they are nullable and the old code
 *    wrote `""` rather than `null`;
 *  - a leading-zero reference, because a spreadsheet destroys it and the file
 *    must not;
 *  - fields declared OUT of sort order, because the old code sorted by
 *    `sortOrder` and a rewrite that trusted insertion order would pass every
 *    test with one field and fail with two.
 */

/** Fixed instants, so the exported `Submitted at` column is deterministic. */
const SUBMITTED_AT = [
  new Date("2026-01-02T03:04:05.000Z"),
  new Date("2026-01-03T06:07:08.000Z"),
  new Date("2026-01-04T09:10:11.000Z"),
];

export interface SubmissionsCorpus {
  formId: string;
  organizationId: string;
}

/**
 * Seed one form, three fields and three submissions. Deterministic in every
 * value that reaches the file.
 */
export async function seedSubmissionsCorpus(
  prisma: PrismaClient,
  organizationId: string,
): Promise<SubmissionsCorpus> {
  const form = await prisma.form.create({
    data: {
      slug: "m42-export-corpus",
      title: "Export corpus",
      status: "PUBLISHED",
      organizationId,
    },
  });

  const definitions = await Promise.all(
    [
      { key: "m42_full_name", label: "Full name", type: "TEXT" as const },
      { key: "m42_interests", label: "Interests", type: "MULTISELECT" as const },
      { key: "m42_reference", label: "Reference", type: "TEXT" as const },
    ].map((field) => prisma.formFieldDefinition.create({ data: field })),
  );

  // Attached in the REVERSE of their display order, so a reader that trusted
  // insertion order would produce a different file.
  await prisma.formField.create({
    data: { formId: form.id, fieldId: definitions[2]!.id, sortOrder: 30 },
  });
  await prisma.formField.create({
    data: { formId: form.id, fieldId: definitions[1]!.id, sortOrder: 20 },
  });
  await prisma.formField.create({
    data: {
      formId: form.id,
      fieldId: definitions[0]!.id,
      sortOrder: 10,
      // The old code preferred the override over the definition's label.
      labelOverride: "Name, as written",
    },
  });

  const rows = [
    {
      contactName: "Sara Ahmadi",
      contactEmail: "sara@example.test",
      contactPhone: "+393331199999",
      values: [
        { key: "m42_full_name", label: "Full name", type: "TEXT", value: "Sara Ahmadi" },
        {
          key: "m42_interests",
          label: "Interests",
          type: "MULTISELECT",
          value: ["bags", "shoes", "scarves"],
        },
        { key: "m42_reference", label: "Reference", type: "TEXT", value: "00123" },
      ],
    },
    {
      // Nullable contact columns, which the old code wrote as empty cells.
      contactName: null,
      contactEmail: "guest@example.test",
      contactPhone: null,
      values: [
        {
          key: "m42_full_name",
          label: "Full name",
          type: "TEXT",
          value: 'He said "hello", then left',
        },
        // `m42_interests` is deliberately absent — an unanswered field.
        { key: "m42_reference", label: "Reference", type: "TEXT", value: "ref, with comma" },
      ],
    },
    {
      contactName: "Multi\nLine",
      contactEmail: "third@example.test",
      contactPhone: "+39000",
      values: [
        { key: "m42_full_name", label: "Full name", type: "TEXT", value: "line1\nline2" },
        { key: "m42_interests", label: "Interests", type: "MULTISELECT", value: [] },
        { key: "m42_reference", label: "Reference", type: "TEXT", value: "" },
      ],
    },
  ];

  for (const [index, row] of rows.entries()) {
    await prisma.formSubmission.create({
      data: {
        formId: form.id,
        organizationId,
        contactName: row.contactName,
        contactEmail: row.contactEmail,
        contactPhone: row.contactPhone,
        valuesJson: row.values,
        createdAt: SUBMITTED_AT[index]!,
      },
    });
  }

  return { formId: form.id, organizationId };
}
