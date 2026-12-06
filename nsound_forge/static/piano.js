/**
 * Responsive clickable/touch piano keyboard matching the user's exact MIDI key range.
 */
(function () {
  "use strict";

  const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);
  const SHARP_NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const FLAT_NOTE_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

  function midiName(midi, preferFlats = false) {
    const names = preferFlats ? FLAT_NOTE_NAMES : SHARP_NOTE_NAMES;
    const octave = Math.floor(midi / 12) - 1;
    return `${names[((midi % 12) + 12) % 12]}${octave}`;
  }

  function createPiano(container, options = {}) {
    const onNoteOn = options.onNoteOn || function () {};
    const onNoteOff = options.onNoteOff || function () {};
    const onRangeChange = options.onRangeChange || function () {};

    let lowMidi = options.baseMidi ?? 60; // C4..C6 by default (25 keys) when unsynced
    let highMidi = options.highMidi ?? lowMidi + 24;
    let keyElements = new Map();
    const activePointers = new Map();
    let lastFeedback = null;
    let lastHeld = new Set();
    let lastSelected = new Set();
    let showAllLabels = false;
    let preferFlats = Boolean(options.preferFlats);
    let wrapperEl = null;

    function isPointerHolding(midi) {
      for (const heldMidi of activePointers.values()) {
        if (heldMidi === midi) return true;
      }
      return false;
    }

    function applyKeyStates() {
      keyElements.forEach((btn, midi) => {
        btn.classList.toggle("active", lastHeld.has(midi) || isPointerHolding(midi));
        btn.classList.toggle("selected", lastSelected.has(midi));
        btn.classList.remove("correct", "wrong");
      });
      if (lastFeedback) {
        const expectedSet = new Set(lastFeedback.expected || []);
        expectedSet.forEach((midi) => {
          const el = keyElements.get(midi);
          if (el) el.classList.add("correct");
        });
        if (!lastFeedback.correct) {
          (lastFeedback.played || []).forEach((midi) => {
            if (!expectedSet.has(midi)) {
              const el = keyElements.get(midi);
              if (el) el.classList.add("wrong");
            }
          });
        }
      }
    }

    function render() {
      container.innerHTML = "";
      keyElements = new Map();

      const wrapper = document.createElement("div");
      wrapper.className = showAllLabels ? "piano-keys show-all-labels" : "piano-keys";
      wrapperEl = wrapper;

      const whiteKeys = [];
      const blackKeys = [];

      for (let midi = lowMidi; midi <= highMidi; midi += 1) {
        const pc = ((midi % 12) + 12) % 12;
        if (BLACK_PITCH_CLASSES.has(pc)) {
          blackKeys.push({ midi, whiteIndexBefore: whiteKeys.length - 1 });
        } else {
          whiteKeys.push({ midi });
        }
      }

      const whiteCount = Math.max(1, whiteKeys.length);
      wrapper.style.minWidth = `${Math.max(480, whiteCount * 28)}px`;
      const whiteWidthPct = 100 / whiteCount;
      const blackWidthPct = whiteWidthPct * 0.62;

      whiteKeys.forEach(({ midi }) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = midi % 12 === 0 ? "piano-key white key-c" : "piano-key white";
        btn.dataset.midi = String(midi);
        const labelText = midiName(midi, preferFlats);
        btn.setAttribute("aria-label", labelText);

        const dot = document.createElement("span");
        dot.className = "key-dot";
        dot.setAttribute("aria-hidden", "true");
        btn.appendChild(dot);

        const label = document.createElement("span");
        label.className = "key-label";
        label.textContent = labelText;
        btn.appendChild(label);

        bindKeyEvents(btn, midi);
        wrapper.appendChild(btn);
        keyElements.set(midi, btn);
      });

      blackKeys.forEach(({ midi, whiteIndexBefore }) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "piano-key black";
        btn.dataset.midi = String(midi);
        const labelText = midiName(midi, preferFlats);
        btn.setAttribute("aria-label", labelText);

        const dot = document.createElement("span");
        dot.className = "key-dot";
        dot.setAttribute("aria-hidden", "true");
        btn.appendChild(dot);

        const label = document.createElement("span");
        label.className = "key-label";
        label.textContent = labelText;
        btn.appendChild(label);

        const leftPct =
          whiteIndexBefore < 0
            ? 0
            : (whiteIndexBefore + 1) * whiteWidthPct - blackWidthPct / 2;
        btn.style.left = `${leftPct}%`;
        btn.style.width = `${blackWidthPct}%`;
        bindKeyEvents(btn, midi);
        wrapper.appendChild(btn);
        keyElements.set(midi, btn);
      });

      container.appendChild(wrapper);
      applyKeyStates();
      onRangeChange(lowMidi, highMidi);
    }

    function bindKeyEvents(btn, midi) {
      btn.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        if (activePointers.has(event.pointerId)) return;
        activePointers.set(event.pointerId, midi);
        btn.classList.add("active");
        onNoteOn(midi, "pointer");
      });

      const release = (event) => {
        if (activePointers.get(event.pointerId) !== midi) return;
        activePointers.delete(event.pointerId);
        btn.classList.toggle("active", lastHeld.has(midi) || isPointerHolding(midi));
        onNoteOff(midi, "pointer");
      };

      btn.addEventListener("pointerup", release);
      btn.addEventListener("pointercancel", release);
      btn.addEventListener("pointerleave", release);
    }

    function setExactRange(newLow, newHigh) {
      const clampedLow = Math.max(21, Math.min(107, Math.min(newLow, newHigh)));
      const clampedHigh = Math.max(clampedLow + 1, Math.min(108, Math.max(newLow, newHigh)));
      if (clampedLow !== lowMidi || clampedHigh !== highMidi || keyElements.size === 0) {
        lowMidi = clampedLow;
        highMidi = clampedHigh;
        render();
      }
    }

    function setRange(newBaseMidi) {
      const span = Math.max(12, highMidi - lowMidi);
      const snapped = Math.round(newBaseMidi / 12) * 12;
      const clampedLow = Math.max(24, Math.min(108 - span, snapped));
      setExactRange(clampedLow, clampedLow + span);
    }

    function ensureNotesVisible(midiNotes) {
      if (!midiNotes || midiNotes.length === 0) return;
      const minNote = Math.min(...midiNotes);
      const maxNote = Math.max(...midiNotes);
      if (minNote >= lowMidi && maxNote <= highMidi) {
        return;
      }

      if (minNote < lowMidi) {
        const octavesDown = Math.ceil((lowMidi - minNote) / 12);
        setRange(lowMidi - octavesDown * 12);
      } else if (maxNote > highMidi) {
        const octavesUp = Math.ceil((maxNote - highMidi) / 12);
        setRange(lowMidi + octavesUp * 12);
      }
    }

    function shiftOctave(delta) {
      setRange(lowMidi + delta * 12);
    }

    function highlightHeld(heldSet) {
      lastHeld = new Set(heldSet);
      keyElements.forEach((btn, midi) => {
        btn.classList.toggle("active", lastHeld.has(midi) || isPointerHolding(midi));
      });
    }

    function highlightSelected(selectedSet) {
      lastSelected = new Set(selectedSet);
      keyElements.forEach((btn, midi) => {
        btn.classList.toggle("selected", lastSelected.has(midi));
      });
    }

    function setFeedback({ expected = [], played = [], correct = false }) {
      lastFeedback = {
        expected: expected.slice(),
        played: played.slice(),
        correct: Boolean(correct),
      };
      applyKeyStates();
    }

    function clearFeedback() {
      lastFeedback = null;
      lastSelected.clear();
      applyKeyStates();
    }

    function setShowAllLabels(flag) {
      showAllLabels = Boolean(flag);
      if (wrapperEl) {
        wrapperEl.classList.toggle("show-all-labels", showAllLabels);
      }
    }

    function setPreferFlats(flag) {
      const next = Boolean(flag);
      if (next === preferFlats) return;
      preferFlats = next;
      keyElements.forEach((btn, midi) => {
        const labelText = midiName(midi, preferFlats);
        btn.setAttribute("aria-label", labelText);
        const labelEl = btn.querySelector(".key-label");
        if (labelEl) labelEl.textContent = labelText;
      });
    }

    render();

    return {
      setExactRange,
      setRange,
      ensureNotesVisible,
      shiftOctave,
      highlightHeld,
      highlightSelected,
      setFeedback,
      clearFeedback,
      setShowAllLabels,
      setPreferFlats,
      getRange: () => ({ low: lowMidi, high: highMidi }),
      midiName,
    };
  }

  window.NsoundPiano = {
    createPiano,
    midiName,
  };
})();
