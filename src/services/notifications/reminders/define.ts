import type { NotifyOptions } from "../notify.js";
import type { RenderContext } from "../render/index.js";

/**
 * A reminder, defined as code + data (M41 T41.5a).
 *
 * The first time-triggered producer in this system. Everything before it is
 * reactive — `notify()` fires because something happened — and there is no
 * precedent to copy: the reference codebase's only scheduled work is an
 * upload-chunk cleaner.
 *
 * So the shape is chosen for the failure that hurts, which is a scan that
 * re-enqueues everything after a deployment. The defence is that the unit of
 * idempotency is the OCCURRENCE — a hold, an order, a cart, a customer — and
 * the OFFSET, never the run. A scan claims each occurrence by INSERT against a
 * unique key; a second scan over the same backlog claims nothing.
 *
 * The definition is split the way the event registry is: the WHAT is a database
 * row an operator can switch and retune, and the HOW is a scanner in code. A
 * reminder whose query lived in a row would be a query nobody could review.
 */

/** One occurrence a scan found, ready to be claimed. */
export interface DueOccurrence {
  /** `reservation`, `order`, `cart`, `user` — and the record's id. */
  subjectType: string;
  subjectId: string;
  /** The moment the offsets are measured from: an expiry, a placement, a visit. */
  anchorAt: Date;
}

/**
 * Who a fired reminder is written to, read from the server-side record at SEND
 * time (`ReminderScanner.recipient`).
 *
 * It was resolved at scan time until #1330, on a field of the due occurrence
 * that no column stored and nothing read: `notify()` was called with no
 * recipient, so every scheduled reminder was recorded as sent and reached
 * nobody. At send time it is also the address the record holds NOW.
 */
export interface RecipientRef {
  address: string;
  /** Set when the address belongs to an account. Null for a guest. */
  userId: string | null;
  locale: string | null;
  /** Has this person bought before? Read by the eligibility rules. */
  hasPurchased: boolean;
}

/** What a fired reminder sends: the context, plus anything `notify` needs. */
export interface ReminderMessage {
  context: RenderContext;
  options?: Partial<NotifyOptions>;
}

export interface ReminderScanner {
  /** Matches `NotificationReminder.trigger`. */
  key: string;
  /**
   * Which subject type this scanner produces, so cancellation can find its
   * occurrences without the scanner having run.
   */
  subjectType: string;
  /**
   * Occurrences whose anchor falls inside the window this offset covers.
   *
   * Bounded by `limit`, and the bound is not advisory: the first run after a
   * deployment sees the whole backlog, and a scan that enqueued all of it would
   * be a self-inflicted send storm.
   *
   * It must not return a subject this reminder has already claimed at this
   * offset (`reminderKey`, `offsetMinutes`): a bounded scan that ranks the
   * oldest first, and returned claimed ones too, would be filled by them and
   * never reach a new subject (F-237). The exclusion belongs in the query
   * (`NOT EXISTS` on the occurrence), not after the `limit`.
   */
  scan(input: {
    reminderKey: string;
    now: Date;
    offsetMinutes: number;
    limit: number;
  }): Promise<DueOccurrence[]>;
  /**
   * Is this occurrence STILL due? Re-checked at send time (T41.5b AC4).
   *
   * The belt to cancellation's braces, and the one that is actually
   * load-bearing: cancellation is an optimisation that a forgotten path can
   * miss, and this is the check that cannot be missed because the send runs it.
   * A forgotten cancel then costs a queue entry rather than a wrong message.
   */
  stillDue(subjectId: string, now: Date): Promise<{ due: boolean; reason?: string }>;
  /**
   * Who this occurrence is written to, or null where there is nobody: a
   * guest's cart has no address, an account that is gone has none either. The
   * occurrence is then skipped, and says so.
   */
  recipient(subjectId: string): Promise<RecipientRef | null>;
  /**
   * The ids of this scanner's subjects that belong to the same person as
   * `recipient` (an order placed with the address, a basket or a membership of
   * the account): what the frequency cap counts across (F-245). Omitted by a
   * scanner whose subjects are never counted against it.
   */
  subjectsOf?(recipient: RecipientRef): Promise<string[]>;
  /** Build the message for one occurrence. Null skips it with a reason. */
  message(
    subjectId: string,
    now: Date,
  ): Promise<{ message: ReminderMessage } | { skip: string } | null>;
  /**
   * Does a deferral past this moment make the reminder useless?
   *
   * An expiry warning delivered after the expiry is the most confusing message
   * the product could send, so quiet hours DROP it with a recorded reason
   * rather than defer it (T41.5c AC6). Null means deferral is always fine.
   *
   * Asked by the scheduler before it defers (quiet hours or the frequency cap),
   * and implemented by the scanner whose subject has an end — today the
   * membership's (F-650). An order has none the reminder can name: its
   * cancellation is a state change that `stillDue` already re-checks.
   */
  uselessAfter?(subjectId: string): Promise<Date | null>;
  /**
   * A scanner that sends by itself rather than claiming occurrences: it owns
   * its due window and its dedupe key, and returns how many it sent. The
   * scheduler runs it on each pass instead of scanning the offsets, and is
   * only the switch an operator turns off (M41 T41.5d, adopting M39 T39.4d).
   *
   * On the scanner, not a trigger the scheduler knows by name (M76 T76.2): the
   * scheduler is the kernel's and the one scanner that sweeps is commerce's.
   */
  sweep?(now: Date): Promise<number>;
}

/** The rules one scanner must satisfy, with nothing registered. */
export function assertReminderScanner(scanner: ReminderScanner): ReminderScanner {
  if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/.test(scanner.key)) {
    throw new Error(`Reminder scanner key must be dotted snake_case: "${scanner.key}"`);
  }
  if (!scanner.subjectType.trim()) {
    throw new Error(`Reminder scanner "${scanner.key}" needs a subject type.`);
  }
  // A scanner from outside TypeScript's reach (a module's JS) that left it out
  // would send to nobody, which is the defect #1330 was.
  if (typeof scanner.recipient !== "function") {
    throw new Error(`Reminder scanner "${scanner.key}" must say who it writes to: \`recipient\`.`);
  }
  return scanner;
}

/**
 * A scanner, held to its rules. Registers nothing (M72 T72.4): commerce
 * contributes the core's scanners (`scanners.ts`), a module its own, and
 * `registry.ts` holds what is composed.
 */
export function defineReminderScanner(scanner: ReminderScanner): ReminderScanner {
  return assertReminderScanner(scanner);
}
