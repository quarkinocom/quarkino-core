import { readSchemaSources } from "../../../src/data/models/schema-source.js";
import { prisma } from "../../helpers/db.js";

/**
 * One row of any model, made from the schema: its required columns filled by
 * their type, and its required references by rows that are already there. For a
 * model no factory writes, so that a new one is planted without being named.
 */

export type Row = Record<string, unknown>;
interface Delegate {
  findMany: (args?: unknown) => Promise<Row[]>;
  create: (args: { data: Row }) => Promise<Row>;
}
export const delegateOf = (model: string): Delegate =>
  (prisma as unknown as Record<string, Delegate>)[model[0]!.toLowerCase() + model.slice(1)]!;

const SOURCE = readSchemaSources().replace(/\/\/.*$/gm, "");
export const MODELS: ReadonlyMap<string, string> = new Map(
  [...SOURCE.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map(([, name, body]) => [name!, body!]),
);
const ENUMS = new Map(
  [...SOURCE.matchAll(/^enum (\w+) \{\s*(\w+)/gm)].map(([, name, first]) => [name!, first!]),
);

/** Columns whose words the database or the code holds to a list. */
const WORDS: Readonly<Record<string, unknown>> = {
  locale: "en",
  sourceLocale: "en",
  currencyCode: "EUR",
  priceCurrencyCode: "EUR",
  calendar: "gregorian",
  role: "follower",
  readerKey: "requester",
  startTime: "09:00",
  endTime: "10:00",
  channelKind: "email",
  channelType: "email",
  messageClass: "transactional",
};

export interface Planting {
  organizationId: string;
  userId: string;
  /** What a text column is written with. */
  text: () => string;
  /** The rows there are, by model; the last is taken. */
  planted: ReadonlyMap<string, Row[]>;
  /** What the schema cannot say: a reference with no relation, a check. */
  given?: Row;
}

function valueOf(type: string, name: string, text: () => string): unknown {
  if (name in WORDS) return WORDS[name];
  switch (type) {
    case "String":
      return text();
    case "Int":
    case "Float":
    case "Decimal":
      return 1;
    case "BigInt":
      return 1n;
    case "Boolean":
      return false;
    case "DateTime":
      return new Date(Date.now() + 86_400_000);
    case "Json":
      return {};
    default:
      return ENUMS.get(type);
  }
}

/** The models a row of this one cannot be made without. */
export const needsOf = (model: string): string[] =>
  [...MODELS.get(model)!.matchAll(/^\s+\w+\s+(\w+)\s+@relation\([^)]*fields:/gm)].map(
    ([, target]) => target!,
  );

export async function plantBySchema(model: string, planting: Planting): Promise<Row> {
  const body = MODELS.get(model)!;
  const references = new Map(
    [
      ...body.matchAll(
        /^\s+\w+\s+(\w+)\??\s+@relation\([^)]*fields: \[([\w, ]+)\], references: \[([\w, ]+)\]/gm,
      ),
    ].flatMap(([, target, columns, keys]) =>
      columns!
        .split(", ")
        .map((column, at) => [column, { target: target!, key: keys!.split(", ")[at]! }] as const),
    ),
  );
  const data: Row = {};
  for (const [, name, type, optional, rest] of body.matchAll(
    /^\s+(\w+)\s+(\w+)(\?|\[\])?(.*)$/gm,
  )) {
    if (MODELS.has(type!)) continue;
    const wanted = name === "organizationId" || name === "userId";
    if (!wanted && (optional || /@default|@updatedAt/.test(rest!))) continue;
    if (name === "organizationId") data[name] = planting.organizationId;
    else if (name === "userId") data[name] = planting.userId;
    else {
      const reference = references.get(name!);
      // One planted here, or one the instance came with.
      const parent =
        reference &&
        (planting.planted.get(reference.target)?.at(-1) ??
          (await delegateOf(reference.target).findMany({ take: 1 }))[0]);
      if (reference && !parent) throw new Error(`waits for a row of ${reference.target}`);
      data[name!] = parent ? parent[reference.key] : valueOf(type!, name!, planting.text);
    }
  }
  return delegateOf(model).create({ data: { ...data, ...planting.given } });
}
