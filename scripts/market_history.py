"""History merge helpers for scripts/update-market.py.

Kept in a separate module so tests can exercise the merge guard by importing
it, without running the script itself.
"""
import sys


def merge_history(existing, fetched, sym):
    """Merge fetched price points into an existing history by date.

    Returns the merged list sorted by date. If merging would produce a
    shorter list than the existing history (e.g. duplicate dates collapsing),
    the existing list is kept and a warning is printed — losing known data
    is never the right response to a truncated fetch.
    """
    date_map = {e["date"]: e for e in existing}
    for e in fetched:
        date_map[e["date"]] = e
    merged = sorted(date_map.values(), key=lambda x: x["date"])
    if len(merged) < len(existing):
        print(
            f"Warning: merged history for {sym} is shorter than the existing one "
            f"({len(merged)} < {len(existing)}); keeping the existing history",
            file=sys.stderr,
        )
        return list(existing)
    return merged
