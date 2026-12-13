#!/usr/bin/env python3
"""Compass read-only environment classifier. No network or orders."""
import argparse
import hashlib
import json
import math
import statistics
import sys
from datetime import datetime, timedelta, timezone

VERSION = "COMPASS_M5_TREND_V0_3_PULLBACK_HOT"
UTC = timezone.utc

# Versioned provisional M5 pullback tolerances. These describe classification
# geometry; they are not market-validated trading thresholds.
M5_POLICY = {
    "impulseLookbackBars": 20,
    "directionalTakerQuoteBaseline": "ARITHMETIC_MEAN_PRECEDING_20_CLOSED_SAME_SIDE_CANDLES",
    "pullbackWindowBars": 6,
    "directionalTakerQuoteMultiple": 1.40,
    "slopeLookbackIntervals": 5,
    "minimumSignedSlopeAtrPerBar": 0.025,
    "maximumSlopeDifferenceAtrPerBar": 0.10,
    "pullbackDistanceAtr": 0.25,
    "closeMustRemainBeyond": "SMA21",
}


def instant(value):
    if not isinstance(value, str) or not value.endswith("Z"):
        raise ValueError("timestamp must be UTC ISO-8601 Z")
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return dt.astimezone(UTC)


def iso(dt):
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("numeric evidence invalid")
    return float(value)


def bars(raw, minutes, cutoff, now, backfill_replay=False):
    if not isinstance(raw, list):
        raise ValueError("bars missing")
    parsed = []
    for row in raw:
        if not isinstance(row, dict):
            raise ValueError("bar invalid")
        close_at = instant(row["closeAt"])
        available_at = instant(row["availableAt"]) if not backfill_replay else None
        if row.get("closed") is not True or close_at > cutoff:
            continue
        if available_at is not None and available_at > now:
            continue
        if available_at is not None and available_at < close_at or (close_at.timestamp() % (minutes * 60)) != 0:
            raise ValueError("bar timing contradictory")
        values = {k: number(row[k]) for k in ("open", "high", "low", "close", "baseVolume", "quoteVolume")}
        if minutes == 5:
            try:
                buy_quote = number(row["takerBuyQuoteVolume"])
            except (KeyError, ValueError, TypeError):
                buy_quote = None
            values["takerBuyQuoteVolume"] = buy_quote
            values["takerBuyQuoteValid"] = buy_quote is not None and 0 <= buy_quote <= values["quoteVolume"]
        if min(values["open"], values["high"], values["low"], values["close"]) <= 0 or values["baseVolume"] < 0 or values["quoteVolume"] < 0:
            raise ValueError("bar value invalid")
        if values["low"] > min(values["open"], values["close"]) or values["high"] < max(values["open"], values["close"]):
            raise ValueError("OHLC contradictory")
        parsed.append({"closeAt": close_at, "availableAt": available_at, **values})
    if len(parsed) != 96 or parsed[-1]["closeAt"] != cutoff:
        raise ValueError("96 current closed bars required")
    if any(parsed[i]["closeAt"] != parsed[i - 1]["closeAt"] + timedelta(minutes=minutes) for i in range(1, 96)):
        raise ValueError("bars missing, duplicate or out of order")
    return parsed


def ema(values, period):
    result = [statistics.mean(values[:period])]
    alpha = 2 / (period + 1)
    for value in values[period:]:
        result.append(alpha * value + (1 - alpha) * result[-1])
    return [None] * (period - 1) + result


def sma(values, period):
    return [None] * (period - 1) + [statistics.mean(values[i - period + 1:i + 1]) for i in range(period - 1, len(values))]


def wilder(values, period):
    gains = [max(values[i] - values[i - 1], 0) for i in range(1, len(values))]
    losses = [max(values[i - 1] - values[i], 0) for i in range(1, len(values))]
    gain = statistics.mean(gains[:period])
    loss = statistics.mean(losses[:period])
    output = [None] * period
    output.append(100 if loss == 0 and gain > 0 else 50 if loss == gain == 0 else 100 - 100 / (1 + gain / loss))
    for g, l in zip(gains[period:], losses[period:]):
        gain = (gain * (period - 1) + g) / period
        loss = (loss * (period - 1) + l) / period
        output.append(100 if loss == 0 and gain > 0 else 50 if loss == gain == 0 else 100 - 100 / (1 + gain / loss))
    return output


def atr(rows, period):
    tr = [rows[0]["high"] - rows[0]["low"]]
    for i in range(1, len(rows)):
        tr.append(max(rows[i]["high"] - rows[i]["low"], abs(rows[i]["high"] - rows[i - 1]["close"]), abs(rows[i]["low"] - rows[i - 1]["close"])))
    value = statistics.mean(tr[:period])
    output = [None] * (period - 1) + [value]
    for item in tr[period:]:
        value = (value * (period - 1) + item) / period
        output.append(value)
    return output


