import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { bustRedirects } from "../../lib/cache/redirect-cache.js";
import { hierarchyConfigFor, patternPathOf, withComposedPaths } from "./composed-address.js";
import { readContentTypeConfig } from "../../models/content/content-relations.config.js";
import { PUBLIC_VIEWER, whereFor } from "../authz/visibility.js";
import { canonicalPathOf } from "./canonical-url.js";
import { defineDecorator } from "../decoration/define.js";
import { SETTING_INVALIDATE } from "../settings/setting-invalidation.js";
import {
  DEFAULT_TERM_PATH_PATTERN,
  getTermPathPattern,
  TERM_PATH_PATTERN_KEY,
  termPathOf,
  termPathPatternProblem,
  vocabularyPattern,
} from "./term-path.js";
import { normalisePath } from "./url-path.js";

/**
 * One redirect rule for a whole path pattern (#304).
 *
 * A content type's path pattern and a vocabulary's term pattern can be changed
 * by an operator, and every old address of the type or the vocabulary moves at
 * once. One rule says it: `/old/{type:product}` → `/shop/{type:product}`, a row
 * of the redirects like any other (`matchKind: "address"`), so it is listed,
 * counted, switched off and deleted the same way.
 *
 * ## Why it finds the record and does not only move the text
 *
 * WordPress keeps old post addresses working the same way: on a 404 it looks
 * for the post by the slug the address named and sends the visitor to that
 * post's permalink of today
 * (developer.wordpress.org/reference/functions/redirect_guess_404_permalink).
 * It takes a slug that only begins alike too; a rule here takes the same slug
 * only, so an address nobody ever had stays a 404.
 * A rule that only rewrote text, the `*` pattern, could not express the most
 * common change of all, a type leaving `/{slug}` for `/shop/{slug}`: `/*` is
 * every address of the site, and each one would be sent on, `/wp-login.php`
 * among them. Finding the record costs one indexed read on an address that is
 * already a 404, and its answer is cached with the others.
 *
 * It also makes a chain of pattern changes one step: each rule of a subject
 * answers with the address its record has today, however many patterns ago the
 * visitor's link was made.
 *
 * What it cannot find is a record renamed since. The rename wrote a rule of its
 * own from the address it left, so the record's address under the pattern of
 * today is tried there, and the walk goes on from it, within its hop limit.
 */

/** Whose addresses a rule covers. */
export interface AddressSubject {
  kind: "type" | "vocabulary";
  key: string;
}

const TOKEN = /\{(type|vocabulary):([^}]+)\}/;
const tokenOf = (subject: AddressSubject) => `{${subject.kind}:${subject.key}}`;

/** Kept out of every path, so it survives `normalisePath` and marks where the slug goes. */
const SLUG_MARK = "\u0001";

/**
 * A pattern as a rule stores it: the subject's key filled in, the slug's place
 * naming the subject, and the rest as every other path is stored.
 */
export function addressText(pattern: string, subject: AddressSubject): string | null {
  const path = normalisePath(
    pattern.replaceAll("{key}", subject.key).replaceAll("{slug}", SLUG_MARK),
  );
  return path ? path.replaceAll(SLUG_MARK, tokenOf(subject)) : null;
}

/** The subject a rule's source names, or null for a source that names none. */
export function addressSubjectOf(source: string): AddressSubject | null {
  const match = TOKEN.exec(source);
  return match ? { kind: match[1] as AddressSubject["kind"], key: match[2]! } : null;
}

/** A subject as a screen shows it: the record behind the key, null when it has been deleted. */
export interface NamedAddressSubject extends AddressSubject {
  id: string | null;
  name: string | null;
}

