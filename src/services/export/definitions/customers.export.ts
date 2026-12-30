import { CUSTOMER_ADDRESS_COLUMNS } from "./customer-address.columns.js";
import { prisma } from "../../../database/prisma.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportRow } from "../types.js";
import type { SpreadsheetCell } from "../../../lib/spreadsheet/index.js";
import type { UserStatus } from "../../../generated/prisma/client.js";
import { whereForOrg, type OrgScope } from "../../authz/scope.js";
import { recordedConsentFor } from "../../notifications/consent.js";

/**
 * The customer export (M42 T42.3a) — the most-requested one, and the most
 * sensitive.
 *
 * ## Almost every column here is a person's, and none of them says so
 *
 * `personal-data.ts` classifies `User` as scrubbed on erasure and lists exactly
 * which columns stop naming somebody. This definition names those columns as
 * SOURCES and the engine derives the rest, so an operator without
 * `personal_data:export` gets the account's shape — when it was created, what
 * it has bought, whether it consented — and not one field that identifies who
 * it belongs to.
 *
 * That split is the whole point of the export existing at all. "How many
 * customers bought twice last quarter" and "give me their addresses" are
 * different questions, and only one of them is a disclosure.
 *
 * ## The aggregates are two queries per page, not two per row
 *
 * Order count and lifetime total are where a streaming export quietly becomes
 * an N+1: the obvious implementation asks per customer, the flat-memory
 * guarantee survives, and the runtime does not. They are `groupBy` reads over
 * the page's ids — a fixed number of statements whatever the batch size — and
 * T42.3a AC4 asserts that by COUNTING QUERIES rather than by timing, because a
 * count does not move with the machine.
 *
 * ## Consent is read from the newsletter record, including the refusals
 *
 * A customer who UNSUBSCRIBED is not an absent row, it is a recorded decision,
 * and an export that showed only subscribers would be evidence for a claim
 * nobody can check later. `consentStatus` carries whatever the record says, and
 * an account with no newsletter record at all reports `none` rather than a
 * blank that would read as "not asked" and "asked and refused" at once.
 */

/** What the account is, as opposed to who it belongs to. */
const IMPERSONAL_COLUMNS: ExportColumn[] = [
  {
    key: "createdAt",
    label: "Registered at",
    labelKey: "commerce_transfer.field.registered_at",
    type: "text",
    source: { model: "User", column: "createdAt" },
  },
  {
    key: "status",
    label: "Status",
    labelKey: "commerce_transfer.field.status",
    type: "text",
    source: { model: "User", column: "status" },
  },
  {
    key: "locale",
    label: "Language",
    labelKey: "commerce_transfer.field.language",
    type: "text",
    // Deliberately impersonal, and `personal-data.ts` says so: `locale` is
    // absent from `User`'s scrub list because a language preference on a row
    // that names nobody identifies nobody.
    source: { model: "User", column: "locale" },
  },
  {
    key: "consentStatus",
    label: "Newsletter consent",
    labelKey: "commerce_transfer.field.newsletter_consent",
    type: "text",
    computed:
      "the state the instance's consent record holds for the account, or `none` where it holds " +
      "nothing or no enabled module keeps one",
  },
  {
    key: "consentSource",
    label: "Consent source",
    labelKey: "commerce_transfer.field.consent_source",
    type: "text",
    computed: "where the consent record says the consent was given",
  },
  {
    key: "orderCount",
    label: "Orders",
    labelKey: "commerce_transfer.field.orders",
    type: "integer",
    computed: "how many orders this account has placed",
  },
  {
    key: "orderTotalMinor",
    label: "Lifetime total (minor units)",
    labelKey: "commerce_transfer.field.lifetime_total_minor_units",
    type: "money",
    currencyKey: "orderTotalCurrency",
    computed: "the sum of this account's order totals",
  },
  {
    key: "orderTotalCurrency",
    label: "Currency",
    labelKey: "commerce_transfer.field.currency",
    type: "text",
    computed: "the currency the lifetime total is counted in",
  },
];

/** Who the account belongs to. Every one of these is in `User`'s scrub list. */
const PERSONAL_COLUMNS: ExportColumn[] = [
  {
    key: "email",
    label: "Email",
    labelKey: "commerce_transfer.field.email",
    type: "text",
    source: { model: "User", column: "email" },
  },
  {
    key: "firstName",
    label: "First name",
    labelKey: "commerce_transfer.field.first_name",
    type: "text",
    source: { model: "User", column: "firstName" },
  },
  {
    key: "lastName",
    label: "Last name",
    labelKey: "commerce_transfer.field.last_name",
    type: "text",
    source: { model: "User", column: "lastName" },
  },
  {
    key: "phone",
    label: "Phone",
    labelKey: "commerce_transfer.field.phone",
    type: "text",
    source: { model: "User", column: "phone" },
  },
];

