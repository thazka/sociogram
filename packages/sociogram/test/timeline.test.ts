import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { barRange, barsOf, itemsIn } from "../src/histogram-data.js";
import type { Bins, Range } from "../src/histogram-data.js";
import { holdsTimes, makeTimeBins, numberTicks, parseTime, spellTimes, timeTicks } from "../src/time-data.js";
import { makeBins } from "../src/histogram-data.js";
import { TimelinePlayer } from "../src/timeline-player.js";
import { TIMELINE_DEFAULTS } from "../src/timeline-settings.js";

const DAY = 86_400_000;
const utc = (...a: [number, number, number?, number?, number?, number?, number?]) => Date.UTC(a[0], a[1] - 1, a[2] ?? 1, a[3] ?? 0, a[4] ?? 0, a[5] ?? 0, a[6] ?? 0);

describe("reading times", () => {
  it("takes dates, milliseconds and ISO text, in UTC unless a zone is given", () => {
    expect(parseTime(new Date(5))).toBe(5);
    expect(parseTime(12.7)).toBe(12);
    expect(parseTime("2026-03-05")).toBe(utc(2026, 3, 5));
    expect(parseTime("2026-03-05T14:30")).toBe(utc(2026, 3, 5, 14, 30));
    expect(parseTime("2026-03-05 14:30:15.25")).toBe(utc(2026, 3, 5, 14, 30, 15, 250));
    expect(parseTime("2026-03-05T14:30:00Z")).toBe(utc(2026, 3, 5, 14, 30));
    expect(parseTime("2026-03-05T14:30+07:00")).toBe(utc(2026, 3, 5, 7, 30));
    expect(parseTime("2026-03-05T14:30-0330")).toBe(utc(2026, 3, 5, 18, 0));
    expect([parseTime("2026-03"), parseTime("2026")]).toEqual([utc(2026, 3), utc(2026, 1)]);
    expect(parseTime("1969-12-31")).toBe(-DAY);
    expect(parseTime("0050-01-01")).toBe(new Date("0050-01-01").getTime());
  });

  it("takes nothing it would have to guess, and no date that does not exist", () => {
    for (const bad of ["01/02/2026", "5 March 2026", "2026-02-30", "2026-13-01", "2026-00-10", "2026-03-05T24:00", "2026-03-05T10:60", "", "x", null, undefined, true, Number.NaN, Infinity, new Date(Number.NaN)]) {
      expect(parseTime(bad), String(bad)).toBeNaN();
    }
  });

  it("ends a range with the whole of the day, month or year it names", () => {
    expect(parseTime("2026-03-05", true)).toBe(utc(2026, 3, 6) - 1);
    expect(parseTime("2024-02", true)).toBe(utc(2024, 3) - 1);
    expect(parseTime("2026-12", true)).toBe(utc(2027, 1) - 1);
    expect(parseTime("2026", true)).toBe(utc(2027, 1) - 1);
    expect(parseTime("2026-03-05T10:00", true)).toBe(utc(2026, 3, 5, 10));
  });

  it("tells times from numbers by the first entry", () => {
    expect([holdsTimes([null, "", "2026-01-01"]), holdsTimes([new Date()]), holdsTimes([undefined, 2020]), holdsTimes([])]).toEqual([true, true, false, false]);
  });
});

