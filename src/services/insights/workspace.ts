import { z } from "zod";
import { easternDateTimeParts, easternWallClockToUtc } from "../../utils/easternTime";
import { easternDayKey } from "../dailyOperations/dayDocument";
import { addDays, dayToUtc, InsightsPeriodError, utcToDay, weekStart } from "./period";

export const workspaceQuery = z
  .object({
    unit: z.enum(["day", "week", "month", "year"]).default("day"),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();
type Input = z.infer<typeof workspaceQuery>;
function shift(day: string, unit: Input["unit"], n: number) {
  const d = dayToUtc(day);
  if (unit === "day" || unit === "week") return addDays(day, n * (unit === "week" ? 7 : 1));
  d.setUTCMonth(d.getUTCMonth() + n * (unit === "year" ? 12 : 1), 1);
  return utcToDay(d);
}
function instant(day: string, hour = 0, minute = 0, second = 0) {
  const [y, m, d] = day.split("-").map(Number);
  return easternWallClockToUtc(y, m, d, hour, minute, second) ?? easternWallClockToUtc(y, m, d, hour + 1, 0, 0)!;
}

export function resolveWindow({ unit, date }: Input, now: Date) {
  const today = easternDayKey(now);
  const anchor = date ?? today;
  if (
    !/^20\d{2}-/.test(anchor) ||
    !Number.isFinite(dayToUtc(anchor).getTime()) ||
    utcToDay(dayToUtc(anchor)) !== anchor ||
    anchor > today
  )
    throw new InsightsPeriodError("Choose a valid date through today.");
  const start =
    unit === "day"
      ? anchor
      : unit === "week"
        ? weekStart(anchor)
        : unit === "month"
          ? anchor.slice(0, 7) + "-01"
          : anchor.slice(0, 4) + "-01-01";
  const previous = shift(start, unit, -1);
  const next = shift(start, unit, 1);
  const active = next > today;
  const parts = easternDateTimeParts(now);
  const equivalent =
    unit === "year"
      ? previous.slice(0, 4) + today.slice(4)
      : unit === "month"
        ? previous.slice(0, 7) + today.slice(7)
        : shift(today, unit, -1);
  const clipped = utcToDay(dayToUtc(equivalent)) !== equivalent;
  const compareDay = clipped ? addDays(utcToDay(dayToUtc(equivalent)).slice(0, 7) + "-01", -1) : equivalent;
  const range = (from: string, to: string, cutoff: Date, partial: boolean) => ({
    start: from,
    end_exclusive: to,
    since: instant(from).toISOString(),
    cutoff: cutoff.toISOString(),
    partial,
  });
  return {
    unit,
    previous,
    next: active ? null : next,
    current: range(start, active ? addDays(today, 1) : next, active ? now : instant(next), active),
    prior: range(
      previous,
      active ? addDays(compareDay, 1) : start,
      active ? instant(compareDay, parts.hour, parts.minute, parts.second) : instant(start),
      active,
    ),
  };
}
export type WindowRange = ReturnType<typeof resolveWindow>["current"];
