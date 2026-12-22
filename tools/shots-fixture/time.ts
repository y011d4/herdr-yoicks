/** The fixture's "now" (ms); the browser's clock is frozen 30s after it. */
export const T0 = Date.UTC(2026, 0, 15, 9, 0, 0);
/** T0's day + `days`, at h:m UTC (the browser runs in UTC) */
export const at = (days: number, h: number, m = 0) =>
  T0 - (T0 % 86_400_000) + days * 86_400_000 + (h * 60 + m) * 60_000;
