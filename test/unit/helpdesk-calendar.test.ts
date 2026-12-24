import { describe, expect, it } from "vitest";
import {
  addBusinessMinutes,
  businessMinutesBetween,
  isOpenAt,
  nextOpening,
  validateCalendar,
  WEEKDAYS,
  type BusinessCalendar,
  type MinuteInterval,
} from "../../src/services/helpdesk/sla/calendar.js";

/**
 * Business-hours arithmetic (#183 D4). Pure: every instant is a literal, every
 * calendar is built here, and nothing reads the clock.
 *
 * Scenarios:
 *  S1  Tehran: open and closed at the edges of a day, the half-open end
 *  S2  Tehran: the weekday is the LOCAL date's, not UTC's
 *  S3  Tehran: Friday closed, Thursday a half day, adds that carry over
 *  S4  holidays closed all day; a special day open only in its own hours
 *  S5  Berlin, spring: an opening at a local time that never happens
 *  S6  Berlin, autumn: the repeated hour is open twice in real time, counted once per minute
 *  S7  Berlin: Friday-to-Monday adds across both transition weekends
 *  S8  a night shift as two days' intervals is one stretch
 *  S9  zero-minute adds; very large adds over many weeks
 *  S10 the horizon: never open, open only far ahead
 *  S11 validateCalendar: every refusal, typed, never thrown
 *  S12 a seeded property loop, against an oracle that reads Intl directly
 */

const at = (iso: string): Date => new Date(iso);
const nineToFive: readonly MinuteInterval[] = [[540, 1020]];

function calendar(input: unknown): BusinessCalendar {
  const result = validateCalendar(input);
  if (!result.ok) throw new Error(`test calendar refused: ${JSON.stringify(result.issues)}`);
  return result.calendar;
}

/** Saturday to Wednesday 09:00–17:00, Thursday 09:00–13:00, Friday closed; +03:30 all year. */
const tehran = calendar({
  timeZone: "Asia/Tehran",
  weekly: {
    sat: nineToFive,
    sun: nineToFive,
    mon: nineToFive,
    tue: nineToFive,
    wed: nineToFive,
    thu: [[540, 780]],
  },
});

/** Monday to Friday 09:00–17:00 in a zone with DST. */
const berlinOffice = calendar({
  timeZone: "Europe/Berlin",
  weekly: { mon: nineToFive, tue: nineToFive, wed: nineToFive, thu: nineToFive, fri: nineToFive },
});

/** Sunday 02:00–04:00, the hours the clock skips (spring) and repeats (autumn). */
const berlinSundayNight = calendar({ timeZone: "Europe/Berlin", weekly: { sun: [[120, 240]] } });

const berlinAlways = calendar({
  timeZone: "Europe/Berlin",
  weekly: Object.fromEntries(WEEKDAYS.map((day) => [day, [[0, 1440]]])),
});

describe("S1 Tehran: the edges of an open day", () => {
  // 2027-01-02 is a Saturday; 09:00 in Tehran is 05:30Z.
  it("opens at 09:00 and is closed from 17:00, the end being exclusive", () => {
    expect(isOpenAt(tehran, at("2027-01-02T05:29:59.999Z"))).toBe(false);
    expect(isOpenAt(tehran, at("2027-01-02T05:30:00Z"))).toBe(true);
    expect(isOpenAt(tehran, at("2027-01-02T13:29:59.999Z"))).toBe(true);
    expect(isOpenAt(tehran, at("2027-01-02T13:30:00Z"))).toBe(false);
  });

  it("gives the instant itself as the next opening when open, else the next 09:00", () => {
    expect(nextOpening(tehran, at("2027-01-02T10:00:00Z"))).toEqual(at("2027-01-02T10:00:00Z"));
    expect(nextOpening(tehran, at("2027-01-02T02:00:00Z"))).toEqual(at("2027-01-02T05:30:00Z"));
    expect(nextOpening(tehran, at("2027-01-02T14:00:00Z"))).toEqual(at("2027-01-03T05:30:00Z"));
  });
});

