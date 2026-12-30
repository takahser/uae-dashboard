"""Fake `websockets` module for count-gulf-ships.py tests.

Serves the frames listed in the FAKE_AIS_FRAMES env var (JSON array of raw
message strings). Each recv() pops one frame; once the list is exhausted recv
raises asyncio.TimeoutError, simulating a silent stream until the sample
window closes. No network access.
"""
import asyncio
import json
import os

_FRAMES = json.loads(os.environ.get("FAKE_AIS_FRAMES", "[]"))


class _Connection:
    def __init__(self):
        self.sent = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def send(self, payload):
        self.sent.append(payload)

    async def recv(self):
        await asyncio.sleep(0)
        if not _FRAMES:
            raise asyncio.TimeoutError()
        return _FRAMES.pop(0)


def connect(url, **kwargs):
    return _Connection()
