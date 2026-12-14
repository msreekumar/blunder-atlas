"""Phase 1: Lichess ingest, profile DB, snapshots, plan, compare."""
import json
from datetime import date, datetime, timezone

from blunder_atlas.compare import compare_players, head_to_head
from blunder_atlas.lichess import fetch_games, normalize_game
from blunder_atlas.models import Game
from blunder_atlas.plan import generate_plan
from blunder_atlas.profile import ProfileDB, progress_rows

LICHESS_GAME = {
    "id": "abcd1234", "rated": True, "variant": "standard",
    "speed": "rapid", "perf": "rapid",
    "createdAt": 1735689600000, "lastMoveAt": 1735690200000,
    "status": "mate", "winner": "black",
    "players": {
        "white": {"user": {"name": "Opponent", "id": "opponent"},
                  "rating": 1800,
                  "analysis": {"accuracy": 71.5}},
        "black": {"user": {"name": "Hero", "id": "hero"},
                  "rating": 1750,
                  "analysis": {"accuracy": 88.0}},
    },
    "opening": {"eco": "B12", "name": "Caro-Kann Defense: Advance"},
    "moves": "e4 c6 d4 d5 e5 Bf5",
    "clock": {"initial": 600, "increment": 5},
    "pgn": "1. e4 c6 2. d4 d5 3. e5 Bf5 0-1",
}


def test_lichess_normalize_perspective_and_fields():
    game, reason = normalize_game(LICHESS_GAME, "hero")
    assert reason is None
    assert game.source == "lichess"
    assert game.color == "black" and game.result == "W"
    assert game.opponent == "Opponent"
    assert game.player_rating == 1750 and game.opponent_rating == 1800
    assert game.time_class == "rapid"
    assert game.time_control == "600+5"
    assert game.opening == "Caro-Kann Defense: Advance"
    assert game.eco == "B12" and game.termination == "mate"
    assert game.move_count == 3
    assert game.player_accuracy == 88.0
    assert game.game_id == "https://lichess.org/abcd1234"
    assert game.end_time.tzinfo is not None


def test_lichess_skip_variant_and_absent_player():
    variant = {**LICHESS_GAME, "variant": "chess960"}
    game, reason = normalize_game(variant, "Hero")
    assert game is None and "variant" in reason
    game, reason = normalize_game(LICHESS_GAME, "Nobody")
    assert game is None and "not in game" in reason


def test_lichess_draw_and_correspondence():
    raw = {**LICHESS_GAME, "status": "draw", "speed": "correspondence"}
    raw.pop("winner")
    game, _ = normalize_game(raw, "Hero")
    assert game.result == "D" and game.time_class == "daily"


class _FakeResponse:
    status_code = 200
    headers = {}

    def __init__(self, text):
        self._text = text

    def raise_for_status(self):
        pass

    def iter_lines(self, decode_unicode=True):
        return iter(self._text.splitlines())


class _FakeSession:
    def __init__(self, text):
        self.text = text
        self.calls = []

    def get(self, url, params=None, headers=None, timeout=None,
            stream=False):
        self.calls.append((url, params, headers))
        return _FakeResponse(self.text)


def test_lichess_fetch_ndjson_and_cache(tmp_path):
    ndjson = "\n".join([json.dumps(LICHESS_GAME),
                        json.dumps({**LICHESS_GAME, "id": "efgh5678"})])
    session = _FakeSession(ndjson)
    games, skipped = fetch_games("Hero", max_games=2,
                                 cache_dir=tmp_path, session=session)
    assert len(games) == 2 and skipped == []
    url, params, headers = session.calls[0]
    assert url.endswith("/games/user/hero")
    assert params["max"] == 2 and params["pgnInJson"] == "true"
    assert headers["Accept"] == "application/x-ndjson"
    # second run hits the cache, not the network
    games2, _ = fetch_games("Hero", max_games=2, cache_dir=tmp_path,
                            session=_FakeSession(""))
    assert len(games2) == 2


def _game(game_id="g1", result="W", opponent="Opp", rating=1800):
    return Game(source="chesscom", game_id=game_id,
                end_time=datetime(2026, 1, 1, tzinfo=timezone.utc),
                color="white", result=result, opponent=opponent,
                player_rating=rating, opponent_rating=1790,
                time_class="rapid", opening="London System",
                termination="resigned", pgn="1. d4 d5 1-0")


