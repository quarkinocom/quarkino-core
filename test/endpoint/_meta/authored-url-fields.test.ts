import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";
import {
  PROJECT_ENTRIES_FILE,
  projectGuardEntries,
  type AuthoredUrlRow,
} from "../../helpers/project-entries.js";

/**
 * Every value an author can type that a browser might follow, and what checks it (#939).
 *
 * ## The sentence this file exists for
 *
 * > `javascript:` is never a link, and the place that decides so must be ONE
 * > place, because the fourth copy of the decision is the one that forgets a
 * > tab inside the scheme.
 *
 * #939 reported a menu item's `href`, which had **no check at all** and was
 * served verbatim by the public, unauthenticated menu read. The repair is not a
 * predicate for menus; it is routing the menu at `seo/redirect-target.ts`,
 * which already answers this question for redirects and short links against an
 * evasion corpus written before the code
 * (`test/fixtures/open-redirect-corpus.ts`).
 *
 * ## What the rows record
 *
 * The population is DERIVED, from two sources that between them cover both
 * shapes an authored URL can take in this system:
 *
 *   1. **Columns** — every `String` column in `prisma/schema/` whose name
 *      reads as a location (`href`, `url`, `*Url`, `target`, `website`, …).
 *   2. **Field types** — every entry in the field-type registry whose
 *      `valueSchema` declares `format: "uri"`, because a content, profile,
 *      setting or form field of that type stores a URL inside JSON where no
 *      column name can see it.
 *
 * Each needs a row saying which of four things is true of it. A new one with no
 * row fails; a row whose subject is gone fails. Both directions, because a
 * registry that only grows is a list.
 *
 * ## What this cannot see
 *
 * A URL stored in a column whose name does not read as one — a `config` bag, a
 * `data` blob, a `metadata` field. That bound is real and is why `custom`
 * exists as a verdict: the UGC body is exactly that case, and it is enrolled by
 * hand because nothing derives it.
 */

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

/**
 * How a subject is protected.
 *
 * - `navigable` — goes through `navigableTarget`/`validateRedirectTarget`, the
 *   shared validator. The only verdict that means "the corpus covers it".
 * - `sanitised` — passes through an HTML sanitiser with a scheme allow-list.
 * - `not-authored` — the value is not client-supplied on any path.
 * - `no-navigation` — it is client-supplied and nothing ever renders it as a
 *   location.
 */
type Row = AuthoredUrlRow;