/**
 * The instance's own profile fields, as columns (AC2).
 *
 * Dynamic because they are DATA — an instance defines what it asks its people,
 * and the answer is rows in `profile_field_definitions` rather than code. Each
 * one sources `User.metadata`, which is in the scrub list, so every dynamic
 * profile column is personal and gated exactly like a name.
 *
 * That is the conservative reading and the right one: an instance can define a
 * profile field called anything, and treating "the operator invented this
 * column" as impersonal would be the one place a definition could put a
 * person's data outside the gate.
 */
async function profileFieldColumns(): Promise<ExportColumn[]> {
  const definitions = await prisma.profileFieldDefinition.findMany({
    orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
  });
  return definitions.map((definition) => ({
    key: `profile:${definition.key}`,
    label: definition.label,
    type: "text" as const,
    source: { model: "User", column: "metadata" },
  }));
}

interface Aggregate {
  count: number;
  totalMinor: number;
  currency: string;
}

/**
 * Order count and lifetime total for one page of customers, in ONE read.
 *
 * `groupBy` over the page's ids rather than a query per customer. The currency
 * comes from the grouping too: an instance selling in more than one currency
 * would otherwise have a lifetime total that silently adds euros to rials, so
 * a customer with orders in several currencies reports the one they have spent
 * most in and the figure is that currency's alone.
 *
 * ## The aggregate is narrowed even though the customer is not
 *
 * `User` is instance-scoped — an account is the instance's — but `Order` is
 * ORGANISATION-scoped, so an unnarrowed aggregate would tell an operator how
 * much a customer has spent with organisations they cannot see. The row itself
 * would look ordinary: one number, larger than it should be, with nothing to
 * say so. `whereForOrg` is applied here rather than inherited from the
 * customer's scope precisely because the two models answer differently.
 */
async function aggregatesFor(
  userIds: string[],
  orgScope: OrgScope,
  organizationId: string,
): Promise<Map<string, Aggregate>> {
  if (userIds.length === 0) return new Map();
  const grouped = await prisma.order.groupBy({
    by: ["userId", "currency"],
    where: { userId: { in: userIds }, ...whereForOrg(orgScope, organizationId) },
    _count: true,
    _sum: { totalCents: true },
  });

  const out = new Map<string, Aggregate>();
  for (const row of grouped) {
    if (row.userId === null) continue;
    const total = row._sum.totalCents ?? 0;
    const existing = out.get(row.userId);
    if (!existing) {
      out.set(row.userId, { count: row._count, totalMinor: total, currency: row.currency });
      continue;
    }
    existing.count += row._count;
    // The currency with the largest spend wins, and the total is that
    // currency's — never a sum across currencies, which is a number with no
    // unit and no meaning.
    if (total > existing.totalMinor) {
      existing.totalMinor = total;
      existing.currency = row.currency;
    }
  }
  return out;
}

