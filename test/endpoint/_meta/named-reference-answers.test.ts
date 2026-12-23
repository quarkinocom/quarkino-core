import { describe, expect, it } from "vitest";
import { readSource, sourceFiles, withoutComments } from "./org-scope-predicates.js";
import { functionBlocks } from "./function-blocks.js";
import { inLayer } from "../../helpers/source-layers.js";

/**
 * One question, one answer: what a write says when it names something the
 * system does not know (#932, #859, #824).
 *
 * The rule is `docs/api-contract-standards.md` §1, and the short form is that
 * the **status is decided by where the reference came from**, not by what kind
 * of thing it names:
 *
 * | Side          | Where the value came from                    | Answer                              |
 * | ------------- | -------------------------------------------- | ----------------------------------- |
 * | `addressed`   | a **path** parameter                          | `404` — `NotFoundError`             |
 * | `named`       | a field in the **request body**               | `422` — `ValidationError` + field   |
 * | `stored`      | the server itself — a column, a configured default | neither; it is an instance fault |
 *
 * ## Why a registry rather than seven fixes
 *
 * #932 measured one question answered four ways on one surface — 422 with the
 * field, 404 without one, 400, and a silent 201 — with **two of the answers on
 * the same endpoint**. Filing those separately means seven judgement calls
 * about status codes made by seven people, and the eighth site written a
 * different way again. So the deliverable is the rule plus something that
 * notices the eighth.
 *
 * ## What is checked
 *
 * Three derivations, no hand-written population:
 *
 *  1. **One error class per message key.** A key that says "I do not know that
 *     thing" is thrown with exactly one class across the tree. A key thrown two
 *     ways is the same question answered two ways — #932 restated in the only
 *     vocabulary a machine can check. {@link SPANS_SIDES} is the exemption, and
 *     it is not a waiver: it names each site's SIDE, and the side determines
 *     the class, so the exemption is checked harder than the rule it excuses.
 *  2. **A validator may not reach a lookup.** A function that builds field
 *     errors and can reach a `NotFoundError` is #859 exactly: `getCurrency`
 *     throws `NotFoundError`, which is right for a lookup and wrong inside
 *     `validate()`, which was raising a `ValidationError` one line above.
 *  3. **A `ValidationError` names a field.** `new ValidationError({}, …)` is a
 *     422 promising `details.fields` and delivering none — the one failure mode
 *     the envelope has, and there were two of them.
 *
 * ## Bound, stated before the numbers are read as a result
 *
 * It is textual. A refusal thrown through a helper that takes the class as a
 * parameter, or re-thrown from a `catch`, is attributed to neither side; a
 * validator reached only through a dynamic import is invisible to rule 2. Both
 * are floors, and rule 1 is the one that would notice: a side that stops being
 * visible shows up as a key with one class, not as a silent pass.
 */

const SOURCES = sourceFiles().map((file) => ({
  file,
  source: withoutComments(readSource(file)),
}));

const ERROR_CLASS =
  /new (NotFoundError|ValidationError|BadRequestError|ConflictError|GoneError|ServiceUnavailableError|MisconfigurationError)\s*\(/g;
const MESSAGE_KEY = /messageKey:\s*"([^"]+)"/;
/** A key whose own name says the thing was not recognised. */
const UNKNOWN_THING = /(not_found|unknown|no_such|does_not_exist|not_applicable)/;

/** The text between a call's parentheses, brace-balanced. */
function callText(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return "";
}

export interface RefusalSite {
  file: string;
  klass: string;
  messageKey: string;
}

/** Every refusal in `src/` whose message key says the thing was not recognised. */
function refusalSites(): RefusalSite[] {
  const out: RefusalSite[] = [];
  for (const { file, source } of SOURCES) {
    for (const m of source.matchAll(ERROR_CLASS)) {
      const args = callText(source, m.index + m[0].length - 1);
      const key = MESSAGE_KEY.exec(args)?.[1];
      if (!key || !UNKNOWN_THING.test(key)) continue;
      out.push({ file, klass: m[1]!, messageKey: key });
    }
  }
  return out;
}

type Side = "addressed" | "named" | "stored";

