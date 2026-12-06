/**
 * VexFlow 5 musical notation renderer for Treble, Bass, and Grand Staff.
 */
(function () {
  "use strict";

  const SHARP_NAMES = ["c", "c#", "d", "d#", "e", "f", "f#", "g", "g#", "a", "a#", "b"];
  const FLAT_NAMES = ["c", "db", "d", "eb", "e", "f", "gb", "g", "ab", "a", "bb", "b"];
  const FLAT_KEYS = new Set(["F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb", "Dm", "Gm", "Cm", "Fm"]);

  const COLORS = {
    default: "#1e293b",
    active: "#2563eb",
    correct: "#16a34a",
    wrong: "#dc2626",
    played: "#d97706",
    live: "#0284c7",
  };

  function getVexFlow() {
    return window.VexFlow || (window.Vex && window.Vex.Flow) || null;
  }

  function midiToVexKey(midi, preferFlats) {
    const names = preferFlats ? FLAT_NAMES : SHARP_NAMES;
    const octave = Math.floor(midi / 12) - 1;
    return `${names[((midi % 12) + 12) % 12]}/${octave}`;
  }

  function midiToLabel(midi, preferFlats) {
    const vex = midiToVexKey(midi, preferFlats);
    const [pitch, octave] = vex.split("/");
    return pitch[0].toUpperCase() + pitch.slice(1) + octave;
  }

  function styleNote(staveNote, color) {
    staveNote.setStyle({ fillStyle: color, strokeStyle: color });
    return staveNote;
  }

  function makeStaveNote(VF, keys, duration, clef, color) {
    const note = new VF.StaveNote({
      keys: keys.slice(),
      duration,
      clef,
      autoStem: true,
    });
    return styleNote(note, color);
  }

  const HINT_REFERENCE = {
    treble: {
      lines: [
        { key: "e/4", label: "E" },
        { key: "g/4", label: "G" },
        { key: "b/4", label: "B" },
        { key: "d/5", label: "D" },
        { key: "f/5", label: "F" },
      ],
      spaces: [
        { key: "f/4", label: "F" },
        { key: "a/4", label: "A" },
        { key: "c/5", label: "C" },
        { key: "e/5", label: "E" },
      ],
      c_low: [
        { key: "c/3", label: "C3" },
        { key: "c/4", label: "C4" },
      ],
      c_high: [
        { key: "c/5", label: "C5" },
        { key: "c/6", label: "C6" },
      ],
    },
    bass: {
      lines: [
        { key: "g/2", label: "G" },
        { key: "b/2", label: "B" },
        { key: "d/3", label: "D" },
        { key: "f/3", label: "F" },
        { key: "a/3", label: "A" },
      ],
      spaces: [
        { key: "a/2", label: "A" },
        { key: "c/3", label: "C" },
        { key: "e/3", label: "E" },
        { key: "g/3", label: "G" },
      ],
      c_low: [
        { key: "c/2", label: "C2" },
        { key: "c/3", label: "C3" },
      ],
      c_high: [
        { key: "c/4", label: "C4" },
        { key: "c/5", label: "C5" },
      ],
    },
  };

  const NOTE_LABEL_FONT =
    "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  const NOTE_LABEL_SIZE = "11px";
  const NOTE_LABEL_WEIGHT = "600";

  /**
   * Draw a note-name label centered underneath an already-drawn StaveNote
   * directly on the SVG so every note name shares identical typography/color
   * and VexFlow's Formatter never shifts note X positions.
   */
  function drawNoteLabel(context, stave, staveNote, text, color) {
    const svg = context && context.svg;
    if (!svg || !text) return;

    let centerX = staveNote.getAbsoluteX() + 5;
    if (
      typeof staveNote.getNoteHeadBeginX === "function" &&
      typeof staveNote.getNoteHeadEndX === "function"
    ) {
      const beginX = staveNote.getNoteHeadBeginX();
      const endX = staveNote.getNoteHeadEndX();
      if (Number.isFinite(beginX) && Number.isFinite(endX)) {
        centerX = (beginX + endX) / 2;
      }
    }

    let labelY = stave.getYForLine(4) + 20;
    if (typeof staveNote.getYs === "function") {
      const ys = staveNote.getYs();
      if (Array.isArray(ys) && ys.length > 0) {
        labelY = Math.max(labelY, Math.max(...ys) + 16);
      }
    }

    const svgNS = "http://www.w3.org/2000/svg";
    const textEl = document.createElementNS(svgNS, "text");
    textEl.setAttribute("x", String(centerX));
    textEl.setAttribute("y", String(labelY));
    textEl.setAttribute("text-anchor", "middle");
    textEl.setAttribute("font-family", NOTE_LABEL_FONT);
    textEl.setAttribute("font-size", NOTE_LABEL_SIZE);
    textEl.setAttribute("font-weight", NOTE_LABEL_WEIGHT);
    textEl.setAttribute("stroke", "none");
    textEl.setAttribute("fill", color || COLORS.live);
    textEl.textContent = text;
    svg.appendChild(textEl);
  }

  /**
   * Draw an overlay note (off-staff live held note or wrong played note) at a
   * fixed X coordinate near the right end of the stave so existing target notes
   * never shift horizontally.
   */
  function drawFixedOverlayNote(VF, context, stave, staveNote, keySig, xPos) {
    staveNote.setStave(stave);
    const voice = new VF.Voice({ numBeats: 4, beatValue: 4 }).setMode(
      VF.Voice.Mode.SOFT
    );
    voice.addTickables([staveNote]);
    if (VF.Accidental && VF.Accidental.applyAccidentals) {
      VF.Accidental.applyAccidentals([voice], keySig);
    }
    const tc = new VF.TickContext();
    tc.addTickable(staveNote).preFormat().setX(xPos);
    staveNote.setContext(context).draw();
  }

  function buildTargetNotesAndHighlightLive(VF, clef, options, preferFlats) {
    const {
      targetVexNotes = [],
      targetMidi = [],
      sequential = false,
      stepMode = false,
      stepIndex = 0,
      status = "pending",
      liveMidi = [],
    } = options;

    const liveSet = new Set(liveMidi);
    const matchedLive = new Set();
    const notes = [];
    const liveLabels = [];

    if (sequential && targetVexNotes.length > 1) {
      const dur = options.noteDuration || (targetVexNotes.length >= 6 ? "8" : "q");
      targetVexNotes.forEach((vexKey, idx) => {
        const midiVal = targetMidi[idx];
        let color = COLORS.default;
        if (stepMode) {
          if (status === "correct" || idx < stepIndex) {
            color = COLORS.correct;
          } else if (status === "wrong" && idx === stepIndex) {
            color = COLORS.wrong;
          } else if (status === "pending" && idx === stepIndex) {
            color = COLORS.active;
          }
        } else {
          if (status === "correct") color = COLORS.correct;
          else if (status === "wrong") color = COLORS.wrong;
        }

        // Highlight existing matching note in place instead of appending a new note.
        const isLiveMatch = midiVal !== undefined && liveSet.has(midiVal);
        if (isLiveMatch) {
          color = COLORS.live;
          matchedLive.add(midiVal);
        }

        const staveNote = makeStaveNote(VF, [vexKey], dur, clef, color);
        if (isLiveMatch) {
          liveLabels.push({
            note: staveNote,
            text: midiToLabel(midiVal, preferFlats),
          });
        }
        notes.push(staveNote);
      });
    } else if (targetVexNotes.length > 0) {
      const dur = options.noteDuration || (targetVexNotes.length > 1 ? "h" : "w");
      let baseColor = COLORS.default;
      if (status === "correct") baseColor = COLORS.correct;
      if (status === "wrong") baseColor = COLORS.wrong;

      const chordNote = makeStaveNote(VF, targetVexNotes, dur, clef, baseColor);

      // Highlight individual matching noteheads in place (whole note if all match).
      let matchCount = 0;
      const matchedChordMidi = [];
      targetMidi.forEach((midiVal, idx) => {
        if (liveSet.has(midiVal)) {
          matchedLive.add(midiVal);
          matchedChordMidi.push(midiVal);
          matchCount += 1;
          if (chordNote.setKeyStyle) {
            chordNote.setKeyStyle(idx, {
              fillStyle: COLORS.live,
              strokeStyle: COLORS.live,
            });
          }
        }
      });
      if (matchCount > 0 && matchCount === targetVexNotes.length) {
        styleNote(chordNote, COLORS.live);
      }
      if (matchedChordMidi.length > 0) {
        const uniqueMatched = Array.from(new Set(matchedChordMidi)).sort((a, b) => a - b);
        liveLabels.push({
          note: chordNote,
          text: uniqueMatched.map((m) => midiToLabel(m, preferFlats)).join("+"),
        });
      }

      notes.push(chordNote);
    }

    const unmatchedLive = Array.from(liveSet)
      .filter((m) => !matchedLive.has(m))
      .sort((a, b) => a - b);

    return { notes, liveLabels, unmatchedLive };
  }

  function renderSingleStaff(VF, context, width, clef, options) {
    const keySig = options.keySignature || "C";
    const preferFlats = Boolean(options.preferFlats) || FLAT_KEYS.has(keySig);
    const stave = new VF.Stave(4, 4, width - 8, {
      spaceAboveStaffLn: 2.5,
      spaceBelowStaffLn: 2,
    });
    stave.addClef(clef);
    if (keySig && keySig !== "C") {
      stave.addKeySignature(keySig);
    }
    if (options.timeSignature) {
      stave.addTimeSignature(options.timeSignature);
    }
    stave.setContext(context).draw();

    const {
      notes: staveNotes,
      liveLabels,
      unmatchedLive,
    } = buildTargetNotesAndHighlightLive(VF, clef, options, preferFlats);

    const availableWidth = Math.max(
      120,
      stave.getNoteEndX() - stave.getNoteStartX()
    );
    // Reserve a fixed right-side slot so target notes never shift horizontally.
    const mainFormatWidth = Math.max(95, availableWidth - 78);
    const overlayX = Math.max(36, availableWidth - 44);

    if (staveNotes.length > 0) {
      const voice = new VF.Voice({ numBeats: 4, beatValue: 4 }).setMode(
        VF.Voice.Mode.SOFT
      );
      voice.addTickables(staveNotes);
      if (VF.Accidental && VF.Accidental.applyAccidentals) {
        VF.Accidental.applyAccidentals([voice], keySig);
      }
      new VF.Formatter().joinVoices([voice]).format([voice], mainFormatWidth);
      voice.draw(context, stave);

      liveLabels.forEach(({ note, text }) => {
        drawNoteLabel(context, stave, note, text, COLORS.live);
      });
    }

    // Draw off-staff held note(s) or wrong played note in the fixed right slot.
    if (unmatchedLive.length > 0) {
      const liveKeys = unmatchedLive.map((m) => midiToVexKey(m, preferFlats));
      const liveNote = makeStaveNote(VF, liveKeys, "q", clef, COLORS.live);
      drawFixedOverlayNote(VF, context, stave, liveNote, keySig, overlayX);
      drawNoteLabel(
        context,
        stave,
        liveNote,
        unmatchedLive.map((m) => midiToLabel(m, preferFlats)).join("+"),
        COLORS.live
      );
    } else if (options.status === "wrong" && (options.playedMidi || []).length > 0) {
      const sortedPlayed = Array.from(new Set(options.playedMidi)).sort(
        (a, b) => a - b
      );
      const playedKeys = sortedPlayed.map((m) => midiToVexKey(m, preferFlats));
      const playedNote = makeStaveNote(VF, playedKeys, "q", clef, COLORS.played);
      drawFixedOverlayNote(VF, context, stave, playedNote, keySig, overlayX);
      drawNoteLabel(
        context,
        stave,
        playedNote,
        `Played ${sortedPlayed.map((m) => midiToLabel(m, preferFlats)).join("+")}`,
        COLORS.played
      );
    }
  }

  function renderGrandStaff(VF, context, width, options) {
    const keySig = options.keySignature || "C";
    const preferFlats = Boolean(options.preferFlats) || FLAT_KEYS.has(keySig);
    const trebleStave = new VF.Stave(18, 14, width - 34).addClef("treble");
    const bassStave = new VF.Stave(18, 110, width - 34).addClef("bass");
    if (keySig && keySig !== "C") {
      trebleStave.addKeySignature(keySig);
      bassStave.addKeySignature(keySig);
    }
    trebleStave.setContext(context).draw();
    bassStave.setContext(context).draw();

    new VF.StaveConnector(trebleStave, bassStave)
      .setType(VF.StaveConnector.type.BRACE)
      .setContext(context)
      .draw();
    new VF.StaveConnector(trebleStave, bassStave)
      .setType(VF.StaveConnector.type.SINGLE_LEFT)
      .setContext(context)
      .draw();

    const targetMidi = options.targetMidi || [];
    const liveSet = new Set(options.liveMidi || []);
    const matchedLive = new Set();

    const trebleMidi = targetMidi.filter((m) => m >= 60).sort((a, b) => a - b);
    const bassMidi = targetMidi.filter((m) => m < 60).sort((a, b) => a - b);

    const baseColor =
      options.status === "correct"
        ? COLORS.correct
        : options.status === "wrong"
          ? COLORS.wrong
          : COLORS.default;

    const availableWidth = Math.max(
      140,
      trebleStave.getNoteEndX() - trebleStave.getNoteStartX()
    );
    const mainFormatWidth = Math.max(100, availableWidth - 95);
    const overlayX = Math.max(40, availableWidth - 52);

    const voices = [];
    const grandLiveLabels = [];

    function buildStaffChord(midiList, clef, stave) {
      if (midiList.length === 0) return;
      const keys = midiList.map((m) => midiToVexKey(m, preferFlats));
      const chordNote = makeStaveNote(VF, keys, "h", clef, baseColor);
      let matches = 0;
      const matchedOnStaff = [];
      midiList.forEach((m, idx) => {
        if (liveSet.has(m)) {
          matchedLive.add(m);
          matchedOnStaff.push(m);
          matches += 1;
          if (chordNote.setKeyStyle) {
            chordNote.setKeyStyle(idx, {
              fillStyle: COLORS.live,
              strokeStyle: COLORS.live,
            });
          }
        }
      });
      if (matches > 0 && matches === midiList.length) {
        styleNote(chordNote, COLORS.live);
      }
      if (matchedOnStaff.length > 0) {
        grandLiveLabels.push({
          stave,
          note: chordNote,
          text: matchedOnStaff.map((m) => midiToLabel(m, preferFlats)).join("+"),
        });
      }
      const v = new VF.Voice({ numBeats: 4, beatValue: 4 }).setMode(VF.Voice.Mode.SOFT);
      v.addTickables([chordNote]);
      if (VF.Accidental && VF.Accidental.applyAccidentals) {
        VF.Accidental.applyAccidentals([v], keySig);
      }
      voices.push({ voice: v, stave });
    }

    buildStaffChord(trebleMidi, "treble", trebleStave);
    buildStaffChord(bassMidi, "bass", bassStave);

    if (voices.length > 0) {
      new VF.Formatter()
        .joinVoices(voices.map((x) => x.voice))
        .format(
          voices.map((x) => x.voice),
          mainFormatWidth
        );
      voices.forEach(({ voice, stave }) => voice.draw(context, stave));
      grandLiveLabels.forEach(({ stave, note, text }) => {
        drawNoteLabel(context, stave, note, text, COLORS.live);
      });
    }

    const unmatchedLive = Array.from(liveSet)
      .filter((m) => !matchedLive.has(m))
      .sort((a, b) => a - b);

    const liveTreble = unmatchedLive.filter((m) => m >= 60);
    const liveBass = unmatchedLive.filter((m) => m < 60);

    if (liveTreble.length > 0) {
      const ln = makeStaveNote(
        VF,
        liveTreble.map((m) => midiToVexKey(m, preferFlats)),
        "q",
        "treble",
        COLORS.live
      );
      drawFixedOverlayNote(VF, context, trebleStave, ln, keySig, overlayX);
      drawNoteLabel(
        context,
        trebleStave,
        ln,
        liveTreble.map((m) => midiToLabel(m, preferFlats)).join("+"),
        COLORS.live
      );
    } else if (options.status === "wrong" && (options.playedMidi || []).some((m) => m >= 60)) {
      const played = Array.from(new Set(options.playedMidi.filter((m) => m >= 60))).sort(
        (a, b) => a - b
      );
      const pn = makeStaveNote(
        VF,
        played.map((m) => midiToVexKey(m, preferFlats)),
        "q",
        "treble",
        COLORS.played
      );
      drawFixedOverlayNote(VF, context, trebleStave, pn, keySig, overlayX);
      drawNoteLabel(
        context,
        trebleStave,
        pn,
        `Played ${played.map((m) => midiToLabel(m, preferFlats)).join("+")}`,
        COLORS.played
      );
    }

    if (liveBass.length > 0) {
      const ln = makeStaveNote(
        VF,
        liveBass.map((m) => midiToVexKey(m, preferFlats)),
        "q",
        "bass",
        COLORS.live
      );
      drawFixedOverlayNote(VF, context, bassStave, ln, keySig, overlayX);
      drawNoteLabel(
        context,
        bassStave,
        ln,
        liveBass.map((m) => midiToLabel(m, preferFlats)).join("+"),
        COLORS.live
      );
    } else if (options.status === "wrong" && (options.playedMidi || []).some((m) => m < 60)) {
      const played = Array.from(new Set(options.playedMidi.filter((m) => m < 60))).sort(
        (a, b) => a - b
      );
      const pn = makeStaveNote(
        VF,
        played.map((m) => midiToVexKey(m, preferFlats)),
        "q",
        "bass",
        COLORS.played
      );
      drawFixedOverlayNote(VF, context, bassStave, pn, keySig, overlayX);
      drawNoteLabel(
        context,
        bassStave,
        pn,
        `Played ${played.map((m) => midiToLabel(m, preferFlats)).join("+")}`,
        COLORS.played
      );
    }
  }

  function renderExercise(container, options) {
    container.innerHTML = "";
    const VF = getVexFlow();
    if (!VF) {
      const msg = document.createElement("p");
      msg.className = "muted";
      msg.textContent = "Notation renderer (VexFlow 5) unavailable offline.";
      container.appendChild(msg);
      return;
    }

    const clef = options.clef || "treble";
    const isGrand = clef === "grand";
    // Compact viewBox (380x116) gives headroom for high treble notes (E5-G5)
    // and matches the 172x116 side hint staves' vertical scale 1:1 (380 / 172 = 2.21).
    const width = 380;
    const height = isGrand ? 226 : 128;

    const renderer = new VF.Renderer(container, VF.Renderer.Backends.SVG);
    renderer.resize(width, height);
    const context = renderer.getContext();

    if (isGrand) {
      renderGrandStaff(VF, context, width, options);
    } else {
      renderSingleStaff(VF, context, width, clef, options);
    }

    const svg = container.querySelector("svg");
    if (svg) {
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.style.width = "";
      svg.style.height = "";
    }
  }

  /**
   * Render a standalone reference staff showing either the 5 lines or 4 spaces
   * (gaps) labeled with their note letters, matching the central staff's scale.
   */
  function renderHintStaff(container, clef, mode) {
    container.innerHTML = "";
    const VF = getVexFlow();
    if (!VF) return;

    const resolvedClef = clef === "bass" ? "bass" : "treble";
    const entries =
      (HINT_REFERENCE[resolvedClef] && HINT_REFERENCE[resolvedClef][mode]) || [];
    if (entries.length === 0) return;

    // 172x128 matches the central 380x128 staff (380/172 = 2.21) so all 5 staff
    // lines align horizontally across left, center, and right columns.
    const width = 172;
    const height = 128;
    const renderer = new VF.Renderer(container, VF.Renderer.Backends.SVG);
    renderer.resize(width, height);
    const context = renderer.getContext();

    // Give deep/high ledger-line C-note references tailored vertical offsets
    // within the same 172x128 box so C3 (treble) and C5 (bass) never clip.
    let staveY = 4;
    let spaceAbove = 2.5;
    if (resolvedClef === "treble" && mode === "c_low") {
      staveY = 2;
      spaceAbove = 1.6;
    } else if (resolvedClef === "bass" && mode === "c_high") {
      staveY = 2;
      spaceAbove = 5.0;
    }

    const stave = new VF.Stave(4, staveY, width - 8, {
      spaceAboveStaffLn: spaceAbove,
      spaceBelowStaffLn: 2,
    }).addClef(resolvedClef);
    stave.setContext(context).draw();

    const color =
      mode === "lines" || mode === "c_low" ? "#1d4ed8" : "#0f766e";
    const staveNotes = entries.map(({ key }) =>
      makeStaveNote(VF, [key], "w", resolvedClef, color)
    );

    const voice = new VF.Voice({ numBeats: 4, beatValue: 4 }).setMode(
      VF.Voice.Mode.SOFT
    );
    voice.addTickables(staveNotes);
    const formatWidth = Math.max(
      76,
      stave.getNoteEndX() - stave.getNoteStartX() - 10
    );
    new VF.Formatter().joinVoices([voice]).format([voice], formatWidth);
    voice.draw(context, stave);

    entries.forEach(({ label }, idx) => {
      drawNoteLabel(context, stave, staveNotes[idx], label, color);
    });

    const svg = container.querySelector("svg");
    if (svg) {
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.style.width = "";
      svg.style.height = "";
    }
  }

  window.NsoundNotation = {
    midiToVexKey,
    midiToLabel,
    renderExercise,
    renderHintStaff,
  };
})();
