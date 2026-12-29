(function () {
  'use strict';

  const APP_VERSION = '4.3.0';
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

  // Pre-build lowercase search index once on startup for instant filtering at 100+ songs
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

  function getPlaybackBus(ctx) {
    if (!playbackGain) {
      playbackGain = ctx.createGain();
      playbackGain.gain.setValueAtTime(1.0, ctx.currentTime);
      playbackGain.connect(getMasterOut(ctx));
    }
    return playbackGain;
  }

  function trackPlaybackSource(node, isPlayback, onCleanup) {
    if (!isPlayback) return;
    activeOscillators.add(node);
    node.onended = () => {
      activeOscillators.delete(node);
      if (onCleanup) onCleanup();
    };
  }

  // Concert-pitch warm acoustic piano note (100% harmonic-locked to A4=440Hz)
  function playTone(freq, durationSec, volume, startTime, isPlayback) {
    const ctx = getAudioCtx();
    if (!ctx || !freq) return;
    const now = startTime !== null && startTime !== undefined ? startTime : ctx.currentTime;
    const safeDur = Math.max(0.12, durationSec || 0.55);
    const safeVol = Math.max(0.001, volume || 0.28);
    const dest = isPlayback ? getPlaybackBus(ctx) : getMasterOut(ctx);

    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    // Dynamic felt-hammer brightness decay (bright strike -> warm wooden sustain)
    filter.type = 'lowpass';
    const brightCut = Math.min(5200, Math.max(1200, freq * 7.5));
    const warmCut = Math.min(1800, Math.max(680, freq * 2.4));
    filter.frequency.setValueAtTime(brightCut, now);
    filter.frequency.exponentialRampToValueAtTime(warmCut, now + Math.min(0.42, safeDur * 0.65));
    filter.Q.setValueAtTime(0.65, now);

    // Natural 2-stage piano amplitude envelope
    const attackEnd = now + 0.007;
    const midDecay = now + Math.min(0.28, safeDur * 0.55);
    const releaseEnd = now + safeDur + 0.06;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(safeVol, attackEnd);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, safeVol * 0.52), midDecay);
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
    const stopAt = releaseEnd + 0.03;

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
        if (idx === 0) {
          osc.onended = () => {
            oscs.forEach((o) => activeOscillators.delete(o));
            try {
              oscs.forEach((o) => o.disconnect());
              gains.forEach((gn) => gn.disconnect());
              filter.disconnect();
              env.disconnect();
            } catch (e) {}
          };
        } else {
          osc.onended = () => { activeOscillators.delete(osc); };
        }
      }
      osc.start(now);
      osc.stop(stopAt);
    });
  }

  // Soft warm left-hand bass accompaniment (never muddies right-hand melody)
  function playChordBass(freq, durationSec, volume, startTime, isPlayback) {
    const ctx = getAudioCtx();
    if (!ctx || !freq) return;
    const now = startTime !== null && startTime !== undefined ? startTime : ctx.currentTime;
    const safeDur = Math.max(0.18, durationSec || 0.8);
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

    const releaseEnd = now + safeDur + 0.05;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(safeVol, now + 0.018);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, safeVol * 0.48), now + Math.min(0.4, safeDur * 0.6));
    env.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);

    osc1.connect(lp);
    osc2.connect(g2);
    g2.connect(lp);
    lp.connect(env);
    env.connect(dest);

    if (isPlayback) {
      activeOscillators.add(osc1);
      activeOscillators.add(osc2);
      osc1.onended = () => {
        activeOscillators.delete(osc1);
        activeOscillators.delete(osc2);
        try { osc1.disconnect(); osc2.disconnect(); g2.disconnect(); lp.disconnect(); env.disconnect(); } catch (e) {}
      };
    }

    const stopAt = releaseEnd + 0.03;
    osc1.start(now);
    osc2.start(now);
    osc1.stop(stopAt);
    osc2.stop(stopAt);
  }

  function cancelAllPlaybackOscillators() {
    if (audioCtx && playbackGain) {
      const now = audioCtx.currentTime;
      try {
        playbackGain.gain.cancelScheduledValues(now);
        playbackGain.gain.setValueAtTime(Math.max(0.0001, playbackGain.gain.value), now);
        playbackGain.gain.linearRampToValueAtTime(0.0001, now + 0.015);
      } catch (e) {}
    }
    const stopAt = audioCtx ? audioCtx.currentTime + 0.02 : 0;
    activeOscillators.forEach((osc) => {
      try {
        osc.stop(stopAt);
        osc.disconnect();
      } catch (e) {}
    });
    activeOscillators.clear();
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
      osc.onended = () => {
        activeOscillators.delete(osc);
        try { gain.disconnect(); } catch (e) {}
      };
    }
    osc.start(when);
    osc.stop(when + 0.055);
  }

  // =========================================================================
  // 3. SOLFEGE VOICE ENGINE (Clear Native Mandarin Speech + Velvet Choir Hum)
  //    Modes: 'piano' (default pure piano), 'speech' (piano + clear zh-CN TTS),
  //           'hum' (piano + gentle pure-pitched choir hum, zero harsh buzz)
  // =========================================================================
  const SPEECH_SOLFEGE_MAP = {
    '1': '多', '2': '来', '3': '咪', '4': '发', '5': '嗦', '6': '拉', '7': '西'
  };

  let zhVoice = null;
  function loadZhVoice() {
    if (!('speechSynthesis' in window)) return;
    try {
      const voices = window.speechSynthesis.getVoices() || [];
      zhVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('zh-cn'))
        || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('zh'))
        || null;
    } catch (e) {}
  }
  if ('speechSynthesis' in window) {
    loadZhVoice();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', loadZhVoice);
    } else {
      window.speechSynthesis.onvoiceschanged = loadZhVoice;
    }
  }

  function unlockSpeech() {
    if (!('speechSynthesis' in window)) return;
    try {
      loadZhVoice();
      const u = new SpeechSynthesisUtterance('');
      u.volume = 0;
      u.lang = 'zh-CN';
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  function speakSolfege(baseDigit) {
    if (prefs.singMode !== 'speech' || !('speechSynthesis' in window)) return;
    const spoken = SPEECH_SOLFEGE_MAP[baseDigit];
    if (!spoken) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(spoken);
      u.lang = 'zh-CN';
      if (zhVoice) u.voice = zhVoice;
      u.rate = 1.15;
      u.pitch = 1.0;
      u.volume = 0.92;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  // Velvet pure-pitched vocal hum (strictly locked to freq, zero narrow bandpass buzz)
  function playHumVoice(freq, durationSec, volume, startTime, isPlayback) {
    const ctx = getAudioCtx();
    if (!ctx || !freq) return;
    const now = startTime !== null && startTime !== undefined ? startTime : ctx.currentTime;
    const safeDur = Math.max(0.14, durationSec || 0.5);
    const safeVol = Math.max(0.001, volume || 0.13);
    const dest = isPlayback ? getPlaybackBus(ctx) : getMasterOut(ctx);

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const osc3 = ctx.createOscillator();
    const g2 = ctx.createGain();
    const g3 = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc3.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);
    osc2.frequency.setValueAtTime(freq, now);
    osc3.frequency.setValueAtTime(freq * 2, now);
    g2.gain.setValueAtTime(0.28, now);
    g3.gain.setValueAtTime(0.12, now);

    // Smooth velvet lowpass — preserves pure fundamental pitch with warm choir sheen
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1600, now);
    lp.Q.setValueAtTime(0.7, now);

    const attackEnd = now + Math.min(0.055, safeDur * 0.25);
    const holdEnd = Math.max(attackEnd + 0.01, now + safeDur * 0.78);
    const releaseEnd = now + safeDur + 0.04;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(safeVol, attackEnd);
    env.gain.setValueAtTime(Math.max(0.0002, safeVol * 0.9), holdEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);

    osc1.connect(lp);
    osc2.connect(g2);
    g2.connect(lp);
    osc3.connect(g3);
    g3.connect(lp);
    lp.connect(env);
    env.connect(dest);

    const stopAt = releaseEnd + 0.03;

    // Gentle natural vibrato only on long held notes (>= 0.50s)
    if (safeDur >= 0.50) {
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(5.0, now);
      const vibStart = now + 0.24;
      const vibPeak = Math.min(now + 0.55, now + safeDur * 0.85);
      lfoGain.gain.setValueAtTime(0.0001, now);
      lfoGain.gain.setValueAtTime(0.0001, vibStart);
      if (vibPeak > vibStart) {
        lfoGain.gain.linearRampToValueAtTime(freq * 0.0028, vibPeak);
      }
      lfo.connect(lfoGain);
      lfoGain.connect(osc1.frequency);
      lfoGain.connect(osc2.frequency);
      trackPlaybackSource(lfo, isPlayback, () => {
        try { lfo.disconnect(); lfoGain.disconnect(); } catch (e) {}
      });
      lfo.start(now);
      lfo.stop(stopAt);
    }

    if (isPlayback) {
      activeOscillators.add(osc1);
      activeOscillators.add(osc2);
      activeOscillators.add(osc3);
      osc1.onended = () => {
        activeOscillators.delete(osc1);
        activeOscillators.delete(osc2);
        activeOscillators.delete(osc3);
        try {
          osc1.disconnect(); osc2.disconnect(); osc3.disconnect();
          g2.disconnect(); g3.disconnect(); lp.disconnect(); env.disconnect();
        } catch (e) {}
      };
    }

    osc1.start(now);
    osc2.start(now);
    osc3.start(now);
    osc1.stop(stopAt);
    osc2.stop(stopAt);
    osc3.stop(stopAt);
  }

  function normalizeSingMode(mode) {
    if (mode === 'piano' || mode === 'speech' || mode === 'hum') return mode;
    if (mode === 'vocal') return 'hum';
    return 'piano';
  }

  function updateSingModeUI() {
    const mode = normalizeSingMode(prefs.singMode);
    const mainBtn = document.getElementById('singModeBtn');
    const miniBtn = document.getElementById('miniSingBtn');
    const fsBtn = document.getElementById('fsSingBtn');
    if (mainBtn) {
      mainBtn.textContent = mode === 'speech' ? '🗣️ 唱谱：清晰报谱' : (mode === 'hum' ? '🎵 唱谱：柔和哼唱' : '🎹 音色：纯钢琴');
      mainBtn.classList.toggle('toggle-on', mode !== 'piano');
    }
    if (miniBtn) {
      miniBtn.textContent = mode === 'speech' ? '🗣️ 报谱' : (mode === 'hum' ? '🎵 哼唱' : '🎹 钢琴');
      miniBtn.classList.toggle('toggle-on', mode !== 'piano');
    }
    if (fsBtn) {
      fsBtn.textContent = mode === 'speech' ? '🗣️' : (mode === 'hum' ? '🎵' : '🔊');
      fsBtn.classList.toggle('toggle-on', mode !== 'piano');
    }
  }

  function cycleSingMode() {
    const order = ['piano', 'speech', 'hum'];
    const cur = order.indexOf(normalizeSingMode(prefs.singMode));
    const next = order[(cur + 1) % order.length];
    prefs.singMode = next;
    savePrefs();
    updateSingModeUI();
    if (next === 'speech') unlockSpeech();
    else if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    const labelMap = {
      piano: '已切换：纯钢琴（标准原调音准）',
      speech: '已切换：清晰中文报谱 + 钢琴',
      hum: '已切换：柔和声乐哼唱 + 钢琴'
    };
    showToast(labelMap[next]);
    if (isPlaying) {
      playFromMeasure(currentPlayingMeasureIdx);
    }
  }

  // =========================================================================
  // 4. STATE & LOCALSTORAGE PERSISTENCE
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

  const defaultPrefs = {
    songId: SONGS[0] ? SONGS[0].id : '',
    speed: '0.75',
    displayMode: 'both',
    size: 'size-large',
    showFingerings: true,
    showAccompaniment: true,
    theme: 'paper',
    singMode: 'piano',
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
        prefs.singMode = normalizeSingMode(prefs.singMode);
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
    return parseFloat(document.getElementById('speedSelect').value) || 0.75;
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
          if (prefs.singMode === 'hum') {
            playHumVoice(PITCH_FREQ[k.id], 0.60, 0.13, null, false);
          }
        });
        if (prefs.singMode === 'speech') {
          speakSolfege(k.label);
        }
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
      hint.textContent = '休止符（静默停顿）';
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

    document.getElementById('masteredCount').textContent = '已掌握：' + masteredSet.size + ' / ' + SONGS.length + ' 首';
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

    document.getElementById('masteredCount').textContent = '已掌握：' + masteredSet.size + ' / ' + SONGS.length + ' 首';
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
    document.getElementById('songMeta').textContent = '1=C · ' + song.timeSig + ' · ♩=' + song.bpm;
    document.getElementById('songStars').textContent = '难度 ' + song.stars;
    document.getElementById('songTip').textContent = song.tip;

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
          const isLow = n.p.includes(',');
          const isHigh = n.p.includes("'");
          const baseDigit = n.p.replace(/[,']/g, '');
          const isEighth = n.d === 0.5;
          const isDotted = n.d === 1.5;
          const solfege = SOLFEGE_MAP[baseDigit] || '';

          const noteEl = document.createElement('span');
          noteEl.className = 'jianpu-note' + (isSustain ? ' is-sustain' : '') + (isRest ? ' is-rest' : '');
          noteEl.dataset.measureIdx = String(mIdx);
          noteEl.dataset.noteIdx = String(nIdx);
          noteEl.innerHTML =
            '<span class="jianpu-fingering">' + (n.f || '') + '</span>' +
            '<span class="jianpu-pitch-wrap">' +
              '<span class="dot-row">' + (isHigh ? '·' : '') + '</span>' +
              '<span class="jianpu-digit' + (isEighth ? ' jianpu-underline' : '') + '">' + baseDigit + (isDotted ? '.' : '') + '</span>' +
              '<span class="dot-row">' + (isLow ? '·' : '') + '</span>' +
            '</span>' +
            '<span class="jianpu-solfege">' + solfege + '</span>' +
            '<span class="jianpu-lyric">' + (n.l ? escapeHTML(n.l) : '&nbsp;') + '</span>';

          if (!isSustain && !isRest && PITCH_FREQ[n.p]) {
            noteEl.addEventListener('click', () => {
              ensureAudioReady().then(() => {
                playTone(PITCH_FREQ[n.p], 0.62, 0.29, null, false);
                if (prefs.singMode === 'hum') {
                  playHumVoice(PITCH_FREQ[n.p], 0.60, 0.13, null, false);
                }
              });
              if (prefs.singMode === 'speech') {
                speakSolfege(baseDigit);
              }
              highlightKeyAndFinger(n.p, n.f, solfege);
              document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
              noteEl.classList.add('active-note');
              clearTimeout(noteFlashTimeout);
              noteFlashTimeout = setTimeout(() => {
                if (!isPlaying) noteEl.classList.remove('active-note');
              }, 450);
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
  // 10. PLAYBACK ENGINE (SPLIT CHORDS, LOOP, SAMPLE-ACCURATE METRONOME)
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

    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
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

  async function playFromMeasure(startMeasureIdx) {
    const startIdx = Math.max(0, startMeasureIdx || 0);
    stopStandaloneMetronome();
    stopPlayback(true);

    const mySession = ++playbackSessionId;
    const ctx = await ensureAudioReady();
    if (!ctx || mySession !== playbackSessionId) return;

    const bus = getPlaybackBus(ctx);
    bus.gain.cancelScheduledValues(ctx.currentTime);
    bus.gain.setValueAtTime(1.0, ctx.currentTime);

    const song = SONGS[currentSongIdx];
    const speed = getCurrentSpeed();
    const beatSec = (60 / song.bpm) / speed;
    const beatsPerBar = getBeatsPerBar(song);
    const startAudioTime = ctx.currentTime;
    let offsetSec = 0.08;

    isPlaying = true;
    currentPlayingMeasureIdx = startIdx;
    updatePlayButtons(true);

    for (let mIdx = startIdx; mIdx < song.measures.length; mIdx++) {
      const m = song.measures[mIdx];
      const mStartSec = offsetSec;
      const mTotalBeats = m.notes.reduce((sum, n) => sum + n.d, 0);
      const isPickup = m.chord === '弱起';

      // Highlight current measure
      playbackTimers.push(setTimeout(() => {
        if (mySession !== playbackSessionId) return;
        currentPlayingMeasureIdx = mIdx;
        document.querySelectorAll('.playing-measure').forEach((el) => el.classList.remove('playing-measure'));
        const mEl = document.querySelector('.jianpu-measure[data-measure-idx="' + mIdx + '"]');
        if (mEl) {
          mEl.classList.add('playing-measure');
          mEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }, mStartSec * 1000));

      // Schedule sample-accurate metronome clicks locked to exact beat grid
      if (metronomeEnabled) {
        for (let b = 0; b < mTotalBeats - 1e-6; b += 1) {
          const isAccent = !isPickup && b === 0;
          scheduleClick(ctx, startAudioTime + mStartSec + b * beatSec, isAccent, true);
        }
      }

      // Schedule soft warm left-hand bass accompaniment
      if (prefs.showAccompaniment) {
        const chordVol = prefs.singMode === 'speech' ? 0.08 : 0.095;
        const chordTokens = parseChordTokens(m.chord);
        if (chordTokens.length === 1) {
          playChordBass(CHORD_BASS_FREQ[chordTokens[0]], mTotalBeats * beatSec * 0.92, chordVol, startAudioTime + mStartSec, true);
        } else if (chordTokens.length >= 2) {
          const halfBeats = mTotalBeats / 2;
          playChordBass(CHORD_BASS_FREQ[chordTokens[0]], halfBeats * beatSec * 0.92, chordVol, startAudioTime + mStartSec, true);
          playChordBass(CHORD_BASS_FREQ[chordTokens[1]], (mTotalBeats - halfBeats) * beatSec * 0.92, chordVol, startAudioTime + mStartSec + halfBeats * beatSec, true);
        }
      }

      // Schedule melody notes
      for (let nIdx = 0; nIdx < m.notes.length; nIdx++) {
        const n = m.notes[nIdx];
        const noteStartSec = offsetSec;

        if (n.p === '-') {
          offsetSec += n.d * beatSec;
          continue;
        }

        if (n.p === '0') {
          playbackTimers.push(setTimeout(() => {
            if (mySession !== playbackSessionId) return;
            document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
            const noteEl = document.querySelector('.jianpu-note[data-measure-idx="' + mIdx + '"][data-note-idx="' + nIdx + '"]');
            if (noteEl) noteEl.classList.add('active-note');
            highlightKeyAndFinger('0', null, '空');
          }, noteStartSec * 1000));
          offsetSec += n.d * beatSec;
          continue;
        }

        let totalBeats = n.d;
        let look = nIdx + 1;
        while (look < m.notes.length && m.notes[look].p === '-') {
          totalBeats += m.notes[look].d;
          look++;
        }

        const noteDurSec = totalBeats * beatSec;
        const freq = PITCH_FREQ[n.p];
        const baseDigit = n.p.replace(/[,']/g, '');
        const solfege = SOLFEGE_MAP[baseDigit] || '';

        if (freq) {
          const pianoVol = prefs.singMode === 'speech' ? 0.24 : (prefs.singMode === 'hum' ? 0.26 : 0.29);
          playTone(freq, noteDurSec * 0.94, pianoVol, startAudioTime + noteStartSec, true);
          if (prefs.singMode === 'hum') {
            playHumVoice(freq, noteDurSec * 0.94, 0.13, startAudioTime + noteStartSec, true);
          }
        }

        playbackTimers.push(setTimeout(() => {
          if (mySession !== playbackSessionId) return;
          document.querySelectorAll('.active-note').forEach((el) => el.classList.remove('active-note'));
          const noteEl = document.querySelector('.jianpu-note[data-measure-idx="' + mIdx + '"][data-note-idx="' + nIdx + '"]');
          if (noteEl) noteEl.classList.add('active-note');
          highlightKeyAndFinger(n.p, n.f, solfege);
          if (prefs.singMode === 'speech' && noteDurSec >= 0.22) {
            speakSolfege(baseDigit);
          }
        }, noteStartSec * 1000));

        offsetSec += n.d * beatSec;
      }
    }

    // End-of-song handler (seamless loop or clean stop)
    playbackTimers.push(setTimeout(() => {
      if (mySession !== playbackSessionId) return;
      if (loopEnabled) {
        playFromMeasure(0);
      } else {
        stopPlayback(false);
      }
    }, (offsetSec + 0.18) * 1000));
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
    wrap.classList.toggle('hide-solfege', prefs.displayMode === 'lyrics');
    wrap.classList.toggle('hide-lyrics', prefs.displayMode === 'solfege');
    wrap.classList.toggle('hide-fingerings', !prefs.showFingerings);
    wrap.classList.toggle('hide-chords', !prefs.showAccompaniment);

    // On narrow phones (< 768px), default to compact mini toolbar + collapsed keyboard + collapsed sidebar
    const isPhone = window.innerWidth < 768;
    const initialToolbarCollapsed = hasSavedToolbarPref ? Boolean(prefs.toolbarCollapsed) : isPhone;
    document.body.classList.toggle('toolbar-collapsed', initialToolbarCollapsed);
    setTipCollapsed(Boolean(prefs.tipCollapsed));
    updateSingModeUI();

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

    document.getElementById('singModeBtn').addEventListener('click', cycleSingMode);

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
      wrap.classList.toggle('hide-solfege', prefs.displayMode === 'lyrics');
      wrap.classList.toggle('hide-lyrics', prefs.displayMode === 'solfege');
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
    document.getElementById('miniSingBtn').addEventListener('click', cycleSingMode);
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
    document.getElementById('fsSingBtn').addEventListener('click', cycleSingMode);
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
        syncSummaryText.textContent = '已掌握 ' + masteredSet.size + ' 首 · 正在练 ' + favoriteSet.size + ' 首';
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
      showToast('✅ ' + verb + '：已掌握 ' + masteredSet.size + ' 首，正在练 ' + favoriteSet.size + ' 首');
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

    window.__syncHelpers = { encodeSyncCode, applySyncImport };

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
    getActiveOscCount: () => activeOscillators.size,
    isPlaying: () => isPlaying,
    isFullscreen: () => document.body.classList.contains('sheet-fullscreen'),
    isToolbarCollapsed: () => document.body.classList.contains('toolbar-collapsed'),
    getSingMode: () => normalizeSingMode(prefs.singMode),
    getPitchFreqs: () => Object.assign({}, PITCH_FREQ),
    cycleSingMode: () => cycleSingMode(),
    getFavoriteCount: () => favoriteSet.size,
    getMasteredCount: () => masteredSet.size,
    encodeSyncCode: () => (window.__syncHelpers ? window.__syncHelpers.encodeSyncCode() : ''),
    importSyncCode: (code, mode) => (window.__syncHelpers ? window.__syncHelpers.applySyncImport(code, mode) : false),
    getSongCount: () => SONGS.length,
    getSongIds: () => SONGS.map((s) => s.id),
    getCurrentSongId: () => (SONGS[currentSongIdx] ? SONGS[currentSongIdx].id : null),
    selectSongByIndex: (idx) => selectSong(idx)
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
