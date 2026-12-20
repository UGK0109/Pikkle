/* Dance Party - main app: home UI, camera, MediaPipe PoseLandmarker (1~3 players),
 * scoring, stage rendering, time-lapse recording, results. */
(function () {
  'use strict';
  const DP = window.DP;
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const nextTick = () => new Promise((res) => requestAnimationFrame(() => res()));
  async function waitFor(cond, timeoutMs) {
    const t0 = performance.now();
    while (performance.now() - t0 < timeoutMs) {
      if (cond()) return true;
      await sleep(40);
    }
    return cond();
  }

  const PLAYER_COLORS = [
    { hex: '#2ec5ff', name: '1P' },
    { hex: '#ff4fa3', name: '2P' },
    { hex: '#ffc61a', name: '3P' },
  ];
  const GRADE_INFO = {
    perfect: { label: 'PERFECT!', base: 1000, color: '#ff2f92' },
    great: { label: 'GREAT!', base: 700, color: '#9b6bff' },
    good: { label: 'GOOD', base: 450, color: '#2ec5ff' },
    nice: { label: 'NICE', base: 250, color: '#16a34a' },
    miss: { label: '아쉬워요', base: 0, color: '#b7a9d6' },
  };
  // Accuracy thresholds for the 2-beat judgment slots (kid-friendly, generous).
  const GRADE_CUTS = { perfect: 0.76, great: 0.60, good: 0.44, nice: 0.28 };
  const DEMO_SKILLS = [0.93, 0.87, 0.83];
  const POSE_CONN = [
    [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
    [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28],
    [0, 7], [0, 8], [7, 11], [8, 12],
  ];

  const state = {
    playerCount: 1,
    facing: 'user',
    cameraDeviceId: null,
    cameraDevices: [],
    cameraHasLabels: false,
    cameraIndex: -1,
    tlSpeed: 4,
    selectedTrack: null,
    filter: 0,
    screen: 'home',
    customUrl: null,
    externalBpm: 120,
    fitMode: 'contain', // 'contain' = 🔍 넓게 보기 (default) · 'cover' = 🖼 꽉 채우기
    // Hardware zoom (ultra-wide) state read from the active camera track's capabilities.
    zoom: { supported: false, min: 1, max: 1, step: 0.1, value: 1, autoWide: false },
  };
  // 60fps live-coach animation telemetry (used by the debug getter to verify smoothness).
  const animStats = { frames: 0, times: [], transitions: 0, lastStepDeg: 0, maxStepDeg: 0, transitionMaxStepDeg: 0 };

  const game = {
    phase: 'idle', // idle | loading | error | ready | countdown | playing | paused | finishing | result
    song: null,
    timeline: null,
    blockIdx: -1,
    blockFinalized: true,
    players: [],
    demo: false,
    t: 0,
    lastT: 0,
    zones: [],
    zoneMatch: [],
    zoneFlash: [],
    demoPlan: [],
    particles: [],
    detected: { landmarks: [], time: 0 },
    lastDetect: 0,
    lastVideoTime: -1,
    cameraReady: false,
    coachAnims: [],
    timelapse: null,
    tlUrl: null,
    wakeLock: null,
  };

  const els = {};
  let video = null;
  let camStream = null;
  let landmarker = null;
  let landmarkerPromise = null;
  let engine = null;
  let audioEl = null;
  const synth = { timer: null, session: null, music: null, source: null, startCtx: 0, nextStep: 0, totalSteps: 0, stepSec: 0, fallbackStart: 0 };
  // Pre-rendered OfflineAudioContext buffers (one per track, keyed by id/bpm/bars/duration).
  // Playing a single AudioBufferSourceNode keeps music smooth even while MediaPipe runs.
  const preparedBuffers = new Map();
  const MAX_PREPARED_BUFFERS = 2;
  const PRERENDER_SAMPLE_RATE = 22050; // mono pre-render rate: fast for full 2-minute songs, ample for the synth
  const DETECT_INTERVAL_MS = 62; // ~16fps MediaPipe inference (55~65ms) to cut mobile CPU/heat
  let toastTimer = null;

  // ---------------------------------------------------------------- helpers
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }
  function fmtNum(n) { return String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function timestampForName(d) {
    d = d || new Date();
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }
  function fmtDate(d) {
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function camel(id) { return id.replace(/-([a-z0-9])/g, (m, c) => c.toUpperCase()); }

  function cacheEls() {
    const ids = [
      'screen-home', 'screen-stage', 'screen-result', 'player-select', 'player-note', 'btn-camera', 'camera-label',
      'speed-select', 'diff-filter', 'track-grid', 'custom-card', 'custom-file', 'custom-meta', 'song-count',
      'external-card', 'external-meta', 'external-panel', 'external-bpm',
      'selection-info', 'btn-start', 'stage-canvas', 'cam-video', 'tl-canvas', 'zone-labels', 'hud-emoji', 'hud-title',
      'hud-progress-fill', 'rec-speed', 'rec-frames', 'hud-time', 'btn-pause', 'btn-fullscreen', 'coach-panel', 'coach-cards',
      'coach-mode', 'pose-count', 'pose-total', 'next-card', 'next-body', 'pose-timer-fill',
      'players-bar', 'countdown', 'pause-overlay', 'btn-resume', 'btn-switch-cam', 'btn-finish', 'btn-quit',
      'btn-pause-fit', 'btn-pause-fullscreen', 'btn-ready-fullscreen', 'btn-ready-fit', 'btn-result-fullscreen',
      'btn-hud-zoom', 'btn-ready-zoom', 'btn-ready-cam', 'ready-cam-label',
      'zoom-panel', 'zoom-close', 'zoom-value', 'zoom-range', 'zoom-min-label', 'zoom-max-label', 'zoom-wide-btn', 'zoom-reset-btn', 'zoom-note',
      'ready-music-note', 'toast',
      'loading-overlay', 'loading-spinner', 'loading-text', 'loading-sub', 'loading-bar-fill', 'loading-actions',
      'btn-loading-retry', 'btn-loading-demo', 'btn-loading-home',
      'ready-overlay', 'ready-card', 'ready-kicker', 'ready-title', 'ready-sub', 'ready-badges', 'ready-wait-note',
      'btn-dance-start', 'btn-start-anyway', 'btn-ready-demo', 'btn-ready-home',
      'result-title', 'result-song', 'result-praise',
      'podium', 'tl-video', 'tl-placeholder', 'tl-status', 'tl-progress-wrap', 'tl-progress-fill', 'btn-download',
      'btn-retry', 'btn-home',
    ];
    for (const id of ids) els[camel(id)] = $(id);
    els.loadingCard = document.querySelector('.loading-card');
    els.resultScroll = document.querySelector('.result-scroll');
    els.panels = [];
  }

  function showScreen(name) {
    state.screen = name;
    els.screenHome.classList.toggle('active', name === 'home');
    els.screenStage.classList.toggle('active', name === 'stage');
    els.screenResult.classList.toggle('active', name === 'result');
  }

  // ------------------------------------------------- fullscreen / view fit
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fullscreenSupported() {
    const el = document.documentElement;
    return !!(el && (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function showToast(msg, ms) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms || 2200);
  }
  function updateFullscreenUI() {
    const on = !!fsElement();
    const supported = fullscreenSupported();
    document.querySelectorAll('.js-fs-toggle').forEach((b) => {
      b.classList.toggle('fs-on', on);
      b.classList.toggle('fs-unsupported', !supported);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', on ? '전체 화면 종료' : '전체 화면 켜기');
      b.title = on ? '전체 화면 종료' : '전체 화면';
      const icon = b.querySelector('.fs-icon');
      if (icon) icon.textContent = on ? '🗗' : '⛶';
      const text = b.querySelector('.fs-text');
      if (text) text.textContent = on ? '전체화면 종료' : '전체화면';
    });
    document.documentElement.classList.toggle('is-fullscreen', on);
  }
  async function toggleFullscreen() {
    if (!fullscreenSupported()) {
      showToast('이 브라우저는 전체 화면을 지원하지 않아요. 다른 브라우저(Chrome)나 홈 화면에 추가해서 열어 주세요!');
      return;
    }
    try {
      if (fsElement()) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else {
        const el = document.documentElement;
        if (el.requestFullscreen) {
          try { await el.requestFullscreen({ navigationUI: 'hide' }); }
          catch (e1) { await el.requestFullscreen(); }
        } else {
          const r = el.webkitRequestFullscreen();
          if (r && r.then) await r;
        }
      }
    } catch (e) {
      console.warn('fullscreen toggle failed', e);
      showToast('전체 화면으로 전환하지 못했어요.');
    }
    updateFullscreenUI();
  }
  function updateFitUI() {
    const contain = state.fitMode !== 'cover';
    const label = contain ? '🔍 넓게 보기' : '🖼 꽉 채우기';
    document.querySelectorAll('.fit-toggle-btn').forEach((b) => {
      const t = b.querySelector('.fit-text');
      if (t) t.textContent = label; else b.textContent = label;
      b.classList.toggle('fit-covered', !contain);
      b.setAttribute('aria-label', contain ? '화면 맞춤: 넓게 보기 (누르면 꽉 채우기)' : '화면 맞춤: 꽉 채우기 (누르면 넓게 보기)');
      b.title = contain ? '아이들 3명이 다 보이게 넓게 보기 — 누르면 꽉 채우기' : '화면을 꽉 채우기 — 누르면 넓게 보기';
    });
    if (els.screenStage) {
      els.screenStage.classList.toggle('fit-contain', contain);
      els.screenStage.classList.toggle('fit-cover', !contain);
    }
    if (video) video.style.objectFit = contain ? 'contain' : 'cover';
  }
  function toggleFitMode() {
    state.fitMode = state.fitMode === 'cover' ? 'contain' : 'cover';
    updateFitUI();
  }

  // ---------------------------------------------------------------- home UI
  function renderTracks() {
    const grid = els.trackGrid;
    Array.from(grid.querySelectorAll('.track-card:not(.custom-card):not(.external-card)')).forEach((n) => n.remove());
    const list = DP.tracks.TRACKS.filter((t) => state.filter === 0 || t.difficulty === state.filter);
    for (const t of list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'track-card' + (t.style === 'kpop' ? ' kpop' : '') + (t.hasVocals ? ' vocal' : '') + (state.selectedTrack && state.selectedTrack.id === t.id ? ' selected' : '');
      card.dataset.id = t.id;
      card.style.setProperty('--ca', t.colorA);
      card.style.setProperty('--cb', t.colorB);
      card.innerHTML =
        `<span class="tc-emoji">${t.emoji}</span>` +
        `<span class="tc-info">${t.hasVocals ? '<span class="tc-vocal">🎤 가사·보컬</span>' : ''}<span class="tc-title">${escapeHtml(t.title)}</span>` +
        `<span class="tc-meta"><span class="tc-stars">${'★'.repeat(t.difficulty)}${'☆'.repeat(3 - t.difficulty)}</span>` +
        `<span>${t.bpm} BPM</span><span>${fmtTime(t.duration)}</span></span></span>` +
        `<span class="tc-tag">${t.tag}</span><span class="tc-check">✓</span>`;
      card.addEventListener('click', () => selectTrack(t));
      grid.appendChild(card);
    }
    els.songCount.textContent = `(${DP.tracks.TRACKS.length}곡)`;
    updateSelectionUI();
  }

  function updateSelectionUI() {
    const sel = state.selectedTrack;
    els.customCard.classList.toggle('selected', !!(sel && sel.isCustom));
    els.externalCard.classList.toggle('selected', !!(sel && sel.isExternal));
    els.externalPanel.classList.toggle('hidden', !(sel && sel.isExternal));
    els.trackGrid.querySelectorAll('.track-card[data-id]').forEach((c) => {
      c.classList.toggle('selected', !!(sel && c.dataset.id === sel.id));
    });
    els.externalMeta.textContent = `무음 · ${state.externalBpm} BPM · TV·다른 기기에서 가요를 틀고 함께 춰요`;
    if (sel) {
      els.selectionInfo.textContent = sel.isExternal
        ? `${sel.emoji} ${sel.title} · 무음 · ${sel.bpm}BPM · ${'★'.repeat(sel.difficulty)} · ${fmtTime(sel.duration)}`
        : `${sel.emoji || '🎵'} ${sel.title}${sel.hasVocals ? ' 🎤 가사·보컬' : ''} · ${sel.isCustom ? '내 노래' : sel.bpm + 'BPM · ' + '★'.repeat(sel.difficulty)} · ${fmtTime(sel.duration)}`;
      els.btnStart.disabled = false;
    } else {
      els.selectionInfo.textContent = '🎵 노래를 골라 주세요!';
      els.btnStart.disabled = true;
    }
  }

  function makeExternalTrack(bpm) {
    bpm = Number(bpm) || state.externalBpm || 120;
    return {
      id: 'external-' + bpm,
      isExternal: true,
      title: '외부 노래 모드',
      emoji: '📺',
      bpm,
      difficulty: 2,
      key: 60,
      prog: [1, 5, 6, 4],
      seed: 770 + bpm,
      duration: 120,
      tag: '외부 노래',
      colorA: '#a78bfa',
      colorB: '#ff9ad2',
    };
  }

  function selectExternal(bpm) {
    if (bpm) state.externalBpm = Number(bpm);
    const track = makeExternalTrack(state.externalBpm);
    els.externalBpm.querySelectorAll('button').forEach((b) => b.classList.toggle('active', Number(b.dataset.bpm) === state.externalBpm));
    selectTrack(track);
  }

  function selectTrack(track) {
    state.selectedTrack = track;
    updateSelectionUI();
  }

  async function onCustomFile(file) {
    if (!file) return;
    try {
      if (state.customUrl) { try { URL.revokeObjectURL(state.customUrl); } catch (e) { /* ignore */ } }
      const url = URL.createObjectURL(file);
      state.customUrl = url;
      const probe = new Audio();
      probe.preload = 'metadata';
      probe.src = url;
      await new Promise((res) => {
        probe.onloadedmetadata = res;
        probe.onerror = res;
        setTimeout(res, 3500);
      });
      let dur = probe.duration;
      if (!isFinite(dur) || dur <= 0) dur = 60;
      dur = Math.min(90, Math.max(8, dur));
      const baseName = (file.name || '내 노래').replace(/\.[^.]+$/, '');
      const custom = {
        id: 'custom',
        title: baseName.length > 22 ? baseName.slice(0, 22) + '…' : baseName,
        emoji: '🎧',
        bpm: 120,
        difficulty: 2,
        key: 60,
        prog: [1, 5, 6, 4],
        seed: (Date.now() % 1000000) + 17,
        duration: dur,
        isCustom: true,
        customUrl: url,
        tag: '내 노래',
        colorA: '#ffb36b',
        colorB: '#ff8fd0',
      };
      els.customMeta.textContent = `🎧 ${custom.title} · ${fmtTime(dur)}${dur >= 90 ? ' (최대 90초)' : ''}`;
      selectTrack(custom);
    } catch (e) {
      els.customMeta.textContent = '이 파일은 열 수 없어요. 다른 MP3를 골라 주세요.';
    }
  }

  function initHome() {
    els.playerSelect.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.playerCount = Number(btn.dataset.players);
        els.playerSelect.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        const notes = {
          1: '화면 전체가 1P(하늘색) 구역이에요. 카메라 앞에 서면 AI가 춤을 봐요!',
          2: '화면이 왼쪽 하늘색 1P · 오른쪽 핑크 2P 두 구역으로 나뉘어요. 나란히 서 주세요!',
          3: '화면이 하늘색 1P · 핑크 2P · 노랑 3P 세 구역으로 나뉘어요. 나란히 서서 각자 구역에서 춤춰요!',
        };
        els.playerNote.textContent = notes[state.playerCount];
      });
    });
    els.btnCamera.addEventListener('click', () => {
      cycleCamera();
      updateCameraLabels();
    });
    // Zoom (화각 조절) controls in the play HUD and the ready bar
    [els.btnHudZoom, els.btnReadyZoom].forEach((b) => { if (b) b.addEventListener('click', () => toggleZoomPanel()); });
    if (els.zoomClose) els.zoomClose.addEventListener('click', () => toggleZoomPanel(false));
    if (els.zoomRange) els.zoomRange.addEventListener('input', () => { applyZoom(els.zoomRange.value); });
    if (els.zoomWideBtn) els.zoomWideBtn.addEventListener('click', () => { if (state.zoom && state.zoom.supported) applyZoom(state.zoom.min); });
    if (els.zoomResetBtn) els.zoomResetBtn.addEventListener('click', () => { if (state.zoom && state.zoom.supported) applyZoom(Math.max(state.zoom.min, Math.min(state.zoom.max, 1))); });
    if (els.btnReadyCam) els.btnReadyCam.addEventListener('click', () => { if (game.phase === 'ready') switchCameraInGame(); });
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', () => { refreshCameraList(); });
    }
    refreshCameraList();
    updateZoomUI();
    els.speedSelect.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tlSpeed = Number(btn.dataset.speed);
        els.speedSelect.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
    els.diffFilter.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter = Number(btn.dataset.diff);
        els.diffFilter.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        renderTracks();
      });
    });
    els.customFile.addEventListener('change', () => {
      const f = els.customFile.files && els.customFile.files[0];
      if (f) onCustomFile(f);
      els.customFile.value = '';
    });
    els.externalCard.addEventListener('click', () => selectExternal());
    els.externalBpm.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => selectExternal(btn.dataset.bpm));
    });
    els.btnStart.addEventListener('click', () => {
      if (state.selectedTrack) startGame(state.selectedTrack);
    });

    // result buttons
    els.btnRetry.addEventListener('click', () => { if (game.song) startGame(game.song); });
    els.btnHome.addEventListener('click', goHome);

    // pause overlay
    els.btnPause.addEventListener('click', () => togglePause(true));
    els.btnResume.addEventListener('click', () => togglePause(false));
    els.btnFinish.addEventListener('click', () => finishGame('early'));
    els.btnQuit.addEventListener('click', quitToHome);
    els.btnSwitchCam.addEventListener('click', switchCameraInGame);

    // loading overlay buttons
    els.btnLoadingRetry.addEventListener('click', () => {
      const song = game.song;
      hideLoading();
      if (song) startGame(song);
    });
    els.btnLoadingDemo.addEventListener('click', () => {
      hideLoading();
      startDemo();
    });
    els.btnLoadingHome.addEventListener('click', () => { hideLoading(); goHome(); });

    // ready (camera ready) overlay buttons
    els.btnDanceStart.addEventListener('click', () => {
      if (game.phase !== 'ready' || els.btnDanceStart.disabled) return;
      ensureEngineInGesture();
      resolveReady('start');
    });
    els.btnStartAnyway.addEventListener('click', () => {
      if (game.phase !== 'ready') return;
      ensureEngineInGesture();
      resolveReady('anyway');
    });
    els.btnReadyDemo.addEventListener('click', () => { if (game.phase === 'ready') resolveReady('demo'); });
    els.btnReadyHome.addEventListener('click', () => { if (game.phase === 'ready') resolveReady('home'); });

    document.querySelectorAll('.js-fs-toggle').forEach((b) => b.addEventListener('click', toggleFullscreen));
    document.addEventListener('fullscreenchange', updateFullscreenUI);
    document.addEventListener('webkitfullscreenchange', updateFullscreenUI);
    document.addEventListener('fullscreenerror', () => showToast('전체 화면으로 전환하지 못했어요.'));
    document.querySelectorAll('.fit-toggle-btn').forEach((b) => b.addEventListener('click', toggleFitMode));
    updateFullscreenUI();
    updateFitUI();

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && game.phase === 'playing') togglePause(true);
    });
    window.addEventListener('pagehide', () => { stopMusic(); stopCamera(); });
  }

  // ---------------------------------------------------------------- audio
  function ensureEngineInGesture() {
    try {
      if (!engine) engine = new DP.tracks.AudioEngine();
      const ctx = engine.init();
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (e) { console.warn('audio init failed', e); }
  }

  // ---- offline pre-render: one AudioBuffer per track (prevents music stutter) ----
  function trackAudioKey(track) {
    if (!track) return '';
    return [track.id || track.title, track.bpm, track.bars || 0, track.duration].join(':');
  }
  function validateAudioBuffer(buffer, track) {
    if (!buffer) throw new Error('오디오 버퍼가 없어요');
    if (!buffer.numberOfChannels || !buffer.length) throw new Error('빈 오디오 버퍼예요');
    if (track && track.audioUrl) {
      // MP3 decode frames can differ from the reported length by a few tenths of a second.
      const diffSec = Math.abs(buffer.duration - track.duration);
      if (diffSec > 1.5) throw new Error(`버퍼 길이 불일치 (${buffer.duration.toFixed(2)}s vs ${track.duration}s)`);
    } else {
      const expect = Math.round((track ? track.duration : buffer.duration) * buffer.sampleRate);
      if (Math.abs(buffer.length - expect) > 1) throw new Error(`버퍼 길이 불일치 (${buffer.length} vs ${expect})`);
    }
    let peak = 0, rmsSum = 0, bad = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < d.length; i++) {
        const v = d[i];
        if (!isFinite(v)) { bad++; continue; }
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        rmsSum += v * v;
      }
    }
    if (bad > 0) throw new Error(`버퍼에 NaN/무한대 값 ${bad}개`);
    const rms = Math.sqrt(rmsSum / (buffer.length * buffer.numberOfChannels));
    if (peak < 0.0005 || rms < 0.0001) throw new Error(`무음 버퍼 (peak=${peak.toFixed(5)}, rms=${rms.toFixed(5)})`);
    return { peak, rms, length: buffer.length, duration: buffer.duration, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels };
  }
  function getPreparedAudio(track) {
    if (!track || track.isExternal || track.isCustom) return null;
    return preparedBuffers.get(trackAudioKey(track)) || null;
  }
  function setReadyMusicNote(text, ok) {
    if (!els.readyMusicNote) return;
    els.readyMusicNote.textContent = text;
    els.readyMusicNote.classList.toggle('ok', !!ok);
  }
  function refreshReadyMusicNote(track) {
    if (!track) { setReadyMusicNote('', false); return; }
    if (track.isExternal) { setReadyMusicNote('📺 외부 노래 (무음)', true); return; }
    if (track.isCustom) { setReadyMusicNote('🎧 내 노래 재생', true); return; }
    if (getPreparedAudio(track)) setReadyMusicNote(track.hasVocals ? '🎤 보컬 음원 준비 완료!' : '🎵 음악 준비 완료!', true);
    else setReadyMusicNote(track.audioUrl ? '🎤 보컬 음원 불러오는 중...' : '🎵 음악 미리 준비 중…', false);
  }
  function decodeAudioBufferCompat(ctx, arrayBuffer) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ok = (b) => { if (!settled) { settled = true; resolve(b); } };
      const fail = (e) => { if (!settled) { settled = true; reject(e || new Error('음원 디코딩 실패')); } };
      try {
        const p = ctx.decodeAudioData(arrayBuffer, ok, fail);
        if (p && p.then) p.then(ok, fail);
      } catch (e) { fail(e); }
    });
  }
  // Korean vocal songs are real MP3 files: fetch → decodeAudioData → AudioBuffer.
  // The decoded buffer goes through the same single AudioBufferSourceNode path as
  // the offline pre-rendered fallback buffers, so playback stays smooth under MediaPipe load.
  async function loadVocalAudioBuffer(track) {
    if (!engine) ensureEngineInGesture();
    const ctx = engine && engine.ctx;
    if (!ctx) throw new Error('AudioContext를 만들 수 없어요');
    const res = await fetch(track.audioUrl);
    if (!res.ok) throw new Error(`보컬 MP3 HTTP ${res.status}`);
    const data = await res.arrayBuffer();
    if (!data || !data.byteLength) throw new Error('보컬 MP3가 비어 있어요');
    const buffer = await decodeAudioBufferCompat(ctx, data);
    if (!buffer || !buffer.length) throw new Error('디코딩된 보컬 버퍼가 비어 있어요');
    return buffer;
  }
  function prepareTrackAudio(track) {
    game.audioPrepKey = '';
    game.audioPrepPromise = null;
    if (!track || track.isExternal || track.isCustom) return Promise.resolve(null);
    const key = trackAudioKey(track);
    if (preparedBuffers.has(key)) {
      const cached = preparedBuffers.get(key);
      game.audioPrepKey = key;
      game.audioPrepPromise = Promise.resolve(cached);
      return game.audioPrepPromise;
    }
    setReadyMusicNote(track.audioUrl ? '🎤 보컬 음원 불러오는 중...' : '🎵 음악 미리 준비 중…', false);
    const p = (async () => {
      let buffer = null, stats = null, usedSynthFallback = false;
      if (track.audioUrl) {
        try {
          buffer = await loadVocalAudioBuffer(track);
          stats = validateAudioBuffer(buffer, track);
        } catch (ve) {
          console.warn('[dance-party] 보컬 음원 로드 실패 → 합성 폴백으로 대체합니다', ve);
          buffer = null;
        }
      }
      try {
        if (!buffer) {
          usedSynthFallback = !!track.audioUrl;
          buffer = await DP.tracks.renderTrackToBuffer(track, PRERENDER_SAMPLE_RATE);
          stats = validateAudioBuffer(buffer, track);
        }
        buffer.__dpStats = stats; // diagnostics/tests only
        buffer.__dpSource = track.audioUrl && !usedSynthFallback ? 'vocal-mp3' : 'synth';
        if (preparedBuffers.size >= MAX_PREPARED_BUFFERS) {
          const oldest = preparedBuffers.keys().next().value;
          preparedBuffers.delete(oldest);
        }
        preparedBuffers.set(key, buffer);
        if (game.song && trackAudioKey(game.song) === key && game.phase === 'ready') {
          setReadyMusicNote(
            usedSynthFallback ? '🎵 음악 준비됨 (실시간 합성)' : track.hasVocals ? '🎤 보컬 음원 준비 완료!' : '🎵 음악 준비 완료!',
            true
          );
        }
        return buffer;
      } catch (e) {
        console.warn('[dance-party] 오프라인 음악 사전 렌더링 실패 → 실시간 스케줄러로 대체합니다', e);
        if (game.song && trackAudioKey(game.song) === key && game.phase === 'ready') {
          setReadyMusicNote('🎵 음악 준비됨 (실시간 합성)', true);
        }
        return null;
      }
    })();
    game.audioPrepKey = key;
    game.audioPrepPromise = p;
    return p;
  }
  async function ensureAudioReady() {
    const track = game.song;
    if (!track || track.isExternal || track.isCustom) return null;
    const key = trackAudioKey(track);
    if (preparedBuffers.has(key)) return preparedBuffers.get(key);
    const p = game.audioPrepPromise;
    if (!p || game.audioPrepKey !== key) return null;
    let shown = false, done = false;
    const timer = setTimeout(() => {
      if (done) return;
      shown = true;
      if (track.audioUrl) {
        setLoading(true, '🎤 보컬 음원 불러오는 중...', 100, '가사와 보컬이 들어간 노래예요. 잠시만 기다려 주세요!');
      } else {
        setLoading(true, '🎵 음악을 미리 준비하고 있어요…', 100, '처음 한 번만 만들면 다음부터는 바로 시작돼요!');
      }
    }, 450);
    let guard = null;
    const timeout = new Promise((res) => { guard = setTimeout(() => res(null), track.audioUrl ? 20000 : 15000); });
    try {
      return await Promise.race([p, timeout]);
    } finally {
      done = true;
      clearTimeout(timer);
      clearTimeout(guard);
      if (shown) hideLoading();
    }
  }

  function startMusic(track) {
    stopMusic();
    if (track.isExternal) {
      // External song mode: game stays silent, only the clock runs at the chosen BPM.
      const ctx = engine && engine.ctx;
      if (!ctx) { synth.fallbackStart = performance.now(); synth.startCtx = 0; return; }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      synth.totalSteps = 0; synth.nextStep = 0; synth.stepSec = 0;
      synth.startCtx = ctx.currentTime + 0.15;
      return;
    }
    if (track.isCustom) {
      audioEl = new Audio(track.customUrl);
      audioEl.preload = 'auto';
      audioEl.addEventListener('ended', () => { if (game.phase === 'playing') finishGame('complete'); });
      const pr = audioEl.play();
      if (pr && pr.catch) pr.catch((e) => console.warn('custom audio play failed', e));
      return;
    }
    const ctx = engine && engine.ctx;
    if (!ctx) { synth.fallbackStart = performance.now(); synth.startCtx = 0; return; }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    // 1) Preferred path: play the ONE pre-rendered AudioBuffer. It runs on the audio
    //    thread, so main-thread MediaPipe inference load cannot stutter the music.
    const prepared = getPreparedAudio(track);
    if (prepared) {
      try {
        const g = (synth.session = ctx.createGain());
        g.gain.value = 1;
        g.connect(ctx.destination);
        const src = (synth.source = ctx.createBufferSource());
        src.buffer = prepared;
        src.connect(g);
        const startAt = (synth.startCtx = ctx.currentTime + 0.08);
        src.start(startAt);
        synth.totalSteps = 0; synth.nextStep = 0; synth.stepSec = 0; synth.music = null;
        return;
      } catch (e) {
        console.warn('[dance-party] 사전 렌더 버퍼 재생 실패 → 실시간 스케줄러로 대체', e);
        try { if (synth.source) synth.source.disconnect(); } catch (e2) { /* ignore */ }
        try { if (synth.session) synth.session.disconnect(); } catch (e2) { /* ignore */ }
        synth.source = null; synth.session = null; synth.startCtx = 0;
      }
    }
    // 2) Fallback: live Web Audio step scheduler (only when offline rendering failed)
    synth.session = engine.newSession();
    synth.music = new DP.tracks.TrackMusic(track);
    synth.startCtx = ctx.currentTime + 0.2;
    synth.nextStep = 0;
    synth.totalSteps = synth.music.totalSteps;
    synth.stepSec = synth.music.stepSec;
    const tick = () => {
      if (game.phase !== 'playing') return;
      const now = ctx.currentTime;
      const horizon = now + 0.24;
      while (synth.nextStep < synth.totalSteps) {
        const t = synth.startCtx + synth.nextStep * synth.stepSec;
        if (t > horizon) break;
        if (t >= now - 0.08) synth.music.triggerStep(synth.nextStep, Math.max(t, now), engine, synth.session);
        synth.nextStep++;
      }
    };
    synth.timer = setInterval(tick, 25);
    tick();
  }

  function musicTime() {
    if (game.song && game.song.isCustom) return audioEl ? audioEl.currentTime : 0;
    const ctx = engine && engine.ctx;
    if (!ctx || !synth.startCtx) {
      return synth.fallbackStart ? (performance.now() - synth.fallbackStart) / 1000 : Math.max(0, game.t);
    }
    return Math.max(0, ctx.currentTime - synth.startCtx);
  }

  function pauseMusic() {
    if (game.song && game.song.isCustom) { if (audioEl) audioEl.pause(); }
    else if (engine && engine.ctx && engine.ctx.state === 'running') engine.ctx.suspend().catch(() => {});
  }
  function resumeMusic() {
    if (game.song && game.song.isCustom) { if (audioEl) audioEl.play().catch(() => {}); }
    else if (engine && engine.ctx && engine.ctx.state === 'suspended') engine.ctx.resume().catch(() => {});
  }
  function stopMusic() {
    if (synth.timer) clearInterval(synth.timer);
    synth.timer = null;
    if (synth.source) {
      const src = synth.source;
      synth.source = null;
      try { src.onended = null; } catch (e) { /* ignore */ }
      if (engine && engine.ctx && engine.ctx.state === 'running') {
        // let the 30ms gain fade above finish first, then stop & disconnect the node
        setTimeout(() => { try { src.stop(); } catch (e) { /* ignore */ } try { src.disconnect(); } catch (e) { /* ignore */ } }, 420);
      } else {
        try { src.stop(); } catch (e) { /* ignore */ }
        try { src.disconnect(); } catch (e) { /* ignore */ }
      }
    }
    synth.startCtx = 0;
    synth.fallbackStart = 0;
    synth.nextStep = 0;
    if (synth.session && engine && engine.ctx) {
      const s = synth.session;
      try { s.gain.setTargetAtTime(0, engine.ctx.currentTime, 0.03); } catch (e) { /* ignore */ }
      setTimeout(() => { try { s.disconnect(); } catch (e) { /* ignore */ } }, 450);
    }
    synth.session = null;
    synth.music = null;
    if (audioEl) { try { audioEl.pause(); } catch (e) { /* ignore */ } audioEl = null; }
    if (engine && engine.ctx && engine.ctx.state === 'suspended' && game.phase !== 'paused') {
      engine.ctx.resume().catch(() => {});
    }
  }

  function playCue(grade) {
    if (!engine || !engine.ctx || engine.ctx.state !== 'running' || game.demo) return;
    if (game.song && (game.song.isCustom || game.song.isExternal)) return;
    try {
      const ctx = engine.ctx;
      const t = ctx.currentTime + 0.01;
      const notes = grade === 'perfect' ? [84, 88, 91] : grade === 'great' ? [81, 86] : [79];
      notes.forEach((m, k) => engine.pluck(t + k * 0.055, m, 0.14, 0.5, 'triangle', 3200, engine.master));
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- camera
  // Full-sensor 4:3 request: asking for 16:9 makes phones crop the sensor to a
  // narrower band, so we ask for a 4:3 (1280x960) stream and keep the contain
  // ("넓게 보기") fit so the widest possible field of view stays on screen.
  function cameraWideConstraints() {
    return { width: { ideal: 1280 }, height: { ideal: 960 }, aspectRatio: { ideal: 4 / 3 } };
  }
  function cameraAttempts() {
    const wide = cameraWideConstraints();
    const attempts = [];
    const dev = state.cameraDeviceId;
    if (dev) {
      attempts.push({ audio: false, video: Object.assign({ deviceId: { exact: dev } }, wide, { frameRate: { ideal: 30 } }) });
      attempts.push({ audio: false, video: Object.assign({ deviceId: { exact: dev } }, wide) });
      attempts.push({ audio: false, video: { deviceId: { exact: dev } } });
    }
    attempts.push({ audio: false, video: Object.assign({ facingMode: { ideal: state.facing } }, wide, { frameRate: { ideal: 30 } }) });
    attempts.push({ audio: false, video: Object.assign({ facingMode: { ideal: state.facing } }, wide) });
    attempts.push({ audio: false, video: { facingMode: { ideal: state.facing }, width: { ideal: 1280 }, height: { ideal: 960 } } });
    attempts.push({ audio: false, video: { facingMode: state.facing } });
    attempts.push({ audio: false, video: true });
    return attempts;
  }

  function activeCameraTrack() {
    try { return camStream && camStream.getVideoTracks ? camStream.getVideoTracks()[0] || null : null; } catch (e) { return null; }
  }

  // Friendly names for video inputs: 전면 / 후면 / 후면 초광각 …
  function classifyCameraDevice(label, index) {
    const s = String(label || '').toLowerCase();
    if (/ultra[\s_-]?wide|초광각|0\.5\s*x|광각/.test(s)) return '후면 초광각';
    if (/front|전면|앞|selfie|user/.test(s)) return '전면';
    if (/back|rear|후면|뒤|environment/.test(s)) return '후면';
    if (/camera2\s*0\b/.test(s)) return '후면';
    if (/camera2\s*1\b/.test(s)) return '전면';
    if (/camera2\s*\d+/.test(s)) return null;
    return null;
  }
  function cameraDisplayName() {
    const list = state.cameraDevices || [];
    if (list.length) {
      const t = activeCameraTrack();
      let id = null;
      try { id = t && t.getSettings ? t.getSettings().deviceId : null; } catch (e) { /* ignore */ }
      const cur = list.find((d) => d.deviceId && d.deviceId === id) || (state.cameraIndex >= 0 ? list[state.cameraIndex] : null);
      if (cur && cur.name) return cur.name;
    }
    return state.facing === 'user' ? '전면' : '후면';
  }
  function updateCameraLabels() {
    const name = cameraDisplayName();
    if (els.cameraLabel) els.cameraLabel.textContent = name;
    if (els.readyCamLabel) els.readyCamLabel.textContent = name;
    if (els.btnSwitchCam) els.btnSwitchCam.textContent = `📷 카메라: ${name} ↺`;
    const camBtn = els.btnCamera;
    if (camBtn) camBtn.title = `카메라: ${name} — 누르면 다음 카메라로 바꿔요`;
  }

  async function refreshCameraList() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
      const all = await navigator.mediaDevices.enumerateDevices();
      const vids = all.filter((d) => d.kind === 'videoinput');
      const t = activeCameraTrack();
      let curId = state.cameraDeviceId;
      try { if (t && t.getSettings && t.getSettings().deviceId) curId = t.getSettings().deviceId; } catch (e) { /* ignore */ }
      const hasLabels = vids.some((d) => d.label);
      const backSeen = {};
      const list = vids.map((d, i) => {
        const label = d.label || '';
        let name = classifyCameraDevice(label, i);
        if (name === '후면') {
          backSeen.back = (backSeen.back || 0) + 1;
          if (backSeen.back === 1) name = '후면';
          else if (backSeen.back === 2) name = '후면 2';
          else name = `후면 ${backSeen.back}`;
        }
        if (name === '전면') {
          backSeen.front = (backSeen.front || 0) + 1;
          if (backSeen.front === 1) name = '전면';
          else name = `전면 ${backSeen.front}`;
        }
        if (!name) {
          if (hasLabels) name = label.length > 16 ? label.slice(0, 15) + '…' : label;
          else name = !hasLabels && vids.length <= 1 ? '카메라' : `카메라 ${i + 1}`;
        }
        // Order: front → back → back ultrawide → the rest.
        let rank = 3;
        if (/^전면/.test(name)) rank = 0;
        else if (name === '후면' || /^후면 \d/.test(name)) rank = 1;
        else if (/초광각/.test(name)) rank = 2;
        return { deviceId: d.deviceId || '', label, name, rank, order: i };
      });
      list.sort((a, b) => a.rank - b.rank || a.order - b.order);
      state.cameraDevices = list;
      state.cameraHasLabels = hasLabels && list.length > 0;
      let idx = list.findIndex((d) => d.deviceId && d.deviceId === curId);
      if (idx < 0 && list.length === 1) idx = 0;
      state.cameraIndex = idx;
      updateCameraLabels();
    } catch (e) { /* enumerateDevices can be blocked — keep the facing toggle */ }
  }

  // Cycles through every available video input (전면 → 후면 → 후면 초광각 …).
  // Before camera permission is granted (no labels yet) it falls back to front/back.
  function cycleCamera() {
    const list = state.cameraDevices || [];
    // Real multi-camera cycling only once permission has revealed device labels;
    // before that (no labels yet) fall back to the logical front/back toggle.
    if (state.cameraHasLabels && list.length >= 2) {
      const next = ((state.cameraIndex < 0 ? -1 : state.cameraIndex) + 1) % list.length;
      state.cameraIndex = next;
      const d = list[next];
      if (d.deviceId) state.cameraDeviceId = d.deviceId;
      if (/전면|front/i.test(d.name + ' ' + d.label)) state.facing = 'user';
      else if (/후면|back|rear/i.test(d.name + ' ' + d.label)) state.facing = 'environment';
    } else {
      state.facing = state.facing === 'user' ? 'environment' : 'user';
      state.cameraDeviceId = null;
    }
    updateCameraLabels();
    return cameraDisplayName();
  }

  // ---- hardware zoom (ultra-wide / 광각 줌아웃) ---------------------------
  function updateZoomUI() {
    const z = state.zoom || { supported: false };
    const on = !!z.supported;
    [els.btnHudZoom, els.btnReadyZoom].forEach((b) => { if (b) b.classList.toggle('hidden', !on); });
    if (els.zoomPanel && !on) els.zoomPanel.classList.add('hidden');
    if (!on) return;
    const val = z.value != null ? z.value : z.min || 1;
    const dec = z.step && z.step < 0.1 ? 2 : 1;
    const vTxt = val.toFixed(dec) + 'x';
    const widest = z.min < 0.999 && Math.abs(val - z.min) < 0.02;
    const wideTxt = widest ? `최대 광각 ${vTxt}` : vTxt;
    if (els.btnReadyZoom) els.btnReadyZoom.textContent = `📷 화각 ${vTxt}`;
    if (els.btnHudZoom) {
      const t = els.btnHudZoom.querySelector('.zoom-text');
      if (t) t.textContent = `화각 ${vTxt}`;
      els.btnHudZoom.setAttribute('aria-label', `화각 조절 (광각 줌) — 현재 ${wideTxt}`);
      els.btnHudZoom.title = `화각 조절 (광각 줌) — 현재 ${wideTxt}`;
    }
    if (els.zoomValue) els.zoomValue.textContent = wideTxt;
    if (els.zoomRange) {
      els.zoomRange.min = String(z.min);
      els.zoomRange.max = String(z.max);
      els.zoomRange.step = String(z.step || 0.1);
      els.zoomRange.value = String(val);
    }
    if (els.zoomMinLabel) els.zoomMinLabel.textContent = z.min < 0.999 ? `최대 광각 ${z.min.toFixed(dec)}x` : `${z.min.toFixed(dec)}x`;
    if (els.zoomMaxLabel) els.zoomMaxLabel.textContent = `${z.max.toFixed(dec)}x`;
    if (els.zoomNote) {
      els.zoomNote.textContent = z.min < 0.999
        ? `이 기기는 ${z.min.toFixed(dec)}x 초광각까지 지원해요. 숫자가 작을수록 더 넓게 보여요.`
        : '숫자가 작을수록 더 넓게(광각) 보여요.';
    }
  }
  async function applyZoom(value) {
    const track = activeCameraTrack();
    const z = state.zoom || {};
    if (!track || !z.supported) return false;
    let v = Number(value);
    if (!isFinite(v)) return false;
    v = Math.max(z.min, Math.min(z.max, v));
    if (z.step && z.step > 0) v = z.min + Math.round((v - z.min) / z.step) * z.step;
    v = Math.round(v * 100) / 100;
    let ok = false;
    try { await track.applyConstraints({ advanced: [{ zoom: v }] }); ok = true; }
    catch (e1) { try { await track.applyConstraints({ zoom: v }); ok = true; } catch (e2) { ok = false; } }
    if (ok) {
      let got = v;
      try { const st = track.getSettings ? track.getSettings() : {}; if (st && st.zoom != null) got = st.zoom; } catch (e3) { /* ignore */ }
      z.value = got;
      updateZoomUI();
    }
    return ok;
  }
  function setupZoomFromTrack(track) {
    let caps = {};
    try { caps = track && track.getCapabilities ? track.getCapabilities() : {}; } catch (e) { caps = {}; }
    const zc = caps && caps.zoom;
    const supported = !!(zc && typeof zc.min === 'number' && typeof zc.max === 'number' && zc.max - zc.min > 0.001 && zc.min > 0);
    let settings = {};
    try { settings = track && track.getSettings ? track.getSettings() : {}; } catch (e) { settings = {}; }
    state.zoom = {
      supported,
      min: supported ? zc.min : 1,
      max: supported ? zc.max : 1,
      step: supported ? (zc.step || 0.1) : 0.1,
      value: supported ? (settings.zoom != null ? settings.zoom : zc.min) : 1,
      autoWide: supported && zc.min < 0.999,
    };
    updateZoomUI();
    // Ultra-wide hardware zoom-out (e.g. 0.5x/0.6x): apply the widest possible zoom automatically.
    if (supported && zc.min < 0.999) {
      return applyZoom(zc.min);
    }
    if (supported && settings.zoom != null) { state.zoom.value = settings.zoom; updateZoomUI(); }
    return Promise.resolve(true);
  }
  function toggleZoomPanel(force) {
    if (!els.zoomPanel) return;
    if (!state.zoom || !state.zoom.supported) { els.zoomPanel.classList.add('hidden'); return; }
    const show = force != null ? !!force : els.zoomPanel.classList.contains('hidden');
    els.zoomPanel.classList.toggle('hidden', !show);
    if (show) updateZoomUI();
  }

  async function startCamera() {
    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('이 브라우저는 카메라를 지원하지 않아요.');
    }
    if (!window.isSecureContext) {
      throw new Error('카메라를 쓰려면 HTTPS 주소로 열어야 해요. (GitHub Pages는 자동으로 HTTPS예요!)');
    }
    const attempts = cameraAttempts();
    let lastErr = null;
    for (const constraints of attempts) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        camStream = stream;
        video.srcObject = stream;
        try { await video.play(); } catch (e) { /* muted inline autoplay */ }
        await waitFor(() => video.readyState >= 2 && video.videoWidth > 0, 2500);
        game.cameraReady = true;
        // Device list (labels) becomes available after permission — refresh & set up zoom.
        await refreshCameraList();
        const track = activeCameraTrack();
        try { await setupZoomFromTrack(track); } catch (e) { /* zoom is optional */ }
        updateCameraLabels();
        return;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('카메라를 열 수 없어요.');
  }
  function stopCamera() {
    if (camStream) {
      try { camStream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
      camStream = null;
    }
    try { if (video && video.srcObject) video.srcObject = null; } catch (e) { /* ignore */ }
    game.cameraReady = false;
    state.zoom = { supported: false, min: 1, max: 1, step: 0.1, value: 1, autoWide: false };
    updateZoomUI();
  }
  function cameraErrorText(err) {
    const name = err && err.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return '카메라 권한이 거부됐어요. 주소창의 자물쇠/카메라 아이콘을 눌러 [카메라 허용]으로 바꾼 뒤 다시 시도해 주세요.';
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return '카메라를 찾을 수 없어요. 다른 기기나 브라우저로 열어 주세요.';
    if (name === 'NotReadableError') return '다른 앱이 카메라를 쓰고 있어요. 다른 앱을 닫고 다시 시도해 주세요.';
    return (err && err.message) || '카메라를 열지 못했어요.';
  }

  // ------------------------------------------------------- pose landmarker
  async function loadLandmarker() {
    if (landmarker) return landmarker;
    if (landmarkerPromise) return landmarkerPromise;
    landmarkerPromise = (async () => {
      const bases = [
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14',
        'https://unpkg.com/@mediapipe/tasks-vision@0.10.14',
      ];
      let vision = null, baseUsed = null, lastErr = null;
      for (const base of bases) {
        try {
          vision = await import(/* webpackIgnore: true */ base + '/vision_bundle.mjs');
          baseUsed = base;
          break;
        } catch (e) { lastErr = e; }
      }
      if (!vision) throw lastErr || new Error('AI 모델 라이브러리를 불러오지 못했어요.');
      const fileset = await vision.FilesetResolver.forVisionTasks(baseUsed + '/wasm');
      const model = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
      const makeOpts = (delegate) => ({
        baseOptions: { modelAssetPath: model, delegate },
        runningMode: 'VIDEO',
        numPoses: 3,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputSegmentationMasks: false,
      });
      let lm = null;
      try {
        lm = await vision.PoseLandmarker.createFromOptions(fileset, makeOpts('GPU'));
      } catch (e) {
        lm = await vision.PoseLandmarker.createFromOptions(fileset, makeOpts('CPU'));
      }
      landmarker = lm;
      return lm;
    })();
    try {
      return await landmarkerPromise;
    } catch (e) {
      landmarkerPromise = null;
      throw e;
    }
  }

  function runDetection() {
    if (!landmarker || game.demo) return;
    if (!video || video.readyState < 2 || !video.videoWidth) return;
    const now = performance.now();
    // Throttle MediaPipe inference to ~16fps (55~65ms interval) instead of every frame;
    // canvas rendering/animations still run at 60fps. Cuts mobile CPU load & heat a lot.
    if (now - game.lastDetect < DETECT_INTERVAL_MS || video.currentTime === game.lastVideoTime) return;
    game.lastDetect = now;
    game.lastVideoTime = video.currentTime;
    try {
      const res = landmarker.detectForVideo(video, now);
      game.detected = { landmarks: (res && res.landmarks) || [], time: now };
    } catch (e) { /* sporadic detection errors are ignored */ }
  }

  // ----------------------------------------------------- zone assignment
  function assignZones(poses, N) {
    const zones = new Array(N).fill(null);
    if (!poses || !poses.length) return zones;
    const items = [];
    for (let i = 0; i < poses.length; i++) {
      const lm = poses[i];
      if (!lm || lm.length < 29) continue;
      const cx = ((1 - lm[11].x) + (1 - lm[12].x) + (1 - lm[23].x) + (1 - lm[24].x)) / 4;
      const vis = [(lm[11].visibility == null ? 1 : lm[11].visibility), (lm[12].visibility == null ? 1 : lm[12].visibility),
        (lm[23].visibility == null ? 1 : lm[23].visibility), (lm[24].visibility == null ? 1 : lm[24].visibility)].reduce((a, b) => a + b, 0);
      if (cx < -0.2 || cx > 1.2 || vis < 1.0) continue;
      items.push({ lm, cx });
    }
    if (!items.length) return zones;
    if (N === 1) {
      zones[0] = items.reduce((a, b) => (Math.abs(a.cx - 0.5) <= Math.abs(b.cx - 0.5) ? a : b));
      return zones;
    }
    const pool = items.slice().sort((a, b) => Math.abs(a.cx - 0.5) - Math.abs(b.cx - 0.5)).slice(0, 6);
    const limit = 0.5 / N + 0.15;
    const emptyPenalty = 0.5 / N + 0.05;
    const centers = Array.from({ length: N }, (_, i) => (i + 0.5) / N);
    let best = null, bestCost = Infinity;
    const used = new Array(pool.length).fill(false);
    const cur = new Array(N).fill(null);
    const rec = (zi, cost) => {
      if (cost >= bestCost) return;
      if (zi === N) { bestCost = cost; best = cur.slice(); return; }
      cur[zi] = null;
      rec(zi + 1, cost + emptyPenalty);
      for (let k = 0; k < pool.length; k++) {
        if (used[k]) continue;
        const d = Math.abs(pool[k].cx - centers[zi]);
        if (d > limit) continue;
        used[k] = true; cur[zi] = pool[k];
        rec(zi + 1, cost + d);
        used[k] = false;
      }
      cur[zi] = null;
    };
    rec(0, 0);
    return best || zones;
  }

  // -------------------------------------------------------- game lifecycle
  function makePlayers(n) {
    return Array.from({ length: n }, (_, i) => ({
      idx: i, score: 0, combo: 0, maxCombo: 0,
      counts: { perfect: 0, great: 0, good: 0, nice: 0, miss: 0 },
      slot: { acc: 0, w: 0 },
      accPct: 0, liveMatch: false, lastGrade: null,
    }));
  }

  function setLoading(on, text, pct, sub) {
    if (!on) { els.loadingOverlay.classList.add('hidden'); return; }
    els.loadingOverlay.classList.remove('hidden');
    els.loadingCard.classList.remove('error');
    els.loadingSpinner.style.display = '';
    els.loadingActions.classList.add('hidden');
    if (text) els.loadingText.textContent = text;
    if (sub) els.loadingSub.textContent = sub;
    if (pct != null) els.loadingBarFill.style.width = pct + '%';
  }
  function hideLoading() { els.loadingOverlay.classList.add('hidden'); }
  function showLoadingError(title, sub) {
    els.loadingOverlay.classList.remove('hidden');
    els.loadingCard.classList.add('error');
    els.loadingSpinner.style.display = 'none';
    els.loadingText.textContent = title;
    els.loadingSub.textContent = sub;
    els.loadingActions.classList.remove('hidden');
  }

  function openStageUI() {
    showScreen('stage');
    els.pauseOverlay.classList.add('hidden');
    els.countdown.classList.add('hidden');
    buildStageUI();
  }

  function buildStageUI() {
    const n = state.playerCount;
    const song = game.song;
    els.hudEmoji.textContent = song.emoji || '🎵';
    els.hudTitle.textContent = song.isExternal ? `${song.title} 🔇 ${song.bpm}BPM` : song.title;
    els.recSpeed.textContent = state.tlSpeed + '배속';
    els.recFrames.textContent = '0';
    els.hudTime.textContent = '0:00 / ' + fmtTime(song.duration);
    els.hudProgressFill.style.width = '0%';
    els.zoneLabels.style.setProperty('--n', n);
    els.zoneLabels.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const d = document.createElement('div');
      d.className = 'zone-chip' + (game.demo ? '' : ' dim');
      d.dataset.p = i;
      d.style.setProperty('--pc', PLAYER_COLORS[i].hex);
      d.textContent = PLAYER_COLORS[i].name;
      els.zoneLabels.appendChild(d);
    }
    els.playersBar.style.setProperty('--n', n);
    els.playersBar.innerHTML = '';
    els.panels = [];
    for (let i = 0; i < n; i++) {
      const d = document.createElement('div');
      d.className = 'player-panel';
      d.dataset.p = i;
      d.style.setProperty('--pc', PLAYER_COLORS[i].hex);
      d.innerHTML =
        `<div class="pp-top"><span class="pp-badge">${PLAYER_COLORS[i].name}</span><span class="pp-acc">0%</span><span class="pp-judge"></span></div>` +
        `<div class="pp-warn" hidden></div>` +
        `<div class="pp-score">0</div><div class="pp-combo"></div>`;
      els.playersBar.appendChild(d);
      els.panels.push({ root: d, score: d.querySelector('.pp-score'), combo: d.querySelector('.pp-combo'), judge: d.querySelector('.pp-judge'), acc: d.querySelector('.pp-acc'), warn: d.querySelector('.pp-warn') });
    }
    els.poseTotal.textContent = game.timeline.blocks.length;
    updatePoseCard(0);
  }

  // ---------------------------------------------------- coach cards (1~3 coaches)
  function dancerSVG(routineId, phase, playerIdx) {
    return DP.poses.dancerSVG(routineId, phase, { player: playerIdx, live: true });
  }
  function routineOf(blk, i) {
    return DP.poses.ROUTINE_BY_ID[blk.routines[i]] || DP.poses.ROUTINES[0];
  }
  function modeTag(blk) {
    return blk.mode === 'point' ? '🔥 포인트!' : blk.mode === 'relay' ? '🔁 릴레이!' : '🤝 칼군무';
  }
  function modeText(blk, multi) {
    if (blk.mode === 'point') return '🔥 포인트 구간 — 각자 다른 안무!';
    if (blk.mode === 'relay') return '🔁 릴레이 구간 — 번갈아 박자 율동!';
    return multi ? '🤝 칼군무 구간 — 다 같이 같은 안무!' : '🕺 연속 안무';
  }

  function singleCardHTML(rt, idx, total, blk) {
    return (
      `<div class="pose-head">` +
        `<span class="pose-index">안무 <b>${idx + 1}</b>/${total}</span>` +
        `<span class="pose-hint">${escapeHtml(blk.sectionLabel)} · ${rt.beats}박 율동</span>` +
      `</div>` +
      `<div class="pose-main">` +
        `<div class="pose-stick live">${dancerSVG(rt.id, 0, 0)}</div>` +
        `<div class="pose-title-wrap">` +
          `<div class="pose-emoji">${rt.emoji}</div>` +
          `<div class="pose-name">${escapeHtml(rt.name)}</div>` +
          `<div class="coach-move-tag">🎵 박자에 맞춰 계속 춤춰요!</div>` +
          `<div class="coach-subhint">${escapeHtml(rt.hint)}</div>` +
        `</div>` +
      `</div>`
    );
  }

  function multiCardHTML(rt, blk, pIdx) {
    return (
      `<div class="coach-top">` +
        `<span class="coach-badge">${PLAYER_COLORS[pIdx].name}</span>` +
        `<span class="coach-tag">${modeTag(blk)}</span>` +
      `</div>` +
      `<div class="coach-figure live">${dancerSVG(rt.id, 0, pIdx)}</div>` +
      `<div class="coach-pose">` +
        `<span class="coach-emoji">${rt.emoji}</span>` +
        `<span class="coach-name">${escapeHtml(rt.name)}</span>` +
      `</div>`
    );
  }

  function renderNextCard(nb, multi) {
    const n = state.playerCount;
    if (!multi) {
      const rt = routineOf(nb, 0);
      els.nextBody.innerHTML =
        `<div class="next-stick">${dancerSVG(rt.id, 0.3, 0)}</div>` +
        `<span class="next-emoji">${rt.emoji}</span>` +
        `<span class="next-name">${escapeHtml(rt.name)}</span>`;
      return;
    }
    let html = '';
    for (let i = 0; i < n; i++) {
      const rt = routineOf(nb, i);
      html += `<div class="next-coach" data-p="${i}" style="--pc:${PLAYER_COLORS[i].hex}">` +
        `<span class="nc-badge">${PLAYER_COLORS[i].name}</span>` +
        `<span class="nc-emoji">${rt.emoji}</span>` +
        `<span class="nc-name">${escapeHtml(rt.name)}</span></div>`;
    }
    els.nextBody.innerHTML = `<div class="next-coaches">${html}</div>`;
  }

  function updatePoseCard(idx) {
    const blocks = game.timeline.blocks;
    const blk = blocks[idx];
    if (!blk) return;
    const n = state.playerCount;
    const multi = n > 1;
    const wrap = els.coachCards;
    wrap.innerHTML = '';
    wrap.classList.toggle('multi', multi);
    wrap.classList.toggle('single', !multi);
    wrap.style.setProperty('--n', n);
    els.coachPanel.classList.toggle('multi', multi);
    els.poseCount.textContent = idx + 1;
    els.poseTotal.textContent = blocks.length;
    els.coachMode.dataset.mode = blk.mode || 'sync';
    els.coachMode.dataset.short = `${blk.sectionLabel}·${blk.mode === 'point' ? '🔥포인트' : blk.mode === 'relay' ? '🔁릴레이' : (multi ? '🤝칼군무' : '🕺안무')}`;
    els.coachMode.textContent = multi ? `${blk.sectionLabel} · ${modeText(blk, multi)}` : `${blk.sectionLabel} · ${blk.beats}박 연속 안무`;
    game.coachLive = [];
    const nowMs = performance.now();
    const animFor = (pi) => {
      if (!game.coachAnims) game.coachAnims = [];
      return game.coachAnims[pi] || (game.coachAnims[pi] = DP.poses.makeIdolAnimator(pi));
    };
    if (!multi) {
      const rt = routineOf(blk, 0);
      const card = document.createElement('div');
      card.className = 'pose-card coach-card single live-card';
      card.dataset.p = '0';
      card.style.setProperty('--pose-color', '#ff5fa2');
      card.style.setProperty('--pc', PLAYER_COLORS[0].hex);
      card.innerHTML = singleCardHTML(rt, idx, blocks.length, blk);
      wrap.appendChild(card);
      void card.offsetWidth;
      card.classList.add('flip-in');
      const anim = animFor(0);
      DP.poses.idolAnimatorSetRoutine(anim, rt.id, nowMs);
      game.coachLive.push({ el: card.querySelector('.pose-stick.live'), playerIdx: 0, routineId: rt.id, blockIdx: idx, anim, parts: null });
    } else {
      for (let i = 0; i < n; i++) {
        const rt = routineOf(blk, i);
        const card = document.createElement('div');
        card.className = 'coach-card multi live-card' + (blk.mode === 'point' ? ' point' : '') + (blk.mode === 'relay' ? ' relay' : '');
        card.dataset.p = i;
        card.style.setProperty('--pose-color', PLAYER_COLORS[i].hex);
        card.style.setProperty('--pc', PLAYER_COLORS[i].hex);
        card.innerHTML = multiCardHTML(rt, blk, i);
        wrap.appendChild(card);
        void card.offsetWidth;
        card.classList.add('flip-in');
        const anim = animFor(i);
        DP.poses.idolAnimatorSetRoutine(anim, rt.id, nowMs);
        game.coachLive.push({ el: card.querySelector('.coach-figure.live'), playerIdx: i, routineId: rt.id, blockIdx: idx, anim, parts: null });
      }
    }
    els.poseTimerFill.style.width = '100%';
    const nb = blocks[idx + 1];
    if (nb) {
      els.nextCard.classList.remove('hidden');
      renderNextCard(nb, multi);
    } else {
      els.nextCard.classList.add('hidden');
    }
  }

  // Live dancer painting: runs on EVERY requestAnimationFrame (60fps). Each frame
  // samples the routine rig, passes it through the animator (cubic crossfade on
  // routine change + frame-rate independent smoothing + landing cushion +
  // hair/cloth follow-through) and updates the persistent SVG rig in place.
  function resetAnimStats() {
    animStats.frames = 0; animStats.times = []; animStats.transitions = 0;
    animStats.lastStepDeg = 0; animStats.maxStepDeg = 0; animStats.transitionMaxStepDeg = 0;
  }
  function paintCoachDancers(t, force) {
    const live = game.coachLive;
    if (!live || !live.length) return;
    const blk = game.timeline && game.timeline.blocks[game.blockIdx];
    if (!blk) return;
    const now = performance.now();
    game.lastDancerPaint = now;
    animStats.frames++;
    animStats.times.push(now);
    if (animStats.times.length > 120) animStats.times.shift();
    let frameStep = 0, inTrans = false;
    for (const c of live) {
      if (!c.el) continue;
      const ph = DP.tracks.routinePhaseAt(game.song, blk, c.playerIdx, t);
      const target = DP.poses.routineRig(c.routineId, ph);
      if (!c.anim) {
        c.anim = DP.poses.makeIdolAnimator(c.playerIdx);
        DP.poses.idolAnimatorSetRoutine(c.anim, c.routineId, now);
      }
      if (!c.parts || c.parts.el !== c.el || !c.parts.svg || c.parts.svg.parentNode !== c.el) {
        c.parts = DP.poses.attachIdol(c.el, c.playerIdx, { joints: DP.poses.routineJoints(c.routineId, ph) });
      }
      if (c.parts) {
        const out = DP.poses.idolAnimatorStep(c.anim, target, now, { phase: ph, time: t });
        DP.poses.poseIdol(c.parts, out.geom, out.meta);
        if (c.anim.inTrans) inTrans = true;
        if (c.anim.lastStepDeg > frameStep) frameStep = c.anim.lastStepDeg;
      }
    }
    animStats.lastStepDeg = frameStep;
    if (frameStep > animStats.maxStepDeg) animStats.maxStepDeg = frameStep;
    if (inTrans && frameStep > animStats.transitionMaxStepDeg) animStats.transitionMaxStepDeg = frameStep;
  }

  // ------------------------------------------------------- ready overlay
  let readyResolver = null;
  const ready = { allReady: false, lastNote: null };

  function waitForReadyChoice() {
    return new Promise((resolve) => { readyResolver = resolve; });
  }
  function resolveReady(choice) {
    if (game.phase !== 'ready') return;
    const r = readyResolver;
    readyResolver = null;
    if (r) r(choice);
  }
  function hideReadyOverlay() {
    els.readyOverlay.classList.add('hidden');
    els.screenStage.classList.remove('ready-mode');
  }

  function showReadyOverlay() {
    const n = state.playerCount;
    const song = game.song;
    ready.allReady = false;
    ready.lastNote = null;
    els.readyOverlay.classList.remove('hidden');
    els.screenStage.classList.add('ready-mode');
    els.readyCard.classList.toggle('demo', !!game.demo);
    els.readyKicker.textContent = game.demo
      ? '🎮 데모 모드 준비 완료!'
      : (song && song.isExternal ? '📺 외부 노래 모드 준비 완료!' : '📷 카메라 준비 완료!');
    els.readyTitle.textContent = game.demo
      ? '카메라 없이 데모로 체험해요!'
      : (n === 1 ? '1P 구역에 서 주세요!' : `${n}명 모두 각자 구역에 서 주세요!`);
    els.readySub.textContent = game.demo
      ? '댄스 코치·점수·타임랩스 전체 흐름을 카메라 없이 체험할 수 있어요.'
      : (song && song.isExternal
        ? `TV·다른 기기에서 노래를 재생할 준비가 되면 [댄스 시작!]을 눌러 주세요. (무음 · ${song.bpm} BPM)`
        : '카메라 화면을 보며 각 구역에 서 주세요. 모두 인식되면 [댄스 시작!] 버튼이 켜져요.');
    els.readyBadges.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const d = document.createElement('div');
      d.className = 'ready-badge';
      d.dataset.p = i;
      d.style.setProperty('--pc', PLAYER_COLORS[i].hex);
      d.innerHTML =
        `<span class="rb-pill">${PLAYER_COLORS[i].name}</span>` +
        `<span class="rb-state">확인 중…</span>` +
        `<span class="rb-icon">⏳</span>`;
      els.readyBadges.appendChild(d);
    }
    els.btnDanceStart.disabled = true;
    els.btnDanceStart.classList.remove('armed');
    els.btnReadyDemo.classList.toggle('hidden', !!game.demo);
    els.btnStartAnyway.classList.toggle('hidden', !!game.demo);
    if (els.btnReadyCam) els.btnReadyCam.classList.toggle('hidden', !!game.demo);
    if (game.demo && els.zoomPanel) els.zoomPanel.classList.add('hidden');
    els.readyWaitNote.textContent = game.demo ? '준비 중…' : '카메라 화면을 확인하는 중…';
    refreshReadyMusicNote(song);
    updateReadyStatus();
  }

  function setReadyBadge(el, on, pIdx) {
    if (!el) return;
    const key = (on ? '1' : '0') + (game.demo ? 'd' : 'c');
    if (el.dataset.on === key) return;
    el.dataset.on = key;
    el.classList.toggle('ok', on);
    el.querySelector('.rb-state').textContent = on
      ? (game.demo ? '데모 준비 완료' : '인식 완료')
      : '구역에 서 주세요…';
    el.querySelector('.rb-icon').textContent = on ? '✅' : '⏳';
  }

  function updateReadyStatus() {
    if (game.phase !== 'ready') return;
    const n = state.playerCount;
    let z;
    if (game.demo) {
      z = new Array(n).fill(true);
    } else {
      z = assignZones(game.detected.landmarks, n);
      game.zones = z;
    }
    let ok = 0;
    for (let i = 0; i < n; i++) {
      const on = !!z[i];
      if (on) ok++;
      setReadyBadge(els.readyBadges.children[i], on, i);
    }
    const chips = els.zoneLabels.children;
    for (let i = 0; i < chips.length; i++) chips[i].classList.toggle('dim', !z[i]);
    const allReady = ok === n;
    const note = allReady
      ? (game.demo ? '🎉 데모 준비 완료!' : '🎉 모두 인식됐어요!')
      : `${n - ok}명 더 인식되면 시작할 수 있어요`;
    if (allReady !== ready.allReady || note !== ready.lastNote) {
      ready.allReady = allReady;
      ready.lastNote = note;
      els.btnDanceStart.disabled = !allReady;
      els.btnDanceStart.classList.toggle('armed', allReady);
      els.readyWaitNote.textContent = note;
      els.readyWaitNote.classList.toggle('ok', allReady);
    }
  }

  async function startGame(track) {
    if (['loading', 'ready', 'countdown', 'playing', 'paused'].includes(game.phase)) return;
    game.finishToken = (game.finishToken || 0) + 1; // invalidate any pending timelapse build
    if (game.tlUrl) { try { URL.revokeObjectURL(game.tlUrl); } catch (e) { /* ignore */ } game.tlUrl = null; }
    if (game.timelapse) { try { game.timelapse.stop(); } catch (e) { /* ignore */ } game.timelapse = null; }
    game.song = track;
    game.demo = false;
    prepareTrackAudio(track); // start off-line pre-render right away (finishes during camera/AI load & ready wait)
    game.timeline = DP.tracks.buildChoreoTimeline(track, state.playerCount);
    game.players = makePlayers(state.playerCount);
    game.blockIdx = -1; game.blockFinalized = true; game.slotIdx = -1; game._slotKey = ''; game._finalizedKey = ''; game.coachLive = []; game.coachAnims = []; resetAnimStats(); game.demoLms = [];
    game.t = 0; game.lastT = 0;
    game.zones = []; game.zoneMatch = []; game.zoneFlash = []; game.particles = []; game.demoPlan = [];
    game.detected = { landmarks: [], time: 0 };
    game.lastDetect = 0; game.lastVideoTime = -1;
    game.phase = 'loading';
    ensureEngineInGesture(); // must run inside the click gesture
    openStageUI();
    hideReadyOverlay();
    setLoading(true, '카메라를 준비하고 있어요…', 12, '카메라 권한 팝업이 나오면 [허용]을 눌러 주세요!');
    await nextTick();
    try {
      await startCamera();
    } catch (err) {
      game.phase = 'error';
      console.warn('camera failed', err);
      showLoadingError('😢 카메라를 켤 수 없어요', cameraErrorText(err));
      return;
    }
    if (game.phase !== 'loading') return;
    setLoading(true, 'AI 댄스 코치를 불러오는 중…', 55, '처음 한 번만 불러오면 금방 준비돼요!');
    try {
      await loadLandmarker();
    } catch (err) {
      game.phase = 'error';
      console.warn('landmarker failed', err);
      showLoadingError('😢 AI 댄스 코치를 불러오지 못했어요', '인터넷 연결을 확인한 뒤 다시 시도해 주세요. 데모 모드로도 체험해 볼 수 있어요!');
      return;
    }
    if (game.phase !== 'loading') return;
    setLoading(true, '카메라 준비 완료!', 100, '잠시만요…');
    await sleep(160);
    if (game.phase !== 'loading') return;
    hideLoading();
    // Do NOT start yet: wait on the ready overlay until everyone is recognised
    // and the user presses [댄스 시작!].
    game.phase = 'ready';
    game.detected = { landmarks: [], time: 0 };
    showReadyOverlay();
    const choice = await waitForReadyChoice();
    hideReadyOverlay();
    if (choice === 'home') { quitToHome(); return; }
    if (choice === 'demo') { stopCamera(); await startDemo(); return; }
    if (game.phase !== 'ready') return;
    await ensureAudioReady();
    if (game.phase !== 'ready') return;
    game.phase = 'countdown';
    await runCountdown();
    if (game.phase !== 'countdown') return;
    beginPlay();
  }

  async function startDemo() {
    const track = state.selectedTrack || DP.tracks.TRACKS[0];
    if (!state.selectedTrack) selectTrack(track);
    if (game.tlUrl) { try { URL.revokeObjectURL(game.tlUrl); } catch (e) { /* ignore */ } game.tlUrl = null; }
    game.song = track;
    game.demo = true;
    prepareTrackAudio(track);
    game.timeline = DP.tracks.buildChoreoTimeline(track, state.playerCount);
    game.players = makePlayers(state.playerCount);
    game.blockIdx = -1; game.blockFinalized = true; game.slotIdx = -1; game._slotKey = ''; game._finalizedKey = ''; game.coachLive = []; game.coachAnims = []; resetAnimStats(); game.demoLms = [];
    game.t = 0; game.lastT = 0;
    game.zones = []; game.zoneMatch = []; game.zoneFlash = []; game.particles = []; game.demoPlan = [];
    game.detected = { landmarks: [], time: 0 };
    game.phase = 'ready';
    ensureEngineInGesture();
    openStageUI();
    hideLoading();
    showReadyOverlay();
    const choice = await waitForReadyChoice();
    hideReadyOverlay();
    if (choice === 'home' || game.phase !== 'ready') { if (choice === 'home') quitToHome(); return; }
    await ensureAudioReady();
    if (game.phase !== 'ready') return;
    game.phase = 'countdown';
    await runCountdown();
    if (game.phase !== 'countdown') return;
    beginPlay();
  }

  function runCountdown() {
    return new Promise((resolve) => {
      const el = els.countdown;
      el.classList.remove('hidden');
      const steps = ['3', '2', '1', '시작! 🎉'];
      const show = (k) => {
        el.textContent = steps[k];
        el.classList.remove('pop');
        void el.offsetWidth;
        el.classList.add('pop');
        if (k < steps.length - 1) setTimeout(() => show(k + 1), 750);
        else setTimeout(() => { el.classList.add('hidden'); resolve(); }, 700);
      };
      show(0);
    });
  }

  function beginPlay() {
    game.phase = 'playing';
    game.blockIdx = -1; game.blockFinalized = true; game.slotIdx = -1; game._slotKey = ''; game._finalizedKey = '';
    game.t = 0; game.lastT = 0;
    game.detected = { landmarks: [], time: 0 };
    game.lastDetect = 0; game.lastVideoTime = -1;
    game.zoneFlash = []; game.particles = []; game.zoneMatch = [];
    for (const p of game.players) { p.slot = { acc: 0, w: 0 }; p.liveMatch = false; p.accPct = 0; }
    const interval = state.tlSpeed === 8 ? 250 : 133;
    els.recFrames.textContent = '0';
    game.timelapse = new DP.timelapse.TimelapseRecorder(els.tlCanvas, {
      intervalMs: interval,
      onFrame: (n) => { els.recFrames.textContent = String(n); },
    });
    game.timelapse.start(drawTimelapseFrame);
    startMusic(game.song);
    requestWakeLock();
    startBlock(0);
    updateScorePanels();
  }

  function startBlock(idx) {
    game.blockIdx = idx;
    game.blockFinalized = false;
    game.slotIdx = -1;
    game._slotKey = '';
    const blk = game.timeline.blocks[idx];
    for (const p of game.players) { p.slot = { acc: 0, w: 0 }; p.liveMatch = false; }
    updatePoseCard(idx);
    // Draw the first frame of the new routine immediately (beat phase starts at 0,
    // relay blocks offset each player by a fraction of the cycle).
    if (blk) paintCoachDancers(blk.start, true);
  }

  // Demo mode: synthetic landmarks that really follow the target routine,
  // with a tiny bit of wobble per player skill so scores feel alive.
  function demoLandmarksFor(i, blk, t) {
    const n = state.playerCount;
    const ph = DP.tracks.routinePhaseAt(game.song, blk, i, t);
    const skill = DEMO_SKILLS[i % DEMO_SKILLS.length];
    return DP.poses.routineLandmarks(blk.routines[i], ph, i, n, { skill, time: t, lag: (1 - skill) * 0.02 });
  }

  function updateZones(t) {
    const n = state.playerCount;
    if (!game.zoneMatch) game.zoneMatch = [];
    const blk = game.timeline.blocks[game.blockIdx];
    if (!blk) return;
    const diff = game.song.difficulty || 2;
    const tolScale = diff === 1 ? 1.28 : diff === 3 ? 1.0 : 1.14;
    if (game.demo) {
      if (!game.demoLms) game.demoLms = new Array(n).fill(null);
      const aspect = 16 / 9;
      for (let i = 0; i < n; i++) {
        const ph = DP.tracks.routinePhaseAt(game.song, blk, i, t);
        const lm = demoLandmarksFor(i, blk, t);
        game.demoLms[i] = lm;
        const r = DP.poses.evaluateRoutine(blk.routines[i], ph, lm, aspect, { tolScale });
        game.zoneMatch[i] = { matched: r.accuracy >= 0.58, score: r.accuracy, pct: r.pct, bodyVisible: r.bodyVisible !== false, warn: r.warn || '' };
      }
      return;
    }
    const z = assignZones(game.detected.landmarks, n);
    game.zones = z;
    const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
    for (let i = 0; i < n; i++) {
      const item = z[i];
      if (!item) { game.zoneMatch[i] = { matched: false, score: 0, pct: 0, bodyVisible: false, warn: '' }; continue; }
      const ph = DP.tracks.routinePhaseAt(game.song, blk, i, t);
      const r = DP.poses.evaluateRoutine(blk.routines[i], ph, item.lm, aspect, { tolScale });
      game.zoneMatch[i] = { matched: r.accuracy >= 0.58, score: r.accuracy, pct: r.pct, bodyVisible: r.bodyVisible !== false, warn: r.warn || '' };
    }
    const chips = els.zoneLabels.children;
    for (let i = 0; i < chips.length; i++) chips[i].classList.toggle('dim', !z[i]);
  }

  function updateGame(t) {
    const blocks = game.timeline.blocks;
    const dur = game.song.duration;
    if (t > dur) t = dur;
    let dt = t - game.lastT;
    if (dt < 0) dt = 0;
    if (dt > 0.15) dt = 0.15;
    game.lastT = t;
    game.t = t;

    // block transition: grade the last open slot of the previous block first
    while (game.blockIdx + 1 < blocks.length && t >= blocks[game.blockIdx + 1].start - 0.0001) {
      if (game.blockIdx >= 0 && !game.blockFinalized) finalizeSlot();
      startBlock(game.blockIdx + 1);
    }
    const blk = blocks[game.blockIdx];
    if (!blk) return;
    const slotSec = (blk.beatSec || 60 / game.song.bpm) * 2;

    if (!game.blockFinalized) {
      const slotNow = Math.min(blk.slots - 1, Math.max(0, Math.floor((t - blk.start) / slotSec + 1e-6)));
      if (slotNow !== game.slotIdx) {
        if (game.slotIdx >= 0) finalizeSlot();
        game.slotIdx = slotNow;
        game._slotKey = blk.index + ':' + slotNow;
      }
      const fresh = game.demo ? true : (game.detected.time && performance.now() - game.detected.time < 420);
      const w = fresh ? dt : 0;
      for (let i = 0; i < state.playerCount; i++) {
        const p = game.players[i];
        const zm = game.zoneMatch[i] || { matched: false, score: 0, pct: 0 };
        p.liveMatch = !!zm.matched;
        p.accPct = zm.pct || 0;
        if (w > 0) { p.slot.acc += (zm.score || 0) * w; p.slot.w += w; }
        const panel = els.panels[i];
        if (panel) {
          panel.root.classList.toggle('matching', p.liveMatch);
          const txt = p.accPct + '%';
          if (panel.acc && panel.acc.textContent !== txt) panel.acc.textContent = txt;
          // Face-only guard: show a short hint so the player steps back.
          const warnTxt = zm.bodyVisible === false && zm.warn ? zm.warn : '';
          if (panel.warn) {
            if (panel.warn.textContent !== warnTxt) panel.warn.textContent = warnTxt;
            panel.warn.hidden = !warnTxt;
          }
          panel.root.classList.toggle('arms-hidden', !!warnTxt);
        }
      }
      const frac = Math.min(1, Math.max(0, (t - blk.start) / (blk.end - blk.start)));
      els.poseTimerFill.style.width = (100 * (1 - frac)).toFixed(1) + '%';
    }
    paintCoachDancers(t);
    els.hudProgressFill.style.width = Math.min(100, (t / dur) * 100).toFixed(1) + '%';
    els.hudTime.textContent = fmtTime(Math.min(t, dur)) + ' / ' + fmtTime(dur);
    if (t >= dur - 0.01) {
      if (!game.blockFinalized) finalizeSlot();
      game.blockFinalized = true;
      finishGame('complete');
    }
  }

  function gradeFromAccuracy(acc, coverage, diff) {
    // Kid-friendly thresholds; coverage guards against missing camera frames
    // (keeps kids from being punished for a dropped frame).
    const cov = Math.min(1, coverage / 0.55);
    const a = Math.max(0, Math.min(1, acc)) * (0.62 + 0.38 * cov) * (diff === 1 ? 1.06 : 1);
    if (a >= GRADE_CUTS.perfect) return 'perfect';
    if (a >= GRADE_CUTS.great) return 'great';
    if (a >= GRADE_CUTS.good) return 'good';
    if (a >= GRADE_CUTS.nice) return 'nice';
    return 'miss';
  }

  // Called at the end of every 2-beat slot (and on block / song end).
  function finalizeSlot() {
    const blk = game.timeline.blocks[game.blockIdx];
    if (!blk) return;
    const key = blk.index + ':' + Math.max(0, game.slotIdx);
    if (game._finalizedKey === key) return;
    game._finalizedKey = key;
    const slotSec = (blk.beatSec || 60 / game.song.bpm) * 2;
    const diff = game.song.difficulty || 2;
    const diffMult = 1 + (diff - 1) * 0.15;
    for (let i = 0; i < state.playerCount; i++) {
      const p = game.players[i];
      const coverage = p.slot.w / Math.max(0.01, slotSec);
      const acc = p.slot.w > 0 ? p.slot.acc / p.slot.w : 0;
      const grade = gradeFromAccuracy(acc, coverage, diff);
      const info = GRADE_INFO[grade];
      p.counts[grade]++;
      if (grade === 'miss') {
        p.combo = 0;
      } else {
        p.combo++;
        if (p.combo > p.maxCombo) p.maxCombo = p.combo;
        const bonus = Math.min(p.combo - 1, 15) * 20;
        p.score += Math.round(info.base * diffMult) + bonus;
      }
      p.lastGrade = grade;
      p.lastAcc = Math.round(acc * 100);
      p.liveMatch = false;
      p.slot = { acc: 0, w: 0 };
      onJudgment(i, grade);
    }
    updateScorePanels();
  }

  function updateScorePanels() {
    for (let i = 0; i < state.playerCount; i++) {
      const p = game.players[i];
      const panel = els.panels[i];
      if (!panel) continue;
      panel.score.textContent = fmtNum(p.score);
      panel.combo.textContent = p.combo > 0 ? `🔥 ${p.combo}콤보` : '';
    }
  }

  function onJudgment(i, grade) {
    const info = GRADE_INFO[grade];
    const panel = els.panels[i];
    if (panel) {
      panel.judge.textContent = info.label;
      panel.judge.dataset.grade = grade;
      panel.root.dataset.grade = grade;
      panel.root.classList.remove('judge-pop');
      void panel.root.offsetWidth;
      panel.root.classList.add('judge-pop');
    }
    game.zoneFlash[i] = { grade, at: performance.now(), pct: game.players[i].lastAcc };
    spawnParticles(i, grade);
    if (grade !== 'miss') playCue(grade);
  }

  function spawnParticles(i, grade) {
    if (grade === 'miss') return;
    const canvas = els.stageCanvas;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw || !ch) return;
    const r = stageRect(cw, ch);
    const cx = r.dx + (r.dw * (i + 0.5)) / state.playerCount;
    const cy = r.dy + r.dh * 0.45;
    const count = grade === 'perfect' ? 34 : grade === 'great' ? 22 : grade === 'good' ? 12 : 8;
    const palette = ['#ffd60a', '#ff5fa2', '#2ec5ff', '#7c5cff', '#4ade80', '#ffffff'];
    for (let k = 0; k < count; k++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = 120 + Math.random() * 260;
      game.particles.push({
        x: cx, y: cy, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 120,
        life: 0, max: 0.7 + Math.random() * 0.5, size: 4 + Math.random() * 5,
        color: palette[Math.floor(Math.random() * palette.length)],
        rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12,
      });
    }
  }

  function togglePause(p) {
    if (p) {
      if (game.phase !== 'playing') return;
      game.phase = 'paused';
      pauseMusic();
      if (game.timelapse) game.timelapse.pause();
      els.pauseOverlay.classList.remove('hidden');
      els.btnSwitchCam.classList.toggle('hidden', game.demo);
    } else {
      if (game.phase !== 'paused') return;
      els.pauseOverlay.classList.add('hidden');
      game.phase = 'playing';
      game.lastT = musicTime();
      resumeMusic();
      if (game.timelapse) game.timelapse.resume();
    }
  }

  async function switchCameraInGame() {
    if (game.demo) return;
    const prevFacing = state.facing;
    const prevDevice = state.cameraDeviceId;
    const prevIndex = state.cameraIndex;
    cycleCamera();
    try {
      els.loadingOverlay.classList.remove('hidden');
      els.loadingCard.classList.remove('error');
      els.loadingSpinner.style.display = '';
      els.loadingActions.classList.add('hidden');
      els.loadingText.textContent = '카메라를 바꾸는 중…';
      els.loadingSub.textContent = '';
      await startCamera();
      hideLoading();
    } catch (e) {
      state.facing = prevFacing;
      state.cameraDeviceId = prevDevice;
      state.cameraIndex = prevIndex;
      updateCameraLabels();
      try { state.cameraDeviceId = null; await startCamera(); } catch (e2) { /* ignore */ }
      hideLoading();
      showToast('카메라를 바꾸지 못했어요. 이전 카메라로 계속해요.');
    }
  }

  function quitToHome() {
    game.finishToken = (game.finishToken || 0) + 1; // invalidate any pending timelapse build
    if (game.timelapse) { try { game.timelapse.stop(); } catch (e) { /* ignore */ } }
    stopMusic();
    releaseWakeLock();
    stopCamera();
    els.pauseOverlay.classList.add('hidden');
    els.loadingOverlay.classList.add('hidden');
    hideReadyOverlay();
    els.countdown.classList.add('hidden');
    readyResolver = null;
    game.phase = 'idle';
    showScreen('home');
  }
  function goHome() {
    if (game.phase === 'playing') return; // use pause -> quit while playing
    quitToHome();
  }

  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator) game.wakeLock = await navigator.wakeLock.request('screen');
    } catch (e) { /* ignore */ }
  }
  function releaseWakeLock() {
    try { if (game.wakeLock) game.wakeLock.release(); } catch (e) { /* ignore */ }
    game.wakeLock = null;
  }

  async function finishGame(reason) {
    if (game.phase !== 'playing' && game.phase !== 'paused') return;
    if (!game.blockFinalized && game.slotIdx >= 0) finalizeSlot();
    game.blockFinalized = true;
    const token = (game.finishToken = (game.finishToken || 0) + 1);
    game.phase = 'finishing';
    els.pauseOverlay.classList.add('hidden');
    stopMusic();
    releaseWakeLock();
    const tl = game.timelapse;
    let frameCount = 0;
    if (tl) frameCount = tl.stop();
    stopCamera();
    const stamp = timestampForName(new Date());
    showResult(reason, frameCount);
    if (!tl || frameCount === 0) {
      els.tlStatus.textContent = '녹화된 장면이 없어서 타임랩스를 만들지 못했어요.';
      if (token === game.finishToken) game.phase = 'result';
      return;
    }
    els.tlProgressWrap.classList.remove('hidden');
    els.tlProgressFill.style.width = '0%';
    els.tlStatus.textContent = `타임랩스 영상을 만드는 중… (${frameCount}컷)`;
    const meta = await tl.buildVideo({
      fps: 30,
      onProgress: (p) => { if (token === game.finishToken) els.tlProgressFill.style.width = (p * 100).toFixed(0) + '%'; },
    });
    if (token !== game.finishToken || state.screen !== 'result') return; // user left or restarted
    if (meta && meta.blob && meta.blob.size > 0) {
      if (game.tlUrl) { try { URL.revokeObjectURL(game.tlUrl); } catch (e) { /* ignore */ } }
      game.tlUrl = URL.createObjectURL(meta.blob);
      game.tlFilename = `dance-timelapse-${stamp}.webm`;
      els.tlVideo.src = game.tlUrl;
      fixWebmDuration(els.tlVideo);
      els.tlPlaceholder.classList.add('hidden');
      els.btnDownload.href = game.tlUrl;
      els.btnDownload.download = game.tlFilename;
      els.btnDownload.classList.remove('disabled');
      els.btnDownload.setAttribute('aria-disabled', 'false');
      const secs = (frameCount / 30).toFixed(1);
      const mb = (meta.blob.size / (1024 * 1024)).toFixed(1);
      els.tlStatus.textContent = `✅ 타임랩스 완성! ${secs}초 영상 · ${mb}MB · ${state.tlSpeed}배속 (${frameCount}컷)`;
      els.tlProgressWrap.classList.add('hidden');
    } else {
      els.tlProgressWrap.classList.add('hidden');
      els.tlStatus.textContent = '😢 이 브라우저에서는 타임랩스 영상을 만들 수 없어요. (Chrome 최신 버전을 사용해 주세요)';
    }
    game.phase = 'result';
  }

  // MediaRecorder WebM has no duration in its header; nudge Chrome to scan it
  // so the preview shows a real length and can loop.
  function fixWebmDuration(v) {
    try {
      const trySeek = () => {
        if (isFinite(v.duration) && v.duration > 0) return;
        const onDc = () => {
          if (isFinite(v.duration) && v.duration > 0) {
            v.removeEventListener('durationchange', onDc);
            setTimeout(() => { try { v.currentTime = 0; } catch (e) { /* ignore */ } }, 30);
          }
        };
        v.addEventListener('durationchange', onDc);
        try { v.currentTime = 1e7; } catch (e) { /* ignore */ }
        setTimeout(() => { try { if (v.currentTime > 1e6) v.currentTime = 0; } catch (e) { /* ignore */ } }, 1500);
      };
      if (v.readyState >= 1) setTimeout(trySeek, 50);
      else v.addEventListener('loadedmetadata', trySeek, { once: true });
    } catch (e) { /* ignore */ }
  }

  function praiseWord(rank) {
    return rank === 0 ? '1등! 🎉' : rank === 1 ? '2등! 👏' : '3등! 💪';
  }

  function showResult(reason, frameCount) {
    showScreen('result');
    const song = game.song;
    els.resultTitle.textContent = reason === 'complete' ? '🎉 춤 완료! 멋졌어요!' : '🎉 오늘의 춤 기록!';
    els.resultSong.textContent = `${song.emoji || '🎵'} ${song.title}${song.isExternal ? ` (${song.bpm} BPM · 무음)` : ''} · ${fmtTime(song.duration)} · 타임랩스 ${state.tlSpeed}배속`;
    const ranked = game.players.map((p, i) => ({ p, i })).sort((a, b) => b.p.score - a.p.score || a.i - b.i);
    const medals = ['🥇', '🥈', '🥉'];
    els.podium.innerHTML = '';
    ranked.forEach(({ p, i }, rank) => {
      const c = p.counts;
      const row = document.createElement('div');
      row.className = 'rank-row' + (rank === 0 ? ' first' : '');
      row.dataset.p = i;
      row.style.setProperty('--pc', PLAYER_COLORS[i].hex);
      row.innerHTML =
        `<div class="rank-medal">${state.playerCount === 1 ? '🌟' : (medals[rank] || '🎖️')}</div>` +
        `<div class="rank-main"><div class="rank-name"><span class="rank-badge">${PLAYER_COLORS[i].name}</span>${state.playerCount === 1 ? '오늘의 주인공!' : praiseWord(rank)}</div>` +
        `<div class="rank-stats"><span>💖 PERFECT ${c.perfect}</span><span>✨ GREAT ${c.great}</span><span>👍 GOOD ${c.good}</span><span>✅ NICE ${c.nice || 0}</span><span>💪 아쉬움 ${c.miss}</span><span>🔥 최고 ${p.maxCombo}콤보</span></div></div>` +
        `<div class="rank-score">${fmtNum(p.score)}<small>점</small></div>`;
      els.podium.appendChild(row);
    });
    const total = Math.max(1, game.players.reduce((s, p) => s + p.counts.perfect + p.counts.great + p.counts.good + p.counts.nice + p.counts.miss, 0) / Math.max(1, game.players.length));
    const best = ranked[0].p;
    const ratio = (best.counts.perfect + best.counts.great * 0.7 + best.counts.good * 0.4 + (best.counts.nice || 0) * 0.2) / total;
    els.resultPraise.textContent =
      ratio >= 0.8 ? '춤신춤왕! 🏆 온몸이 음악이에요!' :
      ratio >= 0.6 ? '완전 멋져요! 🌟 박자 감각 최고!' :
      ratio >= 0.35 ? '신나게 잘 춤췄어요! 🎉' : '다음엔 더 잘할 수 있어요! 💪';

    try { els.tlVideo.pause(); } catch (e) { /* ignore */ }
    els.tlVideo.removeAttribute('src');
    try { els.tlVideo.load(); } catch (e) { /* ignore */ }
    els.tlPlaceholder.classList.remove('hidden');
    els.btnDownload.classList.add('disabled');
    els.btnDownload.setAttribute('aria-disabled', 'true');
    els.btnDownload.href = '#';
    els.btnDownload.download = 'dance-timelapse.webm';
    els.tlStatus.textContent = '타임랩스 영상을 만드는 중…';
    els.tlProgressWrap.classList.add('hidden');
    if (els.resultScroll) els.resultScroll.scrollTop = 0;
  }

  // -------------------------------------------------------------- stage draw
  // Fits a video frame of vw×vh pixels into a cw×ch stage box.
  //   contain (🔍 넓게 보기): whole camera frame visible, letterboxed/pillarboxed
  //   cover   (🖼 꽉 채우기): fills the box completely, cropping equally on both sides
  // Skeletons, zone dividers and zone chips all use this SAME rect, so overlay
  // coordinates stay aligned with the actual displayed video in both modes.
  function computeVideoRect(cw, ch, vw, vh, fit) {
    if (!(cw > 0 && ch > 0)) return { dx: 0, dy: 0, dw: 0, dh: 0 };
    if (!(vw > 0 && vh > 0)) return { dx: 0, dy: 0, dw: cw, dh: ch };
    const s = fit === 'cover' ? Math.max(cw / vw, ch / vh) : Math.min(cw / vw, ch / vh);
    const dw = vw * s, dh = vh * s;
    return { dx: (cw - dw) / 2, dy: (ch - dh) / 2, dw, dh };
  }

  function stageRect(cw, ch) {
    const hasVideo = !game.demo && video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
    const fit = state.fitMode === 'cover' ? 'cover' : 'contain';
    if (!hasVideo) return { dx: 0, dy: 0, dw: cw, dh: ch, hasVideo: false, fit };
    const rect = computeVideoRect(cw, ch, video.videoWidth, video.videoHeight, fit);
    return Object.assign(rect, { hasVideo: true, fit });
  }

  // Positions the DOM zone chips over the VISIBLE part of the video rect (letterbox-aware).
  function updateZoneOverlayLayout(cw, ch, r) {
    const x = Math.max(0, r.dx);
    const y = Math.max(0, r.dy);
    const w = Math.max(0, Math.min(cw, r.dx + r.dw) - x);
    const h = Math.max(0, Math.min(ch, r.dy + r.dh) - y);
    const key = Math.round(cw) + ',' + Math.round(ch) + ',' + Math.round(r.dx) + ',' + Math.round(r.dy) + ',' + Math.round(r.dw) + ',' + Math.round(r.dh) + ',' + r.fit;
    if (game._zlKey !== key) {
      game._zlKey = key;
      els.zoneLabels.style.setProperty('--zl-x', x.toFixed(1) + 'px');
      els.zoneLabels.style.setProperty('--zl-y', y.toFixed(1) + 'px');
      els.zoneLabels.style.setProperty('--zl-w', w.toFixed(1) + 'px');
      els.zoneLabels.style.setProperty('--zl-h', h.toFixed(1) + 'px');
    }
    const letterboxY = r.hasVideo && r.fit === 'contain' && r.dh < ch * 0.82;
    els.screenStage.classList.toggle('letterbox-y', !!letterboxY);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawSkeleton(ctx, lm, r, color, weight) {
    const X = (k) => r.dx + (1 - lm[k].x) * r.dw;
    const Y = (k) => r.dy + lm[k].y * r.dh;
    ctx.save();
    ctx.strokeStyle = color; ctx.fillStyle = color;
    ctx.lineWidth = weight || 4;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.shadowColor = color; ctx.shadowBlur = 10;
    ctx.beginPath();
    for (const [a, b] of POSE_CONN) { ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); }
    ctx.stroke();
    const joints = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
    for (const j of joints) {
      ctx.beginPath();
      ctx.arc(X(j), Y(j), j === 15 || j === 16 ? 5.6 : 3.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawPartyBackdrop(ctx, w, h, ts, showText) {
    const t = ts / 1000;
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#3a1c8a'); g.addColorStop(0.35, '#7b2fd0'); g.addColorStop(0.65, '#d83aa8'); g.addColorStop(1, '#ff8a3d');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    const blobs = [['#ff5fa2', 0.25, 0.3, 0.34], ['#2ec5ff', 0.75, 0.35, 0.32], ['#ffd60a', 0.5, 0.75, 0.3]];
    blobs.forEach(([c, bx, by, br], i) => {
      const x = w * (bx + Math.sin(t * 0.7 + i * 2) * 0.08);
      const y = h * (by + Math.cos(t * 0.9 + i) * 0.06);
      const rg = ctx.createRadialGradient(x, y, 0, x, y, Math.min(w, h) * br);
      rg.addColorStop(0, c + 'cc'); rg.addColorStop(1, c + '00');
      ctx.fillStyle = rg; ctx.fillRect(0, 0, w, h);
    });
    const n = 26;
    const s = Math.max(3, Math.min(w, h) * 0.014);
    for (let i = 0; i < n; i++) {
      const seed = i * 137.5;
      const x = ((Math.sin(seed) * 0.5 + 0.5) * w + t * (40 + (i % 5) * 20)) % w;
      const y = ((Math.cos(seed * 1.3) * 0.5 + 0.5) * h + t * (30 + (i % 3) * 22)) % h;
      ctx.fillStyle = ['#ffd60a', '#ff5fa2', '#2ec5ff', '#ffffff'][i % 4];
      ctx.globalAlpha = 0.75;
      ctx.fillRect(x, y, s, s * (i % 2 ? 1 : 2));
    }
    ctx.globalAlpha = 1;
    if (showText) {
      ctx.save();
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const m = Math.min(w, h);
      ctx.font = `700 ${Math.round(Math.max(13, m * 0.024))}px "Noto Sans KR", sans-serif`;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 8;
      ctx.fillText(w < 900 ? '🎮 데모 모드' : '🎮 데모 모드 · 카메라 없이 체험 중', 14, Math.min(h * 0.1, 76) + 16);
      ctx.restore();
    }
  }

  function drawDemoZones(ctx, r, ts) {
    // Kept for reference only: demo mode now draws real dancing skeletons (game.demoLms).
    void ctx; void r; void ts;
  }

  function drawParticles(ctx, ts) {
    if (!game.particles.length) return;
    const dt = Math.min(0.05, Math.max(0, (ts - (game._lastParticleTs || ts)) / 1000));
    game._lastParticleTs = ts;
    const arr = game.particles;
    for (let k = arr.length - 1; k >= 0; k--) {
      const p = arr[k];
      p.life += dt;
      if (p.life >= p.max) { arr.splice(k, 1); continue; }
      p.vy += 520 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      const a = 1 - p.life / p.max;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
      ctx.restore();
    }
  }

  function renderStage(ts) {
    const canvas = els.stageCanvas;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw || !ch) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(cw * dpr), H = Math.round(ch * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = '#140a2e';
    ctx.fillRect(0, 0, cw, ch);
    const r = stageRect(cw, ch);
    updateZoneOverlayLayout(cw, ch, r);
    if (r.hasVideo) {
      ctx.save();
      ctx.translate(cw, 0); ctx.scale(-1, 1);
      ctx.drawImage(video, r.dx, r.dy, r.dw, r.dh);
      ctx.restore();
    } else {
      drawPartyBackdrop(ctx, cw, ch, ts, true);
    }
    const n = state.playerCount;
    if (n > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 2; ctx.setLineDash([10, 10]);
      for (let i = 1; i < n; i++) {
        const x = r.dx + (r.dw * i) / n;
        ctx.beginPath(); ctx.moveTo(x, r.dy); ctx.lineTo(x, r.dy + r.dh); ctx.stroke();
      }
      ctx.restore();
    }
    for (let i = 0; i < n; i++) {
      const p = game.players[i];
      if (p && p.liveMatch && game.phase === 'playing') {
        const pulse = 0.55 + 0.35 * Math.sin(ts / 110);
        ctx.save();
        ctx.globalAlpha = pulse;
        ctx.strokeStyle = PLAYER_COLORS[i].hex;
        ctx.lineWidth = 5;
        ctx.shadowColor = PLAYER_COLORS[i].hex; ctx.shadowBlur = 26;
        const zx = r.dx + (r.dw * i) / n;
        roundRect(ctx, zx + 4, r.dy + 4, r.dw / n - 8, r.dh - 8, 18);
        ctx.stroke();
        ctx.restore();
      }
    }
    if (!game.demo) {
      const zones = game.zones || [];
      const assigned = new Set();
      // Keep skeletons inside the visible video rect (letterbox bars stay clean).
      const clipVideo = r.hasVideo;
      if (clipVideo) {
        const vx = Math.max(0, r.dx), vy = Math.max(0, r.dy);
        const vw = Math.max(0, Math.min(cw, r.dx + r.dw) - vx);
        const vh = Math.max(0, Math.min(ch, r.dy + r.dh) - vy);
        ctx.save();
        ctx.beginPath(); ctx.rect(vx, vy, vw, vh); ctx.clip();
      }
      for (let i = 0; i < zones.length; i++) {
        if (!zones[i]) continue;
        assigned.add(zones[i].lm);
        drawSkeleton(ctx, zones[i].lm, r, PLAYER_COLORS[i].hex, 4.2);
      }
      const lmList = game.detected.landmarks || [];
      for (const lm of lmList) {
        if (!assigned.has(lm)) drawSkeleton(ctx, lm, r, 'rgba(255,255,255,0.45)', 2.4);
      }
      if (clipVideo) ctx.restore();
    } else {
      // Demo mode: the demo skeletons really dance along with the coach routine.
      const dlms = game.demoLms || [];
      const clipVideo = r.hasVideo;
      if (clipVideo) {
        const vx = Math.max(0, r.dx), vy = Math.max(0, r.dy);
        const vw = Math.max(0, Math.min(cw, r.dx + r.dw) - vx);
        const vh = Math.max(0, Math.min(ch, r.dy + r.dh) - vy);
        ctx.save(); ctx.beginPath(); ctx.rect(vx, vy, vw, vh); ctx.clip();
      }
      for (let i = 0; i < n; i++) {
        if (dlms[i]) drawSkeleton(ctx, dlms[i], r, PLAYER_COLORS[i].hex, 4.2);
      }
      if (clipVideo) ctx.restore();
    }
    // judgment stamp text near each zone
    const now = performance.now();
    for (let i = 0; i < n; i++) {
      const f = game.zoneFlash[i];
      if (!f) continue;
      const age = now - f.at;
      if (age > 1100) continue;
      const info = GRADE_INFO[f.grade];
      const cx = r.dx + (r.dw * (i + 0.5)) / n;
      // portrait: coaches fill the top, so show the stamp in the open middle area
      const cy = r.dy + r.dh * (ch > cw ? 0.54 : 0.3);
      const prog = age / 1100;
      const scale = prog < 0.2 ? 0.6 + (prog / 0.2) * 0.6 : 1.1 - prog * 0.15;
      ctx.save();
      ctx.globalAlpha = prog > 0.7 ? 1 - (prog - 0.7) / 0.3 : 1;
      ctx.translate(cx, cy);
      ctx.scale(scale, scale);
      const portrait = ch > cw;
      ctx.font = `700 ${Math.round(Math.min(58, Math.max(24, cw / (portrait ? 14.5 : 12))))}px "Jua", "Noto Sans KR", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(20,8,45,0.85)'; ctx.lineJoin = 'round';
      ctx.strokeText(info.label, 0, 0);
      ctx.fillStyle = info.color;
      ctx.fillText(info.label, 0, 0);
      if (f.pct != null) {
        const py = Math.round(Math.min(34, Math.max(18, cw / 22)));
        ctx.font = `800 ${Math.round(Math.min(28, Math.max(15, cw / 34)))}px "Noto Sans KR", sans-serif`;
        ctx.lineWidth = 5;
        const accTxt = `정확도 ${f.pct}%`;
        ctx.strokeText(accTxt, 0, py);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(accTxt, 0, py);
      }
      ctx.restore();
    }
    drawParticles(ctx, ts);
  }

  // ------------------------------------------------------------ time-lapse
  function drawTimelapseFrame(ctx, w, h) {
    const song = game.song;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!game.demo && video.readyState >= 2 && vw && vh) {
      const s = Math.max(w / vw, h / vh);
      const dw = vw * s, dh = vh * s;
      const dx = (w - dw) / 2, dy = (h - dh) / 2;
      ctx.save();
      ctx.translate(w, 0); ctx.scale(-1, 1);
      ctx.drawImage(video, dx, dy, dw, dh);
      ctx.restore();
    } else {
      drawPartyBackdrop(ctx, w, h, performance.now(), false);
      // Demo mode: keep the dancing demo skeletons in the time-lapse frames too.
      const dlms = game.demoLms || [];
      for (let i = 0; i < dlms.length; i++) {
        if (dlms[i]) drawSkeleton(ctx, dlms[i], { dx: 0, dy: 0, dw: w, dh: h }, PLAYER_COLORS[i].hex, 5);
      }
    }
    const t = Math.min(game.t, song.duration);
    // top progress bar
    const pr = Math.max(0, Math.min(1, t / song.duration));
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fillRect(0, 0, w, 6);
    ctx.fillStyle = '#ffd60a';
    ctx.fillRect(0, 0, w * pr, 6);
    // bottom gradient + watermark
    const grad = ctx.createLinearGradient(0, h - 70, 0, h);
    grad.addColorStop(0, 'rgba(20,8,45,0)');
    grad.addColorStop(1, 'rgba(20,8,45,0.8)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, h - 70, w, 70);
    ctx.save();
    ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = 'rgba(0,0,0,0.65)'; ctx.shadowBlur = 6;
    ctx.font = 'bold 24px "Jua", "Noto Sans KR", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(`${song.emoji || '🎵'} ${song.title}${song.isExternal ? ' ' + song.bpm + 'BPM' : ''}`, 16, h - 32);
    ctx.font = 'bold 14px "Noto Sans KR", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillText(`${fmtDate(new Date())} · 타임랩스 ${state.tlSpeed}배속 · ${state.playerCount}명`, 16, h - 11);
    ctx.textAlign = 'right';
    ctx.font = 'bold 16px "Noto Sans KR", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillText(`${fmtTime(t)} / ${fmtTime(song.duration)}`, w - 16, 32);
    if (game.demo) {
      ctx.textAlign = 'left';
      ctx.font = 'bold 13px "Noto Sans KR", sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText('DEMO', 16, 32);
    }
    ctx.restore();
    // little score ticker
    if (game.players && game.players.length) {
      ctx.save();
      ctx.textAlign = 'right';
      ctx.font = 'bold 15px "Noto Sans KR", sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      let txt = game.players.map((p) => `${PLAYER_COLORS[p.idx].name} ${fmtNum(p.score)}`).join('  ·  ');
      ctx.fillText(txt, w - 16, 56);
      ctx.restore();
    }
  }

  // ------------------------------------------------------------------ loop
  function loop(ts) {
    requestAnimationFrame(loop);
    if (state.screen !== 'stage') return;
    if (game.phase === 'playing') {
      runDetection();
      const t = musicTime();
      updateZones(t);
      updateGame(t);
      if (state.screen !== 'stage' || game.phase !== 'playing') { renderStage(ts); return; }
    } else if (game.phase === 'ready') {
      runDetection();
      updateReadyStatus();
    } else if (game.phase === 'countdown' || game.phase === 'loading') {
      runDetection();
    }
    renderStage(ts);
  }

  // ------------------------------------------------------------------ init
  function init() {
    cacheEls();
    video = els.camVideo;
    initHome();
    // The first vocal song is selected by default (every song in the list is vocal).
    if (!state.selectedTrack && DP.tracks.TRACKS.length) state.selectedTrack = DP.tracks.TRACKS[0];
    renderTracks();
    requestAnimationFrame(loop);
  }

  window.DanceParty = {
    state, game,
    get tracks() { return DP.tracks.TRACKS; },
    get landmarker() { return landmarker; },
    startGame, startDemo, finishGame, goHome, selectTrack, selectExternal, makeExternalTrack,
    assignZones,
    debug: {
      finish: () => finishGame('early'),
      beginPlay,
      musicTime,
      setScreen: showScreen,
      resolveReady,
      updateReadyStatus,
      computeVideoRect,
      stageRect,
      toggleFitMode,
      setFitMode: (m) => { state.fitMode = m === 'cover' ? 'cover' : 'contain'; updateFitUI(); },
      toggleFullscreen,
      updateFullscreenUI,
      prepareTrackAudio,
      validateAudioBuffer,
      getPreparedAudio,
      getPreparedCount: () => preparedBuffers.size,
      clearPrepared: () => preparedBuffers.clear(),
      showReadyOverlay,
      hideReadyOverlay,
      updateZoneOverlayLayout,
      updateZones,
      updateGame,
      paintCoachDancers,
      resetAnimStats,
      getAnimStats: () => {
        const times = animStats.times || [];
        const span = times.length > 1 ? times[times.length - 1] - times[0] : 0;
        const fps = span > 0 ? ((times.length - 1) * 1000) / span : 0;
        const avgIntervalMs = times.length > 1 ? span / (times.length - 1) : 0;
        return {
          frames: animStats.frames, fps: Math.round(fps * 10) / 10, avgIntervalMs: Math.round(avgIntervalMs * 100) / 100,
          transitions: animStats.transitions, lastStepDeg: Math.round(animStats.lastStepDeg * 100) / 100,
          maxStepDeg: Math.round(animStats.maxStepDeg * 100) / 100,
          transitionMaxStepDeg: Math.round(animStats.transitionMaxStepDeg * 100) / 100,
          coachAnimators: (game.coachAnims || []).map((a) => ({ player: a.player, transitions: a.transitions, maxStepDeg: Math.round(a.maxStepDeg * 100) / 100, transitionMaxStep: Math.round(a.lastTransitionMaxStep * 100) / 100, inTransition: !!a.inTransition, expr: a.expr, cushion: Math.round((a.cushion || 0) * 100) / 100 })),
        };
      },
      // camera helpers (unit-testable in the console)
      cameraAttempts,
      classifyCameraDevice,
      cycleCamera,
      refreshCameraList,
      updateCameraLabels,
      getZoomState: () => Object.assign({}, state.zoom),
      applyZoom,
      toggleZoomPanel,
      _setupZoomFromTrack: setupZoomFromTrack,
      _updateZoomUI: updateZoomUI,
      _setCamStreamForTest: (stream) => { camStream = stream; },
      _resetZoom: () => { state.zoom = { supported: false, min: 1, max: 1, step: 0.1, value: 1, autoWide: false }; updateZoomUI(); },
      finalizeSlot,
      gradeFromAccuracy,
      demoLandmarksFor,
      synth,
      DETECT_INTERVAL_MS,
      PRERENDER_SAMPLE_RATE,
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
