import unittest

from compass import M5_POLICY, VERSION, ema, evaluate, sma
from sample import sample


def long_result(data):
    return next(row for row in evaluate(data)["results"] if row["side"] == "LONG")


class M5PullbackHotTests(unittest.TestCase):
    def test_versioned_policy_and_impulse_then_quiet_pullback_is_hot(self):
        data = sample()
        result = long_result(data)
        self.assertEqual(VERSION, "COMPASS_M5_TREND_V0_3_PULLBACK_HOT")
        self.assertEqual(result["status"], "HOT")
        self.assertEqual(result["baselineState"], "HOT")
        self.assertEqual(M5_POLICY["directionalTakerQuoteMultiple"], 1.4)
        self.assertNotIn(1.4, [
            bar["takerBuyQuoteVolume"] for bar in data["instruments"][0]["m5"][-6:]
        ])

    def test_ema9_breach_and_close_between_averages_can_be_hot(self):
        data = sample()
        bars = data["instruments"][0]["m5"]
        closes = [bar["close"] for bar in bars]
        e, s = ema(closes, 9)[-1], sma(closes, 21)[-1]
        last = bars[-1]
        last.update(open=(e + s) / 2 + 0.15, close=(e + s) / 2,
                    high=(e + s) / 2 + 0.3, low=(e + s) / 2 - 0.3)
        self.assertLess(last["close"], e)
        self.assertGreater(last["close"], s)
        self.assertEqual(long_result(data)["status"], "HOT")

    def test_sma21_wick_through_is_allowed_but_close_through_is_not(self):
        data = sample()
        bars = data["instruments"][0]["m5"]
        s = sma([bar["close"] for bar in bars], 21)[-1]
        bars[-1].update(open=s + 0.2, close=s + 0.05, high=s + 0.35, low=s - 0.3)
        self.assertEqual(long_result(data)["status"], "HOT")
        bars[-1].update(open=s + 0.2, close=s - 0.05, high=s + 0.35, low=s - 0.3)
        self.assertEqual(long_result(data)["status"], "OBSERVING")
        self.assertIn("M5_CLOSE_CROSSED_SMA21", long_result(data)["reasons"])

    def test_mirrored_short_uses_sell_quote_impulse(self):
        data = sample()
        instrument = data["instruments"][0]
        for field in ("m30", "m5"):
            for bar in instrument[field]:
                old = {key: bar[key] for key in ("open", "high", "low", "close")}
                bar.update(open=200-old["open"], close=200-old["close"],
                           high=200-old["low"], low=200-old["high"])
                if field == "m5":
                    bar["takerBuyQuoteVolume"] = bar["quoteVolume"] - bar["takerBuyQuoteVolume"]
        short = next(row for row in evaluate(data)["results"] if row["side"] == "SHORT")
        self.assertEqual(short["status"], "HOT")

    def test_flat_m5_slope_and_missing_stale_or_invalid_taker_data_do_not_promote(self):
        data = sample()
        bars = data["instruments"][0]["m5"]
        for bar in bars[-30:]:
            bar.update(open=105.1, high=105.3, low=104.9, close=105.1)
        bars[-1].update(open=105.1, high=105.3, low=104.9, close=105.2)
        self.assertEqual(long_result(data)["status"], "OBSERVING")
        self.assertIn("M5_INCLINATION_PENDING", long_result(data)["reasons"])

        for mutate in (
            lambda b: b.pop("takerBuyQuoteVolume"),
            lambda b: b.update(takerBuyQuoteVolume=b["quoteVolume"] + 1),
        ):
            bad = sample(); mutate(bad["instruments"][0]["m5"][-1])
            self.assertEqual(long_result(bad)["status"], "UNKNOWN")
            self.assertEqual(long_result(bad)["baselineState"], "HOT")

        stale = sample()
        from datetime import datetime, timedelta, timezone
        for bar in stale["instruments"][0]["m5"]:
            close = datetime.fromisoformat(bar["closeAt"].replace("Z", "+00:00")) - timedelta(minutes=5)
            available = datetime.fromisoformat(bar["availableAt"].replace("Z", "+00:00")) - timedelta(minutes=5)
            bar["closeAt"] = close.isoformat(timespec="milliseconds").replace("+00:00", "Z")
            bar["availableAt"] = available.isoformat(timespec="milliseconds").replace("+00:00", "Z")
        self.assertEqual(long_result(stale)["status"], "UNKNOWN")

    def test_absent_impulse_and_non_dominant_flow_stay_observing(self):
        data = sample()
        for bar in data["instruments"][0]["m5"]:
            bar["takerBuyQuoteVolume"] = bar["quoteVolume"] / 2
        result = long_result(data)
        self.assertEqual(result["status"], "OBSERVING")
        self.assertIn("M5_DIRECTIONAL_IMPULSE_PENDING", result["reasons"])

    def test_m5_impulse_uses_arithmetic_mean_not_median(self):
        data = sample()
        bars = data["instruments"][0]["m5"]
        # For the impulse at 90, the 20 same-side baselines are nineteen 10s
        # and one 1000: mean 59.5, median 10. An 80 quote impulse passes 1.4x
        # the median (14), but fails 1.4x the mean (83.3).
        for index in range(70, 90):
            bars[index]["quoteVolume"] = 100
            bars[index]["takerBuyQuoteVolume"] = 10
        bars[70]["quoteVolume"] = 2_000
        bars[70]["takerBuyQuoteVolume"] = 1_000
        bars[90]["quoteVolume"] = 130
        bars[90]["takerBuyQuoteVolume"] = 80
        for index in range(91, 96):
            bars[index]["quoteVolume"] = 130
            bars[index]["takerBuyQuoteVolume"] = 15

        result = long_result(data)
        self.assertEqual(M5_POLICY["directionalTakerQuoteBaseline"],
                         "ARITHMETIC_MEAN_PRECEDING_20_CLOSED_SAME_SIDE_CANDLES")
        self.assertEqual(result["status"], "OBSERVING")
        self.assertIn("M5_DIRECTIONAL_IMPULSE_PENDING", result["reasons"])


if __name__ == "__main__":
    unittest.main()
