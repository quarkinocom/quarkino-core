import type { PrismaClient } from "../generated/prisma/client.js";
import { Prisma } from "../generated/prisma/browser.js";

/**
 * A database client that can only read (M76 T76.2): each model's reads and
 * nothing else, for code another unit asks a question of — a module's check
 * the kernel runs, as the currency uses are — and which must not be able to
 * change what it is asked about.
 *
 * Typed so a write does not compile: no `create`, `update`, `delete`,
 * `upsert`, no `$transaction`, no raw SQL (raw SQL can write). And refused
 * where it runs, so a cast does not get one through either: the client is a
 * proxy over the real one, and anything but a read throws, naming it.
 */

/** A delegate's reads. Every other operation is a write, or raw. */
export const READ_OPERATIONS = [
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
] as const;

type ReadOperation = (typeof READ_OPERATIONS)[number];

/** A model's delegate name: `Order` → `order`, as the client names it. */
type ModelDelegate = Uncapitalize<Prisma.ModelName>;

/** Every model's reads, and no write. */
export type ReadOnlyClient = {
  readonly [M in ModelDelegate]: Pick<
    PrismaClient[M],
    Extract<ReadOperation, keyof PrismaClient[M]>
  >;
};

const DELEGATES = new Set<string>(
  Object.values(Prisma.ModelName).map((model) => model[0]!.toLowerCase() + model.slice(1)),
);
const READS = new Set<string>(READ_OPERATIONS);

type Delegate = Record<string, (...args: unknown[]) => unknown>;

/**
 * `client`, able only to read. Asking it for a write, a transaction or raw SQL
 * throws, naming what was asked; a model it does not have is refused too.
 */
export function readOnlyClient(client: PrismaClient): ReadOnlyClient {
  const readers = new Map<string, object>();
  const refuse = (what: string): never => {
    throw new Error(
      `A read-only client cannot "${what}": it reads a model's rows (${READ_OPERATIONS.join(", ")}) ` +
        "and does nothing else.",
    );
  };
  const readerOf = (model: string) => {
    let reader = readers.get(model);
    if (!reader) {
      const delegate = (client as unknown as Record<string, Delegate>)[model]!;
      reader = new Proxy(Object.freeze({}), {
        get: (_target, operation) => {
          if (typeof operation !== "string" || operation === "then") return undefined;
          if (!READS.has(operation)) return refuse(`${model}.${operation}`);
          return delegate[operation]!.bind(delegate);
        },
        set: () => refuse(`assign to ${model}`),
      });
      readers.set(model, reader);
    }
    return reader;
  };
  return new Proxy(Object.freeze({}), {
    get: (_target, property) => {
      // What inspecting or awaiting a value asks of it, answered as a plain object would.
      if (typeof property !== "string" || property === "then") return undefined;
      return DELEGATES.has(property) ? readerOf(property) : refuse(property);
    },
    set: () => refuse("assign"),
  }) as unknown as ReadOnlyClient;
}
