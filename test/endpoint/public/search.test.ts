import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * The unified public search (T30.13) — one ranked answer over content entries
 * and taxonomy terms.
 *
 * ## The two things a search endpoint gets wrong
 *
 * It shows what it should not, and it scans what it should not. Both are in
 * AC 2 and both are here: the ranking and snippet half, and the "an empty query
 * is a refusal, not a match-everything" half.
 *
 * The disclosure half — draft entries, `noindex`, non-searchable types, inactive
 * taxonomies, and the M48 entitlement scope — already has a subject-matter file
 * in `test/integration/search-endpoint.test.ts`, and two tests of one rule
 * disagree the day the rule changes. It is referenced, not repeated.
 *
 * ## What this file adds
 *
 * The endpoint's own contract: what a result object is allowed to contain, what
 * the four shapes of an unusable `q` each answer, how the page and the total
 * relate, and 🔴 what the `snippet` field actually carries (#937).
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");

let app: FastifyInstance;
let addresses = 0;
let currentIp = "10.34.0.1";
const ip = () => `10.34.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`;
const uid = () => Math.random().toString(36).slice(2, 10);

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, remoteAddress: currentIp, headers });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  currentIp = ip();
});

interface World {
  typeKey: string;
  bodyKey: string;
  taxonomyKey: string;
  contentTypeId: string;
}

/** A searchable type with a TEXTAREA body, plus a taxonomy for the term half. */
async function seedWorld(): Promise<World> {
  const bodyKey = `body-${uid()}`;
  const body = await prisma.contentFieldDefinition.create({
    data: { key: bodyKey, label: "Body", type: "TEXTAREA" },
  });
  const typeKey = `article-${uid()}`;
  const contentType = await prisma.contentType.create({
    data: {
      key: typeKey,
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
      searchable: true,
      fields: { create: [{ fieldId: body.id, sortOrder: 0 }] },
    },
  });
  const taxonomyKey = `gems-${uid()}`;
  await prisma.taxonomy.create({ data: { key: taxonomyKey, name: "Gems" } });
  return { typeKey, bodyKey, taxonomyKey, contentTypeId: contentType.id };
}

async function entry(
  world: World,
  title: string,
  bodyText: string,
  opts: { published?: boolean } = {},
) {
  const published = opts.published ?? true;
  return prisma.entry.create({
    data: {
      contentTypeId: world.contentTypeId,
      title,
      slug: `${title.toLowerCase().replace(/\W+/g, "-").slice(0, 20)}-${uid()}`,
      status: published ? "PUBLISHED" : "DRAFT",
      publishedAt: published ? new Date() : null,
      data: { [world.bodyKey]: bodyText } as Prisma.InputJsonObject,
    },
  });
}

async function term(world: World, name: string, description: string) {
  const taxonomy = await prisma.taxonomy.findUniqueOrThrow({ where: { key: world.taxonomyKey } });
  return prisma.term.create({
    data: {
      taxonomyId: taxonomy.id,
      name,
      slug: `${name.toLowerCase()}-${uid()}`,
      description,
    },
  });
}

interface Result {
  kind: "entry" | "term";
  type: string;
  slug: string;
  title: string;
  url: string;
  snippet: string;
  score: number;
}
interface Body {
  query: string;
  page: number;
  pageSize: number;
  total: number;
  results: Result[];
}