/** Name the subjects of a page of rules, in one read for each kind. */
export async function nameAddressSubjects(
  subjects: readonly AddressSubject[],
): Promise<(subject: AddressSubject) => NamedAddressSubject> {
  const keysOf = (kind: AddressSubject["kind"]) => [
    ...new Set(subjects.filter((one) => one.kind === kind).map((one) => one.key)),
  ];
  const [types, vocabularies] = [keysOf("type"), keysOf("vocabulary")];
  const select = { id: true, key: true, name: true } as const;
  const [typeRows, vocabularyRows] = await Promise.all([
    types.length ? prisma.contentType.findMany({ where: { key: { in: types } }, select }) : [],
    vocabularies.length
      ? prisma.taxonomy.findMany({ where: { key: { in: vocabularies } }, select })
      : [],
  ]);
  const found = {
    type: new Map(typeRows.map((row) => [row.key, row])),
    vocabulary: new Map(vocabularyRows.map((row) => [row.key, row])),
  };
  return ({ kind, key }) => {
    const row = found[kind].get(key);
    return { kind, key, id: row?.id ?? null, name: row?.name ?? null };
  };
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The slug a path carries under a rule's text, or null when the path is not of that shape. */
export function slugUnder(text: string, subject: AddressSubject, path: string): string | null {
  const [first, ...rest] = text.split(tokenOf(subject)).map(escaped);
  if (rest.length === 0) return null;
  // One segment, and the same one wherever the pattern repeats it.
  const match = new RegExp(`^${first}([^/]+)${rest.join("\\1")}$`).exec(path);
  return match?.[1] ?? null;
}

const PUBLISHED = {
  status: "PUBLISHED",
  deletedAt: null,
  contentType: { isRoutable: true },
  ...whereFor(PUBLIC_VIEWER),
} as const;

const ENTRY = {
  id: true,
  slug: true,
  seo: true,
  path: true,
  contentTypeId: true,
} as const;

/** Where the subject's record with this slug lives today, or null when it has none. */
async function presentAddress(subject: AddressSubject, slug: string): Promise<string | null> {
  if (subject.kind === "type") {
    const entry = await prisma.entry.findFirst({
      where: { ...PUBLISHED, contentType: { key: subject.key, isRoutable: true }, slug },
      select: ENTRY,
      orderBy: { createdAt: "asc" },
    });
    if (!entry) return null;
    return canonicalPathOf((await withComposedPaths([entry]))[0]!);
  }
  const term = await prisma.term.findFirst({
    where: { isActive: true, slug, taxonomy: { key: subject.key, isActive: true } },
    select: { slug: true, taxonomy: { select: { key: true, pathPattern: true } } },
  });
  if (!term) return null;
  const pattern = vocabularyPattern(term.taxonomy.pathPattern, await getTermPathPattern());
  return normalisePath(termPathOf(pattern, term.taxonomy.key, term.slug));
}

/**
 * Whether something lives at this path today. The canonical lookup asks the
 * redirects before it looks for the page, so a rule left from a type that used
 * to be at `/{slug}` must not answer for a page of another type that is there.
 */
async function isLiveAddress(path: string): Promise<boolean> {
  const entries = await prisma.entry.findMany({
    where: {
      ...PUBLISHED,
      OR: [{ slug: path.split("/").pop()! }, { seo: { path: ["canonicalPath"], equals: path } }],
    },
    select: ENTRY,
    take: 100,
  });
  if ((await withComposedPaths(entries)).some((entry) => canonicalPathOf(entry) === path)) {
    return true;
  }
  const [vocabularies, instance] = await Promise.all([
    prisma.taxonomy.findMany({
      where: { isActive: true },
      select: { id: true, key: true, pathPattern: true },
    }),
    getTermPathPattern(),
  ]);
  const terms = vocabularies.flatMap(({ id, key, pathPattern }) => {
    const subject: AddressSubject = { kind: "vocabulary", key };
    const text = addressText(vocabularyPattern(pathPattern, instance), subject);
    const slug = text ? slugUnder(text, subject, path) : null;
    return slug ? [{ taxonomyId: id, slug }] : [];
  });
  if (terms.length === 0) return false;
  return (await prisma.term.findFirst({ where: { isActive: true, OR: terms } })) !== null;
}

/** An address rule as the resolver holds it. */
export interface AddressRule {
  id: string;
  source: string;
  target: string;
  statusCode: number;
}

/** The rules read per resolution at most. One is written per pattern an operator leaves. */
export const MAX_ADDRESS_RULES = 200;

export async function loadAddressRules(): Promise<AddressRule[]> {
  const rows = await prisma.redirect.findMany({
    where: { matchKind: "address", enabled: true },
    // The latest first: where two types left one shape, the last to leave is asked first.
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: { id: true, sourcePath: true, target: true, statusCode: true },
    take: MAX_ADDRESS_RULES,
  });
  return rows.map(({ sourcePath, ...row }) => ({ ...row, source: sourcePath }));
}

/** Where a path that was an address of a type or a vocabulary leads now, or null. */
export async function matchAddressRules(
  rules: readonly AddressRule[],
  path: string,
): Promise<{ id: string; target: string; statusCode: number } | null> {
  for (const rule of rules) {
    const subject = addressSubjectOf(rule.source);
    const slug = subject ? slugUnder(rule.source, subject, path) : null;
    if (!subject || !slug) continue;

    let target = await presentAddress(subject, slug);
    if (!target) {
      // Renamed since: only where the rename left a rule, so a slug nobody ever
      // had stays the 404 it is.
      const renamed = rule.target.replaceAll(tokenOf(subject), slug);
      const left = await prisma.redirect.findFirst({
        where: { sourcePath: renamed, matchKind: "exact", enabled: true },
        select: { id: true },
      });
      target = left ? renamed : null;
    }
    if (!target || target === path || (await isLiveAddress(path))) continue;
    return { id: rule.id, target, statusCode: rule.statusCode };
  }
  return null;
}

/**
 * A subject's pattern changed: its earlier rules follow it, and unless the
 * operator said no, the pattern it leaves gets a rule. In the caller's
 * transaction, so the change and its rule stand or fall together.
 *
 * `from` or `to` is null where one pattern cannot say the addresses: a type
 * whose URLs compose from its hierarchy. Nothing is written for the pattern it
 * leaves then; a rule that leads TO such a type still answers, since the record
 * is found and its composed address is the answer.
 */
export async function recordPatternChange(
  tx: Prisma.TransactionClient,
  change: {
    subject: AddressSubject;
    from: string | null;
    to: string | null;
    /** Whether the pattern left behind gets a rule: the operator's choice, on by default. */
    keepOldAddresses: boolean;
  },
): Promise<boolean> {
  const { subject } = change;
  const source = change.from === null ? null : addressText(change.from, subject);
  const target = addressText(change.to ?? "/{slug}", subject);
  if (!target || (source === target && change.to !== null)) return false;

  // Read and compared here: a key may hold `_`, which `LIKE` takes for any letter.
  const token = tokenOf(subject);
  const rules = await tx.redirect.findMany({
    where: { matchKind: "address" },
    select: { id: true, sourcePath: true },
  });
  const own = rules.filter((rule) => rule.sourcePath.includes(token));
  // The address in force needs no rule: a pattern changed back finds its own.
  const inForce = own.filter((rule) => change.to !== null && rule.sourcePath === target);
  await tx.redirect.deleteMany({ where: { id: { in: inForce.map((rule) => rule.id) } } });
  await tx.redirect.updateMany({
    where: { id: { in: own.map((rule) => rule.id) } },
    data: { target },
  });

  if (!source || !change.keepOldAddresses || !(await hasPublicRecords(tx, subject))) return true;
  const rule = {
    target,
    targetKind: "internal",
    statusCode: 301,
    matchKind: "address",
    provenance: "AUTOMATIC",
    enabled: true,
  };
  await tx.redirect.upsert({
    where: { sourcePath: source },
    create: { sourcePath: source, ...rule },
    update: rule,
  });
  return true;
}

/** A type nobody published in, or a vocabulary with no live term, has no old address to keep. */
async function hasPublicRecords(
  tx: Prisma.TransactionClient,
  subject: AddressSubject,
): Promise<boolean> {
  const found =
    subject.kind === "type"
      ? await tx.entry.findFirst({
          where: { ...PUBLISHED, contentType: { key: subject.key, isRoutable: true } },
          select: { id: true },
        })
      : await tx.term.findFirst({
          where: { isActive: true, taxonomy: { key: subject.key } },
          select: { id: true },
        });
  return found !== null;
}

/** The pattern a type's entries are addressed by, or null where their URLs compose. */
export function typePatternInForce(config: unknown): string | null {
  if (hierarchyConfigFor(config).composedUrls) return null;
  return readContentTypeConfig(config).pathPattern ?? "/{slug}";
}

/** Where an entry with this slug lives under its type's own pattern, for a rename (`entry-redirect.service.ts`). */
export async function patternedPathIn(
  tx: Prisma.TransactionClient,
  contentTypeId: string,
): Promise<(slug: string) => string | null> {
  const type = await tx.contentType.findUnique({
    where: { id: contentTypeId },
    select: { key: true, config: true },
  });
  return (slug) => (type ? patternPathOf(type, slug) : null);
}

/**
 * The instance's term pattern changed (`term_path_pattern`): every vocabulary
 * with no pattern of its own moved. A setting is saved with no question beside
 * it, so each one that has live terms gets its rule, and an operator who does
 * not want one deletes it.
 */
export async function instanceTermPatternChanged(from: string, to: string): Promise<void> {
  if (from === to) return;
  const vocabularies = await prisma.taxonomy.findMany({ select: { key: true, pathPattern: true } });
  let written = false;
  await prisma.$transaction(async (tx) => {
    for (const { key, pathPattern } of vocabularies) {
      if (vocabularyPattern(pathPattern, from) === vocabularyPattern(pathPattern, to)) continue;
      const change = {
        subject: { kind: "vocabulary" as const, key },
        from,
        to,
        keepOldAddresses: true,
      };
      if (await recordPatternChange(tx, change)) written = true;
    }
  });
  if (written) await bustRedirects();
}

/**
 * A decorator on the kernel's settled write, as the sitemap's is
 * (`sitemap/address.ts`): the pattern is a kernel setting, and what it moves is
 * content's. A value that is not a pattern reads as the default, the way the
 * addresses themselves read it.
 */
export const termAddressesFollowTheSetting = defineDecorator(SETTING_INVALIDATE, {
  key: "content.term-addresses",
  order: 90,
  decorate: (inner) => async (change) => {
    await inner(change);
    if (change.key !== TERM_PATH_PATTERN_KEY || change.level !== "instance") return;
    if (change.before === undefined) return;
    const before = change.before;
    const left =
      typeof before === "string" && termPathPatternProblem(before) === null
        ? before
        : DEFAULT_TERM_PATH_PATTERN;
    await instanceTermPatternChanged(left, await getTermPathPattern());
  },
});
