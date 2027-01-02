(function () {
  'use strict';

  const APP_VERSION = '4.4.0';
  const STORAGE_KEY_MASTERED = 'piano_studio_mastered_v2';
  const STORAGE_KEY_PREFS = 'piano_studio_prefs_v2';
  const STORAGE_KEY_FAVORITES = 'piano_studio_favorites_v1';
  const LEGACY_MASTERED_KEY = 'piano_studio_mastered_v1';

  const SONGS = Array.isArray(window.PIANO_SONGS) ? window.PIANO_SONGS : [];
  const VALID_SONG_IDS = new Set(SONGS.map((s) => s.id));

  const CATEGORY_LABELS = {
    all: '全风格',
    kids: '儿歌',
    chinese: '中文',
    world: '民谣',
    classic: '古典'
  };

  // Pre-build lowercase search index once on startup for instant filtering
  const SEARCH_INDEX = SONGS.map((s) => {
    const lyricsAll = (s.measures || [])
      .flatMap((m) => (m.notes || []).map((n) => n.l || ''))
      .join('');
    return [
      s.num || '',
      s.title || '',
      s.subtitle || '',
      s.stage || '',
      CATEGORY_LABELS[s.category] || '',
      lyricsAll
    ].join(' ').toLowerCase();
  });

  // =========================================================================
  // 1. CONSTANTS & MUSICAL TABLES (15 white keys: 5, .. 5')
  // =========================================================================
  const SOLFEGE_MAP = {
    '1': '哆', '2': '来', '3': '咪', '4': '发', '5': '嗦', '6': '拉', '7': '西',
    '-': '—', '0': '空'
  };

  const FINGER_NAMES = {
    '1': '1指（大拇指）',
    '2': '2指（食指）',
    '3': '3指（中指）',
    '4': '4指（无名指）',
    '5': '5指（小指）'
  };

  const PITCH_FREQ = {
    '5,': 196.00, '6,': 220.00, '7,': 246.94,
    '1': 261.63,  '2': 293.66,  '3': 329.63, '4': 349.23, '5': 392.00, '6': 440.00, '7': 493.88,
    "1'": 523.25, "2'": 587.33, "3'": 659.25, "4'": 698.46, "5'": 783.99
  };

  const CHORD_BASS_FREQ = {
    'C': 130.81,  // C3
    'Dm': 146.83, // D3
    'Em': 164.81, // E3
    'F': 174.61,  // F3
    'G': 196.00,  // G3
    'Am': 220.00  // A3
  };

  const KEYBOARD_KEYS = [
    { id: '5,', label: '5', sol: '嗦', oct: -1, blackAfter: true },
    { id: '6,', label: '6', sol: '拉', oct: -1, blackAfter: true },
    { id: '7,', label: '7', sol: '西', oct: -1, blackAfter: false },
    { id: '1',  label: '1', sol: '哆', oct: 0,  blackAfter: true, isMiddleC: true },
    { id: '2',  label: '2', sol: '来', oct: 0,  blackAfter: true },
    { id: '3',  label: '3', sol: '咪', oct: 0,  blackAfter: false },
    { id: '4',  label: '4', sol: '发', oct: 0,  blackAfter: true },
    { id: '5',  label: '5', sol: '嗦', oct: 0,  blackAfter: true },
    { id: '6',  label: '6', sol: '拉', oct: 0,  blackAfter: true },
    { id: '7',  label: '7', sol: '西', oct: 0,  blackAfter: false },
    { id: "1'", label: '1', sol: '哆', oct: 1,  blackAfter: true },
    { id: "2'", label: '2', sol: '来', oct: 1,  blackAfter: true },
    { id: "3'", label: '3', sol: '咪', oct: 1,  blackAfter: false },
    { id: "4'", label: '4', sol: '发', oct: 1,  blackAfter: true },
    { id: "5'", label: '5', sol: '嗦', oct: 1,  blackAfter: false }
  ];

  // =========================================================================
  // 2. AUDIO ENGINE (Concert-Pitch Warm Acoustic Piano + Dynamics Compressor)
  // =========================================================================
  let audioCtx = null;
  let masterOut = null;
  let playbackGain = null;
  const activeOscillators = new Set();

  function getAudioCtx() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
    }
    return audioCtx;
  }

  async function ensureAudioReady() {
    const ctx = getAudioCtx();
    if (!ctx) return null;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch (e) {
        // Ignore resume errors on restricted browsers
      }
    }
    return ctx;
  }

  function getMasterOut(ctx) {
    if (!masterOut) {
      if (typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-14, ctx.currentTime);
        comp.knee.setValueAtTime(18, ctx.currentTime);
        comp.ratio.setValueAtTime(4, ctx.currentTime);
        comp.attack.setValueAtTime(0.005, ctx.currentTime);
        comp.release.setValueAtTime(0.15, ctx.currentTime);
        comp.connect(ctx.destination);
        masterOut = comp;
      } else {
        masterOut = ctx.destination;
      }
    }
    return masterOut;
  }

  function createPlaybackBus(ctx) {
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(1.0, ctx.currentTime);
    bus.connect(getMasterOut(ctx));
    playbackGain = bus;
    return bus;
  }

  function getPlaybackBus(ctx) {
    if (!playbackGain) {
      return createPlaybackBus(ctx);
    }
    return playbackGain;
  }

  // Adaptive damper gate & release helper: strictly guarantees gateSec + releaseTail <= durSec
  function computeNoteGateAndRelease(durSec, maxRelease) {
    const maxRel = maxRelease !== undefined && maxRelease !== null ? maxRelease : 0.032;
    const rawDur = Number(durSec);
    if (!Number.isFinite(rawDur) || rawDur <= 0) {
      return { gateSec: 0.03, releaseTail: Math.min(maxRel, 0.01), gapSec: 0 };
    }
    let releaseTail = Math.min(maxRel, rawDur * 0.22);
    const gapSec = Math.min(0.004, rawDur * 0.05);
    let gateSec = rawDur - releaseTail - gapSec;
    if (gateSec < 0.03) {
      const usable = Math.max(0.006, rawDur - gapSec);
      if (usable >= 0.03 + releaseTail) {
        gateSec = 0.03;
      } else {
        releaseTail = Math.min(releaseTail, usable * 0.25);
        gateSec = Math.max(0.004, usable - releaseTail);
      }
    }
    if (gateSec + releaseTail > rawDur) {
      const scale = rawDur / (gateSec + releaseTail);
      gateSec *= scale;
      releaseTail *= scale;
    }
    return { gateSec, releaseTail, gapSec };
  }

  // Concert-pitch warm acoustic piano note (100% harmonic-locked to A4=440Hz)
  function playTone(freq, durationSec, volume, startTime, isPlayback, releaseTailSec) {
    const ctx = getAudioCtx();
    if (!ctx || !freq) return;
    const now = startTime !== null && startTime !== undefined ? startTime : ctx.currentTime;
    const safeDur = Math.max(0.004, durationSec !== null && durationSec !== undefined ? durationSec : 0.55);
    const safeRelease = Math.max(
      0.002,
      releaseTailSec !== null && releaseTailSec !== undefined
        ? releaseTailSec
        : Math.min(0.032, safeDur * 0.28)
    );
    const safeVol = Math.max(0.001, volume || 0.29);
    const dest = isPlayback ? getPlaybackBus(ctx) : getMasterOut(ctx);

    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    // Dynamic felt-hammer brightness decay (bright strike -> warm wooden sustain)
    filter.type = 'lowpass';
    const brightCut = Math.min(5200, Math.max(1200, freq * 7.5));
    const warmCut = Math.min(2100, Math.max(820, freq * 2.8));
    filter.frequency.setValueAtTime(brightCut, now);
    filter.frequency.exponentialRampToValueAtTime(warmCut, now + Math.max(0.003, Math.min(0.55, safeDur * 0.5)));
    filter.Q.setValueAtTime(0.65, now);

    // 3-stage acoustic sustain + crisp adaptive damper-release envelope (strictly monotonic timestamps)
    const attackDur = Math.max(0.001, Math.min(0.007, safeDur * 0.22));
    const attackEnd = now + attackDur;
    const settleDur = Math.max(attackDur + 0.001, Math.min(0.18, safeDur * 0.35));
    const settleEnd = now + Math.min(settleDur, Math.max(attackDur + 0.001, safeDur * 0.70));
    const sustainEnd = now + Math.max((settleEnd - now) + 0.001, safeDur * 0.94);
    const sustainLevel = Math.max(safeVol * 0.26, safeVol * 0.68 * Math.pow(0.84, safeDur));
    const releaseEnd = Math.max(sustainEnd + 0.001, now + safeDur + safeRelease);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(safeVol, attackEnd);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0003, safeVol * 0.68), settleEnd);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, sustainLevel), sustainEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);

    filter.connect(env);
    env.connect(dest);

    // 4 strictly integer-locked piano harmonics (clear on phone speakers, zero pitch drift)
    const partials = [
      { mult: 1, type: 'triangle', gain: 0.72 },
      { mult: 2, type: 'sine',     gain: 0.34 },
      { mult: 3, type: 'sine',     gain: 0.14 },
      { mult: 4, type: 'sine',     gain: 0.06 }
    ];
    const oscs = [];
    const gains = [];
    const stopAt = releaseEnd + 0.006;

    partials.forEach((p, idx) => {
      if (freq * p.mult > 9000) return;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = p.type;
      osc.frequency.setValueAtTime(freq * p.mult, now);
      g.gain.setValueAtTime(p.gain, now);
      osc.connect(g);
      g.connect(filter);
      oscs.push(osc);
      gains.push(g);
      if (isPlayback) {
        activeOscillators.add(osc);
      }
      if (idx === 0) {
        osc.onended = () => {
          if (isPlayback) {
            oscs.forEach((o) => activeOscillators.delete(o));
          }
          try {
            oscs.forEach((o) => o.disconnect());
            gains.forEach((gn) => gn.disconnect());
            filter.disconnect();
            env.disconnect();
          } catch (e) {}
        };
      } else if (isPlayback) {
        osc.onended = () => { activeOscillators.delete(osc); };
      }
      osc.start(now);
      osc.stop(stopAt);
    });
  }

  // Soft warm left-hand bass accompaniment (3-stage hold, cuts off cleanly at rests)
  function playChordBass(freq, durationSec, volume, startTime, isPlayback, releaseTailSec) {
    const ctx = getAudioCtx();
    if (!ctx || !freq) return;
    const now = startTime !== null && startTime !== undefined ? startTime : ctx.currentTime;
    const safeDur = Math.max(0.004, durationSec !== null && durationSec !== undefined ? durationSec : 0.8);
    const safeRelease = Math.max(
      0.002,
      releaseTailSec !== null && releaseTailSec !== undefined
        ? releaseTailSec
        : Math.min(0.035, safeDur * 0.28)
    );
    const safeVol = Math.max(0.001, volume || 0.095);
    const dest = isPlayback ? getPlaybackBus(ctx) : getMasterOut(ctx);

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const g2 = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);
    osc2.frequency.setValueAtTime(freq * 2, now);
    g2.gain.setValueAtTime(0.32, now);

    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(720, now);

    const attackDur = Math.max(0.001, Math.min(0.016, safeDur * 0.22));
    const attackEnd = now + attackDur;
    const settleDur = Math.max(attackDur + 0.001, Math.min(0.24, safeDur * 0.35));
    const settleEnd = now + Math.min(settleDur, Math.max(attackDur + 0.001, safeDur * 0.70));
    const sustainEnd = now + Math.max((settleEnd - now) + 0.001, safeDur * 0.93);
    const sustainLevel = Math.max(safeVol * 0.25, safeVol * 0.64 * Math.pow(0.82, safeDur));
    const releaseEnd = Math.max(sustainEnd + 0.001, now + safeDur + safeRelease);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(safeVol, attackEnd);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0003, safeVol * 0.64), settleEnd);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, sustainLevel), sustainEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);

    osc1.connect(lp);
    osc2.connect(g2);
    g2.connect(lp);
    lp.connect(env);
    env.connect(dest);

    if (isPlayback) {
      activeOscillators.add(osc1);
      activeOscillators.add(osc2);
    }
    osc1.onended = () => {
      if (isPlayback) {
        activeOscillators.delete(osc1);
        activeOscillators.delete(osc2);
      }
      try { osc1.disconnect(); osc2.disconnect(); g2.disconnect(); lp.disconnect(); env.disconnect(); } catch (e) {}
    };

    const stopAt = releaseEnd + 0.006;
    osc1.start(now);
    osc2.start(now);
    osc1.stop(stopAt);
    osc2.stop(stopAt);
  }

  function cancelAllPlaybackOscillators() {
    const ctx = audioCtx;
    const oldGain = playbackGain;
    playbackGain = null;
    const oldOscs = [...activeOscillators];
    activeOscillators.clear();

    if (ctx && oldGain) {
      const now = ctx.currentTime;
      try {
        oldGain.gain.cancelScheduledValues(now);
        oldGain.gain.setValueAtTime(Math.max(0.0001, oldGain.gain.value), now);
        oldGain.gain.linearRampToValueAtTime(0.0001, now + 0.015);
      } catch (e) {}
    }

    const stopAt = ctx ? ctx.currentTime + 0.02 : 0;
    const disconnectAll = () => {
      oldOscs.forEach((osc) => {
        try { osc.disconnect(); } catch (e) {}
      });
      if (oldGain) {
        try { oldGain.disconnect(); } catch (e) {}
      }
    };

    oldOscs.forEach((osc) => {
      const prevEnded = osc.onended;
      osc.onended = () => {
        if (typeof prevEnded === 'function') {
          try { prevEnded(); } catch (e) {}
        }
        try { osc.disconnect(); } catch (e) {}
      };
      try {
        osc.stop(stopAt);
      } catch (e) {
        try { osc.disconnect(); } catch (err) {}
      }
    });

    if (oldGain || oldOscs.length > 0) {
      setTimeout(disconnectAll, 45);
    }
  }

  function scheduleClick(ctx, when, isAccent, isPlayback) {
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isAccent ? 1080 : 740, when);
    gain.gain.setValueAtTime(isAccent ? 0.14 : 0.08, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.045);
    osc.connect(gain);
    const dest = isPlayback ? getPlaybackBus(ctx) : getMasterOut(ctx);
    gain.connect(dest);
    if (isPlayback) {
      activeOscillators.add(osc);
    }
    osc.onended = () => {
      if (isPlayback) activeOscillators.delete(osc);
      try { osc.disconnect(); gain.disconnect(); } catch (e) {}
    };
    osc.start(when);
    osc.stop(when + 0.055);
  }

  // =========================================================================
  // 3. STATE & LOCALSTORAGE PERSISTENCE
  // =========================================================================
  let masteredSet = new Set();
  function loadMastered() {
    try {
      const v2 = localStorage.getItem(STORAGE_KEY_MASTERED);
      const raw = v2 || localStorage.getItem(LEGACY_MASTERED_KEY) || '[]';
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) masteredSet = new Set(arr);
    } catch (e) {}
  }
  function saveMastered() {
    try {
      localStorage.setItem(STORAGE_KEY_MASTERED, JSON.stringify([...masteredSet]));
    } catch (e) {}
  }

  let favoriteSet = new Set();
  function loadFavorites() {
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_KEY_FAVORITES) || '[]');
      if (Array.isArray(arr)) favoriteSet = new Set(arr);
    } catch (e) {}
  }
  function saveFavorites() {
    try {
      localStorage.setItem(STORAGE_KEY_FAVORITES, JSON.stringify([...favoriteSet]));
    } catch (e) {}
  }

  function getActiveMasteredCount() {
    let count = 0;
    masteredSet.forEach((id) => {
      if (VALID_SONG_IDS.has(id)) count++;
    });
    return count;
  }

  function getActiveFavoriteCount() {
    let count = 0;
    favoriteSet.forEach((id) => {
      if (VALID_SONG_IDS.has(id)) count++;
    });
    return count;
  }

  const defaultPrefs = {
    songId: SONGS[0] ? SONGS[0].id : '',
    speed: '0.75',
    displayMode: 'both',
    size: 'size-large',
    showFingerings: true,
    showAccompaniment: true,
    theme: 'paper',
    toolbarCollapsed: false,
    tipCollapsed: false
  };
  let prefs = Object.assign({}, defaultPrefs);

  let hasSavedToolbarPref = false;
  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY_PREFS) || '{}');
      if (saved && typeof saved === 'object') {
        hasSavedToolbarPref = Object.prototype.hasOwnProperty.call(saved, 'toolbarCollapsed');
        prefs = Object.assign({}, defaultPrefs, saved);
        delete prefs.singMode;
      }
    } catch (e) {}
  }
  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY_PREFS, JSON.stringify(prefs));
    } catch (e) {}
  }

  loadMastered();
  loadFavorites();
  loadPrefs();

  let currentSongIdx = Math.max(0, SONGS.findIndex((s) => s.id === prefs.songId));
  let currentStageFilter = 'all';
  let currentCategoryFilter = 'all';
  let currentProgressFilter = 'all';
  let currentSearch = '';
  let playbackTimers = [];
  let playbackSessionId = 0;
  let isPlaying = false;
  let currentPlayingMeasureIdx = 0;
  let loopEnabled = false;
  let metronomeEnabled = false;
  let standaloneMetronomeTimer = null;
  let nextMetronomeTime = 0;
  let standaloneMetronomeBeat = 0;
  let keyFlashTimeout = null;
  let noteFlashTimeout = null;
  let wakeLockSentinel = null;
  let wakeLockEnabled = false;
  let waitingSW = null;

  // Map pitchId -> DOM element for O(1) lookup without CSS.escape
  const keyElMap = new Map();

  // =========================================================================
  // 5. TOAST HELPER
  // =========================================================================
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
    }, 2600);
  }

  // =========================================================================
  // 6. HIGH-PRECISION LOOKAHEAD METRONOME
  // =========================================================================
  function getCurrentSpeed() {
    const sel = document.getElementById('speedSelect');
    return (sel && parseFloat(sel.value)) || parseFloat(prefs.speed) || 0.75;
  }

  function getBeatsPerBar(song) {
    return parseInt((song.timeSig || '4/4').split('/')[0], 10) || 4;
  }

  function stopStandaloneMetronome() {
    if (standaloneMetronomeTimer) {
      clearInterval(standaloneMetronomeTimer);
      standaloneMetronomeTimer = null;
    }
  }

  async function startStandaloneMetronome() {
    stopStandaloneMetronome();
    if (!metronomeEnabled || isPlaying) return;
    const ctx = await ensureAudioReady();
    if (!ctx) return;

    const song = SONGS[currentSongIdx];
    const beatsPerBar = getBeatsPerBar(song);
    const beatSec = (60 / song.bpm) / getCurrentSpeed();

    nextMetronomeTime = ctx.currentTime + 0.05;
    standaloneMetronomeBeat = 0;

    const lookaheadSec = 0.12;
    const schedule = () => {
      if (!metronomeEnabled || isPlaying) return;
      while (nextMetronomeTime < ctx.currentTime + lookaheadSec) {
        scheduleClick(ctx, nextMetronomeTime, standaloneMetronomeBeat % beatsPerBar === 0, false);
        nextMetronomeTime += beatSec;
        standaloneMetronomeBeat++;
      }
    };

    schedule();
    standaloneMetronomeTimer = setInterval(schedule, 25);
  }

  function updateMetronomeButton() {
    const btn = document.getElementById('metronomeBtn');
    btn.textContent = metronomeEnabled ? '⏱️ 节拍器：开' : '⏱️ 节拍器：关';
    btn.classList.toggle('toggle-on', metronomeEnabled);
  }

  async function toggleMetronome() {
    metronomeEnabled = !metronomeEnabled;
    updateMetronomeButton();
    if (metronomeEnabled) {
      if (isPlaying) {
        // Restart playback cleanly so clicks lock to the exact beat grid
        playFromMeasure(currentPlayingMeasureIdx);
      } else {
        await startStandaloneMetronome();
      }
    } else {
      stopStandaloneMetronome();
      if (isPlaying) {
        // Restart playback without scheduled clicks
        playFromMeasure(currentPlayingMeasureIdx);
      }
    }
  }

  // =========================================================================
  // 7. KEYBOARD RENDERING & POINTER INTERACTION (ZERO TOUCH DELAY)
  // =========================================================================
  function renderKeyboard() {
    const container = document.getElementById('pianoKeyboard');
    container.innerHTML = '';
    keyElMap.clear();

    KEYBOARD_KEYS.forEach((k, idx) => {
      const keyEl = document.createElement('div');
      keyEl.className = 'white-key' + (k.isMiddleC ? ' middle-c' : '');
      keyEl.dataset.keyId = k.id;
      keyEl.setAttribute('role', 'button');
      keyEl.setAttribute('aria-label', (k.oct === -1 ? '低音' : k.oct === 1 ? '高音' : '中音') + k.label + k.sol);
      keyEl.innerHTML =
        (k.isMiddleC ? '<span class="key-tag">中央C</span>' : '') +
        '<span class="key-dot">' + (k.oct === 1 ? '·' : '') + '</span>' +
        '<span class="key-digit">' + k.label + '</span>' +
        '<span class="key-dot">' + (k.oct === -1 ? '·' : '') + '</span>' +
        '<span class="key-sub">' + k.sol + '</span>';

      keyEl.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudioReady().then(() => {
          playTone(PITCH_FREQ[k.id], 0.62, 0.29, null, false);
        });
        highlightKeyAndFinger(k.id, null, k.sol);
      });

      if (k.blackAfter && idx < KEYBOARD_KEYS.length - 1) {
        const black = document.createElement('div');
        black.className = 'black-key';
        keyEl.appendChild(black);
      }

      keyElMap.set(k.id, keyEl);
      container.appendChild(keyEl);
    });
  }

  function clearKeyAndFingerHighlights() {
    keyElMap.forEach((el) => el.classList.remove('key-active'));
    document.querySelectorAll('.finger-pill.finger-active').forEach((el) => el.classList.remove('finger-active'));
  }

  function highlightKeyAndFinger(pitchId, fingerNum, solfegeText) {
    clearKeyAndFingerHighlights();

    if (pitchId && pitchId !== '-' && pitchId !== '0') {
      const keyEl = keyElMap.get(pitchId);
      if (keyEl) keyEl.classList.add('key-active');
    }
    if (fingerNum) {
      const fEl = document.querySelector('.finger-pill[data-finger="' + fingerNum + '"]');
      if (fEl) fEl.classList.add('finger-active');
    }

    const hint = document.getElementById('liveNoteHint');
    if (pitchId === '0') {
      hint.textContent = '休止符（空音静默停顿）';
    } else if (pitchId && pitchId !== '-') {
      const base = pitchId.replace(/[,']/g, '');
      const octText = pitchId.includes(',') ? '低音' : (pitchId.includes("'") ? '高音' : '中音');
      const sol = solfegeText || SOLFEGE_MAP[base] || '';
      const fText = fingerNum ? '用 ' + FINGER_NAMES[fingerNum] : '自由试弹';
      hint.textContent = fText + ' → 弹 ' + octText + ' ' + base + '（' + sol + '）';
    }

    clearTimeout(keyFlashTimeout);
    if (!isPlaying) {
      keyFlashTimeout = setTimeout(() => {
        keyElMap.forEach((el) => el.classList.remove('key-active'));
      }, 420);
    }
  }

  // =========================================================================
  // 8. STAGE FILTER PILLS & SIDEBAR RENDERING
  // =========================================================================
  function renderStageFilters() {
    const container = document.getElementById('stageFilters');
    const c1 = SONGS.filter((s) => s.stageNum === '1').length;
    const c2 = SONGS.filter((s) => s.stageNum === '2').length;
    const c3 = SONGS.filter((s) => s.stageNum === '3').length;
    const c4 = SONGS.filter((s) => s.stageNum === '4').length;
    const defs = [
      { id: 'all', label: '全部 (' + SONGS.length + ')' },
      { id: '1', label: '一阶 (' + c1 + ')' },
      { id: '2', label: '二阶 (' + c2 + ')' },
      { id: '3', label: '三阶 (' + c3 + ')' },
      { id: '4', label: '四阶 (' + c4 + ')' }
    ];
    container.innerHTML = '';
    defs.forEach((d) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.stage = d.id;
      btn.className = 'pill-btn stage-btn' + (currentStageFilter === d.id ? ' active' : '');
      btn.textContent = d.label;
      container.appendChild(btn);
    });
  }

  function renderCategoryFilters() {
    const container = document.getElementById('categoryFilters');
    if (!container) return;
    const defs = [
      { id: 'all', label: '全风格' },
      { id: 'kids', label: '儿歌' },
      { id: 'chinese', label: '中文' },
      { id: 'world', label: '民谣' },
      { id: 'classic', label: '古典' }
    ];
    container.innerHTML = '';
    defs.forEach((d) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.cat = d.id;
      btn.className = 'pill-btn cat-btn' + (currentCategoryFilter === d.id ? ' active' : '');
      btn.textContent = d.label;
      container.appendChild(btn);
    });
  }

  function updateFavoriteUI() {
    const song = SONGS[currentSongIdx];
    const isFav = song && favoriteSet.has(song.id);
    const favBtn = document.getElementById('favToggleBtn');
    if (favBtn) {
      favBtn.textContent = isFav ? '⭐ 正在练中' : '☆ 正在练';
      favBtn.classList.toggle('favorited', Boolean(isFav));
    }
    if (song) {
      const favEl = document.querySelector('.song-item[data-song-id="' + song.id + '"] .song-item-fav');
      if (favEl) {
        favEl.textContent = isFav ? '⭐' : '';
        favEl.title = isFav ? '正在练' : '';
      }
    }
    if (currentProgressFilter === 'fav') {
      renderSidebar();
    }
  }

  function updateMasteredUI() {
    const song = SONGS[currentSongIdx];
    const isMastered = song && masteredSet.has(song.id);
    const statusBtn = document.getElementById('statusToggleBtn');
    statusBtn.textContent = isMastered ? '✅ 已掌握' : '☆ 标记已掌握';
    statusBtn.classList.toggle('mastered', Boolean(isMastered));

    document.getElementById('masteredCount').textContent = '已掌握：' + getActiveMasteredCount() + ' / ' + SONGS.length + ' 首';
    // Update badge in sidebar without stopping playback or re-rendering score
    if (song) {
      const itemEl = document.querySelector('.song-item[data-song-id="' + song.id + '"] .song-item-status');
      if (itemEl) {
        itemEl.textContent = isMastered ? '✅' : '○';
        itemEl.title = isMastered ? '已掌握' : '练习中';
      }
    }
    if (currentProgressFilter !== 'all' && currentProgressFilter !== 'fav') {
      renderSidebar();
    }
  }

  function renderSidebar() {
    const list = document.getElementById('songList');
    list.innerHTML = '';
    const q = currentSearch.trim().toLowerCase();

    const filtered = SONGS.filter((s, idx) => {
      if (currentStageFilter !== 'all' && s.stageNum !== currentStageFilter) return false;
      if (currentCategoryFilter !== 'all' && s.category !== currentCategoryFilter) return false;
      const done = masteredSet.has(s.id);
      const fav = favoriteSet.has(s.id);
      if (currentProgressFilter === 'fav' && !fav) return false;
      if (currentProgressFilter === 'todo' && done) return false;
      if (currentProgressFilter === 'done' && !done) return false;
      if (!q) return true;
      return SEARCH_INDEX[idx].includes(q);
    });

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'song-empty';
      empty.textContent = currentProgressFilter === 'fav'
        ? '还没有加入「⭐ 正在练」的曲子，点曲名右侧的「☆ 正在练」添加吧'
        : '没有找到匹配的曲子';
      list.appendChild(empty);
    } else {
      filtered.forEach((song) => {
        const idx = SONGS.findIndex((x) => x.id === song.id);
        const isCurrent = idx === currentSongIdx;
        const isMastered = masteredSet.has(song.id);
        const isFav = favoriteSet.has(song.id);
        const catText = CATEGORY_LABELS[song.category] || '';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.songId = song.id;
        btn.className = 'song-item' + (isCurrent ? ' active' : '');
        btn.innerHTML =
          '<div class="song-item-main">' +
            '<div class="song-item-title-row">' +
              '<span class="song-item-num">' + song.num + '</span>' +
              '<span class="song-item-title">' + escapeHTML(song.title) + '</span>' +
            '</div>' +
            '<div class="song-item-meta">' + (catText ? catText + ' · ' : '') + song.timeSig + ' · ' + song.stars + '</div>' +
          '</div>' +
          '<span class="song-item-badges">' +
            '<span class="song-item-fav" title="' + (isFav ? '正在练' : '') + '">' + (isFav ? '⭐' : '') + '</span>' +
            '<span class="song-item-status" title="' + (isMastered ? '已掌握' : '练习中') + '">' + (isMastered ? '✅' : '○') + '</span>' +
          '</span>';

        btn.addEventListener('click', () => {
          selectSong(idx);
          if (window.innerWidth < 768) {
            setSidebarCollapsed(true);
          }
        });
        list.appendChild(btn);
      });
    }

    document.getElementById('masteredCount').textContent = '已掌握：' + getActiveMasteredCount() + ' / ' + SONGS.length + ' 首';
  }

  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // =========================================================================
  // 9. SCORE RENDERING
  // =========================================================================
  function renderCurrentSong() {
    stopPlayback();
    const song = SONGS[currentSongIdx];
    if (!song) return;

    prefs.songId = song.id;
    savePrefs();

    document.getElementById('songNumBadge').textContent = song.num;
    document.getElementById('songTitle').textContent = song.title;
    document.getElementById('songStageBadge').textContent = song.stage;
    const catBadge = document.getElementById('songCatBadge');
    if (catBadge) catBadge.textContent = CATEGORY_LABELS[song.category] || '';
    document.getElementById('songSubtitle').textContent = song.subtitle;
    document.getElementById('songMeta').textContent = (song.keyMode || '1=C') + ' · ' + song.timeSig + ' · ♩=' + song.bpm;
    document.getElementById('songStars').textContent = '难度 ' + song.stars;
    document.getElementById('songTip').textContent = song.tip;

    const sourceEl = document.getElementById('songSource');
    if (sourceEl) {
      const rawSource = song.source ? String(song.source).trim() : '';
      if (rawSource) {
        sourceEl.textContent = /^(谱面)?出处[：:]/.test(rawSource)
          ? rawSource
          : '谱面出处：' + rawSource;
        sourceEl.hidden = false;
      } else {
        sourceEl.textContent = '';
        sourceEl.hidden = true;
      }
    }

    const container = document.getElementById('measuresContainer');
    container.innerHTML = '';

    const hasPickup = song.measures[0] && song.measures[0].chord === '弱起';
    const rows = [];
    let cursor = 0;
    if (hasPickup) {
      rows.push(song.measures.slice(0, 5));
      cursor = 5;
    }
    while (cursor < song.measures.length) {
      rows.push(song.measures.slice(cursor, cursor + 4));
      cursor += 4;
    }

    let globalMeasureIdx = 0;
    rows.forEach((row) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'measure-row';

      row.forEach((m) => {
        const mIdx = globalMeasureIdx++;
        const isPickup = m.chord === '弱起';
        const mEl = document.createElement('div');
        mEl.className = 'jianpu-measure' + (m.doubleBar ? ' double-bar' : '') + (isPickup ? ' pickup-measure' : '');
        mEl.dataset.measureIdx = String(mIdx);

        const chordBtn = document.createElement('button');
        chordBtn.type = 'button';
        chordBtn.className = 'chord-btn';
        chordBtn.title = '点击从这一小节开始跟弹';
        chordBtn.textContent = m.chord || '';
        chordBtn.addEventListener('click', () => playFromMeasure(mIdx));
        mEl.appendChild(chordBtn);

        const notesRow = document.createElement('div');
        notesRow.className = 'notes-row';

        m.notes.forEach((n, nIdx) => {
          const isSustain = n.p === '-';
          const isRest = n.p === '0';
          const isTied = Boolean(n.tied);
          const isLow = n.p.includes(',');
          const isHigh = n.p.includes("'");
          const baseDigit = n.p.replace(/[,']/g, '');
          const isSixteenth = n.d === 0.25;
          const isEighthOrDottedEighth = n.d === 0.5 || n.d === 0.75;
          const hasDot = n.d === 0.75 || n.d === 1.5;
          const underlineClass = isSixteenth
            ? ' jianpu-double-underline'
            : (isEighthOrDottedEighth ? ' jianpu-underline' : '');
          const realSolfege = SOLFEGE_MAP[baseDigit] || '';
          const solfege = isTied ? '—' : realSolfege;
          const octText = isLow ? '低音' : (isHigh ? '高音' : '中音');

          const noteEl = document.createElement('span');
          noteEl.className = 'jianpu-note' + (isSustain ? ' is-sustain' : '') + (isRest ? ' is-rest' : '') + (isTied ? ' is-tied' : '');
          noteEl.dataset.measureIdx = String(mIdx);
          noteEl.dataset.noteIdx = String(nIdx);
          noteEl.innerHTML =
            '<span class="jianpu-fingering">' + (n.f || '') + '</span>' +
            '<span class="jianpu-pitch-wrap">' +
              (isTied ? '<span class="jianpu-tie-arc" aria-hidden="true"></span>' : '') +
              '<span class="dot-row">' + (isHigh ? '·' : '') + '</span>' +
              '<span class="jianpu-digit' + underlineClass + '">' + baseDigit + (hasDot ? '.' : '') + '</span>' +
              '<span class="dot-row">' + (isLow ? '·' : '') + '</span>' +
            '</span>' +
            '<span class="jianpu-solfege">' + solfege + '</span>' +
            '<span class="jianpu-lyric">' + (n.l ? escapeHTML(n.l) : '&nbsp;') + '</span>';

          if (isTied && PITCH_FREQ[n.p]) {
            noteEl.addEventListener('click', () => {
              clearKeyAndFingerHighlights();
              const keyEl = keyElMap.get(n.p);
              if (keyEl) keyEl.classList.add('key-active');
              const hint = document.getElementById('liveNoteHint');
              if (hint) {
                const tieKind = nIdx === 0 ? '跨小节延音' : '同音延音';
                hint.textContent = tieKind + ' → 保持 ' + octText + ' ' + baseDigit + '（' + realSolfege + '）按住，无需重复弹';
              }
              document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
              noteEl.classList.add('active-note');
              clearTimeout(keyFlashTimeout);
              if (!isPlaying) {
                keyFlashTimeout = setTimeout(() => {
                  keyElMap.forEach((el) => el.classList.remove('key-active'));
                }, 420);
              }
              clearTimeout(noteFlashTimeout);
              noteFlashTimeout = setTimeout(() => {
                if (!isPlaying) noteEl.classList.remove('active-note');
              }, 450);
            });
          } else if (!isSustain && !isRest && PITCH_FREQ[n.p]) {
            noteEl.addEventListener('click', () => {
              ensureAudioReady().then(() => {
                playTone(PITCH_FREQ[n.p], 0.62, 0.29, null, false);
              });
              highlightKeyAndFinger(n.p, n.f || null, realSolfege);
              document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
              noteEl.classList.add('active-note');
              clearTimeout(noteFlashTimeout);
              noteFlashTimeout = setTimeout(() => {
                if (!isPlaying) noteEl.classList.remove('active-note');
              }, 450);
            });
          } else if (isSustain) {
            noteEl.addEventListener('click', () => {
              document.getElementById('liveNoteHint').textContent = '延长音（保持前一个音按住，不重复弹）';
            });
          } else if (isRest) {
            noteEl.addEventListener('click', () => {
              highlightKeyAndFinger('0', null, '空');
            });
          }

          notesRow.appendChild(noteEl);
        });

        mEl.appendChild(notesRow);
        rowEl.appendChild(mEl);
      });

      container.appendChild(rowEl);
    });

    document.getElementById('prevSongBtn').disabled = currentSongIdx === 0;
    document.getElementById('nextSongBtn').disabled = currentSongIdx === SONGS.length - 1;
    const fsPrev = document.getElementById('fsPrevBtn');
    const fsNext = document.getElementById('fsNextBtn');
    if (fsPrev) fsPrev.disabled = currentSongIdx === 0;
    if (fsNext) fsNext.disabled = currentSongIdx === SONGS.length - 1;
    currentPlayingMeasureIdx = 0;
    document.getElementById('liveNoteHint').textContent = '点任意音符或按播放查看';

    renderSidebar();
    updateFavoriteUI();
    updateMasteredUI();
    document.getElementById('scoreWrapper').scrollTop = 0;

    if (metronomeEnabled) {
      startStandaloneMetronome();
    }
  }

  function selectSong(idx) {
    if (idx < 0 || idx >= SONGS.length) return;
    currentSongIdx = idx;
    renderCurrentSong();
  }

  // =========================================================================
  // 9. PLAYBACK ENGINE (PURE PIANO, CROSS-BAR TIES, REST-GATED BASS, LOOP)
  // =========================================================================
  function updatePlayButtons(playing) {
    const mainBtn = document.getElementById('playPauseBtn');
    const miniBtn = document.getElementById('miniPlayBtn');
    const fsBtn = document.getElementById('fsPlayBtn');
    if (mainBtn) mainBtn.textContent = playing ? '⏹ 停止播放' : '▶ 播放跟弹';
    if (miniBtn) miniBtn.textContent = playing ? '⏹ 停止' : '▶ 播放';
    if (fsBtn) fsBtn.textContent = playing ? '⏹ 停止' : '▶ 播放';
  }

  function clearPlaybackVisuals() {
    document.querySelectorAll('.playing-measure').forEach((el) => el.classList.remove('playing-measure'));
    document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
    clearKeyAndFingerHighlights();
  }

  function stopPlayback(keepMetronome) {
    playbackSessionId++;
    playbackTimers.forEach((t) => clearTimeout(t));
    playbackTimers = [];
    cancelAllPlaybackOscillators();
    isPlaying = false;

    clearPlaybackVisuals();
    updatePlayButtons(false);

    if (!keepMetronome && metronomeEnabled) {
      startStandaloneMetronome();
    }
  }

  function parseChordTokens(chordStr) {
    if (!chordStr || chordStr === '弱起') return [];
    return chordStr
      .split('→')
      .map((part) => part.replace(/\(.*?\)/g, '').trim())
      .filter((token) => Boolean(CHORD_BASS_FREQ[token]));
  }

  function computeMeasureBassEvents(m, mIdx, mStartBeat, mStartSec, mTotalBeats, beatSec) {
    const chordTokens = parseChordTokens(m.chord);
    if (chordTokens.length === 0) return [];

    const timeline = [];
    let cursorBeat = 0;
    for (let i = 0; i < m.notes.length; i++) {
      const n = m.notes[i];
      timeline.push({ start: cursorBeat, end: cursorBeat + n.d, isRest: n.p === '0' });
      cursorBeat += n.d;
    }

    const events = [];
    const collectSlot = (slotStart, slotEnd, chordToken, bassFreq) => {
      let segStart = null;
      let segEnd = null;
      const flushSegment = () => {
        if (segStart === null || segEnd - segStart <= 1e-6) {
          segStart = null;
          segEnd = null;
          return;
        }
        const durBeats = segEnd - segStart;
        const durSec = durBeats * beatSec;
        const { gateSec, releaseTail } = computeNoteGateAndRelease(durSec, 0.035);
        const startSec = mStartSec + segStart * beatSec;
        events.push({
          measureIdx: mIdx,
          chord: chordToken,
          freq: bassFreq,
          startBeat: mStartBeat + segStart,
          endBeat: mStartBeat + segEnd,
          durBeats,
          startSec,
          durSec,
          gateSec,
          releaseTail,
          releaseEndSec: startSec + gateSec + releaseTail
        });
        segStart = null;
        segEnd = null;
      };

      for (let i = 0; i < timeline.length; i++) {
        const seg = timeline[i];
        if (seg.end <= slotStart + 1e-6 || seg.start >= slotEnd - 1e-6) continue;
        if (seg.isRest) {
          flushSegment();
          continue;
        }
        const ovStart = Math.max(slotStart, seg.start);
        const ovEnd = Math.min(slotEnd, seg.end);
        if (ovEnd - ovStart <= 1e-6) continue;
        if (segStart === null) {
          segStart = ovStart;
          segEnd = ovEnd;
        } else if (Math.abs(ovStart - segEnd) <= 1e-6) {
          segEnd = ovEnd;
        } else {
          flushSegment();
          segStart = ovStart;
          segEnd = ovEnd;
        }
      }
      flushSegment();
    };

    if (chordTokens.length === 1) {
      collectSlot(0, mTotalBeats, chordTokens[0], CHORD_BASS_FREQ[chordTokens[0]]);
    } else {
      const splitBeats = (typeof m.chordSplit === 'number' && m.chordSplit > 0 && m.chordSplit < mTotalBeats)
        ? m.chordSplit
        : (Math.abs(mTotalBeats - 3) < 1e-6 ? 2 : mTotalBeats / 2);
      collectSlot(0, splitBeats, chordTokens[0], CHORD_BASS_FREQ[chordTokens[0]]);
      collectSlot(splitBeats, mTotalBeats, chordTokens[1], CHORD_BASS_FREQ[chordTokens[1]]);
    }

    return events;
  }

  // Deterministic, side-effect-free playback timeline shared by live audio scheduler & tests
  function computePlaybackTimeline(songIdx, startMeasureIdx, speedOverride) {
    const idx = songIdx !== undefined && songIdx !== null ? songIdx : currentSongIdx;
    const song = SONGS[idx];
    if (!song) return null;

    const startIdx = Math.max(0, startMeasureIdx || 0);
    const speed = typeof speedOverride === 'number' && speedOverride > 0
      ? speedOverride
      : getCurrentSpeed();
    const beatSec = (60 / song.bpm) / speed;
    const leadInSec = 0.08;

    let offsetSec = leadInSec;
    let beatCursor = 0;
    let heldPitch = null;
    let heldFinger = null;
    let heldSolfege = '';

    const melodyEvents = [];
    const bassEvents = [];
    const restEvents = [];
    const metronomeEvents = [];
    const visualEvents = [];
    const measureTimings = [];

    for (let mIdx = startIdx; mIdx < song.measures.length; mIdx++) {
      const m = song.measures[mIdx];
      const mStartBeat = beatCursor;
      const mStartSec = offsetSec;
      const mTotalBeats = m.notes.reduce((sum, n) => sum + n.d, 0);
      const isPickup = m.chord === '弱起';

      measureTimings.push({
        measureIdx: mIdx,
        startBeat: mStartBeat,
        endBeat: mStartBeat + mTotalBeats,
        totalBeats: mTotalBeats,
        startSec: mStartSec,
        durSec: mTotalBeats * beatSec,
        isPickup
      });

      // Fractional pickup metronome alignment (never emits off-grid clicks before Bar 1 beat 1)
      const roundedBeats = Math.round(mTotalBeats * 10000) / 10000;
      const firstBeatOffset = isPickup ? (roundedBeats - Math.floor(roundedBeats + 1e-6)) : 0;
      for (let b = firstBeatOffset; b < mTotalBeats - 1e-6; b += 1) {
        const isAccent = !isPickup && Math.abs(b) < 1e-6;
        metronomeEvents.push({
          measureIdx: mIdx,
          beatInMeasure: b,
          startBeat: mStartBeat + b,
          startSec: mStartSec + b * beatSec,
          isAccent,
          isPickup
        });
      }

      // Multi-segment rest-gated left-hand bass with beat-aligned 3/4 two-chord split
      const mBass = computeMeasureBassEvents(m, mIdx, mStartBeat, mStartSec, mTotalBeats, beatSec);
      for (let i = 0; i < mBass.length; i++) {
        bassEvents.push(mBass[i]);
      }

      // Melody & rest scheduling
      for (let nIdx = 0; nIdx < m.notes.length; nIdx++) {
        const n = m.notes[nIdx];
        const noteStartBeat = beatCursor;
        const noteStartSec = offsetSec;

        if (n.p === '0') {
          heldPitch = null;
          heldFinger = null;
          heldSolfege = '';
          restEvents.push({
            measureIdx: mIdx,
            noteIdx: nIdx,
            startBeat: noteStartBeat,
            endBeat: noteStartBeat + n.d,
            durBeats: n.d,
            startSec: noteStartSec,
            durSec: n.d * beatSec
          });
          visualEvents.push({
            type: 'rest',
            measureIdx: mIdx,
            noteIdx: nIdx,
            startBeat: noteStartBeat,
            startSec: noteStartSec,
            pitch: '0',
            finger: null,
            solfege: '空'
          });
          beatCursor += n.d;
          offsetSec += n.d * beatSec;
          continue;
        }

        // '-' always continues; tied: true continues ONLY if heldPitch === n.p (never silent on tie-bar start)
        const isContinuationHold = n.p === '-' || (n.tied === true && heldPitch === n.p);
        if (isContinuationHold) {
          visualEvents.push({
            type: 'hold',
            measureIdx: mIdx,
            noteIdx: nIdx,
            startBeat: noteStartBeat,
            startSec: noteStartSec,
            pitch: heldPitch,
            finger: heldFinger,
            solfege: heldSolfege,
            isTied: n.tied === true
          });
          beatCursor += n.d;
          offsetSec += n.d * beatSec;
          continue;
        }

        // Sum intra-bar '-' & intra-bar tied: true matching n.p, then cross-bar ties if reaching bar end
        const isTiedStart = n.tied === true;
        let totalNoteBeats = n.d;
        let look = nIdx + 1;
        while (
          look < m.notes.length &&
          (m.notes[look].p === '-' || (m.notes[look].tied === true && m.notes[look].p === n.p))
        ) {
          totalNoteBeats += m.notes[look].d;
          look++;
        }
        if (look === m.notes.length) {
          let nextM = mIdx + 1;
          while (nextM < song.measures.length) {
            const nextNotes = song.measures[nextM].notes;
            if (nextNotes[0] && nextNotes[0].tied === true && nextNotes[0].p === n.p) {
              totalNoteBeats += nextNotes[0].d;
              let k = 1;
              while (
                k < nextNotes.length &&
                (nextNotes[k].p === '-' || (nextNotes[k].tied === true && nextNotes[k].p === n.p))
              ) {
                totalNoteBeats += nextNotes[k].d;
                k++;
              }
              if (k === nextNotes.length) nextM++;
              else break;
            } else {
              break;
            }
          }
        }

        const noteDurSec = totalNoteBeats * beatSec;
        const { gateSec, releaseTail } = computeNoteGateAndRelease(noteDurSec, 0.032);
        const freq = PITCH_FREQ[n.p] || null;
        const baseDigit = n.p.replace(/[,']/g, '');
        const solfege = SOLFEGE_MAP[baseDigit] || '';

        if (freq) {
          melodyEvents.push({
            measureIdx: mIdx,
            noteIdx: nIdx,
            pitch: n.p,
            freq,
            finger: n.f || null,
            solfege,
            isTiedStart,
            startBeat: noteStartBeat,
            endBeat: noteStartBeat + totalNoteBeats,
            durBeats: totalNoteBeats,
            startSec: noteStartSec,
            durSec: noteDurSec,
            gateSec,
            releaseTail,
            releaseEndSec: noteStartSec + gateSec + releaseTail
          });
        }

        heldPitch = n.p;
        heldFinger = n.f || null;
        heldSolfege = solfege;

        visualEvents.push({
          type: 'note',
          measureIdx: mIdx,
          noteIdx: nIdx,
          startBeat: noteStartBeat,
          startSec: noteStartSec,
          pitch: n.p,
          finger: n.f || null,
          solfege,
          isTiedStart
        });

        beatCursor += n.d;
        offsetSec += n.d * beatSec;
      }
    }

    return {
      songId: song.id,
      songIdx: idx,
      startMeasureIdx: startIdx,
      bpm: song.bpm,
      speed,
      beatSec,
      leadInSec,
      totalBeats: beatCursor,
      totalSec: beatCursor * beatSec,
      endSec: offsetSec,
      melodyEvents,
      bassEvents,
      restEvents,
      metronomeEvents,
      visualEvents,
      measureTimings
    };
  }

  function showHeldNoteVisual(mIdx, nIdx, pitchId, fingerNum, solfegeText) {
    document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
    const noteEl = document.querySelector('.jianpu-note[data-measure-idx="' + mIdx + '"][data-note-idx="' + nIdx + '"]');
    if (noteEl) noteEl.classList.add('active-note');

    clearKeyAndFingerHighlights();
    const hint = document.getElementById('liveNoteHint');
    if (pitchId && pitchId !== '-' && pitchId !== '0') {
      const keyEl = keyElMap.get(pitchId);
      if (keyEl) keyEl.classList.add('key-active');
      if (fingerNum) {
        const fEl = document.querySelector('.finger-pill[data-finger="' + fingerNum + '"]');
        if (fEl) fEl.classList.add('finger-active');
      }
      const base = pitchId.replace(/[,']/g, '');
      const octText = pitchId.includes(',') ? '低音' : (pitchId.includes("'") ? '高音' : '中音');
      const sol = solfegeText || SOLFEGE_MAP[base] || '';
      hint.textContent = '延长音保持按住 → ' + octText + ' ' + base + '（' + sol + '）';
    } else {
      hint.textContent = '延长音保持按住';
    }
  }

  async function playFromMeasure(startMeasureIdx) {
    const startIdx = Math.max(0, startMeasureIdx || 0);
    stopStandaloneMetronome();
    stopPlayback(true);

    const mySession = ++playbackSessionId;
    const ctx = await ensureAudioReady();
    if (!ctx || mySession !== playbackSessionId) return;

    const speed = getCurrentSpeed();
    const timeline = computePlaybackTimeline(currentSongIdx, startIdx, speed);
    if (!timeline) return;

    // Fresh isolated playback GainNode per session for click-free stop/restart
    createPlaybackBus(ctx);

    const startAudioTime = ctx.currentTime;
    isPlaying = true;
    currentPlayingMeasureIdx = startIdx;
    updatePlayButtons(true);

    // Measure highlight timers
    timeline.measureTimings.forEach((mt) => {
      playbackTimers.push(setTimeout(() => {
        if (mySession !== playbackSessionId) return;
        currentPlayingMeasureIdx = mt.measureIdx;
        document.querySelectorAll('.playing-measure').forEach((el) => el.classList.remove('playing-measure'));
        const mEl = document.querySelector('.jianpu-measure[data-measure-idx="' + mt.measureIdx + '"]');
        if (mEl) {
          mEl.classList.add('playing-measure');
          mEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }, mt.startSec * 1000));
    });

    // Sample-accurate metronome clicks
    if (metronomeEnabled) {
      timeline.metronomeEvents.forEach((ev) => {
        scheduleClick(ctx, startAudioTime + ev.startSec, ev.isAccent, true);
      });
    }

    // Rest-gated warm left-hand bass accompaniment
    if (prefs.showAccompaniment) {
      timeline.bassEvents.forEach((ev) => {
        playChordBass(ev.freq, ev.gateSec, 0.095, startAudioTime + ev.startSec, true, ev.releaseTail);
      });
    }

    // Pure concert-pitch piano melody
    timeline.melodyEvents.forEach((ev) => {
      playTone(ev.freq, ev.gateSec, 0.29, startAudioTime + ev.startSec, true, ev.releaseTail);
    });

    // Synchronized DOM note & keyboard visual timers
    timeline.visualEvents.forEach((ev) => {
      if (ev.type === 'rest') {
        playbackTimers.push(setTimeout(() => {
          if (mySession !== playbackSessionId) return;
          document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
          const noteEl = document.querySelector('.jianpu-note[data-measure-idx="' + ev.measureIdx + '"][data-note-idx="' + ev.noteIdx + '"]');
          if (noteEl) noteEl.classList.add('active-note');
          highlightKeyAndFinger('0', null, '空');
        }, ev.startSec * 1000));
      } else if (ev.type === 'hold') {
        playbackTimers.push(setTimeout(() => {
          if (mySession !== playbackSessionId) return;
          showHeldNoteVisual(ev.measureIdx, ev.noteIdx, ev.pitch, ev.finger, ev.solfege);
        }, ev.startSec * 1000));
      } else {
        playbackTimers.push(setTimeout(() => {
          if (mySession !== playbackSessionId) return;
          document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
          const noteEl = document.querySelector('.jianpu-note[data-measure-idx="' + ev.measureIdx + '"][data-note-idx="' + ev.noteIdx + '"]');
          if (noteEl) noteEl.classList.add('active-note');
          highlightKeyAndFinger(ev.pitch, ev.finger, ev.solfege);
          if (ev.isTiedStart) {
            const hint = document.getElementById('liveNoteHint');
            if (hint) {
              const base = ev.pitch.replace(/[,']/g, '');
              const octText = ev.pitch.includes(',') ? '低音' : (ev.pitch.includes("'") ? '高音' : '中音');
              hint.textContent = '延音起播 → 弹 ' + octText + ' ' + base + '（' + ev.solfege + '）';
            }
          }
        }, ev.startSec * 1000));
      }
    });

    // End-of-song handler (seamless loop or clean stop)
    playbackTimers.push(setTimeout(() => {
      if (mySession !== playbackSessionId) return;
      if (loopEnabled) {
        playFromMeasure(0);
      } else {
        stopPlayback(false);
      }
    }, (timeline.endSec + 0.18) * 1000));
  }

  // =========================================================================
  // 11. SCREEN WAKE LOCK (Keep Xiaomi Pad screen awake while practicing)
  // =========================================================================
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) {
      showToast('当前浏览器不支持防息屏，可在平板设置中延长亮屏时间');
      wakeLockEnabled = false;
      updateWakeLockBtn();
      return;
    }
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        if (!wakeLockEnabled) updateWakeLockBtn();
      });
      showToast('已开启屏幕常亮');
    } catch (e) {
      wakeLockEnabled = false;
      showToast('防息屏开启失败，请确认处于 HTTPS 或点击重试');
    }
    updateWakeLockBtn();
  }

  async function releaseWakeLock() {
    wakeLockEnabled = false;
    if (wakeLockSentinel) {
      try { await wakeLockSentinel.release(); } catch (e) {}
      wakeLockSentinel = null;
    }
    updateWakeLockBtn();
    showToast('已关闭防息屏');
  }

  function updateWakeLockBtn() {
    const btn = document.getElementById('wakeLockBtn');
    btn.textContent = wakeLockEnabled ? '☀️ 常亮中' : '☀️ 防息屏';
    btn.classList.toggle('toggle-on', wakeLockEnabled);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wakeLockEnabled && !wakeLockSentinel) {
      requestWakeLock();
    }
  });

  // =========================================================================
  // 12. PWA SERVICE WORKER & SILENT UPDATE CHECK
  // =========================================================================
  function showUpdateBanner(message) {
    const banner = document.getElementById('updateBanner');
    const text = document.getElementById('updateBannerText');
    if (message) text.textContent = message;
    banner.classList.remove('hidden');
  }

  async function checkForUpdate(manual) {
    if (location.protocol !== 'http:' && location.protocol !== 'https:') {
      if (manual) showToast('当前为本地离线预览模式（v' + APP_VERSION + '）');
      return;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
    try {
      const resp = await fetch('./version.json?t=' + Date.now(), {
        cache: 'no-store',
        signal: controller ? controller.signal : undefined
      });
      if (timer) clearTimeout(timer);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      if (data && data.version && data.version !== APP_VERSION) {
        showUpdateBanner('✨ 发现新版本 v' + data.version + '（共 ' + (data.songCount || '') + ' 首），点击刷新同步');
        if (window.__swReg) {
          try { window.__swReg.update(); } catch (e) {}
        }
      } else if (manual) {
        showToast('✅ 已是最新版本（v' + APP_VERSION + '）');
      }
    } catch (e) {
      if (timer) clearTimeout(timer);
      if (manual) {
        showToast('暂时无法连接服务器检查更新，当前仍可离线正常练琴');
      }
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return;

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        window.__swReg = reg;
        if (reg.waiting) {
          waitingSW = reg.waiting;
          showUpdateBanner('✨ 发现新版本，点击立即刷新同步');
        }
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              waitingSW = newWorker;
              showUpdateBanner('✨ 新版本已就绪，点击立即切换');
            }
          });
        });
      }).catch(() => {});

      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (window.__reloadingForUpdate) return;
        window.__reloadingForUpdate = true;
        location.reload();
      });

      // Quietly check version.json once on startup
      setTimeout(() => checkForUpdate(false), 1200);
    });
  }

  // =========================================================================
  // 13. APPLY PREFERENCES & WIRE EVENTS
  // =========================================================================
  function updateSidebarToggleUI() {
    const sidebar = document.getElementById('sidebar');
    const isExpanded = Boolean(sidebar) && !sidebar.classList.contains('collapsed') && !document.body.classList.contains('sheet-fullscreen');
    const label = isExpanded ? '☰ 目录 ▾' : '☰ 目录 ▸';
    const mainBtn = document.getElementById('toggleSidebarBtn');
    const miniBtn = document.getElementById('miniSidebarBtn');
    if (mainBtn) {
      mainBtn.textContent = label;
      mainBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      mainBtn.classList.toggle('toggle-on', isExpanded);
    }
    if (miniBtn) {
      miniBtn.textContent = label;
      miniBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      miniBtn.classList.toggle('toggle-on', isExpanded);
    }
  }

  function setSidebarCollapsed(collapsed) {
    const sidebar = document.getElementById('sidebar');
    if (sidebar) sidebar.classList.toggle('collapsed', Boolean(collapsed));
    updateSidebarToggleUI();
  }

  function setKeyboardCollapsed(collapsed) {
    const dock = document.getElementById('keyboardDock');
    const btn = document.getElementById('toggleKeyboardBtn');
    const isCol = Boolean(collapsed);
    if (dock) dock.classList.toggle('collapsed', isCol);
    if (btn) btn.textContent = isCol ? '▴ 展开琴键' : '▾ 收起琴键';
  }

  function setToolbarCollapsed(collapsed) {
    const on = Boolean(collapsed);
    document.body.classList.toggle('toolbar-collapsed', on);
    prefs.toolbarCollapsed = on;
    savePrefs();
  }

  function setTipCollapsed(collapsed) {
    const on = Boolean(collapsed);
    const tipBox = document.getElementById('tipBox');
    const tipHeaderBtn = document.getElementById('tipHeaderBtn');
    const tipToggleLabel = document.getElementById('tipToggleLabel');
    if (tipBox) tipBox.classList.toggle('tip-collapsed', on);
    if (tipHeaderBtn) tipHeaderBtn.setAttribute('aria-expanded', on ? 'false' : 'true');
    if (tipToggleLabel) tipToggleLabel.textContent = on ? '▾ 展开' : '▴ 收起';
    prefs.tipCollapsed = on;
    savePrefs();
  }

  function setSheetFullscreen(on) {
    const active = Boolean(on);
    document.body.classList.toggle('sheet-fullscreen', active);
    if (active) {
      if (window.innerWidth < 768) {
        const sidebar = document.getElementById('sidebar');
        if (sidebar) sidebar.classList.add('collapsed');
      }
    } else {
      document.body.classList.remove('fs-show-keyboard');
      const fsKbd = document.getElementById('fsKeyboardBtn');
      if (fsKbd) fsKbd.classList.remove('toggle-on');
    }
    const fBtn = document.getElementById('focusModeBtn');
    if (fBtn) {
      fBtn.textContent = active ? '⛶ 退出全屏' : '⛶ 谱面全屏';
      fBtn.classList.toggle('toggle-on', active);
      fBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const miniFs = document.getElementById('miniFullscreenBtn');
    if (miniFs) {
      miniFs.classList.toggle('toggle-on', active);
      miniFs.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    updateSidebarToggleUI();
  }

  function stepFontSize(delta) {
    const sizes = ['size-normal', 'size-large', 'size-xlarge'];
    const current = sizes.indexOf(prefs.size);
    const baseIdx = current >= 0 ? current : 1;
    const nextIdx = Math.max(0, Math.min(sizes.length - 1, baseIdx + delta));
    const nextSize = sizes[nextIdx];
    prefs.size = nextSize;
    savePrefs();
    document.getElementById('sizeSelect').value = nextSize;
    const wrap = document.getElementById('scoreWrapper');
    wrap.classList.remove('size-normal', 'size-large', 'size-xlarge');
    wrap.classList.add(nextSize);
  }

  function applyPrefsToUI() {
    document.body.setAttribute('data-theme', prefs.theme || 'paper');
    const themeBtn = document.getElementById('themeBtn');
    themeBtn.textContent = prefs.theme === 'dark' ? '☀️ 暖纸' : '🌙 深色';
    if (prefs.theme === 'dark' || prefs.theme === 'paper') {
      document.documentElement.setAttribute('data-theme', prefs.theme);
    }

    document.getElementById('speedSelect').value = prefs.speed;
    document.getElementById('displayModeSelect').value = prefs.displayMode;
    document.getElementById('sizeSelect').value = prefs.size;
    document.getElementById('toggleFingerings').checked = Boolean(prefs.showFingerings);
    document.getElementById('toggleAccompaniment').checked = Boolean(prefs.showAccompaniment);

    const wrap = document.getElementById('scoreWrapper');
    wrap.classList.remove('size-normal', 'size-large', 'size-xlarge');
    wrap.classList.add(prefs.size || 'size-large');
    wrap.classList.toggle('hide-solfege', prefs.displayMode === 'lyrics' || prefs.displayMode === 'none');
    wrap.classList.toggle('hide-lyrics', prefs.displayMode === 'solfege' || prefs.displayMode === 'none');
    wrap.classList.toggle('hide-fingerings', !prefs.showFingerings);
    wrap.classList.toggle('hide-chords', !prefs.showAccompaniment);

    // On narrow phones (< 768px), default to compact mini toolbar + collapsed keyboard + collapsed sidebar
    const isPhone = window.innerWidth < 768;
    const initialToolbarCollapsed = hasSavedToolbarPref ? Boolean(prefs.toolbarCollapsed) : isPhone;
    document.body.classList.toggle('toolbar-collapsed', initialToolbarCollapsed);
    setTipCollapsed(Boolean(prefs.tipCollapsed));

    document.getElementById('versionLabel').textContent = 'v' + APP_VERSION;

    if (isPhone) {
      setSidebarCollapsed(true);
      setKeyboardCollapsed(true);
    } else {
      setSidebarCollapsed(false);
      setKeyboardCollapsed(false);
    }
  }

  function wireEvents() {
    document.getElementById('playPauseBtn').addEventListener('click', () => {
      if (isPlaying) stopPlayback(false);
      else playFromMeasure(0);
    });
    document.getElementById('stopBtn').addEventListener('click', () => stopPlayback(false));

    document.getElementById('loopBtn').addEventListener('click', (e) => {
      loopEnabled = !loopEnabled;
      e.currentTarget.textContent = loopEnabled ? '🔁 循环：开' : '🔁 循环：关';
      e.currentTarget.classList.toggle('toggle-on', loopEnabled);
    });

    document.getElementById('metronomeBtn').addEventListener('click', toggleMetronome);

    document.getElementById('speedSelect').addEventListener('change', (e) => {
      prefs.speed = e.target.value;
      savePrefs();
      if (isPlaying) {
        playFromMeasure(currentPlayingMeasureIdx);
      } else if (metronomeEnabled) {
        startStandaloneMetronome();
      }
    });

    document.getElementById('displayModeSelect').addEventListener('change', (e) => {
      prefs.displayMode = e.target.value;
      savePrefs();
      const wrap = document.getElementById('scoreWrapper');
      wrap.classList.toggle('hide-solfege', prefs.displayMode === 'lyrics' || prefs.displayMode === 'none');
      wrap.classList.toggle('hide-lyrics', prefs.displayMode === 'solfege' || prefs.displayMode === 'none');
    });

    document.getElementById('sizeSelect').addEventListener('change', (e) => {
      prefs.size = e.target.value;
      savePrefs();
      const wrap = document.getElementById('scoreWrapper');
      wrap.classList.remove('size-normal', 'size-large', 'size-xlarge');
      wrap.classList.add(prefs.size);
    });

    document.getElementById('toggleFingerings').addEventListener('change', (e) => {
      prefs.showFingerings = e.target.checked;
      savePrefs();
      document.getElementById('scoreWrapper').classList.toggle('hide-fingerings', !prefs.showFingerings);
    });

    document.getElementById('toggleAccompaniment').addEventListener('change', (e) => {
      prefs.showAccompaniment = e.target.checked;
      savePrefs();
      document.getElementById('scoreWrapper').classList.toggle('hide-chords', !prefs.showAccompaniment);
      if (isPlaying) {
        playFromMeasure(currentPlayingMeasureIdx);
      }
    });

    document.getElementById('collapseToolbarBtn').addEventListener('click', () => setToolbarCollapsed(true));
    document.getElementById('expandToolbarBtn').addEventListener('click', () => setToolbarCollapsed(false));

    const sidebar = document.getElementById('sidebar');
    function toggleSidebarDrawer() {
      if (document.body.classList.contains('sheet-fullscreen')) {
        setSheetFullscreen(false);
        setSidebarCollapsed(false);
      } else {
        setSidebarCollapsed(!sidebar.classList.contains('collapsed'));
      }
    }
    document.getElementById('miniSidebarBtn').addEventListener('click', toggleSidebarDrawer);
    document.getElementById('miniPlayBtn').addEventListener('click', () => {
      if (isPlaying) stopPlayback(false);
      else playFromMeasure(0);
    });
    document.getElementById('miniStopBtn').addEventListener('click', () => stopPlayback(false));
    document.getElementById('miniFullscreenBtn').addEventListener('click', () => {
      setSheetFullscreen(!document.body.classList.contains('sheet-fullscreen'));
    });

    document.getElementById('focusModeBtn').addEventListener('click', () => {
      setSheetFullscreen(!document.body.classList.contains('sheet-fullscreen'));
    });

    document.getElementById('tipHeaderBtn').addEventListener('click', () => {
      const tipBox = document.getElementById('tipBox');
      setTipCollapsed(!tipBox.classList.contains('tip-collapsed'));
    });

    document.getElementById('fsPlayBtn').addEventListener('click', () => {
      if (isPlaying) stopPlayback(false);
      else playFromMeasure(0);
    });
    document.getElementById('fsPrevBtn').addEventListener('click', () => selectSong(currentSongIdx - 1));
    document.getElementById('fsNextBtn').addEventListener('click', () => selectSong(currentSongIdx + 1));
    document.getElementById('fsFontDownBtn').addEventListener('click', () => stepFontSize(-1));
    document.getElementById('fsFontUpBtn').addEventListener('click', () => stepFontSize(1));
    const dock = document.getElementById('keyboardDock');
    document.getElementById('fsKeyboardBtn').addEventListener('click', (e) => {
      const showing = document.body.classList.toggle('fs-show-keyboard');
      e.currentTarget.classList.toggle('toggle-on', showing);
      if (showing) {
        setKeyboardCollapsed(false);
      }
    });
    document.getElementById('fsExitBtn').addEventListener('click', () => setSheetFullscreen(false));

    document.getElementById('themeBtn').addEventListener('click', () => {
      prefs.theme = prefs.theme === 'dark' ? 'paper' : 'dark';
      savePrefs();
      document.body.setAttribute('data-theme', prefs.theme);
      document.getElementById('themeBtn').textContent = prefs.theme === 'dark' ? '☀️ 暖纸' : '🌙 深色';
      document.documentElement.setAttribute('data-theme', prefs.theme);
    });

    document.getElementById('wakeLockBtn').addEventListener('click', () => {
      if (wakeLockEnabled) {
        releaseWakeLock();
      } else {
        wakeLockEnabled = true;
        requestWakeLock();
      }
    });

    document.getElementById('toggleSidebarBtn').addEventListener('click', toggleSidebarDrawer);
    document.getElementById('closeSidebarBtn').addEventListener('click', () => {
      setSidebarCollapsed(true);
    });
    document.getElementById('sidebarBackdrop').addEventListener('click', () => {
      setSidebarCollapsed(true);
    });

    document.getElementById('toggleKeyboardBtn').addEventListener('click', () => {
      setKeyboardCollapsed(!dock.classList.contains('collapsed'));
    });

    const searchInput = document.getElementById('searchInput');
    const searchClear = document.getElementById('searchClearBtn');
    searchInput.addEventListener('input', (e) => {
      currentSearch = e.target.value;
      searchClear.classList.toggle('hidden', !currentSearch);
      renderSidebar();
    });
    searchClear.addEventListener('click', () => {
      currentSearch = '';
      searchInput.value = '';
      searchClear.classList.add('hidden');
      renderSidebar();
      searchInput.focus();
    });

    document.getElementById('stageFilters').addEventListener('click', (e) => {
      const btn = e.target.closest('.stage-btn');
      if (!btn) return;
      currentStageFilter = btn.dataset.stage;
      renderStageFilters();
      renderSidebar();
    });

    document.getElementById('categoryFilters').addEventListener('click', (e) => {
      const btn = e.target.closest('.cat-btn');
      if (!btn) return;
      currentCategoryFilter = btn.dataset.cat;
      renderCategoryFilters();
      renderSidebar();
    });

    document.getElementById('progressFilters').addEventListener('click', (e) => {
      const btn = e.target.closest('.progress-btn');
      if (!btn) return;
      currentProgressFilter = btn.dataset.progress;
      document.querySelectorAll('.progress-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.progress === currentProgressFilter);
      });
      renderSidebar();
    });

    // No-interruption favorite toggle!
    document.getElementById('favToggleBtn').addEventListener('click', () => {
      const song = SONGS[currentSongIdx];
      if (!song) return;
      if (favoriteSet.has(song.id)) favoriteSet.delete(song.id);
      else favoriteSet.add(song.id);
      saveFavorites();
      updateFavoriteUI();
    });

    // No-interruption mastered toggle!
    document.getElementById('statusToggleBtn').addEventListener('click', () => {
      const song = SONGS[currentSongIdx];
      if (!song) return;
      if (masteredSet.has(song.id)) masteredSet.delete(song.id);
      else masteredSet.add(song.id);
      saveMastered();
      updateMasteredUI();
    });

    document.getElementById('prevSongBtn').addEventListener('click', () => selectSong(currentSongIdx - 1));
    document.getElementById('nextSongBtn').addEventListener('click', () => selectSong(currentSongIdx + 1));

    document.getElementById('printBtn').addEventListener('click', () => {
      stopPlayback(false);
      window.print();
    });

    // Progress Sync Code modal (PS1-<base64url(mastered|favorites)>)
    const syncModal = document.getElementById('syncModal');
    const syncExportInput = document.getElementById('syncExportInput');
    const syncImportInput = document.getElementById('syncImportInput');
    const syncSummaryText = document.getElementById('syncSummaryText');

    function encodeSyncCode() {
      const mList = [...masteredSet].filter((id) => VALID_SONG_IDS.has(id));
      const fList = [...favoriteSet].filter((id) => VALID_SONG_IDS.has(id));
      const raw = mList.join(',') + '|' + fList.join(',');
      const b64 = btoa(unescape(encodeURIComponent(raw)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      return 'PS1-' + b64;
    }

    function decodeSyncCode(input) {
      const cleaned = String(input || '').replace(/\s+/g, '');
      if (!cleaned) return { ok: false, error: '请先粘贴同步码' };
      if (!cleaned.startsWith('PS1-')) return { ok: false, error: '同步码格式不对，应以 PS1- 开头' };
      try {
        let b64 = cleaned.slice(4).replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4 !== 0) b64 += '=';
        const raw = decodeURIComponent(escape(atob(b64)));
        const parts = raw.split('|');
        if (parts.length !== 2) return { ok: false, error: '同步码内容已损坏，请重新复制' };
        const mastered = parts[0] ? parts[0].split(',').filter((id) => VALID_SONG_IDS.has(id)) : [];
        const favorites = parts[1] ? parts[1].split(',').filter((id) => VALID_SONG_IDS.has(id)) : [];
        return { ok: true, mastered, favorites };
      } catch (e) {
        return { ok: false, error: '无法解析同步码，请确认完整复制无缺失' };
      }
    }

    function refreshSyncModal() {
      if (syncSummaryText) {
        syncSummaryText.textContent = '已掌握 ' + getActiveMasteredCount() + ' 首 · 正在练 ' + getActiveFavoriteCount() + ' 首';
      }
      if (syncExportInput) {
        syncExportInput.value = encodeSyncCode();
      }
    }

    function openSyncModal() {
      refreshSyncModal();
      if (syncImportInput) syncImportInput.value = '';
      if (syncModal) syncModal.classList.remove('hidden');
    }

    function closeSyncModal() {
      if (syncModal) syncModal.classList.add('hidden');
    }

    function applySyncImport(codeStr, mode) {
      const parsed = decodeSyncCode(codeStr);
      if (!parsed.ok) {
        showToast('❌ ' + parsed.error);
        return false;
      }
      if (mode === 'replace') {
        masteredSet = new Set(parsed.mastered);
        favoriteSet = new Set(parsed.favorites);
      } else {
        parsed.mastered.forEach((id) => masteredSet.add(id));
        parsed.favorites.forEach((id) => favoriteSet.add(id));
      }
      saveMastered();
      saveFavorites();
      renderSidebar();
      updateFavoriteUI();
      updateMasteredUI();
      refreshSyncModal();
      const verb = mode === 'replace' ? '已覆盖同步' : '已合并同步';
      showToast('✅ ' + verb + '：已掌握 ' + getActiveMasteredCount() + ' 首，正在练 ' + getActiveFavoriteCount() + ' 首');
      return true;
    }

    document.getElementById('syncCodeBtn').addEventListener('click', openSyncModal);
    document.getElementById('closeSyncModalBtn').addEventListener('click', closeSyncModal);
    if (syncModal) {
      syncModal.addEventListener('click', (e) => {
        if (e.target === syncModal) closeSyncModal();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && syncModal && !syncModal.classList.contains('hidden')) {
        closeSyncModal();
      }
    });
    document.getElementById('syncCopyBtn').addEventListener('click', async () => {
      const code = encodeSyncCode();
      if (syncExportInput) syncExportInput.value = code;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(code);
        } else if (syncExportInput) {
          syncExportInput.focus();
          syncExportInput.select();
          document.execCommand('copy');
        }
        showToast('✅ 已复制同步码！去另一台设备粘贴即可');
      } catch (e) {
        if (syncExportInput) {
          syncExportInput.focus();
          syncExportInput.select();
          try { document.execCommand('copy'); } catch (err) {}
        }
        showToast('已全选同步码，请长按复制');
      }
    });
    document.getElementById('syncMergeBtn').addEventListener('click', () => {
      if (applySyncImport(syncImportInput ? syncImportInput.value : '', 'merge')) {
        if (syncImportInput) syncImportInput.value = '';
      }
    });
    document.getElementById('syncReplaceBtn').addEventListener('click', () => {
      if (applySyncImport(syncImportInput ? syncImportInput.value : '', 'replace')) {
        if (syncImportInput) syncImportInput.value = '';
      }
    });

    window.__syncHelpers = { encodeSyncCode, decodeSyncCode, applySyncImport };

    document.getElementById('checkUpdateBtn').addEventListener('click', () => checkForUpdate(true));
    document.getElementById('applyUpdateBtn').addEventListener('click', async () => {
      if (waitingSW) {
        waitingSW.postMessage({ type: 'SKIP_WAITING' });
      } else {
        try {
          if (window.__swReg && typeof window.__swReg.update === 'function') {
            await window.__swReg.update();
          }
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(
              keys.filter((k) => k.startsWith('piano-studio-')).map((k) => caches.delete(k))
            );
          }
        } catch (e) {}
        location.reload();
      }
    });
    document.getElementById('dismissUpdateBtn').addEventListener('click', () => {
      document.getElementById('updateBanner').classList.add('hidden');
    });
  }

  // Expose read-only debug helper for automated testing
  window.__pianoDebug = {
    getAppVersion: () => APP_VERSION,
    getActiveOscCount: () => activeOscillators.size,
    isPlaying: () => isPlaying,
    isFullscreen: () => document.body.classList.contains('sheet-fullscreen'),
    isToolbarCollapsed: () => document.body.classList.contains('toolbar-collapsed'),
    getDisplayMode: () => prefs.displayMode,
    getActiveKeyIds: () => [...document.querySelectorAll('.white-key.key-active')].map((el) => el.dataset.keyId),
    getLiveHint: () => {
      const el = document.getElementById('liveNoteHint');
      return el ? el.textContent : '';
    },
    getPitchFreqs: () => Object.assign({}, PITCH_FREQ),
    PITCH_FREQ: Object.assign({}, PITCH_FREQ),
    getFavoriteCount: () => getActiveFavoriteCount(),
    getMasteredCount: () => getActiveMasteredCount(),
    encodeSyncCode: () => (window.__syncHelpers ? window.__syncHelpers.encodeSyncCode() : ''),
    decodeSyncCode: (code) => (window.__syncHelpers ? window.__syncHelpers.decodeSyncCode(code) : { ok: false }),
    importSyncCode: (code, mode) => (window.__syncHelpers ? window.__syncHelpers.applySyncImport(code, mode) : false),
    getSongCount: () => SONGS.length,
    getSongIds: () => SONGS.map((s) => s.id),
    getCurrentSongIdx: () => currentSongIdx,
    getCurrentSongId: () => (SONGS[currentSongIdx] ? SONGS[currentSongIdx].id : null),
    selectSongByIndex: (idx) => selectSong(idx),
    playFromMeasure: (startMeasureIdx) => playFromMeasure(startMeasureIdx),
    stopPlayback: (keepMetronome) => stopPlayback(keepMetronome),
    computePlaybackTimeline: (songIdx, startMeasureIdx, speedOverride) => computePlaybackTimeline(songIdx, startMeasureIdx, speedOverride)
  };

  // Boot
  applyPrefsToUI();
  renderStageFilters();
  renderCategoryFilters();
  renderKeyboard();
  wireEvents();
  renderCurrentSong();
  registerServiceWorker();
})();