/** The classes each side owes, from `docs/api-contract-standards.md` §1. */
const CLASS_FOR: Record<Side, readonly string[]> = {
  addressed: ["NotFoundError"],
  named: ["ValidationError"],
  // The caller supplied nothing and can fix nothing, so it is not a client
  // error at all (#1098): 503 where the caller can route around it (a payment
  // provider — choose another method), 500 where nobody at the request can (a
  // workflow effect missing from the build). Which one is the SITE's call; a
  // 4xx is never an answer here.
  stored: ["ServiceUnavailableError", "MisconfigurationError"],
};

/**
 * Message keys that legitimately appear on more than one side of the split,
 * with the side of every file that throws them.
 *
 * 🔴 **A row here is checked harder than the rule it excuses.** It does not say
 * "two classes are fine"; it says which side each FILE is on, and the side
 * decides the class. So a row that stops being true fails — including when the
 * repair goes the wrong way and an `addressed` site starts raising a field
 * error.
 *
 * The reason so many of these exist is not sloppiness: reusing one message key
 * for one concept is correct, and a concept that is addressable by one endpoint
 * and nameable by another genuinely spans both sides. The vocabulary is shared;
 * the status is not.
 */
const SPANS_SIDES: Record<string, Record<string, { side: Side; why: string }>> = {
  "content.type_not_found": {
    "src/services/content/layout/layout-template.service.ts": {
      side: "named",
      why: "`contentTypeId` on the layout-template body — the template is what the path addresses, and the type is a word in it. Answered 400 until #932.",
    },
    "*": {
      side: "addressed",
      why: "thirteen files resolving the content type a path names, or an entry's own `contentTypeId` column. 404 on all of them.",
    },
  },
  "dashboard.unknown_widget": {
    "src/services/dashboard/layout.service.ts": {
      side: "named",
      why: "`items[].widgetKey` on `PUT /admin/dashboard/layout`. Answered 400 until #932, so the panel had nothing to mark.",
    },
    "*": {
      side: "addressed",
      why: "`GET /admin/dashboard/widgets/{key}` — the path's own subject.",
    },
  },
  "field_set.not_found": {
    "*": {
      side: "addressed",
      why: "three reads and writes addressing a field set by its own id in the path.",
    },
    "src/services/content/field-set.service.ts": {
      side: "both",
      why: "the same file holds both: the three path-addressed resolutions above (404) and `fieldSetKey` named on a content-type body (422 since #932).",
    } as never,
  },
  "geo.not_found": {
    "src/services/geo/address-division.ts": {
      side: "named",
      why: "`divisionId` on an address body, checked here for the address book. Answered 400 until #932.",
    },
    "*": { side: "addressed", why: "`/admin/divisions/{id}` — the path's own subject." },
  },
  "order_workflow.unknown_effect": {
    "src/services/order/workflow/workflow-admin.service.ts": {
      side: "named",
      why: "`effectKeys` on the workflow write — already a field error before this wave, and the model the other rows were brought to.",
    },
    "src/services/order/workflow/transition.service.ts": {
      side: "stored",
      why: "an effect key STORED on a transition row, read at run time. A 500 since #1098 — it was a 404 to a caller who named nothing, and nobody at the request can fix a build that lacks the effect.",
    },
  },
  "currency.not_found": {
    "src/services/catalog/entry-price-admin.service.ts": {
      side: "named",
      why: "`currencyCode` on the entry-price body.",
    },
    "src/services/commerce/customer-group-admin.service.ts": {
      side: "named",
      why: "`currencyCode` on the price-list body.",
    },
    "src/services/wallet/wallet.service.ts": {
      side: "named",
      why: "`currencyCode` on the wallet-create body — the site #859 filed, and the comment there records that the code said '404s an unknown currency', which was true and was the defect.",
    },
    "src/services/inventory/cost-entry.ts": {
      side: "named",
      why: "`currencyCode` beside `amountMinor` on a cost entry.",
    },
    "src/services/payments/payment-method.service.ts": {
      side: "named",
      why: "`currencyCodes` on the payment-method body (F-529).",
    },
    "src/services/wallet/wallet-top-up.service.ts": {
      side: "named",
      why: "`currencyCode` and `priceCurrencyCode` on the top-up product body (F-533).",
    },
    "*": {
      side: "addressed",
      why: "`getCurrency` and the admin resolutions behind `/admin/currencies/{code}` — an endpoint whose subject IS the currency. `currency.service.ts` states the split in its own doc block and points a body-named caller at `findCurrency` instead, which is what the four rows above use.",
    },
  },
  "upload_policy.unknown_key": {
    "src/services/media/policy-resolution.ts": {
      side: "both",
      why: "`assertUploadPolicyExists(key, field)` is the named side (422 with the field the caller typed — #824's subject, and it was already right); `loadPolicyByKey` is the addressed side, resolving the policy an upload is being accepted under.",
    } as never,
    "src/services/media/upload-grant.service.ts": {
      side: "addressed",
      why: "the policy a grant was minted against, resolved at redemption.",
    },
  },
  "payment.provider_unknown": {
    "src/services/payments/payment-method.service.ts": {
      side: "named",
      why: "`providerKey` on the payment-method body — the model #932 points at, and correct before this wave.",
    },
    "src/services/checkout/offline-payment.service.ts": {
      side: "named",
      why: "the caller named `paymentMethodKey`; the provider is that method's stored column, so the field in `details.fields` is the one they typed. Until #932 this threw a `ValidationError` with an EMPTY fields map.",
    },
    "src/services/payments/payment-return.service.ts": {
      side: "addressed",
      why: "`/checkout/return/{providerKey}` and `/payments/return/{providerKey}` — the path's own subject. Both controllers call the one function since M81 T81.8.",
    },
    "src/services/payments/payment-redirect.service.ts": {
      side: "addressed",
      why: "`/payments/redirect/{providerKey}?ref=` (#157): the provider in the path and the attempt in the query are the page's own subject.",
    },
    "src/services/membership/mandate.service.ts": {
      side: "stored",
      why: "the instance's configured provider key, resolved for a customer who named nothing. 503 since #1098; it was a 404.",
    },
    "src/services/payments/payment-provider.service.ts": {
      side: "stored",
      why: "an order's stored `paymentProviderKey`, a claim's, and the configured default. 503 since #1098; it was a 400.",
    },
  },
};

