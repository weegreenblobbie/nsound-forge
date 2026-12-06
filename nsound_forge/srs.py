"""Spaced repetition scheduler factoring in accuracy and response latency."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Iterable, Sequence

MIN_DIFFICULTY: float = 1.0
MAX_DIFFICULTY: float = 10.0
DEFAULT_DIFFICULTY: float = 5.0
MIN_STABILITY_DAYS: float = 0.05
MAX_STABILITY_DAYS: float = 365.0
DEFAULT_STABILITY_DAYS: float = 1.0

# Response-time fluency thresholds (milliseconds).
FAST_RESPONSE_MS: int = 1800
MODERATE_RESPONSE_MS: int = 4000
MAX_RESPONSE_MS: int = 600_000

# Failed items resurface quickly within the same practice session.
LAPSE_RETRY_MINUTES: int = 10

TRACKS: tuple[str, ...] = ("sight", "ear", "rhythm", "harmony")


def utc_now() -> datetime:
    """Return the current timezone-aware UTC datetime."""
    return datetime.now(timezone.utc)


def format_timestamp(dt: datetime) -> str:
    """Format a datetime as a UTC ISO-8601 string suitable for SQLite sorting."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_timestamp(value: str) -> datetime:
    """Parse an ISO-8601 UTC timestamp string from SQLite into a datetime."""
    cleaned = value.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    dt = datetime.fromisoformat(cleaned)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


@dataclass(frozen=True)
class SrsState:
    """Spaced repetition state for a single learnable curriculum item."""

    item_id: str
    due_at: datetime
    stability: float = DEFAULT_STABILITY_DAYS
    difficulty: float = DEFAULT_DIFFICULTY
    reps: int = 0
    lapses: int = 0
    avg_response_ms: int = 0

    def to_dict(self) -> dict[str, object]:
        return {
            "item_id": self.item_id,
            "due_at": format_timestamp(self.due_at),
            "stability": round(self.stability, 4),
            "difficulty": round(self.difficulty, 3),
            "reps": self.reps,
            "lapses": self.lapses,
            "avg_response_ms": self.avg_response_ms,
        }


def _validate_response_ms(response_ms: int) -> int:
    if isinstance(response_ms, bool) or not isinstance(response_ms, int):
        raise ValueError("response_ms must be an int")
    if response_ms < 0 or response_ms > MAX_RESPONSE_MS:
        raise ValueError(
            f"response_ms {response_ms} must be in [0, {MAX_RESPONSE_MS}]"
        )
    return response_ms


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def review_item(
    state: SrsState | None,
    item_id: str,
    correct: bool,
    response_ms: int,
    now: datetime | None = None,
) -> SrsState:
    """Compute the next SRS state from a review outcome and latency.

    - Incorrect responses increment lapses, raise difficulty, shrink stability,
      and reschedule the item after a short retry interval.
    - Correct responses grow stability according to response fluency:
      fast (<= 1.8s) spaces out furthest, moderate (<= 4.0s) uses standard
      growth, and slow (> 4.0s) grows conservatively and slightly raises
      difficulty so hesitant items return sooner.
    """
    if not isinstance(correct, bool):
        raise ValueError("correct must be a bool")
    latency = _validate_response_ms(response_ms)
    current_time = now if now is not None else utc_now()
    if current_time.tzinfo is None:
        current_time = current_time.replace(tzinfo=timezone.utc)
    else:
        current_time = current_time.astimezone(timezone.utc)

    if state is None:
        prev_stability = DEFAULT_STABILITY_DAYS
        prev_difficulty = DEFAULT_DIFFICULTY
        prev_reps = 0
        prev_lapses = 0
        prev_avg_ms = 0
        has_history = False
    else:
        prev_stability = state.stability
        prev_difficulty = state.difficulty
        prev_reps = state.reps
        prev_lapses = state.lapses
        prev_avg_ms = state.avg_response_ms
        has_history = (state.reps + state.lapses) > 0 or state.avg_response_ms > 0

    new_avg_ms = (
        int(round(0.7 * prev_avg_ms + 0.3 * latency)) if has_history else latency
    )

    if not correct:
        new_difficulty = _clamp(
            prev_difficulty + 1.2, MIN_DIFFICULTY, MAX_DIFFICULTY
        )
        new_stability = _clamp(
            prev_stability * 0.35, MIN_STABILITY_DAYS, MAX_STABILITY_DAYS
        )
        due_at = current_time + timedelta(minutes=LAPSE_RETRY_MINUTES)
        return SrsState(
            item_id=item_id,
            due_at=due_at,
            stability=new_stability,
            difficulty=new_difficulty,
            reps=0,
            lapses=prev_lapses + 1,
            avg_response_ms=new_avg_ms,
        )

    new_reps = prev_reps + 1
    ease_bonus = MAX_DIFFICULTY - prev_difficulty

    if latency <= FAST_RESPONSE_MS:
        # Fluent answer: largest interval growth, lower difficulty.
        new_difficulty = _clamp(
            prev_difficulty - 0.5, MIN_DIFFICULTY, MAX_DIFFICULTY
        )
        if prev_reps == 0:
            new_stability = 2.5
        else:
            new_stability = prev_stability * (2.4 + ease_bonus * 0.12)
    elif latency <= MODERATE_RESPONSE_MS:
        # Solid answer: standard interval growth.
        new_difficulty = _clamp(
            prev_difficulty - 0.15, MIN_DIFFICULTY, MAX_DIFFICULTY
        )
        if prev_reps == 0:
            new_stability = 1.0
        else:
            new_stability = prev_stability * (1.8 + ease_bonus * 0.08)
    else:
        # Correct but slow/hesitant: resurface sooner than a fluent recall.
        new_difficulty = _clamp(
            prev_difficulty + 0.3, MIN_DIFFICULTY, MAX_DIFFICULTY
        )
        if prev_reps == 0:
            new_stability = 0.5
        else:
            new_stability = prev_stability * 1.25

    new_stability = _clamp(new_stability, MIN_STABILITY_DAYS, MAX_STABILITY_DAYS)
    due_at = current_time + timedelta(days=new_stability)

    return SrsState(
        item_id=item_id,
        due_at=due_at,
        stability=new_stability,
        difficulty=new_difficulty,
        reps=new_reps,
        lapses=prev_lapses,
        avg_response_ms=new_avg_ms,
    )


