/**
 * How long PostgreSQL lets one session of this process go on (#292).
 *
 * Three limits, for three different faults: a statement that runs too long, a
 * wait for a lock another transaction holds, and a transaction left open with
 * nothing running in it. Without them each one keeps its connection for as
 * long as it lasts, however long ago the caller gave up, and a pool is ten
 * connections.
 *
 * Only the two processes that serve set them: `server.ts` and `worker.ts`,
 * through `limitDatabaseSessions` (`prisma.ts`). A command, a migration, the
 * upgrade, preflight, the seed and the tests set none, so nothing that has to
 * run to its end is cut off half way.
 */

/** Seconds; 0 is no limit. */
export interface SessionLimits {
  statementSeconds: number;
  lockSeconds: number;
  idleInTransactionSeconds: number;
}

export const NO_SESSION_LIMITS: SessionLimits = {
  statementSeconds: 0,
  lockSeconds: 0,
  idleInTransactionSeconds: 0,
};

/** A day: past it, a number is a mistake of unit, and 0 says "no limit". */
export const MAX_LIMIT_SECONDS = 86_400;

/** The environment's settings, with what each is when it is not set. */
export const SESSION_LIMIT_SETTINGS = {
  DATABASE_STATEMENT_TIMEOUT_SECONDS: 30,
  /**
   * The worker's jobs are allowed to be slow: an export reads a year of orders
   * in one statement. A default here would end work that somebody waits for.
   */
  DATABASE_WORKER_STATEMENT_TIMEOUT_SECONDS: 0,
  DATABASE_LOCK_TIMEOUT_SECONDS: 10,
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS: 60,
} as const;

/** The limits as PostgreSQL's startup parameters. One that is 0 is not sent at all. */
export function startupParametersOf(limits: SessionLimits): Record<string, number> {
  const sent = {
    statement_timeout: limits.statementSeconds * 1000,
    lock_timeout: limits.lockSeconds * 1000,
    idle_in_transaction_session_timeout: limits.idleInTransactionSeconds * 1000,
  };
  return Object.fromEntries(Object.entries(sent).filter(([, milliseconds]) => milliseconds > 0));
}

/** Opens one connection with these startup parameters and closes it. */
export type ConnectionProbe = (parameters: Record<string, number>) => Promise<void>;

/**
 * The limits this database lets a connection open with, or none.
 *
 * A transaction pooler refuses a connection that names a parameter it does not
 * track, and then every query of the process fails. An instance behind one is
 * not taken down by an upgrade over it: it goes on with no limit, as before, and
 * is told. Any other failure is the first query's to report, not this one's.
 */
export async function limitsAccepted(
  limits: SessionLimits,
  probe: ConnectionProbe,
  warn: (message: string) => void,
): Promise<SessionLimits> {
  const parameters = startupParametersOf(limits);
  if (Object.keys(parameters).length === 0) return limits;
  try {
    await probe(parameters);
  } catch (error) {
    if (!/unsupported startup parameter/i.test(String((error as Error).message))) return limits;
    warn(
      "the database's pooler refuses the session limits, so this process runs with none: give " +
        "them to the database role, and set the DATABASE_*_TIMEOUT_SECONDS to 0 " +
        '(docs/production-checklist.md, "Database limits")',
    );
    return NO_SESSION_LIMITS;
  }
  return limits;
}

type SessionLimitSetting = keyof typeof SESSION_LIMIT_SETTINGS;

function secondsOf(env: NodeJS.ProcessEnv, name: SessionLimitSetting): number {
  const raw = env[name]?.trim();
  if (!raw) return SESSION_LIMIT_SETTINGS[name];
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > MAX_LIMIT_SECONDS) {
    throw new Error(
      `${name} must be a whole number of seconds from 0 (no limit) to ${MAX_LIMIT_SECONDS}`,
    );
  }
  return value;
}

/** The limits of one of the two processes, from its environment. A value that is not one stops the boot. */
export function sessionLimitsOf(
  role: "api" | "worker",
  env: NodeJS.ProcessEnv = process.env,
): SessionLimits {
  return {
    statementSeconds: secondsOf(
      env,
      role === "api"
        ? "DATABASE_STATEMENT_TIMEOUT_SECONDS"
        : "DATABASE_WORKER_STATEMENT_TIMEOUT_SECONDS",
    ),
    lockSeconds: secondsOf(env, "DATABASE_LOCK_TIMEOUT_SECONDS"),
    idleInTransactionSeconds: secondsOf(env, "DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS"),
  };
}

/**
 * What a transaction that was given `budgetMs` needs raised, or null.
 *
 * A caller that asks Prisma for more time than the session's limit has said
 * how long its work may take (closing a stocktake, a queue on one lock). The
 * session's limit is for callers that said nothing, so theirs takes its place.
 * A limit that is off stays off, and none is ever lowered.
 */
export function raisedLimits(
  limits: SessionLimits,
  budgetMs: number | undefined,
): { statementMs: number; lockMs: number } | null {
  if (budgetMs === undefined) return null;
  const raised = (seconds: number) =>
    seconds === 0 ? 0 : Math.ceil(Math.max(seconds * 1000, budgetMs));
  const statementMs = raised(limits.statementSeconds);
  const lockMs = raised(limits.lockSeconds);
  if (statementMs === limits.statementSeconds * 1000 && lockMs === limits.lockSeconds * 1000) {
    return null;
  }
  return { statementMs, lockMs };
}

/** What PostgreSQL ends a statement with: `query_canceled` and `lock_not_available`. */
const ENDED_BY_LIMIT: Readonly<Record<string, "statement" | "lock">> = {
  "57014": "statement",
  "55P03": "lock",
};

/**
 * Prisma's own clock on a transaction, five seconds unless its caller says
 * otherwise: a lock that came after them, but before the session's limit, leaves
 * a transaction that can only be rolled back. `P2028` is also the code of a
 * transaction used after it ended, which is a defect here and stays a 500, so
 * the two that ran out of time are told by their sentence.
 */
const TRANSACTION_OUT_OF_TIME =
  /expired transaction|Unable to start a transaction in the given time/;

/**
 * Which limit ended the statement this error came from, or null.
 *
 * Read from the driver's own code, which Prisma carries inside: its codes are
 * `P2010` for raw SQL and `P2039` for a model, and say nothing of the cause.
 */
export function limitThatEnded(error: unknown): "statement" | "lock" | "transaction" | null {
  const shape = error as {
    code?: unknown;
    message?: unknown;
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  } | null;
  if (shape?.code === "P2028") {
    return TRANSACTION_OUT_OF_TIME.test(String(shape.message)) ? "transaction" : null;
  }
  const code = shape?.meta?.driverAdapterError?.cause?.originalCode;
  return typeof code === "string" ? (ENDED_BY_LIMIT[code] ?? null) : null;
}
