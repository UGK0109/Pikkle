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

  // ------------------------------------------------------ cartoon dancers
  // 3D-ish idol-style cartoon dancer built from the same joints.
  // 1P sky blue / 2P hot pink / 3P gold yellow.
  const PALETTES = [
    {
      name: '1P', main: '#2ec5ff', light: '#c7f2ff', dark: '#0872b8', deep: '#064e85',
      accent: '#ffd60a', shorts: '#213a8c', shortsLight: '#3f63d6',
      hair: '#3b2a63', hairLight: '#6a52a8',
    },
    {
      name: '2P', main: '#ff4fa3', light: '#ffc9e3', dark: '#b0125e', deep: '#7c0a44',
      accent: '#ffe066', shorts: '#5a1f7a', shortsLight: '#8d3fb5',
      hair: '#4a2340', hairLight: '#7d4270',
    },
    {
      name: '3P', main: '#ffc61a', light: '#fff2b0', dark: '#b57c00', deep: '#7d5400',
      accent: '#ff5fa2', shorts: '#22306f', shortsLight: '#4055a8',
      hair: '#2f2a4a', hairLight: '#57517e',
    },
  ];
  const INK = '#28133f';
  const SKIN = '#ffd3b2';
  let uidCounter = 0;

  const f1 = (n) => n.toFixed(1);
  const lerpP = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const addP = (p, dx, dy) => ({ x: p.x + dx, y: p.y + dy });
  const midP = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const pathOf = (pts) => pts.map((p, i) => (i ? 'L' : 'M') + f1(p.x) + ' ' + f1(p.y)).join(' ');

  function capsule(pts, w, color, hlAlpha) {
    const d = pathOf(pts);
    let s =
      `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${f1(w + 3.2)}" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${f1(w)}" stroke-linecap="round" stroke-linejoin="round"/>`;
    if (hlAlpha) {
      s += `<path d="${d}" transform="translate(-0.8 -1.1)" fill="none" stroke="#fff" stroke-opacity="${hlAlpha}" stroke-width="${f1(w * 0.3)}" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    return s;
  }

  function characterSVG(poseId, opts) {
    opts = opts || {};
    const pIdx = Math.max(0, Math.min(2, opts.player == null ? 0 : opts.player | 0));
    const pal = PALETTES[pIdx];
    // Either a legacy static pose id or live dance joints (opts.joints) can be rendered.
    const j = opts.joints || stickJoints(poseId);
    const uid = 'dp' + (++uidCounter);
    const head = j.head;
    const cx = head.x, cy = head.y, hr = 13.2;
    const hipMid = midP(j.hipL, j.hipR);
    const shMid = midP(j.shL, j.shR);
    const groundX = (j.anL.x + j.anR.x) / 2;
    const groundY = (j.shadowY != null ? j.shadowY : Math.max(j.anL.y, j.anR.y)) + 3.2;

    const defs =
      `<defs>` +
      `<linearGradient id="${uid}-jersey" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0" stop-color="${pal.light}"/><stop offset="0.36" stop-color="${pal.main}"/><stop offset="1" stop-color="${pal.dark}"/>` +
      `</linearGradient>` +
      `<radialGradient id="${uid}-skin" cx="0.34" cy="0.28" r="0.9">` +
        `<stop offset="0" stop-color="#fff3e4"/><stop offset="0.55" stop-color="${SKIN}"/><stop offset="1" stop-color="#e7a077"/>` +
      `</radialGradient>` +
      `<radialGradient id="${uid}-shoe" cx="0.4" cy="0.3" r="0.9">` +
        `<stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#d7d2ee"/>` +
      `</radialGradient>` +
      `<linearGradient id="${uid}-hair" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0" stop-color="${pal.hairLight}"/><stop offset="1" stop-color="${pal.hair}"/>` +
      `</linearGradient>` +
      `<radialGradient id="${uid}-ball" cx="0.35" cy="0.3" r="0.85">` +
        `<stop offset="0" stop-color="${pal.light}"/><stop offset="0.5" stop-color="${pal.main}"/><stop offset="1" stop-color="${pal.dark}"/>` +
      `</radialGradient>` +
      `</defs>`;

    // ---- ground shadow
    let out = `<ellipse cx="${f1(groundX)}" cy="${f1(groundY)}" rx="22" ry="5" fill="#160830" fill-opacity=".24"/>`;

    // ---- legs (skin) + socks + chunky sneakers
    const leg = (hip, kn, an, dir) => {
      let s = capsule([hip, kn, an], 7.0, SKIN, 0.42);
      const sockTop = lerpP(an, kn, 0.3);
      s += capsule([an, sockTop], 7.8, pal.main, 0.35);
      const sx = an.x + dir * 1.6, sy = an.y + 2.2;
      s += `<g transform="translate(${f1(sx)} ${f1(sy)}) rotate(${dir * 9})">` +
        `<ellipse cx="0" cy="0" rx="8.4" ry="4.9" fill="url(#${uid}-shoe)" stroke="${INK}" stroke-width="2.4"/>` +
        `<path d="M -5.6 1.8 Q 0 4.6 5.6 1.8" fill="none" stroke="${pal.main}" stroke-width="2.3" stroke-linecap="round"/>` +
        `<ellipse cx="${-dir * 2.6}" cy="-1.6" rx="2.6" ry="1.4" fill="#fff" fill-opacity=".9"/>` +
        `</g>`;
      return s;
    };
    out += leg(j.hipL, j.knL, j.anL, -1) + leg(j.hipR, j.knR, j.anR, 1);

    // ---- torso (jersey) with 3D shading
    const sl = addP(j.shL, -1.6, -1.2), sr = addP(j.shR, 1.6, -1.2);
    const hl = addP(j.hipL, -2.4, 1.2), hr2 = addP(j.hipR, 2.4, 1.2);
    const torsoPath =
      `M ${f1(sl.x)} ${f1(sl.y)} Q ${f1(j.neck.x)} ${f1(j.neck.y - 6)} ${f1(sr.x)} ${f1(sr.y)} ` +
      `L ${f1(hr2.x)} ${f1(hr2.y)} Q ${f1(hipMid.x)} ${f1(hipMid.y + 4)} ${f1(hl.x)} ${f1(hl.y)} Z`;
    out += `<path d="${torsoPath}" fill="url(#${uid}-jersey)" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/>`;
    out += `<path d="M ${f1(sl.x + 3.4)} ${f1(sl.y + 3)} Q ${f1(shMid.x - 1)} ${f1(shMid.y + 1.6)} ${f1(shMid.x + 1.4)} ${f1(shMid.y + 7)}" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2.8" stroke-linecap="round"/>`;
    out += `<path d="M ${f1(sr.x - 3)} ${f1(sr.y + 4)} Q ${f1(shMid.x + 4)} ${f1(shMid.y + 12)} ${f1(hr2.x - 2.5)} ${f1(hr2.y - 2)}" fill="none" stroke="${pal.deep}" stroke-opacity=".32" stroke-width="3.2" stroke-linecap="round"/>`;
    const tcx = (shMid.x + hipMid.x) / 2, tcy = (shMid.y + hipMid.y) / 2;
    out += `<text x="${f1(tcx)}" y="${f1(tcy + 4.4)}" text-anchor="middle" font-family="Jua, 'Noto Sans KR', sans-serif" font-size="13" font-weight="900" fill="#fff" stroke="${pal.dark}" stroke-width="0.7">${pIdx + 1}</text>`;

    // ---- shorts + waistband (over the hips)
    const shortLeg = (hip, kn) => {
      const end = lerpP(hip, kn, 0.56);
      const dx = end.x - hip.x, dy = end.y - hip.y;
      const len = Math.hypot(dx, dy) || 1;
      const px = (-dy / len) * 4.4, py = (dx / len) * 4.4;
      return capsule([hip, end], 10.4, pal.shortsLight, 0.3) +
        `<path d="M ${f1(end.x + px)} ${f1(end.y + py)} L ${f1(end.x - px)} ${f1(end.y - py)}" fill="none" stroke="${pal.shorts}" stroke-width="2.6" stroke-linecap="round"/>`;
    };
    out += shortLeg(j.hipL, j.knL) + shortLeg(j.hipR, j.knR);
    out += capsule([j.hipL, j.hipR], 8.2, pal.shorts, 0.28);
    out += `<path d="${pathOf([lerpP(j.hipL, j.hipR, 0.12), lerpP(j.hipL, j.hipR, 0.88)])}" transform="translate(0 -1.1)" fill="none" stroke="${pal.light}" stroke-width="1.9" stroke-linecap="round" stroke-opacity=".8"/>`;

    // ---- arms (sleeve, forearm, wristband, hand, shoulder cap)
    const arm = (sh, el, wr) => {
      let s = capsule([sh, el], 8.6, pal.main, 0.45);
      s += `<path d="${pathOf([sh, el])}" transform="translate(1.4 1.2)" fill="none" stroke="${pal.deep}" stroke-opacity=".28" stroke-width="2.6" stroke-linecap="round"/>`;
      s += capsule([el, wr], 7.2, SKIN, 0.42);
      const bandA = lerpP(el, wr, 0.74), bandB = lerpP(el, wr, 0.94);
      s += capsule([bandA, bandB], 8.0, pal.accent, 0.3);
      s += `<circle cx="${f1(wr.x)}" cy="${f1(wr.y)}" r="5.1" fill="url(#${uid}-skin)" stroke="${INK}" stroke-width="2.4"/>` +
        `<circle cx="${f1(wr.x - 1.5)}" cy="${f1(wr.y - 1.6)}" r="1.5" fill="#fff" fill-opacity=".6"/>` +
        `<circle cx="${f1(sh.x)}" cy="${f1(sh.y)}" r="4.6" fill="url(#${uid}-ball)" stroke="${INK}" stroke-width="2.4"/>`;
      return s;
    };
    out += arm(j.shL, j.elL, j.wrL) + arm(j.shR, j.elR, j.wrR);

    // ---- neck, ears, head
    out += capsule([j.neck, lerpP(j.neck, head, 0.6)], 6.4, '#edb089', 0.25);
    out += `<circle cx="${f1(cx - hr + 0.6)}" cy="${f1(cy + 1.8)}" r="2.8" fill="#f7c19b" stroke="${INK}" stroke-width="2"/>` +
      `<circle cx="${f1(cx + hr - 0.6)}" cy="${f1(cy + 1.8)}" r="2.8" fill="#f7c19b" stroke="${INK}" stroke-width="2"/>`;
    out += `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${hr}" fill="url(#${uid}-skin)" stroke="${INK}" stroke-width="2.8"/>`;

    // ---- hair
    const hairPath = `M ${f1(cx - hr)} ${f1(cy - 0.6)} A ${hr} ${hr} 0 0 1 ${f1(cx + hr)} ${f1(cy - 0.6)} ` +
      `Q ${f1(cx + 8)} ${f1(cy - 5.2)} ${f1(cx + 3)} ${f1(cy - 2.6)} ` +
      `Q ${f1(cx - 2)} ${f1(cy - 6.2)} ${f1(cx - 8)} ${f1(cy - 1.8)} ` +
      `Q ${f1(cx - 11)} ${f1(cy - 1.4)} ${f1(cx - hr)} ${f1(cy - 0.6)} Z`;
    out += `<path d="${hairPath}" fill="url(#${uid}-hair)" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round"/>`;
    out += `<path d="M ${f1(cx - 8)} ${f1(cy - 6.8)} Q ${f1(cx - 3)} ${f1(cy - 11)} ${f1(cx + 3.5)} ${f1(cy - 10.4)}" fill="none" stroke="#fff" stroke-opacity=".38" stroke-width="2.1" stroke-linecap="round"/>`;

    // ---- headband (player color) + headset arc & ear cups
    out += `<path d="M ${f1(cx - hr + 0.4)} ${f1(cy - 4.2)} Q ${f1(cx)} ${f1(cy - 9.2)} ${f1(cx + hr - 0.4)} ${f1(cy - 4.2)} L ${f1(cx + hr - 1.0)} ${f1(cy - 1.0)} Q ${f1(cx)} ${f1(cy - 5.8)} ${f1(cx - hr + 1.0)} ${f1(cy - 1.0)} Z" fill="${pal.main}" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>`;
    out += `<path d="M ${f1(cx - hr + 2.8)} ${f1(cy - 5.2)} Q ${f1(cx)} ${f1(cy - 9)} ${f1(cx + hr - 2.8)} ${f1(cy - 5.2)}" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="1.5" stroke-linecap="round"/>`;
    const bandD = `M ${f1(cx - hr + 0.4)} ${f1(cy)} Q ${f1(cx)} ${f1(cy - 25)} ${f1(cx + hr - 0.4)} ${f1(cy)}`;
    out += `<path d="${bandD}" fill="none" stroke="${INK}" stroke-width="5.4" stroke-linecap="round"/>` +
      `<path d="${bandD}" fill="none" stroke="${pal.main}" stroke-width="3.2" stroke-linecap="round"/>` +
      `<rect x="${f1(cx - hr - 4.6)}" y="${f1(cy - 3.2)}" width="6.2" height="10.4" rx="3.1" fill="url(#${uid}-ball)" stroke="${INK}" stroke-width="2.2"/>` +
      `<rect x="${f1(cx + hr - 1.6)}" y="${f1(cy - 3.2)}" width="6.2" height="10.4" rx="3.1" fill="url(#${uid}-ball)" stroke="${INK}" stroke-width="2.2"/>` +
      `<circle cx="${f1(cx - hr - 1.5)}" cy="${f1(cy + 2)}" r="1.5" fill="#fff" fill-opacity=".85"/>` +
      `<circle cx="${f1(cx + hr + 1.5)}" cy="${f1(cy + 2)}" r="1.5" fill="#fff" fill-opacity=".85"/>`;

    // ---- face
    const happy = opts.happy != null ? !!opts.happy : ['both_up', 'heart', 'star', 'knee_up', 't_pose'].includes(poseId);
    const eyeY = cy + 2.3;
    if (happy) {
      out += `<path d="M ${f1(cx - 7.2)} ${f1(eyeY + 1.2)} Q ${f1(cx - 4.8)} ${f1(eyeY - 1.8)} ${f1(cx - 2.4)} ${f1(eyeY + 1.2)}" fill="none" stroke="#2a123f" stroke-width="2.1" stroke-linecap="round"/>` +
        `<path d="M ${f1(cx + 2.4)} ${f1(eyeY + 1.2)} Q ${f1(cx + 4.8)} ${f1(eyeY - 1.8)} ${f1(cx + 7.2)} ${f1(eyeY + 1.2)}" fill="none" stroke="#2a123f" stroke-width="2.1" stroke-linecap="round"/>`;
    } else {
      out += `<ellipse cx="${f1(cx - 4.8)}" cy="${f1(eyeY)}" rx="2.2" ry="2.9" fill="#2a123f"/>` +
        `<circle cx="${f1(cx - 5.6)}" cy="${f1(eyeY - 1.1)}" r="0.95" fill="#fff"/>` +
        `<ellipse cx="${f1(cx + 4.8)}" cy="${f1(eyeY)}" rx="2.2" ry="2.9" fill="#2a123f"/>` +
        `<circle cx="${f1(cx + 4.0)}" cy="${f1(eyeY - 1.1)}" r="0.95" fill="#fff"/>`;
    }
    out += `<ellipse cx="${f1(cx - 8.6)}" cy="${f1(cy + 5.6)}" rx="2.5" ry="1.5" fill="#ff7f9e" fill-opacity=".55"/>` +
      `<ellipse cx="${f1(cx + 8.6)}" cy="${f1(cy + 5.6)}" rx="2.5" ry="1.5" fill="#ff7f9e" fill-opacity=".55"/>`;
    if (happy) {
      out += `<path d="M ${f1(cx - 3.8)} ${f1(cy + 5.6)} Q ${f1(cx)} ${f1(cy + 11)} ${f1(cx + 3.8)} ${f1(cy + 5.6)} Z" fill="#7a1d3f" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round"/>` +
        `<ellipse cx="${f1(cx)}" cy="${f1(cy + 8.4)}" rx="1.9" ry="0.85" fill="#ff8a9c"/>`;
    } else {
      out += `<path d="M ${f1(cx - 3.4)} ${f1(cy + 6.2)} Q ${f1(cx)} ${f1(cy + 9.8)} ${f1(cx + 3.4)} ${f1(cy + 6.2)}" fill="none" stroke="#5b1d3a" stroke-width="1.9" stroke-linecap="round"/>`;
    }

    // ---- pose decorations
    if (j.deco === 'heart') {
      const hx = (j.wrL.x + j.wrR.x) / 2, hy = Math.min(j.wrL.y, j.wrR.y) - 12;
      out += `<g transform="translate(${f1(hx)} ${f1(hy)})">` +
        `<path d="M 0 4.4 C -4.6 -2.6 -12 1.6 0 12.4 C 12 1.6 4.6 -2.6 0 4.4 Z" fill="#ff3d8b" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/>` +
        `<ellipse cx="-4" cy="1.6" rx="2.2" ry="1.3" fill="#fff" fill-opacity=".6"/></g>`;
    } else if (j.deco === 'sparkle') {
      out += `<text x="10" y="14" font-size="14">✨</text><text x="94" y="18" font-size="14">✨</text>`;
    }

    return (
      `<svg class="dancer-svg${opts.live ? ' live' : ''}" viewBox="0 -10 120 160" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true">` +
      defs + `<g class="dancer-body">` + out + `</g></svg>`
    );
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
  function solveLimb(sx, sy, tx, ty, l1, l2, outward) {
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
    const e = (outward < 0 ? (e1.x <= e2.x ? e1 : e2) : (e1.x >= e2.x ? e1 : e2));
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

  function rigToJoints(r) {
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
    const armL = solveLimb(shL.x, shL.y, shMid.x + hlT.x, shMid.y + hlT.y, RIG.armUp, RIG.armFore, -1);
    const armR = solveLimb(shR.x, shR.y, shMid.x + hrT.x, shMid.y + hrT.y, RIG.armUp, RIG.armFore, 1);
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
    bodyCheck, landmarkSeen,
    _EVAL: EVAL, _FEATURES: FEATURES, _NEUTRAL: NEUTRAL_FEATURES,
  };
})();
