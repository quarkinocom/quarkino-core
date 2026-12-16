/**
 * What this process has open that keeps it alive until it is closed (M74
 * T74.6): each Redis connection `createRedisConnection()` made, and the
 * database's client. The server and the worker never close them, and need
 * not: they run until they are stopped. A `quarkino` command ends, and one
 * that left a connection open would leave the operator's shell, or a deploy,
 * waiting on it.
 *
 * Nothing is imported here, so the command that opened nothing loads nothing
 * to close it.
 */

type Close = () => Promise<unknown>;

const open = new Set<Close>();

/** Keep `close` until `closeOpenConnections` runs it, or the returned function forgets it. */
export function trackConnection(close: Close): () => void {
  open.add(close);
  return () => open.delete(close);
}

/** Close everything still open; one that fails to close does not keep the rest open. */
export async function closeOpenConnections(): Promise<void> {
  const closing = [...open];
  open.clear();
  await Promise.allSettled(closing.map((close) => close()));
}
