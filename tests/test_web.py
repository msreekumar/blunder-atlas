"""Web app tests: TestClient with fetch_games monkeypatched (no network)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
import requests

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from blunder_atlas import web  # noqa: E402
from blunder_atlas.models import Game  # noqa: E402


def _games(n: int = 40) -> list[Game]:
    base = datetime(2026, 11, 1, 4, 0, tzinfo=timezone.utc)
    return [
        Game(
            source="chesscom", game_id=f"g{i}",
            end_time=base + timedelta(hours=i),
            color="white" if i % 2 == 0 else "black",
            result=["W", "D", "L"][i % 3],
            opponent="opp", player_rating=1800, opponent_rating=1780,
            time_class="rapid", opening="London System",
            termination="resigned", player_accuracy=80.0,
        )
        for i in range(n)
    ]


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(
        web, "fetch_games",
        lambda username, months=None, cache_dir=None: (_games(), []),
    )
    return TestClient(web.create_app(cache_dir="data/cache"))


def test_index_serves_ui(client):
    resp = client.get("/")
    assert resp.status_code == 200
    assert "Blunder Atlas" in resp.text
    assert 'id="analyze-form"' in resp.text
    assert client.get("/static/app.js").status_code == 200
    assert client.get("/static/app.css").status_code == 200


def test_analyze_happy_path(client):
    resp = client.post("/api/analyze", json={
        "username": "someplayer", "months": 12, "tz": "America/Los_Angeles",
    })
    assert resp.status_code == 200
    data = resp.json()
    assert data["player"] == "someplayer"
    assert data["games"] == 40
    assert data["sections"]["overall"][0]["n"] == 40
    assert "by_daypart_vs_expected" in data["sections"]
    assert data["mean_player_accuracy"] == 80.0


@pytest.mark.parametrize("payload", [
    {"username": "x", "months": 12},                      # too short
    {"username": "bad name!", "months": 12},              # bad characters
    {"username": "someplayer", "months": 7},              # months not allowed
    {"username": "someplayer", "months": 12, "tz": "Mars/Olympus"},
    {"months": 12},                                       # username missing
])
def test_analyze_validation_errors(client, payload):
    resp = client.post("/api/analyze", json=payload)
    assert resp.status_code == 422
    assert "error" in resp.json()


def test_analyze_unknown_user_maps_to_404(client, monkeypatch):
    def boom(username, months=None, cache_dir=None):
        response = requests.Response()
        response.status_code = 404
        raise requests.HTTPError(response=response)

    monkeypatch.setattr(web, "fetch_games", boom)
    resp = client.post("/api/analyze", json={"username": "ghostuser", "months": 12})
    assert resp.status_code == 404
    assert "ghostuser" in resp.json()["error"]


def test_analyze_no_games_maps_to_404(client, monkeypatch):
    monkeypatch.setattr(
        web, "fetch_games",
        lambda username, months=None, cache_dir=None: ([], []),
    )
    resp = client.post("/api/analyze", json={"username": "newplayer", "months": 3})
    assert resp.status_code == 404
    assert "No finished games" in resp.json()["error"]


def test_analyze_upstream_failure_maps_to_502(client, monkeypatch):
    def boom(username, months=None, cache_dir=None):
        raise requests.ConnectionError("down")

    monkeypatch.setattr(web, "fetch_games", boom)
    resp = client.post("/api/analyze", json={"username": "someplayer", "months": 12})
    assert resp.status_code == 502
    assert "error" in resp.json()