def session_vwap(rows):
    # A candle ending exactly at 00:00 UTC opened in the prior session.
    day = (rows[-1]["closeAt"] - timedelta(minutes=30)).date()
    session = [r for r in rows if (r["closeAt"] - timedelta(minutes=30)).date() == day]
    base = sum(r["baseVolume"] for r in session)
    if base <= 0:
        raise ValueError("session VWAP unavailable")
    return sum(r["quoteVolume"] for r in session) / base


def approach(bar, average, tolerance):
    return max(bar["low"] - average, average - bar["high"], 0) <= tolerance


def sustained_volume(rows):
    baseline = statistics.median(r["quoteVolume"] for r in rows[-26:-6])
    recent = sorted((r["quoteVolume"] for r in rows[-6:]), reverse=True)[1:]
    return baseline > 0 and sum(v >= 1.2 * baseline for v in recent) >= 3


def classify_v02(m30, m5, side):
    sign = 1 if side == "LONG" else -1
    closes = [r["close"] for r in m30]
    e, s, r, a = ema(closes, 9), sma(closes, 21), wilder(closes, 7), atr(m30, 14)
    vwap = session_vwap(m30)
    if not a[-1] or not all(math.isfinite(x) for x in (e[-1], s[-1], r[-1], vwap)):
        raise ValueError("indicator evidence unavailable")
    alignment = (sign * (e[-1] - s[-1]) > 0
                 and all(sign * (e[i] - e[i - 1]) > 0 for i in (-3, -2, -1))
                 and sign * (s[-1] - s[-4]) > 0
                 and all(sign * (closes[i] - s[i]) > 0 for i in (-3, -2, -1))
                 and sign * (closes[-1] - vwap) > 0)
    lost = sign * (e[-1] - s[-1]) < 0 and all(sign * (closes[i] - s[i]) < 0 for i in (-2, -1))
    directional_rsi = r[-1] if sign == 1 else 100 - r[-1]
    distance = sign * (closes[-1] - e[-1]) / a[-1]
    stretch = directional_rsi >= 80 and distance >= 1
    volume = sustained_volume(m30)
    if stretch:
        return "COLD", ["JOINT_OVERSTRETCH"]
    if lost:
        return "COLD", ["CONFIRMED_STRUCTURE_LOSS"]
    if not volume:
        return "COLD", ["INADEQUATE_SUSTAINED_VOLUME"]
    if not alignment:
        return "OBSERVING", ["M30_CONTEXT_PENDING"]
    touched = any(approach(x, e[i], 0.25 * a[i]) and sign * (x["close"] - s[i]) > 0
                  for i, x in enumerate(m30) if i >= 92 and a[i] is not None)
    reset = touched and sign * (closes[-1] - s[-1]) > 0 and 35 <= directional_rsi <= 70 and 0 <= distance <= 1
    if not reset:
        return "OBSERVING", ["M30_RESET_PENDING"]
    m5closes = [x["close"] for x in m5]
    e5, s5, r5, a5 = ema(m5closes, 9), sma(m5closes, 21), wilder(m5closes, 7), atr(m5, 14)
    if not a5[-1]:
        raise ValueError("M5 ATR unavailable")
    touch_indices = [i for i in range(90, 96) if approach(m5[i], e5[i], 0.25 * a5[i])]
    response = bool(touch_indices) and all(sign * (m5closes[i] - s5[i]) >= 0 for i in range(touch_indices[-1] + 1, 96))
    response = response and sign * (m5closes[-1] - e5[-1]) > 0 and sign * (m5closes[-1] - s5[-1]) > 0
    response = response and sign * (m5closes[-1] - m5closes[-2]) > 0 and 0 <= sign * (m5closes[-1] - e5[-1]) / a5[-1] <= 1
    response = response and 40 <= (r5[-1] if sign == 1 else 100 - r5[-1]) <= 70
    return ("HOT", ["M30_CONTEXT_INTACT", "M30_RESET_CONFIRMED", "M5_RESPONSE_CONFIRMED"]) if response else ("OBSERVING", ["M5_RESPONSE_PENDING"])


def m5_directional_quote(bar, side):
    buy = bar["takerBuyQuoteVolume"]
    sell = bar["quoteVolume"] - buy
    return (buy, sell) if side == "LONG" else (sell, buy)


