import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asOperatorIn, ensureSystemRole } from "../../helpers/actors.js";
import { composeFirstParty } from "../../helpers/composition.js";
import type { Row } from "./plant-by-schema.js";
import { SLOTS, WORD, WORDS } from "./other-organisation-slots.js";

vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { allFeatures } = await import("../../../src/services/features/registry.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { personalModels } = await import("../../../src/services/privacy/personal-data.js");
const { scopingColumns } = await import("../../../src/services/authz/scoped-tables.js");
const { MODELS, delegateOf, needsOf, plantBySchema } = await import("./plant-by-schema.js");
const { FIRST_PARTY_ROW_FACTORIES } = await import("../../helpers/leakage/index.js");
const { allFactories } = await import("../../helpers/leakage/kit.js");
const { FURNISHES, newTag } = await import("../../integration/export-bundle-furnishing.js");
const { ensureDbSecret } = await import("../../../src/services/settings/ensure-secret.js");
const { DRAFT_STATE_KEY } = await import("../../../src/services/order/order-desk.service.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");

/**
 * Another organisation's records, in every slot of the admin (#222).
 *
 * One row of every model that holds personal data or money is planted outside
 * the operator's organisation. An operator holding every permission in their own
 * then reads every GET and sends every write there is, with those rows' ids in
 * the path. No answer may hold one, and no write may reach one.
 *
 * What must be planted is read from the privacy registry and the schema, so a
 * new model fails here until something plants it.
 */

await composeFirstParty();

/** Models with personal data or money and nothing to plant, each with its reason. */
const NOT_PLANTED: Readonly<Record<string, string>> = {
  InstanceBootstrap: "the instance's own name, language and currency: one row, and nobody's.",
};

/** What the schema does not say about a row: a reference with no relation, or a check. */
const GIVEN: Readonly<Record<string, (latest: (model: string) => unknown) => Row>> = {
  LabelAssignment: (latest) => ({ ownerType: "orders", ownerId: latest("Order") }),
  TransferTouchedRecord: (latest) => ({ targetType: "order", targetId: latest("Order") }),
  IpBlock: () => ({ cidr: "198.51.100.7/32" }),
  StockReason: () => ({ kind: "adjustment" }),
  StockMovement: () => ({ kind: "adjustment" }),
  NotificationChannel: () => ({ type: "EMAIL_SMTP" }),
  PaymentLink: (latest) => ({ orderId: latest("Order") }),
  EntryBlock: (latest) => ({ blockTypeId: latest("ContentType") }),
};

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app.close());

const rowsOf = (model: string) => delegateOf(model).findMany();

const asText = (row: Row) =>
  JSON.stringify(row, (_key, value: unknown) => (typeof value === "bigint" ? `${value}n` : value));

const SCHEMA = [...MODELS].map(([model, body]) => ({ model, body }));
const MONEY = SCHEMA.filter(({ body }) => /^\s+\w+(Cents|Minor)\s+(Int|BigInt)/m.test(body)).map(
  ({ model }) => model,
);
const OWED = [...new Set([...personalModels(), ...MONEY])].sort();
/** Money or a name, in what the instance keeps for every organisation at once, each as decided. */
const SHARED: Readonly<Record<string, string>> = {
  Redirect: "the instance's routing table: a path belongs to the site, not to an organisation.",
  ShippingRate: "shipping is the instance's logistics, and every organisation reads what it costs.",
  WalletTopUpProduct: "what the instance sells as wallet credit, for wallets that are its own.",
};
/** Writes refused before any record is looked for, by the key they answer. */
const REFUSED_BY_KIND: Readonly<Record<string, string>> = {
  "POST /admin/history/{targetType}/{targetId}/restore": "history.not_restorable",
};
/** Whose rows are some organisation's or some person's, and so nobody else's to see. */
const GUARDED = new Set([...OWED, ...scopingColumns()].filter((model) => !(model in SHARED)));

/** What a kit's rows hang from, in one organisation and about one person. */
async function parentsIn(
  organizationId: string,
  userId: string,
  contentTypeId: string,
  as: string,
) {
  const form = await prisma.form.create({ data: { organizationId, slug: `f-${as}`, title: as } });
  const entry = await prisma.entry.create({
    data: { organizationId, contentTypeId, title: as, slug: `e-${as}`, data: {} },
  });
  const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
  return { contentTypeId, userId, formId: form.id, entryId: entry.id, uploadPolicyId: policy.id };
}

