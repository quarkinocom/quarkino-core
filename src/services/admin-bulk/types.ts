import type { Viewer } from "../authz/visibility.js";
import type { Capability, CapabilitySet } from "../authz/capabilities.js";

/**
 * Bulk actions (M21 T21.5). A bulk action batches an existing single-record
 * mutation across many ids with per-record failure isolation. Each action is
 * self-registering (a co-located `*.bulk.ts`), capability-gated, and delegates
 * to the real single-record service — no business logic is duplicated here.
 */

export interface BulkActionContext {
  /** The acting admin's id — for self-guards and audit in the delegate service. */
  actorId: string;
  /**
   * The acting organisation (M33 T33.5b). AC2 names bulk actions alongside
   * list and count for a reason: a bulk delete that takes ids from a narrowed
   * list and then acts WITHOUT narrowing is the same leak with a write on the
   * end — the caller supplies the ids, so nothing else stops one from another
   * organisation being submitted directly.
   */
  organizationId: string;
  /**
   * The actor's record visibility (#1010).
   *
   * The runner already holds it — `assertSelectionVisible` above the loop reads
   * the same value — so an action that resolves a row by id can narrow on both
   * axes instead of one. A viewer is per-ROW: the runner cannot answer it in
   * advance, and every row-resolving action needs it.
   */
  viewer: Viewer;
  /**
   * What the actor may do (#987).
   *
   * This said "NOT the capability set", and `labels.bulk.ts` argued that the
   * runner has already answered the capability question, so passing it again
   * invites a second, looser answer. That argument holds for the question the
   * runner asks — `def.capability`, whether this actor may run this action at
   * all — and it does not reach the question `orders:advance` has to ask next.
   * The workflow gates each TRANSITION on its own `requiredCapability`, and
   * which transition a bulk advance drives is not known until the target state
   * is read off the request. The runner cannot answer that in advance any more
   * than it can answer visibility.
   *
   * So the rule is the sharper one, not the blanket one: an action must never
   * re-answer the runner's question with this set, and it must pass it on where
   * a delegate asks a different one. Until it did, `orders:advance` moved every
   * order as `{ kind: "system" }` — the actor `permitted()` grants every
   * transition to, including the `allowAdmin: false` move to `paid`.
   */
  capabilities: CapabilitySet;
}

/**
 * One entry of an action's `params`, as a client has to send it (#222). The
 * list of actions answers it, so a form is built from what the action declares
 * and not from what somebody read in its code.
 */
export interface BulkParam {
  key: string;
  type: "string" | "integer" | "boolean" | "date-time" | "object";
  required: boolean;
  /** For whoever builds the form, in English: what it is, and what omitting it means. */
  description: string;
  /** The only values it takes, exactly as they are sent. */
  values?: () => readonly string[] | Promise<readonly string[]>;
}

export interface BulkActionDefinition {
  /** The admin resource this action operates on (see admin-resources.ts). */
  resource: string;
  /** The action verb, snake_case, e.g. "publish", "set_status". */
  action: string;
  /** Human label for the bulk menu. */
  label: string;
  /**
   * The message it is named by in the reader's language, in the declaring
   * unit's catalogue. A core action leaves it out: its name is
   * `admin.bulk_label.<resource>.<action>` (#20 D14).
   */
  labelKey?: string;
  /** Required capability (gated per action; never null). */
  capability: Capability;
  /**
   * The permission the matching single-record route asks for (F-408). Holding
   * any capability that delivers it also admits the action.
   */
  permission?: string;
  /** Optional white-label feature key (M23) — the action is hidden + refused when disabled. */
  feature?: string;
  /** What `params` holds. Omitted: the action takes none, unless it has a `parseParams`. */
  params?: readonly BulkParam[];
  /**
   * Optional one-shot validation of `params` BEFORE the loop — throw a
   * BadRequestError to reject the whole request (400) rather than fail every id.
   */
  /** Validate the params once, before any id runs. May be async (a workflow
   * or registry lookup) — the caller awaits it. */
  parseParams?: (params: Record<string, unknown>) => void | Promise<void>;
  /**
   * What the rehearsal (`dryRun`) asks of one id: every refusal `run` would give
   * that can be decided WITHOUT writing, thrown as the same error `run` throws.
   * Required, so no action rehearses as "all succeed" by omission.
   *
   * It must not write, send, enqueue or call out — it is the read half of
   * `run`, which calls the same guard — and it sees one record alone: a refusal
   * decided under a lock, or caused by an earlier id of the same batch (the
   * second of two administrators), is `run`'s to give.
   */
  check: (id: string, params: Record<string, unknown>, ctx: BulkActionContext) => Promise<void>;
  /** Run the action for a single id; throw to fail just that id. */
  run: (id: string, params: Record<string, unknown>, ctx: BulkActionContext) => Promise<void>;
}

export interface BulkResultItem {
  id: string;
  ok: boolean;
  error?: string;
  /**
   * Which refusal it was, by the key the single-record route answers with
   * (M81 T81.20). `error` is the English default and names no rule: a panel
   * that has to tell "you do not outrank this operator" from "this is the last
   * administrator" cannot do it from a sentence. Absent when the failure was
   * not a keyed refusal.
   */
  errorKey?: string;
}

export interface BulkRunResult {
  resource: string;
  action: string;
  processed: number;
  succeeded: number;
  failed: number;
  dryRun: boolean;
  results: BulkResultItem[];
}

/** Catalog entry for `GET /admin/bulk/:resource/actions`. */
export interface BulkActionInfo {
  action: string;
  label: string;
  /** The message `label` came from; null when it is the declared literal (#20 D14). */
  labelKey: string | null;
  /** Null: the action checks its params and does not describe them (a module's). */
  params: BulkParamInfo[] | null;
}

export interface BulkParamInfo extends Omit<BulkParam, "values"> {
  values: string[] | null;
}
