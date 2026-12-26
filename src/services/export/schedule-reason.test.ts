import { beforeAll, describe, expect, it } from "vitest";
import { enTransfer } from "../../i18n/messages/en/transfer.js";
import { faTransfer } from "../../i18n/messages/fa/transfer.js";
import { installProcessComposition } from "../../modules/composed.js";
import { firstPartyComposition } from "../../modules/first-party-units.js";
import {
  OTHER_SCHEDULE_REASON,
  SCHEDULE_REASON_KEYS,
  presentReason,
  scheduleReason,
  type ScheduleReasonKey,
} from "./schedule-reason.js";

/** The reason a schedule stopped, stored as a sentence and answered as a key (#349). */
describe("a schedule's reason", () => {
  // The catalogue is the modules' and is composed by whoever reads it.
  beforeAll(() => installProcessComposition(firstPartyComposition()));

  const PARAMS = { permission: "users.export", exporter: "customers.list", report: "orders.daily" };

  it("🔴 every reason that is written is read back as itself, with its params", () => {
    for (const key of SCHEDULE_REASON_KEYS) {
      if (key === OTHER_SCHEDULE_REASON) continue;
      const stored = scheduleReason(key as ScheduleReasonKey, PARAMS);
      expect(stored).not.toMatch(/[{}]/);
      const read = presentReason(stored, "en");
      expect(read.key, stored).toBe(key);
      for (const [name, value] of Object.entries(read.params!)) {
        expect(value).toBe(PARAMS[name as keyof typeof PARAMS]);
      }
      expect(read.text).not.toMatch(/[{}]/);
      expect(read.text).not.toBe(key);
    }
  });

  it("🔴 reads what the rows of the last releases hold", () => {
    const keyOf = (stored: string) => presentReason(stored, "en").key;
    expect(keyOf("switched off by an operator")).toBe("transfer.schedule.reason.switched_off");
    expect(keyOf("its creator no longer holds the personal-column capability")).toBe(
      "transfer.schedule.reason.creator_lost_personal_right",
    );
    expect(keyOf("the schedule was deleted between the claim and the send")).toBe(
      "transfer.schedule.reason.deleted",
    );
    expect(
      presentReason(
        'the exporter "a.b" is not installed on this instance: its module is not enabled, or the exporter was removed',
        "en",
      ).params,
    ).toEqual({ exporter: "a.b" });
  });

  it("passes on what is not ours as it came, and has nothing to say of nothing", () => {
    const detail = "a@x.test no longer holds orders.view; b@x.test: timed out";
    expect(presentReason(detail, "fa")).toEqual({
      text: detail,
      key: OTHER_SCHEDULE_REASON,
      params: { detail },
    });
    expect(presentReason(null, "en")).toEqual({ text: null, key: null, params: null });
  });

  it("has a message for every key, in both languages", () => {
    for (const key of SCHEDULE_REASON_KEYS) {
      expect(enTransfer, key).toHaveProperty([key]);
      expect(faTransfer, key).toHaveProperty([key]);
    }
  });
});
