"""Unit tests for nsound_forge.audio_engine and the /api/audio Flask endpoint."""

from __future__ import annotations

import array
import io
import math
import sys
import wave

import pytest

from nsound_forge import audio_engine
from nsound_forge.main import create_app


def _parse_wav(data: bytes) -> tuple[wave._wave_params, array.array]:
    """Decode WAV bytes and return (wave_params, signed_16bit_samples)."""
    assert data[:4] == b"RIFF"
    assert data[8:12] == b"WAVE"
    with wave.open(io.BytesIO(data), "rb") as wav_file:
        params = wav_file.getparams()
        raw = wav_file.readframes(params.nframes)
    samples = array.array("h")
    samples.frombytes(raw)
    if sys.byteorder != "little":
        samples.byteswap()
    return params, samples


def test_midi_to_freq_known_pitches() -> None:
    assert math.isclose(audio_engine.midi_to_freq(69), 440.0, rel_tol=1e-9)
    assert math.isclose(audio_engine.midi_to_freq(60), 261.6255653006, rel_tol=1e-9)
    assert math.isclose(audio_engine.midi_to_freq(57), 220.0, rel_tol=1e-9)
    assert math.isclose(audio_engine.midi_to_freq(81), 880.0, rel_tol=1e-9)


def test_midi_to_freq_rejects_invalid_inputs() -> None:
    for bad in (-1, 128, 200, True, "60", 60.5):
        with pytest.raises(ValueError):
            audio_engine.midi_to_freq(bad)  # type: ignore[arg-type]


def test_render_note_valid_wav_and_distinct_pitches() -> None:
    audio_engine.clear_cache()

    wav_c4 = audio_engine.render_note(60, duration_s=0.35)
    wav_g4 = audio_engine.render_note(67, duration_s=0.35)

    params_c4, samples_c4 = _parse_wav(wav_c4)
    params_g4, samples_g4 = _parse_wav(wav_g4)

    expected_frames = math.ceil(0.35 * audio_engine.SAMPLE_RATE)
    assert params_c4.nchannels == 1
    assert params_c4.sampwidth == 2
    assert params_c4.framerate == audio_engine.SAMPLE_RATE
    assert params_c4.nframes == expected_frames
    assert params_g4.nframes == expected_frames

    # Audio must contain non-zero signal within safe 16-bit headroom.
    peak_c4 = max(abs(s) for s in samples_c4)
    peak_g4 = max(abs(s) for s in samples_g4)
    assert 10000 < peak_c4 <= int(32767 * audio_engine.PEAK_HEADROOM) + 2
    assert 10000 < peak_g4 <= int(32767 * audio_engine.PEAK_HEADROOM) + 2

    # Distinct MIDI notes must produce distinct waveforms.
    assert wav_c4 != wav_g4


def test_render_note_lru_cache_hit() -> None:
    audio_engine.clear_cache()

    first = audio_engine.render_note(64, duration_s=0.25)
    info_after_first = audio_engine._render_note_cached.cache_info()
    assert info_after_first.misses == 1
    assert info_after_first.hits == 0

    second = audio_engine.render_note(64, duration_s=0.25)
    info_after_second = audio_engine._render_note_cached.cache_info()
    assert info_after_second.hits == 1
    assert first is second


def test_render_chord_simultaneous_and_arpeggiated() -> None:
    audio_engine.clear_cache()

    simultaneous = audio_engine.render_chord([60, 64, 67], duration_s=0.4)
    arpeggiated = audio_engine.render_chord(
        [60, 64, 67], duration_s=0.4, arpeggiate_ms=80
    )

    sim_params, sim_samples = _parse_wav(simultaneous)
    arp_params, arp_samples = _parse_wav(arpeggiated)

    expected_sim = math.ceil(0.4 * audio_engine.SAMPLE_RATE)
    expected_extra = 2 * int(round(0.08 * audio_engine.SAMPLE_RATE))

    assert sim_params.nframes == expected_sim
    assert arp_params.nframes == expected_sim + expected_extra
    assert max(abs(s) for s in sim_samples) > 10000
    assert max(abs(s) for s in arp_samples) > 10000
    assert simultaneous != arpeggiated


