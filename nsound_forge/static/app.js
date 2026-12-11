/**
 * NsoundForge client application: session loop, Web MIDI, audio playback, and UI views.
 */
(function () {
  "use strict";

  const DEFAULT_CHORD_WINDOW_MS = 450;
  const BENCH_INTER_ITEM_GAP_MS = 1000;
  const PROMPT_GAIN = 1.05;
  const FLAT_KEYS = new Set(["F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb", "Dm", "Gm", "Cm", "Fm"]);

  // Matches nsound_forge/audio_engine.py _HARMONICS: [harmonic, amplitude, decayScale, sustain].
  const NOTE_HARMONICS = [
    [1, 1.0, 1.0, 0.55],
    [2, 0.35, 0.6, 0.25],
    [3, 0.14, 0.4, 0.1],
    [4, 0.05, 0.25, 0.03],
  ];
  const HARMONIC_NORM = 0.85 / 1.54;
  const NOTE_ATTACK_S = 0.01;
  const NOTE_BASE_DECAY_S = 0.25;
  const NOTE_RELEASE_S = 0.12;
  const NOTE_MAX_HOLD_S = 20.0;

  // Keep at least this many exercises in the current octave range before switching clefs.
  const MIN_EXERCISES_PER_OCTAVE_BLOCK = 10;

  // Minimum physical MIDI range required to play every exercise in a clef without shifting octaves.
  const CLEF_PLAYABLE_RANGE = {
    treble: { low: 60, high: 79 }, // C4..G5
    bass: { low: 43, high: 60 },   // G2..C4
    grand: { low: 43, high: 79 },  // G2..G5
  };

  const CLEF_LABELS = {
    treble: "Treble Clef",
    bass: "Bass Clef",
    grand: "Grand Staff",
  };

  const TRACK_LABELS = {
    sight: "Sight-Reading",
    ear: "Ear Training",
    rhythm: "Rhythm & Meter",
    harmony: "Harmony & Writing",
  };

  const MODE_LABELS = {
    visual_midi: "Visual \u2192 MIDI",
    audio_midi: "Audio \u2192 MIDI",
    audio_mc: "Audio \u2192 Multiple Choice",
  };

  const state = {
    activeView: "practice",
    trackFilter: "",
    currentItem: null,
    currentSrs: null,
    submitted: false,
    completed: false,
    promptStartedAt: 0,
    stepIndex: 0,
    playedSequence: [],
    heldNotes: new Set(),
    pointerNotes: new Set(),
    lastNotationStatus: "pending",
    lastPlayedMidi: [],
    chordBuffer: new Set(),
    chordTimer: null,
    midiAccess: null,
    activeMidiInput: null,
    piano: null,
    promptAudio: new Audio(),
    activePromptSource: null,
    promptBuffers: new Map(),
    promptFetches: new Map(),
    audioCtx: null,
    masterGain: null,
    masterCompressor: null,
    activeVoices: new Map(),
    sustainPedalDown: false,
    sustainedVoices: new Set(),
    hintMode: null, // null | "staff" | "c_notes"
    hintKeys: false,
    pianoSynced: false,
    syncedMidiRange: null, // { low, high } of physical MIDI keyboard
    syncedClef: null,
    exercisesSinceRemap: 0,
    remapOpen: false,
    remapTargetClef: "treble",
    remapRequiredLow: 60,
    remapRequiredHigh: 79,
    remapFirstMidi: null,
    remapCloseTimer: null,
    remapOnComplete: null,
    remapReadyToContinue: false,
    remapSkippedForSession: false,
    chordWindowMs: DEFAULT_CHORD_WINDOW_MS,
    terminologyMap: new Map(),
    terminologyRegex: null,
    lastStats: null,
    drillCatalog: [],
    drillItemIds: [],
    drillItemMeta: new Map(),
    drillTypeFilter: "",
    drillSortMode: "weakest",
    activityWindow: "weekly",
    crpmTrackFilter: "",
    bench: {
      running: false,
      tier: 1,
      track: "sight",
      durationMs: 60000,
      startedAt: 0,
      pausedMs: 0,
      gapActive: false,
      gapStartedAt: 0,
      gapTimer: null,
      timerId: null,
      pool: [],
      index: 0,
      currentItem: null,
      stepIndex: 0,
      correct: 0,
      wrong: 0,
      chordBuffer: new Set(),
      chordTimer: null,
      piano: null,
    },
  };

  const dom = {};

  function cacheDom() {
    dom.headerGoalPill = document.getElementById("header-goal-pill");
    dom.headerToday = document.getElementById("header-today");
    dom.headerStreak = document.getElementById("header-streak");
    dom.headerReviews = document.getElementById("header-reviews");
    dom.midiIndicator = document.getElementById("midi-indicator");
    dom.midiStatus = document.getElementById("midi-status");
    dom.midiSelect = document.getElementById("midi-device-select");

    dom.navTabs = Array.from(document.querySelectorAll(".nav-tab"));
    dom.viewPanels = {
      practice: document.getElementById("view-practice"),
      benchmark: document.getElementById("view-benchmark"),
      skills: document.getElementById("view-skills"),
      stats: document.getElementById("view-stats"),
    };

    dom.filterChips = Array.from(document.querySelectorAll(".filter-chip"));
    dom.weakestDrillBar = document.getElementById("weakest-drill-bar");
    dom.drillSelectedSummary = document.getElementById("drill-selected-summary");
    dom.drillSelectedChips = document.getElementById("drill-selected-chips");
    dom.weakestDrillChips = document.getElementById("weakest-drill-chips");
    dom.btnDrillTopPair = document.getElementById("btn-drill-top-pair");
    dom.btnDrillClear = document.getElementById("btn-drill-clear");
    dom.drillTypeBtns = Array.from(document.querySelectorAll(".drill-type-btn"));
    dom.drillSortBtns = Array.from(document.querySelectorAll(".drill-sort-btn"));
    dom.queueDue = document.getElementById("queue-due");
    dom.queueUnseen = document.getElementById("queue-unseen");

    dom.badgeTier = document.getElementById("badge-tier");
    dom.badgeTrack = document.getElementById("badge-track");
    dom.badgeStage = document.getElementById("badge-stage");
    dom.badgeMode = document.getElementById("badge-mode");
    dom.autoplayToggle = document.getElementById("autoplay-toggle");
    dom.exercisePrompt = document.getElementById("exercise-prompt");

    dom.btnPlayAudio = document.getElementById("btn-play-audio");
    dom.btnHintStaff = document.getElementById("btn-hint-staff");
    dom.btnHintCNotes = document.getElementById("btn-hint-c-notes");
    dom.btnHintKeys = document.getElementById("btn-hint-keys");
    dom.audioHint = document.getElementById("audio-hint");

    dom.notationContainer = document.getElementById("notation-container");
    dom.notationMask = document.getElementById("notation-hidden-mask");
    dom.hintStaffLines = document.getElementById("hint-staff-lines");
    dom.hintStaffLinesSvg = document.getElementById("hint-staff-lines-svg");
    dom.hintLinesCaption = document.getElementById("hint-lines-caption");
    dom.hintStaffSpaces = document.getElementById("hint-staff-spaces");
    dom.hintStaffSpacesSvg = document.getElementById("hint-staff-spaces-svg");
    dom.sequenceProgress = document.getElementById("sequence-progress");

    dom.feedbackBanner = document.getElementById("feedback-banner");
    dom.feedbackTitle = document.getElementById("feedback-title");
    dom.feedbackDetail = document.getElementById("feedback-detail");
    dom.btnNext = document.getElementById("btn-next");

    dom.mcContainer = document.getElementById("mc-container");
    dom.pianoSection = document.getElementById("piano-section");
    dom.pianoInstruction = document.getElementById("piano-instruction");
    dom.pianoSyncBadge = document.getElementById("piano-sync-badge");
    dom.btnOctaveRemap = document.getElementById("btn-octave-remap");
    dom.pianoContainer = document.getElementById("piano-container");
    dom.pianoRangeLabel = document.getElementById("piano-range-label");
    dom.btnOctaveDown = document.getElementById("btn-octave-down");
    dom.btnOctaveUp = document.getElementById("btn-octave-up");

    dom.remapModal = document.getElementById("octave-remap-modal");
    dom.remapTitle = document.getElementById("remap-title");
    dom.remapReason = document.getElementById("remap-reason");
    dom.remapTargetBadge = document.getElementById("remap-target-badge");
    dom.remapStepLow = document.getElementById("remap-step-low");
    dom.remapStepHigh = document.getElementById("remap-step-high");
    dom.remapValLow = document.getElementById("remap-val-low");
    dom.remapValHigh = document.getElementById("remap-val-high");
    dom.remapStatus = document.getElementById("remap-status");
    dom.btnRemapReset = document.getElementById("btn-remap-reset");
    dom.btnRemapContinue = document.getElementById("btn-remap-continue");
    dom.btnRemapSkip = document.getElementById("btn-remap-skip");

    dom.skillsGrid = document.getElementById("skills-grid");
    dom.statStreak = document.getElementById("stat-streak");
    dom.statToday = document.getElementById("stat-today");
    dom.statTodayBar = document.getElementById("stat-today-bar");
    dom.statTotal = document.getElementById("stat-total");
    dom.statAccuracy = document.getElementById("stat-accuracy");
    dom.statDue = document.getElementById("stat-due");
    dom.weakestList = document.getElementById("weakest-list");
    dom.btnDrillSelectedWeakest = document.getElementById("btn-drill-selected-weakest");

    dom.dailyGoalForm = document.getElementById("daily-goal-form");
    dom.inputDailyGoal = document.getElementById("input-daily-goal");
    dom.goalSaveStatus = document.getElementById("goal-save-status");
    dom.goalPresets = Array.from(document.querySelectorAll(".goal-preset"));

    dom.chordWindowForm = document.getElementById("chord-window-form");
    dom.inputChordWindow = document.getElementById("input-chord-window");
    dom.chordWindowStatus = document.getElementById("chord-window-status");
    dom.chordPresets = Array.from(document.querySelectorAll(".chord-preset"));

    dom.windowBtns = Array.from(document.querySelectorAll(".window-btn"));
    dom.activitySummaryRow = document.getElementById("activity-summary-row");
    dom.activityChart = document.getElementById("activity-chart");
    dom.crpmTrackFilter = document.getElementById("crpm-track-filter");
    dom.crpmChart = document.getElementById("crpm-chart");

    dom.benchSetup = document.getElementById("bench-setup");
    dom.benchActive = document.getElementById("bench-active");
    dom.benchResults = document.getElementById("bench-results");
    dom.benchTrackSelect = document.getElementById("bench-track-select");
    dom.benchTierSelect = document.getElementById("bench-tier-select");
    dom.benchClefSelect = document.getElementById("bench-clef-select");
    dom.btnBenchStart = document.getElementById("btn-bench-start");
    dom.benchSetupError = document.getElementById("bench-setup-error");
    dom.benchTimer = document.getElementById("bench-timer");
    dom.benchCrpm = document.getElementById("bench-crpm");
    dom.benchCorrect = document.getElementById("bench-correct");
    dom.benchWrong = document.getElementById("bench-wrong");
    dom.benchAccuracy = document.getElementById("bench-accuracy");
    dom.btnBenchAbort = document.getElementById("btn-bench-abort");
    dom.benchFlash = document.getElementById("bench-flash");
    dom.benchPrompt = document.getElementById("bench-prompt");
    dom.btnBenchPlay = document.getElementById("btn-bench-play");
    dom.benchNotationContainer = document.getElementById("bench-notation-container");
    dom.benchNotationMask = document.getElementById("bench-notation-mask");
    dom.benchMcContainer = document.getElementById("bench-mc-container");
    dom.benchPianoSection = document.getElementById("bench-piano-section");
    dom.benchPianoInstruction = document.getElementById("bench-piano-instruction");
    dom.benchPianoContainer = document.getElementById("bench-piano-container");
    dom.benchPianoSyncBadge = document.getElementById("bench-piano-sync-badge");
    dom.benchPianoRange = document.getElementById("bench-piano-range");
    dom.btnBenchOctDown = document.getElementById("btn-bench-oct-down");
    dom.btnBenchOctUp = document.getElementById("btn-bench-oct-up");
    dom.benchResultBanner = document.getElementById("bench-result-banner");
    dom.benchResultTitle = document.getElementById("bench-result-title");
    dom.benchResultSubtitle = document.getElementById("bench-result-subtitle");
    dom.benchFinalCrpm = document.getElementById("bench-final-crpm");
    dom.benchFinalAcc = document.getElementById("bench-final-acc");
    dom.benchFinalCounts = document.getElementById("bench-final-counts");
    dom.btnBenchAgain = document.getElementById("btn-bench-again");
    dom.btnBenchToStats = document.getElementById("btn-bench-to-stats");
  }

  /* ---- Navigation ---- */

  function switchView(viewName) {
    if (state.remapOpen) {
      state.remapOnComplete = null;
      closeOctaveRemapModal();
    }
    if (state.bench.running && viewName !== "benchmark") {
      abortBenchmark();
    }
    state.activeView = viewName;
    dom.navTabs.forEach((tab) => {
      const isSelected = tab.dataset.view === viewName;
      tab.classList.toggle("active", isSelected);
      tab.setAttribute("aria-selected", String(isSelected));
    });
    Object.entries(dom.viewPanels).forEach(([name, panel]) => {
      panel.hidden = name !== viewName;
    });
    if (viewName === "practice" && state.currentItem) {
      ensurePianoSyncedForItem(state.currentItem);
    }
    if (viewName === "skills" || viewName === "stats") {
      fetchStats();
    }
  }

  /* ---- Audio Playback ---- */

  function stopPromptAudio() {
    if (state.activePromptSource) {
      try {
        state.activePromptSource.stop();
      } catch {
        // Already ended.
      }
      state.activePromptSource = null;
    }
    state.promptAudio.pause();
    state.promptAudio.currentTime = 0;
  }

  function playPromptUrl(url, onStatus) {
    if (!url) return;
    stopPromptAudio();

    const ctx = getAudioContext();
    if (!ctx) {
      state.promptAudio.volume = PROMPT_GAIN;
      state.promptAudio.src = url;
      state.promptAudio
        .play()
        .then(() => {
          if (onStatus) onStatus("");
        })
        .catch(() => {
          if (onStatus) onStatus("Click Play Audio to hear prompt.");
        });
      return;
    }

    const startBuffer = (buffer) => {
      const playNow = () => {
        stopPromptAudio();
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const gainNode = ctx.createGain();
        gainNode.gain.value = PROMPT_GAIN;
        src.connect(gainNode);
        gainNode.connect(state.masterGain || ctx.destination);
        src.onended = () => {
          if (state.activePromptSource === src) {
            state.activePromptSource = null;
          }
        };
        state.activePromptSource = src;
        src.start(0);
        if (onStatus) onStatus("");
      };

      if (ctx.state === "suspended") {
        const requestedAt = performance.now();
        if (onStatus) onStatus("Click Play Audio to hear prompt.");
        ctx
          .resume()
          .then(() => {
            if (performance.now() - requestedAt < 500) {
              playNow();
            }
          })
          .catch(() => {});
        return;
      }
      playNow();
    };

    const cached = state.promptBuffers.get(url);
    if (cached) {
      startBuffer(cached);
      return;
    }

    let pending = state.promptFetches.get(url);
    if (!pending) {
      pending = fetch(url)
        .then((resp) => {
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          return resp.arrayBuffer();
        })
        .then((arrayBuf) => ctx.decodeAudioData(arrayBuf))
        .then((decoded) => {
          state.promptBuffers.set(url, decoded);
          state.promptFetches.delete(url);
          return decoded;
        })
        .catch(() => {
          state.promptFetches.delete(url);
          return null;
        });
      state.promptFetches.set(url, pending);
    }

    pending.then((decoded) => {
      if (decoded) {
        startBuffer(decoded);
      } else if (onStatus) {
        onStatus("Could not load audio.");
      }
    });
  }

  function isAudioLockedForItem(item) {
    return Boolean(
      item &&
        item.payload &&
        item.payload.hide_audio_until_answered &&
        !state.submitted &&
        !state.completed
    );
  }

  function updatePlayAudioButton(item) {
    if (!dom.btnPlayAudio) return;
    const locked = isAudioLockedForItem(item);
    dom.btnPlayAudio.disabled = locked;
    dom.btnPlayAudio.title = locked ? "Audio unlocks after you answer" : "";
  }

  function playCurrentAudio() {
    if (!state.currentItem || !state.currentItem.payload.audio_url) return;
    if (isAudioLockedForItem(state.currentItem)) {
      if (dom.audioHint) {
        dom.audioHint.textContent = "Audio unlocks after you answer.";
      }
      return;
    }
    dom.audioHint.textContent = "Playing...";
    playPromptUrl(state.currentItem.payload.audio_url, (msg) => {
      dom.audioHint.textContent = msg;
    });
  }

  function getAudioContext() {
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        // Volume-matched to PROMPT_AUDIO_VOLUME (0.55) with a soft-knee limiter
        // so chords and firm MIDI strikes stay crisp without distorting.
        const masterGain = ctx.createGain();
        masterGain.gain.value = 0.72;

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -6;
        compressor.knee.value = 12;
        compressor.ratio.value = 12;
        compressor.attack.value = 0.002;
        compressor.release.value = 0.15;

        masterGain.connect(compressor);
        compressor.connect(ctx.destination);

        state.audioCtx = ctx;
        state.masterGain = masterGain;
        state.masterCompressor = compressor;

        ctx.onstatechange = () => {
          if (ctx.state === "running") {
            clearAudioLockedNotice();
          }
        };
      }
    }
    if (state.audioCtx && state.audioCtx.state === "suspended") {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  function showAudioLockedNotice() {
    if (!dom.audioHint) return;
    dom.audioHint.textContent = "Click anywhere once to enable MIDI sound.";
    dom.audioHint.classList.add("audio-locked");
  }

  function clearAudioLockedNotice() {
    if (!dom.audioHint) return;
    if (dom.audioHint.classList.contains("audio-locked")) {
      dom.audioHint.classList.remove("audio-locked");
      dom.audioHint.textContent = "";
    }
  }

  function unlockAudioContext() {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === "running") {
      clearAudioLockedNotice();
      return;
    }
    ctx
      .resume()
      .then(() => {
        if (ctx.state === "running") {
          clearAudioLockedNotice();
        }
      })
      .catch(() => {});
  }

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function createLiveVoice(ctx, midi, velocity) {
    const existing = state.activeVoices.get(midi);
    if (existing) {
      existing.stop(0.02);
    }
    state.sustainedVoices.delete(midi);

    const now = ctx.currentTime;
    const freq = midiToFreq(midi);
    const nyquist = ctx.sampleRate * 0.49;

    const velNorm = Math.max(1, Math.min(127, velocity ?? 96)) / 127;
    const noteGain = ctx.createGain();
    noteGain.gain.setValueAtTime(0.42 + 0.28 * velNorm, now);
    noteGain.connect(state.masterGain || ctx.destination);

    const partials = [];
    for (let i = 0; i < NOTE_HARMONICS.length; i += 1) {
      const [harmonic, amp, decayScale, sustain] = NOTE_HARMONICS[i];
      const partialFreq = freq * harmonic;
      if (partialFreq >= nyquist) break;

      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(partialFreq, now);

      const env = ctx.createGain();
      const peak = Math.max(0.0001, amp * HARMONIC_NORM);
      const sustainLevel = Math.max(0.0001, peak * sustain);
      const tailLevel = Math.max(0.0001, sustainLevel * 0.25);

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peak, now + NOTE_ATTACK_S);
      env.gain.exponentialRampToValueAtTime(
        sustainLevel,
        now + NOTE_ATTACK_S + NOTE_BASE_DECAY_S * decayScale
      );
      env.gain.exponentialRampToValueAtTime(tailLevel, now + NOTE_MAX_HOLD_S);

      osc.connect(env);
      env.connect(noteGain);
      osc.start(now);
      osc.stop(now + NOTE_MAX_HOLD_S + 0.5);
      partials.push({ osc, env });
    }

    const voice = {
      stopped: false,
      stop(releaseS = NOTE_RELEASE_S) {
        if (voice.stopped) return;
        voice.stopped = true;
        if (state.activeVoices.get(midi) === voice) {
          state.activeVoices.delete(midi);
        }
        const t = ctx.currentTime;
        const fade = Math.max(0.015, releaseS);
        try {
          noteGain.gain.cancelScheduledValues(t);
          const currentVal = Math.max(0.0001, noteGain.gain.value);
          noteGain.gain.setValueAtTime(currentVal, t);
          noteGain.gain.exponentialRampToValueAtTime(0.0001, t + fade);
        } catch {
          // Ignore already-closed AudioContext errors.
        }
        const stopAt = t + fade + 0.02;
        partials.forEach(({ osc }) => {
          try {
            osc.stop(stopAt);
          } catch {
            // Oscillator already stopped.
          }
        });
      },
    };

    if (partials.length > 0) {
      partials[0].osc.onended = () => {
        if (state.activeVoices.get(midi) === voice) {
          state.activeVoices.delete(midi);
        }
        try {
          noteGain.disconnect();
        } catch {
          // Already disconnected.
        }
      };
    }

    state.activeVoices.set(midi, voice);
  }

  function startLiveNote(midi, velocity = 96) {
    const ctx = getAudioContext();
    if (!ctx) {
      const fallback = new Audio(`/api/audio?type=note&notes=${midi}&duration=1.0`);
      fallback.volume = 0.5;
      fallback.play().catch(() => {});
      return;
    }

    if (ctx.state === "suspended") {
      const requestedAt = performance.now();
      showAudioLockedNotice();
      ctx
        .resume()
        .then(() => {
          clearAudioLockedNotice();
          if (
            performance.now() - requestedAt < 500 &&
            (state.heldNotes.has(midi) || state.pointerNotes.has(midi))
          ) {
            createLiveVoice(ctx, midi, velocity);
          }
        })
        .catch(() => {});
      return;
    }

    createLiveVoice(ctx, midi, velocity);
  }

  function stopLiveNote(midi, force = false) {
    if (!force && state.sustainPedalDown) {
      if (state.activeVoices.has(midi)) {
        state.sustainedVoices.add(midi);
      }
      return;
    }
    state.sustainedVoices.delete(midi);
    const voice = state.activeVoices.get(midi);
    if (voice) {
      voice.stop(NOTE_RELEASE_S);
    }
  }

  function stopAllLiveNotes() {
    state.sustainPedalDown = false;
    state.sustainedVoices.clear();
    Array.from(state.activeVoices.values()).forEach((voice) => voice.stop(0.05));
    state.activeVoices.clear();
  }

  /* ---- Web MIDI ---- */

  function initWebMidi() {
    if (!navigator.requestMIDIAccess) {
      dom.midiIndicator.className = "midi-dot midi-off";
      dom.midiStatus.textContent = "MIDI: Unavailable (using piano)";
      return;
    }

    navigator
      .requestMIDIAccess()
      .then((access) => {
        state.midiAccess = access;
        access.onstatechange = refreshMidiDevices;
        refreshMidiDevices();
      })
      .catch(() => {
        dom.midiIndicator.className = "midi-dot midi-off";
        dom.midiStatus.textContent = "MIDI: Permission denied";
      });
  }

  function refreshMidiDevices() {
    if (!state.midiAccess) return;
    const inputs = Array.from(state.midiAccess.inputs.values());
    const previousId = state.activeMidiInput ? state.activeMidiInput.id : null;

    dom.midiSelect.innerHTML = "";
    if (inputs.length === 0) {
      detachMidiInput();
      dom.midiIndicator.className = "midi-dot midi-off";
      dom.midiStatus.textContent = "MIDI: No device";
      dom.midiSelect.hidden = true;
      return;
    }

    inputs.forEach((input) => {
      const opt = document.createElement("option");
      opt.value = input.id;
      opt.textContent = input.name || "USB MIDI Input";
      dom.midiSelect.appendChild(opt);
    });

    const chosen = inputs.find((i) => i.id === previousId) || inputs[0];
    dom.midiSelect.value = chosen.id;
    dom.midiSelect.hidden = false;
    attachMidiInput(chosen);
  }

  function detachMidiInput() {
    if (state.activeMidiInput) {
      state.activeMidiInput.onmidimessage = null;
      state.activeMidiInput = null;
      state.pianoSynced = false;
      state.syncedMidiRange = null;
      state.syncedClef = null;
      updatePianoSyncUi();
    }
    state.heldNotes.clear();
    stopAllLiveNotes();
  }

  function attachMidiInput(input) {
    detachMidiInput();
    state.activeMidiInput = input;
    input.onmidimessage = handleMidiMessage;
    dom.midiIndicator.className = "midi-dot midi-on";
    dom.midiStatus.textContent = "MIDI:";
    // Trigger initial Octave Remap once a MIDI device is detected on boot.
    if (!state.pianoSynced && !state.remapOpen && !state.remapSkippedForSession && state.currentItem) {
      ensurePianoSyncedForItem(state.currentItem);
    }
  }

  function preferFlatsForItem(item) {
    if (!item || !item.payload) return false;
    if (FLAT_KEYS.has(item.payload.key || "")) return true;
    const vexNotes = item.payload.vex_notes || [];
    return vexNotes.some((key) => /^[a-g]b\//i.test(String(key)));
  }

  function handleMidiMessage(event) {
    const [status, data1, data2 = 0] = event.data;
    const command = status & 0xf0;
    const isNoteOn = command === 0x90 && data2 > 0;
    const isNoteOff = command === 0x80 || (command === 0x90 && data2 === 0);
    const isSustainPedal = command === 0xb0 && data1 === 64;

    // While Octave Remap screen is open, capture MIDI keys silently for calibration only.
    if (state.remapOpen) {
      if (isNoteOn) {
        handleRemapMidiPress(data1);
      }
      return;
    }

    if (isSustainPedal) {
      const pedalDown = data2 >= 64;
      state.sustainPedalDown = pedalDown;
      if (!pedalDown) {
        Array.from(state.sustainedVoices).forEach((midi) => {
          if (!state.heldNotes.has(midi) && !state.pointerNotes.has(midi)) {
            stopLiveNote(midi, true);
          }
        });
        state.sustainedVoices.clear();
      }
      return;
    }

    if (isNoteOn) {
      // If synced and player presses a key outside their mapped physical range,
      // hardware Octave +/- was pressed -> open Octave Remap without counting wrong.
      if (
        state.activeView === "practice" &&
        state.pianoSynced &&
        state.syncedMidiRange &&
        (data1 < state.syncedMidiRange.low || data1 > state.syncedMidiRange.high)
      ) {
        const playedName = window.NsoundPiano ? window.NsoundPiano.midiName(data1) : String(data1);
        const lowName = window.NsoundPiano
          ? window.NsoundPiano.midiName(state.syncedMidiRange.low)
          : String(state.syncedMidiRange.low);
        const highName = window.NsoundPiano
          ? window.NsoundPiano.midiName(state.syncedMidiRange.high)
          : String(state.syncedMidiRange.high);
        state.pianoSynced = false;
        updatePianoSyncUi();
        const req = requiredMidiRangeForItem(state.currentItem);
        openOctaveRemapModal(
          req.clef,
          req.low,
          req.high,
          `Detected ${playedName} outside your synced ${lowName}\u2013${highName} keyboard. Remap your MIDI keyboard to continue.`
        );
        return;
      }

      state.heldNotes.add(data1);
      if (state.activeView === "benchmark" && state.bench.running) {
        startLiveNote(data1, data2);
        if (state.bench.piano) {
          state.bench.piano.highlightHeld(state.heldNotes);
        }
        handleBenchmarkNoteInput(data1, "midi");
        return;
      }

      startLiveNote(data1, data2);
      if (state.piano) {
        state.piano.highlightHeld(state.heldNotes);
      }
      handleNoteInput(data1, "midi");
      refreshLiveNotation();
    } else if (isNoteOff) {
      state.heldNotes.delete(data1);
      if (!state.pointerNotes.has(data1)) {
        stopLiveNote(data1);
      }
      if (state.activeView === "benchmark" && state.bench.running) {
        if (state.bench.piano) state.bench.piano.highlightHeld(state.heldNotes);
        return;
      }
      if (state.piano) state.piano.highlightHeld(state.heldNotes);
      checkHeldChordMatch();
      refreshLiveNotation();
    }
  }

  /* ---- Exercise Rendering & Evaluation ---- */

  function shouldHideNotationBeforeAnswer(item) {
    if (item.payload && item.payload.hide_notation_before_answer) return true;
    if (item.exercise_type === "audio_midi") return true;
    if (item.exercise_type === "audio_mc") {
      return item.track === "ear" || item.track === "rhythm";
    }
    return false;
  }

  function isChordExercise(item) {
    return (
      (item.exercise_type === "visual_midi" || item.exercise_type === "audio_midi") &&
      item.payload.notes.length > 1 &&
      !item.payload.sequential
    );
  }

  function isSequentialExercise(item) {
    return (
      (item.exercise_type === "visual_midi" || item.exercise_type === "audio_midi") &&
      item.payload.notes.length > 1 &&
      Boolean(item.payload.sequential)
    );
  }

  const SEQUENTIAL_NOTATION_CATEGORIES = new Set([
    "stepwise_interval",
    "major_scale",
    "contour",
    "scale_degree",
    "note_value",
    "meter",
    "scale_spelling",
    "step_vs_skip",
  ]);

  function notationDurationForItem(item) {
    if (item.payload.category === "note_value") {
      const count = (item.payload.notes || []).length;
      if (count === 4) return "q";
      if (count === 2) return "h";
      if (count === 1) return "w";
    }
    if (item.payload.category === "meter") {
      return "q";
    }
    return null;
  }

  function getLiveHeldMidi() {
    const combined = new Set([...state.heldNotes, ...state.pointerNotes]);
    return Array.from(combined).sort((a, b) => a - b);
  }

  function refreshLiveNotation() {
    if (!state.currentItem || state.activeView !== "practice") return;
    if (!state.submitted && !state.completed && shouldHideNotationBeforeAnswer(state.currentItem)) {
      return;
    }
    renderNotation(state.lastNotationStatus, state.lastPlayedMidi);
  }

  function syncHintButtons() {
    if (dom.btnHintStaff) {
      const staffActive = state.hintMode === "staff";
      dom.btnHintStaff.classList.toggle("active", staffActive);
      dom.btnHintStaff.setAttribute("aria-pressed", String(staffActive));
    }
    if (dom.btnHintCNotes) {
      const cActive = state.hintMode === "c_notes";
      dom.btnHintCNotes.classList.toggle("active", cActive);
      dom.btnHintCNotes.setAttribute("aria-pressed", String(cActive));
    }
  }

  function renderStaffHints(item) {
    const mode = item ? state.hintMode : null;
    const show = Boolean(mode);
    if (dom.hintStaffLinesSvg) {
      dom.hintStaffLinesSvg.classList.toggle("visible", show);
    }
    if (dom.hintStaffSpacesSvg) {
      dom.hintStaffSpacesSvg.classList.toggle("visible", show);
    }

    if (!show) {
      if (dom.hintStaffLinesSvg) dom.hintStaffLinesSvg.innerHTML = "";
      if (dom.hintStaffSpacesSvg) dom.hintStaffSpacesSvg.innerHTML = "";
      if (dom.hintLinesCaption) {
        dom.hintLinesCaption.classList.remove("visible");
        dom.hintLinesCaption.textContent = "\u00a0";
      }
      return;
    }

    const clef = item.payload.clef || "treble";
    const leftMode = mode === "c_notes" ? "c_low" : "lines";
    const rightMode = mode === "c_notes" ? "c_high" : "spaces";
    if (window.NsoundNotation && window.NsoundNotation.renderHintStaff) {
      if (dom.hintStaffLinesSvg) {
        window.NsoundNotation.renderHintStaff(dom.hintStaffLinesSvg, clef, leftMode);
      }
      if (dom.hintStaffSpacesSvg) {
        window.NsoundNotation.renderHintStaff(dom.hintStaffSpacesSvg, clef, rightMode);
      }
    }

    if (dom.hintLinesCaption) {
      if (mode === "c_notes") {
        dom.hintLinesCaption.textContent =
          clef === "bass"
            ? "Bass C Octaves (C2\u2013C5)"
            : "Treble C Octaves (C3\u2013C6)";
      } else {
        dom.hintLinesCaption.textContent =
          clef === "bass"
            ? "Good Boys Do Fine Always"
            : "Every Good Boy Does Fine";
      }
      dom.hintLinesCaption.classList.add("visible");
    }
  }

  function renderNotation(status, playedMidi) {
    const item = state.currentItem;
    if (!item) return;

    state.lastNotationStatus = status;
    state.lastPlayedMidi = playedMidi ? playedMidi.slice() : [];

    const hidden =
      !state.submitted && !state.completed && shouldHideNotationBeforeAnswer(item);
    dom.notationMask.hidden = !hidden;
    dom.notationContainer.hidden = hidden;
    if (hidden) {
      const maskParagraph = dom.notationMask.querySelector("p");
      if (maskParagraph) {
        maskParagraph.textContent = item.payload.hide_audio_until_answered
          ? "Play from memory \u2014 staff & audio reveal after you answer."
          : "Listen first \u2014 staff notation reveals after you answer.";
      }
    }

    if (hidden) {
      dom.notationContainer.innerHTML = "";
    } else if (window.NsoundNotation) {
      const renderSequential =
        Boolean(item.payload.sequential) ||
        SEQUENTIAL_NOTATION_CATEGORIES.has(item.payload.category);
      window.NsoundNotation.renderExercise(dom.notationContainer, {
        clef: item.payload.clef || "treble",
        keySignature: item.payload.key || "C",
        preferFlats: preferFlatsForItem(item),
        timeSignature: item.payload.meter || null,
        targetVexNotes: item.payload.vex_notes || [],
        targetMidi: item.payload.notes || [],
        sequential: renderSequential,
        stepMode: isSequentialExercise(item),
        noteDuration: notationDurationForItem(item),
        stepIndex: state.stepIndex,
        status,
        playedMidi: state.lastPlayedMidi,
        liveMidi: getLiveHeldMidi(),
      });
    }

    renderStaffHints(item);
    renderSequenceDots(status);
  }

  function renderSequenceDots(status) {
    const item = state.currentItem;
    if (!item || !isSequentialExercise(item)) {
      dom.sequenceProgress.hidden = true;
      dom.sequenceProgress.innerHTML = "";
      return;
    }

    dom.sequenceProgress.hidden = false;
    dom.sequenceProgress.innerHTML = "";
    item.payload.notes.forEach((_, idx) => {
      const dot = document.createElement("span");
      dot.className = "seq-dot";
      if (status === "correct" || idx < state.stepIndex) {
        dot.classList.add("done");
      } else if (status === "wrong" && idx === state.stepIndex) {
        dot.classList.add("wrong");
      } else if (status === "pending" && idx === state.stepIndex) {
        dot.classList.add("current");
      }
      dom.sequenceProgress.appendChild(dot);
    });
  }

  function renderMultipleChoice(item) {
    dom.mcContainer.innerHTML = "";
    if (item.exercise_type !== "audio_mc") {
      dom.mcContainer.hidden = true;
      return;
    }

    dom.mcContainer.hidden = false;
    (item.payload.choices || []).forEach((choice, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mc-btn";
      btn.dataset.choice = choice;

      const keyBadge = document.createElement("span");
      keyBadge.className = "mc-key";
      keyBadge.textContent = String(idx + 1);

      const textSpan = document.createElement("span");
      textSpan.textContent = choice;

      btn.appendChild(keyBadge);
      btn.appendChild(textSpan);
      btn.addEventListener("click", () => evaluateMultipleChoice(choice));
      dom.mcContainer.appendChild(btn);
    });
  }

  function renderPianoForItem(item) {
    const isMidiMode =
      item.exercise_type === "visual_midi" || item.exercise_type === "audio_midi";
    dom.pianoSection.hidden = !isMidiMode;
    if (!state.piano) return;

    state.piano.setPreferFlats(preferFlatsForItem(item));
    if (!isMidiMode) return;

    state.piano.clearFeedback();
    // Once synced to a physical MIDI keyboard, NEVER alter the on-screen piano range automatically.
    if (!state.pianoSynced) {
      state.piano.ensureNotesVisible(item.payload.notes || [60]);
    }

    if (isChordExercise(item)) {
      dom.pianoInstruction.textContent =
        `Play all ${item.payload.notes.length} notes together on MIDI, or click ${item.payload.notes.length} keys one at a time (lowest to highest) on the on-screen piano.`;
    } else if (isSequentialExercise(item)) {
      dom.pianoInstruction.textContent =
        `Play the ${item.payload.notes.length} notes in order (MIDI or on-screen piano).`;
    } else {
      dom.pianoInstruction.textContent =
        "Play the target note on your USB MIDI keyboard or tap the on-screen piano.";
    }
  }

  function clearChordTimer() {
    if (state.chordTimer !== null) {
      clearTimeout(state.chordTimer);
      state.chordTimer = null;
    }
  }

  function arraysEqual(a, b) {
    return a.length === b.length && a.every((val, idx) => val === b[idx]);
  }

  function checkHeldChordMatch() {
    const item = state.currentItem;
    if (!item || state.completed || state.activeView !== "practice") return;
    if (!isChordExercise(item)) return;

    const expected = item.payload.notes.slice().sort((a, b) => a - b);
    const held = Array.from(state.heldNotes).sort((a, b) => a - b);
    if (arraysEqual(expected, held)) {
      clearChordTimer();
      state.chordBuffer.clear();
      completeExercise(true, { notes: held }, held);
    }
  }

  function formatMidiName(midi) {
    return window.NsoundPiano ? window.NsoundPiano.midiName(midi) : String(midi);
  }

  function updatePianoSyncUi() {
    const synced = Boolean(state.pianoSynced && state.syncedMidiRange);
    const badgeClass = synced ? "piano-sync-badge synced" : "piano-sync-badge unsynced";
    const badgeText = synced
      ? `MIDI Synced: ${formatMidiName(state.syncedMidiRange.low)}\u2013${formatMidiName(state.syncedMidiRange.high)}`
      : "MIDI Unsynced";

    if (dom.pianoSyncBadge) {
      dom.pianoSyncBadge.className = badgeClass;
      dom.pianoSyncBadge.textContent = badgeText;
    }
    if (dom.benchPianoSyncBadge) {
      dom.benchPianoSyncBadge.className = badgeClass;
      dom.benchPianoSyncBadge.textContent = badgeText;
    }
    // Hide manual Oct -/+ buttons while synced so the on-screen keyboard cannot drift from MIDI.
    if (dom.btnOctaveDown) dom.btnOctaveDown.hidden = synced;
    if (dom.btnOctaveUp) dom.btnOctaveUp.hidden = synced;
    if (dom.pianoRangeLabel) dom.pianoRangeLabel.hidden = synced;
    if (dom.btnBenchOctDown) dom.btnBenchOctDown.hidden = synced;
    if (dom.btnBenchOctUp) dom.btnBenchOctUp.hidden = synced;
    if (dom.benchPianoRange) dom.benchPianoRange.hidden = synced;
  }

  function requiredMidiRangeForItem(item) {
    const clef = (item && item.payload && item.payload.clef) || "treble";
    const clefRange = CLEF_PLAYABLE_RANGE[clef] || CLEF_PLAYABLE_RANGE.treble;
    const notes = (item && item.payload && item.payload.notes) || [];
    if (notes.length === 0) {
      return { low: clefRange.low, high: clefRange.high, clef };
    }
    return {
      low: Math.min(clefRange.low, Math.min(...notes)),
      high: Math.max(clefRange.high, Math.max(...notes)),
      clef,
    };
  }

  function setRemapStatus(mode, text) {
    if (!dom.remapStatus) return;
    dom.remapStatus.className = mode ? `octave-check-banner ${mode}` : "octave-check-banner";
    dom.remapStatus.textContent = text;
  }

  function resetRemapStepsUi() {
    state.remapFirstMidi = null;
    if (dom.remapStepLow) {
      dom.remapStepLow.classList.add("active");
      dom.remapStepLow.classList.remove("done");
    }
    if (dom.remapStepHigh) {
      dom.remapStepHigh.classList.remove("active", "done");
    }
    if (dom.remapValLow) dom.remapValLow.textContent = "\u2014";
    if (dom.remapValHigh) dom.remapValHigh.textContent = "\u2014";
  }

  function openOctaveRemapModal(targetClef, requiredLow, requiredHigh, reasonText) {
    if (state.remapCloseTimer !== null) {
      clearTimeout(state.remapCloseTimer);
      state.remapCloseTimer = null;
    }
    stopAllLiveNotes();
    stopPromptAudio();

    state.remapOpen = true;
    state.remapReadyToContinue = false;
    state.remapTargetClef = targetClef || "treble";
    state.remapRequiredLow = requiredLow;
    state.remapRequiredHigh = requiredHigh;
    if (dom.btnRemapContinue) dom.btnRemapContinue.hidden = true;

    const clefLabel = CLEF_LABELS[state.remapTargetClef] || "Treble Clef";
    if (dom.remapTitle) {
      dom.remapTitle.textContent = `MIDI Octave Remap \u2014 ${clefLabel}`;
    }
    if (dom.remapReason) {
      dom.remapReason.textContent =
        reasonText ||
        "Press your lowest and highest MIDI keys so the on-screen piano matches your keyboard.";
    }
    if (dom.remapTargetBadge) {
      dom.remapTargetBadge.textContent =
        `${clefLabel} \u00b7 ${formatMidiName(requiredLow)}\u2013${formatMidiName(requiredHigh)}`;
    }

    resetRemapStepsUi();
    setRemapStatus(
      "",
      "Keys pressed here are silent and never count as wrong."
    );
    if (dom.remapModal) {
      dom.remapModal.hidden = false;
    }
  }

  function closeOctaveRemapModal() {
    if (state.remapCloseTimer !== null) {
      clearTimeout(state.remapCloseTimer);
      state.remapCloseTimer = null;
    }
    state.remapOpen = false;
    state.remapReadyToContinue = false;
    state.remapFirstMidi = null;
    if (dom.btnRemapContinue) dom.btnRemapContinue.hidden = true;
    if (dom.remapModal) {
      dom.remapModal.hidden = true;
    }
  }

  function finishOctaveRemap() {
    const onDone = state.remapOnComplete;
    state.remapOnComplete = null;
    closeOctaveRemapModal();
    if (onDone) {
      onDone();
      return;
    }
    const item = state.currentItem;
    if (
      item &&
      dom.autoplayToggle &&
      dom.autoplayToggle.checked &&
      (item.exercise_type === "audio_midi" || item.exercise_type === "audio_mc")
    ) {
      playCurrentAudio();
    }
  }

  function ensurePianoSyncedForItem(item) {
    if (!item || state.activeView !== "practice") return;
    if (!state.activeMidiInput || state.remapSkippedForSession) return;

    const req = requiredMidiRangeForItem(item);
    const clefLabel = CLEF_LABELS[req.clef] || "Treble Clef";

    // 1. On first load / boot (or after desync), always run Octave Remap once.
    if (!state.pianoSynced || !state.syncedMidiRange) {
      openOctaveRemapModal(
        req.clef,
        req.low,
        req.high,
        "First-time setup: press your lowest and highest MIDI keys so the on-screen piano matches your keyboard."
      );
      return;
    }

    // 2. If ANY exercise (including multiple-choice) has a clef or notes outside the
    //    synced keyboard range, require an explicit Octave Remap so every staff note
    //    is playable on the user's MIDI keyboard.
    const { low, high } = state.syncedMidiRange;
    if (low > req.low || high < req.high) {
      state.pianoSynced = false;
      updatePianoSyncUi();
      openOctaveRemapModal(
        req.clef,
        req.low,
        req.high,
        `Switching to ${clefLabel} \u2014 remap your MIDI keyboard so every note on the staff fits without shifting octaves.`
      );
    }
  }

  function handleRemapMidiPress(midi) {
    if (state.remapReadyToContinue) {
      setRemapStatus(
        "ok",
        "Synced! Click \"Start Practicing (Enable Sound)\" or press Enter once to unlock browser audio."
      );
      return;
    }

    if (state.remapFirstMidi === null) {
      state.remapFirstMidi = midi;
      if (dom.remapStepLow) {
        dom.remapStepLow.classList.remove("active");
        dom.remapStepLow.classList.add("done");
      }
      if (dom.remapStepHigh) {
        dom.remapStepHigh.classList.add("active");
        dom.remapStepHigh.classList.remove("done");
      }
      if (dom.remapValLow) dom.remapValLow.textContent = formatMidiName(midi);
      if (dom.remapValHigh) dom.remapValHigh.textContent = "\u2014";
      setRemapStatus(
        "",
        `First key: ${formatMidiName(midi)}. Now press the HIGHEST key on your MIDI keyboard.`
      );
      return;
    }

    if (midi === state.remapFirstMidi) {
      setRemapStatus(
        "adjust",
        `Same key (${formatMidiName(midi)}) pressed twice \u2014 press the key at the OPPOSITE end of your MIDI keyboard.`
      );
      return;
    }

    const low = Math.min(state.remapFirstMidi, midi);
    const high = Math.max(state.remapFirstMidi, midi);
    const keyCount = high - low + 1;
    state.remapFirstMidi = null;

    // Immediately re-render the on-screen piano to match the user's exact physical MIDI keyboard.
    if (state.piano) state.piano.setExactRange(low, high);
    if (state.bench.piano) state.bench.piano.setExactRange(low, high);

    if (dom.remapValLow) dom.remapValLow.textContent = formatMidiName(low);
    if (dom.remapValHigh) dom.remapValHigh.textContent = formatMidiName(high);

    const expectedNotes =
      state.activeView === "practice" &&
      state.currentItem &&
      state.currentItem.payload &&
      state.currentItem.payload.notes
        ? state.currentItem.payload.notes
        : [];
    const reqSpan = state.remapRequiredHigh - state.remapRequiredLow;
    // Fallback for tiny controllers during single-exercise practice.
    const checkLow =
      high - low < reqSpan && expectedNotes.length > 0
        ? Math.min(...expectedNotes)
        : state.remapRequiredLow;
    const checkHigh =
      high - low < reqSpan && expectedNotes.length > 0
        ? Math.max(...expectedNotes)
        : state.remapRequiredHigh;

    const rangeLabel = `${formatMidiName(low)}\u2013${formatMidiName(high)}`;
    const needLabel = `${formatMidiName(checkLow)}\u2013${formatMidiName(checkHigh)}`;
    const clefLabel = CLEF_LABELS[state.remapTargetClef] || "Treble Clef";

    if (high - low < checkHigh - checkLow) {
      state.pianoSynced = false;
      updatePianoSyncUi();
      setRemapStatus(
        "adjust",
        `Detected ${rangeLabel} (${keyCount} keys), which is narrower than ${clefLabel} (${needLabel}). Choose Treble Clef or Bass Clef instead.`
      );
      return;
    }

    if (checkHigh > high) {
      const octavesUp = Math.ceil((checkHigh - high) / 12);
      state.pianoSynced = false;
      updatePianoSyncUi();
      if (dom.remapStepLow) {
        dom.remapStepLow.classList.add("active");
        dom.remapStepLow.classList.remove("done");
      }
      if (dom.remapStepHigh) {
        dom.remapStepHigh.classList.remove("active", "done");
      }
      setRemapStatus(
        "adjust",
        `Detected ${rangeLabel} (${keyCount} keys). ${clefLabel} needs ${needLabel}. Press Octave + (${octavesUp}x) on your MIDI keyboard, then press your lowest and highest keys again.`
      );
      return;
    }

    if (checkLow < low) {
      const octavesDown = Math.ceil((low - checkLow) / 12);
      state.pianoSynced = false;
      updatePianoSyncUi();
      if (dom.remapStepLow) {
        dom.remapStepLow.classList.add("active");
        dom.remapStepLow.classList.remove("done");
      }
      if (dom.remapStepHigh) {
        dom.remapStepHigh.classList.remove("active", "done");
      }
      setRemapStatus(
        "adjust",
        `Detected ${rangeLabel} (${keyCount} keys). ${clefLabel} needs ${needLabel}. Press Octave - (${octavesDown}x) on your MIDI keyboard, then press your lowest and highest keys again.`
      );
      return;
    }

    if (dom.remapStepLow) {
      dom.remapStepLow.classList.remove("active");
      dom.remapStepLow.classList.add("done");
    }
    if (dom.remapStepHigh) {
      dom.remapStepHigh.classList.remove("active");
      dom.remapStepHigh.classList.add("done");
    }

    state.pianoSynced = true;
    state.syncedMidiRange = { low, high };
    state.syncedClef = state.remapTargetClef;
    state.exercisesSinceRemap = 0;
    state.remapSkippedForSession = false;
    state.promptStartedAt = performance.now();
    updatePianoSyncUi();

    const ctx = getAudioContext();
    const audioLocked = Boolean(ctx && ctx.state === "suspended");
    if (audioLocked && dom.btnRemapContinue) {
      // Browser autoplay policy does not treat Web MIDI events as a user gesture;
      // one click or Enter press here unlocks Web Audio so the first MIDI note sounds.
      state.remapReadyToContinue = true;
      dom.btnRemapContinue.hidden = false;
      dom.btnRemapContinue.focus();
      setRemapStatus(
        "ok",
        `Synced to ${rangeLabel} (${keyCount} keys)! Click "Start Practicing (Enable Sound)" or press Enter once to unlock audio.`
      );
      return;
    }

    setRemapStatus(
      "ok",
      `Synced to ${rangeLabel} (${keyCount} keys) \u2014 on-screen piano now matches your MIDI keyboard!`
    );

    state.remapCloseTimer = setTimeout(finishOctaveRemap, 450);
  }

  function handleNoteInput(midi, source) {
    if (source === "pointer") {
      startLiveNote(midi, 96);
    }

    const item = state.currentItem;
    if (!item || state.completed || state.activeView !== "practice") return;
    if (item.exercise_type !== "visual_midi" && item.exercise_type !== "audio_midi") {
      return;
    }

    const expected = item.payload.notes || [];
    if (expected.length === 0) return;

    // 1. Single-note prompt: evaluate immediately on noteOn; allow retry if wrong.
    if (expected.length === 1) {
      if (midi === expected[0]) {
        completeExercise(true, { notes: [midi] }, [midi]);
      } else {
        handleWrongMidiAttempt({ notes: [midi] }, [midi], [expected[0]]);
      }
      return;
    }

    // 2. Sequential prompt (2nds/3rds, scales): step forward on match, allow retry on miss.
    if (isSequentialExercise(item)) {
      const expectedNote = expected[state.stepIndex];
      if (midi === expectedNote) {
        state.playedSequence.push(midi);
        state.stepIndex += 1;
        if (state.stepIndex >= expected.length) {
          completeExercise(true, { notes: state.playedSequence.slice() }, state.playedSequence);
        } else {
          if (state.piano) state.piano.clearFeedback();
          renderNotation("pending", []);
        }
      } else {
        handleWrongMidiAttempt(
          { notes: state.playedSequence.concat([midi]) },
          [midi],
          [expectedNote]
        );
      }
      return;
    }

    // 3. Chord prompt: 150ms arrival window for MIDI, or tap-to-collect for touch/mouse.
    if (source === "pointer") {
      if (state.chordBuffer.has(midi)) {
        state.chordBuffer.delete(midi);
      } else {
        state.chordBuffer.add(midi);
      }
      if (state.piano) state.piano.highlightSelected(state.chordBuffer);
      if (state.chordBuffer.size >= expected.length) {
        evaluateChordBuffer();
      }
      return;
    }

    // Check immediately if the currently held MIDI keys match the target chord
    // (lets a player adjust a single finger after a mistake without releasing everything).
    const sortedExpected = expected.slice().sort((a, b) => a - b);
    const sortedHeld = Array.from(state.heldNotes).sort((a, b) => a - b);
    if (arraysEqual(sortedExpected, sortedHeld)) {
      clearChordTimer();
      state.chordBuffer.clear();
      completeExercise(true, { notes: sortedHeld }, sortedHeld);
      return;
    }

    // MIDI chord input: use 150ms arrival window or evaluate once expected count is reached.
    state.chordBuffer.add(midi);
    if (state.chordBuffer.size >= expected.length) {
      clearChordTimer();
      evaluateChordBuffer();
      return;
    }
    if (state.chordTimer === null) {
      state.chordTimer = setTimeout(() => {
        state.chordTimer = null;
        if (!state.completed && state.chordBuffer.size > 0) {
          evaluateChordBuffer();
        }
      }, state.chordWindowMs);
    }
  }

  function evaluateChordBuffer() {
    const item = state.currentItem;
    if (!item || state.completed) return;
    const expected = item.payload.notes.slice().sort((a, b) => a - b);
    const played = Array.from(state.chordBuffer).sort((a, b) => a - b);
    state.chordBuffer.clear();
    if (state.piano) state.piano.highlightSelected(state.chordBuffer);

    if (arraysEqual(expected, played)) {
      completeExercise(true, { notes: played }, played);
    } else {
      handleWrongMidiAttempt({ notes: played }, played, expected);
    }
  }

  function evaluateMultipleChoice(selectedChoice) {
    const item = state.currentItem;
    if (!item || state.completed) return;

    const answer = item.payload.answer;
    const correct = selectedChoice === answer;

    Array.from(dom.mcContainer.querySelectorAll(".mc-btn")).forEach((btn) => {
      btn.disabled = true;
      if (btn.dataset.choice === answer) {
        btn.classList.add("correct");
      } else if (btn.dataset.choice === selectedChoice && !correct) {
        btn.classList.add("wrong");
      }
    });

    completeExercise(correct, { choice: selectedChoice }, []);
  }

  async function submitReviewOnce(correct, responseMs, userInput) {
    if (state.submitted || !state.currentItem) return;
    state.submitted = true;
    const itemId = state.currentItem.id;

    try {
      const resp = await fetch("/api/session/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          item_id: itemId,
          correct,
          response_ms: responseMs,
          user_input: userInput,
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.stats) {
          applyStatsToUi(data.stats);
        }
      }
    } catch {
      // Keep UI responsive even on transient network errors.
    }
  }

  function handleWrongMidiAttempt(userInput, playedMidi, expectedMidi) {
    const item = state.currentItem;
    if (!item || state.completed) return;
    clearChordTimer();

    const responseMs = Math.max(0, Math.round(performance.now() - state.promptStartedAt));
    const wasFirstSubmission = !state.submitted;
    submitReviewOnce(false, responseMs, userInput);
    updatePlayAudioButton(item);

    renderNotation("wrong", playedMidi);
    if (state.piano && !dom.pianoSection.hidden) {
      state.piano.setFeedback({
        expected: expectedMidi,
        played: playedMidi,
        correct: false,
      });
    }

    dom.feedbackBanner.hidden = false;
    dom.feedbackBanner.className = "feedback-banner wrong";
    if (
      playedMidi.length === 1 &&
      expectedMidi.length === 1 &&
      playedMidi[0] % 12 === expectedMidi[0] % 12 &&
      playedMidi[0] !== expectedMidi[0]
    ) {
      const octDiff = Math.round((expectedMidi[0] - playedMidi[0]) / 12);
      const count = Math.abs(octDiff);
      const dir = octDiff > 0 ? "higher" : "lower";
      dom.feedbackTitle.textContent =
        `Wrong octave (counted) \u2014 play ${count} octave${count > 1 ? "s" : ""} ${dir} to continue`;
    } else {
      dom.feedbackTitle.textContent =
        "Wrong (counted) \u2014 try playing the correct key(s) to continue";
    }

    const useFlats = preferFlatsForItem(item);
    const playedNames =
      playedMidi.length > 0 && window.NsoundNotation
        ? ` | Played: ${playedMidi.map((m) => window.NsoundNotation.midiToLabel(m, useFlats)).join(", ")}`
        : "";
    const timingSuffix = wasFirstSubmission ? ` (${responseMs} ms)` : "";
    dom.feedbackDetail.textContent =
      `Target: ${item.payload.label}${playedNames}${timingSuffix}`;
  }

  function completeExercise(correct, userInput, playedMidi) {
    if (state.completed || !state.currentItem) return;
    state.completed = true;
    clearChordTimer();

    const item = state.currentItem;
    if (state.pianoSynced) {
      state.exercisesSinceRemap += 1;
    }
    const responseMs = Math.max(0, Math.round(performance.now() - state.promptStartedAt));
    const hadPriorMistake = state.submitted;
    submitReviewOnce(correct, responseMs, userInput);
    updatePlayAudioButton(item);

    renderNotation(correct ? "correct" : "wrong", playedMidi);
    if (state.piano) {
      const targetNotes = item.payload.notes || [];
      state.piano.setPreferFlats(preferFlatsForItem(item));
      if (state.pianoSynced && state.syncedMidiRange) {
        // Keep the on-screen piano strictly locked to the synced physical MIDI keyboard.
        const { low, high } = state.syncedMidiRange;
        const allInRange =
          targetNotes.length > 0 &&
          targetNotes.every((n) => n >= low && n <= high);
        if (dom.pianoSection.hidden && allInRange) {
          dom.pianoSection.hidden = false;
          dom.pianoInstruction.textContent =
            "Staff notes highlighted below \u2014 play along on your MIDI keyboard.";
        }
        if (!dom.pianoSection.hidden) {
          state.piano.setFeedback({
            expected: targetNotes,
            played: playedMidi,
            correct,
          });
        }
      } else {
        if (dom.pianoSection.hidden) {
          dom.pianoSection.hidden = false;
          dom.pianoInstruction.textContent =
            "Staff notes highlighted below \u2014 tap keys to hear them.";
        }
        state.piano.ensureNotesVisible(targetNotes);
        state.piano.setFeedback({
          expected: targetNotes,
          played: playedMidi,
          correct,
        });
      }
    }

    dom.feedbackBanner.hidden = false;
    dom.feedbackBanner.className = `feedback-banner ${correct ? "correct" : "wrong"}`;
    if (correct && hadPriorMistake) {
      dom.feedbackTitle.textContent =
        "Corrected! (Counted as a miss for spaced repetition)";
    } else if (correct) {
      dom.feedbackTitle.textContent = "Correct!";
    } else {
      dom.feedbackTitle.textContent = "Not quite \u2014 review the notation";
    }

    const useFlats = preferFlatsForItem(item);
    const playedNames =
      playedMidi.length > 0 && window.NsoundNotation
        ? ` | Played: ${playedMidi.map((m) => window.NsoundNotation.midiToLabel(m, useFlats)).join(", ")}`
        : "";
    dom.feedbackDetail.textContent =
      `Answer: ${item.payload.label}${playedNames} (${responseMs} ms)`;
  }

  /* ---- Terminology Links & Hover Popups ---- */

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  async function fetchTerminology() {
    try {
      const resp = await fetch("/api/terminology");
      if (!resp.ok) return;
      const data = await resp.json();
      const map = new Map();
      const phrases = [];

      (data.terms || []).forEach((entry) => {
        if (!entry || !entry.url || !entry.url.startsWith("https://")) return;
        const allNames = [entry.term, ...(entry.aliases || [])].filter(Boolean);
        allNames.forEach((phrase) => {
          const key = phrase.toLowerCase();
          if (!map.has(key)) {
            map.set(key, entry);
            phrases.push(phrase);
          }
        });
      });

      phrases.sort((a, b) => b.length - a.length);
      state.terminologyMap = map;
      state.terminologyRegex =
        phrases.length > 0
          ? new RegExp(`\\b(${phrases.map(escapeRegex).join("|")})\\b`, "gi")
          : null;

      if (state.currentItem && dom.exercisePrompt) {
        renderPromptWithTerms(dom.exercisePrompt, state.currentItem.payload.prompt);
      }
    } catch {
      // Fall back to plain prompt text if terminology fails to load.
    }
  }

  function renderPromptWithTerms(element, text) {
    element.innerHTML = "";
    if (!text) return;
    if (!state.terminologyRegex) {
      element.textContent = text;
      return;
    }

    state.terminologyRegex.lastIndex = 0;
    let cursor = 0;
    let match;

    while ((match = state.terminologyRegex.exec(text)) !== null) {
      const start = match.index;
      const matchedText = match[0];
      const entry = state.terminologyMap.get(matchedText.toLowerCase());
      if (!entry) continue;

      if (start > cursor) {
        element.appendChild(document.createTextNode(text.slice(cursor, start)));
      }

      const link = document.createElement("a");
      link.className = "term-link";
      link.href = entry.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";

      const labelSpan = document.createElement("span");
      labelSpan.className = "term-text";
      labelSpan.textContent = matchedText;
      link.appendChild(labelSpan);

      if (entry.summary) {
        const popover = document.createElement("span");
        popover.className = "term-popover";
        popover.setAttribute("role", "tooltip");

        const body = document.createElement("span");
        body.className = "term-popover-body";
        body.textContent = entry.summary;
        popover.appendChild(body);

        const foot = document.createElement("span");
        foot.className = "term-popover-foot";
        foot.textContent = "Wikipedia \u2197";
        popover.appendChild(foot);

        link.appendChild(popover);
      }

      element.appendChild(link);
      cursor = start + matchedText.length;
    }

    if (cursor < text.length) {
      element.appendChild(document.createTextNode(text.slice(cursor)));
    }
  }

  /* ---- API Integration ---- */

  async function loadNextExercise() {
    clearChordTimer();
    state.submitted = false;
    state.completed = false;
    state.stepIndex = 0;
    state.playedSequence = [];
    state.lastNotationStatus = "pending";
    state.lastPlayedMidi = [];
    state.chordBuffer.clear();
    dom.feedbackBanner.hidden = true;
    dom.audioHint.textContent = "";

    const params = new URLSearchParams();
    if (state.trackFilter === "weakest" && state.drillItemIds.length > 0) {
      params.set("item_ids", state.drillItemIds.join(","));
    } else if (state.trackFilter && state.trackFilter !== "weakest") {
      params.set("track", state.trackFilter);
    }
    if (
      state.trackFilter !== "weakest" &&
      state.pianoSynced &&
      state.syncedMidiRange &&
      state.exercisesSinceRemap < MIN_EXERCISES_PER_OCTAVE_BLOCK
    ) {
      if (state.syncedClef) params.set("preferred_clef", state.syncedClef);
      params.set("midi_low", String(state.syncedMidiRange.low));
      params.set("midi_high", String(state.syncedMidiRange.high));
    }
    const query = params.toString();
    const url = query ? `/api/session/next?${query}` : "/api/session/next";

    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        dom.exercisePrompt.textContent = "Could not load exercise.";
        return;
      }
      const data = await resp.json();
      state.currentItem = data.item;
      state.currentSrs = data.srs;
      state.promptStartedAt = performance.now();

      dom.queueDue.textContent = `Due: ${data.queue.due_count}`;
      dom.queueUnseen.textContent = `New: ${data.queue.unseen_count}`;

      dom.badgeTier.textContent = `Tier ${data.item.tier}`;
      dom.badgeTrack.textContent = TRACK_LABELS[data.item.track] || data.item.track;
      if (dom.badgeStage) {
        const stg = data.item.payload.stage || 1;
        const stgTitle = data.item.payload.stage_title || `Stage ${stg}`;
        dom.badgeStage.textContent = `Stage ${stg}: ${stgTitle}`;
      }
      dom.badgeMode.textContent = data.item.payload.hide_audio_until_answered
        ? "Recall \u2192 MIDI"
        : MODE_LABELS[data.item.exercise_type] || data.item.exercise_type;
      renderPromptWithTerms(dom.exercisePrompt, data.item.payload.prompt);
      updatePlayAudioButton(data.item);

      renderNotation("pending", []);
      renderMultipleChoice(data.item);
      renderPianoForItem(data.item);
      ensurePianoSyncedForItem(data.item);

      const shouldAutoPlay =
        !state.remapOpen &&
        !isAudioLockedForItem(data.item) &&
        dom.autoplayToggle.checked &&
        (data.item.exercise_type === "audio_midi" ||
          data.item.exercise_type === "audio_mc");
      if (shouldAutoPlay) {
        playCurrentAudio();
      }
    } catch {
      dom.exercisePrompt.textContent = "Network error while loading exercise.";
    }
  }

  async function fetchStats() {
    try {
      const resp = await fetch("/api/stats");
      if (!resp.ok) return;
      const stats = await resp.json();
      applyStatsToUi(stats);
    } catch {
      // Ignore transient errors.
    }
  }

  function applyStatsToUi(stats) {
    state.lastStats = stats;
    const goal = stats.daily_goal || 20;
    const todayCount = stats.today_reviews || 0;
    const goalPct = Math.min(100, Math.round((todayCount / goal) * 100));

    if (dom.headerToday) {
      dom.headerToday.textContent = `${todayCount}/${goal}`;
    }
    if (dom.headerGoalPill) {
      dom.headerGoalPill.classList.toggle("goal-met", Boolean(stats.daily_goal_met));
    }
    dom.headerStreak.textContent = `${stats.daily_streak}d`;
    dom.headerReviews.textContent = String(stats.total_reviews);

    dom.statStreak.textContent = `${stats.daily_streak} days`;
    if (dom.statToday) {
      dom.statToday.textContent = `${todayCount} / ${goal}`;
    }
    if (dom.statTodayBar) {
      dom.statTodayBar.style.width = `${goalPct}%`;
    }
    if (dom.inputDailyGoal && document.activeElement !== dom.inputDailyGoal) {
      dom.inputDailyGoal.value = String(goal);
    }
    if (typeof stats.chord_window_ms === "number") {
      state.chordWindowMs = stats.chord_window_ms;
      if (dom.inputChordWindow && document.activeElement !== dom.inputChordWindow) {
        dom.inputChordWindow.value = String(stats.chord_window_ms);
      }
    }
    dom.statTotal.textContent = String(stats.total_reviews);
    dom.statAccuracy.textContent = `${Math.round((stats.accuracy || 0) * 100)}%`;
    dom.statDue.textContent = String(stats.due_count || 0);

    renderActivityChart(stats);
    renderCrpmChart(stats);

    // Render Skill Tree track cards (with progressive Stage chunks)
    dom.skillsGrid.innerHTML = "";
    const unlocked = stats.unlocked_tiers || {};
    const progress = stats.track_progress || {};
    const stageProgress = stats.stage_progress || {};
    Object.entries(TRACK_LABELS).forEach(([trackKey, trackTitle]) => {
      const info = progress[trackKey] || {
        total_items: 0,
        seen_items: 0,
        due_items: 0,
        mastered_items: 0,
      };
      const stgInfo = stageProgress[trackKey] || {
        unlocked_stage: 1,
        max_stage: 1,
        stages: [],
      };
      const pct = info.total_items
        ? Math.round((info.seen_items / info.total_items) * 100)
        : 0;

      const card = document.createElement("div");
      card.className = "skill-card";

      const title = document.createElement("h3");
      title.textContent = trackTitle;

      const badge = document.createElement("span");
      badge.className = "badge badge-tier";
      badge.textContent =
        `Tier ${unlocked[trackKey] || 1} \u00b7 Stage ${stgInfo.unlocked_stage}/${stgInfo.max_stage}`;

      const summary = document.createElement("p");
      summary.className = "muted";
      summary.textContent =
        `Seen ${info.seen_items}/${info.total_items} \u00b7 Mastered ${info.mastered_items} \u00b7 Due ${info.due_items}`;

      const barTrack = document.createElement("div");
      barTrack.className = "skill-bar-track";
      const barFill = document.createElement("div");
      barFill.className = "skill-bar-fill";
      barFill.style.width = `${pct}%`;
      barTrack.appendChild(barFill);

      card.appendChild(title);
      card.appendChild(badge);
      card.appendChild(summary);
      card.appendChild(barTrack);

      if (stgInfo.stages && stgInfo.stages.length > 0) {
        const stageList = document.createElement("div");
        stageList.className = "stage-list";
        stgInfo.stages.forEach((s) => {
          const row = document.createElement("div");
          row.className = "stage-row";
          if (!s.unlocked) row.classList.add("locked");
          if (s.completed) row.classList.add("completed");

          const nameSpan = document.createElement("span");
          nameSpan.textContent = `${s.stage}. ${s.title}`;

          const statusSpan = document.createElement("strong");
          if (!s.unlocked) {
            statusSpan.textContent = "Locked";
          } else {
            statusSpan.textContent = `${s.mastered_items}/${s.total_items}`;
          }

          row.appendChild(nameSpan);
          row.appendChild(statusSpan);
          stageList.appendChild(row);
        });
        card.appendChild(stageList);

        if (stgInfo.unlocked_stage < stgInfo.max_stage) {
          const unlockBtn = document.createElement("button");
          unlockBtn.type = "button";
          unlockBtn.className = "btn btn-ghost btn-sm";
          unlockBtn.textContent = `Unlock Stage ${stgInfo.unlocked_stage + 1} Early`;
          unlockBtn.addEventListener("click", () => unlockNextStage(trackKey));
          card.appendChild(unlockBtn);
        }
      }

      dom.skillsGrid.appendChild(card);
    });

    // Render Weakest Items list & focused drill bar
    const weakest = stats.weakest_items || [];
    renderWeakestList(weakest);
    renderWeakestDrillBar();
  }

  /* ---- Weakest Items & Focused Drill ---- */

  function pickSimilarWeakestPair(weakest, anchorId = null) {
    if (!Array.isArray(weakest) || weakest.length === 0) return [];
    if (anchorId) {
      const anchor = weakest.find((w) => w.item_id === anchorId);
      if (anchor) {
        const peer =
          weakest.find(
            (w) =>
              w.item_id !== anchorId &&
              w.category &&
              w.category === anchor.category &&
              w.track === anchor.track
          ) ||
          weakest.find((w) => w.item_id !== anchorId && w.track === anchor.track) ||
          weakest.find((w) => w.item_id !== anchorId);
        return peer ? [anchor.item_id, peer.item_id] : [anchor.item_id];
      }
    }
    for (let i = 0; i < weakest.length; i += 1) {
      for (let j = i + 1; j < weakest.length; j += 1) {
        if (
          weakest[i].category &&
          weakest[i].category === weakest[j].category &&
          weakest[i].track === weakest[j].track
        ) {
          return [weakest[i].item_id, weakest[j].item_id];
        }
      }
    }
    return weakest.slice(0, 2).map((w) => w.item_id);
  }

  function startWeakestDrill(itemIds) {
    const unique = Array.from(new Set((itemIds || []).filter(Boolean)));
    state.drillItemIds = unique;
    state.trackFilter = "weakest";
    dom.filterChips.forEach((c) =>
      c.classList.toggle("active", c.dataset.track === "weakest")
    );
    renderWeakestDrillBar();
    switchView("practice");
    loadNextExercise();
  }

  async function fetchDrillCatalog() {
    try {
      const resp = await fetch("/api/items");
      if (!resp.ok) return;
      const data = await resp.json();
      const items = data.items || [];
      state.drillCatalog = items;
      items.forEach((entry) => {
        state.drillItemMeta.set(entry.item_id, entry);
      });
      renderWeakestDrillBar();
    } catch {
      // Keep existing catalog on transient network error.
    }
  }

  function compareDrillEntries(a, b, sortMode) {
    if (sortMode === "name") {
      return String(a.label || "").localeCompare(String(b.label || ""));
    }
    // Sort by weakest: reviewed items first (lowest accuracy, highest lapses, slowest),
    // followed by unreviewed items alphabetically.
    const aReviewed = (a.attempts || 0) > 0;
    const bReviewed = (b.attempts || 0) > 0;
    if (aReviewed !== bReviewed) return aReviewed ? -1 : 1;
    if (aReviewed && bReviewed) {
      const accDiff = (a.accuracy ?? 1) - (b.accuracy ?? 1);
      if (Math.abs(accDiff) > 1e-6) return accDiff;
      const lapseDiff = (b.lapses || 0) - (a.lapses || 0);
      if (lapseDiff !== 0) return lapseDiff;
      const diffDelta = (b.difficulty || 0) - (a.difficulty || 0);
      if (Math.abs(diffDelta) > 1e-6) return diffDelta;
      const msDiff = (b.avg_response_ms || 0) - (a.avg_response_ms || 0);
      if (msDiff !== 0) return msDiff;
    }
    return String(a.label || "").localeCompare(String(b.label || ""));
  }

  function toggleDrillSelection(itemId) {
    const idx = state.drillItemIds.indexOf(itemId);
    const prevCount = state.drillItemIds.length;
    if (idx >= 0) {
      state.drillItemIds = state.drillItemIds.filter((id) => id !== itemId);
    } else {
      state.drillItemIds = state.drillItemIds.concat([itemId]);
    }
    renderWeakestDrillBar();
    const currentId = state.currentItem ? state.currentItem.id : "";
    if (
      state.drillItemIds.length > 0 &&
      (prevCount === 0 || !state.drillItemIds.includes(currentId))
    ) {
      loadNextExercise();
    }
  }

  function renderWeakestDrillBar() {
    if (!dom.weakestDrillBar || !dom.weakestDrillChips) return;
    const active = state.trackFilter === "weakest";
    dom.weakestDrillBar.hidden = !active;
    if (!active) return;

    const weakest = (state.lastStats && state.lastStats.weakest_items) || [];
    const weakestById = new Map();
    weakest.forEach((entry) => {
      weakestById.set(entry.item_id, entry);
      state.drillItemMeta.set(entry.item_id, entry);
    });

    // Merge latest review stats into catalog entries without altering user selections.
    const sourceCatalog =
      state.drillCatalog.length > 0
        ? state.drillCatalog.map((entry) => {
            const fresh = weakestById.get(entry.item_id);
            return fresh ? { ...entry, ...fresh } : entry;
          })
        : weakest.slice();
    sourceCatalog.forEach((entry) => {
      state.drillItemMeta.set(entry.item_id, entry);
    });

    if (dom.drillSelectedSummary) {
      dom.drillSelectedSummary.textContent =
        state.drillItemIds.length > 0
          ? `Selected (${state.drillItemIds.length}) \u2014 random sample over your chosen exercises:`
          : "Selected (0) \u2014 click exercises below to build your drill set:";
    }

    // 1. Render pinned selected chips (always visible regardless of type filter).
    if (dom.drillSelectedChips) {
      dom.drillSelectedChips.innerHTML = "";
      state.drillItemIds.forEach((id) => {
        const entry = state.drillItemMeta.get(id) || { item_id: id, label: id, prompt: "" };
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "drill-chip selected";
        pill.title = `${entry.prompt || entry.label} (click to remove)`;
        pill.textContent = `${entry.label} \u00d7`;
        pill.addEventListener("click", () => toggleDrillSelection(id));
        dom.drillSelectedChips.appendChild(pill);
      });
    }

    // 2. Filter catalog by type and sort by weakest or name (A-Z).
    const filtered = state.drillTypeFilter
      ? sourceCatalog.filter((entry) => entry.track === state.drillTypeFilter)
      : sourceCatalog.slice();
    filtered.sort((a, b) => compareDrillEntries(a, b, state.drillSortMode));

    dom.weakestDrillChips.innerHTML = "";
    if (filtered.length === 0) {
      const empty = document.createElement("span");
      empty.className = "muted";
      empty.textContent = "No exercises available for this filter.";
      dom.weakestDrillChips.appendChild(empty);
      return;
    }

    const selectedSet = new Set(state.drillItemIds);
    filtered.forEach((entry) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = selectedSet.has(entry.item_id)
        ? "drill-chip selected"
        : "drill-chip";
      btn.title = entry.prompt || entry.label;
      const accSuffix =
        typeof entry.accuracy === "number"
          ? ` (${Math.round(entry.accuracy * 100)}%)`
          : "";
      btn.textContent = `${entry.label}${accSuffix}`;
      btn.addEventListener("click", () => toggleDrillSelection(entry.item_id));
      dom.weakestDrillChips.appendChild(btn);
    });
  }

  function updateDrillSelectedButton() {
    if (!dom.btnDrillSelectedWeakest || !dom.weakestList) return;
    const checked = dom.weakestList.querySelectorAll("input.weakest-check:checked");
    dom.btnDrillSelectedWeakest.disabled = checked.length === 0;
  }

  function renderWeakestList(weakest) {
    dom.weakestList.innerHTML = "";
    if (!weakest || weakest.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent =
        "Complete a few reviews to see your weakest items ranked here.";
      dom.weakestList.appendChild(empty);
      updateDrillSelectedButton();
      return;
    }

    const selectedSet = new Set(state.drillItemIds);
    weakest.forEach((entry) => {
      const row = document.createElement("div");
      row.className = "weakest-row";

      const left = document.createElement("label");
      left.className = "weakest-row-left";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "weakest-check";
      checkbox.value = entry.item_id;
      checkbox.checked = selectedSet.has(entry.item_id);
      checkbox.addEventListener("change", updateDrillSelectedButton);

      const info = document.createElement("div");
      info.className = "weakest-row-info";

      const title = document.createElement("strong");
      title.textContent =
        `${entry.label} (Tier ${entry.tier} \u00b7 ${TRACK_LABELS[entry.track] || entry.track})`;
      info.appendChild(title);

      if (entry.prompt) {
        const promptLine = document.createElement("span");
        promptLine.className = "weakest-row-prompt";
        promptLine.textContent = entry.prompt;
        info.appendChild(promptLine);
      }

      left.appendChild(checkbox);
      left.appendChild(info);

      const right = document.createElement("div");
      right.className = "weakest-row-right";

      const metrics = document.createElement("span");
      metrics.textContent =
        `${Math.round(entry.accuracy * 100)}% acc \u00b7 ${entry.lapses} lapses \u00b7 ${entry.avg_response_ms} ms`;

      const drillBtn = document.createElement("button");
      drillBtn.type = "button";
      drillBtn.className = "btn btn-ghost btn-sm";
      drillBtn.textContent = "Drill Pair";
      drillBtn.title = "Bounce between this failure and a similar weakest item in Practice";
      drillBtn.addEventListener("click", () => {
        startWeakestDrill(pickSimilarWeakestPair(weakest, entry.item_id));
      });

      right.appendChild(metrics);
      right.appendChild(drillBtn);

      row.appendChild(left);
      row.appendChild(right);
      dom.weakestList.appendChild(row);
    });
    updateDrillSelectedButton();
  }

  const SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs = {}, text = null) {
    const el = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
    if (text !== null) el.textContent = text;
    return el;
  }

  async function unlockNextStage(track) {
    try {
      const resp = await fetch("/api/stages/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track }),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.stats) applyStatsToUi(data.stats);
      }
    } catch {
      // Ignore transient errors.
    }
  }

  async function saveDailyGoal(goalVal) {
    const parsed = Number.parseInt(String(goalVal), 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 500) {
      dom.goalSaveStatus.textContent = "Enter a number from 1 to 500.";
      return;
    }
    dom.goalSaveStatus.textContent = "Saving...";
    try {
      const resp = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ daily_goal: parsed }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        dom.goalSaveStatus.textContent = err.error || "Could not save goal.";
        return;
      }
      const data = await resp.json();
      dom.goalSaveStatus.textContent = `Saved (${data.daily_goal}/day)`;
      if (data.stats) applyStatsToUi(data.stats);
    } catch {
      dom.goalSaveStatus.textContent = "Network error.";
    }
  }

  async function saveChordWindow(msVal) {
    const parsed = Number.parseInt(String(msVal), 10);
    if (!Number.isFinite(parsed) || parsed < 100 || parsed > 1500) {
      dom.chordWindowStatus.textContent = "Enter 100 to 1500 ms.";
      return;
    }
    dom.chordWindowStatus.textContent = "Saving...";
    try {
      const resp = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chord_window_ms: parsed }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        dom.chordWindowStatus.textContent = err.error || "Could not save.";
        return;
      }
      const data = await resp.json();
      state.chordWindowMs = data.chord_window_ms;
      dom.chordWindowStatus.textContent = `Saved (${data.chord_window_ms} ms)`;
      if (data.stats) applyStatsToUi(data.stats);
    } catch {
      dom.chordWindowStatus.textContent = "Network error.";
    }
  }

  function renderActivityChart(stats) {
    if (!dom.activityChart || !dom.activitySummaryRow) return;
    const bucket =
      state.activityWindow === "monthly"
        ? stats.monthly_activity
        : stats.weekly_activity;
    if (!bucket || !bucket.days) return;

    const { days, summary } = bucket;
    const goal = summary.daily_goal || stats.daily_goal || 20;

    dom.activitySummaryRow.innerHTML = "";
    const pills = [
      ["Exercises", String(summary.reviews)],
      ["Accuracy", `${Math.round((summary.accuracy || 0) * 100)}%`],
      ["Goal Days Hit", `${summary.days_met_goal} / ${days.length}`],
      ["Active Days", `${summary.active_days} / ${days.length}`],
    ];
    pills.forEach(([label, value]) => {
      const box = document.createElement("div");
      box.className = "mini-stat";
      const lbl = document.createElement("span");
      lbl.className = "mini-stat-label";
      lbl.textContent = label;
      const val = document.createElement("strong");
      val.className = "mini-stat-val";
      val.textContent = value;
      box.appendChild(lbl);
      box.appendChild(val);
      dom.activitySummaryRow.appendChild(box);
    });

    dom.activityChart.innerHTML = "";
    const width = 640;
    const height = 190;
    const padL = 36;
    const padR = 16;
    const padT = 18;
    const padB = 30;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const maxCount = Math.max(goal, ...days.map((d) => d.reviews), 5);
    const yMax = Math.ceil(maxCount * 1.15);
    const yFor = (val) => padT + plotH - (val / yMax) * plotH;

    const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}` });

    // Baseline axis
    svg.appendChild(
      svgEl("line", {
        x1: padL,
        y1: padT + plotH,
        x2: width - padR,
        y2: padT + plotH,
        stroke: "#cbd5e1",
        "stroke-width": 1,
      })
    );

    // Goal line
    const goalY = yFor(goal);
    svg.appendChild(
      svgEl("line", {
        x1: padL,
        y1: goalY,
        x2: width - padR,
        y2: goalY,
        stroke: "#16a34a",
        "stroke-width": 1.5,
        "stroke-dasharray": "5 4",
      })
    );
    svg.appendChild(
      svgEl(
        "text",
        {
          x: padL - 6,
          y: goalY + 4,
          "text-anchor": "end",
          fill: "#15803d",
          "font-size": 10,
          "font-weight": 700,
        },
        String(goal)
      )
    );

    const slotW = plotW / days.length;
    const barW = Math.max(6, Math.min(34, slotW * 0.65));

    days.forEach((d, idx) => {
      const cx = padL + idx * slotW + slotW / 2;
      const barH = d.reviews > 0 ? Math.max(3, (d.reviews / yMax) * plotH) : 2;
      const y = padT + plotH - barH;
      const fill = d.reviews === 0 ? "#e2e8f0" : d.goal_met ? "#16a34a" : "#3b82f6";

      const rect = svgEl("rect", {
        x: cx - barW / 2,
        y,
        width: barW,
        height: barH,
        rx: 3,
        fill,
      });
      rect.appendChild(
        svgEl(
          "title",
          {},
          `${d.date} (${d.weekday}): ${d.reviews} exercises (${Math.round(d.accuracy * 100)}% acc)`
        )
      );
      svg.appendChild(rect);

      if (days.length <= 7 && d.reviews > 0) {
        svg.appendChild(
          svgEl(
            "text",
            {
              x: cx,
              y: y - 4,
              "text-anchor": "middle",
              fill: "#334155",
              "font-size": 10,
              "font-weight": 700,
            },
            String(d.reviews)
          )
        );
      }

      const showTick =
        days.length <= 7 || idx === 0 || idx === days.length - 1 || idx % 5 === 0;
      if (showTick) {
        const tickLabel = days.length <= 7 ? d.weekday : d.date.slice(5);
        svg.appendChild(
          svgEl(
            "text",
            {
              x: cx,
              y: height - 8,
              "text-anchor": "middle",
              fill: "#64748b",
              "font-size": 10,
            },
            tickLabel
          )
        );
      }
    });

    dom.activityChart.appendChild(svg);
  }

  function renderCrpmChart(stats) {
    if (!dom.crpmChart) return;
    dom.crpmChart.innerHTML = "";

    const allRuns = stats.benchmarks || [];
    const runs = state.crpmTrackFilter
      ? allRuns.filter((b) => b.track === state.crpmTrackFilter)
      : allRuns;

    if (runs.length === 0) {
      const msg = document.createElement("p");
      msg.className = "muted";
      msg.textContent =
        "No 60-second benchmark runs recorded yet. Complete one in the 60s Benchmark tab to see your speed trend.";
      dom.crpmChart.appendChild(msg);
      return;
    }

    const targetCrpm =
      (stats.benchmark_targets && stats.benchmark_targets.target_crpm) || 20;
    const targetAcc =
      (stats.benchmark_targets && stats.benchmark_targets.target_accuracy) || 0.9;

    const width = 640;
    const height = 195;
    const padL = 40;
    const padR = 20;
    const padT = 18;
    const padB = 30;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const maxCrpm = Math.max(targetCrpm, ...runs.map((r) => r.correct_count), 10);
    const yMax = Math.ceil(maxCrpm * 1.18);
    const yFor = (val) => padT + plotH - (val / yMax) * plotH;
    const xFor = (idx) =>
      runs.length === 1 ? padL + plotW / 2 : padL + (idx / (runs.length - 1)) * plotW;

    const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}` });

    svg.appendChild(
      svgEl("line", {
        x1: padL,
        y1: padT + plotH,
        x2: width - padR,
        y2: padT + plotH,
        stroke: "#cbd5e1",
        "stroke-width": 1,
      })
    );

    const targetY = yFor(targetCrpm);
    svg.appendChild(
      svgEl("line", {
        x1: padL,
        y1: targetY,
        x2: width - padR,
        y2: targetY,
        stroke: "#0f766e",
        "stroke-width": 1.5,
        "stroke-dasharray": "5 4",
      })
    );
    svg.appendChild(
      svgEl(
        "text",
        {
          x: padL - 6,
          y: targetY + 4,
          "text-anchor": "end",
          fill: "#0f766e",
          "font-size": 10,
          "font-weight": 700,
        },
        String(targetCrpm)
      )
    );

    if (runs.length > 1) {
      const points = runs
        .map((r, idx) => `${xFor(idx)},${yFor(r.correct_count)}`)
        .join(" ");
      svg.appendChild(
        svgEl("polyline", {
          points,
          fill: "none",
          stroke: "#2563eb",
          "stroke-width": 2.5,
          "stroke-linejoin": "round",
        })
      );
    }

    runs.forEach((r, idx) => {
      const cx = xFor(idx);
      const cy = yFor(r.correct_count);
      const passed = r.correct_count >= targetCrpm && r.accuracy >= targetAcc;
      const dot = svgEl("circle", {
        cx,
        cy,
        r: 5,
        fill: passed ? "#16a34a" : "#2563eb",
        stroke: "#ffffff",
        "stroke-width": 2,
      });
      const dateStr = (r.completed_at || "").slice(0, 10);
      dot.appendChild(
        svgEl(
          "title",
          {},
          `${dateStr} | Tier ${r.tier} ${TRACK_LABELS[r.track] || r.track}: ${r.correct_count} correct/min (${Math.round(r.accuracy * 100)}% acc)`
        )
      );
      svg.appendChild(dot);

      svg.appendChild(
        svgEl(
          "text",
          {
            x: cx,
            y: cy - 9,
            "text-anchor": "middle",
            fill: "#1e293b",
            "font-size": 10,
            "font-weight": 700,
          },
          String(r.correct_count)
        )
      );

      const showX =
        runs.length <= 8 || idx === 0 || idx === runs.length - 1 || idx % Math.ceil(runs.length / 6) === 0;
      if (showX) {
        svg.appendChild(
          svgEl(
            "text",
            {
              x: cx,
              y: height - 8,
              "text-anchor": "middle",
              fill: "#64748b",
              "font-size": 10,
            },
            dateStr.slice(5) || `#${idx + 1}`
          )
        );
      }
    });

    dom.crpmChart.appendChild(svg);
  }

  /* ---- 60-Second Fluency Benchmark Runner ---- */

  function clearBenchTimers() {
    if (state.bench.timerId !== null) {
      clearInterval(state.bench.timerId);
      state.bench.timerId = null;
    }
    if (state.bench.chordTimer !== null) {
      clearTimeout(state.bench.chordTimer);
      state.bench.chordTimer = null;
    }
    if (state.bench.gapTimer !== null) {
      clearTimeout(state.bench.gapTimer);
      state.bench.gapTimer = null;
    }
    state.bench.gapActive = false;
  }

  function shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }

  function playBenchmarkAudio() {
    const item = state.bench.currentItem;
    if (!item || !item.payload.audio_url || item.payload.hide_audio_until_answered) return;
    playPromptUrl(item.payload.audio_url);
  }

  function updateBenchmarkHud() {
    const now = performance.now();
    const currentGapMs = state.bench.gapActive ? now - state.bench.gapStartedAt : 0;
    const activeElapsedMs = Math.max(
      0,
      now - state.bench.startedAt - state.bench.pausedMs - currentGapMs
    );
    const remainingMs = Math.max(0, state.bench.durationMs - activeElapsedMs);
    const elapsedMin = Math.max(1 / 60, activeElapsedMs / 60000);
    const total = state.bench.correct + state.bench.wrong;
    const acc = total > 0 ? Math.round((state.bench.correct / total) * 100) : 100;
    const liveCrpm =
      state.bench.correct === 0 ? 0 : Math.round(state.bench.correct / elapsedMin);

    dom.benchTimer.textContent = `${(remainingMs / 1000).toFixed(1)}s`;
    dom.benchTimer.classList.toggle("urgent", remainingMs <= 10000);
    dom.benchCrpm.textContent = String(liveCrpm);
    dom.benchCorrect.textContent = String(state.bench.correct);
    dom.benchWrong.textContent = String(state.bench.wrong);
    dom.benchAccuracy.textContent = `${acc}%`;

    if (remainingMs <= 0 && state.bench.running) {
      finishBenchmark();
    }
  }

  function requiredMidiRangeForPool(clef, items) {
    const resolvedClef = clef === "all" ? "grand" : (clef || "treble");
    const clefRange = CLEF_PLAYABLE_RANGE[resolvedClef] || CLEF_PLAYABLE_RANGE.treble;
    let low = clefRange.low;
    let high = clefRange.high;
    (items || []).forEach((item) => {
      const notes = (item && item.payload && item.payload.notes) || [];
      if (notes.length > 0) {
        low = Math.min(low, Math.min(...notes));
        high = Math.max(high, Math.max(...notes));
      }
    });
    return { low, high, clef: resolvedClef };
  }

  function beginBenchmarkRun(data) {
    clearBenchTimers();
    state.bench.running = true;
    state.bench.tier = data.tier;
    state.bench.track = data.track;
    state.bench.durationMs = (data.duration_s || 60) * 1000;
    state.bench.pool = data.items || [];
    state.bench.index = 0;
    state.bench.correct = 0;
    state.bench.wrong = 0;
    state.bench.stepIndex = 0;
    state.bench.chordBuffer.clear();
    state.bench.startedAt = performance.now();
    state.bench.pausedMs = 0;
    state.bench.gapActive = false;
    state.bench.gapStartedAt = 0;

    dom.benchSetup.hidden = true;
    dom.benchResults.hidden = true;
    dom.benchActive.hidden = false;
    dom.benchFlash.textContent = "";
    dom.benchFlash.className = "bench-flash";

    updatePianoSyncUi();
    updateBenchmarkHud();
    state.bench.timerId = setInterval(updateBenchmarkHud, 100);
    loadBenchmarkItem();
  }

  async function startBenchmark() {
    dom.benchSetupError.textContent = "";
    const tier = Number.parseInt(dom.benchTierSelect.value, 10);
    const track = dom.benchTrackSelect.value;
    const clef = dom.benchClefSelect ? dom.benchClefSelect.value : "treble";

    try {
      const resp = await fetch("/api/benchmark/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier, track, clef }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        dom.benchSetupError.textContent =
          data.error || "Could not start benchmark.";
        return;
      }

      const items = data.items || [];
      const req = requiredMidiRangeForPool(data.clef || clef, items);
      const needsSync =
        Boolean(state.activeMidiInput) &&
        !state.remapSkippedForSession &&
        (!state.pianoSynced ||
          !state.syncedMidiRange ||
          state.syncedMidiRange.low > req.low ||
          state.syncedMidiRange.high < req.high);

      if (needsSync) {
        state.pianoSynced = false;
        updatePianoSyncUi();
        state.remapOnComplete = () => beginBenchmarkRun(data);
        const clefLabel = CLEF_LABELS[req.clef] || "Treble Clef";
        openOctaveRemapModal(
          req.clef,
          req.low,
          req.high,
          `Before starting the 60s Benchmark (${clefLabel}): press your lowest and highest MIDI keys so every benchmark note fits without shifting octaves.`
        );
        return;
      }

      beginBenchmarkRun(data);
    } catch {
      dom.benchSetupError.textContent = "Network error starting benchmark.";
    }
  }

  function loadBenchmarkItem() {
    if (!state.bench.running || state.bench.pool.length === 0) return;
    if (state.bench.index >= state.bench.pool.length) {
      shuffleInPlace(state.bench.pool);
      state.bench.index = 0;
    }

    const item = state.bench.pool[state.bench.index];
    state.bench.index += 1;
    state.bench.currentItem = item;
    state.bench.stepIndex = 0;
    state.bench.chordBuffer.clear();
    if (state.bench.chordTimer !== null) {
      clearTimeout(state.bench.chordTimer);
      state.bench.chordTimer = null;
    }

    renderPromptWithTerms(dom.benchPrompt, item.payload.prompt);

    const hideNotation = shouldHideNotationBeforeAnswer(item);
    dom.benchNotationMask.hidden = !hideNotation;
    dom.benchNotationContainer.hidden = hideNotation;
    if (dom.btnBenchPlay) {
      dom.btnBenchPlay.disabled = Boolean(item.payload.hide_audio_until_answered);
    }
    if (hideNotation) {
      const benchMaskP = dom.benchNotationMask.querySelector("p");
      if (benchMaskP) {
        benchMaskP.textContent = item.payload.hide_audio_until_answered
          ? "Play from memory \u2014 no audio or notation hints!"
          : "Audio-only benchmark prompt \u2014 listen and respond!";
      }
      dom.benchNotationContainer.innerHTML = "";
    } else if (window.NsoundNotation) {
      const renderSequential =
        Boolean(item.payload.sequential) ||
        SEQUENTIAL_NOTATION_CATEGORIES.has(item.payload.category);
      window.NsoundNotation.renderExercise(dom.benchNotationContainer, {
        clef: item.payload.clef || "treble",
        keySignature: item.payload.key || "C",
        timeSignature: item.payload.meter || null,
        targetVexNotes: item.payload.vex_notes || [],
        targetMidi: item.payload.notes || [],
        sequential: renderSequential,
        stepMode: isSequentialExercise(item),
        noteDuration: notationDurationForItem(item),
        stepIndex: 0,
        status: "pending",
        playedMidi: [],
        liveMidi: [],
      });
    }

    // Multiple choice vs MIDI/piano
    dom.benchMcContainer.innerHTML = "";
    if (item.exercise_type === "audio_mc") {
      dom.benchMcContainer.hidden = false;
      dom.benchPianoSection.hidden = true;
      (item.payload.choices || []).forEach((choice, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mc-btn";
        const keyBadge = document.createElement("span");
        keyBadge.className = "mc-key";
        keyBadge.textContent = String(idx + 1);
        const textSpan = document.createElement("span");
        textSpan.textContent = choice;
        btn.appendChild(keyBadge);
        btn.appendChild(textSpan);
        btn.addEventListener("click", () => {
          if (!state.bench.running) return;
          recordBenchmarkResult(choice === item.payload.answer);
        });
        dom.benchMcContainer.appendChild(btn);
      });
    } else {
      dom.benchMcContainer.hidden = true;
      dom.benchPianoSection.hidden = false;
      if (state.bench.piano) {
        state.bench.piano.setPreferFlats(preferFlatsForItem(item));
        state.bench.piano.clearFeedback();
        if (state.pianoSynced && state.syncedMidiRange) {
          state.bench.piano.setExactRange(
            state.syncedMidiRange.low,
            state.syncedMidiRange.high
          );
        } else {
          state.bench.piano.ensureNotesVisible(item.payload.notes || [60]);
        }
      }
      if (isChordExercise(item)) {
        dom.benchPianoInstruction.textContent =
          `Play ${item.payload.notes.length}-note chord (no hints).`;
      } else if (isSequentialExercise(item)) {
        dom.benchPianoInstruction.textContent =
          `Play all ${item.payload.notes.length} notes in order (no hints).`;
      } else {
        dom.benchPianoInstruction.textContent = "Play the note (no hints).";
      }
    }

    if (
      !item.payload.hide_audio_until_answered &&
      (item.exercise_type === "audio_midi" || item.exercise_type === "audio_mc")
    ) {
      playBenchmarkAudio();
    }
  }

  function recordBenchmarkResult(correct) {
    if (!state.bench.running || state.bench.gapActive) return;
    if (state.bench.chordTimer !== null) {
      clearTimeout(state.bench.chordTimer);
      state.bench.chordTimer = null;
    }
    state.bench.chordBuffer.clear();
    stopPromptAudio();

    if (correct) {
      state.bench.correct += 1;
      dom.benchFlash.textContent = "\u2713 Correct (+1)";
      dom.benchFlash.className = "bench-flash correct";
    } else {
      state.bench.wrong += 1;
      dom.benchFlash.textContent = "\u2717 Miss";
      dom.benchFlash.className = "bench-flash wrong";
    }
    updateBenchmarkHud();
    if (!state.bench.running) return;

    // 1-second blank transition gap (excluded from the 60s countdown) so each
    // exercise change is unmistakable and stray keystrokes are ignored.
    state.bench.gapActive = true;
    state.bench.gapStartedAt = performance.now();
    state.bench.currentItem = null;
    dom.benchPrompt.textContent = "\u00a0";
    dom.benchNotationContainer.innerHTML = "";
    dom.benchNotationMask.hidden = true;
    dom.benchMcContainer.innerHTML = "";
    if (dom.btnBenchPlay) dom.btnBenchPlay.disabled = true;
    if (state.bench.piano) state.bench.piano.clearFeedback();

    state.bench.gapTimer = setTimeout(() => {
      state.bench.pausedMs += performance.now() - state.bench.gapStartedAt;
      state.bench.gapActive = false;
      state.bench.gapTimer = null;
      if (state.bench.running) {
        loadBenchmarkItem();
      }
    }, BENCH_INTER_ITEM_GAP_MS);
  }

  function handleBenchmarkNoteInput(midi, source) {
    if (source === "pointer") {
      startLiveNote(midi, 96);
    }
    const item = state.bench.currentItem;
    if (!state.bench.running || state.bench.gapActive || !item) return;
    if (item.exercise_type !== "visual_midi" && item.exercise_type !== "audio_midi") {
      return;
    }

    const expected = item.payload.notes || [];
    if (expected.length === 0) return;

    if (expected.length === 1) {
      recordBenchmarkResult(midi === expected[0]);
      return;
    }

    if (isSequentialExercise(item)) {
      if (midi === expected[state.bench.stepIndex]) {
        state.bench.stepIndex += 1;
        if (state.bench.stepIndex >= expected.length) {
          recordBenchmarkResult(true);
        } else if (window.NsoundNotation && !dom.benchNotationContainer.hidden) {
          window.NsoundNotation.renderExercise(dom.benchNotationContainer, {
            clef: item.payload.clef || "treble",
            keySignature: item.payload.key || "C",
            targetVexNotes: item.payload.vex_notes || [],
            targetMidi: expected,
            sequential: true,
            stepMode: true,
            stepIndex: state.bench.stepIndex,
            status: "pending",
          });
        }
      } else {
        recordBenchmarkResult(false);
      }
      return;
    }

    // Chord prompt in benchmark
    if (source === "pointer") {
      if (state.bench.chordBuffer.has(midi)) {
        state.bench.chordBuffer.delete(midi);
      } else {
        state.bench.chordBuffer.add(midi);
      }
      if (state.bench.piano) {
        state.bench.piano.highlightSelected(state.bench.chordBuffer);
      }
      if (state.bench.chordBuffer.size >= expected.length) {
        evaluateBenchmarkChord();
      }
      return;
    }

    state.bench.chordBuffer.add(midi);
    if (state.bench.chordBuffer.size >= expected.length) {
      if (state.bench.chordTimer !== null) {
        clearTimeout(state.bench.chordTimer);
        state.bench.chordTimer = null;
      }
      evaluateBenchmarkChord();
      return;
    }
    if (state.bench.chordTimer === null) {
      state.bench.chordTimer = setTimeout(() => {
        state.bench.chordTimer = null;
        if (state.bench.running && state.bench.chordBuffer.size > 0) {
          evaluateBenchmarkChord();
        }
      }, state.chordWindowMs);
    }
  }

  function evaluateBenchmarkChord() {
    const item = state.bench.currentItem;
    if (!state.bench.running || !item) return;
    const expected = item.payload.notes.slice().sort((a, b) => a - b);
    const played = Array.from(state.bench.chordBuffer).sort((a, b) => a - b);
    state.bench.chordBuffer.clear();
    recordBenchmarkResult(arraysEqual(expected, played));
  }

  function abortBenchmark() {
    clearBenchTimers();
    state.bench.running = false;
    state.bench.currentItem = null;
    stopPromptAudio();
    dom.benchActive.hidden = true;
    dom.benchResults.hidden = true;
    dom.benchSetup.hidden = false;
  }

  async function finishBenchmark() {
    clearBenchTimers();
    state.bench.running = false;
    stopPromptAudio();

    const { tier, track, correct, wrong } = state.bench;
    dom.benchActive.hidden = true;
    dom.benchResults.hidden = false;

    const total = correct + wrong;
    const accPct = total > 0 ? Math.round((correct / total) * 100) : 0;
    dom.benchFinalCrpm.textContent = String(correct);
    dom.benchFinalAcc.textContent = `${accPct}%`;
    dom.benchFinalCounts.textContent = `${correct} / ${wrong}`;

    try {
      const resp = await fetch("/api/benchmark/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier,
          track,
          correct_count: correct,
          wrong_count: wrong,
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        dom.benchResultBanner.className = `feedback-banner ${data.passed ? "correct" : "wrong"}`;
        if (data.unlocked_next_tier) {
          dom.benchResultTitle.textContent =
            `Passed! Tier ${data.new_unlocked_tier} unlocked for ${TRACK_LABELS[track] || track}!`;
          dom.benchResultSubtitle.textContent =
            `Scored ${correct} correct/min at ${accPct}% accuracy (target: \u2265 ${data.target_crpm} correct/min & \u2265 ${Math.round(data.target_accuracy * 100)}%).`;
        } else if (data.passed) {
          dom.benchResultTitle.textContent = "Benchmark Passed!";
          dom.benchResultSubtitle.textContent =
            `Scored ${correct} correct/min at ${accPct}% accuracy.`;
        } else {
          dom.benchResultTitle.textContent = "Keep Practicing — Target Not Yet Met";
          dom.benchResultSubtitle.textContent =
            `Need \u2265 ${data.target_crpm} correct/min and \u2265 ${Math.round(data.target_accuracy * 100)}% accuracy to unlock the next tier.`;
        }
        if (data.stats) applyStatsToUi(data.stats);
      }
    } catch {
      dom.benchResultBanner.className = "feedback-banner wrong";
      dom.benchResultTitle.textContent = "Benchmark Finished (Could not save result)";
      dom.benchResultSubtitle.textContent = "";
    }
  }

  /* ---- Event Wiring ---- */

  function wireEvents() {
    document.addEventListener("pointerdown", unlockAudioContext, { passive: true });
    document.addEventListener("click", unlockAudioContext, { passive: true });
    document.addEventListener("keydown", unlockAudioContext, { passive: true });
    window.addEventListener("blur", stopAllLiveNotes);

    dom.navTabs.forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
    });

    dom.filterChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        state.trackFilter = chip.dataset.track || "";
        dom.filterChips.forEach((c) => c.classList.toggle("active", c === chip));
        if (state.trackFilter === "weakest") {
          const weakest = (state.lastStats && state.lastStats.weakest_items) || [];
          if (state.drillItemIds.length === 0 && weakest.length > 0) {
            state.drillItemIds = pickSimilarWeakestPair(weakest);
          }
          renderWeakestDrillBar();
          fetchDrillCatalog();
        } else if (dom.weakestDrillBar) {
          dom.weakestDrillBar.hidden = true;
        }
        if (state.trackFilter !== "weakest" || state.drillItemIds.length > 0) {
          loadNextExercise();
        }
      });
    });

    if (dom.btnDrillTopPair) {
      dom.btnDrillTopPair.addEventListener("click", () => {
        const weakest = (state.lastStats && state.lastStats.weakest_items) || [];
        state.drillItemIds = pickSimilarWeakestPair(weakest);
        renderWeakestDrillBar();
        if (state.drillItemIds.length > 0) {
          loadNextExercise();
        }
      });
    }

    if (dom.btnDrillClear) {
      dom.btnDrillClear.addEventListener("click", () => {
        state.drillItemIds = [];
        renderWeakestDrillBar();
      });
    }

    dom.drillTypeBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.drillTypeFilter = btn.dataset.drillType || "";
        dom.drillTypeBtns.forEach((b) => b.classList.toggle("active", b === btn));
        renderWeakestDrillBar();
      });
    });

    dom.drillSortBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.drillSortMode = btn.dataset.drillSort || "weakest";
        dom.drillSortBtns.forEach((b) => b.classList.toggle("active", b === btn));
        renderWeakestDrillBar();
      });
    });

    if (dom.btnDrillSelectedWeakest) {
      dom.btnDrillSelectedWeakest.addEventListener("click", () => {
        if (!dom.weakestList) return;
        const ids = Array.from(
          dom.weakestList.querySelectorAll("input.weakest-check:checked")
        ).map((el) => el.value);
        if (ids.length > 0) {
          startWeakestDrill(ids);
        }
      });
    }

    dom.btnPlayAudio.addEventListener("click", playCurrentAudio);
    dom.btnNext.addEventListener("click", loadNextExercise);

    if (dom.btnHintStaff) {
      dom.btnHintStaff.addEventListener("click", () => {
        state.hintMode = state.hintMode === "staff" ? null : "staff";
        syncHintButtons();
        // Toggle left/right hint staves without touching or redrawing the central staff.
        renderStaffHints(state.currentItem);
      });
    }
    if (dom.btnHintCNotes) {
      dom.btnHintCNotes.addEventListener("click", () => {
        state.hintMode = state.hintMode === "c_notes" ? null : "c_notes";
        syncHintButtons();
        renderStaffHints(state.currentItem);
      });
    }
    if (dom.btnHintKeys) {
      dom.btnHintKeys.addEventListener("click", () => {
        state.hintKeys = !state.hintKeys;
        dom.btnHintKeys.classList.toggle("active", state.hintKeys);
        dom.btnHintKeys.setAttribute("aria-pressed", String(state.hintKeys));
        if (state.piano) state.piano.setShowAllLabels(state.hintKeys);
      });
    }
    if (dom.btnOctaveRemap) {
      dom.btnOctaveRemap.addEventListener("click", () => {
        state.remapSkippedForSession = false;
        const req = requiredMidiRangeForItem(state.currentItem);
        openOctaveRemapModal(
          req.clef,
          req.low,
          req.high,
          "Press your lowest and highest MIDI keys to remap the on-screen piano."
        );
      });
    }
    if (dom.btnRemapReset) {
      dom.btnRemapReset.addEventListener("click", () => {
        state.remapReadyToContinue = false;
        if (dom.btnRemapContinue) dom.btnRemapContinue.hidden = true;
        resetRemapStepsUi();
        setRemapStatus("", "Keys reset \u2014 press your LOWEST MIDI key, then your HIGHEST MIDI key.");
      });
    }
    if (dom.btnRemapContinue) {
      dom.btnRemapContinue.addEventListener("click", () => {
        unlockAudioContext();
        finishOctaveRemap();
      });
    }
    if (dom.btnRemapSkip) {
      dom.btnRemapSkip.addEventListener("click", () => {
        const onDone = state.remapOnComplete;
        state.remapOnComplete = null;
        state.remapSkippedForSession = true;
        closeOctaveRemapModal();
        if (onDone) {
          onDone();
        }
      });
    }

    dom.midiSelect.addEventListener("change", () => {
      if (!state.midiAccess) return;
      const chosen = state.midiAccess.inputs.get(dom.midiSelect.value);
      if (chosen) attachMidiInput(chosen);
    });

    dom.btnOctaveDown.addEventListener("click", () => {
      if (state.piano) state.piano.shiftOctave(-1);
    });
    dom.btnOctaveUp.addEventListener("click", () => {
      if (state.piano) state.piano.shiftOctave(1);
    });

    // Daily goal preference & Stats controls
    if (dom.dailyGoalForm) {
      dom.dailyGoalForm.addEventListener("submit", (event) => {
        event.preventDefault();
        saveDailyGoal(dom.inputDailyGoal.value);
      });
    }
    dom.goalPresets.forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.goal;
        if (dom.inputDailyGoal) dom.inputDailyGoal.value = val;
        saveDailyGoal(val);
      });
    });
    if (dom.chordWindowForm) {
      dom.chordWindowForm.addEventListener("submit", (event) => {
        event.preventDefault();
        saveChordWindow(dom.inputChordWindow.value);
      });
    }
    dom.chordPresets.forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.ms;
        if (dom.inputChordWindow) dom.inputChordWindow.value = val;
        saveChordWindow(val);
      });
    });
    dom.windowBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activityWindow = btn.dataset.window || "weekly";
        dom.windowBtns.forEach((b) => b.classList.toggle("active", b === btn));
        if (state.lastStats) renderActivityChart(state.lastStats);
      });
    });
    if (dom.crpmTrackFilter) {
      dom.crpmTrackFilter.addEventListener("change", () => {
        state.crpmTrackFilter = dom.crpmTrackFilter.value || "";
        if (state.lastStats) renderCrpmChart(state.lastStats);
      });
    }

    // 60s Benchmark controls
    if (dom.btnBenchStart) {
      dom.btnBenchStart.addEventListener("click", startBenchmark);
    }
    if (dom.btnBenchAbort) {
      dom.btnBenchAbort.addEventListener("click", abortBenchmark);
    }
    if (dom.btnBenchPlay) {
      dom.btnBenchPlay.addEventListener("click", playBenchmarkAudio);
    }
    if (dom.btnBenchOctDown) {
      dom.btnBenchOctDown.addEventListener("click", () => {
        if (state.bench.piano) state.bench.piano.shiftOctave(-1);
      });
    }
    if (dom.btnBenchOctUp) {
      dom.btnBenchOctUp.addEventListener("click", () => {
        if (state.bench.piano) state.bench.piano.shiftOctave(1);
      });
    }
    if (dom.btnBenchAgain) {
      dom.btnBenchAgain.addEventListener("click", () => {
        dom.benchResults.hidden = true;
        dom.benchSetup.hidden = false;
      });
    }
    if (dom.btnBenchToStats) {
      dom.btnBenchToStats.addEventListener("click", () => switchView("stats"));
    }

    document.addEventListener("keydown", (event) => {
      if (state.remapOpen) {
        if (
          state.remapReadyToContinue &&
          (event.code === "Enter" || event.code === "Space")
        ) {
          event.preventDefault();
          unlockAudioContext();
          finishOctaveRemap();
        }
        return;
      }
      if (event.target && ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)) {
        return;
      }

      if (state.activeView === "benchmark" && state.bench.running) {
        if (state.bench.gapActive) return;
        if (event.code === "Space") {
          event.preventDefault();
          playBenchmarkAudio();
        } else if (
          state.bench.currentItem &&
          state.bench.currentItem.exercise_type === "audio_mc"
        ) {
          const idx = Number.parseInt(event.key, 10) - 1;
          const choices = state.bench.currentItem.payload.choices || [];
          if (idx >= 0 && idx < choices.length) {
            recordBenchmarkResult(choices[idx] === state.bench.currentItem.payload.answer);
          }
        }
        return;
      }

      if (state.activeView !== "practice") return;
      if (event.code === "Space") {
        event.preventDefault();
        playCurrentAudio();
      } else if (event.code === "Enter" && (state.completed || state.submitted)) {
        event.preventDefault();
        loadNextExercise();
      } else if (
        !state.completed &&
        state.currentItem &&
        state.currentItem.exercise_type === "audio_mc"
      ) {
        const idx = Number.parseInt(event.key, 10) - 1;
        const choices = state.currentItem.payload.choices || [];
        if (idx >= 0 && idx < choices.length) {
          evaluateMultipleChoice(choices[idx]);
        }
      }
    });
  }

  function init() {
    cacheDom();

    if (window.NsoundPiano) {
      state.piano = window.NsoundPiano.createPiano(dom.pianoContainer, {
        baseMidi: 60,
        highMidi: 84,
        onNoteOn: (midi, source) => {
          if (source === "pointer") {
            state.pointerNotes.add(midi);
          }
          handleNoteInput(midi, source);
          refreshLiveNotation();
        },
        onNoteOff: (midi, source) => {
          if (source === "pointer") {
            state.pointerNotes.delete(midi);
            if (!state.heldNotes.has(midi)) {
              stopLiveNote(midi, true);
            }
            refreshLiveNotation();
          }
        },
        onRangeChange: (low, high) => {
          dom.pianoRangeLabel.textContent =
            `${window.NsoundPiano.midiName(low)} \u2013 ${window.NsoundPiano.midiName(high)}`;
        },
      });

      if (dom.benchPianoContainer) {
        state.bench.piano = window.NsoundPiano.createPiano(dom.benchPianoContainer, {
          baseMidi: 60,
          highMidi: 84,
          onNoteOn: (midi, source) => handleBenchmarkNoteInput(midi, source),
          onNoteOff: (midi, source) => {
            if (source === "pointer" && !state.heldNotes.has(midi)) {
              stopLiveNote(midi, true);
            }
          },
          onRangeChange: (low, high) => {
            if (dom.benchPianoRange) {
              dom.benchPianoRange.textContent =
                `${window.NsoundPiano.midiName(low)} \u2013 ${window.NsoundPiano.midiName(high)}`;
            }
          },
        });
      }
    }

    updatePianoSyncUi();
    wireEvents();
    initWebMidi();
    fetchTerminology();
    fetchStats();
    fetchDrillCatalog();
    loadNextExercise();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
