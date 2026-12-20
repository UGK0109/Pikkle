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
    const sw = Math.max(dist(shL, shR), 0.09); // shoulder width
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

  function evaluate(poseId, landmarks, aspect) {
    const fn = EVAL[poseId];
    if (!fn) return { score: 0, match: false };
    try {
      return fn(buildInfo(landmarks, aspect));
    } catch (e) {
      return { score: 0, match: false };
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
    const j = stickJoints(poseId);
    const uid = 'dp' + (++uidCounter);
    const head = j.head;
    const cx = head.x, cy = head.y, hr = 13.2;
    const hipMid = midP(j.hipL, j.hipR);
    const shMid = midP(j.shL, j.shR);
    const groundX = (j.anL.x + j.anR.x) / 2;
    const groundY = Math.max(j.anL.y, j.anR.y) + 3.2;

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
    const happy = ['both_up', 'heart', 'star', 'knee_up', 't_pose'].includes(poseId);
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
      `<svg class="dancer-svg" viewBox="0 -10 120 160" xmlns="http://www.w3.org/2000/svg" role="img" aria-hidden="true">` +
      defs + `<g class="dancer-body">` + out + `</g></svg>`
    );
  }

  DP.poses = {
    POSES, POSE_BY_ID, evaluate, buildInfo,
    characterSVG, stickSVG: characterSVG, stickJoints, PALETTES,
    _EVAL: EVAL,
  };
})();
