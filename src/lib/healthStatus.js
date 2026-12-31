/**
 * Data-source health status for the admin page.
 *
 * Status order: an active override wins, then a recorded fetch error, then
 * the regular rules (event sources, market-closed days, staleness). The error
 * check must come before "market closed" and before the event branch, or a
 * failed source would look green on weekends and for attack data.
 */

export const colors = {
  bg: "#0A1628",
  card: "rgba(255,255,255,0.03)",
  border: "rgba(255,255,255,0.08)",
  text: "#E2E8F0",
  subtext: "#9CA3AF",
  accent: "#F59E0B",
  red: "#EF4444",
  orange: "#F59E0B",
  green: "#10B981",
  gray: "#6B7280",
};

export function relativeTime(ts, now = Date.now()) {
  if (!ts) return "never";
  const s = (now - Date.parse(ts)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  return Math.floor(s / 86400) + " days ago";
}

export function getStatus(src, now = Date.now()) {
  if (src.override && src.override.until && Date.parse(src.override.until) > now) {
    return {
      status: "override",
      dot: colors.gray,
      icon: "⚫",
      label: src.override.note || "override active",
    };
  }

  // A failure after the last success (or with no success at all) means the
  // source is dead right now, regardless of calendars or event semantics.
  if (src.last_error_at) {
    const errMs = Date.parse(src.last_error_at);
    const updMs = src.last_updated ? Date.parse(src.last_updated) : null;
    if (errMs && (!updMs || errMs > updMs)) {
      return {
        status: "error",
        dot: colors.red,
        icon: "🔴",
        label: "last error " + relativeTime(src.last_error_at, now),
      };
    }
  }

  if (src.type === "event") {
    if (!src.last_updated) {
      return { status: "never", dot: colors.red, icon: "🔴", label: "never updated" };
    }
    const ageHours = (now - Date.parse(src.last_updated)) / 3600000;
    const threshold = src.stale_after_hours || 36;
    if (ageHours < threshold) {
      return { status: "ok", dot: colors.green, icon: "🟢", label: "last update: " + relativeTime(src.last_updated, now) };
    }
    if (ageHours < 48) {
      return { status: "warning", dot: colors.orange, icon: "🟠", label: "last update: " + relativeTime(src.last_updated, now) };
    }
    return { status: "critical", dot: colors.red, icon: "🔴", label: "last update: " + relativeTime(src.last_updated, now) };
  }

  if (src.last_updated === null || src.last_updated === undefined) {
    return { status: "never", dot: colors.red, icon: "🔴", label: "never updated" };
  }

  if (src.market_hours_only === true && src.trading_days) {
    const dayUTC = new Date(now).getUTCDay();
    if (src.trading_days === "mon-fri" && (dayUTC === 0 || dayUTC === 6)) {
      return { status: "closed", dot: colors.green, icon: "🟢", label: "(market closed)" };
    }
    if (src.trading_days === "sun-thu" && (dayUTC === 5 || dayUTC === 6)) {
      return { status: "closed", dot: colors.green, icon: "🟢", label: "(market closed)" };
    }
  }

  const ageHours = (now - Date.parse(src.last_updated)) / 3600000;
  if (ageHours < src.stale_after_hours) {
    return { status: "ok", dot: colors.green, icon: "🟢", label: "ok" };
  }
  if (ageHours < 48) {
    return { status: "warning", dot: colors.orange, icon: "🟠", label: "warning" };
  }
  return { status: "critical", dot: colors.red, icon: "🔴", label: "critical" };
}