describe("bars of time", () => {
  it("gives days a bar of whole days, from midnight", () => {
    const bins = makeTimeBins(["2026-03-01", "2026-03-01", "2026-03-04", "nonsense", null])!;
    expect([bins.lo, bins.hi, bins.width, bins.counts, [...bins.bar]]).toEqual([utc(2026, 3, 1), utc(2026, 3, 5) - 1, DAY, [2, 0, 0, 1], [0, 0, 3, -1, -1]]);
    expect(barRange(bins, 0, 1)).toEqual({ start: utc(2026, 3, 1), end: utc(2026, 3, 3) - 1, exclusive: false });
    expect(barsOf(bins, barRange(bins, 1, 2))).toEqual([1, 2]);
    expect(makeTimeBins(["x"])).toBeUndefined();
  });

  it("chooses the finest round length that fits in barCount", () => {
    const over = (days: number, barCount?: number) => makeTimeBins([utc(2020, 1, 1, 5, 7), utc(2020, 1, 1, 5, 7) + days * DAY], barCount === undefined ? {} : { barCount })!;
    expect(over(1).width).toBe(15 * 60_000);
    expect(over(100).width).toBe(DAY / 2);
    expect(over(200).width).toBe(DAY);
    expect(over(1000).width).toBe(7 * DAY);
    expect(over(100, 10).width).toBe(14 * DAY);
    const long = over(365 * 2000, 100);
    expect(long.width % (365 * DAY)).toBe(0);
    for (const bins of [over(1), over(100, 10), long]) expect(bins.counts.reduce((a, b) => a + b)).toBe(2);
    expect(long.counts.length).toBeLessThanOrEqual(100);
  });

  it("puts every time in the bar whose range it is in", () => {
    const values = Array.from({ length: 500 }, (_, i) => utc(2026, 1) + i * 7_654_321 + (i % 7));
    const bins = makeTimeBins(values, { barCount: 40 })!;
    bins.counts.forEach((count, bar) => {
      const items = itemsIn(bins, barRange(bins, bar, bar));
      expect(items).toHaveLength(count);
      expect(items.every((i) => bins.bar[i] === bar)).toBe(true);
    });
  });

  it("takes dataStep, customExtent and quantiles", () => {
    const week = makeTimeBins(["2026-03-01", "2026-03-20"], { dataStep: 7 * DAY })!;
    expect(week.counts).toEqual([1, 0, 1]);
    const cut = makeTimeBins(["2026-01-01", "2026-03-01", "2026-03-04"], { customExtent: [parseTime("2026-03-01"), parseTime("2026-03-02", true)] })!;
    expect([cut.counts, cut.above]).toEqual([[1, 0], false]);
    const days = Array.from({ length: 100 }, (_, i) => utc(2026, 1) + i * DAY);
    const open = makeTimeBins([...days, utc(2040, 1)], { useQuantiles: true })!;
    expect([open.above, open.counts.reduce((a, b) => a + b), new Date(open.hi).getUTCFullYear()]).toEqual([true, 101, 2026]);
    expect(makeTimeBins([0, 10_000 * DAY], { dataStep: DAY })!.counts.length).toBeLessThanOrEqual(1001);
    for (const bad of [{ dataStep: 0 }, { customExtent: [2, 1] as const }]) expect(() => makeTimeBins([1], bad)).toThrow(RangeError);
  });

  it("labels the axis at round times, with the year where it changes", () => {
    const ticks = (from: string, to: string, room: number) => timeTicks(makeTimeBins([from, to])!, room);
    const months = ticks("2025-10-10", "2026-05-02", 8);
    expect(months.map((t) => t.text)).toHaveLength(7); // November to May
    expect(months.map((t) => /20\d\d/.test(t.text))).toEqual([true, false, true, false, false, false, false]);
    expect(ticks("2000-01-01", "2026-01-01", 6).map((t) => t.text.replace(/\D/g, ""))).toEqual(["2000", "2005", "2010", "2015", "2020", "2025"]);
    // Weeks start on a Monday: March 2, 2026 is one.
    expect(ticks("2026-03-01", "2026-03-20", 4)[0]!.at).toBeCloseTo(1 / 20, 9);
    expect(ticks("2026-03-01T10:07:09.001", "2026-03-01T10:07:09.001", 4)).toHaveLength(1);
    const given = timeTicks(makeTimeBins(["2026-03-01", "2026-03-03"])!, 9, (d) => d.toISOString().slice(5, 10));
    expect(given.map((t) => [t.text, Number(t.at.toFixed(3))]).filter(([, at]) => [0, 0.333, 0.667].includes(at as number)).map(([text]) => text)).toEqual(["03-01", "03-02", "03-03"]);
  });

  it("writes a range as exactly as its bars are", () => {
    const days = makeTimeBins(["2026-03-01", "2026-03-09"])!;
    expect(spellTimes(days, barRange(days, 0, 0))).not.toMatch(/\d[:.]\d\d/); // the separator depends on the language
    const hours = makeTimeBins(["2026-03-01T01:00", "2026-03-02T09:00"])!;
    expect(spellTimes(hours, barRange(hours, 0, 0))).toMatch(/\d[:.]\d\d/);
  });

  it("labels plain numbers at round ones", () => {
    const years = makeBins([1990, 2001, 2026], { barCount: 250 })!;
    expect(numberTicks(years, 4, String).map((t) => t.text)).toEqual(["1990", "2000", "2010", "2020"]);
    expect(numberTicks(makeBins([0, 1.05], { barCount: 20 })!, 5, String).map((t) => t.text)).toEqual(["0", "0.5", "1"]);
    expect(numberTicks(makeBins([2.5, 2.5])!, 5, String)).toEqual([{ at: 0, text: "2.5" }]);
  });
});

