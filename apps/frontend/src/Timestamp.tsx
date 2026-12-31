import { useState, useEffect } from "react";
import { Text, Tooltip } from "@mantine/core";
const absolute = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const relative = new Intl.RelativeTimeFormat("en");
function elapsed(date: Date, now: number) {
  const minutes = Math.trunc((date.getTime() - now) / 60000);
  if (!minutes) return "Just now";
  if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
  if (Math.abs(minutes) < 1440)
    return relative.format(Math.trunc(minutes / 60), "hour");
  return relative.format(Math.trunc(minutes / 1440), "day");
}
export function Timestamp({
  date,
  now,
  full = false,
}: {
  date?: Date;
  now: number;
  full?: boolean;
}) {
  if (!date)
    return (
      <Text component="span" c="dimmed" inherit>
        Unknown
      </Text>
    );
  const stamp = absolute.format(date);
  const value = <time dateTime={date.toISOString()}>{elapsed(date, now)}</time>;
  return full ? (
    <>
      {value}{" "}
      <Text component="span" size="sm" c="dimmed">
        {stamp}
      </Text>
    </>
  ) : (
    <Tooltip label={stamp}>{value}</Tooltip>
  );
}

export function useMinute() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
