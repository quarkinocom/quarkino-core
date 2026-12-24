import {
  bumpMessageOverrideStamp,
  readMessageOverrideStamp,
} from "../../lib/cache/message-override-stamp.js";
import { installMessageOverrides } from "../../i18n/message-catalog.js";
import {
  instanceMessageOverrideFingerprint,
  fingerprintOf,
  snapshotInstanceMessageOverrides,
} from "../../repositories/i18n/message-override.repository.js";
import { overrideApplies, overrideState } from "./message-override-rules.js";

/**
 * Keep this process's snapshot of the message overrides current (#20 D14, ADR
 * D-012 E).
 *
 * `resolveMessage` cannot read the database, so each process, API and worker
 * alike, loads every instance override at boot and swaps in a new snapshot
 * when they change. It learns that they changed in two ways:
 *
 * - **The stamp**, read every 2 s: one Redis `GET`, whatever the traffic.
 *   Every write moves it after its commit, so another process sees a change
 *   within one period.
 * - **The rows themselves**, every 30 s: `(count, latest change)` of the
 *   instance's overrides, compared whatever the stamp said. This is the bound
 *   when Redis is away, and it also heals a write whose increment was lost
 *   while Redis stayed up, which a fallback taken only "when Redis is down"
 *   would never notice (a tightening of D-012 E).
 *
 * The writing process reloads its own snapshot before it answers, so the
 * operator who saved an override sees it on their next request.
 */

/** How often the stamp is read. */
export const MESSAGE_OVERRIDE_STAMP_MS = 2_000;

/** How often the rows are compared, whatever the stamp said. */
export const MESSAGE_OVERRIDE_ROWS_MS = 30_000;

interface Loaded {
  /** The stamp read just before the rows, or null when Redis did not answer. */
  stamp: string | null;
  fingerprint: string;
  /** How many rows were loaded, and how many of them answer. */
  rows: number;
  applied: number;
  /** How long the load took, in ms. */
  tookMs: number;
}

let loaded: Loaded | null = null;
let inFlight: Promise<Loaded> | null = null;

/**
 * Read every instance override and swap in the snapshot built from it.
 *
 * Rows that do not answer (orphaned, invalid) are left out. The stamp is read
 * BEFORE the rows, so a write landing between the two moves the stamp past the
 * value recorded here, and the next tick loads again.
 */
export function loadMessageOverrides(): Promise<Loaded> {
  // One load at a time: a tick that finds one running waits for it.
  inFlight ??= (async () => {
    const started = performance.now();
    const stamp = await readMessageOverrideStamp();
    const rows = await snapshotInstanceMessageOverrides();
    // Taken from the rows loaded, so it describes exactly this snapshot.
    const fingerprint = fingerprintOf(rows);
    const snapshot = new Map<string, Map<string, string>>();
    let applied = 0;
    for (const row of rows) {
      if (!overrideApplies(overrideState(row))) continue;
      let locale = snapshot.get(row.locale);
      if (!locale) snapshot.set(row.locale, (locale = new Map<string, string>()));
      locale.set(row.key, row.message);
      applied++;
    }
    installMessageOverrides(snapshot);
    loaded = {
      stamp,
      fingerprint,
      rows: rows.length,
      applied,
      tookMs: performance.now() - started,
    };
    return loaded;
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** What this process last loaded (diagnostics and tests). */
export function loadedMessageOverrides(): Readonly<Loaded> | null {
  return loaded;
}

/** After a committed write: move the stamp for the other processes, then reload this one. */
export async function messageOverridesChanged(): Promise<void> {
  await bumpMessageOverrideStamp();
  await loadMessageOverrides();
}

/**
 * One tick of the timer: reload when the stamp moved, or, on a row tick, when
 * the rows differ from the snapshot's.
 */
export async function checkMessageOverrides(compareRows: boolean): Promise<boolean> {
  const stamp = await readMessageOverrideStamp();
  if (stamp !== null && loaded?.stamp !== stamp) {
    await loadMessageOverrides();
    return true;
  }
  if (compareRows && (await instanceMessageOverrideFingerprint()) !== loaded?.fingerprint) {
    await loadMessageOverrides();
    return true;
  }
  return false;
}

let starts = 0;
let timer: NodeJS.Timeout | undefined;
let lastWarnedAt = 0;

/**
 * Load now, then keep checking until the returned function is called.
 *
 * Awaited at boot, by the API before it listens and by the worker before it
 * takes a job: no process answers in a state that has never seen the
 * overrides. Several apps in one process (tests) share one timer. A failed
 * check keeps the current snapshot and warns, at most once a minute.
 */
export async function startMessageOverrides(log: {
  warn(object: object, message: string): void;
}): Promise<() => void> {
  await loadMessageOverrides();
  starts++;
  if (!timer) {
    let ticks = 0;
    const everyRows = MESSAGE_OVERRIDE_ROWS_MS / MESSAGE_OVERRIDE_STAMP_MS;
    timer = setInterval(() => {
      ticks++;
      checkMessageOverrides(ticks % everyRows === 0).catch((err: unknown) => {
        if (Date.now() - lastWarnedAt < 60_000) return;
        lastWarnedAt = Date.now();
        log.warn({ err }, "the message overrides could not be checked; keeping the last snapshot");
      });
    }, MESSAGE_OVERRIDE_STAMP_MS);
    timer.unref();
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    starts--;
    if (starts === 0 && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}
