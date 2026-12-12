"""Synthetic fixture maker; no market data or network."""
import json
import math
from datetime import datetime, timedelta, timezone

from compass import VERSION, iso


def series(cutoff, minutes, sign=1, volume=130):
    out = []
    for i in range(96):
        close_at = cutoff - timedelta(minutes=minutes * (95 - i))
        close = 100 + sign * (0.05 * i + 0.18 * math.sin(i * 2))
        prior = 100 + sign * (0.05 * (i - 1) + 0.18 * math.sin((i - 1) * 2))
        high = max(close, prior) + 0.5
        low = min(close, prior) - 0.5
        quote = 100 if i < 90 else volume
        typical = (high + low + close) / 3
        taker_buy_quote = quote * (0.78 if i == 90 and minutes == 5 else 0.5)
        out.append({"closeAt": iso(close_at), "availableAt": iso(close_at + timedelta(seconds=1)), "closed": True,
                    "open": prior, "high": high, "low": low, "close": close,
                    "baseVolume": quote / typical, "quoteVolume": quote,
                    **({"takerBuyQuoteVolume": taker_buy_quote} if minutes == 5 else {})})
    return out


def sample(now=None):
    now = now or datetime(2026, 12, 8, 13, 17, tzinfo=timezone.utc)
    m30_cutoff = datetime.fromtimestamp(int(now.timestamp() // 1800) * 1800, timezone.utc)
    m5_cutoff = datetime.fromtimestamp(int(now.timestamp() // 300) * 300, timezone.utc)
    return {"schemaVersion": 1, "modelVersion": VERSION, "snapshotId": "SYNTHETIC-SNAPSHOT-001", "evaluatedAt": iso(now),
            "snapshotAvailableAt": iso(m30_cutoff + timedelta(minutes=1)),
            "snapshotDeadlineAt": iso(m30_cutoff + timedelta(minutes=30)),
            "instruments": [{"symbol": "SYNTHUSDT", "eligibility": "ELIGIBLE", "evidenceRef": "synthetic:series-v1",
                             "eligibilityObservedAt": iso(m30_cutoff),
                             "eligibilityAvailableAt": iso(m30_cutoff + timedelta(minutes=1)),
                             "evidenceDeadlineAt": iso(m30_cutoff + timedelta(minutes=30)),
                             "m30": series(m30_cutoff, 30), "m5": series(m5_cutoff, 5)}]}


if __name__ == "__main__":
    print(json.dumps(sample(), sort_keys=True, separators=(",", ":")))
