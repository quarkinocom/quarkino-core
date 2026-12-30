import { countPeopleOf, peopleOfById } from "../../user/person-reach.js";
import { listFactColumns, listFactsOf } from "../../user/person-summary.js";
import { defineExporter } from "../define.js";
import type { ExportRow, ExportRunContext } from "../types.js";

/**
 * The people of the acting organisation, as a file (#296).
 *
 * The rows come from the source `GET /admin/people` reads, the organisation's
 * own records, and never from the account beyond the name (D-013). So the file
 * cannot say more than the page: an address only the account has, or only
 * another organisation holds, is in neither. `people.customers` is the accounts
 * themselves, for whoever speaks for the instance.
 *
 * It is always the ACTING organisation's, as the list is: a grant that reaches
 * every organisation widens neither.
 */
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const search = (context: ExportRunContext) => {
  const q = text(context.filters.q)?.trim();
  return q ? { q } : {};
};

export const peopleExport = defineExporter({
  key: "people.of_organization",
  label: "People of the organisation",
  labelKey: "kernel_transfer.export.people_of_organization.label",
  description:
    "Who dealt with this organisation, one row each: how and since when, and the figures you may " +
    "read. The name, email and phone are the ones this organisation's own records hold, and need " +
    "the additional personal-data permission.",
  descriptionKey: "kernel_transfer.export.people_of_organization.description",
  permission: "users.export",
  personalColumnPermission: "users.personal.export",
  fileStem: "people",
  savedViewResource: "people",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      q: {
        type: "string",
        label: "Search",
        labelKey: "kernel_transfer.filter.search.label",
        description: "Only the people the list's own search finds.",
        descriptionKey: "kernel_transfer.filter.search.description",
      },
    },
  },
  scope: {
    model: "User",
    listPermission: "users.list",
    ownerNote:
      "a person is the organisation's by what they did there; no column names an operator who " +
      "may read them.",
  },
  columns: [
    {
      key: "firstName",
      label: "First name",
      labelKey: "kernel_transfer.field.first_name",
      type: "text",
      source: { model: "User", column: "firstName" },
    },
    {
      key: "lastName",
      label: "Last name",
      labelKey: "kernel_transfer.field.last_name",
      type: "text",
      source: { model: "User", column: "lastName" },
    },
    // The newest one the organisation's records hold: an order's, a form's, or
    // what an operator typed. The kernel can name only its own of those tables,
    // and every one of them is a person's.
    {
      key: "email",
      label: "Email",
      labelKey: "kernel_transfer.field.email",
      type: "text",
      source: { model: "PersonIntroduction", column: "email" },
    },
    {
      key: "phone",
      label: "Phone",
      labelKey: "kernel_transfer.field.phone",
      type: "text",
      source: { model: "PersonIntroduction", column: "phone" },
    },
    {
      key: "firstRelationAt",
      label: "Customer since",
      labelKey: "kernel_transfer.field.first_relation_at",
      type: "text",
      computed: "when they first did something in this organisation",
    },
    {
      key: "lastRelationAt",
      label: "Last seen here",
      labelKey: "kernel_transfer.field.last_relation_at",
      type: "text",
      computed: "when they last did something in this organisation",
    },
    {
      key: "relations",
      label: "Relations",
      labelKey: "kernel_transfer.field.relations",
      type: "text",
      computed: "what ties them to this organisation, each with the day it began",
    },
  ],
  // A module's figures, each behind the permission of the page it comes from.
  dynamicColumns: () => Promise.resolve(listFactColumns()),
  cursorField: "id",

  count: (context) => countPeopleOf(context.scope.organizationId, search(context)),

  page: async (context, after) => {
    const { organizationId } = context.scope;
    const rows = await peopleOfById(organizationId, {
      ...search(context),
      after,
      take: context.batchSize,
    });
    const facts = await listFactsOf(
      rows.map((row) => row.id),
      context.columns.map((column) => column.key),
      { organizationId },
    );
    return {
      rows: rows.map((row): ExportRow => ({
        firstName: row.firstName ?? "",
        lastName: row.lastName ?? "",
        email: row.email ?? "",
        phone: row.phone ?? "",
        firstRelationAt: row.firstAt.toISOString(),
        lastRelationAt: row.lastAt.toISOString(),
        relations: row.relations
          .map(({ key, firstAt }) => `${key} ${firstAt.toISOString().slice(0, 10)}`)
          .join("; "),
        ...facts.get(row.id),
      })),
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});