describe("S2 Tehran: the weekday is the local date's", () => {
  // Saturday 00:30 in Tehran is Friday 21:00Z: a UTC weekday would read Friday.
  const saturdayEarly = calendar({ timeZone: "Asia/Tehran", weekly: { sat: [[0, 60]] } });

  it("is open at Saturday 00:30 local, which is still Friday in UTC", () => {
    expect(isOpenAt(saturdayEarly, at("2027-01-01T21:00:00Z"))).toBe(true);
    expect(isOpenAt(saturdayEarly, at("2027-01-01T20:29:59Z"))).toBe(false);
    expect(nextOpening(saturdayEarly, at("2027-01-01T12:00:00Z"))).toEqual(
      at("2027-01-01T20:30:00Z"),
    );
  });
});

describe("S3 Tehran: Friday closed, Thursday a half day", () => {
  it("is closed all Friday and opens again on Saturday", () => {
    // 2027-01-08 is a Friday.
    expect(isOpenAt(tehran, at("2027-01-08T08:30:00Z"))).toBe(false);
    expect(nextOpening(tehran, at("2027-01-07T10:00:00Z"))).toEqual(at("2027-01-09T05:30:00Z"));
  });

  it("carries an add over the evening into the next morning", () => {
    // Wednesday 16:00 local + 120: 60 on Wednesday, then Thursday 09:00 + 60.
    expect(addBusinessMinutes(tehran, at("2027-01-06T12:30:00Z"), 120)).toEqual(
      at("2027-01-07T06:30:00Z"),
    );
  });

  it("ends an add that spends the budget on a close at the close, not the next opening", () => {
    // Wednesday 16:00 + 300: 60 on Wednesday, 240 on Thursday ending at 13:00.
    expect(addBusinessMinutes(tehran, at("2027-01-06T12:30:00Z"), 300)).toEqual(
      at("2027-01-07T09:30:00Z"),
    );
    // One minute more crosses Friday to Saturday 09:01.
    expect(addBusinessMinutes(tehran, at("2027-01-06T12:30:00Z"), 301)).toEqual(
      at("2027-01-09T05:31:00Z"),
    );
  });

  it("counts one working week as 5 × 480 + 240 minutes", () => {
    expect(
      businessMinutesBetween(tehran, at("2027-01-01T20:30:00Z"), at("2027-01-08T20:30:00Z")),
    ).toBe(2640);
  });
});

describe("S4 holidays and special days", () => {
  // 2027-03-21 is a Sunday (Nowruz); 2027-03-24 a Wednesday with short hours.
  const withHolidays = calendar({
    timeZone: "Asia/Tehran",
    weekly: { sat: nineToFive, sun: nineToFive, mon: nineToFive, tue: nineToFive, wed: nineToFive },
    holidays: [{ date: "2027-03-21" }, { date: "2027-03-24", intervals: [[600, 720]] }],
  });

  it("is closed all of a holiday and opens the next working day", () => {
    expect(isOpenAt(withHolidays, at("2027-03-21T07:00:00Z"))).toBe(false);
    expect(nextOpening(withHolidays, at("2027-03-21T00:00:00Z"))).toEqual(
      at("2027-03-22T05:30:00Z"),
    );
    expect(
      businessMinutesBetween(withHolidays, at("2027-03-20T20:30:00Z"), at("2027-03-21T20:30:00Z")),
    ).toBe(0);
  });

  it("opens a special day only in its own intervals", () => {
    expect(isOpenAt(withHolidays, at("2027-03-24T06:00:00Z"))).toBe(false); // 09:30 local
    expect(isOpenAt(withHolidays, at("2027-03-24T06:30:00Z"))).toBe(true); // 10:00 local
    expect(isOpenAt(withHolidays, at("2027-03-24T08:30:00Z"))).toBe(false); // 12:00 local
    expect(
      businessMinutesBetween(withHolidays, at("2027-03-23T20:30:00Z"), at("2027-03-24T20:30:00Z")),
    ).toBe(120);
  });

  it("treats a special day with no intervals as closed", () => {
    const closed = calendar({
      timeZone: "Asia/Tehran",
      weekly: { sat: nineToFive },
      holidays: [{ date: "2027-01-02", intervals: [] }],
    });
    expect(isOpenAt(closed, at("2027-01-02T07:00:00Z"))).toBe(false);
  });
});

