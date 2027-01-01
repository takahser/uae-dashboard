/**
 * Pure helpers for the market panel "last updated" label.
 */

const STALE_AFTER_MS = 5 * 60 * 1000; // 5 minutes
const SHOW_DATE_AFTER_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Format the market data timestamp for the panel header.
 *
 * @param {Date} date - when the market data was last updated
 * @param {object} [options]
 * @param {Date|number|string} [options.now] - reference time (defaults to Date.now())
 * @param {string} [options.timeZone] - IANA zone (defaults to the visitor's own zone)
 * @returns {{ text: string|null, isStale: boolean }} text is null when date is missing/invalid
 */
export function formatUpdated(date, { now, timeZone } = {}) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return { text: null, isStale: false };
  }

  const nowMs = now === undefined ? Date.now() : new Date(now).getTime();
  const ageMs = nowMs - date.getTime();
  const isStale = ageMs > STALE_AFTER_MS;

  const locale = 'en-GB';
  const tz = timeZone ? { timeZone } : {};
  // Time only, 24-hour clock, no seconds.
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', ...tz });

  if (!isStale) {
    return { text: time, isStale };
  }

  let text = `Stale — ${time}`;
  if (ageMs > SHOW_DATE_AFTER_MS) {
    // Date and time formatted separately and joined with a space —
    // a single toLocaleString would render "28 Dec, 09:33" with a comma.
    const day = date.toLocaleDateString(locale, { day: 'numeric', month: 'short', ...tz });
    text = `Stale — ${day} ${time}`;
  }
  return { text, isStale };
}