def test_profile_db_round_trip_and_dedupe(tmp_path):
    with ProfileDB(tmp_path / "db.sqlite") as db:
        pid = db.ensure_profile("Hero", source="chesscom")
        assert db.ensure_profile("hero", source="lichess") == pid
        new, total = db.upsert_games(pid, [_game(), _game("g2", "L")])
        assert (new, total) == (2, 2)
        new, total = db.upsert_games(pid, [_game(), _game("g3", "D")])
        assert (new, total) == (1, 3)  # g1 deduped
        games = db.games(pid)
        assert [g.result for g in games] == ["W", "L", "D"] or \
            sorted(g.result for g in games) == ["D", "L", "W"]
        assert db.profile("HERO")["sources"] == ["chesscom", "lichess"]
        assert db.ratings_by_time_class(pid)["rapid"]["rating"] == 1800


def _layer0(score=51.6, n=4090):
    return {"games": n, "sections": {
        "overall": [{"label": "all games", "n": n, "wins": 1, "draws": 0,
                     "losses": 1, "score_pct": score, "ci_low": 50.0,
                     "ci_high": 53.0, "small_sample": False,
                     "expected_pct": 50.1, "residual_pp": 1.5}],
        "by_daypart_vs_expected": [
            {"label": "02:00-06:00", "n": 1239, "score_pct": 48.7,
             "residual_pp": -1.3},
            {"label": "15:00-19:00", "n": 272, "score_pct": 59.7,
             "residual_pp": 9.3}],
        "by_opening": [
            {"label": "Slav Defense", "n": 57, "score_pct": 41.2,
             "residual_pp": -8.0}],
        "after_previous": [
            {"label": "after a L", "n": 1792, "score_pct": 51.4}],
    }}


def _engine(allowed_fork=0.80):
    return {
        "games_analyzed": 300, "player_moves": 12576,
        "sections": {
            "overall": [{"label": "all moves", "moves": 12576,
                         "games": 300, "acpl": 54.0,
                         "blunders_per_100": 4.1,
                         "accuracy_est": 89.5}],
            "by_phase": [
                {"label": "middlegame", "moves": 5977, "acpl": 75.9,
                 "blunders_per_100": 6.7},
                {"label": "opening", "moves": 2995, "acpl": 26.0,
                 "blunders_per_100": 1.2}],
        },
        "conversion": {"games": 223, "score_pct": 65.5},
        "save": {"games": 220, "score_pct": 34.8},
        "motifs": {
            "total_player_moves": 12576,
            "allowed": [
                {"motif": "hanging_piece", "tagged": 131,
                 "per_100_moves": 1.04},
                {"motif": "fork", "tagged": 101,
                 "per_100_moves": allowed_fork}],
            "missed": [
                {"motif": "hanging_piece", "tagged": 73,
                 "per_100_moves": 0.58}],
        },
    }


def test_snapshot_progress_deltas(tmp_path):
    with ProfileDB(tmp_path / "db.sqlite") as db:
        pid = db.ensure_profile("Hero")
        db.add_snapshot(pid, "layer0", _layer0(),
                        created_at="2026-12-01T00:00:00+00:00")
        db.add_snapshot(pid, "motifs", _engine(),
                        created_at="2026-12-01T00:00:00+00:00")
        rows = {r["metric"]: r for r in progress_rows(db.snapshots(pid))}
        assert rows["score_pct"]["delta"] is None  # first snapshot
        assert rows["allowed_fork_per_100"]["latest"] == 0.80
        db.add_snapshot(pid, "motifs", _engine(allowed_fork=0.55),
                        created_at="2027-01-01T00:00:00+00:00")
        rows = {r["metric"]: r for r in progress_rows(db.snapshots(pid))}
        fork = rows["allowed_fork_per_100"]
        assert fork["previous"] == 0.80 and fork["latest"] == 0.55
        assert fork["delta"] == -0.25 and fork["direction"] == "improved"