describe("S5 Berlin, spring forward (2027-03-28, 02:00 CET becomes 03:00 CEST at 01:00Z)", () => {
  it("opens an interval that starts at a local time that never happens at the jump", () => {
    const opensAtGap = calendar({ timeZone: "Europe/Berlin", weekly: { sun: [[150, 240]] } });
    expect(nextOpening(opensAtGap, at("2027-03-27T12:00:00Z"))).toEqual(at("2027-03-28T01:00:00Z"));
    expect(isOpenAt(opensAtGap, at("2027-03-28T00:59:59.999Z"))).toBe(false);
    // 02:30 to 04:00 local holds one real hour that night: 03:00 to 04:00 CEST.
    expect(
      businessMinutesBetween(opensAtGap, at("2027-03-27T12:00:00Z"), at("2027-03-29T00:00:00Z")),
    ).toBe(60);
  });

  it("gives the skipped hour no business time and the 23-hour day 1380 minutes", () => {
    expect(
      businessMinutesBetween(
        berlinSundayNight,
        at("2027-03-27T12:00:00Z"),
        at("2027-03-29T00:00:00Z"),
      ),
    ).toBe(60);
    expect(
      businessMinutesBetween(berlinAlways, at("2027-03-27T23:00:00Z"), at("2027-03-28T22:00:00Z")),
    ).toBe(1380);
  });
});

describe("S6 Berlin, fall back (2027-10-31, 03:00 CEST becomes 02:00 CET at 01:00Z)", () => {
  it("is open in both occurrences of 02:30", () => {
    expect(isOpenAt(berlinSundayNight, at("2027-10-31T00:30:00Z"))).toBe(true); // 02:30 CEST
    expect(isOpenAt(berlinSundayNight, at("2027-10-31T01:30:00Z"))).toBe(true); // 02:30 CET
    expect(isOpenAt(berlinSundayNight, at("2027-10-31T03:00:00Z"))).toBe(false); // 04:00 CET
    expect(nextOpening(berlinSundayNight, at("2027-10-30T12:00:00Z"))).toEqual(
      at("2027-10-31T00:00:00Z"),
    );
  });

  it("counts each real minute of 02:00–04:00 once: 180 minutes, not 120 or 240", () => {
    expect(
      businessMinutesBetween(
        berlinSundayNight,
        at("2027-10-30T12:00:00Z"),
        at("2027-11-01T00:00:00Z"),
      ),
    ).toBe(180);
  });

  it("gives the 25-hour day 1500 minutes in a 24/7 calendar, exactly its real length", () => {
    expect(
      businessMinutesBetween(berlinAlways, at("2027-10-30T22:00:00Z"), at("2027-10-31T23:00:00Z")),
    ).toBe(1500);
  });
});

describe("S7 Berlin: Friday-to-Monday across each transition weekend", () => {
  it("lands on Monday 10:00 CEST after the spring change", () => {
    // Friday 16:00 CET (15:00Z) + 120: 60 on Friday, Monday 09:00 CEST (07:00Z) + 60.
    expect(addBusinessMinutes(berlinOffice, at("2027-03-26T15:00:00Z"), 120)).toEqual(
      at("2027-03-29T08:00:00Z"),
    );
  });

  it("lands on Monday 10:00 CET after the autumn change", () => {
    // Friday 16:00 CEST (14:00Z) + 120: 60 on Friday, Monday 09:00 CET (08:00Z) + 60.
    expect(addBusinessMinutes(berlinOffice, at("2027-10-29T14:00:00Z"), 120)).toEqual(
      at("2027-11-01T09:00:00Z"),
    );
  });

  it("counts the same two weekends as 120 minutes each way", () => {
    expect(
      businessMinutesBetween(berlinOffice, at("2027-03-26T15:00:00Z"), at("2027-03-29T08:00:00Z")),
    ).toBe(120);
    expect(
      businessMinutesBetween(berlinOffice, at("2027-10-29T14:00:00Z"), at("2027-11-01T09:00:00Z")),
    ).toBe(120);
  });
});

