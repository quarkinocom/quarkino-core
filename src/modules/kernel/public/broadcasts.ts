/**
 * Broadcast audiences, as a module sees them (M81 T81.17).
 *
 * A broadcast is one message an operator sends to many accounts, and who
 * those accounts are is a module's to say where the kernel cannot: the people
 * who bought in the last thirty days, the members of a plan. A module
 * declares an audience (`defineBroadcastAudience`) and contributes it through
 * `broadcastAudiences`; an operator then picks it for a broadcast by its key.
 *
 * An audience answers account ids by cursor, and how many it holds. It
 * decides nothing else: whether each person may be written to is the engine's
 * question. `docs/broadcasts.md` is the guide.
 */
export {
  BroadcastAudienceParamsError,
  defineBroadcastAudience,
  type BroadcastAudience,
  type BroadcastAudiencePage,
  type BroadcastAudienceParamOption,
  type DeclaredBroadcastAudience,
} from "../../../services/notifications/broadcasts/define.js";