/** Functions that build field errors — the population rule 2 inspects. */
function fieldErrorValidators(): { file: string; name: string; source: string }[] {
  const out: { file: string; name: string; source: string }[] = [];
  for (const { file, source } of SOURCES) {
    if (!inLayer(file, "services")) continue;
    for (const fn of functionBlocks(source)) {
      if (!/^(validate|assert|normalize|check)/.test(fn.name)) continue;
      if (!/new ValidationError\s*\(/.test(fn.source)) continue;
      out.push({ file, name: fn.name, source: fn.source });
    }
  }
  return out;
}

const BLOCKS = new Map(
  SOURCES.map(({ file, source }) => [
    file,
    new Map(functionBlocks(source).map((fn) => [fn.name, fn.source])),
  ]),
);
const IMPORTS = new Map(
  SOURCES.map(({ file, source }) => {
    const here = file.slice(0, file.lastIndexOf("/"));
    const map = new Map<string, string>();
    for (const m of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"(\.[^"]+)"/g)) {
      const parts = `${here}/${m[2]!.replace(/\.js$/, ".ts")}`.split("/");
      const resolved: string[] = [];
      for (const part of parts) {
        if (part === ".") continue;
        else if (part === "..") resolved.pop();
        else resolved.push(part);
      }
      const target = resolved.join("/");
      if (!BLOCKS.has(target)) continue;
      for (const raw of m[1]!.split(",")) {
        const name = raw
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)
          .pop()
          ?.trim();
        if (name) map.set(name, target);
      }
    }
    return [file, map] as const;
  }),
);

