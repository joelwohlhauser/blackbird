import type { ScheduledTask } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { mFallback, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

const local = (value: string | number) =>
  DateTime.setZone(DateTime.makeUnsafe(value), DateTime.zoneMakeLocal());

const dayLabel = (date: DateTime.Zoned, now: DateTime.Zoned) =>
  DateTime.formatLocal(date, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(DateTime.toParts(date).year !== DateTime.toParts(now).year
      ? { year: "numeric" as const }
      : {}),
  });

const timeLabel = (date: DateTime.Zoned) =>
  DateTime.formatLocal(date, { hour: "numeric", minute: "2-digit" });

const isSameDay = (a: DateTime.Zoned, b: DateTime.Zoned) => {
  const x = DateTime.toParts(a);
  const y = DateTime.toParts(b);
  return x.year === y.year && x.month === y.month && x.day === y.day;
};

export function formatScheduledTaskCatchUp(
  task: Pick<ScheduledTask, "lastRunAt" | "lastRunStatus" | "lastRunCatchUp">,
  now: number,
  resolve: M = mFallback,
): string | null {
  const record = task.lastRunCatchUp;
  if (record === undefined || task.lastRunStatus === "never") return null;
  const current = local(now);
  const missedSince = local(record.missedSince);
  const count = record.missedCount;
  const countLabel = record.missedCount.toLocaleString();
  const missedDay = dayLabel(missedSince, current);
  const missedTime = timeLabel(missedSince);
  const missed =
    record.missedCount > 1
      ? resolve(
          msg`${plural(
            { count },
            {
              one: part`${{ countLabel }} missed run since ${{ day: missedDay }}`,
              other: part`${{ countLabel }} missed runs since ${{ day: missedDay }}`,
            },
          )}`,
        )
      : isSameDay(missedSince, current)
        ? resolve(msg`missed today's ${{ time: missedTime }} run`)
        : resolve(msg`missed the ${{ day: missedDay }} run`);
  if (task.lastRunStatus === "running" || task.lastRunAt === null) {
    return resolve(msg`Catching up · ${{ missed }}`);
  }
  const ranAt = local(task.lastRunAt);
  const time = timeLabel(ranAt);
  if (isSameDay(ranAt, current)) {
    return task.lastRunStatus === "failed"
      ? resolve(msg`Catch-up failed at ${{ time }} · ${{ missed }}`)
      : resolve(msg`Caught up at ${{ time }} · ${{ missed }}`);
  }
  const day = dayLabel(ranAt, current);
  return task.lastRunStatus === "failed"
    ? resolve(msg`Catch-up failed ${{ day }} at ${{ time }} · ${{ missed }}`)
    : resolve(msg`Caught up ${{ day }} at ${{ time }} · ${{ missed }}`);
}
