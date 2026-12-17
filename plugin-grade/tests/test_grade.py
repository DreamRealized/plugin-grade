"""The one-number grade the scan screen shows, and the copy of a report that may leave the computer."""
import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "scripts"))

from plugin_grade import score  # noqa: E402


def rate(pct, n=10):
    return {"pct": pct, "lo": max(0, pct - 20), "hi": min(100, pct + 20), "k": round(pct * n / 100), "n": n}


def summary(models=None, listing=80, **extra):
    s = {"models": models or {}, "cases": {}, "questions": {}, "errors": [], "judges": {},
         "meta": {"run_id": "r1", "target": "widgets", "target_version": "1.0.0", "target_hash": "abc",
                  "target_path": "/Users/someone/secret/widgets", "models": list((models or {}).keys()), "judges": [],
                  "jobs": 0, "rivals": [], "started": "2026-12-16T10:00:00", "finished": "2026-12-16T10:05:00",
                  "stopped": False, "options": {"only": ["geo"], "split": "all", "tag": ""}}}
    if listing is not None:
        s["listing"] = {"score": listing, "checks": 12, "findings": []}
    s.update(extra)
    return s


class GradeTests(unittest.TestCase):
    def test_listing_only(self):
        g = score.grade(summary())
        self.assertEqual(g["overall"], 80)
        self.assertEqual(set(g["areas"]), {"listing"})
        self.assertEqual(g["band"], "good")

    def test_discovery_counts_false_triggers(self):
        g = score.grade(summary({"m": {"selection": rate(80), "false_trigger": rate(10), "flags": []}}, listing=None))
        self.assertAlmostEqual(g["areas"]["discovery"]["score"], 0.7 * 80 + 0.3 * 90)
        self.assertEqual(g["overall"], round(0.7 * 80 + 0.3 * 90))

    def test_discovery_without_off_topic_checks_is_the_pick_rate(self):
        g = score.grade(summary({"m": {"selection": rate(60), "flags": []}}, listing=None))
        self.assertEqual(g["areas"]["discovery"]["score"], 60)

    def test_area_is_the_mean_over_models_and_keeps_each_model(self):
        g = score.grade(summary({"a": {"rec_share": rate(40), "flags": []}, "b": {"rec_share": rate(80), "flags": []}}, listing=None))
        self.assertEqual(g["areas"]["recommend"]["score"], 60)
        self.assertEqual(g["areas"]["recommend"]["by_model"], {"a": 40, "b": 80})
        self.assertEqual(g["by_model"], {"a": 40, "b": 80})

    def test_benchmark_is_the_with_plugin_score_and_carries_the_lift(self):
        m = {"score": {"mean": 72.0, "half": 5.0, "n": 6}, "lift": {"mean": 30.0, "lo": 10.0, "hi": 50.0, "verdict": "gain"}, "flags": []}
        g = score.grade(summary({"m": m}, listing=None))
        self.assertEqual(g["areas"]["benchmark"]["score"], 72)
        self.assertEqual(g["areas"]["benchmark"]["lift"], 30)

    def test_weights_renormalise_over_the_areas_that_ran(self):
        g = score.grade(summary({"m": {"selection": rate(50), "flags": []}}, listing=100))
        w = score.GRADE_WEIGHTS
        self.assertEqual(g["overall"], round((w["listing"] * 100 + w["discovery"] * 50) / (w["listing"] + w["discovery"])))

    def test_bands(self):
        for value, band in ((95, "excellent"), (90, "excellent"), (89, "good"), (75, "good"), (74, "fair"), (50, "fair"), (49, "poor")):
            self.assertEqual(score.grade(summary(listing=value))["band"], band, value)

    def test_nothing_measured_is_no_grade(self):
        g = score.grade(summary(listing=None))
        self.assertIsNone(g["overall"])
        self.assertIsNone(g["band"])
        self.assertEqual(g["areas"], {})

    def test_small_samples_are_marked(self):
        g = score.grade(summary({"m": {"selection": rate(100, n=3), "flags": []}}, listing=None))
        self.assertEqual(g["areas"]["discovery"]["n"], 3)
        self.assertTrue(g["low_confidence"])
        g = score.grade(summary({"m": {"selection": rate(100, n=30), "flags": []}}, listing=None))
        self.assertFalse(g["low_confidence"])

    def test_flags_become_issues(self):
        g = score.grade(summary({"m": {"selection": rate(30), "flags": ["selection"]}}))
        self.assertIn({"area": "discovery", "model": "m", "metric": "selection"}, g["issues"])


