"""Flask entry point for NsoundForge."""

from __future__ import annotations

import os
import random
from pathlib import Path

from flask import Flask, Response, jsonify, render_template, request

from nsound_forge.audio_engine import (
    build_cadence_events,
    render_chord,
    render_note,
    render_sequence,
)
from nsound_forge.curriculum import build_all_curriculum
from nsound_forge.db import (
    BENCHMARK_TARGET_CRPM,
    BENCHMARK_UNLOCK_ACCURACY,
    MAX_TIER,
    Database,
)
from nsound_forge.srs import TRACKS, review_item, select_next_item, utc_now
from nsound_forge.terminology import load_terminology


def _parse_int_list(raw: str) -> list[int]:
    parts = [part.strip() for part in raw.split(",") if part.strip()]
    if not parts:
        raise ValueError("notes parameter must contain at least one MIDI note")
    try:
        return [int(part) for part in parts]
    except ValueError as exc:
        raise ValueError(f"Invalid MIDI note integer in {raw!r}") from exc


def _parse_sequence(raw: str, default_duration: float) -> list[tuple[list[int], float]]:
    raw_events = [chunk.strip() for chunk in raw.split(";")]
    events: list[tuple[list[int], float]] = []
    for chunk in raw_events:
        if not chunk:
            continue
        if "@" in chunk:
            notes_part, dur_part = chunk.split("@", 1)
            try:
                duration = float(dur_part.strip())
            except ValueError as exc:
                raise ValueError(f"Invalid duration in sequence event {chunk!r}") from exc
        else:
            notes_part = chunk
            duration = default_duration

        notes_str = notes_part.strip()
        notes = _parse_int_list(notes_str) if notes_str else []
        events.append((notes, duration))

    if not events:
        raise ValueError("sequence must contain at least one event")
    return events


