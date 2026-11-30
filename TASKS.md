# NsoundForge — Implementation Plan

A self-hosted, science-based music theory, sight-reading, and ear-training web application powered by `nsound`. Built with **Bazel (Bzlmod)** and designed to run locally on a desktop (with a USB MIDI keyboard) or on a Raspberry Pi on the local network (accessible from a phone browser).

## 1. Core Learning Principles (Design Requirements)

1. **Sound Before Symbol (Audiation):** Pair visual staff reading with audio playback so reading is tied to pitch perception, not just key-position memorization.
2. **Functional Ear Training:** Establish a tonal center (e.g., a short I–IV–V–I cadence or tonic drone) before ear-training prompts rather than drilling isolated intervals out of context.
3. **Interleaving:** Daily sessions mix due reviews across Sight-Reading, Ear Training, Rhythm, and Harmony rather than blocking one topic to 100%.
4. **Spaced Repetition (SRS):** Track both accuracy and response time (`response_ms`) per item. Missed or slow items resurface quickly; fast, accurate items space out over days/weeks.
5. **Fluency Benchmarks:** Standardized 60-second timed benchmarks measure **Correct Responses Per Minute (CRPM)** and accuracy to objectively track progress and unlock the next tier.

## 2. Tech Stack & Bazel Build Setup

* **Build System:** Bazel (Bzlmod via `MODULE.bazel` and `BUILD.bazel`).
* **Audio Synthesis (`nsound`):** Pulled directly from GitHub (`https://github.com/weegreenblobbie/nsound.git`) as a Bazel dependency using `bazel_dep` + `git_override` pinned to the latest commit SHA (no local `../nsound` checkout required).
* **Python Dependencies:** Managed via `rules_python` (`pip.parse`) using `requirements.txt` (`flask`, `pytest`).
* **Database:** SQLite (single file `data/nsoundforge.db`, zero external services, persisted across restarts).
* **Frontend:** Lightweight HTML/CSS/Vanilla JS (no Node build step required):
  * **Music Notation:** VexFlow 5 (SVG renderer via CDN or vendored JS) for rendering staves, clefs, scales, notes, and chords.
  * **Desktop Input:** Browser **Web MIDI API** (`navigator.requestMIDIAccess()`) for low-latency MIDI keyboard input.
  * **Mobile / Fallback Input:** On-screen clickable/touch 2-octave piano keyboard and multiple-choice buttons.

## 3. Repository Layout

```text
nsound-forge/
├── MODULE.bazel                 # Bzlmod deps: rules_python, pip.parse, nsound (git_override)
├── BUILD.bazel                  # Top-level aliases/exports
├── requirements.txt             # flask, pytest
├── LICENSE                      # MIT License
├── README.md
├── tasks.md                     # This implementation plan
├── data/                        # Git-ignored; stores nsoundforge.db
├── nsound_forge/
│   ├── BUILD.bazel              # py_library targets + py_binary(name = "server")
│   ├── __init__.py
│   ├── main.py                  # Flask entry point (binds 0.0.0.0:5000 for LAN/Pi access)
│   ├── audio_engine.py          # Wrapper around nsound -> in-memory WAV bytes + LRU cache
│   ├── curriculum.py            # 6-tier, 4-track skill tree definitions & item generators
│   ├── srs.py                   # Spaced repetition scheduler (accuracy + response_ms)
│   ├── db.py                    # SQLite connection, schema init, and query helpers
│   ├── static/
│   │   ├── app.js               # Session loop, Web MIDI handler, audio playback, 60s timer
│   │   ├── notation.js          # VexFlow 5 staff/chord/scale renderer
│   │   ├── piano.js             # On-screen touch/click piano fallback
│   │   └── style.css            # Responsive desktop + mobile layout
│   └── templates/
│       └── index.html           # Single-page UI (Daily Practice, 60s Benchmark, Skill Tree, Stats)
└── tests/
    ├── BUILD.bazel              # py_test targets
    ├── test_audio_engine.py
    ├── test_srs.py
    └── test_curriculum.py
```

## 4. Science-Based Skill Tree (6 Tiers × 4 Tracks)