export const customersExport = defineExporter({
  key: "people.customers",
  label: "Customers",
  labelKey: "commerce_transfer.export.people_customers.label",
  description:
    "Customer accounts with their consent state and order aggregates. The columns that identify " +
    "a person need the additional personal-data permission.",
  descriptionKey: "commerce_transfer.export.people_customers.description",
  permission: "users.export",
  instanceOnly: true,
  personalColumnPermission: "users.personal.export",
  fileStem: "customers",
  // The grid this exporter is the file version of (T57.8): a saved view may
  // drive an export only of the screen it was saved on.
  savedViewResource: "users",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      status: {
        type: "string",
        label: "Status",
        labelKey: "commerce_transfer.filter.status.label",
        options: [
          {
            value: "ACTIVE",
            label: "Active",
            labelKey: "commerce_transfer.filter.status.option.active",
          },
          {
            value: "DISABLED",
            label: "Disabled",
            labelKey: "commerce_transfer.filter.status.option.disabled",
          },
        ],
      },
      createdFrom: {
        type: "string",
        label: "Created from",
        labelKey: "commerce_transfer.filter.created_from.label",
      },
      createdTo: {
        type: "string",
        label: "Created until",
        labelKey: "commerce_transfer.filter.created_to.label",
      },
      // #559's half, on the export side: "every customer changed since Tuesday"
      // is what makes this usable for an incremental sync rather than only for
      // a one-off extract.
      updatedFrom: {
        type: "string",
        label: "Changed from",
        labelKey: "commerce_transfer.filter.updated_from.label",
      },
      updatedTo: {
        type: "string",
        label: "Changed until",
        labelKey: "commerce_transfer.filter.updated_to.label",
      },
    },
  },
  scope: {
    model: "User",
    listPermission: "users.list",
    ownerNote:
      "a customer's account is not owned by any operator — there is no column naming the person " +
      "who may administer it, and `User` has no `author_id` to narrow on.",
  },
  columns: [...IMPERSONAL_COLUMNS, ...PERSONAL_COLUMNS, ...CUSTOMER_ADDRESS_COLUMNS],
  dynamicColumns: () => profileFieldColumns(),
  cursorField: "id",

  count: (context) =>
    prisma.user.count({ where: customerWhere(context.filters, context.scope.where) }),

  page: async (context, after) => {
    const rows = await prisma.user.findMany({
      where: customerWhere(context.filters, context.scope.where),
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });

    const ids = rows.map((user) => user.id);
    // One read each for the whole page, not one per row.
    // Asked of whoever keeps the consent record (`kernel.notifications.consent`),
    // never of the newsletter's table: that is engagement's, and commerce does
    // not depend on engagement (#1310).
    // The default address is read only for a file that carries a part of it.
    const addressColumns = CUSTOMER_ADDRESS_COLUMNS.filter((column) =>
      context.columns.some((wanted) => wanted.key === column.key),
    );
    const [addresses, aggregates, consents] = await Promise.all([
      addressColumns.length > 0
        ? prisma.address.findMany({ where: { userId: { in: ids }, isDefault: true } })
        : [],
      aggregatesFor(ids, context.scope.orgScope, context.scope.organizationId),
      // Consent is recorded against an address: an account with no email
      // (M80 T80.16) has none on record, and is not asked about.
      recordedConsentFor(
        rows.flatMap((user) => (user.email ? [{ userId: user.id, email: user.email }] : [])),
      ),
    ]);

    const addressOf = new Map(addresses.map((address) => [address.userId, address]));
    const out: ExportRow[] = rows.map((user) => {
      const aggregate = aggregates.get(user.id);
      const consent = consents.get(user.id);
      const metadata = (user.metadata ?? {}) as Record<string, unknown>;

      const row: ExportRow = {
        createdAt: user.createdAt.toISOString(),
        status: user.status,
        locale: user.locale ?? "",
        // `none` rather than an empty cell: an account nobody ever asked and an
        // account that refused are different facts, and a blank reads as both.
        consentStatus: consent?.status ?? "none",
        consentSource: consent?.source ?? "",
        orderCount: aggregate?.count ?? 0,
        orderTotalMinor: aggregate?.totalMinor ?? 0,
        orderTotalCurrency: aggregate?.currency ?? "",
        email: user.email,
        firstName: user.firstName ?? "",
        lastName: user.lastName ?? "",
        phone: user.phone ?? "",
      };
      const address = addressOf.get(user.id);
      for (const column of addressColumns) {
        row[column.key] = address?.[column.source.column] ?? "";
      }
      for (const column of context.columns) {
        if (!column.key.startsWith("profile:")) continue;
        row[column.key] = profileCell(metadata[column.key.slice("profile:".length)]);
      }
      return row;
    });

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});

/** One profile answer. `metadata` is a JSON blob, so the shape is not assumed. */
function profileCell(value: unknown): SpreadsheetCell {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => profileCell(item)).join("; ");
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/** The narrowing, from the caller's scope and the request's filters. */
function customerWhere(filters: Record<string, unknown>, scopeWhere: Record<string, unknown>) {
  const range = (from: unknown, to: unknown) => {
    const bounds: Record<string, Date> = {};
    if (typeof from === "string" && from) bounds.gte = new Date(from);
    if (typeof to === "string" && to) bounds.lte = new Date(to);
    return Object.keys(bounds).length > 0 ? bounds : undefined;
  };
  const createdAt = range(filters.createdFrom, filters.createdTo);
  const updatedAt = range(filters.updatedFrom, filters.updatedTo);
  return {
    ...scopeWhere,
    // Customers, never operators. An export of "customers" that also carried
    // the back-office accounts would be disclosing the staff list.
    role: "CUSTOMER" as const,
    ...(typeof filters.status === "string" ? { status: filters.status as UserStatus } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}