# Mirrors CLEF_PLAYABLE_RANGE in static/app.js: minimum physical MIDI span per clef.
CLEF_PLAYABLE_RANGES: dict[str, tuple[int, int]] = {
    "treble": (60, 79),  # C4..G5
    "bass": (43, 60),    # G2..C4
    "grand": (43, 79),   # G2..G5
}


def _item_needs_octave_shift(
    item: dict[str, object],
    preferred_clef: str | None,
    midi_range: tuple[int, int] | None,
) -> int:
    """Return 0 if every note and the clef of item fit the synced keyboard, else 1."""
    if preferred_clef is None and midi_range is None:
        return 0
    payload = item.get("payload")
    if not isinstance(payload, dict):
        return 0
    item_clef = str(payload.get("clef") or "treble").lower()
    raw_notes = payload.get("notes")
    notes = [int(n) for n in raw_notes] if isinstance(raw_notes, list) else []

    if midi_range is not None:
        low, high = midi_range
        clef_low, clef_high = CLEF_PLAYABLE_RANGES.get(item_clef, (60, 79))
        req_low = min(clef_low, min(notes)) if notes else clef_low
        req_high = max(clef_high, max(notes)) if notes else clef_high
        if low <= req_low and high >= req_high:
            return 0
        return 1

    if preferred_clef is not None:
        return 0 if item_clef == preferred_clef else 1
    return 0


def select_next_item(
    due_candidates: Sequence[tuple[dict[str, object], SrsState]],
    unseen_candidates: Sequence[dict[str, object]],
    upcoming_candidates: Sequence[tuple[dict[str, object], SrsState]],
    recent_tracks: Sequence[str] = (),
    recent_item_ids: Iterable[str] = (),
    preferred_clef: str | None = None,
    midi_range: tuple[int, int] | None = None,
) -> tuple[dict[str, object], SrsState | None] | None:
    """Choose the next exercise, prioritizing due/weak items with track interleaving.

    Selection priority:
    1. Due SRS reviews (preferring items that don't require an octave shift when
       preferred_clef or midi_range is set, then interleaved away from the most
       recently practiced track, sorted by weakness).
    2. Unseen items from unlocked tiers, interleaved across tracks.
    3. Earliest upcoming item if nothing is currently due or unseen.
    """
    last_track = recent_tracks[0] if recent_tracks else None
    recent_id_set = set(recent_item_ids)
    pref_clef = preferred_clef.strip().lower() if preferred_clef else None

    def _track_recency_rank(track: str) -> int:
        # Tracks not seen recently get the lowest rank (preferred first).
        if track not in recent_tracks:
            return 0
        # Earlier index in recent_tracks means more recently practiced.
        return len(recent_tracks) - recent_tracks.index(track)

    if due_candidates:
        def _due_sort_key(
            entry: tuple[dict[str, object], SrsState],
        ) -> tuple[int, int, int, int, int, float, datetime]:
            item, state = entry
            track = str(item["track"])
            needs_shift = _item_needs_octave_shift(item, pref_clef, midi_range)
            same_as_last_track = 1 if track == last_track else 0
            recently_seen_item = 1 if str(item["id"]) in recent_id_set else 0
            return (
                needs_shift,
                same_as_last_track,
                recently_seen_item,
                _track_recency_rank(track),
                -state.lapses,
                -state.difficulty,
                state.due_at,
            )

        best_item, best_state = min(due_candidates, key=_due_sort_key)
        return best_item, best_state

    if unseen_candidates:
        def _unseen_sort_key(item: dict[str, object]) -> tuple[int, int, int, int, str]:
            track = str(item["track"])
            needs_shift = _item_needs_octave_shift(item, pref_clef, midi_range)
            same_as_last_track = 1 if track == last_track else 0
            return (
                needs_shift,
                same_as_last_track,
                _track_recency_rank(track),
                int(item["tier"]),
                str(item["id"]),
            )

        best_item = min(unseen_candidates, key=_unseen_sort_key)
        return best_item, None

    if upcoming_candidates:
        def _upcoming_sort_key(
            entry: tuple[dict[str, object], SrsState],
        ) -> tuple[int, int, int, datetime]:
            item, state = entry
            track = str(item["track"])
            needs_shift = _item_needs_octave_shift(item, pref_clef, midi_range)
            same_as_last_track = 1 if track == last_track else 0
            recently_seen_item = 1 if str(item["id"]) in recent_id_set else 0
            return (needs_shift, same_as_last_track, recently_seen_item, state.due_at)

        best_item, best_state = min(upcoming_candidates, key=_upcoming_sort_key)
        return best_item, best_state

    return None
