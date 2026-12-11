"""Unit tests for nsound_forge.srs, nsound_forge.db, and session/stats Flask APIs."""

from __future__ import annotations

import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from nsound_forge.curriculum import build_all_curriculum
from nsound_forge.db import Database
from nsound_forge.main import create_app
from nsound_forge.srs import (
    LAPSE_RETRY_MINUTES,
    SrsState,
    review_item,
    select_next_item,
)


def _utc(year: int, month: int, day: int, hour: int = 12, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=timezone.utc)


def test_review_item_latency_controls_interval_and_difficulty() -> None:
    now = _utc(2026, 6, 1)

    fast = review_item(None, "item_fast", correct=True, response_ms=950, now=now)
    moderate = review_item(None, "item_mod", correct=True, response_ms=2600, now=now)
    slow = review_item(None, "item_slow", correct=True, response_ms=5400, now=now)

    assert fast.reps == 1 and moderate.reps == 1 and slow.reps == 1
    assert fast.lapses == 0 and moderate.lapses == 0 and slow.lapses == 0
    assert fast.stability > moderate.stability > slow.stability
    assert fast.due_at > moderate.due_at > slow.due_at
    assert fast.difficulty < moderate.difficulty < slow.difficulty
    assert fast.avg_response_ms == 950
    assert moderate.avg_response_ms == 2600
    assert slow.avg_response_ms == 5400


def test_review_item_lapse_resurfaces_quickly_and_penalizes_state() -> None:
    t0 = _utc(2026, 6, 1)
    passed_1 = review_item(None, "item_a", correct=True, response_ms=1100, now=t0)
    passed_2 = review_item(
        passed_1, "item_a", correct=True, response_ms=1300, now=passed_1.due_at
    )
    assert passed_2.reps == 2
    assert passed_2.stability > passed_1.stability

    t_fail = passed_2.due_at + timedelta(hours=2)
    failed = review_item(passed_2, "item_a", correct=False, response_ms=4800, now=t_fail)

    assert failed.reps == 0
    assert failed.lapses == 1
    assert failed.difficulty > passed_2.difficulty
    assert failed.stability < passed_2.stability
    assert failed.due_at == t_fail + timedelta(minutes=LAPSE_RETRY_MINUTES)
    assert failed.avg_response_ms > passed_2.avg_response_ms


