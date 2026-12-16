import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonical } from "../../src/data/reference/ledger.js";
import { decryptSecret } from "../../src/lib/crypto/secret-box.js";
import type { PrismaClient } from "../../src/generated/prisma/client.js";

/**
 * Reference tables as data, for comparing two ways of writing them (M71 T71.3
 * AC1; reused by T71.5 and T71.10).
 *
 * Each table is read into rows keyed by their natural key, with generated ids
 * and timestamps left out and every foreign key replaced by the natural key of
 * what it points at, so two databases written in different orders compare
 * equal when they hold the same facts. A secret is compared decrypted.
 */

export type Snapshot = Record<string, Record<string, Record<string, unknown>>>;

type Row = Record<string, unknown>;

/** Rows by natural key. Two rows under one key is a helper bug, never a silent overwrite. */
function byKey(rows: Row[], key: (row: Row) => string): Record<string, Row> {
  const keyed: Record<string, Row> = {};
  for (const row of rows) {
    const name = key(row);
    if (name in keyed) throw new Error(`Two rows share the natural key ${name}`);
    keyed[name] = row;
  }
  return keyed;
}

const omit = (row: Row, ...fields: string[]) =>
  Object.fromEntries(Object.entries(row).filter(([field]) => !fields.includes(field)));

const STAMPS = ["id", "createdAt", "updatedAt"];

/** The kernel's reference tables, each as a query and a natural key. */
export const KERNEL_TABLES: Record<
  string,
  (prisma: PrismaClient, settings: string[]) => Promise<Snapshot[string]>
> = {
  roles: async (prisma) =>
    byKey(
      (
        await prisma.role.findMany({
          where: { isSystem: true },
          include: { capabilities: { select: { capability: true } } },
        })
      ).map((role) => ({
        ...omit(role, "createdAt", "updatedAt", "capabilities"),
        grants: role.capabilities.map((grant) => grant.capability).sort(),
      })),
      (role) => String(role.key),
    ),
  settings: async (prisma, keys) =>
    byKey(
      (await prisma.setting.findMany({ where: { key: { in: keys } } })).map((row) =>
        omit(row, "createdAt", "updatedAt"),
      ),
      (row) => String(row.key),
    ),
  countries: async (prisma) =>
    byKey(
      (await prisma.country.findMany()).map((row) => omit(row, "createdAt", "updatedAt")),
      (row) => String(row.code),
    ),
  // The base currency, the kernel's since M76 T76.2 (IDEA-76.4); commerce's before.
  currencies: async (prisma) =>
    byKey(
      (await prisma.currency.findMany()).map((row) => omit(row, ...STAMPS)),
      (row) => String(row.code),
    ),
  divisions: async (prisma) => {
    const rows = await prisma.division.findMany({
      where: { level: { in: ["CONTINENT", "COUNTRY", "PROVINCE"] } },
    });
    // A division by its code, as the definition keys it; a continent has only its name.
    const keyOf = (row: (typeof rows)[number]) =>
      `${row.level}:${row.isoCode ?? row.countryCode ?? row.name}`;
    const byId = new Map(rows.map((row) => [row.id, row]));
    return byKey(
      rows.map((row) => {
        const parent = row.parentId ? byId.get(row.parentId) : undefined;
        return {
          ...omit(row, ...STAMPS, "parentId", "path"),
          parent: parent ? keyOf(parent) : null,
        };
      }),
      (row) => `${String(row.level)}:${String(row.isoCode ?? row.countryCode ?? row.name)}`,
    );
  },
  placeholderAssets: async (prisma) =>
    byKey(
      (await prisma.asset.findMany({ where: { checksum: { startsWith: "seed-" } } })).map((row) =>
        omit(row, ...STAMPS),
      ),
      (row) => String(row.checksum),
    ),
  uploadPolicies: async (prisma) =>
    byKey(
      (await prisma.uploadPolicy.findMany({ where: { isSystem: true } })).map((row) =>
        omit(row, ...STAMPS),
      ),
      (row) => String(row.key),
    ),
  uploadPolicyTranslations: async (prisma) => {
    const policies = new Map(
      (await prisma.uploadPolicy.findMany({ select: { id: true, key: true } })).map((p) => [
        p.id,
        p.key,
      ]),
    );
    return byKey(
      (await prisma.translation.findMany({ where: { entityType: "uploadPolicy" } })).map((row) => ({
        ...omit(row, ...STAMPS, "entityId"),
        policy: policies.get(row.entityId),
      })),
      (row) => `${String(row.policy)}:${String(row.field)}:${String(row.locale)}`,
    );
  },
  fieldSets: async (prisma) =>
    byKey(
      (await prisma.fieldSet.findMany()).map((row) => omit(row, ...STAMPS)),
      (row) => String(row.key),
    ),
  notificationEvents: async (prisma) =>
    byKey(
      (await prisma.notificationEvent.findMany()).map((row) => omit(row, "createdAt", "updatedAt")),
      (row) => String(row.key),
    ),
  notificationRoutes: async (prisma) =>
    byKey(
      (
        await prisma.notificationEventChannel.findMany({
          include: { channel: { select: { name: true } } },
        })
      ).map((row) => ({
        ...omit(row, ...STAMPS, "channelId", "channel"),
        channel: row.channel?.name ?? null,
      })),
      (row) =>
        `${String(row.eventKey)}:${String(row.channelKind)}:${String(row.audience)}:${String(row.position)}`,
    ),
  notificationTemplates: async (prisma) =>
    byKey(
      (await prisma.notificationTemplate.findMany()).map((row) => omit(row, ...STAMPS)),
      (row) =>
        `${String(row.eventKey)}:${String(row.channelKind)}:${String(row.audience)}:${String(row.locale)}`,
    ),
  notificationChannels: async (prisma) =>
    byKey(
      (await prisma.notificationChannel.findMany()).map((row) => {
        const { password, ...config } = row.config as Record<string, unknown>;
        return {
          ...omit(row, ...STAMPS, "config"),
          config: {
            ...config,
            password: typeof password === "string" ? decryptSecret(password) : password,
          },
        };
      }),
      (row) => String(row.name),
    ),
};