async function world() {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await ensureDbSecret("content_preview_secret", { label: "Preview", group: "frontend" });
  for (const { key } of allFeatures()) await setFeature(key, true);

  const seeded = new Map<string, Set<string>>();
  for (const { model } of SCHEMA) {
    seeded.set(model, new Set((await rowsOf(model)).map((row) => asText(row))));
  }

  const tag = newTag();
  const other = await prisma.organization.create({ data: { key: "walk-other", name: tag } });
  const stranger = await prisma.user.create({
    data: { email: `${tag}@planted.test`, firstName: tag, lastName: tag },
  });
  const broken: string[] = [];
  const attempt = async (what: string, make: () => Promise<unknown>) => {
    try {
      await make();
    } catch (error) {
      broken.push(`${what}: ${(error as Error).message.split("\n").slice(-2).join(" ")}`);
    }
  };
  // A row of each model that is a person's, in the root organisation or none.
  const ctx = { userId: stranger.id, email: stranger.email!, tag, cache: new Map() };
  for (const [model, { furnish }] of Object.entries(FURNISHES)) {
    await attempt(model, () => furnish(ctx));
  }
  // And one of each that carries an organisation, in the other one.
  const type = await prisma.contentType.create({
    data: { key: `t-${tag}`, name: "T", kind: "COLLECTION" },
  });
  const parents = await parentsIn(other.id, stranger.id, type.id, tag);
  for (const [model, make] of Object.entries(allFactories(FIRST_PARTY_ROW_FACTORIES))) {
    await attempt(model, () => make(other.id, "B", parents));
  }
  const planted = new Map<string, Row[]>();
  for (const { model } of SCHEMA) {
    const rows = await rowsOf(model);
    planted.set(
      model,
      rows.filter((row) => !seeded.get(model)!.has(asText(row))),
    );
  }

  // The rest from the schema, each after what it refers to.
  let words = 0;
  const latest = (model: string) => planted.get(model)?.at(-1)?.id;
  const wanted = new Set([...OWED, ...Object.values(SLOTS)].filter((model) => model !== WORD));
  // A set's own loop reaches what is added to it, so this goes all the way up.
  for (const model of wanted) for (const parent of needsOf(model)) wanted.add(parent);
  let left = [...wanted].filter((model) => !(model in NOT_PLANTED) && !planted.get(model)?.length);
  while (left.length > 0) {
    const failed: string[] = [];
    const before = left.length;
    const still: string[] = [];
    for (const model of left) {
      // Only what is somebody's carries the mark: a shared word is not a leak.
      const text = () => `${GUARDED.has(model) ? tag : "shared"}-${(words += 1)}`;
      try {
        const row = await plantBySchema(model, {
          organizationId: other.id,
          userId: stranger.id,
          text,
          planted,
          given: GIVEN[model]?.(latest),
        });
        planted.set(model, [row]);
      } catch (error) {
        still.push(model);
        failed.push(`${model}: ${(error as Error).message.split("\n").slice(-3).join(" ")}`);
      }
    }
    left = still;
    if (left.length === before) {
      broken.push(...failed);
      break;
    }
  }
  expect(broken, "these rows could not be planted").toEqual([]);

  const shop = await prisma.organization.create({ data: { key: "walk-shop", name: "Shop" } });
  const operator = await asOperatorIn(app, shop, ["users:manage"]);
  await prisma.membership.updateMany({
    where: { userId: operator.id, organizationId: shop.id },
    data: { roleId: await ensureSystemRole("super_admin") },
  });
  await invalidateUser(operator.id);
  /** What gives a row away, and the model it is of. */
  const marks = new Map([[tag, "a word of theirs"]]);
  for (const model of GUARDED) {
    for (const { id } of planted.get(model) ?? []) if (typeof id === "string") marks.set(id, model);
  }
  // A shared row a factory wrote carries the mark in its name, and may be read.
  const shared = [...planted]
    .filter(([model]) => !GUARDED.has(model))
    .flatMap(([, rows]) => rows.flatMap((row) => Object.values(row)))
    .filter((value): value is string => typeof value === "string" && value.includes(tag));
  // The operator's own row of what has one, to stand above another's in a path.
  const customer = await prisma.user.create({ data: { email: "own@walk.test" } });
  const ownParents = await parentsIn(shop.id, customer.id, type.id, "own");
  const own = new Map<string, Row[]>([["Organization", [shop as unknown as Row]]]);
  for (const [model, make] of Object.entries(allFactories(FIRST_PARTY_ROW_FACTORIES))) {
    const row = await make(shop.id, "A", ownParents);
    if (row && typeof row === "object" && "id" in row) own.set(model, [row as Row]);
  }
  // The kit gives both sides one serial; here it would name the operator's own piece.
  await prisma.$executeRaw`
    UPDATE "inventory_items" SET "serial" = "id" WHERE "organization_id" = ${shop.id}`;
  // The desk changes the lines of a draft, and an order's own door those of an order.
  const draft = (await allFactories(FIRST_PARTY_ROW_FACTORIES).Order!(
    shop.id,
    "A",
    ownParents,
  )) as Row;
  await prisma.order.update({
    where: { id: draft.id as string },
    data: { stateKey: DRAFT_STATE_KEY, version: 1 },
  });
  own.set("orders/drafts {id}", [draft]);
  return { planted, marks, operator, tag, shared, own };
}

interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  format?: string;
  minLength?: number;
  minimum?: number;
  minItems?: number;
  minProperties?: number;
  items?: Schema;
  required?: string[];
  properties?: Record<string, Schema>;
  oneOf?: Schema[];
  anyOf?: Schema[];
  allOf?: Schema[];
}
interface Operation {
  parameters?: { name: string; in: string; required?: boolean; schema?: Schema }[];
  requestBody?: { content?: Record<string, { schema?: Schema }> };
}
interface Document {
  paths: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, Schema> };
}

/** The smallest value a schema takes. */
function sample(document: Document, given: Schema | undefined): unknown {
  if (!given) return undefined;
  if (given.$ref) {
    return sample(document, document.components?.schemas?.[given.$ref.split("/").pop()!]);
  }
  if (given.const !== undefined) return given.const;
  if (given.enum) return given.enum[0];
  const type = Array.isArray(given.type) ? given.type[0] : given.type;
  if (given.properties || type === "object") {
    const required = new Set([
      ...(given.required ?? []),
      ...(given.anyOf?.[0]?.required ?? []),
      ...(given.oneOf?.[0]?.required ?? []),
    ]);
    // A change that names nothing is refused before the record is looked for.
    const names = Object.keys(given.properties ?? {});
    if (required.size === 0 && names.length > 0) required.add(names[0]!);
    return Object.fromEntries(
      [...required].map((name) => [
        name,
        name === "locale" ? "en" : sample(document, given.properties?.[name]),
      ]),
    );
  }
  const first = given.oneOf?.[0] ?? given.anyOf?.[0] ?? given.allOf?.[0];
  if (first) return sample(document, first);
  if (given.format === "uuid") return "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
  if (type === "array") {
    return Array.from({ length: given.minItems ?? 0 }, () => sample(document, given.items));
  }
  if (type === "integer" || type === "number") return Math.max(given.minimum ?? 1, 1);
  if (type === "boolean") return true;
  if (type === "null") return null;
  if (given.format === "date-time") return "2027-01-01T00:00:00.000Z";
  if (given.format === "date") return "2027-01-01";
  if (given.format === "email") return "someone@example.test";
  if (given.format === "uri") return "https://example.test/";
  return "x".repeat(Math.max(given.minLength ?? 1, 1));
}

const slotOf = (parts: string[], at: number) =>
  `${parts
    .slice(2, at)
    .filter((part) => !part.startsWith("{"))
    .join("/")} ${parts[at]}`;

/**
 * The path with a planted row in each slot, or null where a slot's model has
 * none; given no rows at all, nobody's id. With `own`, every slot but the last
 * takes the operator's own row.
 */
function fill(
  path: string,
  planted: ReadonlyMap<string, Row[]>,
  own?: ReadonlyMap<string, Row[]>,
): { url: string; models: string[] } | null {
  const parts = path.split("/");
  const slots = parts.map((part, at) => (part.startsWith("{") ? SLOTS[slotOf(parts, at)] : null));
  const named = slots.map((slot) => (slot && slot !== WORD ? slot : null));
  const last = named.findLastIndex((model) => model !== null);
  let missing = false;
  const url = parts.map((part, at) => {
    if (!part.startsWith("{")) return part;
    const model = named[at];
    if (!model) return WORDS[part] ?? "people.customers";
    const rows =
      own && at !== last ? (own.get(slotOf(parts, at)) ?? own.get(model)) : planted.get(model);
    const row = planted.size === 0 ? { id: "nobody" } : rows?.at(-1);
    if (!row) {
      missing = true;
      return "";
    }
    const field = part.slice(1, -1);
    return encodeURIComponent(String((row as Row)[field] ?? row.id ?? (row as Row).key));
  });
  return missing
    ? null
    : { url: url.join("/"), models: named.filter((model): model is string => model !== null) };
}

const documentOf = () => app.swagger() as unknown as Document;
const adminPaths = () =>
  Object.entries(documentOf().paths).filter(([path]) => path.startsWith("/admin"));

