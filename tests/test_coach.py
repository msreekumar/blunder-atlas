"""Coach-voice presentation: plain labels, strengths-first summary.

Numbers must not change — only words. Strengths are gated on real
samples; with no data there is no generic praise.
"""
from datetime import date

from blunder_atlas.coach import (coach_summary, find_strengths,
                                 metric_label, points, render_coach_html,
                                 render_glossary_html, summary_text,
                                 vs_expected)
from blunder_atlas.compare import compare_players, render_compare_html
from blunder_atlas.plan import generate_plan
from blunder_atlas.report import render_html
from blunder_atlas.space import render_space_html
from test_space import _compare_layer0, _engine, _layer0


def test_plain_language_helpers():
    assert points(51.6) == "51.6 points per 100 games"
    assert "about 9 extra points per 100 games" in vs_expected(9.3)
    assert "about 1 fewer points per 100 games" in vs_expected(-1.3)
    assert metric_label("acpl").startswith("Average move quality")
    assert metric_label("score_pct").startswith("Points scored")
    assert "hanging pieces" in metric_label("allowed_hanging_piece_per_100")
    glossary = render_glossary_html()
    assert "How to read these numbers" in glossary
    assert "Technical name: ACPL" in glossary  # jargon kept, but demoted


def test_strengths_are_number_backed():
    strengths = find_strengths(_layer0(), _engine())
    titles = [s["title"] for s in strengths]
    assert any("15:00-19:00" in t for t in titles)
    assert any("tilt" in t for t in titles)
    assert any("fight back" in t for t in titles)
    for s in strengths:
        assert "based on" in s["evidence"]


def test_no_generic_praise_without_data():
    assert find_strengths(None, None) == []
    thin = {"sections": {"overall": [
        {"label": "all games", "n": 12, "score_pct": 75.0,
         "residual_pp": 20.0}]}}
    assert find_strengths(thin, None) == []  # sample too small to claim
    summary = coach_summary(None, None)
    assert summary["strengths"] == []
    assert "good stuff first" not in summary["headline"]


def test_coach_summary_strengths_first_one_focus_accountability():
    plan = generate_plan(_layer0(), _engine(), today=date(2026, 12, 14))
    summary = coach_summary(_layer0(), _engine(), plan)
    assert summary["strengths"]
    assert "hanging pieces" in summary["focus"]["title"]
    assert "131" in summary["focus"]["evidence"]
    assert any("40 drills" in a for a in summary["weekly_actions"])
    assert "2027-01-11" in summary["accountability"]
    text = summary_text(summary)
    assert text.index("Strength") < text.index("One focus")
    assert "ACPL" not in text and " pp" not in text and "n=" not in text


def test_space_dashboard_coach_voice_and_numbers_unchanged():
    plan = generate_plan(_layer0(), _engine(), today=date(2026, 12, 14))
    snapshots = [
        {"kind": "layer0", "created_at": "2026-12-14T00:00:00",
         "label": "import", "games_count": 4090, "payload": _layer0()},
        {"kind": "motifs", "created_at": "2026-12-14T00:00:00",
         "label": "300 rapid", "games_count": 300, "payload": _engine()},
    ]
    page = render_space_html(
        {"display_name": "Hero", "sources": ["chesscom"]},
        4090, {}, snapshots, plan, [])
    assert "From your coach" in page
    assert "What's already working" in page
    assert "Your plan until 2027-01-11" in page
    assert "How to read these numbers" in page
    assert "4,090" in page and "51.6" in page  # numbers untouched
    assert "1.04" in page or "about 1.0 per 100 moves" in page
    assert ">ACPL<" not in page and "Score %" not in page
    assert "n=" not in page


def test_layer0_report_plain_labels():
    summary = _layer0()
    summary.update({"games": 4090, "timezone": "America/Los_Angeles",
                    "mean_player_accuracy": None, "accuracy_games": 0})
    for rows in summary["sections"].values():
        for r in rows:
            r.setdefault("wins", 1)
            r.setdefault("draws", 0)
            r.setdefault("losses", 1)
            r.setdefault("ci_low", 40.0)
            r.setdefault("ci_high", 60.0)
            r.setdefault("small_sample", False)
            r.setdefault("expected_pct", 50.0)
    page = render_html(summary, "Hero")
    assert "From your coach" in page
    assert "Points per 100 games" in page
    assert "Likely range" in page
    assert "Better/worse than expected" in page
    assert "Score%" not in page and "95% CI" not in page


def test_compare_plain_and_kind():
    comp = compare_players(
        "A", _compare_layer0(52.0, 55.0, 49.0, 51.0), _engine(),
        "B", _compare_layer0(51.0, 48.0, 54.0, 44.0), _engine())
    page = render_compare_html(comp)
    assert "Points scored (per 100 games)" in page
    assert "Average move quality (lower is better)" in page
    assert "room to grow" in page
    assert "How to read these numbers" in page
    assert ">ACPL<" not in page and "Score %" not in page
    assert "n=" not in page


def _row(label, n, score, residual):
    return {"label": label, "n": n, "wins": int(n * score / 100),
            "draws": 0, "losses": n - int(n * score / 100),
            "score_pct": score,
            "expected_pct": None if residual is None
            else score - residual,
            "residual_pp": residual}


def test_v013_placeholder_and_impact_focus_and_accuracy():
    from blunder_atlas.coach import focus_candidates
    layer0 = {
        "mean_player_accuracy": 87.5, "accuracy_games": 1500,
        "sections": {
            "overall": [_row("all games", 1400, 51, 1)],
            "by_daypart_vs_expected": [
                _row("19:00-23:00", 105, 45, -4.2),
                _row("02:00-06:00", 470, 49, -1.4)],
            "by_opening": [_row("Undefined", 65, 61.5, -1.7),
                           _row("Englund Gambit", 43, 37, -12.4),
                           _row("London System", 80, 58, 6)],
        }}
    coach = coach_summary(layer0, None)
    assert "Undefined" not in str(coach)
    assert any("elite" in s["title"] for s in coach["strengths"])
    assert focus_candidates(layer0)[0]["key"] == "02:00-06:00"
    assert "02:00-06:00" in coach["focus"]["title"]
    assert coach["focus"]["runner_up"]["key"] == "Englund Gambit"
