"""Smoke tests for Milestone 3 frontend templates and static assets."""

from __future__ import annotations

import sys

import pytest

from nsound_forge.main import create_app
from nsound_forge.terminology import load_terminology, parse_terminology_yaml


def test_index_html_and_static_assets_served() -> None:
    app = create_app(db_path=":memory:")
    client = app.test_client()

    resp = client.get("/")
    assert resp.status_code == 200
    assert resp.mimetype == "text/html"
    html = resp.get_data(as_text=True)

    assert "NsoundForge" in html
    assert "vexflow@5.0.0" in html
    assert "bench-timer" in html
    assert "bench-clef-select" in html
    assert "bench-piano-sync-badge" in html
    assert "daily-goal-form" in html
    assert "chord-window-form" in html
    assert "activity-chart" in html
    assert "crpm-chart" in html
    assert "btn-hint-staff" in html
    assert "btn-hint-c-notes" in html
    assert "btn-hint-keys" in html
    assert "hint-staff-lines" in html
    assert "hint-staff-spaces" in html
    assert "hint-lines-caption" in html
    assert "octave-remap-modal" in html
    assert "btn-octave-remap" in html
    assert "btn-remap-continue" in html
    assert "piano-sync-badge" in html
    assert "weakest-drill-bar" in html
    assert "drill-selected-chips" in html
    assert "btn-drill-top-pair" in html
    assert "btn-drill-clear" in html
    assert "data-drill-type" in html
    assert "data-drill-sort" in html
    assert "btn-drill-selected-weakest" in html
    assert "/static/style.css" in html
    assert "/static/notation.js" in html
    assert "/static/piano.js" in html
    assert "/static/app.js" in html

    for path, expected_snippet in (
        ("/static/style.css", ".remap-modal-backdrop"),
        ("/static/notation.js", "drawNoteLabel"),
        ("/static/piano.js", "setExactRange"),
        ("/static/app.js", "BENCH_INTER_ITEM_GAP_MS"),
    ):
        asset = client.get(path)
        assert asset.status_code == 200, f"Failed to serve {path}"
        assert expected_snippet in asset.get_data(as_text=True)


def test_terminology_yaml_and_api_endpoint() -> None:
    terms = load_terminology()
    assert len(terms) >= 20

    by_term = {entry["term"].lower(): entry for entry in terms}
    assert "major scale" in by_term
    assert "accidental" in by_term
    assert "accidentals" in by_term["accidental"]["aliases"]
    assert "major 2nd" in by_term
    assert "major 3rd" in by_term
    assert "perfect 5th" in by_term

    for entry in terms:
        assert entry["url"].startswith("https://en.wikipedia.org/wiki/")
        assert isinstance(entry["summary"], str) and len(entry["summary"]) > 10

    app = create_app(db_path=":memory:")
    client = app.test_client()
    resp = client.get("/api/terminology")
    assert resp.status_code == 200
    payload = resp.get_json()
    assert len(payload["terms"]) == len(terms)

    with pytest.raises(ValueError):
        parse_terminology_yaml("- term: bad\n  url: http://insecure.example\n")
    with pytest.raises(ValueError):
        parse_terminology_yaml("- term: missing_url\n  summary: Oops\n")


if __name__ == "__main__":
    sys.exit(pytest.main([__file__]))
