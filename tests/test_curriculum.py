"""Unit tests for nsound_forge.curriculum (Tier 1 Foundations)."""

from __future__ import annotations

import sys
from urllib.parse import parse_qs, urlparse

import pytest

from nsound_forge.curriculum import (
    build_tier1_curriculum,
    midi_to_note_name,
    midi_to_vexflow,
)
from nsound_forge.main import create_app
from nsound_forge.srs import TRACKS

VALID_EXERCISE_TYPES = {"visual_midi", "audio_midi", "audio_mc"}


def test_midi_pitch_naming_helpers() -> None:
    assert midi_to_note_name(60) == "C4"
    assert midi_to_note_name(66, prefer_flats=False) == "F#4"
    assert midi_to_note_name(70, prefer_flats=True) == "Bb4"
    assert midi_to_vexflow(60) == "c/4"
    assert midi_to_vexflow(66, prefer_flats=False) == "f#/4"
    assert midi_to_vexflow(70, prefer_flats=True) == "bb/4"

    with pytest.raises(ValueError):
        midi_to_note_name(-1)
    with pytest.raises(ValueError):
        midi_to_note_name(128)


def test_tier1_curriculum_structure_and_uniqueness() -> None:
    items = build_tier1_curriculum()
    assert len(items) >= 30

    ids = [item.id for item in items]
    assert len(ids) == len(set(ids)), "Curriculum item IDs must be unique"

    tracks_present = {item.track for item in items}
    assert tracks_present == set(TRACKS)

    for item in items:
        assert item.tier in (1, 2)
        if item.payload.get("category") == "pitch_match":
            assert item.tier == 2
        else:
            assert item.tier == 1
        assert item.track in TRACKS
        assert item.exercise_type in VALID_EXERCISE_TYPES
        payload = item.payload
        assert isinstance(payload.get("prompt"), str) and payload["prompt"]
        assert isinstance(payload.get("label"), str) and payload["label"]
        assert isinstance(payload.get("stage"), int) and payload["stage"] >= 1
        assert isinstance(payload.get("stage_title"), str) and payload["stage_title"]
        assert isinstance(payload.get("audio_url"), str)
        assert payload["audio_url"].startswith("/api/audio?")
        notes = payload.get("notes")
        assert isinstance(notes, list) and len(notes) >= 1
        assert all(isinstance(n, int) and 0 <= n <= 127 for n in notes)

        if item.exercise_type == "audio_mc":
            choices = payload.get("choices")
            answer = payload.get("answer")
            assert isinstance(choices, list) and len(choices) >= 2
            assert len(set(choices)) == len(choices)
            assert answer in choices