def classify_m5_pullback(m5, side):
    if any(not row.get("takerBuyQuoteValid") for row in m5):
        return "UNKNOWN", ["M5_DIRECTIONAL_VOLUME_UNAVAILABLE"]
    sign = 1 if side == "LONG" else -1
    closes = [row["close"] for row in m5]
    e, s, a = ema(closes, 9), sma(closes, 21), atr(m5, 14)
    if not all(a[i] and math.isfinite(x) for i, x in ((-1, e[-1]), (-1, s[-1]))):
        raise ValueError("M5 inclination evidence unavailable")
    atr_now = a[-1]
    if sign * (closes[-1] - s[-1]) <= 0:
        return "OBSERVING", ["M5_CLOSE_CROSSED_SMA21"]
    ema_slope = sign * (e[-1] - e[-6]) / (M5_POLICY["slopeLookbackIntervals"] * atr_now)
    sma_slope = sign * (s[-1] - s[-6]) / (M5_POLICY["slopeLookbackIntervals"] * atr_now)
    if min(ema_slope, sma_slope) < M5_POLICY["minimumSignedSlopeAtrPerBar"]:
        return "OBSERVING", ["M5_INCLINATION_PENDING"]
    if abs(ema_slope - sma_slope) > M5_POLICY["maximumSlopeDifferenceAtrPerBar"]:
        return "OBSERVING", ["M5_AVERAGES_NOT_PARALLEL"]
    if sign * (e[-1] - s[-1]) <= 0:
        return "OBSERVING", ["M5_AVERAGES_NOT_ORDERED"]
    # Find a directional taker-volume impulse whose same-side baseline is the
    # arithmetic mean of the preceding 20 closed M5 candles. The current pullback candle need not be
    # an impulse. The touch must occur after that impulse and within 6 closes.
    impulse_indices = []
    first_candidate = max(20, len(m5) - M5_POLICY["pullbackWindowBars"] - 20)
    for i in range(first_candidate, len(m5)):
        directional, opposite = m5_directional_quote(m5[i], side)
        baseline = statistics.mean(m5_directional_quote(m5[j], side)[0] for j in range(i - 20, i))
        if baseline > 0 and directional > opposite and directional >= M5_POLICY["directionalTakerQuoteMultiple"] * baseline:
            impulse_indices.append(i)
    if not impulse_indices:
        return "OBSERVING", ["M5_DIRECTIONAL_IMPULSE_PENDING"]

    latest_touch = None
    start = max(20, len(m5) - M5_POLICY["pullbackWindowBars"])
    for i in range(start, len(m5)):
        if not a[i]:
            continue
        touched = approach(m5[i], e[i], M5_POLICY["pullbackDistanceAtr"] * a[i]) \
            or approach(m5[i], s[i], M5_POLICY["pullbackDistanceAtr"] * a[i])
        if touched and any(0 <= i - impulse <= M5_POLICY["pullbackWindowBars"] for impulse in impulse_indices):
            latest_touch = i
    if latest_touch is None:
        return "OBSERVING", ["M5_PULLBACK_PENDING"]
    return "HOT", ["M30_CONTEXT_INTACT", "M30_RESET_CONFIRMED", "M5_DIRECTIONAL_IMPULSE_CONFIRMED",
                   "M5_PULLBACK_CONFIRMED", "M5_EMA9_SMA21_ALIGNMENT_CONFIRMED"]


def classify(m30, m5, side):
    # Preserve M30 context, sustained-volume, liquidity/eligibility boundaries,
    # and the old evaluator for same-evidence 24-hour comparison.
    legacy_state, legacy_reasons = classify_v02(m30, m5, side)
    if legacy_state == "COLD" and any(reason in legacy_reasons for reason in
            ("JOINT_OVERSTRETCH", "CONFIRMED_STRUCTURE_LOSS", "INADEQUATE_SUSTAINED_VOLUME")):
        return legacy_state, legacy_reasons, legacy_state, legacy_reasons
    # Recheck the version 0.2 M30 gate, then substitute only the M5 response rule.
    m30_only = classify_v02(m30, m5, side)
    if "M30_CONTEXT_PENDING" in m30_only[1] or "M30_RESET_PENDING" in m30_only[1]:
        return m30_only[0], m30_only[1], legacy_state, legacy_reasons
    state, reasons = classify_m5_pullback(m5, side)
    return state, reasons, legacy_state, legacy_reasons