describe("S8 a night shift across local midnight", () => {
  // Validation refuses an interval that crosses midnight (S11); the shift is
  // two intervals, Monday 22:00–24:00 and Tuesday 00:00–06:00.
  const nightShift = calendar({
    timeZone: "Europe/Berlin",
    weekly: { mon: [[1320, 1440]], tue: [[0, 360]] },
  });

  it("runs on through midnight as one stretch", () => {
    // 2027-01-04 is a Monday; Berlin is +01:00 in January.
    expect(isOpenAt(nightShift, at("2027-01-04T22:59:59Z"))).toBe(true);
    expect(isOpenAt(nightShift, at("2027-01-04T23:00:00Z"))).toBe(true);
    expect(addBusinessMinutes(nightShift, at("2027-01-04T22:00:00Z"), 120)).toEqual(
      at("2027-01-05T00:00:00Z"),
    );
    expect(
      businessMinutesBetween(nightShift, at("2027-01-04T20:00:00Z"), at("2027-01-05T06:00:00Z")),
    ).toBe(480);
  });
});

describe("S9 zero and very large adds", () => {
  it("returns the start itself for zero minutes, open or closed", () => {
    expect(addBusinessMinutes(tehran, at("2027-01-02T07:00:00Z"), 0)).toEqual(
      at("2027-01-02T07:00:00Z"),
    );
    expect(addBusinessMinutes(tehran, at("2027-01-08T07:00:00Z"), 0)).toEqual(
      at("2027-01-08T07:00:00Z"),
    );
  });

  it("refuses a negative or non-finite budget and an invalid date", () => {
    expect(() => addBusinessMinutes(tehran, at("2027-01-02T07:00:00Z"), -1)).toThrow(RangeError);
    expect(() => addBusinessMinutes(tehran, at("2027-01-02T07:00:00Z"), Number.NaN)).toThrow(
      RangeError,
    );
    expect(() => isOpenAt(tehran, new Date(Number.NaN))).toThrow(RangeError);
  });

  it("spends 52 working weeks to the minute: Thursday 13:00 of the 52nd week", () => {
    const start = at("2027-01-02T05:30:00Z"); // Saturday 09:00
    expect(addBusinessMinutes(tehran, start, 2640 * 52)).toEqual(at("2027-12-30T09:30:00Z"));
    expect(addBusinessMinutes(tehran, start, 2640 * 52 + 1)).toEqual(at("2028-01-01T05:31:00Z"));
  });

  it("adds a year and a half in a 24/7 DST zone as plain calendar time", () => {
    const start = at("2027-01-15T10:17:00Z");
    const minutes = 548 * 1440;
    expect(addBusinessMinutes(berlinAlways, start, minutes)).toEqual(
      new Date(start.getTime() + minutes * 60_000),
    );
  });

  it("takes back a year of office time across both transitions", () => {
    const a = at("2027-01-04T08:00:00Z");
    const b = at("2028-01-04T10:00:00Z");
    const minutes = businessMinutesBetween(berlinOffice, a, b);
    expect(minutes).toBeGreaterThan(250 * 480);
    expect(addBusinessMinutes(berlinOffice, a, minutes)).toEqual(b);
  });
});

describe("S10 the 366-day horizon", () => {
  it("gives null when nothing ever opens", () => {
    const never = calendar({ timeZone: "Asia/Tehran", weekly: {} });
    expect(nextOpening(never, at("2027-01-01T00:00:00Z"))).toBeNull();
    expect(addBusinessMinutes(never, at("2027-01-01T00:00:00Z"), 1)).toBeNull();
    expect(
      businessMinutesBetween(never, at("2027-01-01T00:00:00Z"), at("2028-01-01T00:00:00Z")),
    ).toBe(0);
  });

  it("finds a special day 300 days ahead, and not one 400 days ahead", () => {
    const near = calendar({
      timeZone: "Asia/Tehran",
      weekly: {},
      holidays: [{ date: "2027-10-28", intervals: [[540, 600]] }],
    });
    expect(nextOpening(near, at("2027-01-01T00:00:00Z"))).toEqual(at("2027-10-28T05:30:00Z"));
    const far = calendar({
      timeZone: "Asia/Tehran",
      weekly: {},
      holidays: [{ date: "2028-02-05", intervals: [[540, 600]] }],
    });
    expect(nextOpening(far, at("2027-01-01T00:00:00Z"))).toBeNull();
  });
});

