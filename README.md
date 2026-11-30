# NsoundForge

A self-hosted, science-based music theory, sight-reading, and ear-training web application powered by [Nsound](https://github.com/weegreenblobbie/nsound). Built with **Bazel (Bzlmod)** to run locally on a desktop with a USB MIDI keyboard or on a Raspberry Pi over your local network.

![NsoundForge Daily Practice UI](screenshot.png)

## Features

- **Real-time Nsound Audio Synthesis:** Synthesizes warm harmonic notes, chords, arpeggios, scales, and tonal-center cadences (I–IV–V–I / i–iv–V–i) directly via `@nsound` into LRU-cached 16-bit 44.1 kHz WAV audio.
- **VexFlow 5 Sheet Music:** Renders Treble, Bass, and Grand staves with key signatures, time signatures, green/red answer feedback, and live pressed-key highlighting without shifting existing notes.
- **USB MIDI Keyboard & Mobile Piano:** Connects via the browser Web MIDI API (with a 150 ms rolled-chord window, retry-until-correct practice, Web Audio polyphonic playback, and automatic octave following) and falls back to a responsive 2-octave clickable/touch piano with held-key note labels.
- **Spaced Repetition & Interleaving:** Persists all review history in a local SQLite database (`data/nsoundforge.db`), schedules intervals using both accuracy and response latency, and interleaves prompts across **Sight-Reading**, **Ear Training**, **Rhythm & Meter**, and **Harmony & Writing** (Tier 1 Foundations).
- **60-Second Fluency Benchmarks & Activity Stats:** Timed no-hint drills measuring correct responses per minute and accuracy to unlock higher tiers, paired with a configurable daily streak goal, weekly (7-day) and monthly (30-day) activity charts, benchmark speed trend chart, and weakest-items ranking.
- **Inline Music Glossary:** Hover over musical terms in prompts (configured in `nsound_forge/terminology.yaml`) for quick definitions and Wikipedia links.

## Quick Start

### Prerequisites
- [Bazelisk](https://github.com/bazelbuild/bazelisk) / Bazel 9+
- A C++20 compiler (`gcc` or `clang` on Linux/macOS, MSVC Build Tools on Windows) for building `@nsound`

### Run Tests
```bash
bazel test //...
```

### Start the Web Server
```bash
bazel run //nsound_forge:server
```
Open `http://localhost:5000` in a Chromium-based browser (Chrome or Edge recommended for Web MIDI support), or `http://<your-lan-ip>:5000` from a phone or tablet on the same network.

### Configuration (Environment Variables)
| Variable | Default | Description |
| :--- | :--- | :--- |
| `NSOUNDFORGE_HOST` | `0.0.0.0` | Network interface to bind |
| `NSOUNDFORGE_PORT` | `5000` | HTTP port |
| `NSOUNDFORGE_DB_PATH` | `<repo>/data/nsoundforge.db` | SQLite database file path |

## Raspberry Pi `systemd` Deployment

1. Build the server once on the Raspberry Pi:
   ```bash
   bazel build //nsound_forge:server
   ```
2. Create `/etc/systemd/system/nsoundforge.service`:
   ```ini
   [Unit]
   Description=NsoundForge Music Training Server
   After=network.target

   [Service]
   Type=simple
   User=pi
   WorkingDirectory=/home/pi/nsound-forge
   Environment=NSOUNDFORGE_HOST=0.0.0.0
   Environment=NSOUNDFORGE_PORT=5000
   Environment=NSOUNDFORGE_DB_PATH=/home/pi/nsound-forge/data/nsoundforge.db
   ExecStart=/usr/local/bin/bazel run //nsound_forge:server
   Restart=on-failure

   [Install]
   WantedBy=multi-user.target
   ```
3. Enable and start the service:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now nsoundforge
   ```

## Roadmap

See [TASKS.md](TASKS.md) for the full implementation plan:
- **Milestones 1–4:** Complete (Bazel/`nsound` bridge, SQLite + spaced repetition + Tier 1 curriculum, VexFlow 5 + Web MIDI + piano UI, 60-second benchmark + activity/trend dashboard).
- **Milestone 5 (Upcoming):** Expand curriculum across Tiers 2–6 (all key signatures, intervals, inversions, 7ths, modes, extended chords, polychords, and 12-tone rows).

## License

MIT — see [LICENSE](LICENSE).