type Tables = Record<
  string,
  (prisma: PrismaClient, settings: string[]) => Promise<Snapshot[string]>
>;

/** A table whose rows carry their natural key in one column. */
const keyed =
  (read: (prisma: PrismaClient) => Promise<Row[]>, key = "key") =>
  async (prisma: PrismaClient) =>
    byKey(
      (await read(prisma)).map((row) => omit(row, ...STAMPS)),
      (row) => String(row[key]),
    );

/** The fields commerce reads from a product (`src/services/catalog/reference-data.ts`). */
const PRODUCT_MINIMUM = [
  "price_cents",
  "compare_at_cents",
  "availability",
  "featured",
  "featured_image",
];

/** The modules' reference tables (M71 T71.4). Settings are the shared table, as for the kernel. */
export const MODULE_TABLES: Tables = {
  settings: KERNEL_TABLES.settings!,
  customerGroups: keyed((prisma) => prisma.customerGroup.findMany()),
  taxClasses: keyed((prisma) => prisma.taxClass.findMany()),
  units: async (prisma) =>
    byKey(
      (await prisma.unitOfMeasure.findMany()).map((row) => ({
        ...omit(row, ...STAMPS, "ratioToBase"),
        ratioToBase: row.ratioToBase.toString(),
      })),
      (row) => String(row.key),
    ),
  stockReasons: keyed((prisma) => prisma.stockReason.findMany()),
  stockLocations: async (prisma) =>
    byKey(
      (await prisma.stockLocation.findMany()).map((row) => omit(row, ...STAMPS)),
      (row) => `${String(row.organizationId)}:${String(row.key)}`,
    ),
  costingPolicies: async (prisma) =>
    byKey(
      (await prisma.inventoryCostingPolicy.findMany()).map((row) => ({
        ...omit(row, "createdAt", "effectiveFrom"),
        effectiveFrom: row.effectiveFrom.toISOString(),
      })),
      (row) => `${String(row.organizationId)}@${String(row.effectiveFrom)}`,
    ),
  numbering: keyed((prisma) => prisma.numberingSeries.findMany()),
  orderStates: keyed((prisma) => prisma.orderState.findMany()),
  orderTransitions: keyed((prisma) => prisma.orderTransition.findMany()),
  claimStates: keyed((prisma) => prisma.claimState.findMany()),
  claimTransitions: keyed((prisma) => prisma.claimTransition.findMany()),
  claimReasons: keyed((prisma) => prisma.claimReason.findMany()),
  carriers: keyed((prisma) => prisma.shippingCarrier.findMany()),
  reminders: async (prisma) =>
    byKey(
      (await prisma.notificationReminder.findMany()).map((row) =>
        omit(row, "createdAt", "updatedAt"),
      ),
      (row) => String(row.key),
    ),
  productFields: keyed((prisma) =>
    prisma.contentFieldDefinition.findMany({ where: { key: { in: PRODUCT_MINIMUM } } }),
  ),
  productType: async (prisma) =>
    byKey(
      (
        await prisma.contentType.findMany({
          where: { key: "product" },
          include: { fields: { orderBy: { sortOrder: "asc" }, include: { field: true } } },
        })
      ).map((type) => ({
        ...omit(type, ...STAMPS, "fields"),
        // The minimum's links only: the rest of a catalogue is a recipe's.
        fields: type.fields
          .filter((link) => PRODUCT_MINIMUM.includes(link.field.key))
          .map((link) => ({
            key: link.field.key,
            sortOrder: link.sortOrder,
            required: link.required,
          })),
      })),
      (row) => String(row.key),
    ),
  // Content's since M76 T76.2, with `/me/onboarding`, which reads it.
  tour: async (prisma) =>
    byKey(
      (
        await prisma.contentType.findMany({
          where: { key: "tour" },
          include: { fields: { orderBy: { sortOrder: "asc" }, include: { field: true } } },
        })
      ).map((type) => ({
        ...omit(type, ...STAMPS, "fields"),
        fields: type.fields.map((link) => ({
          ...omit(link, "id", "contentTypeId", "fieldId", "field"),
          field: omit(link.field, ...STAMPS),
        })),
      })),
      (row) => String(row.key),
    ),
  // Content's since M76 T76.2, as `LayoutTemplate` is (M72 T72.7).
  layoutPresets: async (prisma) =>
    byKey(
      (
        await prisma.layoutTemplate.findMany({
          include: {
            contentType: { select: { key: true } },
            rows: {
              orderBy: { sortOrder: "asc" },
              include: { columns: { orderBy: { sortOrder: "asc" } } },
            },
          },
        })
      ).map((preset) => ({
        ...omit(preset, ...STAMPS, "rows", "contentTypeId", "contentType"),
        contentType: preset.contentType?.key ?? null,
        rows: preset.rows.map((row) => ({
          shape: row.shape,
          sortOrder: row.sortOrder,
          depth: row.depth,
          columns: row.columns.map((column) => ({
            width: column.width,
            sortOrder: column.sortOrder,
          })),
        })),
      })),
      (row) => String(row.key),
    ),
};