def test_tier1_required_musical_content() -> None:
    items = build_tier1_curriculum()
    by_id = {item.id: item for item in items}

    # Landmark notes: Middle C (60), Treble G (67), Bass F (53)
    assert by_id["t1:sight:landmark:middle_c_treble"].payload["notes"] == [60]
    assert by_id["t1:sight:landmark:treble_g"].payload["notes"] == [67]
    assert by_id["t1:sight:landmark:bass_f"].payload["notes"] == [53]

    # Major scales: C, G (with F#5=78), F (with Bb4=70)
    assert by_id["t1:sight:scale:c_major"].payload["notes"] == [
        60, 62, 64, 65, 67, 69, 71, 72
    ]
    assert by_id["t1:sight:scale:g_major"].payload["notes"] == [
        67, 69, 71, 72, 74, 76, 78, 79
    ]
    assert by_id["t1:sight:scale:f_major"].payload["notes"] == [
        65, 67, 69, 70, 72, 74, 76, 77
    ]
    assert "bb/4" in by_id["t1:sight:scale:f_major"].payload["vex_notes"]

    # Stepwise 2nds and 3rds
    stepwise = [i for i in items if i.payload.get("category") == "stepwise_interval"]
    assert len(stepwise) >= 6
    intervals = {abs(i.payload["notes"][1] - i.payload["notes"][0]) for i in stepwise}
    assert {1, 2, 3, 4} & intervals  # covers minor/major 2nds and 3rds

    # Tonic drone + scale degrees 1-3-5
    degrees = [i for i in items if i.payload.get("category") == "scale_degree"]
    assert len(degrees) == 9  # C, G, F x degrees 1, 3, 5
    assert {i.payload["answer"] for i in degrees} == {"Do (1)", "Mi (3)", "Sol (5)"}
    assert all(i.payload.get("cadence_key") in {"C", "G", "F"} for i in degrees)

    # Basic triads across sight, ear, and harmony (no stray key signatures)
    assert by_id["t1:sight:triad:c_major"].payload["notes"] == [60, 64, 67]
    assert by_id["t1:sight:triad:g_major"].payload["notes"] == [67, 71, 74]
    assert by_id["t1:sight:triad:f_major"].payload["notes"] == [65, 69, 72]
    assert by_id["t1:ear:triad:c_minor"].payload["notes"] == [60, 63, 67]
    for slug, expected_notes in (
        ("c_major", [60, 64, 67]),
        ("g_major", [67, 71, 74]),
        ("f_major", [65, 69, 72]),
    ):
        spelling_item = by_id[f"t1:harmony:triad_spelling:{slug}"]
        assert spelling_item.exercise_type == "visual_midi"
        assert spelling_item.payload["notes"] == expected_notes
        assert spelling_item.payload["sequential"] is False
        assert spelling_item.payload["hide_notation_before_answer"] is True
        assert spelling_item.payload["hide_audio_until_answered"] is True
    for item in items:
        if item.payload.get("category") in {"basic_triad", "triad_quality", "triad_spelling"}:
            assert item.payload["key"] == "C", f"Standalone triad {item.id} should not set key signature"

    # Rhythm note values & 4/4 and 3/4 meters
    meters = {
        i.payload["meter"]
        for i in items
        if i.track == "rhythm" and i.payload.get("category") == "meter"
    }
    assert meters == {"4/4", "3/4"}

    # Harmony intervals use musical names (Major 2nd, Major 3rd, Perfect 5th)
    harmony_intervals = [
        i for i in items if i.track == "harmony" and i.payload.get("category") == "step_vs_skip"
    ]
    assert {i.payload["answer"] for i in harmony_intervals} == {
        "Major 2nd",
        "Major 3rd",
        "Perfect 5th",
    }

    # Progressive staging: Sight Stage 1 is exclusively Treble clef; Bass clef is Stage 3
    sight_stage1 = [i for i in items if i.track == "sight" and i.payload["stage"] == 1]
    sight_stage3 = [i for i in items if i.track == "sight" and i.payload["stage"] == 3]
    assert len(sight_stage1) >= 6
    assert all(i.payload["clef"] == "treble" for i in sight_stage1)
    assert len(sight_stage3) >= 4
    assert all(i.payload["clef"] == "bass" for i in sight_stage3)


def test_representative_curriculum_audio_urls_render_valid_wav() -> None:
    app = create_app(db_path=":memory:")
    client = app.test_client()

    # Sample one item per category across all 4 tracks and verify /api/audio renders WAV.
    seen_categories: set[str] = set()
    for item in build_tier1_curriculum():
        category = str(item.payload["category"])
        if category in seen_categories:
            continue
        seen_categories.add(category)

        resp = client.get(item.payload["audio_url"])
        assert resp.status_code == 200, f"Failed audio_url for {item.id}: {resp.data!r}"
        assert resp.mimetype == "audio/wav"
        assert resp.data[:4] == b"RIFF"
        assert resp.data[8:12] == b"WAVE"

    assert len(seen_categories) >= 10


def test_curriculum_audio_notes_match_staff_notes() -> None:
    """Every item's audio_url pitches must match payload['notes'] (SSOT)."""
    for item in build_tier1_curriculum():
        parsed = urlparse(item.payload["audio_url"])
        params = parse_qs(parsed.query)
        audio_type = params["type"][0]
        raw_notes = params["notes"][0]
        expected_notes = item.payload["notes"]

        if item.payload["category"] == "scale_degree":
            # Scale degree audio plays [drone, tonic] then [drone, target];
            # staff shows both upper pitches [tonic, target] sequentially.
            upper_pitches = [
                int(chunk.split("@")[0].split(",")[-1])
                for chunk in raw_notes.split(";")
                if chunk.split("@")[0].strip()
            ]
            assert upper_pitches == expected_notes, item.id
            continue

        if audio_type in ("note", "chord"):
            audio_notes = [int(p) for p in raw_notes.split(",")]
        else:
            audio_notes = []
            for chunk in raw_notes.split(";"):
                notes_part = chunk.split("@")[0].strip()
                if notes_part:
                    audio_notes.extend(int(p) for p in notes_part.split(","))

        assert audio_notes == expected_notes, (
            f"Staff/audio mismatch for {item.id}: "
            f"audio={audio_notes} vs staff={expected_notes}"
        )


if __name__ == "__main__":
    sys.exit(pytest.main([__file__]))
