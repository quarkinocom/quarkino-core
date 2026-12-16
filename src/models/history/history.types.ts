import type { ActorRef } from "../../services/actor/actor.js";

/** One field that changed, shaped for display (M37 T37.1c / T37.1d). */
export interface ChangeFieldDTO {
  field: string;
  /** The human label for the request's locale; the column name when there is none. */
  label: string;
  /**
   * Whether the values were captured at all.
   *
   * False is a real answer, not a gap: the field's sensitivity says "record
   * that it changed, and not what it was". A client renders "changed" rather
   * than an empty before/after, which would read as a change from nothing to
   * nothing.
   */
  valuesRecorded: boolean;
  oldValue: string | null;
  newValue: string | null;
  /** The stored value is a bounded prefix of a longer one. */
  truncated: boolean;
}

export interface ChangeRecordDTO {
  id: string;
  /** The save this belonged to. Several records can share one. */
  batchId: string;
  operation: string;
  occurredAt: string;
  actorId: string;
  actorKind: string;
  /** Beside the id, never instead of it (#545). */
  actor: ActorRef | null;
  /** The operator answerable when this was done in a support session. */
  impersonatorId: string | null;
  impersonator: ActorRef | null;
  changes: ChangeFieldDTO[];
}

export interface ChangeHistoryResult {
  changes: ChangeRecordDTO[];
  total: number;
  page: number;
  pageSize: number;
}
