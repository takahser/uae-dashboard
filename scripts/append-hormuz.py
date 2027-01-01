#!/usr/bin/env python3
"""Append today's AIS vessel count to src/data/hormuz.json.

On every run — including when there is no AIS data — legacy auto-appended rows
are repaired first. Those rows hard-coded oil_mbpd/status/tollPassage constants
that were never measured, and a 0 count meant "stream empty", not "no ships".
"""
import json, os, re, sys
from datetime import datetime, timezone

gulf_file = os.environ.get("GULF_SHIPS_FILE", "/tmp/gulf-ships.json")
hormuz_file = "src/data/hormuz.json"

# Exact notes written by the old auto-append — identifies every legacy auto row.
AUTO_NOTES = re.compile(r"^AIS: \d+ vessels detected\.$")


def is_positive_int(value):
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def repair(rows):
    """Repair legacy auto-appended rows in place. Returns True if anything changed."""
    changed = False
    for row in rows:
        if row.get("auto"):
            continue
        notes = row.get("notes")
        if not isinstance(notes, str) or not AUTO_NOTES.match(notes):
            continue
        # Legacy auto row: constants were hard-coded, not measured.
        for key in ("oil_mbpd", "status", "tollPassage"):
            if key in row:
                del row[key]
                changed = True
        if row.get("auto") is not True:
            row["auto"] = True
            changed = True
        # ShipType never arrived with the stream — the 0 was never real.
        if row.get("tankers") is not None:
            row["tankers"] = None
            changed = True
        # Zero meant the stream delivered nothing, not that the Gulf was empty.
        if row.get("ships") == 0:
            row["ships"] = None
            row["notes"] = "No AIS data."
            changed = True
    return changed


def main():
    with open(hormuz_file) as f:
        data = json.load(f)

    changed = repair(data)

    try:
        with open(gulf_file) as f:
            gulf = json.load(f)
    except Exception as e:
        gulf = None
        print(f"Could not read {gulf_file}: {e}", file=sys.stderr)

    ships = (gulf or {}).get("ships")
    tankers = (gulf or {}).get("tankers")
    position_reports = (gulf or {}).get("position_reports")
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    if not (is_positive_int(ships) and is_positive_int(position_reports)):
        print("No AIS data — skipping hormuz.json append")
    elif any(e["date"] == today for e in data):
        print(f"hormuz.json already has entry for {today} — skipping")
    else:
        data.append({
            "date": today,
            "ships": ships,
            "tankers": tankers,
            "notes": f"AIS: {ships} vessels detected.",
            "auto": True
        })
        data.sort(key=lambda x: x["date"])
        changed = True
        print(f"hormuz.json: added {today} — ships={ships}, tankers={tankers}")

    if changed:
        with open(hormuz_file, "w") as f:
            json.dump(data, f, indent=2)
        print("hormuz.json written")


if __name__ == "__main__":
    main()