| Tier | Sight-Reading & MIDI | Ear Training & Audiation | Rhythm & Meter | Harmony & Writing |
| :--- | :--- | :--- | :--- | :--- |
| **1. Foundations** | Landmark notes (Middle C, Treble G, Bass F), stepwise reading (2nds/3rds), major scales (C, G, F) | Pitch matching (single notes), high/low contour, tonic drone + scale degrees 1–3–5 | Steady pulse, quarter/half/whole notes, 4/4 & 3/4 meters | Writing major scales, basic staff notation, steps vs. skips |
| **2. Diatonic Core** | All 12 major/minor key signatures, intervals (2nds–8ves), root-position triads | All 7 diatonic scale degrees, major vs. minor triads, 3–4 note diatonic dictation | Eighth notes, dotted rhythms, syncopation, 6/8 compound meter | Triad spelling & inversions, I–IV–V–I progressions |
| **3. Tonal Fluency** | Triad inversions on sight, seventh chords (Maj7, min7, Dom7, dim7), 2-voice reading | Chord progressions (I–vi–IV–V, ii–V–I), 7th chord qualities, 1–2 bar dictation | Sixteenth notes, triplets, ties across barlines | Tonal progressions, voice leading, cadences |
| **4. Chromatic & Modal** | Secondary dominants, accidentals in context, 7 diatonic modes, shell voicings | Chromatic scale degrees, secondary chords, modal flavor (Dorian, Lydian, etc.) | Odd meters (5/4, 7/8), metric modulation basics | Secondary chords, modal harmony, modal voicings (quartal), basic reharmonization |
| **5. Extended & Complex** | Extended chords (9ths, 11ths, 13ths), altered dominants, slash chords | Extended chord color recognition, upper-structure tensions, 2-voice dictation | Polyrhythms (3:2, 4:3, 5:4), shifting odd meters | Extended chord voicing, tritone substitution, advanced reharmonization |
| **6. Post-Tonal & Mastery** | Polychords, tone clusters, 12-tone rows, contemporary notation | Inner hearing without reference pitch, bitonal/polychordal ear, cluster density | Complex tuplets, polymeters, additive rhythms | Bitonal harmony, polychords, twelve-tone rows (P/R/I), cluster writing |

## 5. SQLite Schema (`nsound_forge/db.py`)

```sql
-- Every distinct learnable item (e.g., "note:treble:F4", "chord:ear:C_maj_root")
CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    tier INTEGER NOT NULL,           -- 1 to 6
    track TEXT NOT NULL,             -- 'sight', 'ear', 'rhythm', 'harmony'
    exercise_type TEXT NOT NULL,     -- 'visual_midi', 'audio_midi', 'audio_mc'
    payload_json TEXT NOT NULL       -- JSON: {notes: [60, 64, 67], key: "C", label: "C Major", ...}
);

-- Spaced repetition state per item
CREATE TABLE IF NOT EXISTS srs_state (
    item_id TEXT PRIMARY KEY REFERENCES items(id),
    due_at TIMESTAMP NOT NULL,
    stability REAL NOT NULL DEFAULT 1.0,
    difficulty REAL NOT NULL DEFAULT 5.0,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    avg_response_ms INTEGER DEFAULT 0
);

-- Individual attempt history (for accuracy & weakness tracking)
CREATE TABLE IF NOT EXISTS review_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id),
    correct BOOLEAN NOT NULL,
    response_ms INTEGER NOT NULL,
    user_input_json TEXT,
    reviewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Standardized 60-second weekly benchmarks
CREATE TABLE IF NOT EXISTS benchmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tier INTEGER NOT NULL,
    track TEXT NOT NULL,
    correct_count INTEGER NOT NULL,  -- Correct Responses Per Minute (CRPM)
    wrong_count INTEGER NOT NULL,
    accuracy REAL NOT NULL,
    completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

## 6. Audio Synthesis Bridge (`nsound_forge/audio_engine.py`)

* Import `nsound` (built via the `@nsound` Bazel dependency) and synthesize PCM audio from MIDI note numbers ($f = 440.0 \times 2^{(\text{midi} - 69) / 12}$).
* Encode output to standard 16-bit PCM WAV in an `io.BytesIO` buffer.
* Expose three core primitives:
  1. `render_note(midi_note: int, duration_s: float = 1.0) -> bytes`
  2. `render_chord(midi_notes: list[int], duration_s: float = 1.5, arpeggiate_ms: int = 0) -> bytes`
  3. `render_sequence(events: list[tuple[list[int], float]]) -> bytes` (for scales and I–IV–V–I tonal-center cadences).
* Cache rendered WAV bytes with `functools.lru_cache(maxsize=256)` so repeated prompts serve instantly with minimal CPU load on a Raspberry Pi.

## 7. Flask API Endpoints (`nsound_forge/main.py`)

* `GET /` — Serves `index.html`.
* `GET /api/audio?type=chord&notes=60,64,67&cadence_key=C` — Returns `audio/wav` bytes synthesized by `nsound`.
* `GET /api/session/next` — Returns the next interleaved exercise (prioritizing due SRS reviews, weak items, and newly unlocked tier items).
* `POST /api/session/answer` — Body: `{item_id, correct, response_ms, user_input}`. Logs to `review_logs`, updates `srs_state`, returns updated stats.
* `POST /api/benchmark/start` — Body: `{tier, track}`. Returns a shuffled pool of items for a 60-second timed run.
* `POST /api/benchmark/finish` — Body: `{tier, track, correct_count, wrong_count}`. Saves result to `benchmarks` and returns whether the next tier was unlocked (e.g., `accuracy >= 0.90` and `correct_count >= target_crpm`).
* `GET /api/stats` — Returns unlocked tiers, daily streak, weakest 10 items, and historical 60-second benchmark trend data.

## 8. Frontend Behavior (`nsound_forge/static/`)

* **MIDI Input (`app.js`):**
  * Connect via Web MIDI API; display connection status and selected MIDI device.
  * Track currently held keys in a `Set`.
  * Single-note prompts evaluate immediately on `noteOn`.
  * Chord prompts use a ~150ms arrival window (or evaluate once `heldNotes.size === expectedNotes.size`) so slightly rolled chords register cleanly.
* **Notation (`notation.js`):**
  * Render Treble, Bass, or Grand Staff with VexFlow 5.
  * Highlight target notes green on correct input and red on wrong input (displaying the note actually played next to the target).
* **Mobile / Fallback (`piano.js`):**
  * Provide a responsive 2-octave clickable/touch piano keyboard and multiple-choice buttons so exercises work seamlessly on a phone browser without a MIDI keyboard.

## 9. Phased Implementation Milestones (For CLI Agent)

Execute and verify each milestone in order before moving to the next:

### Milestone 1 — Bazel, `nsound` Bridge & Flask Smoke Test (Complete)
- [x] 1. Resolve the latest commit SHA of `https://github.com/weegreenblobbie/nsound.git` and inspect its `MODULE.bazel`, `BUILD` files, and `pybind11` Python API to confirm the exact module name, Python target, and available synthesis classes.
- [x] 2. Create `MODULE.bazel` (with `rules_python`, `pip.parse`, and `bazel_dep(name = "nsound", ...)` + `archive_override`), `requirements.txt`, and `BUILD.bazel` files.
- [x] 3. Implement `nsound_forge/audio_engine.py` using `nsound` to synthesize notes, chords, and sequences into cached WAV bytes.
- [x] 4. Implement `nsound_forge/main.py` with `GET /api/audio` and verify `bazel run //nsound_forge:server` serves valid, playable WAV audio at `/api/audio?type=note&notes=60`.
- [x] 5. Add `tests/test_audio_engine.py` and verify `bazel test //...` passes.