describe("another organisation's records, in every slot of the admin (#222)", () => {
  it("knows what each id in an admin path names", () => {
    const seen = new Set(
      adminPaths().flatMap(([path]) => {
        const parts = path.split("/");
        return parts.flatMap((part, at) => (part.startsWith("{") ? [slotOf(parts, at)] : []));
      }),
    );
    expect(
      [...seen].filter((slot) => !(slot in SLOTS)),
      "say in other-organisation-slots.ts which model each of these names",
    ).toEqual([]);
    expect(Object.keys(SLOTS).filter((slot) => !seen.has(slot))).toEqual([]);
    const models = new Set(SCHEMA.map(({ model }) => model));
    expect(Object.values(SLOTS).filter((name) => name !== WORD && !models.has(name))).toEqual([]);
  });

  it("🔴 plants every model with personal data or money, and shows and gives none of it", async () => {
    const { planted, marks, operator, tag, shared, own } = await world();
    expect(
      OWED.filter((model) => !planted.get(model)?.length && !(model in NOT_PLANTED)),
      "these hold personal data or money and nothing here plants one, so nothing below is about " +
        "them. Add a factory to export-bundle-furnishing.ts or the module's leakage kit",
    ).toEqual([]);

    const headers = async (): Promise<Record<string, string>> => ({
      ...(operator.headers as Record<string, string>),
      "x-step-up-token": (await mintStepUpToken(app, operator.id)).token,
      "idempotency-key": `${newTag()}-${newTag()}`,
      "if-match": '"1"',
    });

    const shown: string[] = [];
    const unplanted = new Set<string>();
    for (const [path, operations] of adminPaths()) {
      if (!operations.get || path.includes("realtime")) continue;
      const at = fill(path, planted);
      if (!at) continue;
      const query = (operations.get.parameters ?? []).flatMap(({ name, in: where }) =>
        where === "query" && name === "q" ? [`?q=${tag}`] : [],
      );
      for (const url of [at.url, ...query.map((one) => at.url + one)]) {
        const res = await app.inject({ url, headers: await headers() });
        if (res.statusCode >= 300) continue;
        const asked = decodeURIComponent(url);
        const text = shared.reduce((left, word) => left.replaceAll(word, ""), res.body);
        const held = [...marks].filter(([mark]) => text.includes(mark) && !asked.includes(mark));
        if (held.length > 0)
          shown.push(`GET ${path}: ${[...new Set(held.map(([, model]) => model))].join(", ")}`);
        // Or an answer that is not the one for a record that never was.
        else if (at.models.some((model) => GUARDED.has(model)) && !url.includes("?q=")) {
          const nobody = await app.inject({
            url: fill(path, new Map())!.url,
            headers: await headers(),
          });
          if (nobody.body === res.body) continue;
          shown.push(`GET ${path} answers ${res.statusCode} for another's ${at.models.join(", ")}`);
        }
      }
    }

    const reached: string[] = [];
    const refused = { 403: 0, 404: 0 };
    const document = documentOf();
    const write = async (method: string, path: string, operation: Operation, url: string) => {
      const body = operation.requestBody?.content?.["application/json"]?.schema;
      const payload = sample(document, body);
      const res = await app.inject({
        method: method.toUpperCase() as "POST",
        url,
        headers: await headers(),
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
      if (res.statusCode === 403 || res.statusCode === 404) {
        refused[res.statusCode] += 1;
        return;
      }
      const name = `${method.toUpperCase()} ${path}`;
      const byKind = REFUSED_BY_KIND[name];
      if (byKind && res.statusCode === 409 && res.body.includes(byKind)) return;
      reached.push(`${name} (${url}) → ${res.statusCode} ${res.body.slice(0, 260)}`);
    };
    let children = 0;
    for (const [path, operations] of adminPaths()) {
      for (const [method, operation] of Object.entries(operations)) {
        if (method === "get" || !path.includes("{")) continue;
        const at = fill(path, planted);
        if (!at) {
          unplanted.add(path);
          continue;
        }
        if (at.models.some((model) => GUARDED.has(model))) {
          await write(method, path, operation, at.url);
        }
        // The same record under a parent that is the operator's own.
        const under = at.models.length > 1 && GUARDED.has(at.models.at(-1)!);
        const mine = under ? fill(path, planted, own) : null;
        if (mine) {
          children += 1;
          await write(method, path, operation, mine.url);
        }
      }
    }
    expect(children, "no child was tried under the operator's own parent").toBeGreaterThan(10);
    expect({ shown, reached, unplanted: [...unplanted] }).toEqual({
      shown: [],
      reached: [],
      unplanted: [],
    });
    expect(refused[404]).toBeGreaterThan(100);
  }, 400_000);
});