describe("GET /search/ — one ranked answer over entries and terms", () => {
  it("🔴 S1 AC2 — a title match outranks a body match for the same word", async () => {
    // AC 2's first clause. The BODY match is written first, so a handler that
    // returned insertion order — or no order at all — cannot accidentally pass:
    // the expected answer is the reverse of the order the rows were created in.
    const world = await seedWorld();
    await entry(world, "Deep blue", "the sapphire shimmer runs right through it");
    await entry(world, "Sapphire guide", "all about nothing in particular");

    const res = await get("/search/?q=sapphire");
    expect(res.statusCode).toBe(200);
    const body = res.json() as Body;
    expect(body.results.map((r) => r.title)).toEqual(["Sapphire guide", "Deep blue"]);
    expect(
      body.results[0]!.score,
      "the ordering must come from the score, not from luck",
    ).toBeGreaterThan(body.results[1]!.score);
  });

  it("S2 AC2 — the snippet marks the match, in the title and in the body alike", async () => {
    const world = await seedWorld();
    await entry(world, "Sapphire guide", "all about nothing in particular");
    await entry(world, "Deep blue", "the sapphire shimmer runs right through it");

    const body = (await get("/search/?q=sapphire")).json() as Body;
    for (const result of body.results) {
      expect(result.snippet).toMatch(/<mark>[Ss]apphire<\/mark>/);
    }
    expect(
      body.results.find((r) => r.title === "Deep blue")!.snippet,
      "a body match's excerpt is drawn from the body, not from the title alone",
    ).toContain("shimmer");
  });

  it("S3 happy — a taxonomy term is a result too, and says which kind it is", async () => {
    // A second, genuinely different input: the term half runs through its own
    // query with its own text-search configuration, and the two are merged.
    const world = await seedWorld();
    await entry(world, "Sapphire guide", "all about nothing");
    await term(world, "Sapphire", "a blue gemstone");

    const body = (await get("/search/?q=sapphire")).json() as Body;
    const kinds = body.results.map((r) => r.kind);
    expect(kinds).toContain("entry");
    expect(kinds).toContain("term");
    const found = body.results.find((r) => r.kind === "term")!;
    expect(found.type, "a term's `type` is its taxonomy key").toBe(world.taxonomyKey);
  });

  it("🔴 S4 AC2 — the four unusable queries, each refused rather than scanned", async () => {
    // AC 2's last clause. Four shapes, refused in two different layers, and the
    // distinction matters: `?q=` never reaches the handler, while `?q=%20%20`
    // passes the schema (it IS one character) and is refused by the service.
    // A test that only sent an empty string would leave the whitespace path —
    // the one that would actually become a full-table scan — unasserted.
    const world = await seedWorld();
    await entry(world, "Sapphire guide", "all about nothing");

    expectValidationError(await get("/search/"), "q");
    expectValidationError(await get("/search/?q="), "q");
    expectError(await get("/search/?q=%20%20%20"), 400, "BAD_REQUEST");
    expectError(await get("/search/?q=!!!%20---"), 400, "BAD_REQUEST");

    // …and the shape they are being refused INTO: a query with no matches is a
    // 200 with an empty set, so "refused" cannot be confused with "found nothing".
    const empty = (await get("/search/?q=zzzzzzzzz")).json() as Body;
    expect(empty).toMatchObject({ total: 0, results: [] });
  });

  it("S5 list — the page and the total describe the same ranked set", async () => {
    const world = await seedWorld();
    for (const n of ["one", "two", "three"]) {
      await entry(world, `Sapphire ${n}`, "body text here");
    }

    const first = (await get("/search/?q=sapphire&page=1&pageSize=2")).json() as Body;
    expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(first.results).toHaveLength(2);

    const second = (await get("/search/?q=sapphire&page=2&pageSize=2")).json() as Body;
    expect(second.results).toHaveLength(1);
    expect(
      [...first.results, ...second.results].map((r) => r.slug).sort(),
      "the two pages must partition the set — the ranking has to be stable across them",
    ).toHaveLength(3);
    expect(new Set([...first.results, ...second.results].map((r) => r.slug)).size).toBe(3);

    const past = (await get("/search/?q=sapphire&page=9&pageSize=2")).json() as Body;
    expect(past.results).toEqual([]);
    expect(past.total).toBe(3);
  });

  it("S6 validation — the query contract is refused by field name", async () => {
    await seedWorld();
    expectValidationError(await get("/search/?q=x&pageSize=51"), "pageSize");
    expectValidationError(await get("/search/?q=x&page=0"), "page");
    expectValidationError(await get("/search/?q=x&nope=1"), "nope");
    expectValidationError(await get("/search/?q=x&locale=e"), "locale");
  });

  it("S7 — `types` narrows the entry half and leaves the term half alone", async () => {
    // The documented asymmetry: the filter names CONTENT TYPES, and a taxonomy
    // term is not one. A filter that silently dropped terms would make the
    // vocabulary unreachable from a filtered search.
    const world = await seedWorld();
    const other = await seedWorld();
    await entry(world, "Sapphire guide", "all about nothing");
    await entry(other, "Sapphire elsewhere", "another type entirely");
    await term(world, "Sapphire", "a blue gemstone");

    const filtered = (await get(`/search/?q=sapphire&types=${world.typeKey}`)).json() as Body;
    const titles = filtered.results.map((r) => r.title);
    expect(titles).toContain("Sapphire guide");
    expect(titles).not.toContain("Sapphire elsewhere");
    expect(
      filtered.results.some((r) => r.kind === "term"),
      "terms are always included regardless of the type filter",
    ).toBe(true);
  });

  it("S8 — the answer is shared-cacheable, revalidates, and sets no cookie", async () => {
    const world = await seedWorld();
    await entry(world, "Sapphire guide", "all about nothing");

    const first = await get("/search/?q=sapphire");
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(first.headers["cache-control"]).toBe("public, max-age=60");
    expect(first.headers["set-cookie"]).toBeUndefined();

    expect((await get("/search/?q=sapphire", { "if-none-match": etag })).statusCode).toBe(304);
    expect(
      String((await get("/search/?q=sapphire&page=2")).headers.etag),
      "a different page is a different representation",
    ).not.toBe(etag);
  });

  it("🔴 S9 pii — a result is exactly seven fields, and carries no row id", async () => {
    // The rows behind an entry result carry `data`, `status`, `publishedAt` and
    // the SEO block the snippet was drawn from. `searchResultSchema` is what
    // keeps them out, so the assertion is over the KEY SET.
    const world = await seedWorld();
    const row = await entry(world, "Sapphire guide", "all about nothing");
    await term(world, "Sapphire", "a blue gemstone");

    const body = (await get("/search/?q=sapphire")).json() as Body;
    expect(body.results.length).toBeGreaterThan(1);
    for (const result of body.results) {
      expect(Object.keys(result).sort()).toEqual([
        "kind",
        "score",
        "slug",
        "snippet",
        "title",
        "type",
        "url",
      ]);
    }
    expect(JSON.stringify(body)).not.toContain(row.id);
    expectNoPii(body);
  });

  it("🔒 S10 — the snippet is HTML by contract, so the author's text arrives escaped (F-058, #937)", async () => {
    // `snippet` is documented as "A highlighted excerpt (`<mark>…</mark>`)", so a
    // client renders it as HTML. It used to be `ts_headline` over the stored
    // text, unescaped: Postgres's parser drops `<script>` as one tag token, but
    // `<img src=x onerror=…>` is not one token and came back live — which is
    // why a probe with `<script>` concluded it was safe.
    const world = await seedWorld();
    await entry(world, "Ordinary title", "a b c <img src=x onerror=alert(1)> sapphire d e f");
    await entry(world, "Second one", "one two three <script>alert(1)</script> sapphire four five");

    const body = (await get("/search/?q=sapphire")).json() as Body;
    const withImg = body.results.find((r) => r.title === "Ordinary title")!;
    const withScript = body.results.find((r) => r.title === "Second one")!;

    for (const hit of [withImg, withScript]) {
      expect(hit.snippet).toMatch(/<mark>sapphire<\/mark>/);
      // The only markup left is the search's own.
      expect(hit.snippet.replace(/<\/?mark>/g, "")).not.toMatch(/[<>]/);
    }
    expect(withImg.snippet).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

/**
 * 🔒 F-654 — the index held what the public read withholds.
 *
 * A field assignment with a `readPermission` is removed from every public entry
 * response (`withheldFromPublic` → `redactUnreadable`). The search index was
 * built by a trigger over EVERY string in `data`, and the snippet by
 * `ts_headline` over every value of `data`, so the same public reader who is
 * refused the field could find the entry by a word that lives only there — an
 * oracle — and read the words around it in the snippet — a plain disclosure.
 */
describe("GET /search/ — a field the public may not read is not searchable (F-654)", () => {
  /** The world, plus a second TEXT field on the same type, attached last. */
  async function withSecondField(
    world: World,
    opts: { readPermission?: string; computed?: Prisma.InputJsonValue } = {},
  ) {
    const key = `note-${uid()}`;
    const def = await prisma.contentFieldDefinition.create({
      data: { key, label: "Note", type: "TEXT" },
    });
    await prisma.contentTypeField.create({
      data: {
        contentTypeId: world.contentTypeId,
        fieldId: def.id,
        sortOrder: 1,
        readPermission: opts.readPermission ?? null,
        ...(opts.computed !== undefined ? { computed: opts.computed } : {}),
      },
    });
    return key;
  }

  async function entryWith(world: World, title: string, data: Record<string, string>) {
    return prisma.entry.create({
      data: {
        contentTypeId: world.contentTypeId,
        title,
        slug: `${title.toLowerCase().replace(/\W+/g, "-").slice(0, 20)}-${uid()}`,
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: data as Prisma.InputJsonObject,
      },
    });
  }

  it("🔴 S11 — a word that lives only in a withheld field finds nothing", async () => {
    const world = await seedWorld();
    const secret = await withSecondField(world, { readPermission: "content.edit" });
    await entryWith(world, "Quarterly plan", {
      [world.bodyKey]: "an ordinary public paragraph",
      [secret]: "zirconium margin is negotiable",
    });

    const hidden = (await get("/search/?q=zirconium")).json() as Body;
    expect(hidden, "the withheld field must not be an oracle").toMatchObject({
      total: 0,
      results: [],
    });
    // The control: the same entry is still found by its public text.
    const open = (await get("/search/?q=ordinary")).json() as Body;
    expect(open.results.map((r) => r.title)).toEqual(["Quarterly plan"]);
  });

  it("🔴 S12 — a title match's snippet carries none of the withheld text", async () => {
    // A short entry: the whole document fits in one fragment, so a snippet
    // drawn from every value of `data` reads the withheld one out verbatim.
    const world = await seedWorld();
    const secret = await withSecondField(world, { readPermission: "content.edit" });
    await entryWith(world, "Sapphire guide", {
      [world.bodyKey]: "short",
      [secret]: "wholesale cost forty",
    });

    const body = (await get("/search/?q=sapphire")).json() as Body;
    expect(body.results).toHaveLength(1);
    expect(body.results[0]!.snippet).toMatch(/<mark>Sapphire<\/mark>/);
    expect(JSON.stringify(body)).not.toMatch(/wholesale|forty/);
  });

  it("🔴 S13 — an entry indexed before its field was restricted stops matching", async () => {
    // The trigger runs on an ENTRY write. Restricting a field is a write to the
    // type's assignment, so without a rebuild every entry written earlier keeps
    // the word in its vector for as long as nobody edits it.
    const world = await seedWorld();
    const secret = await withSecondField(world);
    await entryWith(world, "Quarterly plan", { [world.bodyKey]: "public", [secret]: "zirconium" });
    expect(((await get("/search/?q=zirconium")).json() as Body).total).toBe(1);

    await prisma.contentTypeField.updateMany({
      where: { contentTypeId: world.contentTypeId, field: { key: secret } },
      data: { readPermission: "content.edit" },
    });
    expect(((await get("/search/?q=zirconium")).json() as Body).total).toBe(0);

    // …and lifting the restriction makes it findable again: the rebuild runs
    // both ways, so it is not merely a delete.
    await prisma.contentTypeField.updateMany({
      where: { contentTypeId: world.contentTypeId, field: { key: secret } },
      data: { readPermission: null },
    });
    expect(((await get("/search/?q=zirconium")).json() as Body).total).toBe(1);
  });

  it("🔴 S14 — a computed field derived from a withheld one is withheld too", async () => {
    // `unreadableKeys` closes over computations (M58 T58.5 AC 5): a field
    // computed from a withheld input is an oracle for it, and the public read
    // drops it. Its stored value is in `data`, so the index must drop it too.
    const world = await seedWorld();
    const secret = await withSecondField(world, { readPermission: "content.edit" });
    const derived = await withSecondField(world, {
      computed: { op: "concat", args: [{ field: secret }, " band"] },
    });
    await entryWith(world, "Quarterly plan", {
      [world.bodyKey]: "public",
      [secret]: "zirconium",
      [derived]: "zirconium band",
    });

    expect(((await get("/search/?q=zirconium")).json() as Body).total).toBe(0);
    expect(((await get("/search/?q=band")).json() as Body).total).toBe(0);
  });
});