def test_review_item_rejects_invalid_inputs() -> None:
    with pytest.raises(ValueError):
        review_item(None, "item_x", correct=1, response_ms=1000)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        review_item(None, "item_x", correct=True, response_ms=-10)
    with pytest.raises(ValueError):
        review_item(None, "item_x", correct=True, response_ms=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        review_item(None, "item_x", correct=True, response_ms=999_999)


def test_select_next_item_interleaves_tracks_and_prioritizes_weak_due() -> None:
    now = _utc(2026, 6, 10)
    sight_strong = (
        {"id": "s1", "tier": 1, "track": "sight"},
        SrsState("s1", due_at=now - timedelta(hours=1), difficulty=4.0, lapses=0),
    )
    ear_weak = (
        {"id": "e1", "tier": 1, "track": "ear"},
        SrsState("e1", due_at=now - timedelta(minutes=20), difficulty=8.2, lapses=3),
    )
    ear_normal = (
        {"id": "e2", "tier": 1, "track": "ear"},
        SrsState("e2", due_at=now - timedelta(hours=2), difficulty=5.0, lapses=0),
    )
    unseen_rhythm = {"id": "r1", "tier": 1, "track": "rhythm"}

    # Just practiced 'sight' -> picks due item from another track, weakest first ('e1').
    choice = select_next_item(
        due_candidates=[sight_strong, ear_normal, ear_weak],
        unseen_candidates=[unseen_rhythm],
        upcoming_candidates=[],
        recent_tracks=["sight"],
    )
    assert choice is not None
    assert choice[0]["id"] == "e1"

    # Just practiced 'ear' -> interleaves back to due 'sight' item.
    choice_2 = select_next_item(
        due_candidates=[sight_strong, ear_normal, ear_weak],
        unseen_candidates=[unseen_rhythm],
        upcoming_candidates=[],
        recent_tracks=["ear", "sight"],
    )
    assert choice_2 is not None
    assert choice_2[0]["id"] == "s1"

    # No due items -> picks unseen from least-recently practiced track ('rhythm').
    unseen_sight = {"id": "s2", "tier": 1, "track": "sight"}
    choice_3 = select_next_item(
        due_candidates=[],
        unseen_candidates=[unseen_sight, unseen_rhythm],
        upcoming_candidates=[],
        recent_tracks=["sight"],
    )
    assert choice_3 is not None
    assert choice_3[0]["id"] == "r1"
    assert choice_3[1] is None


def test_database_persistence_streak_and_weakest_items(tmp_path: Path) -> None:
    db_file = tmp_path / "nested" / "nsoundforge.db"
    db = Database(db_file)
    assert db_file.exists()

    curriculum = build_all_curriculum()
    seeded_count = db.seed_items(curriculum)
    assert seeded_count == len(curriculum)

    item_strong = curriculum[0]["id"]
    item_weak = curriculum[1]["id"]
    assert item_strong != item_weak

    # Log reviews across 3 consecutive UTC days ending 2026-06-12.
    day1 = _utc(2026, 6, 10, 9, 0)
    day2 = _utc(2026, 6, 11, 14, 30)
    day3 = _utc(2026, 6, 12, 18, 15)

    s_strong = review_item(None, item_strong, True, 1100, now=day1)
    db.record_review(item_strong, True, 1100, {"notes": [60]}, s_strong, reviewed_at=day1)

    s_weak_1 = review_item(None, item_weak, False, 5200, now=day2)
    db.record_review(item_weak, False, 5200, {"notes": [61]}, s_weak_1, reviewed_at=day2)

    s_weak_2 = review_item(s_weak_1, item_weak, False, 4900, now=day3)
    db.record_review(item_weak, False, 4900, {"notes": [62]}, s_weak_2, reviewed_at=day3)

    # Re-seeding must preserve existing SRS state and review logs.
    db.seed_items(curriculum)
    reopened = Database(db_file)
    persisted_weak = reopened.get_srs_state(item_weak)
    assert persisted_weak is not None
    assert persisted_weak.lapses == 2

    # Default daily_goal is 20 -> 1 review/day does not satisfy the streak goal yet.
    assert reopened.get_daily_goal() == 20
    stats_default = reopened.get_stats(now=day3)
    assert stats_default["daily_goal"] == 20
    assert stats_default["today_reviews"] == 1
    assert stats_default["daily_goal_met"] is False
    assert stats_default["daily_streak"] == 0

    # Lowering daily_goal to 1 makes all 3 consecutive days qualify for the streak.
    reopened.set_daily_goal(1)
    stats = reopened.get_stats(now=day3)
    assert stats["daily_goal"] == 1
    assert stats["daily_goal_met"] is True
    assert stats["daily_streak"] == 3
    assert stats["total_reviews"] == 3
    assert math.isclose(stats["accuracy"], 1.0 / 3.0, rel_tol=1e-3)
    assert stats["weakest_items"][0]["item_id"] == item_weak
    assert stats["weakest_items"][0]["lapses"] == 2
    assert stats["unlocked_tiers"] == {"sight": 1, "ear": 1, "rhythm": 1, "harmony": 1}

    # Weekly (7d) and Monthly (30d) activity windows reflect the 3 active days.
    assert len(stats["weekly_activity"]["days"]) == 7
    assert stats["weekly_activity"]["summary"]["reviews"] == 3
    assert stats["weekly_activity"]["summary"]["active_days"] == 3
    assert stats["weekly_activity"]["summary"]["days_met_goal"] == 3
    assert len(stats["monthly_activity"]["days"]) == 30
    assert stats["monthly_activity"]["summary"]["reviews"] == 3

    # Streak resets to 0 if more than 1 day has elapsed with no reviews.
    assert reopened.get_daily_streak(today=_utc(2026, 6, 15).date()) == 0


def test_flask_session_and_stats_flow(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "api_test.db")
    client = app.test_client()

    # Initial stats before any reviews.
    initial_stats = client.get("/api/stats")
    assert initial_stats.status_code == 200
    initial_data = initial_stats.get_json()
    assert initial_data["total_reviews"] == 0
    assert initial_data["daily_streak"] == 0
    assert initial_data["daily_goal"] == 20

    # Configure daily_goal and chord_window_ms via /api/settings and verify validation.
    assert client.get("/api/settings").get_json() == {
        "daily_goal": 20,
        "chord_window_ms": 450,
    }
    assert client.post("/api/settings", json={"daily_goal": 0}).status_code == 400
    assert client.post("/api/settings", json={"daily_goal": 999}).status_code == 400
    assert client.post("/api/settings", json={"daily_goal": True}).status_code == 400
    assert client.post("/api/settings", json={"chord_window_ms": 50}).status_code == 400
    assert client.post("/api/settings", json={"chord_window_ms": 2000}).status_code == 400
    assert client.post("/api/settings", json={"chord_window_ms": False}).status_code == 400
    upd_goal = client.post(
        "/api/settings", json={"daily_goal": 1, "chord_window_ms": 600}
    )
    assert upd_goal.status_code == 200
    assert upd_goal.get_json()["daily_goal"] == 1
    assert upd_goal.get_json()["chord_window_ms"] == 600

    # Fetch first exercise and answer it fluently.
    next_1 = client.get("/api/session/next")
    assert next_1.status_code == 200
    payload_1 = next_1.get_json()
    first_item = payload_1["item"]
    assert payload_1["srs"] is None
    assert payload_1["queue"]["unseen_count"] > 0

    ans_1 = client.post(
        "/api/session/answer",
        json={
            "item_id": first_item["id"],
            "correct": True,
            "response_ms": 1250,
            "user_input": {"notes": first_item["payload"]["notes"]},
        },
    )
    assert ans_1.status_code == 200
    ans_1_data = ans_1.get_json()
    assert ans_1_data["srs"]["reps"] == 1
    assert ans_1_data["srs"]["avg_response_ms"] == 1250
    assert ans_1_data["stats"]["total_reviews"] == 1
    assert ans_1_data["stats"]["today_reviews"] == 1
    assert ans_1_data["stats"]["daily_goal_met"] is True
    assert ans_1_data["stats"]["daily_streak"] == 1

    # Second prompt should interleave to a different track.
    next_2 = client.get("/api/session/next")
    assert next_2.status_code == 200
    second_item = next_2.get_json()["item"]
    assert second_item["track"] != first_item["track"]

    # Track filter works and rejects unknown tracks.
    filtered = client.get("/api/session/next?track=ear")
    assert filtered.status_code == 200
    assert filtered.get_json()["item"]["track"] == "ear"
    assert client.get("/api/session/next?track=invalid").status_code == 400

    # Answer validation errors.
    assert client.post("/api/session/answer", json={}).status_code == 400
    assert (
        client.post(
            "/api/session/answer",
            json={"item_id": "nonexistent:id", "correct": True, "response_ms": 1000},
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/session/answer",
            json={"item_id": first_item["id"], "correct": "yes", "response_ms": 1000},
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/session/answer",
            json={"item_id": first_item["id"], "correct": True, "response_ms": -5},
        ).status_code
        == 400
    )


def test_benchmark_start_finish_and_tier_unlock(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "bench_test.db")
    client = app.test_client()

    # Start Tier 1 sight benchmark -> returns shuffled pool of Tier 1 sight items.
    start_resp = client.post("/api/benchmark/start", json={"tier": 1, "track": "sight"})
    assert start_resp.status_code == 200
    start_data = start_resp.get_json()
    assert start_data["duration_s"] == 60
    assert start_data["target_crpm"] == 20
    assert start_data["clef"] == "all"
    assert len(start_data["items"]) >= 15
    assert all(i["tier"] == 1 and i["track"] == "sight" for i in start_data["items"])

    # Clef-filtered benchmark pools (treble vs bass vs invalid clef).
    treble_resp = client.post(
        "/api/benchmark/start", json={"tier": 1, "track": "sight", "clef": "treble"}
    )
    assert treble_resp.status_code == 200
    treble_data = treble_resp.get_json()
    assert treble_data["clef"] == "treble"
    assert len(treble_data["items"]) >= 8
    assert all(i["payload"]["clef"] == "treble" for i in treble_data["items"])

    bass_resp = client.post(
        "/api/benchmark/start", json={"tier": 1, "track": "sight", "clef": "bass"}
    )
    assert bass_resp.status_code == 200
    bass_data = bass_resp.get_json()
    assert bass_data["clef"] == "bass"
    assert len(bass_data["items"]) >= 4
    assert all(i["payload"]["clef"] == "bass" for i in bass_data["items"])

    # Invalid start requests & unpopulated Tier 2.
    assert client.post("/api/benchmark/start", json={"tier": 9, "track": "sight"}).status_code == 400
    assert client.post("/api/benchmark/start", json={"tier": 1, "track": "bogus"}).status_code == 400
    assert client.post("/api/benchmark/start", json={"tier": 1, "track": "sight", "clef": "alto"}).status_code == 400
    assert client.post("/api/benchmark/start", json={"tier": 2, "track": "sight"}).status_code == 404

    # 1. Too slow (15 CRPM, 93.75% acc) -> does not unlock Tier 2.
    slow_finish = client.post(
        "/api/benchmark/finish",
        json={"tier": 1, "track": "sight", "correct_count": 15, "wrong_count": 1},
    )
    assert slow_finish.status_code == 200
    slow_data = slow_finish.get_json()
    assert slow_data["passed"] is False
    assert slow_data["unlocked_next_tier"] is False
    assert slow_data["new_unlocked_tier"] == 1

    # 2. Fast enough (22 CRPM) but low accuracy (81.5% < 90%) -> does not unlock Tier 2.
    sloppy_finish = client.post(
        "/api/benchmark/finish",
        json={"tier": 1, "track": "sight", "correct_count": 22, "wrong_count": 5},
    )
    assert sloppy_finish.status_code == 200
    sloppy_data = sloppy_finish.get_json()
    assert sloppy_data["passed"] is False
    assert sloppy_data["unlocked_next_tier"] is False
    assert sloppy_data["new_unlocked_tier"] == 1

    # 3. Passes both thresholds (24 CRPM, 92.3% acc) -> unlocks Tier 2 for sight only.
    pass_finish = client.post(
        "/api/benchmark/finish",
        json={"tier": 1, "track": "sight", "correct_count": 24, "wrong_count": 2},
    )
    assert pass_finish.status_code == 200
    pass_data = pass_finish.get_json()
    assert pass_data["passed"] is True
    assert pass_data["unlocked_next_tier"] is True
    assert pass_data["new_unlocked_tier"] == 2
    assert pass_data["stats"]["unlocked_tiers"]["sight"] == 2
    assert pass_data["stats"]["unlocked_tiers"]["ear"] == 1
    assert len(pass_data["stats"]["benchmarks"]) == 3

    # Invalid finish requests.
    assert (
        client.post(
            "/api/benchmark/finish",
            json={"tier": 1, "track": "sight", "correct_count": -1, "wrong_count": 0},
        ).status_code
        == 400
    )


def test_progressive_stage_mastery_and_manual_unlock(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "stages_test.db")
    client = app.test_client()
    db: Database = app.config["DB"]

    # Initially, only Stage 1 is unlocked for every track.
    stats = client.get("/api/stats").get_json()
    assert stats["stage_progress"]["rhythm"]["unlocked_stage"] == 1
    assert stats["stage_progress"]["sight"]["unlocked_stage"] == 1

    # /api/session/next?track=sight only serves Stage 1 (treble clef).
    sight_next = client.get("/api/session/next?track=sight").get_json()
    assert sight_next["item"]["payload"]["stage"] == 1
    assert sight_next["item"]["payload"]["clef"] == "treble"

    # Master all 3 rhythm Stage 1 items (reps >= 2) -> Stage 2 unlocks automatically.
    rhythm_stage1 = [
        item
        for item in db.get_items(max_tier=1, track="rhythm")
        if item["payload"]["stage"] == 1
    ]
    assert len(rhythm_stage1) == 3

    for item in rhythm_stage1:
        for _ in range(2):
            resp = client.post(
                "/api/session/answer",
                json={"item_id": item["id"], "correct": True, "response_ms": 1100},
            )
            assert resp.status_code == 200

    stats_after = client.get("/api/stats").get_json()
    assert stats_after["stage_progress"]["rhythm"]["unlocked_stage"] == 2
    assert stats_after["stage_progress"]["rhythm"]["stages"][0]["completed"] is True

    # Manual stage unlock works and rejects unknown tracks.
    assert client.post("/api/stages/unlock", json={"track": "bogus"}).status_code == 400
    unlock_resp = client.post("/api/stages/unlock", json={"track": "sight"})
    assert unlock_resp.status_code == 200
    assert unlock_resp.get_json()["unlocked_stage"] == 2


def test_octave_batching_keeps_ten_exercises_without_shift(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "octave_batch.db")
    client = app.test_client()

    # Unlock Sight Stages 2 and 3 so both treble (C4..G5) and bass (C3..C4) items exist.
    assert client.post("/api/stages/unlock", json={"track": "sight"}).status_code == 200
    assert client.post("/api/stages/unlock", json={"track": "sight"}).status_code == 200

    # Synced to Treble (C4..C6 = 60..84): 10 exercises in a row require zero octave shifts.
    for _ in range(10):
        resp = client.get(
            "/api/session/next?track=sight&preferred_clef=treble&midi_low=60&midi_high=84"
        )
        assert resp.status_code == 200
        item = resp.get_json()["item"]
        notes = item["payload"]["notes"]
        assert min(notes) >= 60 and max(notes) <= 84, (
            f"Item {item['id']} notes {notes} fell outside synced C4..C6 range"
        )
        ans = client.post(
            "/api/session/answer",
            json={"item_id": item["id"], "correct": True, "response_ms": 1400},
        )
        assert ans.status_code == 200

    # Synced to Bass (C2..C4 = 36..60) across ALL tracks: never serve a treble
    # audio_mc item (e.g. contour C4->G4) or treble Middle C while bass items remain.
    for _ in range(3):
        bass_resp = client.get(
            "/api/session/next?preferred_clef=bass&midi_low=36&midi_high=60"
        )
        assert bass_resp.status_code == 200
        bass_item = bass_resp.get_json()["item"]
        assert bass_item["payload"]["clef"] == "bass"
        bass_notes = bass_item["payload"]["notes"]
        assert min(bass_notes) >= 36 and max(bass_notes) <= 60
        ans = client.post(
            "/api/session/answer",
            json={"item_id": bass_item["id"], "correct": True, "response_ms": 1400},
        )
        assert ans.status_code == 200

    # Unit check on select_next_item: prefers in-range bass over a treble audio_mc
    # item when synced to bass (36, 60), even when track interleaving would prefer ear.
    now = _utc(2026, 6, 10, 12, 0)
    treble_mc_due = (
        {
            "id": "t1:ear:contour:c4_g4_up",
            "tier": 1,
            "track": "ear",
            "exercise_type": "audio_mc",
            "payload": {"clef": "treble", "notes": [60, 67]},
        },
        SrsState(item_id="t1:ear:contour:c4_g4_up", due_at=now, lapses=4, difficulty=8.5),
    )
    bass_due = (
        {
            "id": "bass_f",
            "tier": 1,
            "track": "sight",
            "exercise_type": "visual_midi",
            "payload": {"clef": "bass", "notes": [53]},
        },
        SrsState(item_id="bass_f", due_at=now, lapses=3, difficulty=8.0),
    )
    treble_due = (
        {
            "id": "treble_g",
            "tier": 1,
            "track": "sight",
            "exercise_type": "visual_midi",
            "payload": {"clef": "treble", "notes": [67]},
        },
        SrsState(item_id="treble_g", due_at=now, lapses=0, difficulty=5.0),
    )
    selected_bass = select_next_item(
        due_candidates=[treble_mc_due, bass_due],
        unseen_candidates=[],
        upcoming_candidates=[],
        recent_tracks=["sight"],
        preferred_clef="bass",
        midi_range=(36, 60),
    )
    assert selected_bass is not None
    assert selected_bass[0]["id"] == "bass_f"

    selected_treble = select_next_item(
        due_candidates=[bass_due, treble_due],
        unseen_candidates=[],
        upcoming_candidates=[],
        preferred_clef="treble",
        midi_range=(60, 84),
    )
    assert selected_treble is not None
    assert selected_treble[0]["id"] == "treble_g"

    selected_unconstrained = select_next_item(
        due_candidates=[bass_due, treble_due],
        unseen_candidates=[],
        upcoming_candidates=[],
    )
    assert selected_unconstrained is not None
    assert selected_unconstrained[0]["id"] == "bass_f"


def test_weakest_items_metadata_and_focused_drill_bouncing(tmp_path: Path) -> None:
    app = create_app(db_path=tmp_path / "weakest_drill.db")
    client = app.test_client()

    id_a = "t1:ear:pitch_match:a4"
    id_d = "t1:ear:pitch_match:d4"
    for item_id, wrong_note in ((id_a, 67), (id_d, 64)):
        resp = client.post(
            "/api/session/answer",
            json={
                "item_id": item_id,
                "correct": False,
                "response_ms": 2800,
                "user_input": {"notes": [wrong_note]},
            },
        )
        assert resp.status_code == 200

    stats = client.get("/api/stats").get_json()
    weakest_by_id = {w["item_id"]: w for w in stats["weakest_items"]}
    assert id_a in weakest_by_id and id_d in weakest_by_id
    assert weakest_by_id[id_a]["label"] == "Ear Pitch Match (C Major Cadence -> A4)"
    assert "C major cadence" in weakest_by_id[id_a]["prompt"]
    assert weakest_by_id[id_a]["category"] == "pitch_match"

    # Full drill catalog (/api/items) includes both reviewed and unreviewed exercises.
    catalog_resp = client.get("/api/items")
    assert catalog_resp.status_code == 200
    catalog_items = catalog_resp.get_json()["items"]
    assert len(catalog_items) >= 35
    catalog_by_id = {entry["item_id"]: entry for entry in catalog_items}
    assert catalog_by_id[id_a]["attempts"] == 1
    assert catalog_by_id[id_a]["accuracy"] == 0.0
    assert catalog_by_id["t1:sight:scale:c_major"]["attempts"] == 0
    assert catalog_by_id["t1:sight:scale:c_major"]["accuracy"] is None
    assert catalog_by_id["t1:sight:scale:c_major"]["track"] == "sight"

    # Focused drill randomly samples with replacement among the selected failures
    # so drilling 2 items is never a predictable A-B-A-B alternation.
    drawn_ids: list[str] = []
    for _ in range(40):
        draw = client.get(f"/api/session/next?item_ids={id_a},{id_d}")
        assert draw.status_code == 200
        drawn_ids.append(draw.get_json()["item"]["id"])

    assert set(drawn_ids) == {id_a, id_d}
    has_consecutive_repeat = any(
        drawn_ids[i] == drawn_ids[i + 1] for i in range(len(drawn_ids) - 1)
    )
    assert has_consecutive_repeat

    assert client.get("/api/session/next?item_ids=nonexistent:item").status_code == 404


if __name__ == "__main__":
    sys.exit(pytest.main([__file__]))
