"""SQLite connection, automatic schema initialization, and query helpers."""

from __future__ import annotations

import json
import math
import os
import sqlite3
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator, Sequence

from nsound_forge.srs import (
    TRACKS,
    SrsState,
    format_timestamp,
    parse_timestamp,
    utc_now,
)

BENCHMARK_UNLOCK_ACCURACY: float = 0.90
BENCHMARK_TARGET_CRPM: int = 20
MAX_TIER: int = 6
DEFAULT_DAILY_GOAL: int = 20
MIN_DAILY_GOAL: int = 1
MAX_DAILY_GOAL: int = 500
DEFAULT_CHORD_WINDOW_MS: int = 450
MIN_CHORD_WINDOW_MS: int = 100
MAX_CHORD_WINDOW_MS: int = 1500
STAGE_MASTERY_REPS: int = 2
STAGE_MASTERY_RATIO: float = 0.80

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    tier INTEGER NOT NULL,
    track TEXT NOT NULL,
    exercise_type TEXT NOT NULL,
    payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS srs_state (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    due_at TIMESTAMP NOT NULL,
    stability REAL NOT NULL DEFAULT 1.0,
    difficulty REAL NOT NULL DEFAULT 5.0,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    avg_response_ms INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS review_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id),
    correct BOOLEAN NOT NULL,
    response_ms INTEGER NOT NULL,
    user_input_json TEXT,
    reviewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS benchmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tier INTEGER NOT NULL,
    track TEXT NOT NULL,
    correct_count INTEGER NOT NULL,
    wrong_count INTEGER NOT NULL,
    accuracy REAL NOT NULL,
    completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_items_tier_track ON items(tier, track);
