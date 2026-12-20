/* Dance Party - original Web Audio dance tracks (31 synth songs incl. 4 K-POP style) + 20 Korean vocal dance songs (MP3) + multi-coach choreography mapping */
(function () {
  'use strict';
  const DP = (window.DP = window.DP || {});

  // ------------------------------------------------------------ utilities
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const MAJOR = [0, 2, 4, 5, 7, 9, 11];

  function degreeToMidi(key, deg, oct) {
    const o = Math.floor(deg / 7);
    const i = ((deg % 7) + 7) % 7;
    return key + 12 * (oct + o) + MAJOR[i];
  }

  // ------------------------------------------------------- vocal songs (MP3)
  // Original Korean-lyric dance songs with real vocals, generated for this game.
  // `durationSec` is the exact length reported when the song was generated.
  // They are fetched + decoded into an AudioBuffer at play time (audioUrl); the
  // synth fields below are only used as a fallback if the MP3 cannot be loaded.
  const VOCAL_TRACKS_RAW = [
    { title: '스타 라이트', emoji: '🌟', style: 'kpop', bpm: 120, difficulty: 1, key: 64, prog: [1, 5, 6, 4], seed: 901, target: 50, tag: 'K-POP', audioUrl: 'assets/songs/vocal-kpop-star.mp3', hasVocals: true, durationSec: 121 },
    { title: '해피 점프', emoji: '🎉', style: 'bubble', bpm: 124, difficulty: 1, key: 65, prog: [1, 4, 5, 4], seed: 902, target: 50, tag: '치어풀', audioUrl: 'assets/songs/vocal-happy-jump.mp3', hasVocals: true, durationSec: 120 },
    { title: '네온 디스코', emoji: '🪩', style: 'disco', bpm: 118, difficulty: 2, key: 62, prog: [1, 6, 4, 5], seed: 903, target: 52, tag: '디스코', audioUrl: 'assets/songs/vocal-neon-disco.mp3', hasVocals: true, durationSec: 118 },
    { title: '썸머 파티', emoji: '🏖️', style: 'tropical', bpm: 115, difficulty: 1, key: 63, prog: [1, 5, 6, 4], seed: 904, target: 54, tag: '트로피컬', audioUrl: 'assets/songs/vocal-summer-party.mp3', hasVocals: true, durationSec: 121 },
    { title: '일렉트로 펀', emoji: '⚡', style: 'synthpop', bpm: 126, difficulty: 2, key: 66, prog: [6, 4, 1, 5], seed: 905, target: 50, tag: '일렉트로', audioUrl: 'assets/songs/vocal-electro-fun.mp3', hasVocals: true, durationSec: 120 },
    { title: '하트 시그널', emoji: '💖', style: 'kpop', bpm: 122, difficulty: 1, key: 64, prog: [1, 5, 6, 4], seed: 906, target: 50, tag: 'K-POP 아이돌', audioUrl: 'assets/songs/vocal-06-heart-signal.mp3', hasVocals: true, durationSec: 120 },
    { title: '무지개 하이틴', emoji: '🌈', style: 'bubble', bpm: 128, difficulty: 1, key: 65, prog: [1, 4, 5, 4], seed: 907, target: 50, tag: '하이틴 댄스', audioUrl: 'assets/songs/vocal-07-rainbow-highteen.mp3', hasVocals: true, durationSec: 120 },
    { title: '레트로 선데이', emoji: '📼', style: 'synthpop', bpm: 116, difficulty: 2, key: 62, prog: [6, 4, 1, 5], seed: 908, target: 52, tag: '뉴트로 신스팝', audioUrl: 'assets/songs/vocal-08-retro-sunday.mp3', hasVocals: true, durationSec: 120 },
    { title: '부기 나이트', emoji: '🕺', style: 'disco', bpm: 118, difficulty: 2, key: 60, prog: [1, 6, 4, 5], seed: 909, target: 52, tag: '펑크 디스코', audioUrl: 'assets/songs/vocal-09-bogie-night.mp3', hasVocals: true, durationSec: 118 },
    { title: '별빛 하우스', emoji: '🪩', style: 'disco', bpm: 124, difficulty: 2, key: 63, prog: [1, 5, 6, 4], seed: 910, target: 50, tag: '하우스 댄스', audioUrl: 'assets/songs/vocal-10-starlight-house.mp3', hasVocals: true, durationSec: 120 },
    { title: '고 고 치어', emoji: '📣', style: 'bubble', bpm: 132, difficulty: 1, key: 67, prog: [1, 4, 5, 4], seed: 911, target: 48, tag: '치어리딩 팝', audioUrl: 'assets/songs/vocal-11-go-go-cheer.mp3', hasVocals: true, durationSec: 120 },
    { title: '썸머탐', emoji: '🏝️', style: 'tropical', bpm: 104, difficulty: 1, key: 61, prog: [1, 5, 6, 4], seed: 912, target: 54, tag: '썸머 레게톤', audioUrl: 'assets/songs/vocal-12-summertam.mp3', hasVocals: true, durationSec: 120 },
    { title: '네온 시티', emoji: '🌃', style: 'synthpop', bpm: 112, difficulty: 2, key: 65, prog: [6, 4, 1, 5], seed: 913, target: 54, tag: '시티팝 댄스', audioUrl: 'assets/songs/vocal-13-neon-city.mp3', hasVocals: true, durationSec: 121 },
    { title: '키즈 파티', emoji: '🎈', style: 'bubble', bpm: 130, difficulty: 1, key: 64, prog: [1, 4, 5, 4], seed: 914, target: 48, tag: '키즈 파티', audioUrl: 'assets/songs/vocal-14-kids-party.mp3', hasVocals: true, durationSec: 120 },
    { title: '스타 러시', emoji: '🚀', style: 'synthpop', bpm: 128, difficulty: 2, key: 66, prog: [6, 4, 1, 5], seed: 915, target: 50, tag: '일렉트로 하우스', audioUrl: 'assets/songs/vocal-15-star-rush.mp3', hasVocals: true, durationSec: 120 },
    { title: '점핑 점핑', emoji: '💜', style: 'kpop', bpm: 126, difficulty: 2, key: 63, prog: [1, 6, 4, 5], seed: 916, target: 50, tag: 'K-POP 아이돌', audioUrl: 'assets/songs/vocal-16-jumping-jumping.mp3', hasVocals: true, durationSec: 118 },
    { title: '러브 레시피', emoji: '🍓', style: 'bubble', bpm: 120, difficulty: 1, key: 66, prog: [1, 5, 6, 4], seed: 917, target: 50, tag: '하이틴 댄스', audioUrl: 'assets/songs/vocal-17-love-recipe.mp3', hasVocals: true, durationSec: 116 },
    { title: '펑키 타운', emoji: '🎷', style: 'funk', bpm: 114, difficulty: 2, key: 61, prog: [1, 6, 4, 5], seed: 918, target: 54, tag: '펑크 디스코', audioUrl: 'assets/songs/vocal-18-funky-town.mp3', hasVocals: true, durationSec: 120 },
    { title: '썸 쿨 하우스', emoji: '💫', style: 'disco', bpm: 122, difficulty: 2, key: 60, prog: [1, 4, 5, 4], seed: 919, target: 52, tag: '하우스 댄스', audioUrl: 'assets/songs/vocal-19-some-cool-house.mp3', hasVocals: true, durationSec: 120 },
    { title: '파이팅! 챔피언', emoji: '🏆', style: 'kpop', bpm: 134, difficulty: 3, key: 68, prog: [1, 4, 5, 4], seed: 920, target: 48, tag: '치어리딩 응원가', audioUrl: 'assets/songs/vocal-20-fighting-champion.mp3', hasVocals: true, durationSec: 120 },
  ];

  // ------------------------------------------------------------ track list
  // style: bubble | disco | tropical | chiptune | synthpop | funk | kpop
  // prog: chord scale-degrees (1..7), 4-bar loop
  const RAW_TRACKS = [
    { title: '해피 바나나', emoji: '🍌', style: 'bubble', bpm: 104, difficulty: 1, key: 60, prog: [1, 5, 6, 4], seed: 101, target: 50, tag: '버블팝' },
    { title: '햇살 팝콘', emoji: '🍿', style: 'bubble', bpm: 112, difficulty: 1, key: 62, prog: [1, 4, 5, 4], seed: 102, target: 48, tag: '버블팝' },
    { title: '딸기 솜사탕', emoji: '🍓', style: 'bubble', bpm: 118, difficulty: 1, key: 65, prog: [1, 6, 4, 5], seed: 103, target: 50, tag: '버블팝' },
    { title: '슈가 러시', emoji: '🍬', style: 'chiptune', bpm: 126, difficulty: 1, key: 63, prog: [1, 5, 6, 4], seed: 104, target: 46, tag: '칩튠' },
    { title: '무지개 질주', emoji: '🌈', style: 'synthpop', bpm: 122, difficulty: 1, key: 66, prog: [6, 4, 1, 5], seed: 105, target: 52, tag: '신스팝' },
    { title: '피치 소다', emoji: '🍑', style: 'tropical', bpm: 108, difficulty: 1, key: 61, prog: [1, 5, 6, 4], seed: 106, target: 54, tag: '트로피컬' },
    { title: '토끼 점프', emoji: '🐰', style: 'bubble', bpm: 132, difficulty: 1, key: 64, prog: [1, 4, 1, 5], seed: 107, target: 46, tag: '버블팝' },
    { title: '레몬 파티', emoji: '🍋', style: 'funk', bpm: 116, difficulty: 1, key: 66, prog: [1, 5, 6, 4], seed: 108, target: 50, tag: '펑키' },
    { title: '아이돌 컴백', emoji: '💗', style: 'kpop', bpm: 122, difficulty: 1, key: 64, prog: [1, 5, 6, 4], seed: 109, target: 50, tag: 'K-POP' },

    { title: '별빛 디스코', emoji: '🌟', style: 'disco', bpm: 114, difficulty: 2, key: 62, prog: [1, 6, 4, 5], seed: 201, target: 52, tag: '디스코' },
    { title: '멜론 급행', emoji: '🍈', style: 'synthpop', bpm: 128, difficulty: 2, key: 60, prog: [6, 4, 1, 5], seed: 202, target: 54, tag: '신스팝' },
    { title: '젤리 비트', emoji: '🍮', style: 'chiptune', bpm: 134, difficulty: 2, key: 65, prog: [1, 5, 6, 4], seed: 203, target: 48, tag: '칩튠' },
    { title: '코코넛 룸바', emoji: '🥥', style: 'tropical', bpm: 110, difficulty: 2, key: 63, prog: [1, 3, 4, 5], seed: 204, target: 58, tag: '트로피컬' },
    { title: '네온 캔디', emoji: '🍭', style: 'synthpop', bpm: 124, difficulty: 2, key: 66, prog: [6, 4, 1, 5], seed: 205, target: 52, tag: '신스팝' },
    { title: '핑크 레모네이드', emoji: '🍹', style: 'disco', bpm: 120, difficulty: 2, key: 64, prog: [1, 5, 6, 4], seed: 206, target: 54, tag: '디스코' },
    { title: '우주 유영', emoji: '🪐', style: 'tropical', bpm: 106, difficulty: 2, key: 62, prog: [1, 6, 4, 5], seed: 207, target: 60, tag: '트로피컬' },
    { title: '쿵쿵쿵 비트', emoji: '🥁', style: 'funk', bpm: 118, difficulty: 2, key: 60, prog: [1, 4, 5, 4], seed: 208, target: 52, tag: '펑키' },
    { title: '반짝반짝 댄스', emoji: '✨', style: 'disco', bpm: 126, difficulty: 2, key: 65, prog: [1, 6, 4, 5], seed: 209, target: 50, tag: '디스코' },
    { title: '파인애플 크루', emoji: '🍍', style: 'bubble', bpm: 130, difficulty: 2, key: 66, prog: [1, 5, 6, 4], seed: 210, target: 46, tag: '버블팝' },
    { title: '스포트라이트', emoji: '🔦', style: 'kpop', bpm: 118, difficulty: 2, key: 65, prog: [6, 4, 1, 5], seed: 211, target: 54, tag: 'K-POP' },
    { title: '크라운 걸', emoji: '👑', style: 'kpop', bpm: 126, difficulty: 2, key: 67, prog: [1, 4, 5, 4], seed: 212, target: 50, tag: 'K-POP' },

    { title: '슈퍼스타 댄스', emoji: '🌟', style: 'synthpop', bpm: 138, difficulty: 3, key: 63, prog: [6, 4, 1, 5], seed: 301, target: 50, tag: '신스팝' },
    { title: '불꽃놀이', emoji: '🎆', style: 'chiptune', bpm: 142, difficulty: 3, key: 66, prog: [1, 5, 6, 4], seed: 302, target: 46, tag: '칩튠' },
    { title: '하이퍼 점프', emoji: '⚡', style: 'synthpop', bpm: 136, difficulty: 3, key: 60, prog: [1, 5, 6, 4], seed: 303, target: 48, tag: '신스팝' },
    { title: '아이스크림 러시', emoji: '🍦', style: 'bubble', bpm: 134, difficulty: 3, key: 65, prog: [1, 6, 4, 5], seed: 304, target: 46, tag: '버블팝' },
    { title: '디스코 스타', emoji: '🪩', style: 'disco', bpm: 128, difficulty: 3, key: 62, prog: [1, 5, 6, 4], seed: 305, target: 54, tag: '디스코' },
    { title: '사이버 팝', emoji: '🤖', style: 'chiptune', bpm: 140, difficulty: 3, key: 64, prog: [6, 4, 1, 5], seed: 306, target: 48, tag: '칩튠' },
    { title: '드래곤 에너지', emoji: '🐉', style: 'synthpop', bpm: 132, difficulty: 3, key: 66, prog: [1, 3, 4, 5], seed: 307, target: 52, tag: '신스팝' },
    { title: '카니발 나이트', emoji: '🎉', style: 'funk', bpm: 124, difficulty: 3, key: 61, prog: [1, 5, 6, 4], seed: 308, target: 56, tag: '펑키' },
    { title: '번개 질주', emoji: '🌩️', style: 'chiptune', bpm: 138, difficulty: 3, key: 63, prog: [1, 4, 5, 4], seed: 309, target: 48, tag: '칩튠' },
    { title: '슈팅 스타 컴백', emoji: '🌠', style: 'kpop', bpm: 132, difficulty: 3, key: 63, prog: [6, 4, 1, 5], seed: 310, target: 52, tag: 'K-POP' },
  ];

  const STYLE_COLORS = {
    bubble: ['#ff8fc8', '#ffd66b'],
    disco: ['#b18cff', '#5ee7ff'],
    tropical: ['#5ddb9a', '#ffe066'],
    chiptune: ['#5ec8ff', '#ff7ad9'],
    synthpop: ['#7b6bff', '#ff6fb5'],
    funk: ['#ff9f43', '#ffe45e'],
    kpop: ['#ff6fb5', '#8a7bff'],
  };

  // Every built-in synth track is a full ~2 minute song: at least 115 seconds and kept
  // within 115~135 seconds by choosing a whole number of bars. The offline pre-render
  // buffer is sized from this exact `duration`, so the two always match.
  const MIN_TRACK_SEC = 115;
  const MAX_TRACK_SEC = 135;
  const VOCAL_TRACKS = VOCAL_TRACKS_RAW.map((t, i) => {
    const cols = STYLE_COLORS[t.style] || ['#ff6fb5', '#8a7bff'];
    const duration = t.durationSec;
    const bars = Math.max(8, Math.round((duration * t.bpm) / 240));
    return Object.assign({}, t, {
      id: 'vocal-' + String(i + 1).padStart(2, '0'),
      bars,
      duration,
      colorA: cols[0],
      colorB: cols[1],
    });
  });
  const SYNTH_TRACKS = RAW_TRACKS.map((t, i) => {
    const wanted = Math.min(MAX_TRACK_SEC, Math.max(MIN_TRACK_SEC, 120 + (t.seed % 9)));
    let bars = Math.max(8, Math.round((wanted * t.bpm) / 240));
    let duration = (bars * 240) / t.bpm;
    while (duration < MIN_TRACK_SEC) { bars++; duration = (bars * 240) / t.bpm; }
    while (duration > MAX_TRACK_SEC && bars > 1) { bars--; duration = (bars * 240) / t.bpm; }
    const cols = STYLE_COLORS[t.style];
    return Object.assign({}, t, {
      id: 'track-' + String(i + 1).padStart(2, '0'),
      bars,
      duration,
      colorA: cols[0],
      colorB: cols[1],
    });
  });
  // Korean vocal songs come first so the home screen opens on them; the 31
  // original synth songs stay available below them.
  const TRACKS = VOCAL_TRACKS.concat(SYNTH_TRACKS);

  // ------------------------------------------------------------- styles
  const STYLES = {
    bubble: {
      kick: [0, 4, 8, 12], kickChorus: [6], clap: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], ohat: [], ohatVel: 0.30, hat16: 0.35,
      bass: { type: 'triangle', pat: [0, 2, 4, 6, 8, 10, 12, 14], ints: [0, 0, 7, 0, 0, 7, 12, 7], cutoff: 760, len: 1.5, vel: 0.9 },
      chord: { type: 'sawtooth', mode: 'offbeat', cutoff: 1650, vel: 0.62 },
      lead: { type: 'square', cutoff: 2300, vel: 0.95, send: 0.16 },
      arp: { mode: '8', type: 'triangle', cutoff: 2600, vel: 0.5 },
    },
    disco: {
      kick: [0, 4, 8, 12], kickChorus: [], clap: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], ohat: [2, 6, 10, 14], ohatVel: 0.34, hat16: 0.4,
      bass: { type: 'sawtooth', pat: [0, 2, 4, 6, 8, 10, 12, 14], ints: [0, 12, 0, 12, 0, 12, 0, 7], cutoff: 900, len: 1.2, vel: 0.85 },
      chord: { type: 'sawtooth', mode: 'offbeat', cutoff: 1900, vel: 0.66 },
      lead: { type: 'sawtooth', cutoff: 2500, vel: 0.9, send: 0.22 },
      arp: { mode: '8', type: 'triangle', cutoff: 2800, vel: 0.5 },
    },
    tropical: {
      kick: [0, 4, 8, 12], kickChorus: [], clap: [4, 12], hat: [2, 6, 10, 14], ohat: [], ohatVel: 0.25, hat16: 0.3,
      bass: { type: 'triangle', pat: [0, 3, 4, 6, 8, 11, 12, 14], ints: [0, 0, 7, 0, 0, 7, 0, 7], cutoff: 640, len: 1.4, vel: 0.9 },
      chord: { type: 'triangle', mode: 'pad', cutoff: 1100, vel: 0.95 },
      lead: { type: 'triangle', cutoff: 3000, vel: 1.0, send: 0.25 },
      arp: { mode: '16', type: 'triangle', cutoff: 2800, vel: 0.42 },
    },
    chiptune: {
      kick: [0, 4, 8, 12], kickChorus: [14], clap: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], ohat: [], ohatVel: 0.25, hat16: 0.5,
      bass: { type: 'triangle', pat: [0, 2, 4, 6, 8, 10, 12, 14], ints: [0, 12, 0, 12, 0, 12, 0, 12], cutoff: 1000, len: 0.9, vel: 0.9 },
      chord: { type: 'square', mode: 'sync', cutoff: 1500, vel: 0.46 },
      lead: { type: 'square', cutoff: 2400, vel: 0.85, send: 0.12 },
      arp: { mode: '16', type: 'square', cutoff: 2200, vel: 0.32 },
    },
    synthpop: {
      kick: [0, 4, 8, 12], kickChorus: [10], clap: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], ohat: [2, 6, 10, 14], ohatVel: 0.3, hat16: 0.4,
      bass: { type: 'sawtooth', pat: [0, 2, 4, 6, 8, 10, 12, 14], ints: [0, 0, 12, 0, 0, 12, 7, 12], cutoff: 880, len: 1.3, vel: 0.85 },
      chord: { type: 'sawtooth', mode: 'gate8', cutoff: 1500, vel: 0.4 },
      lead: { type: 'sawtooth', cutoff: 2700, vel: 0.9, send: 0.24 },
      arp: { mode: '8', type: 'triangle', cutoff: 2800, vel: 0.48 },
    },
    funk: {
      kick: [0, 4, 8, 12], kickChorus: [7], clap: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], ohat: [2, 6, 10, 14], ohatVel: 0.28, hat16: 0.5,
      bass: { type: 'sawtooth', pat: [0, 1, 2, 4, 6, 7, 8, 10, 11, 12, 14], ints: [0, 0, 7, 12, 0, 7, 0, 12, 0, 7, 12], cutoff: 820, len: 1.0, vel: 0.85 },
      chord: { type: 'sawtooth', mode: 'sync', cutoff: 1700, vel: 0.55 },
      lead: { type: 'square', cutoff: 2400, vel: 0.9, send: 0.18 },
      arp: { mode: '8', type: 'triangle', cutoff: 2600, vel: 0.46 },
    },
    // K-POP idol dance: punchy four-on-the-floor, syncopated saw chords, bright square hook & 16th arps
    kpop: {
      kick: [0, 4, 8, 12], kickChorus: [6, 14], clap: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], ohat: [2, 6, 10, 14], ohatVel: 0.34, hat16: 0.48,
      bass: { type: 'sawtooth', pat: [0, 2, 4, 6, 8, 10, 12, 14], ints: [0, 0, 7, 12, 0, 7, 12, 7], cutoff: 950, len: 1.05, vel: 0.88 },
      chord: { type: 'sawtooth', mode: 'sync', cutoff: 1850, vel: 0.58 },
      lead: { type: 'square', cutoff: 2650, vel: 0.95, send: 0.22 },
      arp: { mode: '16', type: 'triangle', cutoff: 3000, vel: 0.44 },
    },
  };

  const CHORD_STEPS = {
    offbeat: [2, 6, 10, 14],
    sync: [0, 3, 6, 10, 13],
    gate8: [0, 2, 4, 6, 8, 10, 12, 14],
  };

  const RHYTHMS_VERSE = [
    [0, 2, 4, 6, 8, 10, 12, 14],
    [0, 2, 4, 6, 8, 12, 14],
    [0, 4, 6, 8, 10, 12, 14],
    [0, 2, 4, 7, 8, 10, 12, 14],
    [2, 4, 6, 8, 10, 12, 14],
    [0, 3, 6, 8, 10, 12, 14],
    [0, 2, 4, 6, 9, 10, 12, 14],
  ];
  const RHYTHMS_CHORUS = [
    [0, 2, 4, 6, 8, 10, 12, 14],
    [0, 1, 2, 4, 6, 8, 9, 10, 12, 14],
    [0, 2, 4, 6, 7, 8, 10, 12, 14],
    [0, 3, 4, 6, 8, 10, 11, 12, 14],
    [0, 2, 4, 6, 8, 10, 12, 13, 14],
    [0, 2, 5, 6, 8, 10, 12, 14],
    [0, 2, 4, 6, 8, 9, 10, 12, 14],
  ];

  // Full-song structure (~2 minutes):
  //   intro → verse1 → prechorus → chorus1 → break(bridge) → verse2 → chorus2 → outro
  // Extra bars (faster songs need more bars for the same ~2 minutes) are shared
  // between the verses and choruses so every section stays balanced.
  function buildSections(n) {
    const base = { intro: 2, verse1: 8, prechorus: 4, chorus1: 8, break: 4, verse2: 8, chorus2: 8, outro: 2 };
    const baseSum = 44;
    const s = [];
    const push = (k, c) => { for (let i = 0; i < c; i++) s.push(k); };
    if (n < baseSum) {
      // compact fallback for very short timelines
      const plan = [['intro', 1], ['verse', 2], ['prechorus', 1], ['chorus', 2], ['break', 1], ['verse', 2], ['chorus', 2], ['outro', 1]];
      for (const [k, c] of plan) push(k, c);
      let extra = n - s.length;
      let idx = 0;
      while (extra > 0) { s.splice(s.length - 1, 0, 'chorus'); extra--; idx++; if (idx > 64) break; }
      while (s.length > n) s.pop();
      return s;
    }
    const extra = n - baseSum;
    const w = [['verse1', 0.20], ['prechorus', 0.10], ['chorus1', 0.25], ['verse2', 0.20], ['chorus2', 0.25]];
    const add = {};
    let rem = extra;
    for (const [k, f] of w) { add[k] = Math.floor(extra * f); rem -= add[k]; }
    add.chorus2 += rem;
    push('intro', base.intro);
    push('verse', base.verse1 + add.verse1);
    push('prechorus', base.prechorus + add.prechorus);
    push('chorus', base.chorus1 + add.chorus1);
    push('break', base.break);
    push('verse', base.verse2 + add.verse2);
    push('chorus', base.chorus2 + add.chorus2);
    push('outro', base.outro);
    while (s.length < n) s.push('chorus');
    if (s.length > n) s.length = n;
    return s;
  }

  function chordToneSteps(chordDeg) {
    const d0 = chordDeg - 1;
    return [d0, d0 + 2, d0 + 4];
  }
  function nearestTones(chordDeg, cur, lo, hi) {
    const out = [];
    for (let k = -2; k <= 3; k++) {
      for (const t of chordToneSteps(chordDeg)) {
        const v = t + 7 * k;
        if (v >= lo && v <= hi) out.push(v);
      }
    }
    out.sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur) || a - b);
    return Array.from(new Set(out));
  }
  function genBarNotes(rng, rhythm, chordDeg, state, opts) {
    const notes = [];
    const lo = opts.lo, hi = opts.hi;
    for (let i = 0; i < rhythm.length; i++) {
      const step = rhythm[i];
      const nextStep = i + 1 < rhythm.length ? rhythm[i + 1] : 16;
      if (i > 0 && rng() < (opts.restProb || 0)) continue;
      let deg;
      if (state.cur == null) {
        deg = opts.startDeg != null ? opts.startDeg : Math.round((lo + hi) / 2);
      } else {
        const tones = nearestTones(chordDeg, state.cur, lo, hi);
        if (tones.length && rng() < (opts.chordProb || 0.62)) {
          deg = tones[Math.min(tones.length - 1, Math.floor(rng() * 2))];
        } else {
          const moves = [-2, -1, 1, 1, 2, 2, 3];
          deg = state.cur + moves[Math.floor(rng() * moves.length)];
        }
      }
      if (deg > hi) deg = hi - ((deg - hi) % (hi - lo + 1) || 1);
      if (deg < lo) deg = lo + ((lo - deg) % (hi - lo + 1) || 1);
      deg = Math.max(lo, Math.min(hi, deg));
      state.cur = deg;
      let len = Math.min(nextStep - step, opts.maxLen || 2);
      if (i === rhythm.length - 1) len = Math.max(len, Math.min(16 - step, opts.lastLen || 3));
      notes.push({ step, len, deg, vel: opts.vel || 0.8 });
    }
    return notes;
  }

  function buildEvents(track) {
    const bars = track.bars;
    const prog = track.prog;
    const style = STYLES[track.style] || STYLES.bubble;
    const rng = mulberry32((track.seed * 2654435761) >>> 0);
    const events = Array.from({ length: bars * 16 }, () => []);
    const sections = buildSections(bars);
    const push = (step, ev) => { if (step >= 0 && step < events.length) events[step].push(ev); };
    const chordMidis = (deg) => {
      const d0 = deg - 1;
      let notes = chordToneSteps(deg).map((d) => degreeToMidi(track.key, d, 0));
      if (notes[0] > track.key + 7) notes = notes.map((n) => n - 12);
      return notes;
    };
    const bassRoot = (deg) => {
      let m = degreeToMidi(track.key, deg - 1, -1);
      while (m > track.key - 7) m -= 12;
      return m;
    };

    // ---- melody: per contiguous section range, build a motif and repeat it
    const melodyByBar = new Array(bars).fill(null);
    let b = 0;
    while (b < bars) {
      const sec = sections[b];
      let end = b;
      while (end < bars && sections[end] === sec) end++;
      const len = end - b;
      if (sec === 'verse' || sec === 'chorus' || sec === 'prechorus') {
        const isChorus = sec === 'chorus', isPre = sec === 'prechorus';
        const motifLen = Math.min(len, 4);
        const motif = [];
        const state = { cur: isChorus ? 5 : isPre ? 5 : 4 };
        const pool = isChorus ? RHYTHMS_CHORUS : RHYTHMS_VERSE;
        for (let k = 0; k < motifLen; k++) {
          const rhythm = pool[Math.floor(rng() * pool.length)];
          const chordDeg = prog[(b + k) % prog.length];
          const opts = isChorus
            ? { lo: 2, hi: 9, maxLen: 2, restProb: 0.02, chordProb: 0.64, vel: 0.95, lastLen: 3 }
            : isPre
              ? { lo: 3, hi: 8, maxLen: 2, restProb: 0.06, chordProb: 0.62, vel: 0.86, lastLen: 3 }
              : { lo: 1, hi: 7, maxLen: 2, restProb: 0.1, chordProb: 0.6, vel: 0.78, lastLen: 2 };
          motif.push(genBarNotes(rng, rhythm, chordDeg, state, opts));
        }
        for (let k = 0; k < len; k++) {
          const notes = motif[k % motifLen].map((n) => Object.assign({}, n));
          if (k === len - 1 && notes.length) {
            const last = notes[notes.length - 1];
            last.len = Math.min(16 - last.step, isChorus ? 4 : 3);
          }
          melodyByBar[b + k] = notes;
        }
      }
      b = end;
    }

    // ---- per bar
    for (let bar = 0; bar < bars; bar++) {
      const sec = sections[bar];
      const deg = prog[bar % prog.length];
      const start = bar * 16;
      const isIntro = sec === 'intro', isChorus = sec === 'chorus', isPre = sec === 'prechorus', isBreak = sec === 'break', isOutro = sec === 'outro';
      const isFirstChorusBar = isChorus && (bar === 0 || sections[bar - 1] !== 'chorus');
      const isFirstBreakBar = isBreak && (bar === 0 || sections[bar - 1] !== 'break');
      const lastPreBar = isPre && bar + 1 < bars && sections[bar + 1] === 'chorus';

      // -------- drums
      if (isOutro) {
        if (bar === 0 || sections[bar - 1] !== 'outro') push(start, { t: 'crash', vel: 1 });
        push(start, { t: 'kick', vel: 1 });
        push(start + 8, { t: 'kick', vel: 0.8 });
        for (let s = 12; s < 16; s++) push(start + s, { t: 'snare', vel: 0.5 + (s - 12) * 0.12 });
      } else if (isBreak) {
        if (isFirstBreakBar) push(start, { t: 'crash', vel: 0.9 });
        [0, 8].forEach((s) => push(start + s, { t: 'kick', vel: 0.78 }));
        [4, 12].forEach((s) => push(start + s, { t: 'clap', vel: 0.58 }));
        [0, 2, 4, 6, 8, 10, 12, 14].forEach((s) => push(start + s, { t: 'hat', vel: 0.5 }));
      } else if (isPre) {
        style.kick.forEach((s) => push(start + s, { t: 'kick', vel: 0.9 }));
        style.clap.forEach((s) => push(start + s, { t: 'clap', vel: 0.82 }));
        [0, 2, 4, 6, 8, 10, 12, 14].forEach((s) => push(start + s, { t: 'hat', vel: 0.66 }));
        if (lastPreBar) {
          for (let s = 0; s < 16; s++) push(start + s, { t: 'snare', vel: 0.25 + (s / 16) * 0.65 });
          for (let s = 1; s < 16; s += 2) push(start + s, { t: 'hat', vel: 0.45 });
        } else {
          [0, 4, 8, 12].forEach((s) => push(start + s, { t: 'snare', vel: 0.3 }));
        }
      } else if (isIntro) {
        const first = bar === 0;
        (first ? [0, 8] : [0, 4, 8, 12]).forEach((s) => push(start + s, { t: 'kick', vel: first ? 0.7 : 0.88 }));
        [0, 2, 4, 6, 8, 10, 12, 14].forEach((s) => push(start + s, { t: 'hat', vel: 0.55 }));
        if (!first) [4, 12].forEach((s) => push(start + s, { t: 'clap', vel: 0.7 }));
      } else {
        // verse / chorus
        style.kick.forEach((s) => push(start + s, { t: 'kick', vel: 0.95 }));
        if (isChorus) (style.kickChorus || []).forEach((s) => push(start + s, { t: 'kick', vel: 0.7 }));
        style.clap.forEach((s) => push(start + s, { t: 'clap', vel: isChorus ? 0.95 : 0.82 }));
        style.hat.forEach((s) => push(start + s, { t: 'hat', vel: 0.72 }));
        if (isChorus) (style.ohat || []).forEach((s) => push(start + s, { t: 'ohat', vel: style.ohatVel }));
        if (style.hat16 && isChorus) {
          for (let s = 1; s < 16; s += 2) push(start + s, { t: 'hat', vel: style.hat16 });
        }
        if (isFirstChorusBar) push(start, { t: 'crash', vel: 1 });
      }

      // -------- bass
      const br = bassRoot(deg);
      if (isOutro) {
        push(start, { t: 'bass', midi: br, dur: 10, vel: 0.95, type: style.bass.type, cutoff: style.bass.cutoff });
        push(start + 10, { t: 'bass', midi: br + 7, dur: 5, vel: 0.85, type: style.bass.type, cutoff: style.bass.cutoff });
      } else if (isBreak) {
        push(start, { t: 'bass', midi: br, dur: 15, vel: 0.8, type: style.bass.type, cutoff: style.bass.cutoff });
        push(start + 8, { t: 'bass', midi: br + 7, dur: 7, vel: 0.62, type: style.bass.type, cutoff: style.bass.cutoff });
      } else if (isIntro) {
        if (bar === 0) push(start, { t: 'bass', midi: br, dur: 14, vel: 0.85, type: style.bass.type, cutoff: style.bass.cutoff });
        else [0, 4, 8, 12].forEach((s) => push(start + s, { t: 'bass', midi: br, dur: 3, vel: 0.85, type: style.bass.type, cutoff: style.bass.cutoff }));
      } else if (isPre) {
        [0, 4, 8, 12].forEach((s) => push(start + s, { t: 'bass', midi: br, dur: 3, vel: 0.86, type: style.bass.type, cutoff: style.bass.cutoff }));
      } else {
        const bp = style.bass;
        for (let k = 0; k < bp.pat.length; k++) {
          let iv = bp.ints[k % bp.ints.length];
          if (isChorus && k % 4 === 3) iv = iv === 0 ? 12 : iv;
          push(start + bp.pat[k], {
            t: 'bass', midi: br + iv, dur: bp.len, vel: bp.vel * (isChorus ? 1 : 0.9),
            type: bp.type, cutoff: bp.cutoff,
          });
        }
      }

      // -------- chords
      const cm = chordMidis(deg);
      const ch = style.chord;
      if (isIntro || isBreak) {
        push(start, { t: 'chord', midis: cm, dur: 15, vel: ch.vel * (isBreak ? 0.92 : 0.8), type: ch.mode === 'pad' ? ch.type : 'triangle', cutoff: isBreak ? 1400 : 1100, pad: true });
      } else if (isOutro) {
        push(start, { t: 'chord', midis: cm, dur: 14, vel: ch.vel, type: ch.mode === 'pad' ? ch.type : 'triangle', cutoff: 1400, pad: true });
      } else if (ch.mode === 'pad') {
        push(start, { t: 'chord', midis: cm, dur: 15, vel: ch.vel, type: ch.type, cutoff: ch.cutoff, pad: true });
        if (isChorus) [8].forEach((s) => push(start + s, { t: 'chord', midis: cm, dur: 7, vel: ch.vel * 0.8, type: ch.type, cutoff: ch.cutoff, pad: true }));
      } else {
        const steps = CHORD_STEPS[ch.mode] || CHORD_STEPS.offbeat;
        for (const s of steps) {
          push(start + s, {
            t: 'chord', midis: cm, dur: ch.mode === 'gate8' ? 1.4 : 1.15,
            vel: ch.vel * (isChorus ? 1 : isPre ? 0.9 : 0.8), type: ch.type, cutoff: ch.cutoff,
          });
        }
      }

      // -------- arp (chorus)
      if (isChorus && style.arp) {
        const arpNotes = [];
        for (let k = 0; k < 3; k++) arpNotes.push(cm[k] + 12);
        const stepList = style.arp.mode === '16' ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] : [0, 2, 4, 6, 8, 10, 12, 14];
        const order = [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 2, 1];
        // 3 note chord + octave = 4 tones
        for (let k = 0; k < stepList.length; k++) {
          const midi = arpNotes[order[k % order.length] % 3] + (order[k % order.length] === 3 ? 12 : 0);
          push(start + stepList[k], {
            t: 'arp', midi, dur: style.arp.mode === '16' ? 0.95 : 1.3,
            vel: style.arp.vel * (k % 2 === 0 ? 1 : 0.8), type: style.arp.type, cutoff: style.arp.cutoff,
          });
        }
      }

      // -------- lead melody
      const notes = melodyByBar[bar];
      if (notes && (sec === 'verse' || sec === 'chorus' || sec === 'prechorus')) {
        const ld = style.lead;
        for (const n of notes) {
          push(start + n.step, {
            t: 'lead', midi: degreeToMidi(track.key, n.deg, 1), dur: n.len,
            vel: n.vel * ld.vel * (sec === 'chorus' ? 1 : sec === 'prechorus' ? 0.92 : 0.86), type: ld.type, cutoff: ld.cutoff, send: ld.send,
          });
        }
      }
    }
    return events;
  }

  // ------------------------------------------------------------- TrackMusic
  class TrackMusic {
    constructor(track) {
      this.track = track;
      this.stepSec = 60 / track.bpm / 4;
      this.totalSteps = track.bars * 16;
      this.events = buildEvents(track);
    }
    triggerStep(step, time, engine, dest) {
      const list = this.events[step];
      if (!list) return;
      for (let i = 0; i < list.length; i++) engine.playEvent(list[i], time, this.stepSec, dest);
    }
  }

  // -------------------------------------------------------------- AudioEngine
  class AudioEngine {
    constructor(opts) {
      this.ctx = null;
      this.ready = false;
      // lite mode = fewer nodes per voice, used by the offline pre-renderer so
      // rendering a whole 65~85s track stays fast on phones (same events & timbre family).
      this.lite = !!(opts && opts.lite);
    }
    // Builds the master chain (compressor + master gain + delay send + noise buffer)
    // on any BaseAudioContext — both the live AudioContext and an OfflineAudioContext.
    buildGraph(ctx) {
      this.ctx = ctx;
      const comp = (this.comp = ctx.createDynamicsCompressor());
      comp.threshold.value = -16; comp.knee.value = 18; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.16;
      const master = (this.master = ctx.createGain());
      master.gain.value = 0.9;
      master.connect(comp); comp.connect(ctx.destination);
      const delay = (this.delay = ctx.createDelay(1.0));
      delay.delayTime.value = 0.26;
      const fb = ctx.createGain(); fb.gain.value = 0.22; delay.connect(fb); fb.connect(delay);
      const wet = ctx.createGain(); wet.gain.value = 0.3; delay.connect(wet); wet.connect(master);
      const len = Math.floor(ctx.sampleRate * 2);
      const buf = (this.noise = ctx.createBuffer(1, len, ctx.sampleRate));
      const d = buf.getChannelData(0);
      let seed = 1234567;
      for (let i = 0; i < len; i++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        d[i] = (seed / 4294967296) * 2 - 1;
      }
      this.ready = true;
      return ctx;
    }
    init() {
      if (this.ctx) return this.ctx;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      return this.buildGraph(new AC({ latencyHint: 'interactive' }));
    }
    newSession() {
      const g = this.ctx.createGain();
      g.gain.value = 1;
      g.connect(this.master);
      return g;
    }
    playEvent(ev, t, stepSec, dest) {
      try {
        switch (ev.t) {
          case 'kick': this.kick(t, ev.vel, dest); break;
          case 'clap': this.noiseHit(t, { type: 'bandpass', freq: 1600, q: 1.1, dur: 0.15, vel: 0.42 * ev.vel, dest }); break;
          case 'snare':
            this.noiseHit(t, { type: 'bandpass', freq: 1900, q: 0.9, dur: 0.11, vel: 0.34 * ev.vel, dest });
            this.toneHit(t, 185, 0.07, 0.1 * ev.vel, dest);
            break;
          case 'hat': this.noiseHit(t, { type: 'highpass', freq: 7400, q: 0.7, dur: 0.045, vel: 0.11 * ev.vel, dest }); break;
          case 'ohat': this.noiseHit(t, { type: 'highpass', freq: 6800, q: 0.7, dur: 0.2, vel: 0.16 * ev.vel, dest }); break;
          case 'crash': this.noiseHit(t, { type: 'highpass', freq: 4200, q: 0.5, dur: 1.1, vel: 0.16 * ev.vel, dest }); break;
          case 'bass': this.bass(t, ev.midi, ev.dur * stepSec, ev.vel, ev.type, ev.cutoff, dest); break;
          case 'chord':
            if (ev.pad) this.pad(t, ev.midis, ev.dur * stepSec, ev.vel, ev.type, dest);
            else ev.midis.forEach((m) => this.pluck(t, m, ev.dur * stepSec, ev.vel, ev.type, ev.cutoff, dest));
            break;
          case 'lead': this.lead(t, ev.midi, ev.dur * stepSec, ev.vel, ev.type, ev.cutoff, ev.send, dest); break;
          case 'arp': this.pluck(t, ev.midi, ev.dur * stepSec, ev.vel, ev.type, ev.cutoff, dest); break;
        }
      } catch (e) { /* never break the scheduler for one bad note */ }
    }
    kick(t, vel, dest) {
      const ctx = this.ctx; const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(170, t);
      o.frequency.exponentialRampToValueAtTime(46, t + 0.11);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.95 * vel, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      o.connect(g); g.connect(dest); o.start(t); o.stop(t + 0.26);
    }
    toneHit(t, freq, dur, vel, dest) {
      const ctx = this.ctx; const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'triangle'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vel), t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
    }
    noiseHit(t, o) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this.noise; src.loop = true;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.vel), t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
      if (this.lite) {
        src.connect(g); g.connect(o.dest);
      } else {
        const f = ctx.createBiquadFilter();
        f.type = o.type || 'highpass'; f.frequency.value = o.freq; f.Q.value = o.q || 0.8;
        src.connect(f); f.connect(g); g.connect(o.dest);
      }
      src.start(t, Math.random() * 1.0);
      src.stop(t + o.dur + 0.03);
    }
    bass(t, midi, dur, vel, type, cutoff, dest) {
      const ctx = this.ctx;
      const f = mtof(midi);
      if (this.lite) {
        const o = ctx.createOscillator(); o.type = type || 'triangle'; o.frequency.value = f;
        const g = ctx.createGain(); const peak = 0.30 * vel;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(peak, t + 0.01);
        g.gain.setValueAtTime(peak, t + Math.max(0.03, dur * 0.7));
        g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.07, dur));
        o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.06);
        return;
      }
      const o = ctx.createOscillator(); o.type = type || 'triangle'; o.frequency.value = f;
      const sub = ctx.createOscillator(); sub.type = 'sine'; sub.frequency.value = f;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 1.1;
      lp.frequency.setValueAtTime(Math.max(220, cutoff * 1.8), t);
      lp.frequency.exponentialRampToValueAtTime(Math.max(140, cutoff * 0.55), t + Math.min(Math.max(dur, 0.08), 0.22));
      const g = ctx.createGain();
      const gs = ctx.createGain();
      const peak = 0.32 * vel;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + 0.008);
      g.gain.setValueAtTime(peak, t + Math.max(0.03, dur * 0.7));
      g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.07, dur));
      const peakS = 0.3 * vel;
      gs.gain.setValueAtTime(0.0001, t);
      gs.gain.exponentialRampToValueAtTime(peakS, t + 0.012);
      gs.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.09, dur));
      o.connect(lp); lp.connect(g); g.connect(dest);
      sub.connect(gs); gs.connect(dest);
      o.start(t); sub.start(t);
      o.stop(t + dur + 0.06); sub.stop(t + dur + 0.06);
    }
    pluck(t, midi, dur, vel, type, cutoff, dest) {
      const ctx = this.ctx;
      const d = Math.max(0.06, dur);
      if (this.lite) {
        const o = ctx.createOscillator(); o.type = type || 'triangle'; o.frequency.value = mtof(midi);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0003, 0.15 * vel), t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d * 0.95 + 0.04);
        o.connect(g); g.connect(dest); o.start(t); o.stop(t + d + 0.08);
        return;
      }
      const o = ctx.createOscillator(); o.type = type || 'triangle'; o.frequency.value = mtof(midi);
      const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = mtof(midi); o2.detune.value = 6;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.8;
      lp.frequency.setValueAtTime(cutoff || 2200, t);
      lp.frequency.exponentialRampToValueAtTime(Math.max(300, (cutoff || 2200) * 0.35), t + Math.min(0.3, d));
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0003, 0.17 * vel), t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d * 0.95 + 0.04);
      o.connect(lp); o2.connect(lp); lp.connect(g); g.connect(dest);
      o.start(t); o2.start(t);
      o.stop(t + d + 0.08); o2.stop(t + d + 0.08);
    }
    pad(t, midis, dur, vel, type, dest) {
      const ctx = this.ctx;
      const d = Math.max(0.2, dur);
      if (this.lite) {
        midis.forEach((m) => {
          const o = ctx.createOscillator(); o.type = type || 'triangle'; o.frequency.value = mtof(m);
          const g = ctx.createGain(); const peak = 0.09 * vel;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.linearRampToValueAtTime(peak, t + Math.min(0.22, d * 0.3));
          g.gain.setValueAtTime(peak, t + Math.max(0.25, d * 0.8));
          g.gain.linearRampToValueAtTime(0.0001, t + d + 0.12);
          o.connect(g); g.connect(dest); o.start(t); o.stop(t + d + 0.18);
        });
        return;
      }
      midis.forEach((m, idx) => {
        const o = ctx.createOscillator();
        o.type = type || 'triangle';
        o.frequency.value = mtof(m);
        o.detune.value = idx % 2 ? 5 : -5;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 950; lp.Q.value = 0.6;
        const g = ctx.createGain();
        const peak = 0.11 * vel;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(peak, t + Math.min(0.22, d * 0.3));
        g.gain.setValueAtTime(peak, t + Math.max(0.25, d * 0.8));
        g.gain.linearRampToValueAtTime(0.0001, t + d + 0.12);
        o.connect(lp); lp.connect(g); g.connect(dest);
        o.start(t); o.stop(t + d + 0.18);
      });
    }
    lead(t, midi, dur, vel, type, cutoff, send, dest) {
      const ctx = this.ctx;
      const d = Math.max(0.09, dur);
      if (this.lite) {
        const g = ctx.createGain(); const peak = 0.12 * vel;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0003, peak), t + 0.012);
        g.gain.setValueAtTime(peak, t + Math.max(0.03, d * 0.65));
        g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.07);
        g.connect(dest);
        if (send) { const sg = ctx.createGain(); sg.gain.value = send; g.connect(sg); sg.connect(this.delay); }
        const o = ctx.createOscillator(); o.type = type || 'square'; o.frequency.value = mtof(midi);
        o.connect(g); o.start(t); o.stop(t + d + 0.1);
        return;
      }
      const g = ctx.createGain();
      const peak = 0.12 * vel;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0003, peak), t + 0.012);
      g.gain.setValueAtTime(peak, t + Math.max(0.03, d * 0.65));
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.07);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cutoff || 2400; lp.Q.value = 0.7;
      g.connect(lp); lp.connect(dest);
      if (send) {
        const sg = ctx.createGain(); sg.gain.value = send;
        lp.connect(sg); sg.connect(this.delay);
      }
      for (const det of [-6, 6]) {
        const o = ctx.createOscillator();
        o.type = type || 'square'; o.frequency.value = mtof(midi); o.detune.value = det;
        o.connect(g); o.start(t); o.stop(t + d + 0.1);
      }
    }
  }

  // Renders a whole track's Web Audio events into ONE AudioBuffer with OfflineAudioContext.
  // During play only a single AudioBufferSourceNode runs, so heavy main-thread work
  // (MediaPipe inference) can no longer cause audio drop-outs.
  //
  // Performance: a single OfflineAudioContext holding every node of an 80-second song
  // renders painfully slowly on phones (its whole node graph is traversed every quantum).
  // So we render 2-bar chunks in sequence, each with a 3s pre-roll that re-plays the
  // previous bar (notes, pad tails and delay echoes across the boundary), then copy each
  // chunk's core into one final mono AudioBuffer. The result length is
  // round(track.duration * sampleRate) so its duration matches the timeline exactly
  // (within half a sample).
  async function renderTrackToBuffer(track, sampleRate) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) throw new Error('OfflineAudioContext is not supported in this browser');
    if (!track || !track.duration || !track.bars) throw new Error('Invalid track for offline render');
    // 22.05kHz mono keeps a full ~2 minute song fast to pre-render (2~4s) and light in memory.
    const sr = Math.min(44100, Math.max(8000, Math.round(sampleRate || 22050)));
    const totalFrames = Math.max(1, Math.round(track.duration * sr));
    const music = new TrackMusic(track);
    const stepSec = music.stepSec;
    const totalSteps = music.totalSteps;
    let out;
    try {
      out = new AudioBuffer({ length: totalFrames, numberOfChannels: 1, sampleRate: sr });
    } catch (e) {
      out = new OAC(1, 1, sr).createBuffer(1, totalFrames, sr);
    }
    const outData = out.getChannelData(0);
    const STEPS_PER_CHUNK = 32; // 2 bars per chunk
    // Pre-roll starts one bar before the chunk (longest bar = 240/104 s) so boundary
    // notes, pad tails and delay echoes carry over; +0.12s covers the delay tail.
    const PRE_ROLL_SEC = Math.min(2.4, 240 / track.bpm + 0.12);
    const MASTER_GAIN = 0.82;
    for (let chunkStartStep = 0; chunkStartStep < totalSteps; chunkStartStep += STEPS_PER_CHUNK) {
      const chunkEndStep = Math.min(totalSteps, chunkStartStep + STEPS_PER_CHUNK);
      const isLast = chunkEndStep >= totalSteps;
      const startTime = chunkStartStep * stepSec;
      const endTime = chunkEndStep * stepSec;
      const startSample = Math.min(totalFrames, Math.round(startTime * sr));
      const endSample = isLast ? totalFrames : Math.min(totalFrames, Math.round(endTime * sr));
      const coreFrames = endSample - startSample;
      if (coreFrames <= 0) continue;
      const preRollSamples = chunkStartStep === 0 ? 0 : Math.min(startSample, Math.round(PRE_ROLL_SEC * sr));
      const renderStartTime = startSample / sr - preRollSamples / sr;
      const frames = coreFrames + preRollSamples;
      const octx = new OAC(1, frames, sr);
      const offline = new AudioEngine({ lite: true });
      offline.buildGraph(octx);
      offline.master.gain.value = MASTER_GAIN;
      const dest = offline.master;
      const firstStep = Math.max(0, Math.ceil(renderStartTime / stepSec - 1e-6));
      for (let step = firstStep; step < chunkEndStep; step++) {
        const t = step * stepSec;
        const local = t - renderStartTime;
        if (local < -1e-6) continue;
        if (local >= frames / sr) break;
        const list = music.events[step];
        if (!list) continue;
        for (let i = 0; i < list.length; i++) offline.playEvent(list[i], Math.max(0, local), stepSec, dest);
      }
      const rendered = await octx.startRendering();
      if (!rendered || !rendered.length) throw new Error('Offline render returned an empty chunk');
      const src = rendered.getChannelData(0);
      outData.set(src.subarray(preRollSamples, preRollSamples + coreFrames), startSample);
    }
    // Safety limiter: if stacked voices push the mix above full scale, scale the whole
    // track down uniformly so playback never clips (and stays fair across songs).
    let peak = 0;
    for (let i = 0; i < totalFrames; i++) {
      const a = outData[i] < 0 ? -outData[i] : outData[i];
      if (a > peak) peak = a;
    }
    if (peak > 0.95) {
      const k = 0.95 / peak;
      for (let i = 0; i < totalFrames; i++) outData[i] *= k;
    }
    // Tiny fade-out over the last ~80ms so the track never ends with a click; the
    // timeline length stays identical to track.duration.
    const fadeFrames = Math.min(totalFrames, Math.round(0.08 * sr));
    for (let i = 0; i < fadeFrames; i++) outData[totalFrames - fadeFrames + i] *= 1 - i / fadeFrames;
    return out;
  }

  // ------------------------------------------------------- choreography map
  // Beat-synced continuous choreography timeline.
  // Every block is one dance routine cycle (4 or 8 beats). Inside a block the
  // dancers move continuously on the beat; accuracy is judged every 2 beats.
  //   sync  block (칼군무): every player dances the same routine together.
  //   point block (파트/포인트): each player gets a different routine.
  //   relay block (릴레이): same routine, staggered by beat so players take turns.
  function sectionKindLabel(kind, occurrence, counts) {
    switch (kind) {
      case 'intro': return '인트로';
      case 'verse': return occurrence === 1 && (counts.verse || 0) > 1 ? '1절' : (counts.verse || 0) > 1 ? '2절' : '1절';
      case 'prechorus': return '프리코러스';
      case 'chorus': return (counts.chorus || 0) > 1 ? (occurrence === 1 ? '후렴' : '2절 후렴') : '후렴';
      case 'break': return '브릿지';
      case 'outro': return '엔딩';
    }
    return kind;
  }

  function buildChoreoTimeline(track, playerCount) {
    const POSE = DP.poses;
    const ALL = POSE.ROUTINES;
    const N = Math.max(1, Math.min(3, playerCount || 1));
    const rng = mulberry32(((track.seed || 1) ^ 0x9e3779b9) >>> 0);
    const bpm = track.bpm || 120;
    const dur = track.duration;
    const diff = track.difficulty || 2;
    const bars = track.bars || Math.max(4, Math.round((dur * bpm) / 240));
    // For built-in songs this equals 60/bpm exactly (duration = bars*240/bpm). For silent
    // external mode it stretches the whole timeline to fill `duration`.
    const beatSec = dur / (bars * 4);
    const kinds = buildSections(bars);

    // group contiguous bars into named sections with occurrence numbers
    const rawSecs = [];
    const counts = {};
    for (let i = 0; i < kinds.length;) {
      let j = i;
      while (j < kinds.length && kinds[j] === kinds[i]) j++;
      const kind = kinds[i];
      counts[kind] = (counts[kind] || 0) + 1;
      rawSecs.push({ kind, startBar: i, endBar: j, bars: j - i, occ: counts[kind] });
      i = j;
    }
    const sections = rawSecs.map((s) => ({
      kind: s.kind, label: sectionKindLabel(s.kind, s.occ, counts), bars: s.bars,
      start: s.startBar * 4 * beatSec, end: Math.min(dur, s.endBar * 4 * beatSec),
      startBeat: s.startBar * 4, endBeat: s.endBar * 4,
    }));

    const byLen = (len, pool) => pool.filter((r) => r.beats === len);
    const maxLevelFor = (kind) => {
      if (kind === 'intro' || kind === 'outro') return diff === 1 ? 1 : 2;
      if (kind === 'verse') return diff === 1 ? 2 : 3;
      return 3; // prechorus / chorus / break show off the signature 8-beat routines
    };
    const preferBeatsFor = (kind) => {
      if (kind === 'chorus' || kind === 'prechorus' || kind === 'break') return 8;
      return 4;
    };
    const chooseMode = (kind, localIdx) => {
      if (N === 1) return 'sync';
      if (kind === 'intro' || kind === 'outro') return 'sync';
      if (kind === 'verse') return localIdx >= 2 && localIdx % 4 === 3 ? 'point' : 'sync';
      if (kind === 'prechorus') return localIdx % 2 === 1 ? 'point' : 'sync';
      if (kind === 'chorus') return localIdx % 4 === 1 ? 'point' : localIdx % 4 === 3 ? 'relay' : 'sync';
      if (kind === 'break') return localIdx % 2 === 0 ? 'relay' : 'point';
      return 'sync';
    };

    const blocks = [];
    const lastByPlayer = new Array(N).fill(null);
    const shuffle = (arr) => {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
      return a;
    };
    const pickRoutines = (pool, count, avoid) => {
      const fresh = shuffle(pool.filter((r) => !avoid.has(r.id)));
      const rest = shuffle(pool.filter((r) => avoid.has(r.id)));
      const out = [];
      for (const r of fresh.concat(rest)) {
        if (out.length >= count) break;
        if (!out.some((o) => o.id === r.id)) out.push(r);
      }
      // safety: if pool is smaller than count, cycle through the pool
      let k = 0;
      while (out.length < count && pool.length && k < 32) { out.push(pool[(out.length + k) % pool.length]); k++; }
      return out;
    };

    const totalBeats = bars * 4;
    let beatCursor = 0;
    let globalIdx = 0;
    for (let si = 0; si < sections.length; si++) {
      const sec = sections[si];
      const secStartBeat = beatCursor;
      const secEndBeat = sec.endBeat;
      if (secEndBeat - secStartBeat < 1) continue;
      const maxLevel = maxLevelFor(sec.kind);
      const poolAll = ALL.filter((r) => r.level <= maxLevel);
      const prefer = preferBeatsFor(sec.kind);
      let localIdx = 0;
      let cursor = secStartBeat;
      while (cursor < secEndBeat - 0.001) {
        const left = secEndBeat - cursor;
        let len = prefer;
        if (len === 8 && (left < 8 - 1e-6)) len = 4;
        if (len > left) len = left;
        // only whole 4 or 8 beat blocks fill the section; tail gets a 4-beat block
        if (left - len > 0 && left - len < 4 - 1e-6) len = left; // absorb tiny remainder into this block
        if (len < 4 - 1e-6) len = left;
        const mode = chooseMode(sec.kind, localIdx);
        let pool = byLen(len === 8 ? 8 : 4, poolAll);
        if (!pool.length) { pool = byLen(4, poolAll); len = 4; }
        let routines, offsets;
        if (mode === 'point' && N > 1) {
          const avoid = new Set(lastByPlayer.filter(Boolean));
          const chosen = pickRoutines(pool, N, avoid);
          routines = chosen.map((r) => r.id);
          offsets = new Array(N).fill(0);
        } else {
          const avoid = new Set(lastByPlayer.filter(Boolean));
          const rt = pickRoutines(pool, 1, avoid)[0];
          routines = new Array(N).fill(rt.id);
          offsets = mode === 'relay' && N > 1 ? Array.from({ length: N }, (_, p) => (p * rt.beats) / N) : new Array(N).fill(0);
        }
        // keep per-player no-immediate-repeat memory
        for (let p = 0; p < N; p++) lastByPlayer[p] = routines[p];
        const startSec = cursor * beatSec;
        const endSec = Math.min(dur, (cursor + len) * beatSec);
        blocks.push({
          index: globalIdx,
          section: sec.kind, sectionLabel: sec.label, sectionIndex: si,
          start: startSec, end: endSec, beatSec,
          beats: len, slots: Math.max(1, Math.round(len / 2)),
          routineId: routines[0], routines, phaseOffsets: offsets, mode,
        });
        cursor += len;
        globalIdx++;
        localIdx++;
        if (globalIdx > 400) break;
      }
      beatCursor = secEndBeat;
    }
    // exact end guard
    if (blocks.length) blocks[blocks.length - 1].end = dur;
    return {
      blocks, blockDur: blocks.length ? blocks[0].end - blocks[0].start : 2,
      beats: blocks.length ? blocks[0].beats : 4, bpm, beatSec, total: dur, playerCount: N, sections, final: true,
    };
  }

  // Phase (0..1) of a player's routine at time t inside a block. Beat-locked:
  // phase advances by 1 per routine cycle and relay blocks stagger players.
  function routinePhaseAt(track, blk, playerIdx, t) {
    if (!blk) return 0;
    const rt = DP.poses.ROUTINE_BY_ID[blk.routines[playerIdx]] || DP.poses.ROUTINES[0];
    const beatSec = blk.beatSec || 60 / ((track && track.bpm) || 120);
    const beats = (t - blk.start) / beatSec + ((blk.phaseOffsets && blk.phaseOffsets[playerIdx]) || 0);
    let ph = (beats / rt.beats) % 1;
    if (ph < 0) ph += 1;
    return ph;
  }

  DP.tracks = {
    TRACKS,
    STYLES,
    AudioEngine,
    TrackMusic,
    buildEvents,
    buildSections,
    buildChoreoTimeline,
    routinePhaseAt,
    renderTrackToBuffer,
    MIN_TRACK_SEC,
    MAX_TRACK_SEC,
    degreeToMidi,
    mulberry32,
  };
})();
