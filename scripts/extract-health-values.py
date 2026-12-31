#!/usr/bin/env python3
"""
Extract current values from market/bonds/flights JSON for health history.
Outputs shell variable assignments to stdout.

Usage: eval "$(python scripts/extract-health-values.py market)"
       eval "$(python scripts/extract-health-values.py bonds)"
       eval "$(python scripts/extract-health-values.py flights)"

market   — <ID>_NEW/_OLD quote values plus <ID>_STATUS from the market status
           file (MARKET_STATUS_FILE, default /tmp/market-status.json); a
           missing file or entry reports failed.
bonds    — BONDS_NEW/_OLD plus BONDS_DATA_DATE (newest observation date).
flights  — FLIGHT_DXB_DATE / FLIGHT_AUH_DATE / FLIGHT_OTHERS_DATE, the newest
           usable daily row per airport file; "usable" matches
           src/lib/flightCapacity.js (has source, not provisional, numeric
           total, dated before today UTC). OTHERS is the oldest of DWC, MCT,
           DOH and TLV so one healthy airport cannot hide a dead one.
"""
import json, sys, os
from datetime import datetime, timezone

MARKET_STATUS_FILE = os.environ.get("MARKET_STATUS_FILE", "/tmp/market-status.json")

MARKET_SYMBOL_MAP = {
    "BZ=F": "brent",
    "CL=F": "wti",
    "NG=F": "natgas",
    "2222.SR": "aramco",
    "FRO": "frontline",
    "STNG": "stng",
    "RTX": "rtx",
    "LMT": "lmt",
    "DUBAI": "dubai",
    "OMAN": "oman",
}

def extract_market():
    try:
        data = json.load(open("public/data-market.json"))
        quotes = data.get("quotes", {})
        for symbol, source_id in MARKET_SYMBOL_MAP.items():
            quote = quotes.get(symbol, {})
            price = quote.get("price")
            prev = quote.get("previousClose")
            if price is not None:
                var = source_id.upper()
                print(f'{var}_NEW="{price}"')
                if prev is not None:
                    print(f'{var}_OLD="{prev}"')
    except Exception as e:
        print(f"# Error: {e}", file=sys.stderr)

    # Per-source fetch status written by update-market.py. A source that was
    # not really fetched (last known price preserved) is reported as failed.
    statuses = {}
    try:
        with open(MARKET_STATUS_FILE) as f:
            statuses = json.load(f)
    except Exception:
        statuses = {}
    for source_id in MARKET_SYMBOL_MAP.values():
        st = "ok" if statuses.get(source_id) == "ok" else "failed"
        print(f'{source_id.upper()}_STATUS="{st}"')

def extract_ais():
    """Extract ship counts from /tmp/gulf-ships.json (written by count-gulf-ships.py)."""
    try:
        data = json.load(open("/tmp/gulf-ships.json"))
        ships = data.get("ships")
        tankers = data.get("tankers")
        if ships is not None:
            print(f'GULF_AIS_NEW="{ships}"')
        if tankers is not None:
            # Use tankers as old_value (secondary metric, useful context)
            print(f'GULF_AIS_OLD="{tankers}"')
    except Exception as e:
        print(f"# Error: {e}", file=sys.stderr)

def extract_hormuz():
    try:
        data = json.load(open("src/data/hormuz.json"))
        if data:
            latest = data[-1]  # last entry is newest
            ships = latest.get("ships")
            tankers = latest.get("tankers")
            if ships is not None:
                print(f'HORMUZ_CHART_NEW="{ships}"')
            if tankers is not None:
                print(f'HORMUZ_CHART_OLD="{tankers}"')
    except Exception as e:
        print(f"# Error: {e}", file=sys.stderr)

def extract_bonds():
    try:
        data = json.load(open("public/data-bonds.json"))
        newest = None
        # Use US 10Y as representative
        for s in data.get("series", []):
            if s.get("id") == "DGS10":
                arr = s.get("data", [])
                if len(arr) >= 1:
                    new_val = arr[-1].get("value")
                    print(f'BONDS_NEW="{new_val}"')
                if len(arr) >= 2:
                    old_val = arr[-2].get("value")
                    print(f'BONDS_OLD="{old_val}"')
                break
        # Newest observation date across all series = real data date
        for s in data.get("series", []):
            for e in s.get("data", []):
                d = e.get("date")
                if d and (newest is None or d > newest):
                    newest = d
        if newest:
            print(f'BONDS_DATA_DATE="{newest}"')
    except Exception as e:
        print(f"# Error: {e}", file=sys.stderr)


def newest_usable_date(path):
    """Newest daily row that has a source, is not provisional, has a numeric
    total and is dated before today (UTC) — same rule as flightCapacity.js."""
    try:
        data = json.load(open(path))
    except Exception:
        return None
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    latest = None
    for row in data.get("daily", []):
        if not isinstance(row, dict):
            continue
        if not row.get("source") or row.get("provisional"):
            continue
        if not isinstance(row.get("total"), (int, float)):
            continue
        d = row.get("date")
        if not isinstance(d, str) or len(d) < 10 or d >= today:
            continue
        if latest is None or d > latest:
            latest = d
    return latest


def extract_flights():
    dxb = newest_usable_date("public/data-flights-dxb.json")
    auh = newest_usable_date("public/data-flights-auh.json")
    print(f'FLIGHT_DXB_DATE="{dxb or ""}"')
    print(f'FLIGHT_AUH_DATE="{auh or ""}"')

    others = [
        newest_usable_date(f"public/data-flights-{code}.json")
        for code in ("dwc", "mct", "doh", "tlv")
    ]
    # Oldest of the four: one healthy airport must not hide a dead one.
    others_date = min((d for d in others if d), default=None)
    if any(d is None for d in others):
        others_date = None
    print(f'FLIGHT_OTHERS_DATE="{others_date or ""}"')

if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "market":
        extract_market()
    elif mode == "bonds":
        extract_bonds()
    elif mode == "flights":
        extract_flights()
    elif mode == "ais":
        extract_ais()
        extract_hormuz()
    else:
        print("Usage: extract-health-values.py [market|bonds|flights|ais]", file=sys.stderr)
        sys.exit(1)