class PublicSummaryTests(unittest.TestCase):
    """What leaves the computer: scores and the report, never prompts, case text, paths or transcripts."""

    def full(self):
        s = summary({"m": {"selection": rate(80), "false_trigger": rate(10), "errors": 1, "runs": 12, "flags": [],
                           "score": {"mean": 70.0, "half": 4.0, "n": 4}}})
        s["questions"] = {"deploy my secret project to prod": {"kind": "select", "split": "train", "by_model": {"m": {"k": 4, "n": 5}}},
                          "what is the weather": {"kind": "offtopic", "split": "holdout", "by_model": {"m": {"k": 0, "n": 5}}}}
        s["errors"] = [{"key": "k1", "model": "m", "kind": "select", "item": "q1", "error": "boom at /Users/someone/x"}]
        s["cases"] = {"w1": {"m|with": {"score": 70.0, "checks": 100.0, "rubric": 60.0, "n": 2}}}
        return s

    def test_strips_text_paths_and_error_details(self):
        p = score.public_summary(self.full())
        blob = json.dumps(p)
        for secret in ("deploy my secret project", "weather", "/Users/someone", "boom"):
            self.assertNotIn(secret, blob)
        self.assertNotIn("target_path", p["meta"])
        self.assertEqual(p["questions"], {"select": {"m": {"k": 4, "n": 5}}, "offtopic": {"m": {"k": 0, "n": 5}}})
        self.assertEqual(p["errors"], {"m": 1})

    def test_keeps_scores_grade_and_case_numbers(self):
        p = score.public_summary(self.full())
        self.assertEqual(p["models"]["m"]["selection"]["pct"], 80)
        self.assertEqual(p["cases"]["w1"]["m|with"]["score"], 70.0)
        self.assertEqual(p["grade"]["overall"], score.grade(self.full())["overall"])
        self.assertEqual(p["meta"]["target"], "widgets")
        self.assertEqual(p["version"], 1)

    def test_advice_never_goes_in_the_public_copy(self):
        # regression: advice.md cites evidence.md (questions, replies, paths) and carries diffs of plugin source
        p = score.public_summary(self.full())
        self.assertIsNone(p["advice"])
        with self.assertRaises(TypeError):
            score.public_summary(self.full(), advice="see /Users/me/plugin/SKILL.md")  # type: ignore[call-arg]

    def test_long_findings_and_labels_are_capped(self):
        s = self.full()
        s["listing"] = {"score": 50, "checks": 12, "findings": [{"id": "skill_overlap", "field": "skills", "why": "w" * 2000, "fix": "f" * 2000}] * 60}
        s["meta"]["models"] = [f"m{i}" for i in range(30)]
        s["meta"]["rivals"] = ["r" * 500] * 30
        p = score.public_summary(s)
        self.assertLessEqual(len(p["listing"]["findings"]), score.PUBLIC_MAX_FINDINGS)
        self.assertTrue(all(len(f["why"]) <= score.PUBLIC_TEXT_MAX and len(f["fix"]) <= score.PUBLIC_TEXT_MAX for f in p["listing"]["findings"]))
        self.assertLessEqual(len(p["meta"]["rivals"]), score.PUBLIC_MAX_ITEMS)
        self.assertTrue(all(len(r) <= 100 for r in p["meta"]["rivals"]))


class RoundingTests(unittest.TestCase):
    def test_halves_round_up_like_the_page(self):
        # regression: Python round() is half-to-even; the page's Math.round is half-up, so 74.5 showed as 74 and 75
        self.assertEqual(score.round_half_up(74.5), 75)
        self.assertEqual(score.round_half_up(72.5), 73)
        self.assertEqual(score.round_half_up(72.4), 72)
        g = score.grade({"models": {"m": {"selection": {"pct": 74.5, "n": 20}}}})
        self.assertEqual(g["overall"], 75)
        self.assertEqual(g["band"], "good")


if __name__ == "__main__":
    unittest.main()
