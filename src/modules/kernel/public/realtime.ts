/**
 * The real-time layer, as a module sees it (M81 T81.2, D81.1).
 *
 * A module declares a **kind** of stream (`defineStreamKind`, contributed
 * through `streamKinds`) and publishes events on a **topic** of it, from a
 * request or from a job: both processes write the same log. A person's client
 * subscribes over one of the transports and is handed what it missed when it
 * comes back. A **live** kind (`delivery: "live"`) is said to whoever reads the
 * topic now and kept nowhere: somebody typing, a presence.
 *
 * The log is a hot cache, not a record. What a module publishes it has already
 * written to its own table, and the request that created something also
 * returns it: if this layer is switched off or its store is down, a client is
 * slower to learn something and never wrong about it.
 */
export {
  defineStreamKind,
  isLiveKind,
  type AnyStreamKind,
  type LiveStreamKind,
  type StreamAudience,
  type StreamKind,
  type StreamSubject,
} from "../../../services/realtime/define.js";
export {
  /** Whether the layer, and one kind of it, is switched on now: a module asks before building events. */
  kindSwitchedOn,
  realtimeApi,
  type PublishOptions,
  type PublishedEvent,
  type RealtimeApi,
  type StreamEvent,
  type TopicRead,
} from "../../../services/realtime/api.js";
export {
  SWITCHED_OFF,
  type StreamWriter,
  type WriterOptions,
} from "../../../services/realtime/writer.js";
export { streamTopic } from "../../../services/realtime/serve.js";
/**
 * Somebody who connects and is not a user (D-011 K3): a unit declares the type
 * (`definePrincipalType`, contributed through `realtimePrincipals`) and mints a
 * ticket for one from its own route (`issuePrincipalTicket`).
 */
export {
  definePrincipalType,
  type RealtimePrincipalType,
  type StreamPrincipal,
} from "../../../services/realtime/principals.js";
export { issuePrincipalTicket } from "../../../services/realtime/tickets.js";