def test_render_sequence_with_distinct_durations_and_rest() -> None:
    audio_engine.clear_cache()

    events = [
        ([60], 0.20),
        ([], 0.15),
        ([64, 67], 0.30),
    ]
    wav_bytes = audio_engine.render_sequence(events)
    params, samples = _parse_wav(wav_bytes)

    n0 = math.ceil(0.20 * audio_engine.SAMPLE_RATE)
    n1 = math.ceil(0.15 * audio_engine.SAMPLE_RATE)
    n2 = math.ceil(0.30 * audio_engine.SAMPLE_RATE)
    assert params.nframes == n0 + n1 + n2

    # First and third segments must be audible; middle rest segment must be silent.
    assert max(abs(s) for s in samples[:n0]) > 10000
    assert all(s == 0 for s in samples[n0 : n0 + n1])
    assert max(abs(s) for s in samples[n0 + n1 :]) > 10000


def test_build_cadence_events_major_and_minor() -> None:
    c_major = audio_engine.build_cadence_events("C", chord_duration_s=0.2, pause_s=0.1)
    a_minor = audio_engine.build_cadence_events("Am", chord_duration_s=0.2, pause_s=0.1)

    assert len(c_major) == 5
    assert len(a_minor) == 5
    # Final event is a rest; first four events are chords.
    assert c_major[-1] == ([], 0.1)
    assert a_minor[-1] == ([], 0.1)
    assert c_major[0][0] != a_minor[0][0]

    # Rendered cadence sequence must be valid non-empty WAV.
    wav_bytes = audio_engine.render_sequence(c_major)
    params, samples = _parse_wav(wav_bytes)
    assert params.nframes > 0
    assert max(abs(s) for s in samples) > 10000


def test_audio_engine_rejects_invalid_arguments() -> None:
    with pytest.raises(ValueError):
        audio_engine.render_note(60, duration_s=0.0)
    with pytest.raises(ValueError):
        audio_engine.render_note(60, duration_s=99.0)
    with pytest.raises(ValueError):
        audio_engine.render_chord([])
    with pytest.raises(ValueError):
        audio_engine.render_chord([60, 64], arpeggiate_ms=-5)
    with pytest.raises(ValueError):
        audio_engine.render_sequence([])
    with pytest.raises(ValueError):
        audio_engine.build_cadence_events("H#")


def test_flask_api_audio_endpoints() -> None:
    app = create_app()
    client = app.test_client()

    # Single note (Middle C)
    resp_note = client.get("/api/audio?type=note&notes=60&duration=0.25")
    assert resp_note.status_code == 200
    assert resp_note.mimetype == "audio/wav"
    params_note, samples_note = _parse_wav(resp_note.data)
    assert params_note.framerate == audio_engine.SAMPLE_RATE
    assert max(abs(s) for s in samples_note) > 10000

    # Chord with tonal-center cadence
    resp_chord = client.get(
        "/api/audio?type=chord&notes=60,64,67&duration=0.3&cadence_key=C"
    )
    assert resp_chord.status_code == 200
    assert resp_chord.mimetype == "audio/wav"
    params_chord, _ = _parse_wav(resp_chord.data)
    assert params_chord.nframes > params_note.nframes

    # Sequence
    resp_seq = client.get("/api/audio?type=sequence&notes=60@0.15;62@0.15;64@0.2")
    assert resp_seq.status_code == 200
    assert resp_seq.mimetype == "audio/wav"
    params_seq, samples_seq = _parse_wav(resp_seq.data)
    assert params_seq.nframes > 0
    assert max(abs(s) for s in samples_seq) > 10000

    # Validation errors return 400 JSON
    assert client.get("/api/audio?type=note").status_code == 400
    assert client.get("/api/audio?type=note&notes=60,64").status_code == 400
    assert client.get("/api/audio?type=note&notes=999").status_code == 400
    assert client.get("/api/audio?type=bogus&notes=60").status_code == 400


if __name__ == "__main__":
    sys.exit(pytest.main([__file__]))
