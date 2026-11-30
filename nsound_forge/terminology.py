"""Loader for nsound_forge/terminology.yaml (Wikipedia glossary links)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

_DEFAULT_YAML_PATH = Path(__file__).resolve().parent / "terminology.yaml"


def parse_terminology_yaml(text: str) -> list[dict[str, Any]]:
    """Parse the flat YAML list of terminology entries without external deps."""
    entries: list[dict[str, Any]] = []
    current: dict[str, str] | None = None

    def _flush(raw: dict[str, str] | None) -> None:
        if raw is None:
            return
        term = raw.get("term", "").strip()
        url = raw.get("url", "").strip()
        summary = raw.get("summary", "").strip()
        if not term or not url:
            raise ValueError(f"Terminology entry missing required term/url: {raw!r}")
        if not url.startswith("https://"):
            raise ValueError(f"Terminology URL must use https://, got {url!r}")
        aliases_raw = raw.get("aliases", "")
        aliases = [a.strip() for a in aliases_raw.split(",") if a.strip()]
        entries.append(
            {
                "term": term,
                "aliases": aliases,
                "url": url,
                "summary": summary,
            }
        )

    for line_no, raw_line in enumerate(text.splitlines(), start=1):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("- "):
            _flush(current)
            current = {}
            stripped = stripped[2:].strip()
        elif current is None:
            raise ValueError(f"Unexpected content before list item on line {line_no}")

        if ":" not in stripped:
            raise ValueError(f"Expected 'key: value' on line {line_no}: {raw_line!r}")
        key, value = stripped.split(":", 1)
        cleaned_val = value.strip()
        if (
            len(cleaned_val) >= 2
            and cleaned_val[0] == cleaned_val[-1]
            and cleaned_val[0] in ("'", '"')
        ):
            cleaned_val = cleaned_val[1:-1]
        current[key.strip()] = cleaned_val

    _flush(current)
    return entries


def load_terminology(path: Path | None = None) -> list[dict[str, Any]]:
    """Load and validate musical terminology entries from terminology.yaml."""
    target = path if path is not None else _DEFAULT_YAML_PATH
    return parse_terminology_yaml(target.read_text(encoding="utf-8"))
