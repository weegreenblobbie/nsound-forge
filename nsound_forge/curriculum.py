"""Curriculum definitions and item generators for NsoundForge (Tier 1)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

_SHARP_NAMES: tuple[str, ...] = (
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
)
_FLAT_NAMES: tuple[str, ...] = (
    "C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B",
)

MAJOR_SCALE_INTERVALS: tuple[int, ...] = (0, 2, 4, 5, 7, 9, 11, 12)
MAJOR_TRIAD_INTERVALS: tuple[int, ...] = (0, 4, 7)
MINOR_TRIAD_INTERVALS: tuple[int, ...] = (0, 3, 7)


@dataclass(frozen=True)
class CurriculumItem:
    """A single learnable exercise item stored in SQLite."""

    id: str
    tier: int
    track: str
    exercise_type: str
    payload: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "tier": self.tier,
            "track": self.track,
            "exercise_type": self.exercise_type,
            "payload": self.payload,
        }


def midi_to_note_name(midi_note: int, prefer_flats: bool = False) -> str:
    """Return scientific pitch notation (e.g. 60 -> 'C4', 70 -> 'Bb4')."""
    if midi_note < 0 or midi_note > 127:
        raise ValueError(f"MIDI note {midi_note} out of range [0, 127]")
    names = _FLAT_NAMES if prefer_flats else _SHARP_NAMES
    octave = (midi_note // 12) - 1
    return f"{names[midi_note % 12]}{octave}"


def midi_to_vexflow(midi_note: int, prefer_flats: bool = False) -> str:
    """Return VexFlow pitch key notation (e.g. 60 -> 'c/4', 70 -> 'bb/4')."""
    name = midi_to_note_name(midi_note, prefer_flats=prefer_flats)
    pitch_class = name[:-1].lower()
    octave = name[-1]
    return f"{pitch_class}/{octave}"


def _audio_url(
    audio_type: str,
    notes_spec: str,
    *,
    duration: float | None = None,
    cadence_key: str | None = None,
    arpeggiate_ms: int | None = None,
) -> str:
    params: dict[str, str] = {"type": audio_type, "notes": notes_spec}
    if duration is not None:
        params["duration"] = f"{duration:g}"
    if cadence_key:
        params["cadence_key"] = cadence_key
    if arpeggiate_ms:
        params["arpeggiate_ms"] = str(arpeggiate_ms)
    return f"/api/audio?{urlencode(params)}"


def _tier1_sight_items() -> list[CurriculumItem]:
    items: list[CurriculumItem] = []

    # 1. Landmark notes (Middle C, Treble G, Treble C, Bass F, Bass C)
    landmarks = [
        ("middle_c_treble", 60, "treble", "Middle C (C4)"),
        ("middle_c_bass", 60, "bass", "Middle C (C4)"),
        ("treble_g", 67, "treble", "Treble G (G4)"),
        ("treble_c5", 72, "treble", "Treble C (C5)"),
        ("bass_f", 53, "bass", "Bass F (F3)"),
        ("bass_c3", 48, "bass", "Bass C (C3)"),
    ]
    for slug, midi_note, clef, label in landmarks:
        items.append(
            CurriculumItem(
                id=f"t1:sight:landmark:{slug}",
                tier=1,
                track="sight",
                exercise_type="visual_midi",
                payload={
                    "category": "landmark_note",
                    "prompt": f"Play landmark note {label} on the {clef} staff",
                    "label": label,
                    "clef": clef,
                    "key": "C",
                    "notes": [midi_note],
                    "vex_notes": [midi_to_vexflow(midi_note)],
                    "audio_url": _audio_url("note", str(midi_note), duration=1.0),
                },
            )
        )

    # 2. Stepwise reading (2nds and 3rds anchored to landmarks)
    stepwise_pairs = [
        ("c4_d4", [60, 62], "treble", "C4 -> D4 (Ascending 2nd)"),
        ("c4_e4", [60, 64], "treble", "C4 -> E4 (Ascending 3rd)"),
        ("g4_a4", [67, 69], "treble", "G4 -> A4 (Ascending 2nd)"),
        ("g4_f4", [67, 65], "treble", "G4 -> F4 (Descending 2nd)"),
        ("g4_e4", [67, 64], "treble", "G4 -> E4 (Descending 3rd)"),
        ("f3_g3", [53, 55], "bass", "F3 -> G3 (Ascending 2nd)"),
        ("f3_a3", [53, 57], "bass", "F3 -> A3 (Ascending 3rd)"),
        ("f3_e3", [53, 52], "bass", "F3 -> E3 (Descending 2nd)"),
    ]
    for slug, notes, clef, label in stepwise_pairs:
        seq_spec = ";".join(f"{n}@0.55" for n in notes)
        items.append(
            CurriculumItem(
                id=f"t1:sight:stepwise:{slug}",
                tier=1,
                track="sight",
                exercise_type="visual_midi",
                payload={
                    "category": "stepwise_interval",
                    "prompt": f"Read and play the two-note pattern ({clef} clef)",
                    "label": label,
                    "clef": clef,
                    "key": "C",
                    "notes": notes,
                    "vex_notes": [midi_to_vexflow(n) for n in notes],
                    "sequential": True,
                    "audio_url": _audio_url("sequence", seq_spec),
                },
            )
        )

    # 3. Major scales: C, G, and F major
    scales = [
        ("C", 60, False, "C Major Scale"),
        ("G", 67, False, "G Major Scale"),
        ("F", 65, True, "F Major Scale"),
    ]
    for key_name, tonic, prefer_flats, label in scales:
        notes = [tonic + step for step in MAJOR_SCALE_INTERVALS]
        seq_spec = ";".join(f"{n}@0.35" for n in notes)
        items.append(
            CurriculumItem(
                id=f"t1:sight:scale:{key_name.lower()}_major",
                tier=1,
                track="sight",
                exercise_type="visual_midi",
                payload={
                    "category": "major_scale",
                    "prompt": f"Play the {label} ascending",
                    "label": label,
                    "clef": "treble",
                    "key": key_name,
                    "notes": notes,
                    "vex_notes": [
                        midi_to_vexflow(n, prefer_flats=prefer_flats) for n in notes
                    ],
                    "sequential": True,
                    "audio_url": _audio_url("sequence", seq_spec),
                },
            )
        )

    # 4. Basic root-position major triads on sight (C, G, F)
    triads = [
        ("C", 60, False, "C Major Triad"),
        ("G", 67, False, "G Major Triad"),
        ("F", 65, True, "F Major Triad"),
    ]
    for key_name, tonic, prefer_flats, label in triads:
        notes = [tonic + iv for iv in MAJOR_TRIAD_INTERVALS]
        notes_csv = ",".join(str(n) for n in notes)
        items.append(
            CurriculumItem(
                id=f"t1:sight:triad:{key_name.lower()}_major",
                tier=1,
                track="sight",
                exercise_type="visual_midi",
                payload={
                    "category": "basic_triad",
                    "prompt": f"Play the {label} in root position",
                    "label": label,
                    "clef": "treble",
                    "key": key_name,
                    "notes": notes,
                    "vex_notes": [
                        midi_to_vexflow(n, prefer_flats=prefer_flats) for n in notes
                    ],
                    "sequential": False,
                    "audio_url": _audio_url("chord", notes_csv, duration=1.5),
                },
            )
        )

    return items


def _tier1_ear_items() -> list[CurriculumItem]:
    items: list[CurriculumItem] = []

    # 1. Pitch matching (single diatonic notes in C major with C tonal center)
    for midi_note in (60, 62, 64, 65, 67, 69, 72):
        note_name = midi_to_note_name(midi_note)
        items.append(
            CurriculumItem(
                id=f"t1:ear:pitch_match:{note_name.lower()}",
                tier=1,
                track="ear",
                exercise_type="audio_midi",
                payload={
                    "category": "pitch_match",
                    "prompt": "Listen to the C major cadence and match the target pitch",
                    "label": f"Pitch Match: {note_name}",
                    "clef": "treble",
                    "key": "C",
                    "cadence_key": "C",
                    "notes": [midi_note],
                    "vex_notes": [midi_to_vexflow(midi_note)],
                    "audio_url": _audio_url(
                        "note", str(midi_note), duration=1.1, cadence_key="C"
                    ),
                },
            )
        )

    # 2. High/low contour recognition
    contours = [
        ("c4_g4_up", [60, 67], "Higher", "Contour: C4 -> G4 (Higher)"),
        ("e4_f4_up", [64, 65], "Higher", "Contour: E4 -> F4 (Higher)"),
        ("g4_d4_down", [67, 62], "Lower", "Contour: G4 -> D4 (Lower)"),
        ("c5_a4_down", [72, 69], "Lower", "Contour: C5 -> A4 (Lower)"),
        ("f4_f4_same", [65, 65], "Same", "Contour: F4 -> F4 (Same)"),
    ]
    contour_choices = ["Higher", "Lower", "Same"]
    for slug, notes, answer, label in contours:
        seq_spec = f"{notes[0]}@0.65;@0.15;{notes[1]}@0.85"
        items.append(
            CurriculumItem(
                id=f"t1:ear:contour:{slug}",
                tier=1,
                track="ear",
                exercise_type="audio_mc",
                payload={
                    "category": "contour",
                    "prompt": "Is the second note higher, lower, or the same pitch?",
                    "label": label,
                    "clef": "treble",
                    "key": "C",
                    "notes": notes,
                    "vex_notes": [midi_to_vexflow(n) for n in notes],
                    "choices": contour_choices,
                    "answer": answer,
                    "audio_url": _audio_url("sequence", seq_spec),
                },
            )
        )

    # 3. Tonic drone + scale degrees 1-3-5 across C, G, and F major
    degree_choices = ["Do (1)", "Mi (3)", "Sol (5)"]
    degree_specs = [
        (1, 0, "Do (1)"),
        (3, 4, "Mi (3)"),
        (5, 7, "Sol (5)"),
    ]
    for key_name, tonic, prefer_flats in (("C", 60, False), ("G", 67, False), ("F", 65, True)):
        drone_bass = tonic - 12
        for deg_num, semitones, answer in degree_specs:
            target = tonic + semitones
            # Play tonic drone first, then hold drone + target scale degree together.
            seq_spec = f"{drone_bass},{tonic}@0.75;{drone_bass},{target}@1.1"
            staff_notes = [tonic, target]
            items.append(
                CurriculumItem(
                    id=f"t1:ear:degree:{key_name.lower()}:deg{deg_num}",
                    tier=1,
                    track="ear",
                    exercise_type="audio_mc",
                    payload={
                        "category": "scale_degree",
                        "prompt": (
                            f"After the {key_name} major cadence and tonic drone, "
                            "identify the final scale degree"
                        ),
                        "label": f"{key_name} Major Scale Degree {deg_num} ({answer})",
                        "clef": "treble",
                        "key": key_name,
                        "cadence_key": key_name,
                        "notes": staff_notes,
                        "vex_notes": [
                            midi_to_vexflow(n, prefer_flats=prefer_flats)
                            for n in staff_notes
                        ],
                        "choices": degree_choices,
                        "answer": answer,
                        "audio_url": _audio_url(
                            "sequence", seq_spec, cadence_key=key_name
                        ),
                    },
                )
            )

    # 4. Basic Major vs. Minor triads by ear (C, G, F)
    triad_choices = ["Major Triad", "Minor Triad"]
    for key_name, tonic in (("C", 60), ("G", 67), ("F", 65)):
        for quality, intervals, answer, prefer_flats in (
            ("major", MAJOR_TRIAD_INTERVALS, "Major Triad", key_name == "F"),
            ("minor", MINOR_TRIAD_INTERVALS, "Minor Triad", True),
        ):
            notes = [tonic + iv for iv in intervals]
            notes_csv = ",".join(str(n) for n in notes)
            items.append(
                CurriculumItem(
                    id=f"t1:ear:triad:{key_name.lower()}_{quality}",
                    tier=1,
                    track="ear",
                    exercise_type="audio_mc",
                    payload={
                        "category": "triad_quality",
                        "prompt": "Identify whether the chord is a Major or Minor triad",
                        "label": f"{key_name} {answer}",
                        "clef": "treble",
                        "key": key_name,
                        "notes": notes,
                        "vex_notes": [
                            midi_to_vexflow(n, prefer_flats=prefer_flats) for n in notes
                        ],
                        "choices": triad_choices,
                        "answer": answer,
                        "audio_url": _audio_url("chord", notes_csv, duration=1.5),
                    },
                )
            )

    return items


def _tier1_rhythm_items() -> list[CurriculumItem]:
    items: list[CurriculumItem] = []

    # 1. Quarter, half, and whole note durations (at 120 BPM -> 1 beat = 0.5s)
    duration_choices = [
        "Quarter Notes (1 beat)",
        "Half Notes (2 beats)",
        "Whole Note (4 beats)",
    ]
    duration_specs = [
        (
            "quarter_notes",
            "64@0.42;@0.08;64@0.42;@0.08;64@0.42;@0.08;64@0.42",
            [64, 64, 64, 64],
            "Quarter Notes (1 beat)",
            "Note Values: Quarter Notes",
        ),
        (
            "half_notes",
            "64@0.92;@0.08;64@0.92",
            [64, 64],
            "Half Notes (2 beats)",
            "Note Values: Half Notes",
        ),
        (
            "whole_note",
            "64@1.95",
            [64],
            "Whole Note (4 beats)",
            "Note Values: Whole Note",
        ),
    ]
    for slug, seq_spec, notes, answer, label in duration_specs:
        items.append(
            CurriculumItem(
                id=f"t1:rhythm:note_value:{slug}",
                tier=1,
                track="rhythm",
                exercise_type="audio_mc",
                payload={
                    "category": "note_value",
                    "prompt": "Identify the note value played over a 4-beat bar (120 BPM)",
                    "label": label,
                    "clef": "treble",
                    "key": "C",
                    "meter": "4/4",
                    "notes": notes,
                    "vex_notes": [midi_to_vexflow(n) for n in notes],
                    "choices": duration_choices,
                    "answer": answer,
                    "audio_url": _audio_url("sequence", seq_spec),
                },
            )
        )

    # 2. Meter recognition: 4/4 vs. 3/4 using accented downbeats
    meter_choices = ["4/4 Meter", "3/4 Meter"]
    meter_specs = [
        (
            "four_four_c",
            [72, 64, 64, 64, 72, 64, 64, 64],
            "4/4 Meter",
            "Meter: 4/4 (Two Bars, C Accent)",
        ),
        (
            "four_four_g",
            [67, 60, 60, 60, 67, 60, 60, 60],
            "4/4 Meter",
            "Meter: 4/4 (Two Bars, G Accent)",
        ),
        (
            "three_four_c",
            [72, 64, 64, 72, 64, 64],
            "3/4 Meter",
            "Meter: 3/4 (Two Bars, C Accent)",
        ),
        (
            "three_four_g",
            [67, 60, 60, 67, 60, 60],
            "3/4 Meter",
            "Meter: 3/4 (Two Bars, G Accent)",
        ),
    ]
    for slug, notes, answer, label in meter_specs:
        seq_spec = ";@0.07;".join(f"{n}@0.38" for n in notes)
        items.append(
            CurriculumItem(
                id=f"t1:rhythm:meter:{slug}",
                tier=1,
                track="rhythm",
                exercise_type="audio_mc",
                payload={
                    "category": "meter",
                    "prompt": "Listen to the accented downbeats and identify the meter",
                    "label": label,
                    "clef": "treble",
                    "key": "C",
                    "meter": "4/4" if answer.startswith("4/4") else "3/4",
                    "notes": notes,
                    "vex_notes": [midi_to_vexflow(n) for n in notes],
                    "choices": meter_choices,
                    "answer": answer,
                    "audio_url": _audio_url("sequence", seq_spec),
                },
            )
        )

    return items


def _tier1_harmony_items() -> list[CurriculumItem]:
    items: list[CurriculumItem] = []

    # 1. Major scale spelling / key signatures (C, G, F)
    sig_choices = [
        "0 sharps / 0 flats",
        "1 sharp (F#)",
        "1 flat (Bb)",
    ]
    scale_spelling_specs = [
        ("C", 60, False, "0 sharps / 0 flats", "C Major Key Signature"),
        ("G", 67, False, "1 sharp (F#)", "G Major Key Signature"),
        ("F", 65, True, "1 flat (Bb)", "F Major Key Signature"),
    ]
    for key_name, tonic, prefer_flats, answer, label in scale_spelling_specs:
        notes = [tonic + step for step in MAJOR_SCALE_INTERVALS]
        seq_spec = ";".join(f"{n}@0.3" for n in notes)
        items.append(
            CurriculumItem(
                id=f"t1:harmony:scale_sig:{key_name.lower()}_major",
                tier=1,
                track="harmony",
                exercise_type="audio_mc",
                payload={
                    "category": "scale_spelling",
                    "prompt": f"Which accidentals belong to the {key_name} Major scale?",
                    "label": label,
                    "clef": "treble",
                    "key": key_name,
                    "notes": notes,
                    "vex_notes": [
                        midi_to_vexflow(n, prefer_flats=prefer_flats) for n in notes
                    ],
                    "choices": sig_choices,
                    "answer": answer,
                    "audio_url": _audio_url("sequence", seq_spec),
                },
            )
        )

    # 2. Steps vs. skips (2nds vs. 3rds vs. 5ths)
    motion_choices = ["Step (2nd)", "Skip (3rd)", "Leap (5th)"]
    motion_specs = [
        ("c4_d4", [60, 62], "Step (2nd)", "Motion: C4 to D4 (Step)"),
        ("g4_f4", [67, 65], "Step (2nd)", "Motion: G4 to F4 (Step)"),
        ("c4_e4", [60, 64], "Skip (3rd)", "Motion: C4 to E4 (Skip)"),
        ("f4_a4", [65, 69], "Skip (3rd)", "Motion: F4 to A4 (Skip)"),
        ("c4_g4", [60, 67], "Leap (5th)", "Motion: C4 to G4 (Leap)"),
    ]
    for slug, notes, answer, label in motion_specs:
        seq_spec = f"{notes[0]}@0.6;{notes[1]}@0.8"
        items.append(
            CurriculumItem(
                id=f"t1:harmony:motion:{slug}",
                tier=1,
                track="harmony",
                exercise_type="audio_mc",
                payload={
                    "category": "step_vs_skip",
                    "prompt": "Is this melodic motion a step (2nd), skip (3rd), or leap (5th)?",
                    "label": label,
                    "clef": "treble",
                    "key": "C",
                    "notes": notes,
                    "vex_notes": [midi_to_vexflow(n) for n in notes],
                    "choices": motion_choices,
                    "answer": answer,
                    "audio_url": _audio_url("sequence", seq_spec),
                },
            )
        )

    # 3. Basic major triad spelling (C, G, F)
    triad_spelling_choices = ["C - E - G", "G - B - D", "F - A - C"]
    triad_spelling_specs = [
        ("C", 60, "C - E - G", "Triad Spelling: C Major"),
        ("G", 67, "G - B - D", "Triad Spelling: G Major"),
        ("F", 65, "F - A - C", "Triad Spelling: F Major"),
    ]
    for key_name, tonic, answer, label in triad_spelling_specs:
        notes = [tonic + iv for iv in MAJOR_TRIAD_INTERVALS]
        notes_csv = ",".join(str(n) for n in notes)
        items.append(
            CurriculumItem(
                id=f"t1:harmony:triad_spelling:{key_name.lower()}_major",
                tier=1,
                track="harmony",
                exercise_type="audio_mc",
                payload={
                    "category": "triad_spelling",
                    "prompt": f"Select the notes that spell a {key_name} Major triad",
                    "label": label,
                    "clef": "treble",
                    "key": key_name,
                    "notes": notes,
                    "vex_notes": [midi_to_vexflow(n) for n in notes],
                    "choices": triad_spelling_choices,
                    "answer": answer,
                    "audio_url": _audio_url(
                        "chord", notes_csv, duration=1.4, arpeggiate_ms=90
                    ),
                },
            )
        )

    return items


def build_tier1_curriculum() -> list[CurriculumItem]:
    """Generate the complete Tier 1 (Foundations) curriculum across all 4 tracks."""
    return (
        _tier1_sight_items()
        + _tier1_ear_items()
        + _tier1_rhythm_items()
        + _tier1_harmony_items()
    )


def build_all_curriculum() -> list[dict[str, Any]]:
    """Return all currently implemented curriculum items as plain dicts for DB seeding."""
    return [item.to_dict() for item in build_tier1_curriculum()]
