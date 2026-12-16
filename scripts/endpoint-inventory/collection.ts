import type { EndpointRow, OpenApiOperation, OpenApiSpec } from "./lib.js";

/**
 * The API collection, rendered from the OpenAPI document (#25, M49 T49.10).
 *
 * ## Why a collection at all
 *
 * 623 endpoints and six actor kinds. Every manual check today means writing the
 * request by hand, minting a token and remembering which header carries it —
 * which is the reason manual checks get skipped, and skipped checks are how a
 * surface this size acquires endpoints nobody has ever called.
 *
 * ## D49.5 — Bruno, and not Postman or Insomnia
 *
 * Bruno stores each request as a plain text file in the repository. Postman's
 * export is a single JSON document holding every request, so two people editing
 * different endpoints conflict on one file, a diff is unreadable, and the format
 * has historically carried environment values — including secrets — through
 * export. A per-request file is reviewable, mergeable, and greppable, and it is
 * the only shape in which a 623-request tree can be *generated and checked*
 * rather than maintained by hand. Insomnia's file format is closer to Bruno's
 * but its export is still one document.
 *
 * The cost is that Bruno is less widely installed. It is worth paying: nothing
 * here reads the collection back, so a client that cannot open it loses a
 * convenience, whereas an unreviewable diff loses the guarantee.
 *
 * ## Nothing real is ever written
 *
 * Every value in this tree is a placeholder or comes from the spec. The
 * collection is a **disclosure surface** — it is committed, and it names every
 * endpoint the system has — so a token, a real address or a production host
 * pasted into it would be published. `collection-secrets.test.ts` looks for the
 * SHAPES rather than for a list of known strings, because the string that
 * matters is the one nobody thought to list.
 */

/** Bruno escapes nothing, so a value must not carry a newline. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * A path parameter's example value, from the spec.
 *
 * Never a hard-coded id (#25 AC4): an id somebody typed here is an id that
 * existed on their machine, and it rots the moment the database is reseeded.
 * The order is the spec's own — an explicit `example`, then the schema's, then
 * the first enumerated value, then the default — falling back to a name that
 * says what it wants rather than to a plausible-looking value that does not
 * exist.
 */
export function exampleFor(parameter: Record<string, unknown>): string {
  const schema = (parameter.schema ?? {}) as Record<string, unknown>;
  const candidates = [
    parameter.example,
    schema.example,
    (schema.enum as unknown[])?.[0],
    schema.default,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
    if (typeof candidate === "number" || typeof candidate === "boolean") return String(candidate);
  }
  const name = String(parameter.name ?? "value");
  if (schema.type === "integer" || schema.type === "number") return "1";
  return `replace-me-${name}`;
}

/**
 * The header that authenticates a request, by the actor kind the manifest gives
 * the endpoint (#25 AC5) — taken from `auth`, never guessed from the path.
 *
 * The token itself is always a variable. See the file header: nothing real.
 */
export function authHeaderFor(auth: string): { name: string; value: string } | undefined {
  switch (auth) {
    case "user":
      return { name: "Cookie", value: "access_token={{userToken}}" };
    case "admin":
      return { name: "Cookie", value: "access_token={{adminToken}}" };
    case "machine":
      // A provider signs its callback; which header carries it differs per
      // provider, so the collection uses the one Stripe sends and leaves the
      // value a variable. Sending a webhook by hand is a deliberate act anyway.
      return { name: "Stripe-Signature", value: "{{webhookSignature}}" };
    default:
      return undefined;
  }
}

/** `GET /content/{typeKey}/{slug}` → the file's basename. */
export function requestFileName(row: EndpointRow, seq: number): string {
  const slug = `${row.method} ${row.path}`.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
  // The sequence prefix keeps a folder in the spec's order when Bruno lists it,
  // and keeps two endpoints that slugify alike from colliding on a filename.
  return `${String(seq).padStart(3, "0")}_${slug}.bru`;
}

/** An area name as a directory: the manifest's own grouping (#25 AC7). */
export function areaDirName(area: string): string {
  return (
    area
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "other"
  );
}

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

