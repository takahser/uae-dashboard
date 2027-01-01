// Pure data helpers for the Hormuz page — no React, no Leaflet, safe to import in Node.
//
// hormuz.json mixes two row kinds:
//   manual rows  — human-entered measurements (ships, oil_mbpd, status, tollPassage)
//   auto rows    — appended daily from the AIS stream, marked with `auto: true`;
//                  ships/tankers may be null ("No AIS data.") once the stream is silent
//
// Callers must not assume array order; every helper here picks by date.

export const STALE_AFTER_DAYS = 2;
const DAY_MS = 86400000;

function toUtcDayMs(dateStr) {
  const [y, m, d] = String(dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return NaN;
  return Date.UTC(y, m - 1, d);
}

function utcDayMs(now) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function byDateAsc(rows) {
  return [...rows].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
}

function byDateDesc(rows) {
  return [...rows].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

function isNumeric(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// Newest row with a measured ship count, and whether it is too old to trust.
// Null rows ("No AIS data.") are skipped. Returns null when nothing was ever measured.
export function getLatestMeasurement(rows, now = new Date()) {
  const measured = (rows || []).filter((r) => isNumeric(r.ships));
  if (!measured.length) return null;
  const latest = byDateDesc(measured)[0];
  const ageDays = Math.round((utcDayMs(now) - toUtcDayMs(latest.date)) / DAY_MS);
  return {
    date: latest.date,
    ships: latest.ships,
    tankers: isNumeric(latest.tankers) ? latest.tankers : null,
    stale: ageDays > STALE_AFTER_DAYS,
  };
}

// Newest manual oil estimate (auto rows never carry oil_mbpd). Returns null if none.
export function getLatestManualEstimate(rows) {
  const estimated = (rows || []).filter((r) => !r.auto && isNumeric(r.oil_mbpd));
  if (!estimated.length) return null;
  const latest = byDateDesc(estimated)[0];
  return { date: latest.date, oilMbpd: latest.oil_mbpd };
}

// Newest manual status row, with its tollPassage flag. Returns null if none.
export function getLatestManualStatus(rows) {
  const withStatus = (rows || []).filter((r) => !r.auto && r.status);
  if (!withStatus.length) return null;
  const latest = byDateDesc(withStatus)[0];
  return { date: latest.date, status: latest.status, tollPassage: Boolean(latest.tollPassage), ships: isNumeric(latest.ships) ? latest.ships : null };
}

// Whole UTC days from the first `critical` row to now. Counting critical rows
// would freeze once auto rows stop carrying a status, so measure the span instead.
export function getDaysSinceClosure(rows, now = new Date()) {
  const critical = (rows || []).filter((r) => !r.auto && r.status === 'critical' && r.date);
  if (!critical.length) return null;
  const first = byDateAsc(critical)[0];
  return Math.round((utcDayMs(now) - toUtcDayMs(first.date)) / DAY_MS);
}

// Status/toll transitions, compared only across manual rows that have a status —
// otherwise the first status-less auto row would emit an unlabelled event.
export function getStatusEvents(rows) {
  const withStatus = byDateAsc(rows || []).filter((r) => !r.auto && r.status);
  const events = [];
  for (let i = 1; i < withStatus.length; i++) {
    if (withStatus[i].status !== withStatus[i - 1].status) {
      events.push({ date: withStatus[i].date, type: 'status', value: withStatus[i].status });
    }
    if (withStatus[i].tollPassage && !withStatus[i - 1].tollPassage) {
      events.push({ date: withStatus[i].date, type: 'toll', value: 'toll' });
    }
  }
  const byDate = new Map();
  for (const e of events) {
    if (!byDate.has(e.date)) byDate.set(e.date, []);
    byDate.get(e.date).push(e);
  }
  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, group]) => ({ date, events: group }));
}

// Everything the page header needs, in one call. Safe with empty data.
export function summarizeHormuz(rows, now = new Date()) {
  return {
    measurement: getLatestMeasurement(rows, now),
    manualEstimate: getLatestManualEstimate(rows),
    manualStatus: getLatestManualStatus(rows),
    daysSinceClosure: getDaysSinceClosure(rows, now),
    statusEvents: getStatusEvents(rows),
  };
}