/** The chain from a validator to a `NotFoundError`, or null. */
function reachesLookup(
  file: string,
  fn: string,
  depth = 0,
  seen: ReadonlySet<string> = new Set(),
): string[] | null {
  const key = `${file} → ${fn}`;
  if (depth > 3 || seen.has(key)) return null;
  const body = BLOCKS.get(file)?.get(fn);
  if (body === undefined) return null;
  if (/new NotFoundError\s*\(/.test(body)) return [fn];
  const next = new Set(seen).add(key);
  for (const m of body.matchAll(/\b(\w+)\s*\(/g)) {
    const callee = m[1]!;
    if (callee === fn) continue;
    const target = IMPORTS.get(file)?.get(callee) ?? (BLOCKS.get(file)?.has(callee) ? file : null);
    if (!target) continue;
    const chain = reachesLookup(target, callee, depth + 1, next);
    if (chain) return [fn, ...chain];
  }
  return null;
}

/**
 * Validators that may reach a lookup, with the reason.
 *
 * 🔴 The bar is not "the 404 is unreachable". It is: the lookup resolves
 * something the CALLER did not name, so there is no field to attach a message
 * to and a field error would be a lie about whose mistake it is.
 */
const VALIDATOR_MAY_LOOK_UP: Record<string, string> = {
  "src/services/order/order-desk.service.ts → assertTaxClassApplies":
    "reaches `getCurrency` through `buildPriceContext`, and only in the call graph. `compositionInputFor` passes no `currency`, so the throwing branch never runs, and the pinned-currency lookup is caught to null. A draft whose currency was since deactivated takes a free line with 201 (`order-desk-free-lines.test.ts`). #1119 took the call graph for a runtime answer and was closed on this proof.",
  "src/services/shipping/shipping-admin.service.ts → assertRateCurrencyQuotable":
    "reaches `getDefaultCurrency`, and only in the call graph: `shopDefaultCurrencyCode` catches its 404 to null, and #851 decided that a shop with no default is not checked, because there is no anchor to check against. The write answers 201 (`shipping-zones-and-rates.test.ts` S12b). #1119 took the call graph for a runtime answer and was closed on this proof.",
};

describe("one question, one answer for an unknown reference (#932)", () => {
  const sites = refusalSites();

  it("throws each 'unknown thing' message key with exactly one error class", () => {
    const byKey = new Map<string, Map<string, Set<string>>>();
    for (const site of sites) {
      const classes = byKey.get(site.messageKey) ?? new Map<string, Set<string>>();
      const files = classes.get(site.klass) ?? new Set<string>();
      files.add(site.file);
      classes.set(site.klass, files);
      byKey.set(site.messageKey, classes);
    }
    const offenders = [...byKey.entries()]
      .filter(([key, classes]) => classes.size > 1 && !(key in SPANS_SIDES))
      .map(([key, classes]) => `${key}: ${[...classes.keys()].sort().join(" + ")}`);

    expect(
      offenders.sort(),
      "one question answered two ways. Decide which side of the path/body split each site is on " +
        "(`docs/api-contract-standards.md` §1) and make the class follow — or, if the key " +
        "genuinely spans both sides, add a SPANS_SIDES row naming every file and its side.",
    ).toEqual([]);
  });

  it("every SPANS_SIDES row still spans, and every site matches its declared side", () => {
    const stale: string[] = [];
    const wrong: string[] = [];
    for (const [key, files] of Object.entries(SPANS_SIDES)) {
      const here = sites.filter((s) => s.messageKey === key);
      if (here.length === 0) {
        stale.push(`${key}: no refusal in the tree uses this key any more`);
        continue;
      }
      if (new Set(here.map((s) => s.klass)).size === 1) {
        stale.push(`${key}: now has one class — delete the row, the rule covers it`);
        continue;
      }
      for (const site of here) {
        const declared = files[site.file] ?? files["*"];
        if (!declared) {
          wrong.push(`${key} in ${site.file}: no side declared`);
          continue;
        }
        const side = declared.side as Side | "both";
        if (side === "both") continue;
        const owed = CLASS_FOR[side];
        if (!owed.includes(site.klass)) {
          wrong.push(
            `${key} in ${site.file}: declared ${side}, owes ${owed.join(" or ")}, throws ${site.klass}`,
          );
        }
      }
    }
    expect(stale, "a SPANS_SIDES row that no longer describes the tree").toEqual([]);
    expect(wrong, "a site whose class does not match the side it is declared on").toEqual([]);
  });

  it("no validator resolves a reference through a lookup that throws 404 (#859)", () => {
    const offenders = fieldErrorValidators()
      .map((fn) => ({ key: `${fn.file} → ${fn.name}`, chain: reachesLookup(fn.file, fn.name) }))
      .filter((row) => row.chain !== null)
      .filter((row) => !(row.key in VALIDATOR_MAY_LOOK_UP))
      .map((row) => `${row.key}: ${row.chain!.join(" → ")}`);

    expect(
      offenders.sort(),
      "a function that builds field errors can reach a `NotFoundError`, so the status of one of " +
        "its refusals is decided by a lookup helper rather than by the validator. Use the " +
        "`find*` form that returns null and raise a `ValidationError` naming the field (#859).",
    ).toEqual([]);
  });

  it("every VALIDATOR_MAY_LOOK_UP row still reaches one", () => {
    const stale = Object.keys(VALIDATOR_MAY_LOOK_UP).filter((key) => {
      const [file, name] = key.split(" → ") as [string, string];
      return reachesLookup(file, name) === null;
    });
    expect(
      stale,
      "an exemption for a validator that no longer reaches a lookup. Delete it.",
    ).toEqual([]);
  });

  it("no ValidationError promises a field and carries none", () => {
    const offenders: string[] = [];
    for (const { file, source } of SOURCES) {
      for (const m of source.matchAll(/new ValidationError\s*\(\s*\{\s*\}/g)) {
        offenders.push(`${file}:${source.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(
      offenders,
      "a 422 whose `details.fields` is empty. `VALIDATION_FAILED` is the status a panel draws " +
        "inline errors from; one with no field is the envelope's own failure mode. Name the " +
        "field the caller typed, even when the missing thing is configuration.",
    ).toEqual([]);
  });

  /**
   * The four surfaces that define FIELDS, and the modules that refuse a
   * per-type config on each (#833).
   *
   * 🔴 Listed rather than derived, and the list is the point. Wave 6 refused to
   * fix this piecemeal — "#833 moves them all together or not at all" — because
   * three surfaces answering one way and the fourth another is the defect, not
   * a smaller version of it. A derivation over "files that validate configs"
   * would have to decide what counts, and the answer would drift; four named
   * files cannot.
   *
   * The setting surface is here as the model: `validateValue` already raised a
   * `ValidationError` naming `value` before this task, which is why there are
   * three repairs and four rows.
   */
  const CONFIG_VALIDATORS = [
    "src/services/content/config-validation.ts",
    "src/services/user/profile-fields/config-validation.ts",
    "src/services/form/form-admin.service.ts",
    "src/services/settings/settings.service.ts",
    // The content TYPE config, which #833 left behind and #1099 brought over.
    // Two files because the refusal is in two halves: the SHAPE of the config
    // is normalised in the model, and whether its keys name rows that exist is
    // checked by the admin service that has the database.
    //
    // 🔴 AC4 asked whether the rule covers a fifth surface WITHOUT a new
    // exemption, and the answer was read before the repair, not after: it does
    // not cover it and it cannot, because it is a hand-maintained list —
    // deliberately, for the reason written above. So the finding is that a
    // fifth surface owes a ROW here, and a row is not an exemption: an
    // exemption would have excused the old shape, and this obliges the new one.
    //
    // The list being per-FILE and not per-refusal is what made it worth
    // keeping. `content-type-admin.service.ts` held one more pointer-less 400
    // that has nothing to do with `config` — an unknown `fieldId` on attach —
    // and a rule keyed on the refusal would have left it. It is the same defect
    // and it moved with the rest.
    "src/models/content/content-relations.config.ts",
    "src/services/content/content-type-admin.service.ts",
  ];

  it("no field-config validator refuses with a bare 400 (#833)", () => {
    const offenders = CONFIG_VALIDATORS.filter((file) =>
      /new BadRequestError\s*\(/.test(SOURCES.find((row) => row.file === file)?.source ?? ""),
    );
    expect(
      offenders,
      "a per-type config rejection raised as `BadRequestError` carries a message and no " +
        "`details.fields`, so the panel renders it as an unattached banner: the operator is told " +
        "something about the form without being told where. Raise a `ValidationError` naming the " +
        "path it failed at — `config.options`, `config.subFields[1].key` (#833).",
    ).toEqual([]);
  });

  it("every named config validator is a file that exists", () => {
    // The ratchet above passes trivially for a path that has moved, and a
    // renamed module is exactly when somebody reintroduces the old shape.
    const missing = CONFIG_VALIDATORS.filter((file) => !SOURCES.some((row) => row.file === file));
    expect(missing, "a config validator this rule names no longer exists at that path").toEqual([]);
  });

  it("is looking at populations that exist", () => {
    // Floors, not equalities: a new refusal should fail the rules above by
    // name, not this one by a number. Zero is what these guard — a regex that
    // stops matching empties every assertion above and leaves them green.
    expect(new Set(sites.map((s) => s.messageKey)).size).toBeGreaterThanOrEqual(150);
    expect(fieldErrorValidators().length).toBeGreaterThanOrEqual(40);
    expect(Object.keys(SPANS_SIDES).length).toBeGreaterThanOrEqual(5);
  });
});