/** One `.bru` request file. */
export function renderRequest(row: EndpointRow, op: OpenApiOperation, seq: number): string {
  const method = row.method.toLowerCase();
  const params = ((op as unknown as Record<string, unknown>).parameters ?? []) as Record<
    string,
    unknown
  >[];
  const pathParams = params.filter((p) => p.in === "path");
  // The spec's path is `/content/{typeKey}`; Bruno's is `/content/:typeKey`,
  // with the value supplied in a `params:path` block.
  const url = `{{baseUrl}}${row.path.replace(/\{([^}]+)\}/g, ":$1")}`;
  const auth = authHeaderFor(row.auth);
  const summary = oneLine(String(op.summary ?? row.id));

  const lines: string[] = [
    "meta {",
    `  name: ${summary}`,
    "  type: http",
    `  seq: ${seq}`,
    "}",
    "",
    `${method} {`,
    `  url: ${url}`,
    `  body: ${BODY_METHODS.has(row.method) ? "json" : "none"}`,
    "  auth: none",
    "}",
  ];

  if (pathParams.length > 0) {
    lines.push("", "params:path {");
    for (const p of [...pathParams].sort((a, b) => String(a.name).localeCompare(String(b.name)))) {
      lines.push(`  ${String(p.name)}: ${exampleFor(p)}`);
    }
    lines.push("}");
  }

  if (auth) {
    lines.push("", "headers {", `  ${auth.name}: ${auth.value}`, "}");
  }

  if (BODY_METHODS.has(row.method)) {
    // An empty object rather than a generated example. A body invented from the
    // schema is a body that looks authoritative and is usually wrong — required
    // fields with plausible values that fail a cross-field rule read as a broken
    // endpoint rather than as a placeholder. The schema is one click away in the
    // docs, and the request is here to be filled in.
    lines.push("", "body:json {", "  {}", "}");
  }

  lines.push(
    "",
    "docs {",
    `  ${row.id}`,
    `  Tier: ${row.rateLimitTier || "—"} · Auth: ${row.auth}`,
    "}",
    "",
  );
  return lines.join("\n");
}

/** `bruno.json`, the collection's manifest. */
export function renderCollectionManifest(name: string): string {
  return `${JSON.stringify({ version: "1", name, type: "collection", ignore: ["node_modules", ".git"] }, null, 2)}\n`;
}

/** A folder's `folder.bru`, so Bruno shows the areas in a stable order. */
export function renderFolderMeta(area: string, seq: number): string {
  return `meta {\n  name: ${area}\n  seq: ${seq}\n}\n`;
}

/**
 * The environment (#25 AC2): the base URL and one variable per actor kind,
 * **placeholders only**.
 *
 * `http://localhost:4000` is the only host named anywhere in the tree. A
 * production host in a committed collection tells a reader where to point the
 * requests, and the requests are the whole API.
 */
export function renderEnvironment(): string {
  return [
    "vars {",
    "  baseUrl: http://localhost:4000",
    "  userToken: paste-a-customer-access-token-here",
    "  adminToken: paste-an-operator-access-token-here",
    "  webhookSignature: paste-a-provider-signature-here",
    "}",
    "",
  ].join("\n");
}

/**
 * The whole tree, as `relative path → contents`.
 *
 * Pure, and sorted at every level, so two generations on one tree are
 * byte-identical (#25 AC8) and a diff is the change rather than a reordering.
 */
export function renderCollection(rows: EndpointRow[], spec: OpenApiSpec): Map<string, string> {
  const files = new Map<string, string>();
  files.set("bruno.json", renderCollectionManifest("Quarkino Core API"));
  files.set("environments/local.bru", renderEnvironment());
  files.set("README.md", renderReadme(rows.length));

  const byArea = new Map<string, EndpointRow[]>();
  for (const row of rows) {
    const list = byArea.get(row.area) ?? [];
    list.push(row);
    byArea.set(row.area, list);
  }

  const areas = [...byArea.keys()].sort((a, b) => a.localeCompare(b));
  areas.forEach((area, areaIndex) => {
    const dir = areaDirName(area);
    files.set(`${dir}/folder.bru`, renderFolderMeta(area, areaIndex + 1));
    const inArea = [...(byArea.get(area) ?? [])].sort((a, b) => a.id.localeCompare(b.id));
    inArea.forEach((row, index) => {
      const op = spec.paths?.[row.path]?.[row.method.toLowerCase() as "get"];
      if (!op) return;
      files.set(`${dir}/${requestFileName(row, index + 1)}`, renderRequest(row, op, index + 1));
    });
  });
  return files;
}

function renderReadme(count: number): string {
  return `# API collection

> **Generated** by \`npm run gen:collection\` from \`docs/endpoints/openapi.json\`. Do not hand-edit —
> every file is derived and an edit here is overwritten on the next run.
> \`npm run gen:collection:check\` fails when this tree is stale.

${count} requests, grouped by the endpoint manifest's own areas. Open the folder in
[Bruno](https://www.usebruno.com/) and pick the \`local\` environment.

## Nothing here is real, and nothing here may become real

Every value is a placeholder. **Do not paste a token, an address or a production host into any file in
this tree** — it is committed, and it names every endpoint the system has, so anything pasted here is
published. Put real values in Bruno's own environment settings, which are not part of this repository.

\`test/unit/collection-secrets.test.ts\` fails on anything that looks like a credential, an email
address or a non-local host, and it looks for the shapes rather than for a list of known strings.

## Filling in a request

Bodies are \`{}\` on purpose. A body invented from the schema looks authoritative and is usually
wrong — required fields carrying plausible values that fail a cross-field rule read as a broken
endpoint rather than as a placeholder. The schema for each endpoint is in the OpenAPI document.

Path parameters are named variables with example values taken from the spec; where the spec offers
none the value reads \`replace-me-<name>\`, which is a question rather than a guess.
`;
}