CREATE INDEX IF NOT EXISTS idx_srs_due_at ON srs_state(due_at);
CREATE INDEX IF NOT EXISTS idx_review_logs_item ON review_logs(item_id);
CREATE INDEX IF NOT EXISTS idx_review_logs_time ON review_logs(reviewed_at);
"""


def default_db_path() -> Path:
    """Resolve the default SQLite path (`data/nsoundforge.db`).

    Respects `NSOUNDFORGE_DB_PATH` if set; under `bazel run`, resolves relative
    to `BUILD_WORKSPACE_DIRECTORY` so the database persists across restarts.
    """
    env_path = os.environ.get("NSOUNDFORGE_DB_PATH", "").strip()
    if env_path:
        return Path(env_path)
    workspace_dir = os.environ.get("BUILD_WORKSPACE_DIRECTORY", "").strip()
    base = Path(workspace_dir) if workspace_dir else Path.cwd()
    return base / "data" / "nsoundforge.db"


def _row_to_item(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "tier": int(row["tier"]),
        "track": row["track"],
        "exercise_type": row["exercise_type"],
        "payload": json.loads(row["payload_json"]),
    }


def _row_to_srs(row: sqlite3.Row) -> SrsState:
    return SrsState(
        item_id=row["item_id"],
        due_at=parse_timestamp(row["due_at"]),
        stability=float(row["stability"]),
        difficulty=float(row["difficulty"]),
        reps=int(row["reps"]),
        lapses=int(row["lapses"]),
        avg_response_ms=int(row["avg_response_ms"] or 0),
    )


class Database:
    """Thin SQLite persistence layer for NsoundForge."""

    def __init__(self, db_path: str | Path | None = None) -> None:
        if db_path is None:
            resolved = default_db_path()
            self._path_str = str(resolved)
        else:
            self._path_str = str(db_path)

        if self._path_str != ":memory:":
            Path(self._path_str).parent.mkdir(parents=True, exist_ok=True)

        # Keep a persistent connection only for in-memory test databases.
        self._memory_conn: sqlite3.Connection | None = (
            self._open_connection() if self._path_str == ":memory:" else None
        )
        self.init_schema()

    @property
    def path(self) -> str:
        return self._path_str

    def _open_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._path_str)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        if self._memory_conn is not None:
            try:
                yield self._memory_conn
                self._memory_conn.commit()
            except Exception:
                self._memory_conn.rollback()
                raise
            return

        conn = self._open_connection()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def close(self) -> None:
        if self._memory_conn is not None:
            self._memory_conn.close()
            self._memory_conn = None

    def init_schema(self) -> None:
        with self.connection() as conn:
            conn.executescript(_SCHEMA_SQL)

    def seed_items(self, items: Sequence[dict[str, Any]]) -> int:
        """Upsert curriculum items without altering existing SRS or review rows."""
        with self.connection() as conn:
            conn.executemany(
                """
                INSERT INTO items (id, tier, track, exercise_type, payload_json)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    tier = excluded.tier,
                    track = excluded.track,
                    exercise_type = excluded.exercise_type,
                    payload_json = excluded.payload_json
                """,
                [
                    (
                        item["id"],
                        int(item["tier"]),
                        item["track"],
                        item["exercise_type"],
                        json.dumps(item["payload"], sort_keys=True),
                    )
                    for item in items
                ],
            )
        return len(items)

    def get_item(self, item_id: str) -> dict[str, Any] | None:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT id, tier, track, exercise_type, payload_json FROM items WHERE id = ?",
                (item_id,),
            ).fetchone()
        return _row_to_item(row) if row is not None else None

    def get_items(
        self,
        max_tier: int | None = None,
        track: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if max_tier is not None:
            clauses.append("tier <= ?")
            params.append(max_tier)
        if track is not None:
            clauses.append("track = ?")
            params.append(track)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self.connection() as conn:
            rows = conn.execute(
                f"SELECT id, tier, track, exercise_type, payload_json FROM items {where} ORDER BY tier, track, id",
                params,
            ).fetchall()
        return [_row_to_item(row) for row in rows]

    def get_srs_state(self, item_id: str) -> SrsState | None:
        with self.connection() as conn:
            row = conn.execute(
                """
                SELECT item_id, due_at, stability, difficulty, reps, lapses, avg_response_ms
                FROM srs_state
                WHERE item_id = ?
                """,
                (item_id,),
            ).fetchone()
        return _row_to_srs(row) if row is not None else None

    def record_review(
        self,
        item_id: str,
        correct: bool,
        response_ms: int,
        user_input: Any,
        updated_state: SrsState,
        reviewed_at: datetime | None = None,
    ) -> None:
        timestamp = format_timestamp(reviewed_at if reviewed_at is not None else utc_now())
        user_input_json = (
            json.dumps(user_input) if user_input is not None else None
        )
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO review_logs (item_id, correct, response_ms, user_input_json, reviewed_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (item_id, int(correct), int(response_ms), user_input_json, timestamp),
            )
            conn.execute(
                """
                INSERT INTO srs_state (
                    item_id, due_at, stability, difficulty, reps, lapses, avg_response_ms
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id) DO UPDATE SET
                    due_at = excluded.due_at,
                    stability = excluded.stability,
                    difficulty = excluded.difficulty,
                    reps = excluded.reps,
                    lapses = excluded.lapses,
                    avg_response_ms = excluded.avg_response_ms
                """,
                (
                    updated_state.item_id,
                    format_timestamp(updated_state.due_at),
                    updated_state.stability,
                    updated_state.difficulty,
                    updated_state.reps,
                    updated_state.lapses,
                    updated_state.avg_response_ms,
                ),
            )

    def get_unlocked_tiers(self) -> dict[str, int]:
        """Return highest unlocked tier (1..6) per track. Tier 1 starts unlocked."""
        unlocked = {track: 1 for track in TRACKS}
        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT track, MAX(tier) AS passed_tier
                FROM benchmarks
                WHERE accuracy >= ? AND correct_count >= ?
                GROUP BY track
                """,
                (BENCHMARK_UNLOCK_ACCURACY, BENCHMARK_TARGET_CRPM),
            ).fetchall()
        for row in rows:
            track = row["track"]
            if track in unlocked and row["passed_tier"] is not None:
                unlocked[track] = min(MAX_TIER, int(row["passed_tier"]) + 1)
        return unlocked

    def _get_manual_stage_overrides(self) -> dict[str, int]:
        overrides: dict[str, int] = {}
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT key, value FROM settings WHERE key LIKE 'stage_unlock_%'"
            ).fetchall()
        for row in rows:
            track = str(row["key"])[len("stage_unlock_"):]
            if track in TRACKS:
                try:
                    overrides[track] = max(1, int(row["value"]))
                except (TypeError, ValueError):
                    pass
        return overrides

    def get_stage_progress(
        self,
        unlocked_tiers: dict[str, int] | None = None,
    ) -> dict[str, dict[str, Any]]:
        """Compute per-track progressive stage mastery and unlocked stage numbers."""
        tiers = unlocked_tiers if unlocked_tiers is not None else self.get_unlocked_tiers()
        manual_overrides = self._get_manual_stage_overrides()

        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT i.id, i.tier, i.track, i.payload_json, COALESCE(s.reps, 0) AS reps
                FROM items i
                LEFT JOIN srs_state s ON s.item_id = i.id
                ORDER BY i.tier ASC, i.track ASC, i.id ASC
                """
            ).fetchall()

        grouped: dict[str, dict[int, dict[str, Any]]] = {track: {} for track in TRACKS}
        for row in rows:
            track = row["track"]
            if track not in grouped:
                continue
            if int(row["tier"]) > tiers.get(track, 1):
                continue
            payload = json.loads(row["payload_json"])
            stage_num = int(payload.get("stage", 1))
            stage_title = str(payload.get("stage_title", f"Stage {stage_num}"))
            bucket = grouped[track].setdefault(
                stage_num,
                {
                    "stage": stage_num,
                    "title": stage_title,
                    "total_items": 0,
                    "mastered_items": 0,
                },
            )
            bucket["total_items"] += 1
            if int(row["reps"]) >= STAGE_MASTERY_REPS:
                bucket["mastered_items"] += 1

        progress: dict[str, dict[str, Any]] = {}
        for track in TRACKS:
            stage_nums = sorted(grouped[track].keys())
            if not stage_nums:
                progress[track] = {
                    "unlocked_stage": 1,
                    "max_stage": 1,
                    "stages": [],
                }
                continue

            max_stage = stage_nums[-1]
            unlocked_stage = min(max_stage, max(1, manual_overrides.get(track, 1)))
            stage_list: list[dict[str, Any]] = []

            for stage_num in stage_nums:
                info = grouped[track][stage_num]
                total = info["total_items"]
                mastered = info["mastered_items"]
                required = max(1, math.ceil(total * STAGE_MASTERY_RATIO))
                is_unlocked = stage_num <= unlocked_stage
                is_completed = mastered >= required
                if is_unlocked and is_completed and stage_num == unlocked_stage:
                    # Unlock next stage automatically once >=80% mastered.
                    next_candidates = [s for s in stage_nums if s > stage_num]
                    if next_candidates:
                        unlocked_stage = max(unlocked_stage, next_candidates[0])
                stage_list.append(
                    {
                        "stage": stage_num,
                        "title": info["title"],
                        "total_items": total,
                        "mastered_items": mastered,
                        "required_mastered": required,
                        "unlocked": is_unlocked,
                        "completed": is_completed,
                    }
                )

            # Refresh unlocked flag for any newly promoted stage.
            for entry in stage_list:
                entry["unlocked"] = entry["stage"] <= unlocked_stage

            progress[track] = {
                "unlocked_stage": unlocked_stage,
                "max_stage": max_stage,
                "stages": stage_list,
            }

        return progress

    def unlock_next_stage(self, track: str) -> int:
        """Manually unlock the next stage for `track` and persist in settings."""
        if track not in TRACKS:
            raise ValueError(f"Unknown track {track!r}")
        progress = self.get_stage_progress()[track]
        current = progress["unlocked_stage"]
        max_stage = progress["max_stage"]
        target = min(max_stage, current + 1)
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (f"stage_unlock_{track}", str(target)),
            )
        return target

    def get_unlocked_stages(
        self,
        unlocked_tiers: dict[str, int] | None = None,
    ) -> dict[str, int]:
        progress = self.get_stage_progress(unlocked_tiers=unlocked_tiers)
        return {track: info["unlocked_stage"] for track, info in progress.items()}

    def _track_tier_filter(
        self,
        unlocked_tiers: dict[str, int],
        track: str | None = None,
        table_alias: str = "i",
    ) -> tuple[str, list[Any]]:
        if track is not None:
            max_tier = unlocked_tiers.get(track, 1)
            return f"({table_alias}.track = ? AND {table_alias}.tier <= ?)", [
                track,
                max_tier,
            ]
        parts: list[str] = []
        params: list[Any] = []
        for t_name, max_tier in unlocked_tiers.items():
            parts.append(f"({table_alias}.track = ? AND {table_alias}.tier <= ?)")
            params.extend([t_name, max_tier])
        return "(" + " OR ".join(parts) + ")", params

    def get_due_items(
        self,
        now: datetime | None = None,
        unlocked_tiers: dict[str, int] | None = None,
        track: str | None = None,
        unlocked_stages: dict[str, int] | None = None,
    ) -> list[tuple[dict[str, Any], SrsState]]:
        now_ts = format_timestamp(now if now is not None else utc_now())
        tiers = unlocked_tiers if unlocked_tiers is not None else self.get_unlocked_tiers()
        filter_sql, params = self._track_tier_filter(tiers, track=track)
        params.append(now_ts)
        with self.connection() as conn:
            rows = conn.execute(
                f"""
                SELECT i.id, i.tier, i.track, i.exercise_type, i.payload_json,
                       s.item_id, s.due_at, s.stability, s.difficulty,
                       s.reps, s.lapses, s.avg_response_ms
                FROM items i
                JOIN srs_state s ON s.item_id = i.id
                WHERE {filter_sql} AND s.due_at <= ?
                ORDER BY s.lapses DESC, s.difficulty DESC, s.due_at ASC
                """,
                params,
            ).fetchall()
        results = [(_row_to_item(row), _row_to_srs(row)) for row in rows]
        if unlocked_stages is not None:
            results = [
                (item, state)
                for item, state in results
                if int(item["payload"].get("stage", 1))
                <= unlocked_stages.get(item["track"], 1)
            ]
        return results

    def get_unseen_items(
        self,
        unlocked_tiers: dict[str, int] | None = None,
        track: str | None = None,
        unlocked_stages: dict[str, int] | None = None,
    ) -> list[dict[str, Any]]:
        tiers = unlocked_tiers if unlocked_tiers is not None else self.get_unlocked_tiers()
        filter_sql, params = self._track_tier_filter(tiers, track=track)
        with self.connection() as conn:
            rows = conn.execute(
                f"""
                SELECT i.id, i.tier, i.track, i.exercise_type, i.payload_json
                FROM items i
                LEFT JOIN srs_state s ON s.item_id = i.id
                WHERE {filter_sql} AND s.item_id IS NULL
                ORDER BY i.tier ASC, i.track ASC, i.id ASC
                """,
                params,
            ).fetchall()
        items = [_row_to_item(row) for row in rows]
        if unlocked_stages is not None:
            items = [
                item
                for item in items
                if int(item["payload"].get("stage", 1))
                <= unlocked_stages.get(item["track"], 1)
            ]
        return items

    def get_upcoming_items(
        self,
        now: datetime | None = None,
        unlocked_tiers: dict[str, int] | None = None,
        track: str | None = None,
        unlocked_stages: dict[str, int] | None = None,
    ) -> list[tuple[dict[str, Any], SrsState]]:
        now_ts = format_timestamp(now if now is not None else utc_now())
        tiers = unlocked_tiers if unlocked_tiers is not None else self.get_unlocked_tiers()
        filter_sql, params = self._track_tier_filter(tiers, track=track)
        params.append(now_ts)
        with self.connection() as conn:
            rows = conn.execute(
                f"""
                SELECT i.id, i.tier, i.track, i.exercise_type, i.payload_json,
                       s.item_id, s.due_at, s.stability, s.difficulty,
                       s.reps, s.lapses, s.avg_response_ms
                FROM items i
                JOIN srs_state s ON s.item_id = i.id
                WHERE {filter_sql} AND s.due_at > ?
                ORDER BY s.due_at ASC
                """,
                params,
            ).fetchall()
        results = [(_row_to_item(row), _row_to_srs(row)) for row in rows]
        if unlocked_stages is not None:
            results = [
                (item, state)
                for item, state in results
                if int(item["payload"].get("stage", 1))
                <= unlocked_stages.get(item["track"], 1)
            ]
        return results

    def get_recent_reviews(self, limit: int = 8) -> list[tuple[str, str]]:
        """Return recent (item_id, track) tuples ordered most-recent first."""
        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT r.item_id, i.track
                FROM review_logs r
                JOIN items i ON i.id = r.item_id
                ORDER BY r.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [(row["item_id"], row["track"]) for row in rows]

    def get_weakest_items(self, limit: int = 10) -> list[dict[str, Any]]:
        """Return up to `limit` reviewed items ranked weakest-first."""
        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT i.id, i.tier, i.track, i.exercise_type, i.payload_json,
                       s.lapses, s.difficulty, s.avg_response_ms, s.reps,
                       COUNT(r.id) AS attempts,
                       SUM(CASE WHEN r.correct = 1 THEN 1 ELSE 0 END) AS correct_attempts
                FROM items i
                JOIN srs_state s ON s.item_id = i.id
                JOIN review_logs r ON r.item_id = i.id
                GROUP BY i.id
                ORDER BY (CAST(correct_attempts AS REAL) / COUNT(r.id)) ASC,
                         s.lapses DESC,
                         s.difficulty DESC,
                         s.avg_response_ms DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()

        weakest: list[dict[str, Any]] = []
        for row in rows:
            attempts = int(row["attempts"])
            correct_attempts = int(row["correct_attempts"])
            payload = json.loads(row["payload_json"])
            weakest.append(
                {
                    "item_id": row["id"],
                    "tier": int(row["tier"]),
                    "track": row["track"],
                    "label": payload.get("label", row["id"]),
                    "prompt": payload.get("prompt", ""),
                    "category": payload.get("category", ""),
                    "stage_title": payload.get("stage_title", ""),
                    "clef": payload.get("clef", "treble"),
                    "attempts": attempts,
                    "accuracy": round(correct_attempts / attempts, 4) if attempts else 0.0,
                    "lapses": int(row["lapses"]),
                    "difficulty": round(float(row["difficulty"]), 3),
                    "avg_response_ms": int(row["avg_response_ms"] or 0),
                }
            )
        return weakest

    def get_drill_catalog(self) -> list[dict[str, Any]]:
        """Return every curriculum item with optional review stats for custom drilling."""
        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT i.id, i.tier, i.track, i.exercise_type, i.payload_json,
                       COALESCE(s.lapses, 0) AS lapses,
                       COALESCE(s.difficulty, 5.0) AS difficulty,
                       COALESCE(s.avg_response_ms, 0) AS avg_response_ms,
                       COUNT(r.id) AS attempts,
                       COALESCE(SUM(CASE WHEN r.correct = 1 THEN 1 ELSE 0 END), 0) AS correct_attempts
                FROM items i
                LEFT JOIN srs_state s ON s.item_id = i.id
                LEFT JOIN review_logs r ON r.item_id = i.id
                GROUP BY i.id
                ORDER BY i.tier ASC, i.track ASC, i.id ASC
                """
            ).fetchall()

        catalog: list[dict[str, Any]] = []
        for row in rows:
            attempts = int(row["attempts"] or 0)
            correct_attempts = int(row["correct_attempts"] or 0)
            payload = json.loads(row["payload_json"])
            catalog.append(
                {
                    "item_id": row["id"],
                    "tier": int(row["tier"]),
                    "track": row["track"],
                    "exercise_type": row["exercise_type"],
                    "label": payload.get("label", row["id"]),
                    "prompt": payload.get("prompt", ""),
                    "category": payload.get("category", ""),
                    "stage": int(payload.get("stage", 1)),
                    "stage_title": payload.get("stage_title", ""),
                    "clef": payload.get("clef", "treble"),
                    "attempts": attempts,
                    "accuracy": (
                        round(correct_attempts / attempts, 4) if attempts > 0 else None
                    ),
                    "lapses": int(row["lapses"] or 0),
                    "difficulty": round(float(row["difficulty"]), 3),
                    "avg_response_ms": int(row["avg_response_ms"] or 0),
                }
            )
        return catalog

    def get_daily_goal(self) -> int:
        """Return the user's configured daily exercise goal (default 20)."""
        with self.connection() as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key = 'daily_goal'"
            ).fetchone()
        if row is None:
            return DEFAULT_DAILY_GOAL
        try:
            goal = int(row["value"])
        except (TypeError, ValueError):
            return DEFAULT_DAILY_GOAL
        return max(MIN_DAILY_GOAL, min(MAX_DAILY_GOAL, goal))

    def set_daily_goal(self, goal: int) -> int:
        """Persist a new daily exercise goal (1..500)."""
        if isinstance(goal, bool) or not isinstance(goal, int):
            raise ValueError("daily_goal must be an integer")
        if goal < MIN_DAILY_GOAL or goal > MAX_DAILY_GOAL:
            raise ValueError(
                f"daily_goal {goal} must be in [{MIN_DAILY_GOAL}, {MAX_DAILY_GOAL}]"
            )
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO settings (key, value) VALUES ('daily_goal', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (str(goal),),
            )
        return goal

    def get_chord_window_ms(self) -> int:
        """Return the timing window (ms) for grouping simultaneous MIDI chord notes."""
        with self.connection() as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key = 'chord_window_ms'"
            ).fetchone()
        if row is None:
            return DEFAULT_CHORD_WINDOW_MS
        try:
            window_ms = int(row["value"])
        except (TypeError, ValueError):
            return DEFAULT_CHORD_WINDOW_MS
        return max(MIN_CHORD_WINDOW_MS, min(MAX_CHORD_WINDOW_MS, window_ms))

    def set_chord_window_ms(self, window_ms: int) -> int:
        """Persist a new chord arrival timing window (100..1500 ms)."""
        if isinstance(window_ms, bool) or not isinstance(window_ms, int):
            raise ValueError("chord_window_ms must be an integer")
        if window_ms < MIN_CHORD_WINDOW_MS or window_ms > MAX_CHORD_WINDOW_MS:
            raise ValueError(
                f"chord_window_ms {window_ms} must be in "
                f"[{MIN_CHORD_WINDOW_MS}, {MAX_CHORD_WINDOW_MS}]"
            )
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO settings (key, value) VALUES ('chord_window_ms', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (str(window_ms),),
            )
        return window_ms

    def record_benchmark(
        self,
        tier: int,
        track: str,
        correct_count: int,
        wrong_count: int,
        completed_at: datetime | None = None,
    ) -> dict[str, Any]:
        """Insert a 60-second benchmark run and return the saved record + unlock status."""
        if isinstance(tier, bool) or not isinstance(tier, int) or tier < 1 or tier > MAX_TIER:
            raise ValueError(f"tier must be an integer in [1, {MAX_TIER}]")
        if track not in TRACKS:
            raise ValueError(f"Unknown track {track!r}")
        if (
            isinstance(correct_count, bool)
            or not isinstance(correct_count, int)
            or correct_count < 0
        ):
            raise ValueError("correct_count must be a non-negative integer")
        if (
            isinstance(wrong_count, bool)
            or not isinstance(wrong_count, int)
            or wrong_count < 0
        ):
            raise ValueError("wrong_count must be a non-negative integer")

        total = correct_count + wrong_count
        accuracy = round(correct_count / total, 4) if total > 0 else 0.0
        timestamp = format_timestamp(
            completed_at if completed_at is not None else utc_now()
        )

        prev_unlocked = self.get_unlocked_tiers().get(track, 1)

        with self.connection() as conn:
            cursor = conn.execute(
                """
                INSERT INTO benchmarks (
                    tier, track, correct_count, wrong_count, accuracy, completed_at
                )
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (tier, track, correct_count, wrong_count, accuracy, timestamp),
            )
            row_id = int(cursor.lastrowid or 0)

        new_unlocked = self.get_unlocked_tiers().get(track, 1)
        passed = (
            accuracy >= BENCHMARK_UNLOCK_ACCURACY
            and correct_count >= BENCHMARK_TARGET_CRPM
        )
        return {
            "benchmark": {
                "id": row_id,
                "tier": tier,
                "track": track,
                "correct_count": correct_count,
                "wrong_count": wrong_count,
                "accuracy": accuracy,
                "completed_at": timestamp,
            },
            "passed": passed,
            "unlocked_next_tier": new_unlocked > prev_unlocked,
            "new_unlocked_tier": new_unlocked,
            "target_crpm": BENCHMARK_TARGET_CRPM,
            "target_accuracy": BENCHMARK_UNLOCK_ACCURACY,
        }

    def get_daily_streak(
        self,
        today: date | None = None,
        daily_goal: int | None = None,
    ) -> int:
        """Count consecutive UTC days meeting `daily_goal` reviews."""
        ref_day = today if today is not None else datetime.now(timezone.utc).date()
        goal = daily_goal if daily_goal is not None else self.get_daily_goal()
        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT substr(reviewed_at, 1, 10) AS review_day,
                       COUNT(*) AS review_count
                FROM review_logs
                GROUP BY review_day
                HAVING COUNT(*) >= ?
                ORDER BY review_day DESC
                """,
                (goal,),
            ).fetchall()

        qualifying_days = {date.fromisoformat(row["review_day"]) for row in rows}
        if not qualifying_days:
            return 0

        if ref_day in qualifying_days:
            cursor = ref_day
        elif (ref_day - timedelta(days=1)) in qualifying_days:
            cursor = ref_day - timedelta(days=1)
        else:
            return 0

        streak = 0
        while cursor in qualifying_days:
            streak += 1
            cursor -= timedelta(days=1)
        return streak

    def get_activity_window(
        self,
        days: int,
        today: date | None = None,
        daily_goal: int | None = None,
    ) -> dict[str, Any]:
        """Return per-day review activity and aggregates for the last `days` UTC days."""
        ref_day = today if today is not None else datetime.now(timezone.utc).date()
        goal = daily_goal if daily_goal is not None else self.get_daily_goal()
        start_day = ref_day - timedelta(days=days - 1)

        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT substr(reviewed_at, 1, 10) AS review_day,
                       COUNT(*) AS reviews,
                       COALESCE(SUM(CASE WHEN correct = 1 THEN 1 ELSE 0 END), 0) AS correct_reviews
                FROM review_logs
                WHERE substr(reviewed_at, 1, 10) >= ? AND substr(reviewed_at, 1, 10) <= ?
                GROUP BY review_day
                """,
                (start_day.isoformat(), ref_day.isoformat()),
            ).fetchall()

        by_day = {
            row["review_day"]: (int(row["reviews"]), int(row["correct_reviews"]))
            for row in rows
        }

        series: list[dict[str, Any]] = []
        total_reviews = 0
        total_correct = 0
        active_days = 0
        days_met_goal = 0

        for offset in range(days):
            day = start_day + timedelta(days=offset)
            iso = day.isoformat()
            reviews, correct = by_day.get(iso, (0, 0))
            accuracy = round(correct / reviews, 4) if reviews > 0 else 0.0
            goal_met = reviews >= goal
            if reviews > 0:
                active_days += 1
            if goal_met:
                days_met_goal += 1
            total_reviews += reviews
            total_correct += correct
            series.append(
                {
                    "date": iso,
                    "weekday": day.strftime("%a"),
                    "reviews": reviews,
                    "correct": correct,
                    "accuracy": accuracy,
                    "goal_met": goal_met,
                }
            )

        return {
            "days": series,
            "summary": {
                "reviews": total_reviews,
                "correct": total_correct,
                "accuracy": (
                    round(total_correct / total_reviews, 4)
                    if total_reviews > 0
                    else 0.0
                ),
                "active_days": active_days,
                "days_met_goal": days_met_goal,
                "daily_goal": goal,
            },
        }

    def get_benchmarks(self) -> list[dict[str, Any]]:
        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT id, tier, track, correct_count, wrong_count, accuracy, completed_at
                FROM benchmarks
                ORDER BY completed_at ASC, id ASC
                """
            ).fetchall()
        return [
            {
                "id": int(row["id"]),
                "tier": int(row["tier"]),
                "track": row["track"],
                "correct_count": int(row["correct_count"]),
                "wrong_count": int(row["wrong_count"]),
                "accuracy": float(row["accuracy"]),
                "completed_at": row["completed_at"],
            }
            for row in rows
        ]

    def get_stats(self, now: datetime | None = None) -> dict[str, Any]:
        """Aggregate dashboard stats for GET /api/stats."""
        current = now if now is not None else utc_now()
        now_ts = format_timestamp(current)
        unlocked_tiers = self.get_unlocked_tiers()

        with self.connection() as conn:
            totals = conn.execute(
                """
                SELECT COUNT(*) AS total_reviews,
                       COALESCE(SUM(CASE WHEN correct = 1 THEN 1 ELSE 0 END), 0) AS correct_reviews
                FROM review_logs
                """
            ).fetchone()

            track_rows = conn.execute(
                """
                SELECT i.track,
                       COUNT(i.id) AS total_items,
                       COUNT(s.item_id) AS seen_items,
                       SUM(CASE WHEN s.item_id IS NOT NULL AND s.due_at <= ? THEN 1 ELSE 0 END) AS due_items,
                       SUM(CASE WHEN s.reps >= 2 AND s.stability >= 3.0 THEN 1 ELSE 0 END) AS mastered_items
                FROM items i
                LEFT JOIN srs_state s ON s.item_id = i.id
                GROUP BY i.track
                """,
                (now_ts,),
            ).fetchall()

        total_reviews = int(totals["total_reviews"])
        correct_reviews = int(totals["correct_reviews"])
        accuracy = (
            round(correct_reviews / total_reviews, 4) if total_reviews > 0 else 0.0
        )

        track_progress: dict[str, dict[str, int]] = {}
        total_due = 0
        for row in track_rows:
            due = int(row["due_items"] or 0)
            total_due += due
            track_progress[row["track"]] = {
                "total_items": int(row["total_items"]),
                "seen_items": int(row["seen_items"]),
                "due_items": due,
                "mastered_items": int(row["mastered_items"] or 0),
            }

        daily_goal = self.get_daily_goal()
        chord_window_ms = self.get_chord_window_ms()
        weekly = self.get_activity_window(days=7, today=current.date(), daily_goal=daily_goal)
        monthly = self.get_activity_window(days=30, today=current.date(), daily_goal=daily_goal)
        today_reviews = weekly["days"][-1]["reviews"] if weekly["days"] else 0

        return {
            "unlocked_tiers": unlocked_tiers,
            "stage_progress": self.get_stage_progress(unlocked_tiers=unlocked_tiers),
            "daily_goal": daily_goal,
            "chord_window_ms": chord_window_ms,
            "today_reviews": today_reviews,
            "daily_goal_met": today_reviews >= daily_goal,
            "daily_streak": self.get_daily_streak(
                today=current.date(), daily_goal=daily_goal
            ),
            "total_reviews": total_reviews,
            "accuracy": accuracy,
            "due_count": total_due,
            "weakest_items": self.get_weakest_items(limit=10),
            "track_progress": track_progress,
            "weekly_activity": weekly,
            "monthly_activity": monthly,
            "benchmarks": self.get_benchmarks(),
            "benchmark_targets": {
                "target_crpm": BENCHMARK_TARGET_CRPM,
                "target_accuracy": BENCHMARK_UNLOCK_ACCURACY,
            },
        }