/** Every table in `tables`, read now. `settings` names the setting keys that belong to the snapshot. */
export async function snapshotTables(
  prisma: PrismaClient,
  tables: Tables,
  settings: string[],
): Promise<Snapshot> {
  const snapshot: Snapshot = {};
  for (const [name, read] of Object.entries(tables)) snapshot[name] = await read(prisma, settings);
  return snapshot;
}

/**
 * Remove the reference rows `resetDatabase` restores for every test (units,
 * stock reasons, numbering, the default location, the system upload
 * policies), so each side of a comparison writes them itself.
 *
 * Without this both sides start from the same restored rows: the old seed's
 * upsert leaves them alone, the sync adopts or keeps them, and the comparison
 * is green whatever either implementation would have written.
 *
 * The reset writes them through the sync (T71.11), so their ledger entries go
 * too: a ledger that remembers a row nobody holds tells the next sync an
 * operator deleted it, and the sync, rightly, does not bring it back.
 */
export async function withoutRestoredRows(prisma: PrismaClient): Promise<void> {
  await prisma.referenceDataLedger.deleteMany();
  await prisma.stockLocation.deleteMany();
  await prisma.stockReason.deleteMany();
  await prisma.unitOfMeasure.deleteMany();
  await prisma.numberingSeries.deleteMany();
  await prisma.uploadPolicy.deleteMany();
}

/**
 * Where two snapshots disagree, one line per row or field, sorted:
 * `table/key: only in A`, `table/key: only in B`, or `table/key.field`. Empty
 * means the two hold the same facts.
 */
export function differences(a: Snapshot, b: Snapshot): string[] {
  const lines: string[] = [];
  for (const table of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const left = a[table] ?? {};
    const right = b[table] ?? {};
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const l = left[key];
      const r = right[key];
      if (!r) lines.push(`${table}/${key}: only in A`);
      else if (!l) lines.push(`${table}/${key}: only in B`);
      else {
        for (const field of new Set([...Object.keys(l), ...Object.keys(r)])) {
          if (!isDeepStrictEqual(l[field], r[field])) lines.push(`${table}/${key}.${field}`);
        }
      }
    }
  }
  return lines.sort();
}

/**
 * Tables a pin holds as a row count and a digest rather than row by row: the
 * vendored geography, whose rows are the extract's and are asserted one
 * property at a time by `installed-divisions.test.ts`. A pin of fifteen
 * hundred provinces would bury every other change in its diff.
 */
const DIGESTED = ["countries", "divisions"];

/** Field names whose values a pin never holds. */
const SECRET_FIELD = /password|secret|token/i;

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([field, inner]) => [
      field,
      SECRET_FIELD.test(field) && inner != null ? "<secret>" : redact(inner),
    ]),
  );
}

/**
 * A snapshot as the text of a pin (M71 T71.11): what an install writes, as a
 * file a change to it has to show up in.
 *
 * The sync moves every untouched row to a newer default on every upgrade, so
 * a changed default reaches every instance that never edited it. The pin makes
 * that a reviewed decision: regenerate with `-u` and say in the commit what
 * an install now writes differently. Keys are sorted, so two runs that wrote
 * the same facts produce the same bytes; a secret is never written.
 */
export function pinText(snapshot: Snapshot): string {
  // Plain JSON first, keys sorted: a `Decimal` or a date is its string before
  // anything walks it.
  const plain = JSON.parse(canonical(snapshot)) as Snapshot;
  const pinned = Object.fromEntries(
    Object.entries(plain).map(([table, rows]) => [
      table,
      DIGESTED.includes(table)
        ? {
            rows: Object.keys(rows).length,
            sha256: createHash("sha256").update(canonical(rows)).digest("hex"),
          }
        : // A row's natural key is a name, never a value: only fields are redacted.
          Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, redact(row)])),
    ]),
  );
  return `${JSON.stringify(pinned, null, 2)}\n`;
}