describe("S11 validateCalendar", () => {
  it("accepts a calendar and sorts each day's intervals", () => {
    const result = validateCalendar({
      timeZone: "Asia/Tehran",
      weekly: {
        sat: [
          [840, 1020],
          [540, 720],
        ],
      },
    });
    expect(result).toEqual({
      ok: true,
      calendar: {
        timeZone: "Asia/Tehran",
        weekly: {
          sat: [
            [540, 720],
            [840, 1020],
          ],
        },
        holidays: [],
      },
    });
  });

  it("accepts touching intervals and a whole day", () => {
    const result = validateCalendar({
      timeZone: "UTC",
      weekly: {
        mon: [
          [540, 720],
          [720, 1020],
        ],
        tue: [[0, 1440]],
      },
    });
    expect(result.ok).toBe(true);
  });

  it("refuses an interval that crosses midnight, or ends where it starts", () => {
    const result = validateCalendar({
      timeZone: "Europe/Berlin",
      weekly: {
        mon: [
          [1320, 360],
          [600, 600],
        ],
      },
    });
    expect(result).toEqual({
      ok: false,
      issues: [
        { code: "end_not_after_start", path: ["weekly", "mon", 0], start: 1320, end: 360 },
        { code: "end_not_after_start", path: ["weekly", "mon", 1], start: 600, end: 600 },
      ],
    });
  });

  it("refuses overlapping intervals, naming both", () => {
    const result = validateCalendar({
      timeZone: "Asia/Tehran",
      weekly: {
        sat: [
          [700, 1020],
          [540, 720],
        ],
      },
    });
    expect(result).toEqual({
      ok: false,
      issues: [
        {
          code: "overlapping_intervals",
          path: ["weekly", "sat", 0],
          overlaps: ["weekly", "sat", 1],
        },
      ],
    });
  });

  it("refuses an unknown zone and an unknown weekday", () => {
    const result = validateCalendar({ timeZone: "Mars/Olympus", weekly: { funday: [] } });
    expect(result).toEqual({
      ok: false,
      issues: [
        { code: "unknown_time_zone", path: ["timeZone"], timeZone: "Mars/Olympus" },
        { code: "unknown_weekday", path: ["weekly", "funday"], key: "funday" },
      ],
    });
  });

  it("refuses a bare offset, which is no IANA zone, and takes UTC and Etc zones", () => {
    expect(validateCalendar({ timeZone: "+03:30", weekly: {} })).toEqual({
      ok: false,
      issues: [{ code: "unknown_time_zone", path: ["timeZone"], timeZone: "+03:30" }],
    });
    expect(validateCalendar({ timeZone: "UTC", weekly: {} }).ok).toBe(true);
    expect(validateCalendar({ timeZone: "Etc/GMT-3", weekly: {} }).ok).toBe(true);
  });

  it("refuses minutes out of range or not whole", () => {
    const result = validateCalendar({
      timeZone: "UTC",
      weekly: {
        mon: [
          [-1, 60],
          [60, 1441],
          [1.5, 90],
        ],
      },
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues).toEqual([
      { code: "minute_out_of_range", path: ["weekly", "mon", 0, 0], value: -1 },
      { code: "minute_out_of_range", path: ["weekly", "mon", 1, 1], value: 1441 },
      { code: "minute_out_of_range", path: ["weekly", "mon", 2, 0], value: 1.5 },
    ]);
  });

  it("refuses an impossible date, a repeated date and bad special-day hours", () => {
    const result = validateCalendar({
      timeZone: "UTC",
      weekly: {},
      holidays: [
        { date: "2027-02-30" },
        { date: "2027-03-21" },
        { date: "2027-03-21", intervals: [[600, 720]] },
        { date: "2027-03-24", intervals: [[720, 600]] },
        "2027-04-01",
      ],
    });
    expect(!result.ok && result.issues).toEqual([
      { code: "invalid_date", path: ["holidays", 0, "date"], value: "2027-02-30" },
      { code: "duplicate_date", path: ["holidays", 2, "date"], date: "2027-03-21" },
      {
        code: "end_not_after_start",
        path: ["holidays", 3, "intervals", 0],
        start: 720,
        end: 600,
      },
      { code: "malformed", path: ["holidays", 4], expected: "{ date, intervals? }" },
    ]);
  });

  it("returns a typed issue for input of the wrong shape, never throwing", () => {
    expect(validateCalendar(null)).toEqual({
      ok: false,
      issues: [{ code: "malformed", path: [], expected: "an object" }],
    });
    const result = validateCalendar({ timeZone: 3, weekly: { mon: "9-5" } });
    expect(!result.ok && result.issues.map((issue) => issue.code)).toEqual([
      "malformed",
      "malformed",
    ]);
  });
});

describe("S12 a seeded property loop", () => {
  /** mulberry32: a small deterministic generator, so a failure reproduces. */
  function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Whether an instant is open, read from Intl's own wall-clock parts: none of
   * the offset arithmetic under test is used here.
   */
  function oracleOpen(cal: BusinessCalendar, instant: Date): boolean {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: cal.timeZone,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(instant);
    const part = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((p) => p.type === type)?.value ?? "";
    const date = `${part("year")}-${part("month")}-${part("day")}`;
    const weekday = part("weekday").toLowerCase().slice(0, 3) as (typeof WEEKDAYS)[number];
    const minuteOfDay =
      Number(part("hour")) * 60 +
      Number(part("minute")) +
      (Number(part("second")) + (instant.getTime() % 1000) / 1000) / 60;
    const exception = cal.holidays?.find((holiday) => holiday.date === date);
    const intervals = exception ? (exception.intervals ?? []) : (cal.weekly[weekday] ?? []);
    return intervals.some(([start, end]) => minuteOfDay >= start && minuteOfDay < end);
  }

  const withHolidays = calendar({
    timeZone: "Europe/Berlin",
    weekly: berlinOffice.weekly,
    holidays: [{ date: "2027-03-29" }, { date: "2027-11-01", intervals: [[600, 660]] }],
  });
  const cases: [string, BusinessCalendar][] = [
    ["Tehran", tehran],
    ["Berlin office", berlinOffice],
    ["Berlin Sunday night", berlinSundayNight],
    ["Berlin with holidays", withHolidays],
    ["Berlin 24/7", berlinAlways],
  ];
  const from = Date.parse("2027-01-01T00:00:00Z");
  const year = 365 * 86_400_000;
  const halfHour = 1_800_000;

  it.each(cases)("%s: every function agrees with the others and with the oracle", (_, cal) => {
    const next = random(1834);
    const draw = (): number => {
      const ms = from + Math.floor(next() * year);
      // A third of the draws snap to a half-hour, where intervals start and end.
      return next() < 1 / 3 ? Math.floor(ms / halfHour) * halfHour : ms;
    };
    for (let i = 0; i < 250; i++) {
      const a = draw();
      const b = next() < 0.5 ? draw() : a + Math.floor(next() * 21 * 86_400_000);
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      const loDate = new Date(lo);
      const hiDate = new Date(hi);
      const label = `${loDate.toISOString()} → ${hiDate.toISOString()}`;

      expect(isOpenAt(cal, loDate), `oracle at ${label}`).toBe(oracleOpen(cal, loDate));

      const minutes = businessMinutesBetween(cal, loDate, hiDate);
      expect(minutes, label).toBeGreaterThanOrEqual(0);
      expect(minutes, label).toBeLessThanOrEqual((hi - lo) / 60_000);
      expect(businessMinutesBetween(cal, hiDate, loDate) + minutes, label).toBe(0);
      if (minutes === 0) expect(businessMinutesBetween(cal, hiDate, loDate), label).toBe(0);
      if (cal === berlinAlways) expect(minutes * 60_000, label).toBeCloseTo(hi - lo, 3);

      // The identity: adding the minutes between lands on b, aligned to opening.
      const landed = addBusinessMinutes(cal, loDate, minutes);
      expect(landed, label).not.toBeNull();
      if (!landed) continue;
      expect(nextOpening(cal, landed), label).toEqual(nextOpening(cal, hiDate));
      if (isOpenAt(cal, hiDate) && isOpenAt(cal, new Date(hi - 1))) {
        expect(landed, label).toEqual(hiDate);
      }

      // Splitting the range anywhere loses nothing.
      const mid = lo + Math.floor((hi - lo) / 2);
      const left = businessMinutesBetween(cal, loDate, new Date(mid));
      const right = businessMinutesBetween(cal, new Date(mid), hiDate);
      expect(Math.round((left + right) * 60_000), label).toBe(Math.round(minutes * 60_000));

      // The next opening is open, and nothing before it is.
      const opening = nextOpening(cal, loDate);
      expect(opening, label).not.toBeNull();
      if (!opening) continue;
      expect(isOpenAt(cal, opening), label).toBe(true);
      expect(businessMinutesBetween(cal, loDate, opening), label).toBe(0);
    }
  });
});
