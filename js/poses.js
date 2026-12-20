/* Dance Party - pose definitions, judging math and 3D-style cartoon dancer guides
 * Landmark indices follow MediaPipe Pose (33 landmarks).
 * All analysis is done in "mirror space": X = (1 - x) * aspect, Y = y
 * so that X grows toward the RIGHT side of the mirrored preview.
 */
(function () {
  'use strict';
  const DP = (window.DP = window.DP || {});

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const ramp = (v, lo, hi) => clamp01((v - lo) / (hi - lo));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function angleDeg(a, b, c) {
    const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
    const den = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1e-6;
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / den));
    return (Math.acos(cos) * 180) / Math.PI;
  }

  // ---------------------------------------------------------------- info
  function buildInfo(lms, aspect) {
    const P = (i) => {
      const l = lms[i];
      return {
        x: (1 - l.x) * aspect,
        y: l.y,
        v: l.visibility == null ? 1 : l.visibility,
      };
    };
    const nose = P(0);
    const shL = P(11), shR = P(12);
    const elL = P(13), elR = P(14);
    const wrL = P(15), wrR = P(16);
    const hipL = P(23), hipR = P(24);
    const knL = P(25), knR = P(26);
    const anL = P(27), anR = P(28);
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) });
    const shMid = mid(shL, shR);
    const hipMid = mid(hipL, hipR);
    const sw = Math.max(dist(shL, shR), 0.02); // shoulder width
    const torsoLen = Math.max(dist(shMid, hipMid), 0.001);
    const legsOk = (kn, an) => kn.v > 0.25 && an.v > 0.25;
    const kneeL = legsOk(knL, anL) ? angleDeg(hipL, knL, anL) : null;
    const kneeR = legsOk(knR, anR) ? angleDeg(hipR, knR, anR) : null;
    return {
      nose, shL, shR, elL, elR, wrL, wrR, hipL, hipR, knL, knR, anL, anR,
      shMid, hipMid, sw, torsoLen, kneeL, kneeR,
    };
  }

  // ------------------------------------------------------------ evaluators
  const EVAL = {
    // 🙌 양손 만세
    both_up(I) {
      const sL = ramp(I.nose.y - I.wrL.y, 0.05 * I.sw, 0.45 * I.sw);
      const sR = ramp(I.nose.y - I.wrR.y, 0.05 * I.sw, 0.45 * I.sw);
      const score = Math.min(sL, sR);
      return { score, match: score >= 0.6 };
    },
    // 🖐️ 왼손 번쩍 (subject's left hand = landmark 15)
    left_up(I) {
      const sL = ramp(I.nose.y - I.wrL.y, 0.05 * I.sw, 0.45 * I.sw);
      const rDown = ramp(I.wrR.y - I.shR.y, -0.15 * I.sw, 0.15 * I.sw);
      const score = sL * (0.5 + 0.5 * rDown);
      return { score, match: score >= 0.6 && sL >= 0.6 };
    },
    // ✋ 오른손 번쩍
    right_up(I) {
      const sR = ramp(I.nose.y - I.wrR.y, 0.05 * I.sw, 0.45 * I.sw);
      const lDown = ramp(I.wrL.y - I.shL.y, -0.15 * I.sw, 0.15 * I.sw);
      const score = sR * (0.5 + 0.5 * lDown);
      return { score, match: score >= 0.6 && sR >= 0.6 };
    },
    // 🅃 T자 포즈
    t_pose(I) {
      const side = (sh, el, wr, dir) => {
        const reach = ramp(dist(sh, wr), 0.85 * I.sw, 1.45 * I.sw);
        const horiz = ramp(0.4 * I.sw - Math.abs(wr.y - sh.y), 0, 0.35 * I.sw);
        const outward = ramp((wr.x - sh.x) * dir, 0.25 * I.sw, 0.65 * I.sw);
        const elbow = ramp(angleDeg(sh, el, wr), 110, 155);
        return Math.min(reach, horiz, outward) * (0.7 + 0.3 * elbow);
      };
      const sL = side(I.shL, I.elL, I.wrL, -1);
      const sR = side(I.shR, I.elR, I.wrR, 1);
      const score = Math.min(sL, sR);
      return { score, match: score >= 0.55 };
    },
    // ❌ X자 크로스 (forearms crossed in front of the chest)
    x_cross(I) {
      const inside = (wr) => {
        const dx = Math.abs(wr.x - I.shMid.x) / I.sw;
        const inX = ramp(1.55 - dx, 0, 0.95); // 1 when within ~0.6 sw of centre
        const yn = (wr.y - I.shMid.y) / I.torsoLen; // 0 shoulders, 1 hips
        const inY = Math.min(ramp(yn + 0.35, 0, 0.35), ramp(1.35 - yn, 0, 0.35));
        return Math.min(inX, inY);
      };
      const cross = ramp(I.wrL.x - I.wrR.x, -0.2 * I.sw, 0.25 * I.sw);
      const score = cross * Math.min(inside(I.wrL), inside(I.wrR));
      return { score, match: score >= 0.5 };
    },
    // 💖 머리 위 하트
    heart(I) {
      const upL = ramp(I.nose.y - I.wrL.y, 0.05 * I.sw, 0.4 * I.sw);
      const upR = ramp(I.nose.y - I.wrR.y, 0.05 * I.sw, 0.4 * I.sw);
      const up = Math.min(upL, upR);
      const close = 1 - ramp(dist(I.wrL, I.wrR), 0.25 * I.sw, 0.8 * I.sw);
      const elbowsOut = ramp(Math.abs(I.elL.x - I.elR.x), 0.9 * I.sw, 1.6 * I.sw);
      let score = 0.55 * up + 0.35 * close + 0.1 * elbowsOut;
      if (up < 0.25) score = Math.min(score, 0.35);
      return { score, match: score >= 0.64 };
    },
    // ⬅️ 왼쪽 기울기 (lean toward screen-left)
    lean_left(I) {
      const dx = I.shMid.x - I.hipMid.x;
      const deg = (Math.atan2(dx, Math.max(I.hipMid.y - I.shMid.y, 0.02)) * 180) / Math.PI;
      const s = ramp(-deg, 8, 26);
      return { score: s, match: s >= 0.55 };
    },
    // ➡️ 오른쪽 기울기
    lean_right(I) {
      const dx = I.shMid.x - I.hipMid.x;
      const deg = (Math.atan2(dx, Math.max(I.hipMid.y - I.shMid.y, 0.02)) * 180) / Math.PI;
      const s = ramp(deg, 8, 26);
      return { score: s, match: s >= 0.55 };
    },
    // 🏋️ 무릎 굽히기
    squat(I) {
      const legs = [];
      if (I.kneeL != null) legs.push(I.kneeL);
      if (I.kneeR != null) legs.push(I.kneeR);
      if (!legs.length) return { score: 0, match: false };
      const s = Math.min(...legs.map((k) => ramp(160 - k, 5, 45)));
      return { score: s, match: s >= 0.5 };
    },
    // ⭐ 스타 점프
    star(I) {
      const legs = ramp(dist(I.anL, I.anR), 0.85 * I.sw, 1.5 * I.sw);
      const upL = ramp(I.shL.y - I.wrL.y, 0.05 * I.sw, 0.4 * I.sw);
      const upR = ramp(I.shR.y - I.wrR.y, 0.05 * I.sw, 0.4 * I.sw);
      const wide = ramp(dist(I.wrL, I.wrR), 1.0 * I.sw, 1.7 * I.sw);
      const arms = Math.min(upL, upR, wide);
      const score = 0.5 * legs + 0.5 * arms;
      return { score, match: score >= 0.6 && legs >= 0.45 };
    },
    // 🦩 한 발 들기
    knee_up(I) {
      if (I.kneeL == null && I.kneeR == null) return { score: 0, match: false };
      const side = (kn, an, anOther, knOther, kneeAngle) => {
        if (kneeAngle == null) return 0;
        const bend = ramp(165 - kneeAngle, 10, 60);
        const liftAnk = ramp(anOther.y - an.y, 0.015, 0.11);
        const liftKn = ramp(knOther.y - kn.y, 0.015, 0.09);
        const lift = Math.max(liftAnk, liftKn * 0.88);
        return Math.min(bend, lift);
      };
      const sL = side(I.knL, I.anL, I.anR, I.knR, I.kneeL);
      const sR = side(I.knR, I.anR, I.anL, I.knL, I.kneeR);
      const score = Math.max(sL, sR);
      return { score, match: score >= 0.55 };
    },
    // 🙇 숙여서 인사
    bow(I) {
      const ratio = I.torsoLen / I.sw;
      const torsoScore = ramp(1.0 - ratio, 0.12, 0.45);
      const headNear = ramp(0.6 * I.sw - (I.shMid.y - I.nose.y), 0, 0.45 * I.sw);
      const straight =
        I.kneeL != null && I.kneeR != null
          ? Math.min(ramp(I.kneeL - 135, 0, 25), ramp(I.kneeR - 135, 0, 25))
          : 0.7;
      let score = 0.7 * torsoScore + 0.2 * headNear + 0.1 * straight;
      if (headNear < 0.12) score = Math.min(score, 0.42);
      return { score, match: score >= 0.6 };
    },
  };

  // -------------------------------------------------------------- metadata
  const POSES = [
    { id: 'both_up', name: '양손 만세', emoji: '🙌', hint: '두 손을 하늘로 번쩍!', color: '#ff5fa2' },
    { id: 'left_up', name: '왼손 번쩍', emoji: '🖐️', hint: '왼손을 높이 올려!', color: '#38bdf8' },
    { id: 'right_up', name: '오른손 번쩍', emoji: '✋', hint: '오른손을 높이 올려!', color: '#ffb020' },
    { id: 't_pose', name: 'T자 포즈', emoji: '🅃', hint: '양팔을 옆으로 쭉!', color: '#7c5cff' },
    { id: 'x_cross', name: 'X자 크로스', emoji: '❌', hint: '양팔을 교차해서 X!', color: '#ff4d6d' },
    { id: 'heart', name: '머리 위 하트', emoji: '💖', hint: '머리 위로 하트 만들기!', color: '#ff6fd8' },
    { id: 'lean_left', name: '왼쪽 기울기', emoji: '⬅️', hint: '몸을 화면 왼쪽으로 꺾어!', color: '#2ec5ff' },
    { id: 'lean_right', name: '오른쪽 기울기', emoji: '➡️', hint: '몸을 화면 오른쪽으로 꺾어!', color: '#ffa63d' },
    { id: 'squat', name: '무릎 굽히기', emoji: '🏋️', hint: '무릎을 굽혀 앉았다 일어나!', color: '#4ade80' },
    { id: 'star', name: '스타 점프', emoji: '⭐', hint: '팔은 V, 다리는 벌려!', color: '#ffd60a' },
    { id: 'knee_up', name: '한 발 들기', emoji: '🦩', hint: '한쪽 무릎을 높이 들어!', color: '#ff7a59' },
    { id: 'bow', name: '숙여서 인사', emoji: '🙇', hint: '허리를 굽혀 인사!', color: '#c084fc' },
  ];
  const POSE_BY_ID = {};
  for (const p of POSES) POSE_BY_ID[p.id] = p;

  // --------------------------------------------------- body visibility gate
  // When only the face/head is in the camera frame, MediaPipe still guesses
  // the arms with low visibility or coordinates outside the frame. Those are
  // NOT real dance moves, so nothing may be scored or rewarded unless both
  // shoulders and at least one complete arm (elbow + wrist) are clearly seen
  // inside the actual camera frame.
  const BODY_VIS_MIN = 0.45;
  const FRAME_LO = 0.02;
  const FRAME_HI = 0.98;
  const ARM_VIS_LM = { elL: 13, elR: 14, wrL: 15, wrR: 16 };

  function landmarkSeen(l) {
    if (!l) return false;
    const v = l.visibility == null ? 1 : l.visibility;
    if (!(v >= BODY_VIS_MIN)) return false;
    if (!isFinite(l.x) || !isFinite(l.y)) return false;
    return l.x >= FRAME_LO && l.x <= FRAME_HI && l.y >= FRAME_LO && l.y <= FRAME_HI;
  }

  function bodyCheck(landmarks) {
    const L = landmarks || [];
    const shoulders = landmarkSeen(L[11]) && landmarkSeen(L[12]);
    const armL = landmarkSeen(L[13]) && landmarkSeen(L[15]);
    const armR = landmarkSeen(L[14]) && landmarkSeen(L[16]);
    const ok = shoulders && (armL || armR);
    return { shoulders, armL, armR, bothArms: armL && armR, ok, visible: ok };
  }

  function evaluate(poseId, landmarks, aspect) {
    const fn = EVAL[poseId];
    if (!fn) return { score: 0, match: false, bodyVisible: false, warn: '' };
    if (!bodyCheck(landmarks).ok) {
      return { score: 0, match: false, accuracy: 0, pct: 0, bodyVisible: false, warn: '팔이 안 보여요!' };
    }
    try {
      return Object.assign({ bodyVisible: true, warn: '' }, fn(buildInfo(landmarks, aspect)));
    } catch (e) {
      return { score: 0, match: false, bodyVisible: false, warn: '팔이 안 보여요!' };
    }
  }

  // ------------------------------------------------------------ stick figure
  const BASE = () => ({
    head: { x: 60, y: 24, r: 11 },
    neck: { x: 60, y: 37 },
    shL: { x: 49, y: 46 }, shR: { x: 71, y: 46 },
    elL: { x: 40, y: 64 }, elR: { x: 80, y: 64 },
    wrL: { x: 38, y: 84 }, wrR: { x: 82, y: 84 },
    hipL: { x: 55, y: 83 }, hipR: { x: 65, y: 83 },
    knL: { x: 53, y: 112 }, knR: { x: 67, y: 112 },
    anL: { x: 51, y: 140 }, anR: { x: 69, y: 140 },
    deco: null,
  });
  const set = (j, o) => { for (const k in o) j[k] = Object.assign({}, j[k], o[k]); return j; };
  const mirrorJ = (j) => {
    const out = {};
    for (const k of Object.keys(j)) {
      if (k === 'deco') { out.deco = j.deco; continue; }
      const cur = j[k];
      out[k] = Object.assign({}, cur, { x: 120 - cur.x });
    }
    // swap limbs left <-> right
    const swap = (a, b) => { const t = out[a]; out[a] = out[b]; out[b] = t; };
    swap('shL', 'shR'); swap('elL', 'elR'); swap('wrL', 'wrR');
    swap('hipL', 'hipR'); swap('knL', 'knR'); swap('anL', 'anR');
    return out;
  };

  function stickJoints(poseId) {
    const j = BASE();
    switch (poseId) {
      case 'both_up':
        return set(j, { elL: { x: 42, y: 32 }, wrL: { x: 34, y: 8 }, elR: { x: 78, y: 32 }, wrR: { x: 86, y: 8 } });
      case 'left_up':
        return set(j, { elL: { x: 40, y: 32 }, wrL: { x: 33, y: 8 } });
      case 'right_up':
        return set(j, { elR: { x: 80, y: 32 }, wrR: { x: 87, y: 8 } });
      case 't_pose':
        return set(j, { elL: { x: 28, y: 46 }, wrL: { x: 8, y: 44 }, elR: { x: 92, y: 46 }, wrR: { x: 112, y: 44 } });
      case 'x_cross':
        return set(j, { elL: { x: 41, y: 61 }, wrL: { x: 78, y: 56 }, elR: { x: 79, y: 61 }, wrR: { x: 42, y: 66 } });
      case 'heart':
        return set(j, { elL: { x: 34, y: 34 }, wrL: { x: 56, y: 8 }, elR: { x: 86, y: 34 }, wrR: { x: 64, y: 8 }, deco: 'heart' });
      case 'lean_left': {
        const k = set(j, {
          head: { x: 42, y: 26 }, neck: { x: 44, y: 38 },
          shL: { x: 33, y: 46 }, shR: { x: 55, y: 46 },
          elL: { x: 17, y: 44 }, wrL: { x: 4, y: 34 },
          elR: { x: 70, y: 40 }, wrR: { x: 86, y: 28 },
        });
        return k;
      }
      case 'lean_right': {
        const k = set(j, {
          head: { x: 78, y: 26 }, neck: { x: 76, y: 38 },
          shL: { x: 65, y: 46 }, shR: { x: 87, y: 46 },
          elL: { x: 50, y: 40 }, wrL: { x: 34, y: 28 },
          elR: { x: 103, y: 44 }, wrR: { x: 116, y: 34 },
        });
        return k;
      }
      case 'squat':
        return set(j, {
          head: { x: 60, y: 40 }, neck: { x: 60, y: 52 },
          shL: { x: 49, y: 58 }, shR: { x: 71, y: 58 },
          elL: { x: 37, y: 72 }, wrL: { x: 22, y: 62 },
          elR: { x: 83, y: 72 }, wrR: { x: 98, y: 62 },
          hipL: { x: 54, y: 98 }, hipR: { x: 66, y: 98 },
          knL: { x: 34, y: 112 }, anL: { x: 46, y: 140 },
          knR: { x: 86, y: 112 }, anR: { x: 74, y: 140 },
        });
      case 'star':
        return set(j, {
          elL: { x: 32, y: 32 }, wrL: { x: 11, y: 8 }, elR: { x: 88, y: 32 }, wrR: { x: 109, y: 8 },
          knL: { x: 44, y: 110 }, anL: { x: 27, y: 138 }, knR: { x: 76, y: 110 }, anR: { x: 93, y: 138 },
          deco: 'sparkle',
        });
      case 'knee_up':
        return set(j, {
          elL: { x: 30, y: 40 }, wrL: { x: 8, y: 31 }, elR: { x: 90, y: 40 }, wrR: { x: 112, y: 31 },
          knR: { x: 87, y: 94 }, anR: { x: 68, y: 104 },
        });
      case 'bow':
        return set(j, {
          head: { x: 99, y: 62 }, neck: { x: 86, y: 66 },
          shL: { x: 84, y: 68 }, shR: { x: 88, y: 70 },
          elL: { x: 84, y: 86 }, wrL: { x: 86, y: 106 },
          elR: { x: 92, y: 84 }, wrR: { x: 96, y: 104 },
          hipL: { x: 44, y: 84 }, hipR: { x: 50, y: 84 },
          knL: { x: 42, y: 112 }, anL: { x: 40, y: 140 },
          knR: { x: 52, y: 112 }, anR: { x: 54, y: 140 },
        });
      default:
        return j;
    }
  }

  // ------------------------------------------------------ idol dancers (v2)
  // Stylized 3D-ish virtual idol dancers. Every character is a persistent SVG
  // rig: parts (torso, limbs, head, hair, cloth) are groups posed with
  // transforms, so live coaches can be animated at a full 60fps by updating a
  // handful of attributes per frame (no innerHTML re-parse).
  // 1P mint·sky-blue K-POP · 2P coral·pink idol · 3P gold·purple street.
  const PALETTES = [
    {
      name: '1P', main: '#38c8ff', main2: '#4ff0cf', light: '#e3fbff', mid: '#8fe6ff', dark: '#0b8fd6', deep: '#07518f',
      accent: '#ffe45c', accent2: '#ff7db8',
      bottom: '#1d46a8', bottomLight: '#4b7bff', bottomDark: '#122b72',
      hair: '#23366f', hairLight: '#4d74c9', hairHi: '#9fe4ff', hairDark: '#16224a',
      skin: '#ffd9be', skinLight: '#fff1e3', skinShade: '#e8a882', iris: '#28c0ff', irisDark: '#0b4c86',
      mouth: '#b3305a', tongue: '#ff9db0', blush: '#ff86a6',
      shoe: '#ffffff', shoeAccent: '#38c8ff',
    },
    {
      name: '2P', main: '#ff5fa0', main2: '#ff9678', light: '#ffe4ec', mid: '#ffa6c4', dark: '#d42a6b', deep: '#8c1247',
      accent: '#ffe066', accent2: '#7fe9ff',
      bottom: '#ff4fa3', bottomLight: '#ff92c4', bottomDark: '#c41d75',
      hair: '#6d2749', hairLight: '#b95080', hairHi: '#ffc1dd', hairDark: '#42142d',
      skin: '#ffe0cb', skinLight: '#fff4ec', skinShade: '#eeaa8f', iris: '#ff5fa2', irisDark: '#8c134c',
      mouth: '#b52e58', tongue: '#ff9cb0', blush: '#ff8aa1',
      shoe: '#fff8fb', shoeAccent: '#ff5fa0',
    },
    {
      name: '3P', main: '#ffc21a', main2: '#ffdd5c', light: '#fff6c9', mid: '#ffe580', dark: '#c98a00', deep: '#7d4c00',
      accent: '#8f5bff', accent2: '#ff7fd0',
      bottom: '#5b34c9', bottomLight: '#8a63ea', bottomDark: '#341a86',
      hair: '#37296b', hairLight: '#6a52b8', hairHi: '#ffd968', hairDark: '#1f1645',
      skin: '#f7caa4', skinLight: '#ffe8d3', skinShade: '#d89b6d', iris: '#ffb020', irisDark: '#7d4a00',
      mouth: '#a83c36', tongue: '#ff9d8f', blush: '#ff9377',
      shoe: '#fffdf4', shoeAccent: '#8f5bff',
    },
  ];
  const INK = '#2a1240';
  const IDOL_VIEWBOX = '-4 -26 128 182';
  const LEG_LEN = 28.5, ARM_LEN = 19.5;
  let idolDefsDone = false;

  const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
  const lerpP = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const addP = (p, dx, dy) => ({ x: p.x + dx, y: p.y + dy });
  const midP = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const pathOf = (pts) => pts.map((p, i) => (i ? 'L' : 'M') + f1(p.x) + ' ' + f1(p.y)).join(' ');

  // Gradients shared by every idol SVG (defined once in a hidden SVG in <body>).
  function ensureIdolDefs() {
    if (idolDefsDone || typeof document === 'undefined' || !document.body) return;
    idolDefsDone = true;
    if (document.getElementById('dpi-idol-defs')) return;
    const defs = [];
    PALETTES.forEach((p, i) => {
      defs.push(
        `<radialGradient id="dpi-skin-${i}" cx="0.36" cy="0.28" r="0.88"><stop offset="0" stop-color="${p.skinLight}"/><stop offset="0.55" stop-color="${p.skin}"/><stop offset="1" stop-color="${p.skinShade}"/></radialGradient>`,
        `<linearGradient id="dpi-top-${i}" x1="0.12" y1="0" x2="0.86" y2="1"><stop offset="0" stop-color="${p.light}"/><stop offset="0.32" stop-color="${p.main2}"/><stop offset="0.62" stop-color="${p.main}"/><stop offset="1" stop-color="${p.dark}"/></linearGradient>`,
        `<linearGradient id="dpi-bot-${i}" x1="0.15" y1="0" x2="0.85" y2="1"><stop offset="0" stop-color="${p.bottomLight}"/><stop offset="0.55" stop-color="${p.bottom}"/><stop offset="1" stop-color="${p.bottomDark}"/></linearGradient>`,
        `<linearGradient id="dpi-hair-${i}" x1="0.1" y1="0" x2="0.9" y2="1"><stop offset="0" stop-color="${p.hairLight}"/><stop offset="0.48" stop-color="${p.hair}"/><stop offset="1" stop-color="${p.hairDark}"/></linearGradient>`,
        `<linearGradient id="dpi-hairback-${i}" x1="0" y1="0" x2="0.85" y2="1"><stop offset="0" stop-color="${p.hairLight}"/><stop offset="0.55" stop-color="${p.hair}"/><stop offset="1" stop-color="${p.hairDark}"/></linearGradient>`,
        `<radialGradient id="dpi-iris-${i}" cx="0.4" cy="0.32" r="0.78"><stop offset="0" stop-color="#ffffff"/><stop offset="0.32" stop-color="${p.mid}"/><stop offset="0.7" stop-color="${p.iris}"/><stop offset="1" stop-color="${p.irisDark}"/></radialGradient>`,
        `<radialGradient id="dpi-ball-${i}" cx="0.35" cy="0.3" r="0.82"><stop offset="0" stop-color="${p.light}"/><stop offset="0.55" stop-color="${p.main}"/><stop offset="1" stop-color="${p.dark}"/></radialGradient>`
      );
    });
    defs.push(
      `<radialGradient id="dpi-shadow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#160830" stop-opacity=".46"/><stop offset="0.62" stop-color="#160830" stop-opacity=".24"/><stop offset="1" stop-color="#160830" stop-opacity="0"/></radialGradient>`,
      `<linearGradient id="dpi-gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff4ad"/><stop offset="0.5" stop-color="#ffd23e"/><stop offset="1" stop-color="#e09a00"/></linearGradient>`,
      `<radialGradient id="dpi-heart" cx="0.36" cy="0.3" r="0.85"><stop offset="0" stop-color="#ffb8dc"/><stop offset="0.55" stop-color="#ff4f9e"/><stop offset="1" stop-color="#c4146a"/></radialGradient>`
    );
    const host = document.createElement('div');
    host.id = 'dpi-idol-defs';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;';
    host.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" focusable="false"><defs>${defs.join('')}</defs></svg>`;
    document.body.appendChild(host);
  }

  // ------------------------------------------------ idol part artwork
  function hairBackSVG(idx, p) {
    const base = `<path d="M -13.4 -1.5 C -14 -10.6 -7.6 -16.2 0 -16.2 C 7.6 -16.2 14 -10.6 13.4 -1.5 L 13.2 3.4 Q 0 7.6 -13.2 3.4 Z" fill="url(#dpi-hairback-${idx})" stroke="${INK}" stroke-width="1.8" stroke-linejoin="round"/>`;
    if (idx === 0) {
      // Long high ponytail with sky-blue highlights and a gold hair ring.
      return base +
        `<path d="M 5.5 -14.5 C 12 -18 20.5 -12.5 22 -1.5 C 23.4 9.5 19 21 13.5 30.5 C 16.5 20 16 10 11 4 C 8.5 0.8 6 -4.5 5.5 -14.5 Z" fill="url(#dpi-hairback-0)" stroke="${INK}" stroke-width="1.8" stroke-linejoin="round"/>` +
        `<path d="M 10 -12.4 C 15 -11.6 19 -6.4 19.4 0.6 C 19.8 7 18.2 14 15.8 21" fill="none" stroke="${p.hairHi}" stroke-width="2" stroke-linecap="round" opacity=".85"/>` +
        `<path d="M 8 -6 C 11 0.5 13 8 12.5 17" fill="none" stroke="${p.hairDark}" stroke-width="1.4" stroke-linecap="round" opacity=".55"/>` +
        `<ellipse cx="6.2" cy="-13.6" rx="3.8" ry="2.5" transform="rotate(26 6.2 -13.6)" fill="url(#dpi-gold)" stroke="${INK}" stroke-width="1.3"/>`;
    }
    if (idx === 1) {
      // Twin tails with yellow scrunchies.
      const tail = (sign) => {
        const x = (v) => f1(sign * v);
        return `<path d="M ${x(11.5)} -8.5 C ${x(19)} -10.4 ${x(24.5)} -3.4 ${x(23.4)} 5.4 C ${x(22.4)} 14 ${x(17.4)} 21.4 ${x(12.2)} 27.4 C ${x(14.4)} 19 ${x(15)} 10.5 ${x(13.6)} 3.4 C ${x(13)} -0.4 ${x(12.4)} -4.4 ${x(11.5)} -8.5 Z" fill="url(#dpi-hairback-1)" stroke="${INK}" stroke-width="1.8" stroke-linejoin="round"/>` +
          `<path d="M ${x(15.4)} -7.2 C ${x(20)} -5.2 ${x(21.8)} 1.4 ${x(20.6)} 8.4 C ${x(19.8)} 13.6 ${x(17.6)} 18.6 ${x(15)} 22.2" fill="none" stroke="${p.hairHi}" stroke-width="1.8" stroke-linecap="round" opacity=".85"/>` +
          `<ellipse cx="${x(12.6)}" cy="-7.8" rx="3.4" ry="2.9" fill="${p.accent}" stroke="${INK}" stroke-width="1.4"/>`;
      };
      return base + tail(-1) + tail(1);
    }
    // Short street-style back hair with spiky nape tufts.
    return base +
      `<path d="M -12.4 1.2 L -14.2 6.6 L -8.8 4.4 Z" fill="url(#dpi-hairback-2)" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>` +
      `<path d="M 12.4 1.2 L 14.2 6.6 L 8.8 4.4 Z" fill="url(#dpi-hairback-2)" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>` +
      `<path d="M 0 3.6 L -1.8 8.6 L 1.8 8.6 Z" fill="url(#dpi-hairback-2)" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/>`;
  }

  function headFaceSVG(idx, p) {
    const earring = idx === 2
      ? `<circle cx="13.2" cy="4.8" r="1.9" fill="none" stroke="${p.main}" stroke-width="1.6"/>`
      : '';
    return `<circle cx="-11.4" cy="1.4" r="2.7" fill="${p.skin}" stroke="${INK}" stroke-width="1.6"/>` +
      `<circle cx="11.4" cy="1.4" r="2.7" fill="${p.skin}" stroke="${INK}" stroke-width="1.6"/>` +
      `<path d="M -11.9 0.6 Q -10.8 1.6 -11.3 2.7 M 11.9 0.6 Q 10.8 1.6 11.3 2.7" fill="none" stroke="${p.skinShade}" stroke-width="1" stroke-linecap="round"/>` +
      earring +
      `<path d="M -11.4 -2.2 C -11.4 -9.6 -6.4 -13.2 0 -13.2 C 6.4 -13.2 11.4 -9.6 11.4 -2.2 C 11.4 4.4 8 9.9 3.3 12.6 C 1.8 13.5 -1.8 13.5 -3.3 12.6 C -8 9.9 -11.4 4.4 -11.4 -2.2 Z" fill="url(#dpi-skin-${idx})" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round"/>` +
      `<path d="M 10.5 -1.4 C 10.8 4.4 7.6 9.5 3 12.2 C 5.4 8 6.5 3 6.4 -2.2 Z" fill="${p.skinShade}" opacity=".2"/>` +
      `<ellipse cx="-7.4" cy="5.7" rx="2.9" ry="1.7" fill="${p.blush}" opacity=".5"/>` +
      `<ellipse cx="7.4" cy="5.7" rx="2.9" ry="1.7" fill="${p.blush}" opacity=".5"/>` +
      `<path d="M -0.6 3.6 Q 0.2 4.5 1 3.7" fill="none" stroke="${p.skinShade}" stroke-width="1.1" stroke-linecap="round"/>`;
  }

  function exprSVG(idx, p, kind, hideAttr) {
    const openEye = (cx, dir) =>
      `<ellipse cx="${f1(cx)}" cy="1.0" rx="2.9" ry="3.5" fill="#ffffff" stroke="${p.skinShade}" stroke-opacity=".55" stroke-width=".8"/>` +
      `<circle cx="${f1(cx + 0.15)}" cy="1.2" r="2.5" fill="url(#dpi-iris-${idx})"/>` +
      `<circle cx="${f1(cx + 0.15)}" cy="1.3" r="1.2" fill="#1a0b2e"/>` +
      `<circle cx="${f1(cx - 0.75)}" cy="0.15" r="0.95" fill="#ffffff"/>` +
      `<circle cx="${f1(cx + 1.05)}" cy="2.25" r="0.5" fill="#ffffff" fill-opacity=".9"/>` +
      `<path d="M ${f1(cx - 3.5)} 0.1 Q ${f1(cx)} -4.9 ${f1(cx + 3.5)} 0.1" fill="none" stroke="${INK}" stroke-width="2.1" stroke-linecap="round"/>` +
      `<path d="M ${f1(cx + dir * 3.3)} -1.2 L ${f1(cx + dir * 4.6)} -2.2" fill="none" stroke="${INK}" stroke-width="1.3" stroke-linecap="round"/>`;
    const arcEye = (cx, dir) =>
      `<path d="M ${f1(cx - 3.4)} 2.0 Q ${f1(cx)} -2.8 ${f1(cx + 3.4)} 2.0" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/>` +
      `<path d="M ${f1(cx + dir * 3.1)} 1.0 L ${f1(cx + dir * 4.5)} 0.2" fill="none" stroke="${INK}" stroke-width="1.3" stroke-linecap="round"/>`;
    const lidEye = (cx) =>
      `<path d="M ${f1(cx - 3.2)} 1.2 Q ${f1(cx)} 3.2 ${f1(cx + 3.2)} 1.2" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/>`;
    const brow = (raised) =>
      `<path d="M -7.4 ${raised ? -5.4 : -4.4} Q -4.9 ${raised ? -7.0 : -5.8} -2.4 ${raised ? -5.4 : -4.6}" fill="none" stroke="${p.hairDark}" stroke-width="1.35" stroke-linecap="round"/>` +
      `<path d="M 7.4 ${raised ? -5.4 : -4.4} Q 4.9 ${raised ? -7.0 : -5.8} 2.4 ${raised ? -5.4 : -4.6}" fill="none" stroke="${p.hairDark}" stroke-width="1.35" stroke-linecap="round"/>`;
    let s = '';
    if (kind === 'smile') {
      s = brow(false) + openEye(-4.9, -1) + openEye(4.9, 1) +
        `<path d="M -2.6 7.2 Q 0 9.8 2.6 7.2" fill="none" stroke="${p.mouth}" stroke-width="1.7" stroke-linecap="round"/>`;
    } else if (kind === 'happy') {
      s = brow(true) + arcEye(-4.9, -1) + arcEye(4.9, 1) +
        `<path d="M -3.5 6.8 Q 0 12.8 3.5 6.8 Z" fill="${p.mouth}" stroke="${INK}" stroke-width="1" stroke-linejoin="round"/>` +
        `<ellipse cx="0" cy="10.2" rx="1.9" ry="0.85" fill="${p.tongue}"/>`;
    } else if (kind === 'wink') {
      s = brow(true) + openEye(-4.9, -1) + arcEye(4.9, 1) +
        `<path d="M -2.8 7.0 Q 0 11.6 2.8 7.0 Q 0 7.8 -2.8 7.0 Z" fill="${p.mouth}" stroke="${INK}" stroke-width=".9" stroke-linejoin="round"/>`;
    } else {
      s = brow(false) + lidEye(-4.9) + lidEye(4.9) +
        `<path d="M -2.4 7.4 Q 0 9.6 2.4 7.4" fill="none" stroke="${p.mouth}" stroke-width="1.6" stroke-linecap="round"/>`;
    }
    return `<g data-ex="${kind}"${hideAttr}>${s}</g>`;
  }

  function hairFrontSVG(idx, p) {
    if (idx === 0) {
      // Airy see-through bangs, side locks, sky gloss and a gold star pin.
      return `<path d="M -12.4 -1.2 C -12.8 -10 -7 -15.2 0 -15.2 C 7.2 -15.2 12.8 -10 12.4 -1.2 C 11.4 -4.2 9.8 -6.4 8.2 -5 C 7.2 -7.6 5.2 -8.4 3.6 -5.8 C 2.2 -8 0 -8.2 -1.2 -5.4 C -2.8 -7.8 -5.6 -7.2 -6.8 -4.6 C -8.4 -5.8 -10.8 -4 -12.4 -1.2 Z" fill="url(#dpi-hair-0)" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round"/>` +
        `<path d="M -12.2 -2.8 C -13.4 1.6 -13 6 -11.2 9.4 C -11.6 5.4 -11.2 1.8 -10.2 -1.2 Z" fill="url(#dpi-hair-0)" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>` +
        `<path d="M 12.2 -2.8 C 13.4 1.6 13 6 11.2 9.4 C 11.6 5.4 11.2 1.8 10.2 -1.2 Z" fill="url(#dpi-hair-0)" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>` +
        `<path d="M -8.2 -10.2 Q -3.4 -14.4 2.6 -13.8" fill="none" stroke="${p.hairHi}" stroke-width="2" stroke-linecap="round" opacity=".9"/>` +
        `<path d="M 6 -12.8 Q 8.8 -11.2 10.4 -8.8" fill="none" stroke="${p.hairHi}" stroke-width="1.5" stroke-linecap="round" opacity=".8"/>` +
        `<path transform="translate(-8.2 -7.4) scale(0.95)" d="M 0 -3.4 L 1 -1.1 L 3.4 -0.9 L 1.5 0.7 L 2.2 3.2 L 0 1.8 L -2.2 3.2 L -1.5 0.7 L -3.4 -0.9 L -1 -1.1 Z" fill="url(#dpi-gold)" stroke="${INK}" stroke-width=".9" stroke-linejoin="round"/>`;
    }
    if (idx === 1) {
      // Full straight bangs with heart parting, curled side locks and a heart pin.
      return `<path d="M -12.4 0.2 C -12.8 -9.8 -7 -15.4 0 -15.4 C 7.2 -15.4 12.8 -9.8 12.4 0.2 C 11.4 -1.2 10.6 -2.4 10.2 -4.4 C 9.2 -3.4 8 -4 7.2 -5.8 C 6.2 -3.8 5 -3.8 4.2 -6 C 3 -3.6 1.8 -3.6 1 -6.4 C 0 -3.8 -1.2 -3.8 -2.2 -6 C -3.2 -3.6 -4.4 -3.6 -5.4 -6 C -6.4 -3.8 -7.6 -3.8 -8.4 -5.6 C -9.6 -3.4 -11 -2 -12.4 0.2 Z" fill="url(#dpi-hair-1)" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round"/>` +
        `<path d="M -12.4 -1.6 C -14.2 2.6 -14 7.4 -12.2 11.2 C -12.6 6.6 -12 2.6 -10.8 -1 Z" fill="url(#dpi-hair-1)" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>` +
        `<path d="M 12.4 -1.6 C 14.2 2.6 14 7.4 12.2 11.2 C 12.6 6.6 12 2.6 10.8 -1 Z" fill="url(#dpi-hair-1)" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>` +
        `<path d="M -8.4 -10 Q -3.2 -14.6 3 -14" fill="none" stroke="${p.hairHi}" stroke-width="2" stroke-linecap="round" opacity=".9"/>` +
        `<path d="M 6.4 -13 Q 9.2 -11.2 10.6 -8.4" fill="none" stroke="${p.hairHi}" stroke-width="1.5" stroke-linecap="round" opacity=".8"/>` +
        `<g transform="translate(8.4 -7.4)"><path transform="scale(0.62)" d="M 0 5.2 C -5.6 -2.8 -14 2 0 13.4 C 14 2 5.6 -2.8 0 5.2 Z" fill="${p.accent}" stroke="${INK}" stroke-width="1.4"/></g>`;
    }
    // Side-swept street bangs with a gold headband.
    return `<path d="M -12.6 -0.4 C -13 -10.4 -6.6 -15.6 0.6 -15.4 C 8 -15.4 13.2 -10 12.8 -0.6 C 11.2 -5 8.2 -7.6 3.6 -8.8 C 0.4 -9.8 -4 -8.6 -6.8 -5.8 C -9 -3.8 -10.8 -2.2 -12.6 -0.4 Z" fill="url(#dpi-hair-2)" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round"/>` +
      `<path d="M 4.6 -9.8 L 10.4 -3.2 L 7.4 -7.4 Z" fill="url(#dpi-hair-2)" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>` +
      `<path d="M -7.6 -10.6 Q -1.6 -15 5 -13.6" fill="none" stroke="${p.hairHi}" stroke-width="2.1" stroke-linecap="round" opacity=".9"/>` +
      `<path d="M -12.6 -5.4 Q 0 -17.6 12.6 -5.4" fill="none" stroke="${INK}" stroke-width="4.4" stroke-linecap="round"/>` +
      `<path d="M -12.6 -5.4 Q 0 -17.6 12.6 -5.4" fill="none" stroke="url(#dpi-gold)" stroke-width="2.8" stroke-linecap="round"/>` +
      `<path d="M -8.2 -11.6 Q -3.6 -15 1.6 -14.8" fill="none" stroke="#ffffff" stroke-width="1" stroke-linecap="round" opacity=".8"/>`;
  }

  function torsoSVG(idx, p) {
    const neck = `<path d="M 0 -34 L 0 -45.5" fill="none" stroke="${INK}" stroke-width="8.8" stroke-linecap="round"/>` +
      `<path d="M 0 -34 L 0 -45.5" fill="none" stroke="${p.skinShade}" stroke-width="6.4" stroke-linecap="round"/>` +
      `<path d="M -0.7 -35 L -0.7 -44.5" fill="none" stroke="${p.skin}" stroke-width="4.2" stroke-linecap="round"/>` +
      `<path d="M -3.2 -37.6 Q 0 -40.2 3.2 -37.6" fill="none" stroke="${p.skinShade}" stroke-width="1.2" stroke-linecap="round" opacity=".7"/>`;
    if (idx === 0) {
      return neck +
        `<path d="M -12.6 -36.2 Q -11.6 -40.6 -4.8 -40 L 4.8 -40 Q 11.6 -40.6 12.6 -36.2 L 9.9 -22 Q 8.6 -6 6.2 2.2 L -6.2 2.2 Q -8.6 -6 -9.9 -22 Z" fill="url(#dpi-top-0)" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round"/>` +
        `<path d="M 12.2 -35.6 L 9.6 -22 Q 8.3 -6 6 2 L 2.4 2 Q 4.6 -8 5.4 -22 Q 6.2 -32 7 -39 Z" fill="${p.deep}" opacity=".22"/>` +
        `<path d="M -9.8 -33 Q -8 -36 -4.6 -36.4" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity=".65"/>` +
        `<path d="M -5 -40 Q 0 -32.8 5 -40" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round"/>` +
        `<path d="M -9.4 -28.4 L 0 -31.2 L 9.4 -28.4" fill="none" stroke="${p.main2}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path d="M -9.2 -24.8 L 9.2 -24.8" fill="none" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round" opacity=".85"/>` +
        `<text x="0" y="-11.4" text-anchor="middle" font-family="Jua, 'Noto Sans KR', sans-serif" font-size="15" font-weight="900" fill="#ffffff" stroke="${p.dark}" stroke-width="0.8">1</text>` +
        `<path d="M -6.2 -1 Q 0 0.8 6.2 -1" fill="none" stroke="${p.dark}" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>`;
    }
    if (idx === 1) {
      return neck +
        `<path d="M -12.4 -36.4 Q 0 -41 12.4 -36.4 L 9.5 -20 Q 8.3 -6 6 1.6 L -6 1.6 Q -8.3 -6 -9.5 -20 Z" fill="url(#dpi-top-1)" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round"/>` +
        `<path d="M 12 -36 L 9.2 -20 Q 8 -6 5.8 1.6 L 2.2 1.6 Q 4.4 -8 5.2 -21 Q 5.9 -31 6.8 -39.4 Z" fill="${p.deep}" opacity=".2"/>` +
        `<path d="M -9.6 -32.6 Q -7.6 -36 -4 -36.4" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity=".6"/>` +
        `<path d="M -6.6 -38.6 Q 0 -30 6.6 -38.6" fill="none" stroke="#ffffff" stroke-width="2.8" stroke-linecap="round"/>` +
        `<path transform="translate(0 -17.6) scale(0.72)" d="M 0 5.2 C -5.6 -2.8 -14 2 0 13.4 C 14 2 5.6 -2.8 0 5.2 Z" fill="#ffffff" stroke="${p.dark}" stroke-width="1.6" stroke-linejoin="round"/>` +
        `<path d="M -6.2 -1.2 Q 0 0.6 6.2 -1.2" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" opacity=".9"/>` +
        `<g transform="translate(-5.4 -37.2)"><path d="M 0 0 L -4 -2.2 L -4 2.2 Z M 0 0 L 4 -2.2 L 4 2.2 Z" fill="${p.accent}" stroke="${INK}" stroke-width="1"/><circle r="1.4" fill="${p.accent}"/></g>`;
    }
    return neck +
      `<path d="M -9 -37.4 Q 0 -46.6 9 -37.4 Q 4.4 -41.4 0 -41.4 Q -4.4 -41.4 -9 -37.4 Z" fill="${p.accent}" stroke="${INK}" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<path d="M -13.6 -34.8 Q -12.6 -40.4 -4.6 -40 L 4.6 -40 Q 12.6 -40.4 13.6 -34.8 L 11.6 -16 Q 10.8 -1.6 8.8 3 L -8.8 3 Q -10.8 -1.6 -11.6 -16 Z" fill="url(#dpi-top-2)" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round"/>` +
      `<path d="M 13.2 -34 L 11.2 -16 Q 10.4 -2 8.6 3 L 4.2 3 Q 6.4 -8 7.2 -21 Q 7.8 -32 8.4 -39.4 Z" fill="${p.deep}" opacity=".24"/>` +
      `<path d="M -13 -24 L 11.6 -30.6" fill="none" stroke="${p.accent}" stroke-width="3.4" stroke-linecap="round"/>` +
      `<path d="M -12.2 -19 L 10.4 -25.4" fill="none" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round" opacity=".85"/>` +
      `<text x="0" y="-10.8" text-anchor="middle" font-family="Jua, 'Noto Sans KR', sans-serif" font-size="16" font-weight="900" fill="${p.main2}" stroke="${p.bottomDark}" stroke-width="0.9">3</text>` +
      `<path d="M -3.2 -37.6 L -3.8 -27.4 M 3.2 -37.6 L 3.8 -27.4" fill="none" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>` +
      `<circle cx="-3.8" cy="-26.8" r="1.2" fill="${p.accent}"/><circle cx="3.8" cy="-26.8" r="1.2" fill="${p.accent}"/>` +
      `<path d="M -8.9 1.4 Q 0 3 8.9 1.4" fill="none" stroke="${p.accent}" stroke-width="2" stroke-linecap="round"/>`;
  }

  function clothSVG(idx, p) {
    if (idx === 0) {
      // Pleated sky-blue skirt with white hem trim and mint belt.
      return `<path d="M -7.8 -2.6 L 7.8 -2.6 L 11.6 9.4 Q 5.6 12.4 0 11.4 Q -5.6 12.4 -11.6 9.4 Z" fill="url(#dpi-bot-0)" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>` +
        `<path d="M -3.8 -1.4 L -5.6 10.6 M 0 -1.6 L 0 11.2 M 3.8 -1.4 L 5.6 10.6" fill="none" stroke="${p.bottomDark}" stroke-width="1.2" stroke-linecap="round" opacity=".75"/>` +
        `<path d="M -10.2 8.6 Q 0 12.6 10.2 8.6" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>` +
        `<rect x="-8.2" y="-4.4" width="16.4" height="3.2" rx="1.6" fill="${p.light}" stroke="${INK}" stroke-width="1.2"/>` +
        `<circle cx="0" cy="-2.8" r="1.9" fill="url(#dpi-gold)" stroke="${INK}" stroke-width=".9"/>`;
    }
    if (idx === 1) {
      // Coral flared skort with a gold heart buckle.
      return `<path d="M -7.8 -2.6 L 7.8 -2.6 L 10.8 8.2 Q 0 11.8 -10.8 8.2 Z" fill="url(#dpi-bot-1)" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>` +
        `<path d="M -9.4 7.2 Q 0 10.4 9.4 7.2" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>` +
        `<rect x="-8.2" y="-4.4" width="16.4" height="3.2" rx="1.6" fill="${p.bottomDark}" stroke="${INK}" stroke-width="1.2"/>` +
        `<path transform="translate(0 -2.9) scale(0.36)" d="M 0 5.2 C -5.6 -2.8 -14 2 0 13.4 C 14 2 5.6 -2.8 0 5.2 Z" fill="url(#dpi-gold)" stroke="${INK}" stroke-width="2.6"/>`;
    }
    // Purple belt with a gold buckle, a beaded gold chain and an accent strap.
    return `<path d="M 7.2 -0.6 Q 12.4 5.2 7.2 11.2 Q 3.8 15.4 6.4 20.2" fill="none" stroke="${p.main}" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="0.1 3.4"/>` +
      `<rect x="-8.6" y="-3.8" width="17.2" height="4.4" rx="2.2" fill="${p.bottomDark}" stroke="${INK}" stroke-width="1.4"/>` +
      `<rect x="-2" y="-4.2" width="4" height="5.2" rx="1.3" fill="url(#dpi-gold)" stroke="${INK}" stroke-width=".9"/>` +
      `<path d="M -11.6 1 Q -8.4 4.2 -10.6 8.6" fill="none" stroke="${p.accent2}" stroke-width="2" stroke-linecap="round"/>`;
  }

  function thighSVG(idx, p) {
    if (idx === 0) {
      return `<path d="M 0 0 L 0 11" fill="none" stroke="${INK}" stroke-width="12.4" stroke-linecap="round"/>` +
        `<path d="M 0 0 L 0 11" fill="none" stroke="${p.bottom}" stroke-width="9.8" stroke-linecap="round"/>` +
        `<path d="M 0 10 L 0 28.5" fill="none" stroke="${INK}" stroke-width="9.2" stroke-linecap="round"/>` +
        `<path d="M 0 10 L 0 28.5" fill="none" stroke="${p.skin}" stroke-width="6.6" stroke-linecap="round"/>` +
        `<path d="M -1.3 13 L -1.3 26" fill="none" stroke="${p.skinLight}" stroke-width="1.6" stroke-linecap="round" opacity=".7"/>`;
    }
    if (idx === 1) {
      return `<path d="M 0 0 L 0 14.5" fill="none" stroke="${INK}" stroke-width="13.6" stroke-linecap="round"/>` +
        `<path d="M 0 0 L 0 14.5" fill="none" stroke="${p.bottom}" stroke-width="11" stroke-linecap="round"/>` +
        `<path d="M -2.7 2 L -2.7 12.6" fill="none" stroke="${p.bottomLight}" stroke-width="2" stroke-linecap="round" opacity=".9"/>` +
        `<path d="M -4.7 13.4 L 4.7 13.4" fill="none" stroke="#ffffff" stroke-width="1.7" stroke-linecap="round"/>` +
        `<path d="M 0 13 L 0 28.5" fill="none" stroke="${INK}" stroke-width="9" stroke-linecap="round"/>` +
        `<path d="M 0 13 L 0 28.5" fill="none" stroke="${p.skin}" stroke-width="6.4" stroke-linecap="round"/>` +
        `<path d="M -1.3 16 L -1.3 26" fill="none" stroke="${p.skinLight}" stroke-width="1.6" stroke-linecap="round" opacity=".7"/>`;
    }
    // Baggy purple cargo pants with a gold side stripe and a pocket.
    return `<path d="M 0 0 L 0 28.5" fill="none" stroke="${INK}" stroke-width="15.6" stroke-linecap="round"/>` +
      `<path d="M 0 0 L 0 28.5" fill="none" stroke="${p.bottom}" stroke-width="13" stroke-linecap="round"/>` +
      `<path d="M -3.7 2 L -3.7 27" fill="none" stroke="${p.bottomLight}" stroke-width="2.4" stroke-linecap="round" opacity=".7"/>` +
      `<path d="M 4.4 2 L 4.4 27" fill="none" stroke="${p.bottomDark}" stroke-width="2.4" stroke-linecap="round" opacity=".65"/>` +
      `<path d="M -5.6 9.4 L 5.6 9.4" fill="none" stroke="${p.main}" stroke-width="2" stroke-linecap="round"/>` +
      `<rect x="-8.2" y="13" width="4.8" height="8.4" rx="1.6" fill="${p.bottomLight}" stroke="${INK}" stroke-width="1.1"/>`;
  }

  function shinSVG(idx, p) {
    if (idx === 2) {
      return `<path d="M 0 0 L 0 24.5" fill="none" stroke="${INK}" stroke-width="14" stroke-linecap="round"/>` +
        `<path d="M 0 0 L 0 24.5" fill="none" stroke="${p.bottom}" stroke-width="11.4" stroke-linecap="round"/>` +
        `<path d="M -2.9 2 L -2.9 22" fill="none" stroke="${p.bottomLight}" stroke-width="1.9" stroke-linecap="round" opacity=".7"/>` +
        `<path d="M 3.4 3 L 3.4 21" fill="none" stroke="${p.bottomDark}" stroke-width="1.9" stroke-linecap="round" opacity=".6"/>` +
        `<path d="M 0 21.5 L 0 26.4" fill="none" stroke="${INK}" stroke-width="10.4" stroke-linecap="round"/>` +
        `<path d="M 0 21.5 L 0 26.4" fill="none" stroke="${p.bottomDark}" stroke-width="8.2" stroke-linecap="round"/>` +
        `<path d="M 0 22.8 L 0 27.2" fill="none" stroke="${p.main}" stroke-width="1.5" stroke-linecap="round"/>`;
    }
    return `<path d="M 0 0 L 0 22" fill="none" stroke="${INK}" stroke-width="8.8" stroke-linecap="round"/>` +
      `<path d="M 0 0 L 0 22" fill="none" stroke="${p.skin}" stroke-width="6.2" stroke-linecap="round"/>` +
      `<path d="M -1.3 3 L -1.3 19" fill="none" stroke="${p.skinLight}" stroke-width="1.5" stroke-linecap="round" opacity=".65"/>` +
      `<path d="M 0 20 L 0 28.5" fill="none" stroke="${INK}" stroke-width="9.4" stroke-linecap="round"/>` +
      `<path d="M 0 20 L 0 28.5" fill="none" stroke="#ffffff" stroke-width="7.2" stroke-linecap="round"/>` +
      `<path d="M -2.9 22.2 L 2.9 22.2 M -2.9 24.6 L 2.9 24.6" fill="none" stroke="${p.main}" stroke-width="1.3" stroke-linecap="round"/>`;
  }

  function shoeSVG(idx, p) {
    return `<path d="M -5.8 -2.6 Q -5.8 -5.4 -2.4 -5.4 L 1.2 -5.4 Q 3.6 -4 5.8 -1.6 Q 8.4 0.4 10.4 2.2 Q 11.2 3.4 10.6 5.4 Q 10 6.8 7.8 6.8 L -4.2 6.8 Q -6.6 6.8 -6.4 4.2 Z" fill="${p.shoe}" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>` +
      `<path d="M -5.6 5.3 L 9.9 5.3" fill="none" stroke="${p.shoeAccent}" stroke-width="2" stroke-linecap="round"/>` +
      `<path d="M 0.4 -2.6 L 3.4 -1.2 M 1.6 -0.2 L 4.6 1.2" fill="none" stroke="${p.dark}" stroke-width="1.1" stroke-linecap="round"/>` +
      `<circle cx="-2.4" cy="0.4" r="1.6" fill="${p.shoeAccent}" opacity=".85"/>` +
      `<path d="M -4.6 -3.2 Q -2.2 -4.6 0.4 -4.2" fill="none" stroke="${p.shoeAccent}" stroke-width="1.3" stroke-linecap="round" opacity=".9"/>`;
  }

  function upperArmSVG(idx, p, side) {
    if (idx === 0) {
      // White varsity jacket sleeve with sky cuff and a mint shoulder ball.
      return `<path d="M 0 0 L 0 19.5" fill="none" stroke="${INK}" stroke-width="11.2" stroke-linecap="round"/>` +
        `<path d="M 0 0 L 0 19.5" fill="none" stroke="${p.light}" stroke-width="8.6" stroke-linecap="round"/>` +
        `<path d="M -1.6 3 L -1.6 14" fill="none" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round" opacity=".9"/>` +
        `<path d="M 1.9 4 L 1.9 15" fill="none" stroke="${p.mid}" stroke-width="1.8" stroke-linecap="round" opacity=".8"/>` +
        `<rect x="-4.9" y="14.9" width="9.8" height="3.8" rx="1.9" fill="${p.main}" stroke="${INK}" stroke-width="1.2"/>` +
        `<circle cx="0" cy="0" r="5" fill="url(#dpi-ball-0)" stroke="${INK}" stroke-width="2"/>` +
        `<circle cx="-1.5" cy="-1.6" r="1.5" fill="#ffffff" fill-opacity=".7"/>`;
    }
    if (idx === 1) {
      // Coral puff sleeve with a white cuff.
      return `<path d="M 0 0 L 0 19.5" fill="none" stroke="${INK}" stroke-width="11.6" stroke-linecap="round"/>` +
        `<path d="M 0 0 L 0 19.5" fill="none" stroke="${p.main}" stroke-width="9" stroke-linecap="round"/>` +
        `<path d="M -1.7 3 L -1.7 14" fill="none" stroke="${p.light}" stroke-width="2.1" stroke-linecap="round" opacity=".85"/>` +
        `<path d="M 1.9 4 L 1.9 15" fill="none" stroke="${p.dark}" stroke-width="1.8" stroke-linecap="round" opacity=".6"/>` +
        `<rect x="-5.1" y="14.9" width="10.2" height="3.8" rx="1.9" fill="#ffffff" stroke="${INK}" stroke-width="1.2"/>` +
        `<circle cx="0" cy="0" r="5.2" fill="url(#dpi-ball-1)" stroke="${INK}" stroke-width="2"/>` +
        `<circle cx="-1.6" cy="-1.7" r="1.5" fill="#ffffff" fill-opacity=".7"/>`;
    }
    // Oversized gold street tee sleeve over a bare arm.
    return `<path d="M 0 9.5 L 0 19.5" fill="none" stroke="${INK}" stroke-width="9.4" stroke-linecap="round"/>` +
      `<path d="M 0 9.5 L 0 19.5" fill="none" stroke="${p.skin}" stroke-width="6.8" stroke-linecap="round"/>` +
      `<path d="M -1.4 12 L -1.4 17.6" fill="none" stroke="${p.skinLight}" stroke-width="1.5" stroke-linecap="round" opacity=".65"/>` +
      `<path d="M 0 0 L 0 10.5" fill="none" stroke="${INK}" stroke-width="12.2" stroke-linecap="round"/>` +
      `<path d="M 0 0 L 0 10.5" fill="none" stroke="${p.main}" stroke-width="9.6" stroke-linecap="round"/>` +
      `<path d="M -1.7 2.4 L -1.7 8.4" fill="none" stroke="${p.light}" stroke-width="2.1" stroke-linecap="round" opacity=".9"/>` +
      `<path d="M -4.6 9.4 L 4.6 9.4" fill="none" stroke="${p.accent}" stroke-width="2" stroke-linecap="round"/>` +
      `<circle cx="0" cy="0" r="5.1" fill="url(#dpi-ball-2)" stroke="${INK}" stroke-width="2"/>` +
      `<circle cx="-1.5" cy="-1.6" r="1.5" fill="#ffffff" fill-opacity=".7"/>`;
  }

  function foreArmSVG(idx, p, side) {
    return `<circle cx="0" cy="0" r="3.5" fill="${p.skin}"/>` +
      `<path d="M 0 0 L 0 19.5" fill="none" stroke="${INK}" stroke-width="9" stroke-linecap="round"/>` +
      `<path d="M 0 0 L 0 19.5" fill="none" stroke="${p.skin}" stroke-width="6.4" stroke-linecap="round"/>` +
      `<path d="M -1.3 4 L -1.3 14" fill="none" stroke="${p.skinLight}" stroke-width="1.5" stroke-linecap="round" opacity=".65"/>` +
      `<rect x="-4.2" y="10.2" width="8.4" height="3.5" rx="1.7" fill="${p.accent}" stroke="${INK}" stroke-width="1.1"/>` +
      `<ellipse cx="4.1" cy="18.2" rx="1.6" ry="2.4" transform="rotate(22 4.1 18.2)" fill="${p.skin}" stroke="${INK}" stroke-width="1.2"/>` +
      `<circle cx="0" cy="19.5" r="4.8" fill="url(#dpi-skin-${idx})" stroke="${INK}" stroke-width="1.9"/>` +
      `<path d="M -0.2 21.8 L 0.4 24.2 M 1.8 21.4 L 2.9 23.2" fill="none" stroke="${p.skinShade}" stroke-width="1" stroke-linecap="round"/>` +
      `<circle cx="-1.5" cy="18.1" r="1.4" fill="#ffffff" fill-opacity=".55"/>`;
  }

  // Joint positions -> bone angles & part transforms.
  function boneAng(dx, dy) { return (Math.atan2(-dx, dy) * 180) / Math.PI; }
  function computeIdolGeom(j, meta) {
    meta = meta || {};
    const shMid = midP(j.shL, j.shR), hipMid = midP(j.hipL, j.hipR);
    const torsoAng = meta.torsoAng != null ? meta.torsoAng : (Math.atan2(shMid.x - hipMid.x, hipMid.y - shMid.y) * 180) / Math.PI;
    const headAng = meta.headAng != null ? meta.headAng : torsoAng;
    const armOf = (sh, el, wr) => {
      const a = boneAng(el.x - sh.x, el.y - sh.y);
      const fa = boneAng(wr.x - el.x, wr.y - el.y);
      return { x: sh.x, y: sh.y, a, rel: fa - a };
    };
    const legOf = (hip, kn, an) => {
      const a = boneAng(kn.x - hip.x, kn.y - hip.y);
      const sa = boneAng(an.x - kn.x, an.y - kn.y);
      return { x: hip.x, y: hip.y, a, rel: sa - a };
    };
    const groundY = j.shadowY != null ? j.shadowY : Math.max(j.anL.y, j.anR.y);
    const jump = Math.max(0, groundY - Math.max(j.anL.y, j.anR.y));
    return {
      head: { x: j.head.x, y: j.head.y, a: headAng },
      torso: { x: hipMid.x, y: hipMid.y, a: torsoAng },
      armL: armOf(j.shL, j.elL, j.wrL), armR: armOf(j.shR, j.elR, j.wrR),
      legL: legOf(j.hipL, j.knL, j.anL), legR: legOf(j.hipR, j.knR, j.anR),
      shadow: { cx: (j.anL.x + j.anR.x) / 2, cy: groundY + 3.4, rx: 21 - Math.min(6, jump * 0.4), ry: 5.2 - Math.min(1.4, jump * 0.08) },
      hands: { L: j.wrL, R: j.wrR },
    };
  }

  function idolBody(idx, geom, meta) {
    const p = PALETTES[idx];
    const m = meta || {};
    const hairSw = m.hairSwing || 0;
    const clothSw = m.clothSwing || 0;
    const hipTilt = m.hipTilt || 0;
    const expr = m.expr || 'happy';
    const deco = m.deco || null;
    const g = geom;
    const hide = (k) => (expr === k ? '' : ' display="none"');
    let out = '';

    // 1. stage floor shadow
    out += `<ellipse data-part="shadow" cx="${f1(g.shadow.cx)}" cy="${f1(g.shadow.cy)}" rx="${f1(g.shadow.rx)}" ry="${f1(g.shadow.ry)}" fill="url(#dpi-shadow)"/>`;

    // 2. back hair (behind the body)
    out += `<g data-part="hairBack" transform="translate(${f1(g.head.x)} ${f1(g.head.y)}) rotate(${f1(g.head.a + hairSw)})">${hairBackSVG(idx, p)}</g>`;

    // 3. legs (thigh group -> shin group -> shoe)
    const legMarkup = (side, L) => {
      const flip = side === 'L' ? ' scale(-1 1)' : '';
      return `<g data-part="leg${side}" transform="translate(${f1(L.x)} ${f1(L.y)}) rotate(${f1(L.a)})">` +
        thighSVG(idx, p) +
        `<g data-part="shin${side}" transform="translate(0 ${LEG_LEN}) rotate(${f1(L.rel)})">` +
          shinSVG(idx, p) +
          `<g transform="translate(0 ${LEG_LEN})${flip}">${shoeSVG(idx, p)}</g>` +
        `</g>` +
      `</g>`;
    };
    out += legMarkup('L', g.legL) + legMarkup('R', g.legR);

    // 4. skirt / waist cloth (follow-through swing)
    out += `<g data-part="cloth" transform="translate(${f1(g.torso.x)} ${f1(g.torso.y)}) rotate(${f1(hipTilt + clothSw)})">${clothSVG(idx, p)}</g>`;

    // 5. torso + top
    out += `<g data-part="torso" transform="translate(${f1(g.torso.x)} ${f1(g.torso.y)}) rotate(${f1(g.torso.a)})">${torsoSVG(idx, p)}</g>`;

    // 6. arms (upper arm group -> forearm group -> hand)
    const armMarkup = (side, A) =>
      `<g data-part="arm${side}" transform="translate(${f1(A.x)} ${f1(A.y)}) rotate(${f1(A.a)})">` +
        upperArmSVG(idx, p, side) +
        `<g data-part="fore${side}" transform="translate(0 ${ARM_LEN}) rotate(${f1(A.rel)})">` +
          foreArmSVG(idx, p, side) +
        `</g>` +
      `</g>`;
    out += armMarkup('L', g.armL) + armMarkup('R', g.armR);

    // 7. head: face, expressions, front hair
    out += `<g data-part="head" transform="translate(${f1(g.head.x)} ${f1(g.head.y)}) rotate(${f1(g.head.a)})">` +
      headFaceSVG(idx, p) +
      exprSVG(idx, p, 'smile', hide('smile')) +
      exprSVG(idx, p, 'happy', hide('happy')) +
      exprSVG(idx, p, 'wink', hide('wink')) +
      exprSVG(idx, p, 'blink', hide('blink')) +
      `<g data-part="hairFront" transform="rotate(${f1(hairSw * 0.45)})">${hairFrontSVG(idx, p)}</g>` +
    `</g>`;

    // 8. pose decorations
    const hx = g.hands ? (g.hands.L.x + g.hands.R.x) / 2 : 60;
    const hy = g.hands ? Math.min(g.hands.L.y, g.hands.R.y) - 13 : 12;
    out += `<g data-part="decoHeart"${deco === 'heart' ? '' : ' display="none"'} transform="translate(${f1(hx)} ${f1(hy)})">` +
      `<path d="M 0 5 C -5.4 -3.4 -14.4 1.6 0 14 C 14.4 1.6 5.4 -3.4 0 5 Z" fill="url(#dpi-heart)" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>` +
      `<ellipse cx="-4.4" cy="2.6" rx="2.4" ry="1.4" fill="#ffffff" fill-opacity=".75"/></g>`;
    out += `<g data-part="decoSparkle"${deco === 'sparkle' ? '' : ' display="none"'}>` +
      `<text x="4" y="26" font-size="15">✨</text><text x="98" y="20" font-size="15">✨</text></g>`;

    return out;
  }

  function idolSVG(idx, geom, meta, opts) {
    opts = opts || {};
    return `<svg class="dancer-svg${opts.live ? ' live' : ''}" viewBox="${IDOL_VIEWBOX}" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true">` +
      `<g class="dancer-body">${idolBody(idx, geom, meta)}</g></svg>`;
  }

  // Static character SVG from joints (legacy static poses, "next routine" preview, initial markup).
  function characterSVG(poseId, opts) {
    opts = opts || {};
    ensureIdolDefs();
    const pIdx = Math.max(0, Math.min(2, opts.player == null ? 0 : opts.player | 0));
    const j = opts.joints || stickJoints(poseId);
    const geom = computeIdolGeom(j, {});
    const meta = {
      expr: opts.expr || (opts.happy === false ? 'smile' : 'happy'),
      deco: j.deco || opts.deco || null,
      hairSwing: opts.hairSwing || 0,
      clothSwing: opts.clothSwing || 0,
      hipTilt: 0,
    };
    return idolSVG(pIdx, geom, meta, { live: opts.live !== false });
  }

  // ---- persistent live rig: attach once, then pose every frame ----------------
  function attachIdol(el, playerIdx, opts) {
    if (!el) return null;
    const pIdx = Math.max(0, Math.min(2, playerIdx == null ? 0 : playerIdx | 0));
    if (el.__idol && el.__idol.player === pIdx && el.__idol.svg && el.__idol.svg.parentNode === el) return el.__idol;
    ensureIdolDefs();
    const joints = (opts && opts.joints) || routineJointSet((opts && opts.routineId) || ROUTINES[0].id, (opts && opts.phase) || 0);
    el.innerHTML = characterSVG(null, { player: pIdx, joints, live: true, happy: true });
    const svg = el.querySelector('svg.dancer-svg');
    if (!svg) return null;
    const q = (sel) => svg.querySelector(sel);
    const parts = {
      player: pIdx, el, svg,
      shadow: q('[data-part="shadow"]'),
      hairBack: q('[data-part="hairBack"]'),
      hairFront: q('[data-part="hairFront"]'),
      legL: q('[data-part="legL"]'), shinL: q('[data-part="shinL"]'),
      legR: q('[data-part="legR"]'), shinR: q('[data-part="shinR"]'),
      cloth: q('[data-part="cloth"]'), torso: q('[data-part="torso"]'),
      armL: q('[data-part="armL"]'), foreL: q('[data-part="foreL"]'),
      armR: q('[data-part="armR"]'), foreR: q('[data-part="foreR"]'),
      head: q('[data-part="head"]'),
      decoHeart: q('[data-part="decoHeart"]'), decoSparkle: q('[data-part="decoSparkle"]'),
      ex: { smile: q('[data-ex="smile"]'), happy: q('[data-ex="happy"]'), wink: q('[data-ex="wink"]'), blink: q('[data-ex="blink"]') },
    };
    el.__idol = parts;
    return parts;
  }

  function setTf(el, s) {
    if (!el) return;
    if (el.__tf !== s) { el.setAttribute('transform', s); el.__tf = s; }
  }
  function setAttrCached(el, k, v) {
    if (!el) return;
    const key = '__a_' + k;
    if (el[key] !== v) { el.setAttribute(k, v); el[key] = v; }
  }
  function setShown(el, show, key) {
    if (!el) return;
    if (el.__shown !== show) {
      if (show) el.removeAttribute('display'); else el.setAttribute('display', 'none');
      el.__shown = show;
    }
  }

  // Applies a computed pose (geom + meta) to an attached rig in place.
  function poseIdol(parts, geom, meta) {
    if (!parts) return;
    const m = meta || {};
    const g = geom;
    const hairSw = m.hairSwing || 0;
    const clothSw = m.clothSwing || 0;
    const hipTilt = m.hipTilt || 0;
    setTf(parts.hairBack, `translate(${f1(g.head.x)} ${f1(g.head.y)}) rotate(${f1(g.head.a + hairSw)})`);
    setTf(parts.head, `translate(${f1(g.head.x)} ${f1(g.head.y)}) rotate(${f1(g.head.a)})`);
    if (parts.hairFront) setTf(parts.hairFront, `rotate(${f1(hairSw * 0.45)})`);
    setTf(parts.torso, `translate(${f1(g.torso.x)} ${f1(g.torso.y)}) rotate(${f1(g.torso.a)})`);
    setTf(parts.cloth, `translate(${f1(g.torso.x)} ${f1(g.torso.y)}) rotate(${f1(hipTilt + clothSw)})`);
    setTf(parts.legL, `translate(${f1(g.legL.x)} ${f1(g.legL.y)}) rotate(${f1(g.legL.a)})`);
    setTf(parts.shinL, `translate(0 ${LEG_LEN}) rotate(${f1(g.legL.rel)})`);
    setTf(parts.legR, `translate(${f1(g.legR.x)} ${f1(g.legR.y)}) rotate(${f1(g.legR.a)})`);
    setTf(parts.shinR, `translate(0 ${LEG_LEN}) rotate(${f1(g.legR.rel)})`);
    setTf(parts.armL, `translate(${f1(g.armL.x)} ${f1(g.armL.y)}) rotate(${f1(g.armL.a)})`);
    setTf(parts.foreL, `translate(0 ${ARM_LEN}) rotate(${f1(g.armL.rel)})`);
    setTf(parts.armR, `translate(${f1(g.armR.x)} ${f1(g.armR.y)}) rotate(${f1(g.armR.a)})`);
    setTf(parts.foreR, `translate(0 ${ARM_LEN}) rotate(${f1(g.armR.rel)})`);
    if (parts.shadow) {
      setAttrCached(parts.shadow, 'cx', f1(g.shadow.cx));
      setAttrCached(parts.shadow, 'cy', f1(g.shadow.cy));
      setAttrCached(parts.shadow, 'rx', f1(g.shadow.rx));
      setAttrCached(parts.shadow, 'ry', f1(g.shadow.ry));
    }
    const expr = m.expr || 'happy';
    if (parts.ex) {
      for (const k in parts.ex) setShown(parts.ex[k], k === expr, k);
    }
    const deco = m.deco || null;
    if (parts.decoHeart) {
      const showHeart = deco === 'heart';
      setShown(parts.decoHeart, showHeart, 'heart');
      if (showHeart) {
        const hx = (g.hands.L.x + g.hands.R.x) / 2;
        const hy = Math.min(g.hands.L.y, g.hands.R.y) - 13;
        setTf(parts.decoHeart, `translate(${f1(hx)} ${f1(hy)}) rotate(${f1(Math.sin((m.time || 0) * 0.006) * 8)})`);
      }
    }
    if (parts.decoSparkle) setShown(parts.decoSparkle, deco === 'sparkle', 'sparkle');
  }

  // ------------------------------------------------ live animation (60fps)
  // Frame-rate independent rig smoothing + cubic crossfade on routine changes,
  // landing knee cushion, hair/cloth follow-through and facial expressions.
  function cloneRig(r) {
    return {
      cx: r.cx, lift: r.lift || 0, crouch: r.crouch || 0, sway: r.sway || 0, lean: r.lean || 0,
      shoulderTilt: r.shoulderTilt || 0, headTilt: r.headTilt || 0,
      handL: { x: r.handL.x, y: r.handL.y }, handR: { x: r.handR.x, y: r.handR.y },
      footL: { x: r.footL.x, y: r.footL.y }, footR: { x: r.footR.x, y: r.footR.y },
      deco: r.deco == null ? null : r.deco,
    };
  }
  function easeCubic(t) { t = t < 0 ? 0 : t > 1 ? 1 : t; return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

  function makeIdolAnimator(playerIdx) {
    return {
      player: playerIdx | 0,
      cur: null, from: null, transStart: 0, transDur: 320, inTransition: false,
      routineId: null, lastNow: 0, hist: [],
      cushion: 0, prevLift: 0,
      rng: 1973 * ((playerIdx | 0) + 1) + 7,
      nextBlinkAt: 0, blinkUntil: 0, nextWinkAt: 0, winkUntil: 0,
      transitions: 0, transitionLog: [], lastStepDeg: 0, maxStepDeg: 0,
      lastTransitionMaxStep: 0, prevJoints: null, prevLean: 0, prevHeadAng: 0,
      expr: 'happy', inTrans: false,
    };
  }
  function rand01(a) { a.rng = (a.rng * 9301 + 49297) % 233280; return a.rng / 233280; }

  function idolAnimatorReset(a) {
    a.cur = null; a.from = null; a.inTransition = false; a.lastNow = 0; a.hist = [];
    a.cushion = 0; a.prevLift = 0; a.lastStepDeg = 0; a.prevJoints = null; a.expr = 'happy';
  }

  function idolAnimatorSetRoutine(a, routineId, now) {
    if (a.routineId === routineId) return false;
    if (a.cur) {
      a.from = cloneRig(a.cur);
      a.transStart = now;
      a.transDur = 320;
      a.inTransition = true;
      a.lastTransitionMaxStep = 0;
    }
    a.routineId = routineId;
    a.transitions++;
    if (a.transitionLog.length > 40) a.transitionLog.shift();
    a.transitionLog.push({ t: now, routineId });
    return true;
  }

  function idolAnimatorStep(a, target, now, opts) {
    opts = opts || {};
    const dt = a.lastNow ? Math.min(0.05, Math.max(0.001, (now - a.lastNow) / 1000)) : 1 / 60;
    a.lastNow = now;
    if (!a.cur) {
      a.cur = cloneRig(target);
      a.from = null;
      a.inTransition = false;
      a.prevLift = a.cur.lift;
      a.hist = [{ t: now, sway: a.cur.sway, lean: a.cur.lean, headTilt: a.cur.headTilt, cx: a.cur.cx }];
    }
    let desired;
    if (a.inTransition && a.from) {
      const k = Math.max(0, Math.min(1, (now - a.transStart) / a.transDur));
      const e = easeCubic(k);
      desired = mixRig(a.from, target, e);
      if (k >= 1) { a.inTransition = false; a.from = null; }
    } else {
      desired = target;
    }
    a.inTrans = !!a.inTransition;
    // Exponential smoothing (frame-rate independent) removes any remaining pop.
    const tau = a.inTransition ? 0.035 : 0.05;
    const alpha = 1 - Math.exp(-dt / tau);
    a.cur = mixRig(a.cur, desired, alpha);
    if (!a.inTransition) a.cur.deco = target.deco == null ? null : target.deco;

    // Landing knee cushion: when a jump comes back down, add a soft squash that decays.
    if (a.prevLift < -1.5 && a.cur.lift >= -1.5) {
      const speed = Math.min(12, a.cur.lift - a.prevLift);
      a.cushion = Math.max(a.cushion, 0.7 + speed * 0.14);
    }
    a.cushion *= Math.exp(-dt / 0.14);
    if (a.cushion < 0.01) a.cushion = 0;
    a.prevLift = a.cur.lift;

    // History for follow-through (hair & cloth trail one beat behind the body)
    a.hist.push({ t: now, sway: a.cur.sway, lean: a.cur.lean, headTilt: a.cur.headTilt, cx: a.cur.cx });
    while (a.hist.length && now - a.hist[0].t > 420) a.hist.shift();
    let lag = a.hist[0];
    const wantT = now - 130;
    for (let i = a.hist.length - 1; i >= 0; i--) { if (a.hist[i].t <= wantT) { lag = a.hist[i]; break; } }
    const dHead = (a.cur.lean + a.cur.headTilt) - (lag.lean + lag.headTilt);
    const dCx = a.cur.cx - lag.cx;
    const dSway = a.cur.sway - lag.sway;
    const tSec = now / 1000;
    const hairSwing = Math.max(-26, Math.min(26,
      -dHead * 2.4 - dCx * 1.8 + Math.sin(tSec * 2.4 + a.player * 1.9) * 1.6));
    const clothSwing = Math.max(-20, Math.min(20,
      -dSway * 2.5 - dCx * 2.0 + Math.sin(tSec * 2.8 + a.player * 2.3) * 1.8));

    // Expressions: sparkling smile, natural blinks, occasional wink, happy during heart/star moves.
    if (!a.nextBlinkAt) { a.nextBlinkAt = now + 1400 + rand01(a) * 2600; a.nextWinkAt = now + 2600 + rand01(a) * 3600; }
    if (now > a.nextBlinkAt) { a.blinkUntil = now + 115; a.nextBlinkAt = now + 2200 + rand01(a) * 2600; }
    if (now > a.nextWinkAt) { a.winkUntil = now + 380; a.nextWinkAt = now + 4800 + rand01(a) * 5200; }
    let expr = 'smile';
    if (now < a.winkUntil) expr = 'wink';
    else if (now < a.blinkUntil) expr = 'blink';
    else if (a.cur.deco === 'heart' || a.cur.deco === 'sparkle') expr = 'happy';
    a.expr = expr;

    // Effective rig folds in the landing cushion, then IK solves the joints.
    const eff = cloneRig(a.cur);
    eff.crouch = Math.min(0.85, eff.crouch + a.cushion * 0.5);
    const joints = rigToJoints(eff, a.prevJoints);
    const headAng = eff.lean + eff.headTilt;
    const geom = computeIdolGeom(joints, { torsoAng: eff.lean, headAng });

    // Largest bone-angle change since the previous frame (smoothness telemetry).
    if (a.prevJoints) {
      const pa = computeIdolGeom(a.prevJoints, { torsoAng: a.prevLean, headAng: a.prevHeadAng });
      const dd = (x, y) => { let v = Math.abs(x - y) % 360; if (v > 180) v = 360 - v; return v; };
      const step = Math.max(
        dd(geom.torso.a, pa.torso.a), dd(geom.head.a, pa.head.a),
        dd(geom.armL.a, pa.armL.a), dd(geom.armL.a + geom.armL.rel, pa.armL.a + pa.armL.rel),
        dd(geom.armR.a, pa.armR.a), dd(geom.armR.a + geom.armR.rel, pa.armR.a + pa.armR.rel),
        dd(geom.legL.a, pa.legL.a), dd(geom.legL.a + geom.legL.rel, pa.legL.a + pa.legL.rel),
        dd(geom.legR.a, pa.legR.a), dd(geom.legR.a + geom.legR.rel, pa.legR.a + pa.legR.rel)
      );
      a.lastStepDeg = step;
      if (step > a.maxStepDeg) a.maxStepDeg = step;
      if (a.inTransition && step > a.lastTransitionMaxStep) a.lastTransitionMaxStep = step;
    }
    a.prevJoints = joints; a.prevLean = eff.lean; a.prevHeadAng = headAng;

    return {
      joints, geom,
      meta: {
        hairSwing, clothSwing, hipTilt: -(eff.sway || 0) * 0.35,
        expr, deco: a.cur.deco || null, cushion: a.cushion, time: now,
      },
    };
  }

  function routineRig(routineOrId, phase) {
    const rt = typeof routineOrId === 'string' ? ROUTINE_BY_ID[routineOrId] : routineOrId;
    if (!rt) return defaultRig();
    const p = ((phase % 1) + 1) % 1;
    return rt.fn(p);
  }

  // ======================================================================
  //  CONTINUOUS CHOREOGRAPHY SYSTEM (continuous dance routines)
  //  A routine is a function of cycle phase p (0..1) that returns a "rig":
  //  body sway / crouch / lean plus hand and foot targets. The rig is turned
  //  into joint positions every frame with 2-bone IK, so the cartoon dancers
  //  really move their arms, legs, torso and head continuously on the beat.
  // ======================================================================
  function smooth(x) { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); }
  const TAU = Math.PI * 2;
  const clampN = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerpN = (a, b, t) => a + (b - a) * t;
  const lerpP2 = (a, b, t) => ({ x: lerpN(a.x, b.x, t), y: lerpN(a.y, b.y, t) });
  const plateau = (x, k) => clampN(x * k, -1, 1);

  const RIG = {
    groundY: 140, hipY: 83, torsoLen: 38, halfShoulder: 10, halfHip: 5.5,
    armUp: 19.5, armFore: 19.5, legUp: 28.5, legFore: 28.5,
  };

  function rot2(v, deg) {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
  }

  // 2-bone IK: returns the elbow/knee joint closest to the limb's outward side.
  // `outward` = -1 for left limbs (prefer smaller x), +1 for right limbs.
  // `hint` (optional previous joint position) keeps the elbow on the same side
  // across frames, so arms that swing past the shoulder line never snap.
  function solveLimb(sx, sy, tx, ty, l1, l2, outward, hint) {
    let dx = tx - sx, dy = ty - sy;
    let d = Math.hypot(dx, dy);
    const maxD = l1 + l2 - 0.2, minD = Math.abs(l1 - l2) + 0.4;
    if (d < 1e-4) { dx = 0.0001; dy = 1; d = 1; }
    if (d > maxD) { tx = sx + (dx / d) * maxD; ty = sy + (dy / d) * maxD; dx = tx - sx; dy = ty - sy; d = maxD; }
    else if (d < minD) { tx = sx + (dx / d) * minD; ty = sy + (dy / d) * minD; dx = tx - sx; dy = ty - sy; d = minD; }
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const ux = dx / d, uy = dy / d;
    const px = -uy, py = ux;
    const e1 = { x: sx + ux * a + px * h, y: sy + uy * a + py * h };
    const e2 = { x: sx + ux * a - px * h, y: sy + uy * a - py * h };
    let e;
    if (hint) {
      const d1 = (e1.x - hint.x) * (e1.x - hint.x) + (e1.y - hint.y) * (e1.y - hint.y);
      const d2 = (e2.x - hint.x) * (e2.x - hint.x) + (e2.y - hint.y) * (e2.y - hint.y);
      e = d1 <= d2 ? e1 : e2;
    } else {
      e = (outward < 0 ? (e1.x <= e2.x ? e1 : e2) : (e1.x >= e2.x ? e1 : e2));
    }
    return { joint: e, end: { x: tx, y: ty } };
  }

  function defaultRig() {
    return {
      cx: 60, lift: 0, crouch: 0.08, sway: 0, lean: 0,
      shoulderTilt: 0, headTilt: 0,
      handL: { x: -16, y: 34 }, handR: { x: 16, y: 34 },
      footL: { x: -7, y: 0 }, footR: { x: 7, y: 0 },
      deco: null,
    };
  }
  function mixRig(a, b, t) {
    if (t <= 0) return a;
    if (t >= 1) return b;
    return {
      cx: lerpN(a.cx, b.cx, t), lift: lerpN(a.lift, b.lift, t), crouch: lerpN(a.crouch, b.crouch, t),
      sway: lerpN(a.sway, b.sway, t), lean: lerpN(a.lean, b.lean, t),
      shoulderTilt: lerpN(a.shoulderTilt, b.shoulderTilt, t), headTilt: lerpN(a.headTilt, b.headTilt, t),
      handL: lerpP2(a.handL, b.handL, t), handR: lerpP2(a.handR, b.handR, t),
      footL: lerpP2(a.footL, b.footL, t), footR: lerpP2(a.footR, b.footR, t),
      deco: t >= 0.5 ? b.deco : a.deco,
    };
  }
  function rigFromKey(k) { return Object.assign(defaultRig(), k); }

  function rigToJoints(r, prev) {
    r = r || defaultRig();
    const lift = r.lift || 0;
    const anL = { x: r.cx + r.footL.x, y: RIG.groundY + lift + r.footL.y };
    const anR = { x: r.cx + r.footR.x, y: RIG.groundY + lift + r.footR.y };
    const hipY = RIG.hipY + (r.crouch || 0) * 13 + lift;
    const hipCx = r.cx + (r.sway || 0);
    const hipTilt = -(r.sway || 0) * 0.35;
    const hl = rot2({ x: -RIG.halfHip, y: 0 }, hipTilt), hr = rot2({ x: RIG.halfHip, y: 0 }, hipTilt);
    const hipL = { x: hipCx + hl.x, y: hipY + hl.y }, hipR = { x: hipCx + hr.x, y: hipY + hr.y };
    const hipMid = { x: (hipL.x + hipR.x) / 2, y: (hipL.y + hipR.y) / 2 };
    const tlen = RIG.torsoLen - (r.crouch || 0) * 2;
    const tv = rot2({ x: 0, y: -tlen }, r.lean || 0);
    const shMid = { x: hipMid.x + tv.x, y: hipMid.y + tv.y };
    const st = (r.lean || 0) + (r.shoulderTilt || 0);
    const sl = rot2({ x: -RIG.halfShoulder, y: 0 }, st), sr = rot2({ x: RIG.halfShoulder, y: 0 }, st);
    const shL = { x: shMid.x + sl.x, y: shMid.y + sl.y }, shR = { x: shMid.x + sr.x, y: shMid.y + sr.y };
    const headAng = (r.lean || 0) + (r.headTilt || 0);
    const hv = rot2({ x: 0, y: -22 }, headAng);
    const head = { x: shMid.x + hv.x, y: shMid.y + hv.y, r: 11 };
    const nv = rot2({ x: 0, y: -11 }, (r.lean || 0) * 0.7 + (r.headTilt || 0) * 0.5);
    const neck = { x: shMid.x + nv.x, y: shMid.y + nv.y };
    const hlT = rot2(r.handL, r.lean || 0), hrT = rot2(r.handR, r.lean || 0);
    const armL = solveLimb(shL.x, shL.y, shMid.x + hlT.x, shMid.y + hlT.y, RIG.armUp, RIG.armFore, -1, prev && prev.elL);
    const armR = solveLimb(shR.x, shR.y, shMid.x + hrT.x, shMid.y + hrT.y, RIG.armUp, RIG.armFore, 1, prev && prev.elR);
    const legL = solveLimb(hipL.x, hipL.y, anL.x, anL.y, RIG.legUp, RIG.legFore, -1);
    const legR = solveLimb(hipR.x, hipR.y, anR.x, anR.y, RIG.legUp, RIG.legFore, 1);
    return {
      head, neck, shL, shR, elL: armL.joint, elR: armR.joint, wrL: armL.end, wrR: armR.end,
      hipL, hipR, knL: legL.joint, knR: legR.joint, anL: legL.end, anR: legR.end,
      deco: r.deco || null, shadowY: RIG.groundY,
    };
  }

  // ------------------------------------------------------------- routines
  // 12 middle-school friendly routines, each repeating a 4- or 8-beat cycle.
  const ROUTINE_DEFS = [
    {
      id: 'bounce_punch', name: '바운스 & 번갈아 찌르기', emoji: '🥊', hint: '무릎 바운스! 왼팔·오른팔 번갈아 하늘로!',
      beats: 4, level: 1,
      fn(p) {
        const r = defaultRig();
        const L = plateau(Math.sin(TAU * p), 3.4); // +1 left punch, -1 right punch
        const bounce = 0.5 - 0.5 * Math.cos(TAU * 4 * p);
        r.crouch = 0.14 + 0.24 * bounce;
        r.sway = 3 * L; r.lean = 7 * L; r.headTilt = -5 * L;
        r.handL = lerpP2({ x: -11, y: 15 }, { x: -30, y: -30 }, Math.max(0, L));
        r.handR = lerpP2({ x: 11, y: 15 }, { x: 30, y: -30 }, Math.max(0, -L));
        return r;
      },
    },
    {
      id: 'side_clap', name: '사이드 스텝 & 박수', emoji: '👏', hint: '좌우로 스텝! 2·4박에 짝짝 박수!',
      beats: 4, level: 1,
      fn(p) {
        const r = defaultRig();
        const c = Math.cos(TAU * p); // +1 left step, -1 right step
        const clap = Math.pow(Math.max(0, Math.cos(TAU * 2 * (p - 0.25))), 3); // claps on beats 2 & 4
        r.sway = -11 * c; r.lean = -8 * c; r.headTilt = 3 * c;
        r.crouch = 0.16 + 0.16 * (0.5 - 0.5 * Math.cos(TAU * 4 * p));
        r.handL = lerpP2({ x: -28, y: 2 }, { x: -2.5, y: -8 }, clap);
        r.handR = lerpP2({ x: 28, y: 2 }, { x: 2.5, y: -8 }, clap);
        r.footL = { x: -8 + 3 * c, y: -5 * Math.max(0, Math.sin(TAU * 2 * p)) };
        r.footR = { x: 8 + 3 * c, y: -5 * Math.max(0, -Math.sin(TAU * 2 * p)) };
        return r;
      },
    },
    {
      id: 'kpop_wave_point', name: 'K-POP 웨이브 & 포인트', emoji: '⭐', hint: '팔 웨이브! 그리고 대각선 포인트!',
      beats: 8, level: 3,
      fn(p) {
        const a = defaultRig();
        const w = Math.sin(TAU * 4 * p); // 2 waves over the first 4 beats
        a.sway = 6 * w; a.lean = 4 * w; a.headTilt = -4 * w;
        a.crouch = 0.14 + 0.18 * (0.5 - 0.5 * Math.cos(TAU * 8 * p));
        const wp = Math.max(0, w), wn = Math.max(0, -w);
        a.handL = { x: -17 - 4 * w, y: 2 - 32 * wp + 24 * wn };
        a.handR = { x: 17 - 4 * w, y: 2 - 32 * wn + 24 * wp };
        const b = defaultRig();
        const q = plateau(Math.sin(TAU * 4 * (p - 0.5)), 3.2);
        b.sway = 8 * q; b.lean = -5 * q; b.headTilt = 5 * q;
        b.crouch = 0.12 + 0.2 * (0.5 - 0.5 * Math.cos(TAU * 4 * (p - 0.5)));
        b.handR = lerpP2({ x: 9, y: 18 }, { x: 30, y: -30 }, Math.max(0, q));
        b.handL = lerpP2({ x: -9, y: 18 }, { x: -30, y: -30 }, Math.max(0, -q));
        const wB = smooth((p - 0.46) / 0.08);
        return mixRig(a, b, wB);
      },
    },
    {
      id: 'shoulder_hip', name: '어깨 셰이크 & 힙 스웨이', emoji: '🕺', hint: '엉덩이는 좌우로! 어깨는 부들부들!',
      beats: 8, level: 2,
      fn(p) {
        const r = defaultRig();
        const s2 = Math.sin(TAU * 2 * p);
        r.sway = 10 * s2; r.lean = -4 * s2;
        r.shoulderTilt = -13 * s2 + 3 * Math.sin(TAU * 8 * p);
        r.headTilt = 6 * s2;
        r.crouch = 0.18 + 0.2 * (0.5 - 0.5 * Math.cos(TAU * 4 * p));
        const shim = Math.sin(TAU * 8 * p);
        r.handL = { x: -22, y: 4 + 3 * shim };
        r.handR = { x: 22, y: 4 - 3 * shim };
        return r;
      },
    },
    {
      id: 'cross_jump', name: '크로스 암 & 점프 오픈', emoji: '⭐', hint: '팔 X자로 모았다가 스타 점프로 펼쳐!',
      beats: 4, level: 2,
      fn(p) {
        const cross = defaultRig();
        cross.crouch = 0.5; cross.handL = { x: 14, y: 12 }; cross.handR = { x: -14, y: 12 };
        const star = defaultRig();
        star.crouch = 0; star.lift = -15; star.handL = { x: -31, y: -28 }; star.handR = { x: 31, y: -28 };
        star.footL = { x: -17, y: -2 }; star.footR = { x: 17, y: -2 }; star.deco = 'sparkle';
        let w;
        if (p < 0.42) w = 0;
        else if (p < 0.56) w = smooth((p - 0.42) / 0.14);
        else if (p < 0.9) w = 1;
        else w = 1 - smooth((p - 0.9) / 0.1);
        const r = mixRig(cross, star, w);
        r.crouch = lerpN(0.5, 0.02, w);
        return r;
      },
    },
    {
      id: 'disco_finger', name: '디스코 핑거', emoji: '🪩', hint: '대각선 위아래! 번갈아 디스코!',
      beats: 4, level: 2,
      fn(p) {
        const r = defaultRig();
        const c = Math.cos(TAU * p);
        r.sway = 8 * c; r.lean = 4 * c; r.headTilt = -4 * c;
        r.crouch = 0.16 + 0.2 * (0.5 - 0.5 * Math.cos(TAU * 4 * p));
        const A = c * 0.95;
        r.handR = { x: 30 * Math.cos(A), y: 30 * Math.sin(A) };
        r.handL = { x: -30 * Math.cos(A), y: -30 * Math.sin(A) };
        return r;
      },
    },
    {
      id: 'rolling_heart', name: '롤링 암 & 하트', emoji: '💖', hint: '팔 돌리기! 그다음 머리 위 하트!',
      beats: 8, level: 3,
      fn(p) {
        const a = defaultRig();
        const ang = TAU * 4 * p;
        a.crouch = 0.16 + 0.14 * (0.5 - 0.5 * Math.cos(TAU * 8 * p));
        a.sway = 4 * Math.sin(ang); a.lean = 3 * Math.sin(ang);
        a.handL = { x: -8 + 9 * Math.cos(ang), y: 5 + 12 * Math.sin(ang) };
        a.handR = { x: 8 + 9 * Math.cos(ang), y: 5 + 12 * Math.sin(ang) };
        const b = defaultRig();
        const sw = Math.sin(TAU * 2 * (p - 0.5));
        b.crouch = 0.14 + 0.16 * (0.5 - 0.5 * Math.cos(TAU * 4 * (p - 0.5)));
        b.lean = 4 * sw; b.sway = 4 * sw; b.headTilt = -6 * sw;
        b.handL = { x: -5.5, y: -37 }; b.handR = { x: 5.5, y: -37 }; b.deco = 'heart';
        const w = smooth((p - 0.44) / 0.1) * (1 - smooth((p - 0.9) / 0.1));
        return mixRig(a, b, w);
      },
    },
    {
      id: 'punch_kick', name: '펀치 & 킥 스텝', emoji: '🦵', hint: '가볍게 펀치! 그다음 무릎 높이 들기!',
      beats: 4, level: 2,
      fn(p) {
        const A = defaultRig();
        const pj = plateau(Math.sin(TAU * 2 * p), 3.6);
        A.crouch = 0.16 + 0.18 * (0.5 - 0.5 * Math.cos(TAU * 4 * p));
        A.lean = 6 * pj; A.sway = 3 * pj;
        A.handL = lerpP2({ x: -10, y: 14 }, { x: -28, y: -14 }, Math.max(0, pj));
        A.handR = lerpP2({ x: 10, y: 14 }, { x: 28, y: -14 }, Math.max(0, -pj));
        const B = defaultRig();
        const kk = plateau(Math.sin(TAU * 2 * (p - 0.5)), 3.4);
        B.crouch = 0.14;
        B.lean = -7 * kk; B.sway = -4 * kk;
        B.handL = { x: -25, y: 4 }; B.handR = { x: 25, y: 4 };
        B.footL = { x: -7, y: -30 * Math.max(0, kk) };
        B.footR = { x: 7, y: -30 * Math.max(0, -kk) };
        const w = smooth((p - 0.44) / 0.08) * (1 - smooth((p - 0.94) / 0.06));
        return mixRig(A, B, w);
      },
    },
    {
      id: 'twist_finale', name: '피날레 트위스트', emoji: '🌀', hint: '상체를 좌우로 비틀고 팔을 흔들어!',
      beats: 4, level: 2,
      fn(p) {
        const r = defaultRig();
        const t = plateau(Math.sin(TAU * p), 2.8);
        r.crouch = 0.16 + 0.2 * (0.5 - 0.5 * Math.cos(TAU * 4 * p));
        r.shoulderTilt = 12 * t; r.lean = 3 * t; r.sway = -5 * t; r.headTilt = 9 * t;
        r.handL = { x: -14 + 24 * t, y: 6 - 6 * Math.abs(t) };
        r.handR = { x: 14 + 24 * t, y: 6 - 6 * Math.abs(t) };
        return r;
      },
    },
    {
      id: 'clap_up', name: '머리 위 박수', emoji: '🙌', hint: '양손을 높이 올려 머리 위에서 짝짝!',
      beats: 4, level: 1,
      fn(p) {
        const r = defaultRig();
        const clap = Math.pow(Math.max(0, Math.cos(TAU * 2 * (p - 0.25))), 3);
        r.crouch = 0.14 + 0.24 * (0.5 - 0.5 * Math.cos(TAU * 4 * p));
        r.lean = 5 * Math.sin(TAU * p); r.sway = -3 * Math.sin(TAU * p);
        r.handL = lerpP2({ x: -22, y: -33 }, { x: -2, y: -37 }, clap);
        r.handR = lerpP2({ x: 22, y: -33 }, { x: 2, y: -37 }, clap);
        return r;
      },
    },
    {
      id: 'robot_groove', name: '로봇 스텝', emoji: '🤖', hint: '로봇처럼 딱딱딱! 팔 각도를 맞춰!',
      beats: 8, level: 3,
      fn(p) {
        const kf = [
          { handL: { x: -24, y: -12 }, handR: { x: 15, y: 34 }, shoulderTilt: -6, headTilt: -5, crouch: 0.22, sway: -4, lean: -2 },
          { handL: { x: -15, y: 34 }, handR: { x: 24, y: -12 }, shoulderTilt: 6, headTilt: 5, crouch: 0.22, sway: 4, lean: 2 },
          { handL: { x: -30, y: -2 }, handR: { x: 30, y: -2 }, shoulderTilt: 0, headTilt: 0, crouch: 0.32, sway: 0, lean: 0 },
          { handL: { x: -18, y: -26 }, handR: { x: 18, y: -26 }, shoulderTilt: 0, headTilt: 0, crouch: 0.12, sway: 0, lean: 0 },
        ];
        const x = p * 4, i = Math.floor(x) % 4, f = x - Math.floor(x);
        const w = smooth((f - 0.78) / 0.22);
        return mixRig(rigFromKey(kf[i]), rigFromKey(kf[(i + 1) % 4]), w);
      },
    },
    {
      id: 't_wing', name: 'T자 날개짓', emoji: '🕊️', hint: '양팔을 옆으로 쭉! 날개처럼 위아래로!',
      beats: 4, level: 1,
      fn(p) {
        const r = defaultRig();
        const flap = Math.sin(TAU * 2 * p);
        const side = Math.sin(TAU * p);
        r.crouch = 0.14 + 0.22 * (0.5 - 0.5 * Math.cos(TAU * 4 * p));
        r.lean = 8 * side; r.sway = -6 * side; r.headTilt = -4 * side;
        r.handL = { x: -44, y: -4 - 8 * flap };
        r.handR = { x: 44, y: -4 - 8 * flap };
        return r;
      },
    },
  ];

  const ROUTINES = ROUTINE_DEFS.map((d) => Object.assign({}, d, {
    fn(p) { const v = d.fn(((p % 1) + 1) % 1); return v; },
  }));
  const ROUTINE_BY_ID = {};
  for (const r of ROUTINES) ROUTINE_BY_ID[r.id] = r;

  function routineJointSet(routineOrId, phase) {
    const rt = typeof routineOrId === 'string' ? ROUTINE_BY_ID[routineOrId] : routineOrId;
    if (!rt) return rigToJoints(defaultRig());
    const p = ((phase % 1) + 1) % 1;
    return rigToJoints(rt.fn(p));
  }
  function routineJoints(routineOrId, phase) { return routineJointSet(routineOrId, phase); }

  function dancerSVG(routineOrId, phase, opts) {
    opts = opts || {};
    const joints = opts.joints || routineJointSet(routineOrId, phase);
    return characterSVG(null, {
      player: opts.player, joints, happy: opts.happy != null ? opts.happy : true, live: opts.live !== false,
    });
  }

  // --------------------------------------------------- accuracy evaluator
  // Point features are normalised per axis by the dancer's own proportions:
  //   x in shoulder-width units, y in torso-length units.
  // This makes the comparison independent of camera distance and also absorbs
  // the difference between cartoon proportions and real human proportions
  // (e.g. a raised hand is compared as "how many torso lengths above the shoulder").
  function geoFromJoints(j) {
    const shMid = midP(j.shL, j.shR), hipMid = midP(j.hipL, j.hipR);
    const sw = Math.max(Math.hypot(j.shR.x - j.shL.x, j.shR.y - j.shL.y), 4);
    const torsoLen = Math.max(Math.hypot(shMid.x - hipMid.x, shMid.y - hipMid.y), 4);
    return {
      shMid, hipMid, sw, torsoLen, shL: j.shL, shR: j.shR, elL: j.elL, elR: j.elR, wrL: j.wrL, wrR: j.wrR,
      hipL: j.hipL, hipR: j.hipR, knL: j.knL, knR: j.knR, anL: j.anL, anR: j.anR, head: j.head,
    };
  }
  function geoFromInfo(I) {
    const shMid = I.shMid, hipMid = I.hipMid;
    return {
      shMid, hipMid, sw: Math.max(I.sw, 0.02),
      torsoLen: Math.max(Math.hypot(shMid.x - hipMid.x, shMid.y - hipMid.y), 0.02),
      shL: I.shL, shR: I.shR, elL: I.elL, elR: I.elR, wrL: I.wrL, wrR: I.wrR,
      hipL: I.hipL, hipR: I.hipR, knL: I.knL, knR: I.knR, anL: I.anL, anR: I.anR, head: I.nose,
    };
  }

  // Each feature is compared in body-scaled units (x: shoulder widths, y: torso
  // lengths), so it is independent of distance from the camera and of where in
  // the frame the player stands.
  const FEATURES = [
    { id: 'wrL', kind: 'p', pt: 'wrL', ref: 'shMid', vis: 'wrL', base: 1.0, tol: 0.56 },
    { id: 'wrR', kind: 'p', pt: 'wrR', ref: 'shMid', vis: 'wrR', base: 1.0, tol: 0.56 },
    { id: 'elL', kind: 'p', pt: 'elL', ref: 'shMid', vis: 'elL', base: 0.42, tol: 0.62 },
    { id: 'elR', kind: 'p', pt: 'elR', ref: 'shMid', vis: 'elR', base: 0.42, tol: 0.62 },
    { id: 'knL', kind: 'p', pt: 'knL', ref: 'hipMid', vis: 'knL', leg: true, base: 0.30, tol: 0.46 },
    { id: 'knR', kind: 'p', pt: 'knR', ref: 'hipMid', vis: 'knR', leg: true, base: 0.30, tol: 0.46 },
    { id: 'anL', kind: 'p', pt: 'anL', ref: 'hipMid', vis: 'anL', leg: true, base: 0.26, tol: 0.50 },
    { id: 'anR', kind: 'p', pt: 'anR', ref: 'hipMid', vis: 'anR', leg: true, base: 0.26, tol: 0.50 },
    { id: 'head', kind: 'p', pt: 'head', ref: 'shMid', vis: 'head', base: 0.40, tol: 0.46 },
    // Rotation features are true angles (radians), so they compare cleanly between
    // the cartoon dancer and real human proportions.
    { id: 'shTilt', kind: 's', calc: (g) => Math.atan2(g.shR.y - g.shL.y, Math.abs(g.shR.x - g.shL.x) || 1), base: 0.42, tol: 0.34 },
    { id: 'lean', kind: 's', calc: (g) => Math.atan2(g.shMid.x - g.hipMid.x, Math.max(0.02, g.hipMid.y - g.shMid.y)), base: 0.55, tol: 0.32 },
    { id: 'hipTilt', kind: 's', calc: (g) => Math.atan2(g.hipR.y - g.hipL.y, Math.abs(g.hipR.x - g.hipL.x) || 1), base: 0.16, tol: 0.30 },
  ];
  function featuresOf(g) {
    const out = {};
    for (const f of FEATURES) {
      if (f.kind === 'p') {
        const p = g[f.pt], r = g[f.ref];
        if (!p || !r) { out[f.id] = null; continue; }
        out[f.id] = { x: (p.x - r.x) / g.sw, y: (p.y - r.y) / g.torsoLen };
      } else {
        const v = f.calc(g);
        out[f.id] = isFinite(v) ? v : 0;
      }
    }
    return out;
  }
  const NEUTRAL_FEATURES = featuresOf(geoFromJoints(rigToJoints(defaultRig())));
  const featureDelta = (f, a, b) => {
    if (a == null || b == null) return 0;
    if (f.kind === 'p') return Math.hypot(a.x - b.x, a.y - b.y);
    return Math.abs(a - b);
  };

  /**
   * Compares the player's live landmarks with the coach routine at this phase.
   * Returns { accuracy: 0..1, pct: 0..100, score, match }.
   * Features that are far from the neutral standing pose get more weight, so a
   * player standing still cannot score well just by matching the idle limbs.
   */
  function evaluateRoutine(routineOrId, phase, landmarks, aspect, opts) {
    opts = opts || {};
    const rt = typeof routineOrId === 'string' ? ROUTINE_BY_ID[routineOrId] : routineOrId;
    if (!rt || !landmarks) return { accuracy: 0, pct: 0, score: 0, match: false, bodyVisible: false, warn: '' };
    // Face-only guard: no shoulders + arm in frame → 0% and never any points.
    const body = bodyCheck(landmarks);
    if (!body.ok) {
      return { accuracy: 0, pct: 0, score: 0, match: false, bodyVisible: false, warn: '팔이 안 보여요!' };
    }
    let exp, obs;
    try {
      exp = featuresOf(geoFromJoints(routineJointSet(rt, phase)));
      const I = buildInfo(landmarks, aspect || 16 / 9);
      obs = featuresOf(geoFromInfo(I));
    } catch (e) {
      return { accuracy: 0, pct: 0, score: 0, match: false, bodyVisible: false, warn: '팔이 안 보여요!' };
    }
    const tolScale = opts.tolScale || 1;
    const useLegs = !opts.noLegs;
    const vis = geoFromInfoSafeVis(landmarks);
    let sumW = 0, sumS = 0;
    for (const f of FEATURES) {
      if (f.leg && !useLegs) continue;
      const e = exp[f.id], o = obs[f.id];
      if (e == null || o == null) continue;
      if (f.vis && vis && vis[f.vis] != null && vis[f.vis] < 0.22) continue;
      // An arm side that is hidden / out of frame is not judged either way.
      if (ARM_VIS_LM[f.id] != null && !landmarkSeen(landmarks[ARM_VIS_LM[f.id]])) continue;
      const dev = featureDelta(f, e, NEUTRAL_FEATURES[f.id]);
      const w = f.base * (0.22 + Math.min(2.6, dev) * 1.15);
      const d = featureDelta(f, e, o);
      const sim = clamp01(1 - d / (f.tol * tolScale));
      sumW += w; sumS += w * sim;
    }
    const acc = sumW > 0 ? sumS / sumW : 0;
    return { accuracy: acc, pct: Math.round(acc * 100), score: acc, match: acc >= 0.5, bodyVisible: true, warn: '' };
  }
  function geoFromInfoSafeVis(lm) {
    if (!lm) return null;
    const vis = {};
    const map = { wrL: 15, wrR: 16, elL: 13, elR: 14, shL: 11, shR: 12, hipL: 23, hipR: 24, knL: 25, knR: 26, anL: 27, anR: 28, head: 0 };
    for (const k in map) { const l = lm[map[k]]; vis[k] = l && l.visibility != null ? l.visibility : 1; }
    return vis;
  }

  // Builds MediaPipe-style landmarks from a routine frame (used by demo mode
  // so the demo skeletons really dance along with the coach character).
  function routineLandmarks(routineOrId, phase, playerIdx, playerCount, opts) {
    opts = opts || {};
    const N = Math.max(1, playerCount || 1);
    const lag = opts.lag || 0;
    const ph = (((phase - lag) % 1) + 1) % 1;
    const j = routineJointSet(routineOrId, ph);
    const skill = opts.skill == null ? 0.9 : opts.skill;
    const noise = (1 - skill) * 0.09;
    const t = opts.time || 0;
    const lm = new Array(33);
    for (let i = 0; i < 33; i++) lm[i] = { x: 0.5, y: 0.5, z: 0, visibility: 1 };
    const Y0 = 0.28, Y1 = 0.86;
    // Human-like demo skeleton: isotropic, centred in each player's zone. Scaling x and
    // y independently is safe because every feature is normalised per axis.
    const spanX = Math.min(0.9 / N, 0.26);
    const put = (i, p) => {
      const mx = clampN((playerIdx + 0.5) / N + ((p.x / 120) - 0.5) * spanX, 0.01, 0.99);
      let nx = 1 - mx, ny = Y0 + clampN(p.y / 150, 0, 1) * (Y1 - Y0);
      if (noise > 0) {
        const k = i * 97.13;
        nx += Math.sin(k * 1.7 + t * 11.3) * noise * 0.5;
        ny += Math.cos(k * 2.3 + t * 9.7) * noise * 0.5;
      }
      lm[i].x = nx; lm[i].y = ny;
    };
    put(0, j.head); put(11, j.shL); put(12, j.shR);
    put(13, j.elL); put(14, j.elR); put(15, j.wrL); put(16, j.wrR);
    put(23, j.hipL); put(24, j.hipR); put(25, j.knL); put(26, j.knR); put(27, j.anL); put(28, j.anR);
    // ears (7, 8) sit at the sides of the head so the skeleton has no stray lines
    lm[7].x = lm[0].x - 0.014; lm[7].y = lm[0].y + 0.002;
    lm[8].x = lm[0].x + 0.014; lm[8].y = lm[0].y + 0.002;
    return lm;
  }

  DP.poses = {
    POSES, POSE_BY_ID, evaluate, buildInfo,
    characterSVG, stickSVG: characterSVG, stickJoints, PALETTES,
    ROUTINES, ROUTINE_BY_ID, routineJoints, rigToJoints, dancerSVG, evaluateRoutine, routineLandmarks,
    routineRig, makeIdolAnimator, idolAnimatorReset, idolAnimatorSetRoutine, idolAnimatorStep,
    attachIdol, poseIdol, computeIdolGeom,
    bodyCheck, landmarkSeen,
    _EVAL: EVAL, _FEATURES: FEATURES, _NEUTRAL: NEUTRAL_FEATURES,
  };
})();
