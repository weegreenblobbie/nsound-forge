"""Audio synthesis bridge wrapping Nsound into cached 16-bit PCM WAV bytes."""

from __future__ import annotations

import array
import functools
import io
import math
import sys
import wave
from typing import Sequence

import Nsound

SAMPLE_RATE: int = 44100
CHANNELS: int = 1
SAMPLE_WIDTH_BYTES: int = 2
MIDI_MIN: int = 0
MIDI_MAX: int = 127
MAX_DURATION_S: float = 30.0
MAX_ARPEGGIATE_MS: int = 2000
PEAK_HEADROOM: float = 0.85

# (harmonic_number, relative_amplitude, decay_scale, sustain_amplitude)
_HARMONICS: tuple[tuple[int, float, float, float], ...] = (
    (1, 1.00, 1.00, 0.55),
    (2, 0.35, 0.60, 0.25),
    (3, 0.14, 0.40, 0.10),
    (4, 0.05, 0.25, 0.03),
)

# Tonic MIDI note numbers centered around middle C (C4 = 60).
_KEY_TONICS: dict[str, int] = {
    "C": 60,
    "B#": 60,
    "C#": 61,
    "DB": 61,
    "D": 62,
    "D#": 63,
    "EB": 63,
    "E": 64,
    "FB": 64,
    "F": 65,
    "E#": 65,
    "F#": 66,
    "GB": 66,
    "G": 67,
    "G#": 68,
    "AB": 68,
    "A": 69,
    "A#": 70,
    "BB": 70,
    "B": 71,
    "CB": 71,
}


def _validate_midi_note(midi_note: int) -> int:
    if isinstance(midi_note, bool) or not isinstance(midi_note, int):
        raise ValueError(f"MIDI note must be an int, got {type(midi_note).__name__}")
    if midi_note < MIDI_MIN or midi_note > MIDI_MAX:
        raise ValueError(
            f"MIDI note {midi_note} out of range [{MIDI_MIN}, {MIDI_MAX}]"
        )
    return midi_note


def _validate_duration(duration_s: float) -> float:
    if isinstance(duration_s, bool) or not isinstance(duration_s, (int, float)):
        raise ValueError("duration_s must be a finite positive number")
    duration = float(duration_s)
    if not math.isfinite(duration) or duration <= 0.0 or duration > MAX_DURATION_S:
        raise ValueError(
            f"duration_s {duration_s} must be in (0, {MAX_DURATION_S}]"
        )
    return duration


def midi_to_freq(midi_note: int) -> float:
    """Convert a MIDI note number (0..127) to frequency in Hz (A4 = 440 Hz)."""
    note = _validate_midi_note(midi_note)
    return 440.0 * (2.0 ** ((note - 69) / 12.0))


def _synthesize_note_buffer(midi_note: int, duration_s: float) -> Nsound.Buffer:
    """Synthesize a single warm harmonic note with an ADSR envelope."""
    freq = midi_to_freq(midi_note)
    sr = float(SAMPLE_RATE)
    nyquist = sr * 0.5
    sine = Nsound.Sine(sr)

    attack = min(0.01, duration_s * 0.1)
    base_decay = min(0.25, duration_s * 0.35)
    release = min(0.12, duration_s * 0.25)

    out: Nsound.Buffer | None = None
    for harmonic, amplitude, decay_scale, sustain in _HARMONICS:
        partial_freq = harmonic * freq
        if partial_freq >= nyquist:
            break
        partial = sine.generate(duration_s, partial_freq)
        env = Nsound.EnvelopeAdsr(
            sr,
            attack,
            base_decay * decay_scale,
            sustain,
            release,
        )
        shaped = env.shape(partial) * amplitude
        if out is None:
            out = shaped
        else:
            out += shaped

    if out is None:
        return Nsound.Buffer.zeros(max(1, math.ceil(duration_s * SAMPLE_RATE)))

    out.normalize()
    return out


def _synthesize_chord_buffer(
    midi_notes: tuple[int, ...],
    duration_s: float,
    arpeggiate_ms: int = 0,
) -> Nsound.Buffer:
    """Synthesize a simultaneous or arpeggiated chord into a single Buffer."""
    mix = Nsound.Buffer()
    step_samples = int(round((arpeggiate_ms / 1000.0) * SAMPLE_RATE))

    for index, midi_note in enumerate(midi_notes):
        note_buf = _synthesize_note_buffer(midi_note, duration_s)
        offset = index * step_samples
        if index == 0 and offset == 0:
            mix = note_buf
        else:
            mix.add(note_buf, offset)

    return mix


def _buffer_to_wav_bytes(buf: Nsound.Buffer) -> bytes:
    """Normalize an Nsound.Buffer with headroom and encode as 16-bit PCM WAV."""
    samples = buf.toList()
    if samples:
        peak = buf.getMaxMagnitude()
        scale = (PEAK_HEADROOM / peak) if peak > 0.0 else 0.0
        pcm = array.array(
            "h",
            (
                max(-32767, min(32767, int(round(sample * scale * 32767.0))))
                for sample in samples
            ),
        )
        if sys.byteorder != "little":
            pcm.byteswap()
        raw_frames = pcm.tobytes()
    else:
        raw_frames = b""

    wav_io = io.BytesIO()
    with wave.open(wav_io, "wb") as wav_file:
        wav_file.setnchannels(CHANNELS)
        wav_file.setsampwidth(SAMPLE_WIDTH_BYTES)
        wav_file.setframerate(SAMPLE_RATE)
        wav_file.writeframes(raw_frames)
    return wav_io.getvalue()


