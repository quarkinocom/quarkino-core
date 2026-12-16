import { isFeatureEnabled } from "../features/feature-state.js";
import { REALTIME_FEATURE } from "./api.js";
import {
  REALTIME_HEARTBEAT_KEY,
  REALTIME_MAX_MINUTES_KEY,
  REALTIME_MAX_PER_PROCESS_KEY,
  REALTIME_MAX_PER_USER_KEY,
  REALTIME_MAX_TOPICS_KEY,
  REALTIME_RECHECK_KEY,
  readRealtimeSettings,
} from "./settings.js";
import { COUNTERS, readReports, type LastHour, type ProcessReport } from "./stats.js";

/**
 * The layer, as an operator reads it (M81 T81.4): `GET /admin/realtime`, and
 * the dashboard's tile.
 *
 * Counts and settings, and nothing of what is said: no topic's name (a topic
 * is `<kind>:<id>`, and the id is a person's or a record's), no user, no
 * address. Whoever may read this learns how busy the instance is, never who
 * is on it.
 */

export interface KindCount {
  readonly kind: string;
  readonly subscriptions: number;
}

export interface ProcessView {
  readonly id: string;
  readonly role: "api" | "worker";
  readonly host: string;
  readonly pid: number;
  /** The process that answered: its figures are of this moment, the others' up to ten seconds old. */
  readonly current: boolean;
  readonly startedAt: string;
  readonly reportedAt: string;
  readonly connections: number;
  readonly byTransport: { readonly sse: number; readonly ws: number };
  readonly byKind: readonly KindCount[];
  readonly topics: number;
  readonly queue: {
    readonly events: number;
    readonly bytes: number;
    readonly highWaterBytes: number;
  };
  readonly redisConnections: number;
  readonly lastHour: LastHour;
}

export interface RealtimeOverview {
  /** Whether the feature `realtime` is on. */
  readonly enabled: boolean;
  /** False: the store could not be read, and `processes` is the answering process alone. */
  readonly complete: boolean;
  readonly settings: {
    readonly heartbeatSeconds: number;
    readonly recheckSeconds: number;
    readonly maxConnectionsPerUser: number;
    readonly maxConnectionsPerProcess: number;
    readonly maxTopicsPerConnection: number;
    readonly maxConnectionMinutes: number;
  };
  readonly totals: {
    readonly processes: number;
    readonly connections: number;
    readonly byTransport: { readonly sse: number; readonly ws: number };
    readonly byKind: readonly KindCount[];
    readonly lastHour: LastHour;
  };
  readonly processes: readonly ProcessView[];
}

const kindCounts = (byKind: Readonly<Record<string, number>>): KindCount[] =>
  Object.entries(byKind)
    .map(([kind, subscriptions]) => ({ kind, subscriptions }))
    .sort((a, b) => a.kind.localeCompare(b.kind));

const view = (report: ProcessReport, current: boolean): ProcessView => ({
  id: report.id,
  role: report.role,
  host: report.host,
  pid: report.pid,
  current,
  startedAt: report.startedAt,
  reportedAt: report.reportedAt,
  connections: report.connections,
  byTransport: { sse: report.byTransport.sse, ws: report.byTransport.ws },
  byKind: kindCounts(report.byKind),
  topics: report.topics,
  queue: {
    events: report.queuedEvents,
    bytes: report.queuedBytes,
    highWaterBytes: report.queueHighWaterBytes,
  },
  redisConnections: report.redisConnections,
  lastHour: report.lastHour,
});

export async function realtimeOverview(): Promise<RealtimeOverview> {
  const [enabled, settings, { reports, complete }] = await Promise.all([
    isFeatureEnabled(REALTIME_FEATURE),
    readRealtimeSettings(),
    readReports(),
  ]);
  const byKind: Record<string, number> = {};
  const lastHour = Object.fromEntries(COUNTERS.map((counter) => [counter, 0])) as LastHour;
  const byTransport = { sse: 0, ws: 0 };
  let connections = 0;
  for (const report of reports) {
    connections += report.connections;
    byTransport.sse += report.byTransport.sse;
    byTransport.ws += report.byTransport.ws;
    for (const [kind, count] of Object.entries(report.byKind)) {
      byKind[kind] = (byKind[kind] ?? 0) + count;
    }
    for (const counter of COUNTERS) lastHour[counter] += report.lastHour[counter] ?? 0;
  }
  return {
    enabled,
    complete,
    settings: {
      heartbeatSeconds: settings[REALTIME_HEARTBEAT_KEY],
      recheckSeconds: settings[REALTIME_RECHECK_KEY],
      maxConnectionsPerUser: settings[REALTIME_MAX_PER_USER_KEY],
      maxConnectionsPerProcess: settings[REALTIME_MAX_PER_PROCESS_KEY],
      maxTopicsPerConnection: settings[REALTIME_MAX_TOPICS_KEY],
      maxConnectionMinutes: settings[REALTIME_MAX_MINUTES_KEY],
    },
    totals: {
      processes: reports.length,
      connections,
      byTransport,
      byKind: kindCounts(byKind),
      lastHour,
    },
    // The first is always the process that answered (`readReports`).
    processes: reports.map((report, index) => view(report, index === 0)),
  };
}

/** How many connections the instance holds, for the dashboard's tile. */
export async function totalConnections(): Promise<number> {
  const { reports } = await readReports();
  return reports.reduce((sum, report) => sum + report.connections, 0);
}
