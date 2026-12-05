import type { ProductBatchDto } from "../types";

export const EXPIRY_SOON_DAYS = 30;

export type ExpiryStatus = "expired" | "expiring_soon" | "ok";

export interface FefoSlice {
  expiryDate: string | null;
  qty: number;
  status: ExpiryStatus;
}

export interface FefoPreview {
  slices: FefoSlice[];
  hasDated: boolean;
  hasExpired: boolean;
}

function formatIsoLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Returns local calendar date (YYYY-MM-DD) using the synced NTP clock offset (never UTC). */
export function getLocalTodayIso(offsetMs = 0): string {
  return formatIsoLocal(new Date(Date.now() + offsetMs));
}

/** Adds `days` to a YYYY-MM-DD local date string without UTC shift. */
export function addDaysIso(isoDate: string, days: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days);
  return formatIsoLocal(d);
}

/** Classifies a YYYY-MM-DD expiry date against local `todayIso` using `warnDays`. */
export function getExpiryStatus(
  expiryDate: string | null | undefined,
  todayIso: string,
  warnDays = EXPIRY_SOON_DAYS
): ExpiryStatus {
  if (!expiryDate) return "ok";
  const trimmed = expiryDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return "ok";
  if (trimmed < todayIso) return "expired";
  const safeDays = Number.isFinite(warnDays) && warnDays >= 1 ? Math.floor(warnDays) : EXPIRY_SOON_DAYS;
  const cutoff = addDaysIso(todayIso, safeDays);
  if (trimmed <= cutoff) return "expiring_soon";
  return "ok";
}

/** Returns true if expiryDate is already expired or expiring within `warnDays`. */
export function isExpiringOrExpired(
  expiryDate: string | null | undefined,
  todayIso: string,
  warnDays = EXPIRY_SOON_DAYS
): boolean {
  const status = getExpiryStatus(expiryDate, todayIso, warnDays);
  return status === "expired" || status === "expiring_soon";
}

/** Simulates exact FEFO deduction order (earliest expiry_date ASC first, NULL expiry last). */
export function previewFefoDeduction(
  batches: ProductBatchDto[] | undefined,
  amount: number,
  todayIso: string,
  warnDays = EXPIRY_SOON_DAYS
): FefoPreview {
  if (!batches || batches.length === 0 || amount <= 0) {
    return { slices: [], hasDated: false, hasExpired: false };
  }

  const ordered = [...batches].sort((a, b) => {
    if (a.expiry_date === null && b.expiry_date === null) return a.id - b.id;
    if (a.expiry_date === null) return 1;
    if (b.expiry_date === null) return -1;
    if (a.expiry_date !== b.expiry_date) return a.expiry_date.localeCompare(b.expiry_date);
    return a.id - b.id;
  });

  let remaining = amount;
  const slices: FefoSlice[] = [];
  let hasDated = false;
  let hasExpired = false;

  for (const b of ordered) {
    if (remaining <= 0) break;
    if (b.quantity <= 0) continue;
    const take = Math.min(remaining, b.quantity);
    const status = getExpiryStatus(b.expiry_date, todayIso, warnDays);
    if (b.expiry_date !== null) hasDated = true;
    if (status === "expired") hasExpired = true;
    slices.push({ expiryDate: b.expiry_date, qty: take, status });
    remaining -= take;
  }

  return { slices, hasDated, hasExpired };
}
