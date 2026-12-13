from pathlib import Path

from blunder_atlas.chesscom import normalize_game
from blunder_atlas.pgn import games_from_pgn_file, games_from_pgn_text

FIXTURE = Path(__file__).parent / "fixtures" / "sample.pgn"


def test_pgn_fixture():
    games, skipped = games_from_pgn_file(FIXTURE, "Ada Example")
    assert len(games) == 2
    assert len(skipped) == 2  # wrong player + unfinished
    first, second = games
    assert (first.color, first.result) == ("white", "W")
    assert first.opening == "Caro-Kann Defense" and first.eco == "B12"
    assert first.player_rating == 1800 and first.move_count == 2
    assert (second.color, second.result) == ("black", "D")


def test_pgn_player_match_case_insensitive_and_no_guess():
    games, skipped = games_from_pgn_text(
        '[White "ada example"]\n[Black "X"]\n[Result "0-1"]\n\n1. e4 e5 0-1\n',
        "Ada Example",
    )
    assert len(games) == 1 and games[0].result == "L" and not skipped
    games, skipped = games_from_pgn_text(
        '[White "A"]\n[Black "B"]\n[Result "1-0"]\n\n1. e4 e5 1-0\n', "Ada"
    )
    assert games == [] and "neither" in skipped[0]


def _raw(**over):
    raw = {
        "url": "https://www.chess.com/game/live/123",
        "end_time": 1767225600,  # 2026-01-01T00:00:00Z
        "time_class": "rapid",
        "time_control": "600",
        "rules": "chess",
        "white": {"username": "AdaExample", "rating": 1800, "result": "win"},
        "black": {"username": "Opponent", "rating": 1900, "result": "checkmated"},
        "accuracies": {"white": 91.2, "black": 84.0},
        "pgn": (
            '[ECO "D02"]\n'
            '[ECOUrl "https://www.chess.com/openings/London-System"]\n\n'
            "1. d4 d5 2. Bf4 Nf6 1-0"
        ),
    }
    raw.update(over)
    return raw


def test_chesscom_normalize_win():
    game, reason = normalize_game(_raw(), "adaexample")
    assert reason is None and game is not None
    assert game.result == "W" and game.termination == "checkmated"
    assert game.opening == "London System" and game.eco == "D02"
    assert game.move_count == 2 and game.player_accuracy == 91.2
    assert game.opponent_rating == 1900


def test_chesscom_normalize_draw_loss_variant():
    raw = _raw()
    raw["white"] = {"username": "AdaExample", "rating": 1800, "result": "agreed"}
    raw["black"] = {"username": "Opponent", "rating": 1900, "result": "agreed"}
    game, _ = normalize_game(raw, "AdaExample")
    assert game.result == "D" and game.termination == "agreed"

    raw["white"] = {"username": "AdaExample", "rating": 1800, "result": "timeout"}
    game, _ = normalize_game(raw, "AdaExample")
    assert game.result == "L" and game.termination == "timeout"

    game, reason = normalize_game(_raw(rules="bughouse"), "AdaExample")
    assert game is None and "variant" in reason
