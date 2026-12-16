/** JSON schemas for the operator's view of the real-time layer (M81 T81.4). */

const count = { type: "integer", minimum: 0 } as const;

const byTransport = {
  type: "object",
  required: ["sse", "ws"],
  additionalProperties: false,
  properties: {
    sse: { ...count, description: "Server-Sent Events responses." },
    ws: { ...count, description: "WebSockets, the deprecated inbox route's among them." },
  },
} as const;

const byKind = {
  type: "array",
  description:
    "Subscriptions by the kind of their topic. A connection carries several topics, so these " +
    "add up to more than the connections.",
  items: {
    type: "object",
    required: ["kind", "subscriptions"],
    additionalProperties: false,
    properties: { kind: { type: "string" }, subscriptions: count },
  },
} as const;

const lastHour = {
  type: "object",
  description: "What happened in the last sixty minutes, to the minute.",
  required: [
    "published",
    "droppedFeatureOff",
    "droppedStoreUnreachable",
    "droppedSlowReader",
    "laggingDisconnects",
    "refusedPerPerson",
    "refusedPerProcess",
  ],
  additionalProperties: false,
  properties: {
    published: { ...count, description: "Events appended to a topic's log." },
    droppedFeatureOff: {
      ...count,
      description: "Events not published because the layer, or the kind's feature, was off.",
    },
    droppedStoreUnreachable: {
      ...count,
      description: "Events not published because Redis could not be reached.",
    },
    droppedSlowReader: {
      ...count,
      description:
        "Events dropped from the queue of a reader that was not keeping up, on a kind where " +
        "only the latest matters.",
    },
    laggingDisconnects: {
      ...count,
      description: "Readers disconnected for not keeping up (`rt.lagging`). They resume.",
    },
    refusedPerPerson: {
      ...count,
      description: "Connections refused with 429: the person held as many as one may.",
    },
    refusedPerProcess: {
      ...count,
      description: "Connections refused with 503: the process held as many as it may.",
    },
  },
} as const;

export const realtimeOverviewResponseSchema = {
  type: "object",
  required: ["enabled", "complete", "settings", "totals", "processes"],
  additionalProperties: false,
  properties: {
    enabled: { type: "boolean", description: "Whether the feature `realtime` is on." },
    complete: {
      type: "boolean",
      description:
        "False when Redis could not be read: `processes` is then the answering process alone.",
    },
    settings: {
      type: "object",
      description: "The settings of the group `realtime`, as a new connection is held to them.",
      required: [
        "heartbeatSeconds",
        "recheckSeconds",
        "maxConnectionsPerUser",
        "maxConnectionsPerProcess",
        "maxTopicsPerConnection",
        "maxConnectionMinutes",
      ],
      additionalProperties: false,
      properties: {
        heartbeatSeconds: count,
        recheckSeconds: count,
        maxConnectionsPerUser: count,
        maxConnectionsPerProcess: count,
        maxTopicsPerConnection: count,
        maxConnectionMinutes: count,
      },
    },
    totals: {
      type: "object",
      required: ["processes", "connections", "byTransport", "byKind", "lastHour"],
      additionalProperties: false,
      properties: {
        processes: count,
        connections: count,
        byTransport,
        byKind,
        lastHour,
      },
    },
    processes: {
      type: "array",
      description:
        "Every process that held a connection or published an event and reported in the last " +
        "thirty seconds. The answering process is first, with figures of this moment.",
      items: {
        type: "object",
        required: [
          "id",
          "role",
          "host",
          "pid",
          "current",
          "startedAt",
          "reportedAt",
          "connections",
          "byTransport",
          "byKind",
          "topics",
          "queue",
          "redisConnections",
          "lastHour",
        ],
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          role: {
            type: "string",
            enum: ["api", "worker"],
            description: "`api` holds connections; `worker` only publishes.",
          },
          host: { type: "string" },
          pid: { type: "integer" },
          current: { type: "boolean" },
          startedAt: { type: "string", format: "date-time" },
          reportedAt: { type: "string", format: "date-time" },
          connections: count,
          byTransport,
          byKind,
          topics: { ...count, description: "Distinct topics somebody on this process reads." },
          queue: {
            type: "object",
            description: "What waits for readers whose sockets are full.",
            required: ["events", "bytes", "highWaterBytes"],
            additionalProperties: false,
            properties: {
              events: count,
              bytes: count,
              highWaterBytes: {
                ...count,
                description:
                  "The most one reader's queue has held since the process started. A reader is " +
                  "disconnected, or loses its oldest events, at 256 kB.",
              },
            },
          },
          redisConnections: {
            ...count,
            description: "Two at most, whatever the number of clients.",
          },
          lastHour,
        },
      },
    },
  },
} as const;