### Milestone 2 — SQLite, SRS Engine & Tier 1 Curriculum (Complete)
- [x] 1. Implement `nsound_forge/db.py` with automatic schema initialization in `data/nsoundforge.db`.
- [x] 2. Implement `nsound_forge/srs.py` (SM-2/FSRS-style scheduling factoring in both accuracy and `response_ms`).
- [x] 3. Implement `nsound_forge/curriculum.py` for **Tier 1** (Landmark notes, C/G/F major scales, 2nds/3rds, tonic drone + scale degrees 1–3–5, basic triads).
- [x] 4. Wire up `/api/session/next`, `/api/session/answer`, and `/api/stats`.
- [x] 5. Add unit tests in `tests/test_srs.py` and `tests/test_curriculum.py` and verify `bazel test //...` passes.

### Milestone 3 — Frontend (VexFlow 5 + Web MIDI + Audio Playback) (Complete)
- [x] 1. Build `nsound_forge/templates/index.html` and `nsound_forge/static/style.css` (responsive for desktop + mobile).
- [x] 2. Implement `nsound_forge/static/notation.js` (VexFlow 5 staff/chord/scale rendering) and `nsound_forge/static/piano.js` (on-screen keyboard).
- [x] 3. Implement `nsound_forge/static/app.js` with Web MIDI support, Visual → MIDI mode, Audio → MIDI mode, and Audio → Multiple Choice mode.

### Milestone 4 — 60-Second Benchmark & Stats Dashboard (Complete)
- [x] 1. Implement `/api/benchmark/start` and `/api/benchmark/finish` plus the 60-second countdown UI with live correct-per-minute counter and no-hint scoring.
- [x] 2. Build the Stats Dashboard showing weakest items (from `review_logs`/`srs_state`), configurable daily streak goal, weekly/monthly activity charts, and a benchmark speed trend chart.

### Milestone 5 — Tier 2–6 Expansion & Raspberry Pi Deployment
- [ ] 1. Expand `nsound_forge/curriculum.py` to cover Tiers 2–6 (all key signatures, intervals, inversions, 7ths, modes, extended chords, polychords, clusters).
- [x] 2. Add `README.md` with setup instructions for local Bazel builds and Raspberry Pi `systemd` deployment.