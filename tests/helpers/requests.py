"""Fake `requests` module for scripts/update-market.py tests. No network access.

Placed on PYTHONPATH ahead of the real package (tests/helpers). At import
time it also patches `urllib.request.urlopen` (the cbonds.com fallback) and
`time.sleep`, which update-market.py uses alongside requests.

Behaviour is configured with a JSON file whose path is in FAKE_YF_CONFIG,
mapping "<TICKER>|<range>" to a spec:
  {"fail": true}          the request raises, as if the network failed
  {"no_price": true}      quote meta has no regularMarketPrice
  {"zero_price": true}    quote meta regularMarketPrice is 0
  {"empty": true}         history result contains no points
  {"points": N}           history returns only the first N generated points
  {"price": X, "prev": Y} override the generated quote price / previous close

Endpoints not listed in the config succeed with deterministic generated
data. Every requested URL is appended to FAKE_YF_REQUEST_LOG (if set) so
tests can assert which endpoints were hit. FAKE_CBONDS_FAIL=1 makes the
cbonds.com page unreachable.
"""
import json
import os
import re
import time
import urllib.request
from datetime import datetime, timezone

time.sleep = lambda *args, **kwargs: None

# 2026-01-01T00:00:00Z — fixed base so generated dates are deterministic
_BASE_TS = 1767225600

_CBONDS_HTML = (
    '<html><body><script>window.__DATA__ = {'
    '"actual_value": "82.34", "actual_date": "30\\/12\\/2026"}'
    '</script></body></html>'
)


def _config():
    path = os.environ.get("FAKE_YF_CONFIG")
    if path and os.path.exists(path):
        with open(path) as f:
            return json.load(f)
    return {}


def _log(url):
    path = os.environ.get("FAKE_YF_REQUEST_LOG")
    if path:
        with open(path, "a") as f:
            f.write(url + "\n")


class Response:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


def _seed(ticker):
    return sum(ord(c) for c in ticker)


def _points(ticker, count, interval):
    seed = _seed(ticker)
    start = round(40.0 + (seed % 50), 2)
    step = 3600 if interval == "1h" else 86400
    fmt = "%Y-%m-%dT%H:%M" if interval == "1h" else "%Y-%m-%d"
    out = []
    for i in range(count):
        dt = datetime.fromtimestamp(_BASE_TS + i * step, tz=timezone.utc)
        out.append({"date": dt.strftime(fmt), "close": round(start + i * 0.1, 2)})
    return out


def get(url, headers=None, params=None, timeout=None):
    full = url
    if params:
        full += "?" + "&".join(f"{k}={v}" for k, v in params.items())
    _log(full)
    params = params or {}
    m = re.search(r"/chart/([^/?]+)", url)
    ticker = m.group(1) if m else url
    spec = _config().get(f"{ticker}|{params.get('range', '')}", {})

    if spec.get("fail"):
        raise RuntimeError(f"fake network failure for {ticker}")

    if params.get("range") == "1d":
        # Quote endpoint: only meta is read
        meta = {"chartPreviousClose": spec.get("prev", 70.0)}
        if not spec.get("no_price"):
            price = 0 if spec.get("zero_price") else spec.get(
                "price", round(50 + (_seed(ticker) % 40) + 0.5, 2))
            meta["regularMarketPrice"] = price
        return Response({"chart": {"result": [{"meta": meta}]}})

    # History endpoint
    interval = params.get("interval", "1d")
    count = 0 if spec.get("empty") else int(spec.get(
        "points", 48 if interval == "1h" else 30))
    points = _points(ticker, count, interval)
    step = 3600 if interval == "1h" else 86400
    payload = {
        "chart": {
            "result": [{
                "timestamp": [_BASE_TS + i * step for i in range(count)],
                "indicators": {"quote": [{"close": [p["close"] for p in points]}]},
                "meta": {
                    "regularMarketPrice": points[-1]["close"] if points else None,
                    "chartPreviousClose": points[0]["close"] if points else 0,
                },
            }]
        }
    }
    return Response(payload)


class _CbondsResponse:
    def __init__(self, body):
        self._body = body.encode("utf-8")

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _urlopen(req, timeout=None):
    url = req.full_url if hasattr(req, "full_url") else str(req)
    _log(url)
    if os.environ.get("FAKE_CBONDS_FAIL") == "1":
        raise RuntimeError("fake cbonds.com failure")
    return _CbondsResponse(_CBONDS_HTML)


urllib.request.urlopen = _urlopen
