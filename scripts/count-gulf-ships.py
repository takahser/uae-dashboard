#!/usr/bin/env python3
"""Count AIS vessels in Persian Gulf + Yanbu port via aisstream.io WebSocket (60s window).

Empty coverage is reported as null, not 0: a silent stream means "no data",
never "no ships". Exits 1 (JSON-free stdout, reason on stderr, no substitution
update) when the stream errors or delivers no PositionReport at all.
"""
import asyncio, json, os, sys
from datetime import datetime, timezone

try:
    import websockets
except ImportError:
    import subprocess
    subprocess.run([sys.executable, "-m", "pip", "install", "websockets"], check=True)
    import websockets

API_KEY = os.environ.get("AISSTREAM_API_KEY", "")

# Bounding boxes: Persian Gulf + Yanbu port (Red Sea)
GULF_BBOX  = [[22.0, 48.0], [30.5, 60.5]]   # Persian Gulf
YANBU_BBOX = [[23.5, 37.5], [24.5, 38.7]]   # Yanbu, Saudi Red Sea

SAMPLE_SECONDS = int(os.environ.get("SAMPLE_SECONDS", "60"))

def in_bbox(lat, lng, bbox):
    return bbox[0][0] <= lat <= bbox[1][0] and bbox[0][1] <= lng <= bbox[1][1]

class StreamError(Exception):
    """Fatal stream problem: reason goes to stderr, no JSON to stdout."""

def new_region():
    return {"ships": set(), "tankers": set(), "saw_ship_type": False}

async def count_vessels():
    url = "wss://stream.aisstream.io/v0/stream"

    gulf = new_region()
    yanbu = new_region()
    messages_received = 0
    position_reports = 0

    subscribe = {
        "APIkey": API_KEY,
        "BoundingBoxes": [GULF_BBOX, YANBU_BBOX],
        "FilterMessageTypes": ["PositionReport"]
    }

    deadline = asyncio.get_event_loop().time() + SAMPLE_SECONDS
    try:
        async with websockets.connect(url, ping_interval=20) as ws:
            await ws.send(json.dumps(subscribe))
            while asyncio.get_event_loop().time() < deadline:
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=5)
                    messages_received += 1
                    msg = json.loads(raw)
                    if "error" in msg:
                        raise StreamError(str(msg["error"]))
                    if "Message" not in msg or "PositionReport" not in msg["Message"]:
                        continue
                    position_reports += 1
                    meta = msg.get("MetaData", {})
                    mmsi = str(meta.get("MMSI", ""))
                    if not mmsi:
                        continue
                    # ShipType is not actually sent in MetaData; only count tankers
                    # when at least one vessel in the region carried an integer type.
                    ship_type = meta.get("ShipType")
                    typed = isinstance(ship_type, int) and not isinstance(ship_type, bool)
                    lat = meta.get("latitude", meta.get("Latitude", 0))
                    lng = meta.get("longitude", meta.get("Longitude", 0))

                    for region, bbox in ((gulf, GULF_BBOX), (yanbu, YANBU_BBOX)):
                        if in_bbox(lat, lng, bbox):
                            region["ships"].add(mmsi)
                            if typed:
                                region["saw_ship_type"] = True
                                if 80 <= ship_type <= 89:
                                    region["tankers"].add(mmsi)
                except asyncio.TimeoutError:
                    continue
    except StreamError:
        raise
    except Exception as e:
        raise StreamError(str(e))

    if position_reports == 0:
        raise StreamError(f"no PositionReport received during {SAMPLE_SECONDS}s sample")

    return {
        "gulf": gulf,
        "yanbu": yanbu,
        "messages_received": messages_received,
        "position_reports": position_reports,
    }

def region_result(region):
    # No vessel in the box means the stream covered nothing there -> null, not 0.
    ships = len(region["ships"]) if region["ships"] else None
    tankers = len(region["tankers"]) if region["saw_ship_type"] else None
    return ships, tankers

async def main():
    print(f"Sampling AIS {SAMPLE_SECONDS}s — Persian Gulf + Yanbu...", file=sys.stderr)
    try:
        counts = await count_vessels()
    except StreamError as e:
        print(f"FAILED: {e}", file=sys.stderr)
        sys.exit(1)

    gulf_ships, gulf_tankers = region_result(counts["gulf"])
    yanbu_ships, yanbu_tankers = region_result(counts["yanbu"])

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    result = {
        "ships":       gulf_ships,
        "tankers":     gulf_tankers,
        "yanbu_ships":   yanbu_ships,
        "yanbu_tankers": yanbu_tankers,
        "position_reports": counts["position_reports"],
        "messages_received": counts["messages_received"],
        "sampled_at":  now,
        "sample_seconds": SAMPLE_SECONDS
    }
    print(json.dumps(result))
    print(f"Frames: {counts['messages_received']} received, {counts['position_reports']} position reports", file=sys.stderr)
    print(f"Gulf: {gulf_ships} ships / {gulf_tankers} tankers", file=sys.stderr)
    print(f"Yanbu: {yanbu_ships} ships / {yanbu_tankers} tankers", file=sys.stderr)

    # Update data-substitution.json with live Yanbu count — only when Yanbu
    # was actually covered by this sample.
    if yanbu_ships is None:
        print("Yanbu: no coverage this sample — substitution data left unchanged", file=sys.stderr)
        return

    sub_path = "public/data-substitution.json"
    try:
        sub = json.load(open(sub_path))
        sub["routes"]["yanbu"]["live_vessel_count"] = yanbu_ships
        sub["routes"]["yanbu"]["live_tanker_count"] = yanbu_tankers
        sub["routes"]["yanbu"]["sampled_at"] = now
        # Append to yanbu history (one entry per date)
        today = now[:10]
        hist = sub["routes"]["yanbu"]["history"]
        if not any(h["date"] == today for h in hist):
            hist.append({"date": today, "mbpd": None, "vessel_count": yanbu_ships, "source": "aisstream.io"})
        else:
            for h in hist:
                if h["date"] == today:
                    h["vessel_count"] = yanbu_ships
        sub["updated"] = now
        json.dump(sub, open(sub_path, "w"), indent=2)
        print(f"Updated {sub_path}", file=sys.stderr)
    except Exception as e:
        print(f"Warning: could not update substitution data: {e}", file=sys.stderr)

if __name__ == "__main__":
    asyncio.run(main())
