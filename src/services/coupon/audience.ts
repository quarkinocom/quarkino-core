import { prisma } from "../../database/prisma.js";
import { userListContract } from "../../models/user/admin-user.schemas.js";
import { usersWhereFor } from "../../repositories/user/user.repository.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Who a promotion is for (M55 T55.4e, #555, D-3).
 *
 * "Customers in the wholesale group who bought in the last ninety days",
 * expressed once and reused — without a second saved-query mechanism, and
 * without a live promotion a departing colleague can delete.
 *
 * ## The query is DEREFERENCED at publish, never followed afterwards
 *
 * An operator authors the audience by pointing the rulebook's draft at one of
 * their own `SavedView`s. Publishing copies that view's **resolved query** onto
 * the version, and nothing reads the view again. This is M42's rule for
 * scheduled exports (`resolveExportFilters`) applied one domain over, and the
 * reason is the same: recording "saved view 7" stops explaining anything the
 * moment somebody edits view 7 — and `SavedView.owner` is `onDelete: Cascade`,
 * so a promotion holding a live reference would stop working when the colleague
 * who built it left.
 *
 * ## The vocabulary is NARROWER than the admin list's, on purpose (AC9)
 *
 * An audience names a **segment**. The admin user list can also name people —
 * `ids`, `notIds`, and a `q` that is somebody's email address — and a frozen
 * audience naming an individual would make every published version a record
 * ABOUT that customer: it would have to appear in their export, be erased with
 * them, and be classified accordingly (T55.4a AC7). That is a large obligation
 * to acquire by accident, in exchange for a feature that already exists —
 * `CUSTOMER_ALLOWLIST` names people, deliberately and visibly, and an operator
 * who wants to give one person a code gives them a code.
 *
 * So those three are REFUSED at publish rather than filtered out. A filter
 * silently dropped is a promotion offered to more people than the operator
 * chose, which looks exactly like a working coupon.
 */

/**
 * The keys an audience query may carry.
 *
 * Derived from the resource's own list vocabulary and then narrowed, rather
 * than written out fresh: a field the admin list stops exposing must stop being
 * an audience dimension too, and a hand-kept second list would not notice.
 */
export const AUDIENCE_FIELDS: readonly string[] = ["role", "status"].concat(
  // `createdFrom`/`createdTo`/`updatedFrom`/`updatedTo` — the list contract's
  // own range parameters, taken from the contract so they cannot drift.
  Object.keys(userListContract.queryProperties).filter((key) => /(From|To)$/.test(key)),
);

/** Why a query cannot be an audience, or null when it can. */
export function validateAudienceQuery(query: unknown): string | null {
  if (typeof query !== "object" || query === null || Array.isArray(query)) {
    return "an audience query must be an object.";
  }
  const allowed = new Set(AUDIENCE_FIELDS);
  for (const key of Object.keys(query)) {
    // `page`, `pageSize` and `sort` are refused with the rest rather than
    // ignored: an audience is a SET, and a page of one or an order over one is
    // a sentence with no meaning that an operator could believe had one.
    if (!allowed.has(key)) {
      return `"${key}" is not an audience dimension. Allowed: ${AUDIENCE_FIELDS.join(", ")}.`;
    }
  }
  return null;
}

/**
 * The predicate that decides membership — the premise this whole feature rests
 * on (AC4).
 *
 * **Everything is under `AND`, and that is the point.** The obvious form is
 * `{ ...contractWhere, ...listWhere, id: userId }`, and it is the shape #560
 * had to fix one level down: two spreads writing one key is not a conjunction,
 * the later one wins silently, and WHICH one wins depends on the order of two
 * lines. Losing the `id` here produces an audience that matches **everybody** —
 * a coupon that works perfectly for every customer who tries it, which is
 * indistinguishable from a correct one until somebody audits who redeemed it.
 *
 * Pure, and exported, so the premise can be asserted directly rather than
 * inferred from a membership answer that happens to be right.
 */
export function audienceWhere(query: ListQueryInput, userId: string): Prisma.UserWhereInput {
  // No calendar context, and none is needed: `dateCalendar` is not an audience
  // dimension (it does not end in `From`/`To`), so a query carrying it is
  // refused at publish and never reaches this line. A frozen audience holds
  // instants, not civil days whose boundary would move with a timezone setting.
  const { where } = userListContract.resolve(query);
  return {
    AND: [
      where,
      // The same predicate the admin list builds from `role`/`status`, through
      // the same function, so what an operator SEES in the grid and who the
      // coupon accepts cannot come apart.
      usersWhereFor({
        ...(typeof query.role === "string" ? { role: query.role as never } : {}),
        ...(typeof query.status === "string" ? { status: query.status as never } : {}),
      }),
      { id: userId },
    ],
  };
}

/**
 * Is this customer in the frozen audience? One indexed query (AC6).
 *
 * Called once per coupon evaluation from the service, never per line, and the
 * engine receives the boolean rather than the query — the clean-core rule this
 * file's neighbours all follow.
 */
export async function isInAudience(query: ListQueryInput, userId: string): Promise<boolean> {
  const found = await prisma.user.findFirst({
    where: audienceWhere(query, userId),
    select: { id: true },
  });
  return found !== null;
}

/** What a published version stores: the audience's name, and its query. */
export interface FrozenAudience {
  name: string;
  query: ListQueryInput;
}

/**
 * Read a version's frozen audience, or null when it has none.
 *
 * Shape-checked rather than cast, because the column is `Json` and a version
 * written before this task has `null` there.
 */
export function readFrozenAudience(value: unknown): FrozenAudience | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.name !== "string") return null;
  if (typeof row.query !== "object" || row.query === null) return null;
  return { name: row.name, query: row.query as ListQueryInput };
}