const CORE_SUBJECTS: Record<string, Row> = {
  "HelpdeskChatSession.pageUrl": {
    trust: "not-authored",
    reason:
      "#183 D1 adds the column and nothing writes it yet. The widget lane that records where a " +
      "chat started writes it from the visitor's page, so that lane changes this row: the origin " +
      "and path through `normaliseBrowserUrl`, the query stripped, before an operator's panel " +
      "renders it as a link.",
  },
  "PaymentTransaction.returnUrl": {
    trust: "navigable",
    reason:
      "#281 — the page a client names for the payer's return after a gateway, and the address " +
      "of the 303 that ends the return. `allowedReturnUrl`: `navigableLink(url, hosts)`, then " +
      "the exact origin against the record's organisation's storefront and " +
      "`storefront_return_origins`. Checked at the start and again on the return, so an origin " +
      "delisted in between is not gone to; `test/endpoint/payments/return-url.test.ts`.",
  },
  "StorageMigration.target": {
    trust: "not-authored",
    reason:
      "#158 C — a storage location's NAME (`[a-z][a-z0-9_]{0,30}`), not a URL: the schema's " +
      "pattern refuses anything else, and it reaches a client as a label.",
  },
  "StorageLocation.publicBaseUrl": {
    trust: "navigable",
    reason:
      "#158 — the prefix public files are read from, which reaches a browser as every public " +
      "file's URL. `normaliseBrowserUrl`: http or https, no credentials, query or fragment, not " +
      "link-local, and then `navigableLink(url, null)`, the rules under `navigableTarget`. Written only by `storage:configure`.",
  },
  "StorageLocation.uploadUrl": {
    trust: "navigable",
    reason: "#158 — where a browser posts a direct upload; the same `normaliseBrowserUrl`.",
  },
  "MenuItem.href": {
    trust: "navigable",
    reason:
      "🔴 #939 — the defect. `assertLinkShape` asked whether an href was PRESENT and never what " +
      "it was, so `javascript:alert(document.cookie)` was stored and served verbatim on the " +
      "public menu. Now `navigableTarget(href, null)`: every rule the redirect validator applies " +
      "except the host allow-list, which a navigation link deliberately does not have. The link " +
      "TYPE then decides which verdict is acceptable.",
  },
  "MenuItem.target": {
    trust: "no-navigation",
    reason:
      "an anchor's `target` attribute (`_blank`), not a location. It is bounded at 20 characters " +
      "by the write schema and nothing resolves it.",
  },
  "Redirect.target": {
    trust: "navigable",
    reason:
      "`validateRedirectTarget` with the allow-list — this one DOES send a visitor away from our " +
      "own URL, so an unconstrained one is an open redirector (M47 T47.1b).",
  },
  "ShortLink.targetUrl": {
    trust: "navigable",
    reason: "the same validator and the same allow-list, for the same reason (T47.2a).",
  },
  "Shipment.trackingUrl": {
    trust: "not-authored",
    reason:
      "written from a carrier provider's response, never from a request body — the manual " +
      "provider sets it to `null`. It reaches a client only inside the privacy export, as data, " +
      "not as an anchor. An admin path that let an operator type one would need a row change.",
  },
  "Shipment.labelUrl": {
    trust: "not-authored",
    reason: "the same: a provider-issued label address, and it is not in any response schema.",
  },
  "LinkCheckResult.url": {
    trust: "not-authored",
    reason:
      "a URL the link checker FOUND while crawling authored content. It is an observation about " +
      "a link, reported in an admin report; the authored value it came from is checked where it " +
      "was authored.",
  },
  "WebhookSubscription.url": {
    trust: "no-navigation",
    reason:
      "where the SERVER posts an event (#1246), not a link a browser follows. The write path " +
      "parses it and refuses anything but `https:` and a private, loopback or local host (W7), " +
      "so `javascript:` is never stored; each send goes through `safeFetch`, which judges the " +
      "resolved address on the socket. The admin answer carries it as data.",
  },
  "fieldType:url": {
    trust: "navigable",
    reason:
      "the `url` field type, which stores an author's link inside a content, profile, setting or " +
      "form value. Its local `new URL()` + protocol check was right about `javascript:` and had " +
      "none of the three rules the shared validator adds — control characters, userinfo, length. " +
      'Routed there in wave 7; `kind === "external"`, since a field\'s URL is an address.',
  },
  "custom:UgcPost.bodyHtml": {
    trust: "sanitised",
    reason:
      "a visitor's post body, rendered through `sanitize-html` with " +
      "`allowedSchemes: [http, https, mailto]` and a hard tag allow-list (`ugc-render.ts`, D8). " +
      "A sanitiser rather than the validator, because the subject is a DOCUMENT containing links " +
      "rather than a link — enrolled by hand, since no column name derives it.",
  },
};

/**
 * A project's rows, from its own file (#1461): a project that stores a URL
 * cannot add a row above, a core file, so it declares the column and what
 * validates it under `authoredUrls` in `test/projects/guard-entries.ts`. The
 * core has no such file, and this is the list above.
 */
const PROJECT = await projectGuardEntries();
const SUBJECTS: Record<string, Row> = { ...CORE_SUBJECTS, ...PROJECT.authoredUrls };

/** A column name that reads as a location. */
const URLISH = /^(href|url|.*Url|website|homepage|link|target|callbackUri|redirectUri)$/;