@functools.lru_cache(maxsize=256)
def _render_note_cached(midi_note: int, duration_s: float) -> bytes:
    buf = _synthesize_note_buffer(midi_note, duration_s)
    return _buffer_to_wav_bytes(buf)


@functools.lru_cache(maxsize=256)
def _render_chord_cached(
    midi_notes: tuple[int, ...],
    duration_s: float,
    arpeggiate_ms: int,
) -> bytes:
    buf = _synthesize_chord_buffer(midi_notes, duration_s, arpeggiate_ms)
    return _buffer_to_wav_bytes(buf)


@functools.lru_cache(maxsize=256)
def _render_sequence_cached(
    events: tuple[tuple[tuple[int, ...], float], ...],
) -> bytes:
    timeline = Nsound.Buffer()
    for notes, duration_s in events:
        if notes:
            segment = _synthesize_chord_buffer(notes, duration_s)
            peak = segment.getMaxMagnitude()
            if peak > 0.0:
                segment *= 1.0 / peak
        else:
            segment = Nsound.Buffer.zeros(max(1, math.ceil(duration_s * SAMPLE_RATE)))
        timeline << segment
    return _buffer_to_wav_bytes(timeline)


def render_note(midi_note: int, duration_s: float = 1.0) -> bytes:
    """Render a single MIDI note to 16-bit PCM WAV bytes."""
    note = _validate_midi_note(midi_note)
    duration = _validate_duration(duration_s)
    return _render_note_cached(note, duration)


def render_chord(
    midi_notes: Sequence[int],
    duration_s: float = 1.5,
    arpeggiate_ms: int = 0,
) -> bytes:
    """Render a chord (simultaneous or arpeggiated) to 16-bit PCM WAV bytes."""
    if not midi_notes:
        raise ValueError("midi_notes must not be empty")
    notes_tuple = tuple(_validate_midi_note(note) for note in midi_notes)
    duration = _validate_duration(duration_s)
    if isinstance(arpeggiate_ms, bool) or not isinstance(arpeggiate_ms, int):
        raise ValueError("arpeggiate_ms must be an int")
    if arpeggiate_ms < 0 or arpeggiate_ms > MAX_ARPEGGIATE_MS:
        raise ValueError(
            f"arpeggiate_ms {arpeggiate_ms} must be in [0, {MAX_ARPEGGIATE_MS}]"
        )
    total_duration = duration + (len(notes_tuple) - 1) * (arpeggiate_ms / 1000.0)
    if total_duration > MAX_DURATION_S:
        raise ValueError(
            f"total chord duration {total_duration:.2f}s exceeds {MAX_DURATION_S}s"
        )
    return _render_chord_cached(notes_tuple, duration, arpeggiate_ms)


def render_sequence(
    events: Sequence[tuple[Sequence[int], float]],
) -> bytes:
    """Render a sequence of (midi_notes, duration_s) events to WAV bytes.

    An event with an empty note list renders silence (a rest) for duration_s.
    """
    if not events:
        raise ValueError("events must not be empty")

    normalized: list[tuple[tuple[int, ...], float]] = []
    total_duration = 0.0
    for notes, duration_s in events:
        duration = _validate_duration(duration_s)
        total_duration += duration
        if total_duration > MAX_DURATION_S:
            raise ValueError(
                f"total sequence duration {total_duration:.2f}s exceeds {MAX_DURATION_S}s"
            )
        notes_tuple = tuple(_validate_midi_note(note) for note in notes)
        normalized.append((notes_tuple, duration))

    return _render_sequence_cached(tuple(normalized))


def build_cadence_events(
    key: str,
    chord_duration_s: float = 0.45,
    pause_s: float = 0.35,
) -> list[tuple[list[int], float]]:
    """Build a short I-IV-V-I (or i-iv-V-i) tonal-center cadence plus a pause."""
    cleaned = key.strip()
    if not cleaned:
        raise ValueError("cadence key must not be empty")

    is_minor = cleaned.endswith("m") and len(cleaned) >= 2
    root_name = cleaned[:-1] if is_minor else cleaned
    tonic = _KEY_TONICS.get(root_name.upper())
    if tonic is None:
        raise ValueError(f"Unknown musical key: {key!r}")

    chord_dur = _validate_duration(chord_duration_s)
    pause_dur = _validate_duration(pause_s)

    if is_minor:
        # i - iv - V - i with smooth voice leading around middle register.
        chords = [
            [tonic - 12, tonic, tonic + 3, tonic + 7],
            [tonic - 7, tonic, tonic + 5, tonic + 8],
            [tonic - 5, tonic - 1, tonic + 2, tonic + 7],
            [tonic - 12, tonic, tonic + 3, tonic + 7],
        ]
    else:
        # I - IV - V - I with smooth voice leading.
        chords = [
            [tonic - 12, tonic, tonic + 4, tonic + 7],
            [tonic - 7, tonic, tonic + 5, tonic + 9],
            [tonic - 5, tonic - 1, tonic + 2, tonic + 7],
            [tonic - 12, tonic, tonic + 4, tonic + 7],
        ]

    events: list[tuple[list[int], float]] = [
        (chord, chord_dur) for chord in chords
    ]
    events.append(([], pause_dur))
    return events


def clear_cache() -> None:
    """Clear all LRU audio synthesis caches."""
    _render_note_cached.cache_clear()
    _render_chord_cached.cache_clear()
    _render_sequence_cached.cache_clear()
