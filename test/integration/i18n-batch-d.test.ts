import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * M27 T27.9 — batch D (the remaining domains) + the GLOBAL "nothing hardcoded"
 * guard. Every user-facing `throw` in the app is now an {@link AppError}
 * subclass carrying a `messageKey`; the error handler localizes it. This test is
 * the milestone-level guarantee that no localized error message is hardcoded.
 */

/** Every AppError subclass — the user-facing, localizable error types. */
const APP_ERROR_SUBCLASSES = [
  "TooManyOtpRequestsError",
  "InvalidOtpError",
  "OtpLockedError",
  "UnauthorizedError",
  "BadRequestError",
  "ForbiddenError",
  "StepUpRequiredError",
  "NotFoundError",
  "InsufficientStockError",
  "ConflictError",
  "GoneError",
  "UnsupportedMediaError",
  "MediaTooLargeError",
  "ValidationError",
];

/**
 * ALLOW-LIST — plain `Error` (never an AppError subclass) thrown with an English
 * literal. These are internal invariants / 500-level failures that never reach a
 * user as a localized API message, so they legitimately stay English:
 *   - repositories/{case,order}: unique-id allocation exhaustion + numbering
 *     invariants (retried/500, not user-facing).
 *   - repositories/content/entry-block: `reorderBlocks` programmer invariant.
 *   - lib/stripe: missing config + webhook signature verification internals.
 *   - lib/crypto/secret-box: ENCRYPTION_KEY missing / malformed ciphertext.
 * The guard below only flags AppError subclasses, so these pass by construction.
 */

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

/**
 * The balanced `(...)` argument text of every AppError-subclass CONSTRUCTION in
 * `src` — `throw new X(...)`, `const e = new X(...)`, `return new X(...)`, all of
 * it. Keying an error at the construction site (not just the throw) closes the
 * assign-then-throw gap (T27.12): a `const invalid = new X("literal")` reused by
 * several throws must be caught too.
 */
function appErrorThrowArgs(src: string): string[] {
  const re = new RegExp(`new (?:${APP_ERROR_SUBCLASSES.join("|")})\\(`, "g");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 0;
    const start = m.index + m[0].length - 1;
    let j = start;
    for (; j < src.length; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")" && --depth === 0) break;
    }
    out.push(src.slice(start + 1, j));
  }
  return out;
}

/**
 * A hardcoded message is a POSITIONAL string first argument — a static literal
 * (`throw new X("message")` / `'message'`) OR a backtick template
 * (`throw new X(\`… ${expr} …\`)`, the dynamic/interpolated form migrated in
 * T27.9b). A localized throw instead passes an init object
 * (`throw new X({ messageKey, params })`) or a fields object
 * (`ValidationError({…}, …)`) — those begin with `{`. String literals nested
 * inside `params: {…}` values (join separators, pluralization nouns) are code,
 * not messages, so we look only at how the argument list STARTS.
 */
function hasStaticMessageLiteral(args: string): boolean {
  const first = args.trimStart();
  return first.startsWith('"') || first.startsWith("'") || first.startsWith("`");
}

describe("M27 T27.9 — GLOBAL guard: no localized error message is hardcoded", () => {
  it("no AppError subclass is constructed with a static or template string literal anywhere in src/", () => {
    const offenders: string[] = [];
    for (const file of tsFiles("src")) {
      for (const args of appErrorThrowArgs(readFileSync(file, "utf8"))) {
        if (hasStaticMessageLiteral(args))
          offenders.push(`${file} :: ${args.replace(/\s+/g, " ").slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no ValidationError is thrown with a literal string message (2nd arg)", () => {
    const stringMessage = /ValidationError\([^,)]+,\s*"/;
    const offenders: string[] = [];
    for (const file of tsFiles("src")) {
      if (stringMessage.test(readFileSync(file, "utf8"))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

describe("M27 T27.9 — batch D domains localize (fa/en catalog + params)", () => {
  const cases: Array<[string, string, string, Record<string, string | number>?]> = [
    ["case.case_not_found", "Case not found.", "پرونده پیدا نشد."],
    ["spec.spec_form_not_found", "Spec form not found.", "فرم مشخصات پیدا نشد."],
    ["ugc.post_not_found", "Post not found.", "پست پیدا نشد."],
    ["media.media_not_found", "Media not found.", "رسانه پیدا نشد."],
    ["menu.menu_not_found", "Menu not found.", "منو پیدا نشد."],
    ["form.form_not_found", "Form not found.", "فرم پیدا نشد."],
    ["settings.setting_not_found", "Setting not found.", "تنظیم پیدا نشد."],
    [
      "notification.notification_channel_not_found",
      "Notification channel not found.",
      "کانال اعلان پیدا نشد.",
    ],
    ["config.config_must_be_an_object", "config must be an object.", "`config` باید یک شیء باشد."],
    ["reference.country_not_found", "Country not found.", "کشور پیدا نشد."],
    [
      "auth.administrator_access_required",
      "Administrator access required.",
      "دسترسی مدیر لازم است.",
    ],
  ];

  it.each(cases)("%s resolves en + fa", (key, en, fa) => {
    expect(resolveMessage(key, "en")).toBe(en);
    expect(resolveMessage(key, "fa")).toBe(fa);
  });

  it("a param'd batch-D key interpolates in both locales", () => {
    expect(resolveMessage("ugc.rating_out_of_range", "en", { params: { max: 5 } })).toBe(
      "Rating must be an integer from 1 to 5.",
    );
    expect(resolveMessage("ugc.rating_out_of_range", "fa", { params: { max: 5 } })).toBe(
      "امتیاز باید یک عدد صحیح از ۱ تا 5 باشد.",
    );
  });
});
