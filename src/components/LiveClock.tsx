import { useEffect, useState } from "react";
import { getT } from "../i18n";
import type { Lang } from "../types";

export function formatLocalDisplayNow(offsetMs: number): string {
  const d = new Date(Date.now() + offsetMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatDisplayDate(isoDate: string): string {
  const m = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    return `${m[3]}/${m[2]}/${m[1]}`;
  }
  return isoDate;
}

export function formatDisplayDateTime(isoOrSql: string): string {
  const trimmed = isoOrSql.trim();
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  if (m) {
    return `${m[3]}/${m[2]}/${m[1]} ${m[4]}`;
  }
  return formatDisplayDate(trimmed);
}

interface LiveClockProps {
  offsetMs: number;
  timeSource: "NTP" | "LOCAL";
  lang: Lang;
  variant?: "header" | "inline";
}

export function LiveClock({
  offsetMs,
  timeSource,
  lang,
  variant = "header",
}: LiveClockProps) {
  const [display, setDisplay] = useState(() => formatLocalDisplayNow(offsetMs));
  const t = getT(lang);

  useEffect(() => {
    setDisplay(formatLocalDisplayNow(offsetMs));
    const tick = setInterval(() => {
      setDisplay(formatLocalDisplayNow(offsetMs));
    }, 1000);
    return () => clearInterval(tick);
  }, [offsetMs]);

  if (variant === "inline") {
    return (
      <span className="font-mono text-mono-sm text-light-primary tabular-nums">
        {display}
      </span>
    );
  }

  return (
    <div
      title={timeSource === "NTP" ? t.ntpLabel : t.localTimeLabel}
      className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-light-outline-variant bg-light-surface-container-low whitespace-nowrap"
    >
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${
          timeSource === "NTP" ? "bg-success" : "bg-warning"
        }`}
        aria-hidden="true"
      />
      <span className="font-mono text-mono-md text-light-on-surface tabular-nums">
        {display}
      </span>
    </div>
  );
}