def test_export_import_round_trip(tmp_path):
    with ProfileDB(tmp_path / "a.sqlite") as db:
        pid = db.ensure_profile("Hero", source="chesscom")
        db.upsert_games(pid, [_game()])
        db.add_snapshot(pid, "layer0", _layer0())
        db.save_drills(pid, [{"id": "d1", "direction": "allowed",
                              "motif": "fork"}],
                       state={"d1": {"due": "2026-12-15"}})
        db.save_plan(pid, {"primary_focus": {"title": "x"}})
        data = db.export_profile("Hero")
    assert data["schema"] == "blunder-atlas-export"
    assert len(data["games"]) == 1 and len(data["snapshots"]) == 1
    with ProfileDB(tmp_path / "b.sqlite") as db2:
        pid2 = db2.import_profile(data)
        assert len(db2.games(pid2)) == 1
        assert len(db2.snapshots(pid2)) == 1
        assert db2.drills(pid2)[0]["srs"]["due"] == "2026-12-15"
        assert db2.latest_plan(pid2)["primary_focus"]["title"] == "x"


def test_plan_rules_cite_numbers():
    plan = generate_plan(_layer0(), _engine(), today=date(2026, 12, 14))
    assert plan["primary_focus"]["title"] == "Stop allowing hanging pieces"
    assert "131 tagged" in plan["primary_focus"]["evidence"]
    assert plan["secondary_focus"]["title"] == \
        "Convert winning positions"
    assert "65.5%" in plan["secondary_focus"]["evidence"]
    assert plan["drill_quotas"][0]["drills_per_week"] == 40
    assert plan["opening_repairs"][0]["opening"] == "Slav Defense"
    assert any("02:00-06:00" in r["rule"]
               for r in plan["session_rules"])
    assert any("en prise" in item
               for item in plan["pre_move_checklist"])
    targets = {t["metric"]: t for t in plan["targets"]}
    assert targets["allowed_hanging_piece_per_100"]["to"] == 0.78
    assert targets["conversion_pct"]["to"] == 70.5
    assert plan["retest_date"] == "2027-01-11"


def test_plan_missing_data_is_honest():
    plan = generate_plan(None, None, today=date(2026, 12, 14))
    assert plan["missing_data_steps"]
    assert plan["targets"] == []
    plan = generate_plan(_layer0(), None, today=date(2026, 12, 14))
    assert any("engine" in s for s in plan["missing_data_steps"])


def _compare_layer0(score, white, black, after_loss):
    bucket = lambda label, pct, n=1000: {
        "label": label, "n": n, "wins": 0, "draws": 0, "losses": 0,
        "score_pct": pct, "ci_low": pct - 3, "ci_high": pct + 3,
        "small_sample": False, "expected_pct": 50.0,
        "residual_pp": round(pct - 50, 1)}
    return {"games": 1000, "sections": {
        "overall": [bucket("all games", score)],
        "by_color": [bucket("white", white), bucket("black", black)],
        "after_previous": [bucket("after a L", after_loss)],
        "by_opening": [bucket("London System", 55.0, n=200)],
        "by_daypart_vs_expected": [],
        "by_time_class": [bucket("rapid", score)],
        "by_termination": [],
    }}


def test_compare_similarities_differences_verdicts():
    comp = compare_players(
        "A", _compare_layer0(52.0, 55.0, 49.0, 51.0), _engine(),
        "B", _compare_layer0(51.0, 48.0, 54.0, 44.0), None)
    sim = {r["metric"] for r in comp["similarities"]}
    diff = {r["metric"] for r in comp["differences"]}
    assert "score_pct" in sim          # 52 vs 51 within tolerance
    assert "white_score_pct" in diff   # 55 vs 48
    assert "White" in " ".join(comp["verdicts"]["a_strengths"])
    assert comp["engine_compared"] is False  # B has no engine snapshot
    assert comp["engine_metrics"] == []


def test_compare_engine_when_both_exist():
    comp = compare_players(
        "A", _compare_layer0(52.0, 55.0, 49.0, 51.0), _engine(0.80),
        "B", _compare_layer0(52.0, 55.0, 49.0, 51.0), _engine(0.30))
    assert comp["engine_compared"] is True
    fork = next(r for r in comp["engine_metrics"]
                if r["metric"] == "allowed_fork_per_100")
    assert fork["better"] == "b" and fork["n_a"] == 12576


def test_head_to_head():
    games = [_game("1", "W", opponent="Rival"),
             _game("2", "L", opponent="rival"),
             _game("3", "D", opponent="Rival"),
             _game("4", "W", opponent="Other")]
    h2h = head_to_head(games, "Hero", "Rival")
    assert h2h == {"games": 3, "a_wins": 1, "draws": 1, "b_wins": 1,
                   "a_score_pct": 50.0}
    assert head_to_head(games, "Hero", "Nobody") is None