def evaluate(data, *, backfill_replay=False):
    if not isinstance(data, dict) or data.get("schemaVersion") != 1 or data.get("modelVersion") != VERSION:
        raise ValueError("unsupported input schema or model")
    now = instant(data["evaluatedAt"])
    if not isinstance(data.get("instruments"), list):
        raise ValueError("instruments must be a list")
    if not data.get("snapshotId") or not isinstance(data["snapshotId"], str):
        raise ValueError("snapshotId required")
    snapshot_available = instant(data["snapshotAvailableAt"])
    snapshot_deadline = instant(data["snapshotDeadlineAt"])
    if snapshot_available > now:
        raise ValueError("snapshot not yet available")
    cutoff30 = datetime.fromtimestamp(math.floor(now.timestamp() / 1800) * 1800, UTC)
    cutoff5 = datetime.fromtimestamp(math.floor(now.timestamp() / 300) * 300, UTC)
    canonical_input = dict(data)
    canonical_input["instruments"] = sorted(data["instruments"], key=lambda item: item.get("symbol", "") if isinstance(item, dict) else "")
    canonical = json.dumps(canonical_input, sort_keys=True, separators=(",", ":"), allow_nan=False)
    rows = []
    symbols = set()
    for item in data["instruments"]:
        if not isinstance(item, dict) or not isinstance(item.get("symbol"), str) or not item["symbol"]:
            raise ValueError("instrument symbol invalid")
        symbol = item["symbol"]
        if symbol in symbols:
            raise ValueError("duplicate instrument")
        symbols.add(symbol)
        if item.get("eligibility") != "ELIGIBLE":
            continue
        sides = (item["side"],) if backfill_replay and item.get("side") in ("LONG", "SHORT") else ("LONG", "SHORT")
        for side in sides:
            try:
                deadline = instant(item["evidenceDeadlineAt"])
                observed = instant(item["eligibilityObservedAt"])
                available = instant(item["eligibilityAvailableAt"])
                if observed > available or available > now or deadline <= now or snapshot_deadline <= now:
                    raise ValueError("evidence expired")
                m30 = bars(item["m30"], 30, cutoff30, now, backfill_replay)
                m5 = bars(item["m5"], 5, cutoff5, now, backfill_replay)
                status, reasons, baseline_status, baseline_reasons = classify(m30, m5, side)
            except (KeyError, ValueError, TypeError, IndexError) as exc:
                status, reasons = "UNKNOWN", ["REQUIRED_EVIDENCE_INVALID_OR_UNAVAILABLE"]
                baseline_status, baseline_reasons = "UNKNOWN", ["REQUIRED_EVIDENCE_INVALID_OR_UNAVAILABLE"]
                deadline = now
            expiry = min(deadline, snapshot_deadline, cutoff30 + timedelta(minutes=30))
            rows.append({"symbol": symbol, "strategy": "M5_TREND_CONTINUATION", "side": side, "status": status,
                         "reasons": reasons, "baselineVersion": "COMPASS_M5_TREND_V0_2",
                         "baselineState": baseline_status, "baselineReasons": baseline_reasons,
                         "m30CloseAt": iso(cutoff30), "m5CloseAt": iso(cutoff5),
                         "evidenceRef": item.get("evidenceRef") if isinstance(item.get("evidenceRef"), str) else None,
                         "expiresAt": iso(expiry)})
    rows.sort(key=lambda x: (x["symbol"], x["side"]))
    identity = hashlib.sha256(("BACKFILL_REPLAY:" if backfill_replay else "LIVE_EVIDENCE:").encode() + canonical.encode()).hexdigest()
    return {"schemaVersion": 1, "modelVersion": VERSION, "modelPolicy": M5_POLICY, "snapshotId": data["snapshotId"],
            "evaluationId": identity, "evaluatedAt": iso(now),
            "availabilityBasis": "BACKFILLED_RECONSTRUCTION_ORIGINAL_ARRIVAL_UNKNOWN" if backfill_replay else "RECORDED_INPUT_AVAILABILITY",
            "results": rows,
            "summary": {s: sum(row["status"] == s for row in rows) for s in ("HOT", "OBSERVING", "COLD", "UNKNOWN")}}


def main():
    parser = argparse.ArgumentParser(description="Offline Compass M5 trend continuation research evaluator")
    parser.add_argument("input", help="versioned local JSON input, or - for stdin")
    parser.add_argument("--table", action="store_true", help="readable table instead of JSON")
    args = parser.parse_args()
    try:
        if args.input == '-':
            result = evaluate(json.load(sys.stdin))
        else:
            with open(args.input, encoding="utf-8") as stream:
                result = evaluate(json.load(stream))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(json.dumps({"error": "INVALID_INPUT", "message": str(exc)}, sort_keys=True), file=sys.stderr)
        return 2
    if args.table:
        print(f"Compass {VERSION} | {result['evaluatedAt']} | snapshot {result['snapshotId']}")
        print("SYMBOL          SIDE   STATE       REASON")
        for row in result["results"]:
            print(f"{row['symbol']:<15} {row['side']:<6} {row['status']:<11} {','.join(row['reasons'])}")
        if not result["results"]:
            print("No eligible instruments in this valid snapshot.")
    else:
        print(json.dumps(result, sort_keys=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