function columnSubjects(): string[] {
  const schema = readSchemaSources();
  const found: string[] = [];
  let model: string | null = null;
  for (const line of schema.split("\n")) {
    const start = /^model\s+(\w+)\s*\{/.exec(line);
    if (start) {
      model = start[1]!;
      continue;
    }
    if (line.trim() === "}") {
      model = null;
      continue;
    }
    if (!model) continue;
    const field = /^\s+(\w+)\s+String\??(\s|$)/.exec(line);
    if (field && URLISH.test(field[1]!)) found.push(`${model}.${field[1]!}`);
  }
  return found;
}

function fieldTypeSubjects(): string[] {
  const dir = `${REPO}/src/services/fields/types`;
  const files = execFileSync("git", ["ls-files", "src/services/fields/types"], {
    encoding: "utf8",
    cwd: REPO,
  })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const found: string[] = [];
  for (const file of files) {
    const source = readFileSync(`${REPO}/${file}`, "utf8");
    // A definition block that declares a URI value schema. `key:` is the field
    // type's own name and sits above `valueSchema` in every definition.
    for (const block of source.split("defineFieldType(")) {
      if (!/format:\s*"uri"/.test(block)) continue;
      const key = /key:\s*"([a-z_]+)"/.exec(block);
      if (key) found.push(`fieldType:${key[1]!}`);
    }
  }
  void dir;
  return found;
}

describe("every authored URL is checked by one validator (#939)", () => {
  const derived = [...columnSubjects(), ...fieldTypeSubjects()];

  it("finds the subjects at all — the derivation itself must not rot", () => {
    // Seven columns and one field type on 2026-09-18. The floor is what stops
    // a broken matcher reporting an empty population and passing.
    expect(derived.length).toBeGreaterThanOrEqual(8);
    expect(derived).toContain("MenuItem.href");
    expect(derived).toContain("Redirect.target");
    expect(derived).toContain("fieldType:url");
  });

  it("no authored URL reaches a client without a row saying what checks it", () => {
    const missing = derived.filter((s) => !(s in SUBJECTS));
    expect(
      missing,
      missing.length === 0
        ? ""
        : "These store or serve something a browser might follow and have no row. Add one saying " +
            "which validator covers it — a project's goes under `authoredUrls` in " +
            `${PROJECT_ENTRIES_FILE}, the core's in SUBJECTS — and if the answer is none, that ` +
            "is #939 again:\n  " +
            missing.join("\n  "),
    ).toEqual([]);
  });

  it("no row describes a subject that is gone", () => {
    const stale = Object.keys(SUBJECTS)
      .filter((k) => !k.startsWith("custom:"))
      .filter((k) => !derived.includes(k));
    expect(
      stale,
      "These rows name a column or field type that no longer exists. Delete the row — a registry " +
        "that only grows is a list:\n  " +
        stale.join("\n  "),
    ).toEqual([]);
  });

  it("a project's rows name its own columns, with a verdict and a reason", () => {
    const project = PROJECT.authoredUrls ?? {};
    const verdicts: readonly string[] = ["navigable", "sanitised", "not-authored", "no-navigation"];
    const core = Object.keys(project).filter((k) => k in CORE_SUBJECTS);
    expect(
      core,
      `${PROJECT_ENTRIES_FILE} decides for the core's own subject; that row is the core's:\n  ` +
        core.join("\n  "),
    ).toEqual([]);
    const badVerdict = Object.entries(project)
      .filter(([, row]) => !verdicts.includes(row.trust))
      .map(([key]) => key);
    expect(badVerdict, "a project row whose `trust` is not one of the four verdicts").toEqual([]);
  });

  it("every row gives a reason somebody can disagree with", () => {
    const thin = Object.entries(SUBJECTS)
      .filter(([, row]) => row.reason.trim().length < 40)
      .map(([key]) => key);
    expect(thin, `these rows have no usable reason:\n  ${thin.join("\n  ")}`).toEqual([]);
  });

  it("🔒 the two surfaces that send somebody away from our own URL carry the allow-list", () => {
    // The distinction the whole design rests on, asserted rather than left in
    // prose: a redirect and a short link are open-redirector surfaces and must
    // pass the allow-list; a menu item and a field are visible anchors and
    // must not. Getting this backwards in either direction is a defect —
    // allow-listing a menu breaks linking out, and NOT allow-listing a
    // redirect is the bug M47 exists for.
    const redirectService = readFileSync(`${REPO}/src/services/seo/redirect.service.ts`, "utf8");
    const shortLink = readFileSync(`${REPO}/src/services/seo/short-link.service.ts`, "utf8");
    for (const [name, source] of [
      ["redirect.service.ts", redirectService],
      ["short-link.service.ts", shortLink],
    ] as const) {
      expect
        .soft(source, `${name} must call the allow-listed validator`)
        .toMatch(/validateRedirectTarget\s*\(/);
      expect
        .soft(source, `${name} must not bypass the allow-list`)
        .not.toMatch(/navigableTarget\s*\([^)]*null/);
    }
  });
});
