/**
 * Capacity calculation for the GCC airport flight tracker cards.
 *
 * A daily row is only usable for a capacity percentage when it comes from a
 * verified, completed-day count:
 *   - dated before today (UTC) — today's rows are still in progress
 *   - has a `source` — unlabelled rows may be partial OpenSky merges
 *   - not `provisional` — FR24 schedule totals are planning numbers
 *   - numeric `total`
 *
 * getCapacity(data, now) returns:
 *   null                                  — no usable row or no preConflictAvg
 *   { stale: true, lastDate }             — newest usable row is >2 days old
 *   { stale: false, pct, total, date, baseline } — fresh verified capacity
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDayMs(dateStr) {
  return Date.parse(`${dateStr}T00:00:00Z`);
}

export function getCapacity(data, now = new Date()) {
  if (!data || !data.preConflictAvg || !Array.isArray(data.daily)) return null;

  const today = now.toISOString().slice(0, 10);

  let latest = null;
  for (const row of data.daily) {
    if (!row || typeof row !== "object") continue;
    if (!row.source || row.provisional) continue;
    if (typeof row.total !== "number") continue;
    if (typeof row.date !== "string" || row.date.length < 10) continue;
    if (row.date >= today) continue; // today or future: day not complete
    if (!latest || row.date > latest.date) latest = row;
  }

  if (!latest) return null;

  const ageDays = Math.round((utcDayMs(today) - utcDayMs(latest.date)) / DAY_MS);
  if (ageDays > 2) return { stale: true, lastDate: latest.date };

  return {
    stale: false,
    pct: Math.round((latest.total / data.preConflictAvg) * 100),
    total: latest.total,
    date: latest.date,
    baseline: data.preConflictAvg,
  };
}

/** "2026-04-12" → "12 Apr 2026" (always includes the year). */
export function formatFlightDate(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** True when dateStr is the day before now (UTC). */
export function isYesterday(dateStr, now = new Date()) {
  const yesterday = new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
  return dateStr === yesterday;
}