def create_app(db_path: str | Path | None = None) -> Flask:
    """Create and configure the NsoundForge Flask application."""
    app = Flask(__name__)
    app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
    db = Database(db_path=db_path)
    db.seed_items(build_all_curriculum())
    terminology = load_terminology()
    app.config["DB"] = db

    @app.get("/")
    def index() -> str:
        return render_template("index.html")

    @app.get("/api/audio")
    def api_audio() -> Response | tuple[Response, int]:
        audio_type = request.args.get("type", "note").strip().lower()
        notes_param = request.args.get("notes", "").strip()
        cadence_key = request.args.get("cadence_key", "").strip()

        if not notes_param:
            return jsonify({"error": "Missing required 'notes' query parameter"}), 400

        try:
            duration_raw = request.args.get("duration")
            arpeggiate_raw = request.args.get("arpeggiate_ms", "0")
            arpeggiate_ms = int(arpeggiate_raw)

            if audio_type == "note":
                notes = _parse_int_list(notes_param)
                if len(notes) != 1:
                    raise ValueError("type=note requires exactly one MIDI note")
                duration = float(duration_raw) if duration_raw is not None else 1.0
                if cadence_key:
                    events = build_cadence_events(cadence_key)
                    events.append((notes, duration))
                    wav_bytes = render_sequence(events)
                else:
                    wav_bytes = render_note(notes[0], duration_s=duration)

            elif audio_type == "chord":
                notes = _parse_int_list(notes_param)
                duration = float(duration_raw) if duration_raw is not None else 1.5
                if cadence_key:
                    events = build_cadence_events(cadence_key)
                    events.append((notes, duration))
                    wav_bytes = render_sequence(events)
                else:
                    wav_bytes = render_chord(
                        notes,
                        duration_s=duration,
                        arpeggiate_ms=arpeggiate_ms,
                    )

            elif audio_type == "sequence":
                default_dur = float(duration_raw) if duration_raw is not None else 0.5
                events = _parse_sequence(notes_param, default_duration=default_dur)
                if cadence_key:
                    events = build_cadence_events(cadence_key) + events
                wav_bytes = render_sequence(events)

            else:
                raise ValueError(
                    f"Unsupported audio type {audio_type!r}; expected note, chord, or sequence"
                )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        return Response(
            wav_bytes,
            mimetype="audio/wav",
            headers={"Cache-Control": "public, max-age=3600"},
        )

    @app.get("/api/session/next")
    def api_session_next() -> Response | tuple[Response, int]:
        item_ids_raw = request.args.get("item_ids", "").strip()
        if item_ids_raw:
            requested_ids = [
                part.strip() for part in item_ids_raw.split(",") if part.strip()
            ]
            candidates: list[tuple[dict[str, object], object]] = []
            seen_ids: set[str] = set()
            for item_id in requested_ids:
                if item_id in seen_ids:
                    continue
                seen_ids.add(item_id)
                found = db.get_item(item_id)
                if found is not None:
                    candidates.append((found, db.get_srs_state(item_id)))
            if not candidates:
                return jsonify({"error": "No matching curriculum items found"}), 404

            # Randomly sample with replacement so drilling 2 failures is unpredictable.
            chosen_item, chosen_state = random.choice(candidates)
            return jsonify(
                {
                    "item": chosen_item,
                    "srs": chosen_state.to_dict() if chosen_state is not None else None,
                    "queue": {
                        "due_count": len(candidates),
                        "unseen_count": 0,
                    },
                }
            )

        track_param = request.args.get("track", "").strip().lower() or None
        if track_param is not None and track_param not in TRACKS:
            return (
                jsonify(
                    {
                        "error": (
                            f"Unknown track {track_param!r}; "
                            f"expected one of {', '.join(TRACKS)}"
                        )
                    }
                ),
                400,
            )

        preferred_clef = request.args.get("preferred_clef", "").strip().lower() or None
        if preferred_clef is not None and preferred_clef not in ("treble", "bass", "grand"):
            preferred_clef = None

        midi_range: tuple[int, int] | None = None
        midi_low_raw = request.args.get("midi_low", "").strip()
        midi_high_raw = request.args.get("midi_high", "").strip()
        if midi_low_raw and midi_high_raw:
            try:
                low_val = int(midi_low_raw)
                high_val = int(midi_high_raw)
                if 0 <= low_val < high_val <= 127:
                    midi_range = (low_val, high_val)
            except ValueError:
                midi_range = None

        now = utc_now()
        unlocked = db.get_unlocked_tiers()
        unlocked_stages = db.get_unlocked_stages(unlocked_tiers=unlocked)
        due_items = db.get_due_items(
            now=now,
            unlocked_tiers=unlocked,
            track=track_param,
            unlocked_stages=unlocked_stages,
        )
        unseen_items = db.get_unseen_items(
            unlocked_tiers=unlocked,
            track=track_param,
            unlocked_stages=unlocked_stages,
        )
        upcoming_items = (
            []
            if (due_items or unseen_items)
            else db.get_upcoming_items(
                now=now,
                unlocked_tiers=unlocked,
                track=track_param,
                unlocked_stages=unlocked_stages,
            )
        )

        recent = db.get_recent_reviews(limit=8)
        recent_tracks = [track for _, track in recent]
        recent_ids = [item_id for item_id, _ in recent[:2]]

        selection = select_next_item(
            due_candidates=due_items,
            unseen_candidates=unseen_items,
            upcoming_candidates=upcoming_items,
            recent_tracks=recent_tracks,
            recent_item_ids=recent_ids,
            preferred_clef=preferred_clef,
            midi_range=midi_range,
        )
        if selection is None:
            return jsonify({"error": "No curriculum items available"}), 404

        item, state = selection
        return jsonify(
            {
                "item": item,
                "srs": state.to_dict() if state is not None else None,
                "queue": {
                    "due_count": len(due_items),
                    "unseen_count": len(unseen_items),
                },
            }
        )

    @app.post("/api/session/answer")
    def api_session_answer() -> Response | tuple[Response, int]:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "Request body must be a JSON object"}), 400

        item_id = body.get("item_id")
        if not isinstance(item_id, str) or not item_id.strip():
            return jsonify({"error": "Missing or invalid 'item_id'"}), 400
        item_id = item_id.strip()

        if db.get_item(item_id) is None:
            return jsonify({"error": f"Unknown item_id {item_id!r}"}), 404

        correct = body.get("correct")
        response_ms = body.get("response_ms")
        user_input = body.get("user_input")

        try:
            now = utc_now()
            existing = db.get_srs_state(item_id)
            updated = review_item(
                state=existing,
                item_id=item_id,
                correct=correct,
                response_ms=response_ms,
                now=now,
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        db.record_review(
            item_id=item_id,
            correct=correct,
            response_ms=response_ms,
            user_input=user_input,
            updated_state=updated,
            reviewed_at=now,
        )
        return jsonify(
            {
                "item_id": item_id,
                "correct": correct,
                "response_ms": response_ms,
                "srs": updated.to_dict(),
                "stats": db.get_stats(now=now),
            }
        )

    @app.get("/api/stats")
    def api_stats() -> Response:
        return jsonify(db.get_stats())

    @app.get("/api/items")
    def api_items() -> Response:
        return jsonify({"items": db.get_drill_catalog()})

    @app.get("/api/settings")
    def api_get_settings() -> Response:
        return jsonify(
            {
                "daily_goal": db.get_daily_goal(),
                "chord_window_ms": db.get_chord_window_ms(),
            }
        )

    @app.post("/api/settings")
    def api_update_settings() -> Response | tuple[Response, int]:
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or (
            "daily_goal" not in body and "chord_window_ms" not in body
        ):
            return (
                jsonify(
                    {
                        "error": (
                            "Request body must include 'daily_goal' or 'chord_window_ms'"
                        )
                    }
                ),
                400,
            )
        try:
            if "daily_goal" in body:
                db.set_daily_goal(body["daily_goal"])
            if "chord_window_ms" in body:
                db.set_chord_window_ms(body["chord_window_ms"])
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(
            {
                "daily_goal": db.get_daily_goal(),
                "chord_window_ms": db.get_chord_window_ms(),
                "stats": db.get_stats(),
            }
        )

    @app.post("/api/stages/unlock")
    def api_unlock_stage() -> Response | tuple[Response, int]:
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or not isinstance(body.get("track"), str):
            return jsonify({"error": "Request body must include 'track'"}), 400
        track = body["track"].strip().lower()
        try:
            new_stage = db.unlock_next_stage(track)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify({"track": track, "unlocked_stage": new_stage, "stats": db.get_stats()})

    @app.post("/api/benchmark/start")
    def api_benchmark_start() -> Response | tuple[Response, int]:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "Request body must be a JSON object"}), 400

        tier = body.get("tier")
        track = body.get("track")
        clef_raw = body.get("clef", "all")
        if isinstance(tier, bool) or not isinstance(tier, int) or tier < 1 or tier > MAX_TIER:
            return jsonify({"error": f"'tier' must be an integer in [1, {MAX_TIER}]"}), 400
        if not isinstance(track, str) or track.strip().lower() not in TRACKS:
            return (
                jsonify(
                    {
                        "error": (
                            f"'track' must be one of {', '.join(TRACKS)}"
                        )
                    }
                ),
                400,
            )
        if not isinstance(clef_raw, str) or clef_raw.strip().lower() not in (
            "all",
            "treble",
            "bass",
            "grand",
        ):
            return (
                jsonify(
                    {
                        "error": "'clef' must be one of all, treble, bass, grand"
                    }
                ),
                400,
            )
        track_clean = track.strip().lower()
        clef_clean = clef_raw.strip().lower()

        pool = [
            item
            for item in db.get_items(max_tier=tier, track=track_clean)
            if item["tier"] == tier
            and (
                clef_clean == "all"
                or str(item["payload"].get("clef") or "treble").lower() == clef_clean
            )
        ]
        if not pool:
            clef_suffix = "" if clef_clean == "all" else f", {clef_clean} clef"
            return (
                jsonify(
                    {
                        "error": (
                            f"No exercises available yet for Tier {tier} "
                            f"({track_clean}{clef_suffix})"
                        )
                    }
                ),
                404,
            )

        random.shuffle(pool)
        return jsonify(
            {
                "tier": tier,
                "track": track_clean,
                "clef": clef_clean,
                "duration_s": 60,
                "target_crpm": BENCHMARK_TARGET_CRPM,
                "target_accuracy": BENCHMARK_UNLOCK_ACCURACY,
                "items": pool,
            }
        )

    @app.post("/api/benchmark/finish")
    def api_benchmark_finish() -> Response | tuple[Response, int]:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "Request body must be a JSON object"}), 400

        tier = body.get("tier")
        track = body.get("track")
        correct_count = body.get("correct_count")
        wrong_count = body.get("wrong_count")
        if not isinstance(track, str):
            return jsonify({"error": "'track' must be a string"}), 400

        try:
            result = db.record_benchmark(
                tier=tier,
                track=track.strip().lower(),
                correct_count=correct_count,
                wrong_count=wrong_count,
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        result["stats"] = db.get_stats()
        return jsonify(result)

    @app.get("/api/terminology")
    def api_terminology() -> Response:
        return jsonify({"terms": terminology})

    return app


def main() -> None:
    """Run the NsoundForge Flask development server."""
    host = os.environ.get("NSOUNDFORGE_HOST", "0.0.0.0")
    port = int(os.environ.get("NSOUNDFORGE_PORT", "5000"))
    app = create_app()
    app.run(host=host, port=port)


if __name__ == "__main__":
    main()
