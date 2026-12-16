import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Exemption, Term } from "./lib.js";

/**
 * What this core must never carry (M69): a client's identity, the company's
 * internal hosts, the owner's name, an AI tool's attribution.
 *
 * The core was first built as one client's backend, and by 2026-09-28 it still
 * spoke as that client in 131 tracked files. Each client belongs in a repository
 * of its own, and the core is the product every one of them is built from — so a
 * name here is a leak in one direction and a lock in the other.
 *
 * **The terms are split by what they would reveal.** A list of the names to
 * avoid is itself a list of the names, so the terms that name a client, a
 * person, an address, a host or the company live in `private-terms.ts`, which
 * stays in the private repository. This file holds the mechanism and the terms
 * that identify nobody in particular: other people's trademarks and a product
 * attribute. See `loadPrivateTerms` for how the private ones
 * arrive, and what the check does without them.
 *
 * Every term is matched case-insensitively against each line after NFC
 * normalisation. Each carries a `sample` — a string the term must match — so the
 * tests exercise every term without writing the private ones down.
 *
 * Deliberately NOT here, because each is an ordinary word the product will use
 * for real content: a country's name (it has VAT fixtures), `luxury`,
 * `concierge`, `immigration`, and the Persian word for migration; and not the
 * bare name of a crawler's user agent, which is product data for bot detection.
 */
export const PUBLIC_DENYLIST: readonly Term[] = [
  {
    id: "demo-attribute",
    pattern: /bag[-_ ]?type/i,
    reason:
      "a product attribute of the first client's catalogue, which the public catalogue filtered and counted by name until #1286. The catalogue now reads the product type's own fields, so the name has no reader left in the core",
    sample: "bagType",
    history: ["bag_type", "Bag type"],
  },
  {
    id: "third-party-trademark",
    pattern:
      /(?<![\p{L}\p{N}])(?:versace|medusa emblem|hermès|birkin|chanel|louis vuitton|gucci|prada|dior)(?![\p{L}\p{N}])/iu,
    reason:
      "real fashion houses and their products, which the first client's demo catalogue and fixtures used (#121 found one, M69 the rest). A white-label core ships none: its fictional houses are `Quarkino Demo` and `Example Works`. Only the houses and their products, never the bare names of unrelated open-source projects that share a word with one",
    sample: "Herm\u00e8s",
    history: ["Versace", "Medusa emblem", "Birkin 30"],
  },
];

/** Where the private terms live when this checkout has them. */
export const PRIVATE_TERMS_FILE = join(dirname(fileURLToPath(import.meta.url)), "private-terms.ts");
export const PRIVATE_TERMS_ENV = "NEUTRALITY_PRIVATE_TERMS";

export type PrivateSource = "file" | "env" | "none";

interface EnvTerm {
  id: string;
  pattern: string;
  flags?: string;
  reason: string;
  sample: string;
  history?: string[];
}

/**
 * The private terms, from the first place that has them: the file, then the
 * environment variable (base64 of a JSON array of `{ id, pattern, flags,
 * reason, sample, history? }`), else none. Missing is not a failure: the check
 * runs the public terms and says the others were not loaded. A variable that is
 * set but unreadable IS a failure, because a secret that silently stops
 * applying is how a guard goes green for the wrong reason.
 */
export async function loadPrivateTerms(
  file: string = PRIVATE_TERMS_FILE,
  env: Record<string, string | undefined> = process.env,
): Promise<{ terms: readonly Term[]; source: PrivateSource }> {
  if (existsSync(file)) {
    const loaded = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
      PRIVATE_DENYLIST: readonly Term[];
    };
    return { terms: loaded.PRIVATE_DENYLIST, source: "file" };
  }
  const encoded = env[PRIVATE_TERMS_ENV];
  if (encoded) {
    const parsed = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as EnvTerm[];
    const terms = parsed.map((entry): Term => ({
      id: entry.id,
      pattern: new RegExp(entry.pattern, entry.flags ?? "i"),
      reason: entry.reason,
      sample: entry.sample,
      ...(entry.history ? { history: entry.history } : {}),
    }));
    return { terms, source: "env" };
  }
  return { terms: [], source: "none" };
}

const privateTerms = await loadPrivateTerms();

/** Where this run's private terms came from; `none` means only the public ones are enforced. */
export const PRIVATE_SOURCE: PrivateSource = privateTerms.source;

/** Every term this run enforces. */
export const DENYLIST: readonly Term[] = [...PUBLIC_DENYLIST, ...privateTerms.terms];

const EXCLUDED = "excluded from the public tree";
const COMPANY_HOST =
  "names the company's source or registry host, which the CI that still runs on it needs; replaced at the export step";

/**
 * What the guard does not read, and why. A path ending in `/` exempts everything
 * under it; any other entry exempts that one file. Pinned by a test, so that an
 * exemption cannot be added without somebody reading why.
 *
 * The two historical folders are D69.2 of `docs/milestones/M69-clean-slate.md`.
 * The knowledge files below are listed one by one, not as a folder: each is a
 * client-specific or third-party document that the public tree leaves out, and
 * a new file in that folder is scanned like any other.
 */
export const EXEMPTIONS: readonly Exemption[] = [
  {
    path: "docs/milestones/",
    reason: "historical records: rewriting them changes nothing a reader acts on (OD1)",
  },
  {
    path: "docs/mr/",
    reason: "historical records: each describes a merged change as it was (OD1)",
  },
  { path: "tools/project-mcp/knowledge/01-overview.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/03-milestones-done.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/04-decisions.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/05-deployment.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/07-frontend-audit.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/08-requirements-and-decisions.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/10-content-platform-patterns.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/12-brand-voice-and-copy.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/13-content-catalog.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/14-commerce-rules.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/15-legal-compliance.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/16-legacy-cms-db-study.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/17-build-roadmap-and-commerce.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/18-quark-api-surface.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/19-quark-gap-analysis.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/99-notes.md", reason: EXCLUDED },
  { path: "tools/project-mcp/knowledge/quark-api-surface.json", reason: EXCLUDED },
  { path: ".gitlab-ci.yml", reason: COMPANY_HOST },
  { path: "deploy/dokploy/.env.example", reason: COMPANY_HOST },
  { path: "deploy/dokploy/README.md", reason: COMPANY_HOST },
  { path: "docs/endpoints/openapi.json", reason: COMPANY_HOST },
  { path: "scripts/gitlab/gl.mjs", reason: COMPANY_HOST },
  { path: "src/plugins/swagger.plugin.ts", reason: COMPANY_HOST },
  {
    path: "scripts/neutrality/policy.ts",
    reason: "the denylist: it names third-party trademarks on purpose",
  },
  { path: "scripts/neutrality/private-terms.ts", reason: "the private denylist" },
];

/**
 * An image, by its extension. SVG is text and the denylist reads it too; it is
 * here because a logo drawn in paths names nobody in words.
 */
export const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|ico|heic|svg)$/i;

/**
 * Where a tracked image may live (#1275). The denylist reads text, and a
 * picture is the one form of client identity it cannot: the first client's
 * full logo shipped in `src/assets/` and was attached to every email every
 * instance sent, with this check green. The core needs no image of its own —
 * the seed generates its placeholders, and an instance uploads its logo — so
 * an image anywhere else is refused outright.
 */
export const IMAGE_HOMES: readonly Exemption[] = [
  {
    path: "test/fixtures/",
    reason: "synthetic images the media pipeline is tested against: shapes and colours, no mark",
  },
];