describe("the animation", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setup(settings: Partial<typeof TIMELINE_DEFAULTS> = {}, days = 20) {
    const bins = makeTimeBins(Array.from({ length: days }, (_, i) => i * DAY))!;
    const told: string[] = [];
    const chart = {
      settings: { ...TIMELINE_DEFAULTS, ...settings },
      bins: bins as Bins | undefined,
      range: undefined as Range | undefined,
      apply: vi.fn((range: Range | undefined) => void (chart.range = range)),
      settled: () => void told.push("settled"),
    };
    const player = new TimelinePlayer(chart, (what) => void told.push(what), () => {});
    return { bins, chart, player, told, at: () => (chart.range === undefined ? undefined : barsOf(bins, chart.range)) };
  }

  it("moves a tenth of the axis along, a bar at a time, and stops at the end", () => {
    const { player, told, at } = setup();
    player.play();
    expect([at(), player.playing]).toEqual([[0, 1], true]);
    vi.advanceTimersByTime(50);
    expect(at()).toEqual([1, 2]);
    vi.advanceTimersByTime(5000);
    expect([at(), player.playing]).toEqual([[18, 19], false]);
    expect(told.filter((t) => t === "tick")).toHaveLength(18);
    expect([told[0], ...told.slice(-2)]).toEqual(["play", "pause", "settled"]);
    player.play(); // from the start again, as wide as it was
    expect(at()).toEqual([0, 1]);
  });

  it("goes on from the range there is, and pause keeps it", () => {
    const { bins, chart, player, at } = setup();
    chart.range = barRange(bins, 5, 9);
    player.play();
    vi.advanceTimersByTime(100);
    player.pause();
    vi.advanceTimersByTime(1000);
    expect(at()).toEqual([7, 11]);
    player.play();
    vi.advanceTimersByTime(50);
    expect(at()).toEqual([8, 12]);
    player.stop(); // back to before the first play
    expect([at(), player.playing]).toEqual([[5, 9], false]);
  });

  it("grows from a fixed start when cumulative", () => {
    const { player, at } = setup({ animationMode: "cumulative" });
    player.play();
    expect(at()).toEqual([0, 0]);
    vi.advanceTimersByTime(150);
    expect(at()).toEqual([0, 3]);
    vi.advanceTimersByTime(5000);
    expect(at()).toEqual([0, 19]);
    player.stop();
    expect(at()).toBeUndefined();
  });

  it("lets go when the user takes over, and a listener may stop it", () => {
    const { chart, player, told } = setup();
    player.play();
    player.interrupted();
    vi.advanceTimersByTime(1000);
    expect([player.playing, told]).toEqual([false, ["play", "pause"]]);
    const calls = chart.apply.mock.calls.length;
    player.stop(); // nothing to go back to: the user's range stays
    expect(chart.apply).toHaveBeenCalledTimes(calls);

    chart.apply.mockImplementationOnce((range) => {
      chart.range = range;
      player.pause();
    });
    player.play();
    vi.advanceTimersByTime(1000);
    expect(player.playing).toBe(false);
    chart.bins = undefined;
    player.play();
    expect(player.playing).toBe(false);
  });
});
